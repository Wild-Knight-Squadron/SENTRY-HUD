// Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Detection/ReaderQuant.cs) by Wild Knight Squadron, 2026-12-09
// Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
// SPDX-License-Identifier: GPL-3.0-only
//! The int8 name-strip reader: per-row quantised convolution over the padded
//! base buffer, pooling, and the head dequantisation, from IRIS
//! `ReaderQuant`. Uses the shared `kernel_scalar` rows and `quant8` model.

use crate::{
    kernel_scalar,
    quant8::{self, Buf, Layer},
    reader_file::PixelReaderFile,
};

pub const BASE_CHANNELS: i32 = 3;
const MIN_CLIP: f64 = -6.0;

/// Per-step log-softmax over the head logits, rows of `classes` floats.
/// IRIS `PixelOps.LogSoftmaxT`: max/sum/log in double, stored as float.
fn log_softmax(logits: &[f32], steps: usize, classes: usize) -> Vec<f64> {
    let mut out = vec![0f64; steps * classes];
    for t in 0..steps {
        let row = &logits[t * classes..(t + 1) * classes];
        let mut m = f64::NEG_INFINITY;
        for &v in row {
            m = m.max(v as f64);
        }
        let mut s = 0f64;
        for &v in row {
            s += (v as f64 - m).exp();
        }
        let ls = s.ln();
        for c in 0..classes {
            out[t * classes + c] = (row[c] as f64 - m - ls) as f32 as f64;
        }
    }
    out
}

pub struct ReaderQuant {
    layers: Vec<Layer>,
    pools: Vec<(i32, i32)>,
    bufs: Vec<Buf>,
    pre: Vec<Option<Buf>>,
    widths: Vec<i32>,
    scale: i64,
    base_rows: i64,
    head_o: i32,
    row_max: Vec<u8>,
    capacity: i32,
}

impl ReaderQuant {
    /// Build from a loaded reader file and its calibration clips (one clip
    /// per layer transition). Rejects files and clips that do not fit the
    /// 8-bit layout, mirroring IRIS `ReaderQuant`.
    pub fn new(file: &PixelReaderFile, clips: &[f64]) -> Result<Self, String> {
        if file.raw.is_none() {
            return Err("the 8-bit reader reads raw-input files only".to_string());
        }
        let count = file.layers.len();
        if count < 2
            || clips.len() + 1 != count
            || clips.iter().any(|c| !(*c >= MIN_CLIP) || !c.is_finite())
            || file.layers.iter().any(|l| l.w.iter().any(|v| !v.is_finite()) || l.b.iter().any(|v| !v.is_finite()))
        {
            return Err("the calibration does not match the reader's layers".to_string());
        }
        for (i, l) in file.layers.iter().enumerate() {
            let last = i + 1 == count;
            if last {
                if l.relu || l.residual || l.pool_h != 1 || l.pool_w != 1 {
                    return Err(format!(
                        "the reader's layer {} does not fit 7-bit unsigned activations",
                        l.name
                    ));
                }
            } else if !l.relu || (i == 0 && l.residual) {
                return Err(format!(
                    "the reader's layer {} does not fit 7-bit unsigned activations",
                    l.name
                ));
            }
        }
        let mut layers: Vec<Layer> = Vec::with_capacity(count);
        let mut pools: Vec<(i32, i32)> = Vec::with_capacity(count);
        let mut bufs: Vec<Buf> = Vec::with_capacity(count);
        let mut rows = file.height as i32;
        for (i, l) in file.layers.iter().enumerate() {
            let mut q = Layer {
                o: l.o as i32,
                op: (l.o as i32 + 7) / 8 * 8,
                i: l.i as i32,
                ip: (l.i as i32 + 3) / 4 * 4,
                kh: l.kh as i32,
                kw: l.kw as i32,
                sy: 1,
                sx: 1,
                py: l.pad_y as i32,
                px: l.pad_x as i32,
                dy: 1,
                dx: 1,
                ho: 0,
                wo: 0,
                wo_r: 0,
                relu: l.relu,
                residual: l.residual,
                wq: Vec::new(),
                w8: Vec::new(),
                m: Vec::new(),
                cb: Vec::new(),
                acc: Vec::new(),
            };
            q.ho = rows + 2 * q.py - q.kh + 1;
            let b = Buf {
                w: 0,
                h: rows,
                c: q.ip,
                py: q.py,
                px: q.px,
                hb: rows + 2 * q.py + 1,
                wb: 0,
                zp: if i == 0 { file.zero_point as i32 } else { 0 },
                scale: if i == 0 {
                    file.in_scale as f32
                } else {
                    (clips[i - 1] / quant8::ACT_MAX as f64) as f32
                },
                a: Vec::new(),
            };
            let wmax = if i == 0 {
                quant8::FIRST_WEIGHT_MAX
            } else {
                quant8::WEIGHT_MAX
            };
            let imax = if i == 0 { 255 } else { quant8::ACT_MAX };
            quant8::quantise(&l.w, &l.b, &mut q, &b, wmax, imax)?;
            let ho = q.ho;
            layers.push(q);
            pools.push((l.pool_h as i32, l.pool_w as i32));
            bufs.push(b);
            rows = ho / l.pool_h as i32;
        }
        let head_o = layers[count - 1].o;
        Ok(Self {
            layers,
            pools,
            bufs,
            pre: vec![None; count],
            widths: vec![0; count + 1],
            scale: file.scale,
            base_rows: file.base_height,
            head_o,
            row_max: Vec::new(),
            capacity: 0,
        })
    }

    fn grow(&mut self, capacity: i32) {
        let count = self.layers.len();
        let mut width = capacity * self.scale as i32;
        let mut row_max = 0usize;
        for i in 0..count {
            let q = &mut self.layers[i];
            let b = &mut self.bufs[i];
            b.w = width;
            b.wb = width + 2 * q.px + 8 + q.kw;
            b.a = vec![0u8; (b.hb as usize) * (b.wb as usize) * (b.c as usize) + 64];
            if b.zp != 0 {
                let z = b.zp as u8;
                for v in b.a.iter_mut() {
                    *v = z;
                }
            }
            let wo = width + 2 * q.px - q.kw + 1;
            q.acc = vec![0i32; ((wo + 7) / 8 * 8) as usize * q.op as usize + 64];
            if i + 1 < count && self.pools[i] != (1, 1) {
                let next_c = self.bufs[i + 1].c;
                row_max = row_max.max(wo as usize * next_c as usize);
                self.pre[i] = Some(Buf {
                    h: q.ho,
                    w: wo,
                    c: next_c,
                    py: 0,
                    px: 0,
                    hb: q.ho,
                    wb: wo,
                    zp: 0,
                    scale: self.bufs[i + 1].scale,
                    a: vec![0u8; (q.ho as usize) * (wo as usize) * (next_c as usize) + 64],
                });
            }
            width = wo / self.pools[i].1;
        }
        self.row_max = vec![0u8; row_max + 64];
        self.capacity = capacity;
    }

    fn fill(&mut self, base_bytes: &[u8], base_width: i32, width: i32) {
        let b = &mut self.bufs[0];
        b.w = width;
        let zp = b.zp as u8;
        let k = self.scale as i32;
        for y in 0..b.h {
            let src = (y / k) as usize * base_width as usize * BASE_CHANNELS as usize;
            let mut dst = b.off(y, 0);
            for x in 0..width {
                let p = src + (x / k) as usize * BASE_CHANNELS as usize;
                b.a[dst] = base_bytes[p];
                b.a[dst + 1] = base_bytes[p + 1];
                b.a[dst + 2] = base_bytes[p + 2];
                b.a[dst + 3] = zp;
                dst += b.c as usize;
            }
        }
        clear_right_halo(b, width);
    }

    fn pool(&mut self, pre: &Buf, next: &mut Buf, pool: (i32, i32), rows: i32, out_width: i32) {
        let c = pre.c;
        let span = (pre.w * c) as usize;
        let mut y = 0;
        while y + pool.0 <= rows {
            let dst = next.off(y / pool.0, 0);
            if pool.1 == 1 {
                kernel_scalar::max_bytes(
                    &pre.a,
                    pre.off(y, 0),
                    &pre.a,
                    pre.off(y + 1, 0),
                    &mut next.a,
                    dst,
                    (out_width * c) as usize,
                );
            } else {
                kernel_scalar::max_bytes(&pre.a, pre.off(y, 0), &pre.a, pre.off(y + 1, 0), &mut self.row_max, 0, span);
                for x in 0..out_width {
                    kernel_scalar::max_bytes(
                        &self.row_max,
                        (2 * x * c as i32) as usize,
                        &self.row_max,
                        ((2 * x + 1) * c as i32) as usize,
                        &mut next.a,
                        dst + (x * c as i32) as usize,
                        c as usize,
                    );
                }
            }
            y += pool.0;
        }
    }

    /// Run the net over the padded base buffer (`base_rows * baseWidth * 3`
    /// bytes). Returns `None` when the width cannot pass the layers, else the
    /// per-step log-softmax over the head logits (row-major, `classes` wide).
    pub fn run(&mut self, base_bytes: &[u8], base_width: i32) -> Option<(Vec<f64>, usize)> {
        let (lp, steps, _raw) = self.run3(base_bytes, base_width)?;
        Some((lp, steps))
    }

    /// Like `run`, but additionally returns the raw head-accumulator int32
    /// values (row-major, steps x classes) the golden vectors record as
    /// `logits_int32`. GPL-19C reader parity; the reader math
    /// itself is unchanged — the log-softmax path is identical.
    pub fn run_with_raw(&mut self, base_bytes: &[u8], base_width: i32) -> Option<(Vec<f64>, usize, Vec<i32>)> {
        self.run3(base_bytes, base_width)
    }

    fn run3(&mut self, base_bytes: &[u8], base_width: i32) -> Option<(Vec<f64>, usize, Vec<i32>)> {
        let mut raw_logits: Vec<i32> = Vec::new();
        if base_width < 1 || (base_bytes.len() as i64) < self.base_rows * base_width as i64 * BASE_CHANNELS as i64 {
            return None;
        }
        let count = self.layers.len();
        self.widths[0] = base_width * self.scale as i32;
        for i in 0..count {
            let wo = self.widths[i] + 2 * self.layers[i].px - self.layers[i].kw + 1;
            if wo < self.pools[i].1 {
                return None;
            }
            self.widths[i + 1] = wo / self.pools[i].1;
        }
        if base_width > self.capacity {
            self.grow((base_width + 63) / 64 * 64);
        }
        self.fill(base_bytes, base_width, self.widths[0]);
        let mut logits: Vec<f32> = Vec::new();
        for i in 0..count {
            let last = i + 1 == count;
            self.layers[i].wo = self.widths[i] + 2 * self.layers[i].px - self.layers[i].kw + 1;
            self.layers[i].wo_r = (self.layers[i].wo + 7) / 8 * 8;
            let ho = self.layers[i].ho;
            let wo = self.layers[i].wo;
            let has_pre = self.pre[i].is_some();
            // IRIS ReaderQuant.Run: outb = last ? null : _pre[i] ?? _bufs[i+1].
            // Grow already allocated _bufs[i+1] with that layer's py/px halo.
            // Replacing it with a py=0 buffer (N949 OOB patch) put the pooled
            // activations at the origin, so the next pad-1 kernel read image
            // bytes as if they were padding. Reuse Grow.
            if has_pre {
                if let Some(pre) = self.pre[i].as_mut() {
                    pre.w = wo;
                }
            } else if !last {
                self.bufs[i + 1].w = wo;
                clear_right_halo(&mut self.bufs[i + 1], self.widths[i + 1]);
            }
            let inb = self.bufs[i].clone();
            for y in 0..ho {
                kernel_scalar::row_scalar(&mut self.layers[i], &inb, y);
                if last {
                    let (o, op) = (self.layers[i].o, self.layers[i].op);
                    let (m, cb, acc) = (&self.layers[i].m, &self.layers[i].cb, &self.layers[i].acc);
                    for x in 0..wo {
                        for oc in 0..o {
                            raw_logits.push(acc[(x * op + oc) as usize]);
                            logits.push(acc[(x * op + oc) as usize] as f32 * m[oc as usize] + cb[oc as usize]);
                        }
                    }
                } else if has_pre {
                    let mut pre = self.pre[i].take().unwrap();
                    kernel_scalar::epilogue_scalar(&self.layers[i], &inb, &mut pre, y);
                    self.pre[i] = Some(pre);
                } else {
                    let mut next = self.bufs[i + 1].clone();
                    kernel_scalar::epilogue_scalar(&self.layers[i], &inb, &mut next, y);
                    self.bufs[i + 1] = next;
                }
            }
            if has_pre {
                let pre = self.pre[i].take().unwrap();
                let mut next = self.bufs[i + 1].clone();
                clear_right_halo(&mut next, self.widths[i + 1]);
                self.pool(&pre, &mut next, self.pools[i], ho, self.widths[i + 1]);
                self.bufs[i + 1] = next;
                self.pre[i] = Some(pre);
            }
        }
        let steps = self.widths[count];
        if steps < 1 {
            return None;
        }
        Some((log_softmax(&logits, steps as usize, self.head_o as usize), steps as usize, raw_logits))
    }
}

fn clear_right_halo(b: &mut Buf, width: i32) {
    b.w = width;
    if b.px == 0 {
        return;
    }
    let n = (b.px * b.c) as usize;
    for y in 0..b.h {
        let start = b.off(y, width);
        if start + n <= b.a.len() {
            let z = b.zp as u8;
            for v in &mut b.a[start..start + n] {
                *v = z;
            }
        }
    }
}

#[cfg(test)]
mod fill_layout {
    use super::*;
    use crate::models;

    fn gunzip(path: &str) -> Vec<u8> {
        let out = std::process::Command::new("gzip")
            .args(["-dc", path])
            .output()
            .unwrap_or_else(|e| panic!("gzip -dc {}: {}", path, e));
        assert!(out.status.success(), "gzip -dc {} failed: {}", path, String::from_utf8_lossy(&out.stderr));
        out.stdout
    }

    fn golden_dir() -> String {
        format!("{}/testdata/golden", env!("CARGO_MANIFEST_DIR"))
    }

    fn load_plate0() -> (Vec<u8>, i32, String, Vec<i32>) {
        let crop = gunzip(&format!("{}/reader/f1080_a.00.base.bgr.gz", golden_dir()));
        let json: serde_json::Value = serde_json::from_slice(&gunzip(&format!("{}/reader/f1080_a.json.gz", golden_dir()))).unwrap();
        let case = json["cases"].as_array().unwrap().iter().find(|c| c["id"] == "f1080_a.plate0").unwrap();
        let w = case["base_width"].as_i64().unwrap() as i32;
        let h = case["base_height"].as_i64().unwrap() as i32;
        let text = case["read"]["text"].as_str().unwrap().to_string();
        let logits: Vec<i32> = case["logits_int32"].as_array().unwrap().iter().map(|v| v.as_i64().unwrap() as i32).collect();
        assert_eq!(crop.len(), (w * h * 3) as usize);
        (crop, w, text, logits)
    }

    fn load_reader() -> (crate::reader_file::PixelReaderFile, ReaderQuant) {
        let dir = format!("{}/models", env!("CARGO_MANIFEST_DIR"));
        let (file, calib) = models::load_reader(&dir).expect("shipped reader");
        let r = ReaderQuant::new(&file, &calib.clips).expect("reader builds");
        (file, r)
    }

    /// golden `*.base.bgr.gz` is PixelReader.Base() output (already
    /// 24-row BGR, not a raw ink box). Fill must write B,G,R,zp at Off(y,x)
    /// (padded), matching IRIS ReaderQuant.Fill. Reverting Fill to origin
    /// (row 0 of the allocation) fails this.
    #[test]
    fn plate0_fill_matches_iris_and_is_not_at_origin() {
        let (crop, w, _, _) = load_plate0();
        let (_, mut r) = load_reader();
        r.widths[0] = w * r.scale as i32;
        if w > r.capacity {
            r.grow((w + 63) / 64 * 64);
        }
        r.fill(&crop, w, r.widths[0]);
        let b = &r.bufs[0];
        assert!(b.py > 0 && b.px > 0, "layer-0 Grow buffer must keep the conv pad");
        assert_eq!(b.zp, 128);
        assert_eq!(b.scale, 0.015625);
        assert_eq!(b.a[0], b.zp as u8, "allocation[0] is the pad, filled with the input zero point");
        let dst = b.off(0, 0);
        assert_ne!(dst, 0, "Fill writes at Off(0,0), not at the origin");
        assert_eq!(&b.a[dst..dst + 4], &[crop[0], crop[1], crop[2], b.zp as u8]);
        let width = r.widths[0];
        let zp = b.zp as u8;
        let k = r.scale as i32;
        let mut first_diff = None;
        for y in 0..b.h {
            for x in 0..width {
                let p = ((y / k) as usize) * (w as usize) * 3 + ((x / k) as usize) * 3;
                let d = b.off(y, x);
                let got = [b.a[d], b.a[d + 1], b.a[d + 2], b.a[d + 3]];
                let want = [crop[p], crop[p + 1], crop[p + 2], zp];
                if got != want {
                    first_diff = Some((y, x, d, got, want));
                    break;
                }
            }
            if first_diff.is_some() {
                break;
            }
        }
        assert_eq!(first_diff, None, "first-layer input vs IRIS Fill reconstruction: {:?}", first_diff);
        // Origin-relative layout (the reverted bug) differs at index 0: pad zp vs B.
        assert_ne!(b.a[0], crop[0], "origin byte is pad, not crop B; Fill-at-origin would match crop[0]");
    }

    /// after the first 2x2 pool, layer-1 input must sit at Off()
    /// of the Grow buffer (py/px of layer 1). Replacing that buffer with a
    /// py=0 allocation (N949) puts activations at a[0] and the next pad-1
    /// kernel treats image data as padding; logits then drift ~2x and CTC
    /// decodes empty. This fails if that replacement is restored.
    #[test]
    fn plate0_pooled_input_keeps_grow_pad_and_matches_golden() {
        let (crop, w, gtext, golden) = load_plate0();
        let (file, mut r) = load_reader();
        let (lp, steps, raw) = r.run_with_raw(&crop, w).expect("run");
        let (text, _) = crate::ctc::greedy(&lp, steps, file.charset_len() + 1, &file.charset);
        let b1 = &r.bufs[1];
        assert!(b1.py > 0 && b1.px > 0, "layer-1 Grow py/px must survive Run; py={} px={}", b1.py, b1.px);
        assert_eq!(b1.a[0], 0, "pad at allocation[0] stays 0 (zp of later layers)");
        let data = b1.off(0, 0);
        assert_ne!(data, 0, "pooled activations must start at Off(0,0), not the origin");
        assert_ne!(
            b1.a[data], b1.a[0],
            "reverting to a py=0 next buffer writes pooled data at a[0]"
        );
        assert_eq!(text, gtext, "decoded text");
        assert_eq!(raw.len(), golden.len(), "logits length");
        let mut first = None;
        for i in 0..raw.len() {
            if raw[i] != golden[i] {
                first = Some(i);
                break;
            }
        }
        assert_eq!(first, None, "first logits_int32 diff at {:?} wasm={} golden={}", first, raw[first.unwrap_or(0)], golden[first.unwrap_or(0)]);
    }

    #[test]
    fn plate0_dist_uses_distance_format_and_matches_golden() {
        let json: serde_json::Value =
            serde_json::from_slice(&gunzip(&format!("{}/reader/f1080_a.json.gz", golden_dir()))).unwrap();
        let case = json["cases"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"] == "f1080_a.plate0.dist")
            .unwrap();
        let crop = gunzip(&format!("{}/{}", golden_dir(), case["base_file"].as_str().unwrap()));
        let w = case["base_width"].as_i64().unwrap() as i32;
        let gtext = case["read"]["text"].as_str().unwrap();
        let golden: Vec<i32> = case["logits_int32"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_i64().unwrap() as i32)
            .collect();
        let (file, mut r) = load_reader();
        let (lp, steps, raw) = r.run_with_raw(&crop, w).expect("run");
        let classes = file.charset_len() + 1;
        let lp32: Vec<f32> = lp.iter().map(|v| *v as f32).collect();
        let text = crate::distance_format::text(&lp32, steps, classes, &file.charset)
            .expect("distance format");
        let (letters, _) = crate::ctc::greedy(&lp, steps, classes, &file.charset);
        let gletters = case["letters"]["text"].as_str().unwrap();
        assert_eq!(text, gtext, "DistanceFormat.Text vs read.text");
        assert_eq!(letters, gletters, "ReadLetters vs letters.text");
        assert_ne!(
            letters, text,
            "plate0.dist is a constrained case: ReadLetters != DistanceFormat"
        );
        assert_eq!(raw, golden);
    }
}
