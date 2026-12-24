// Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Detection/FinderQuant.cs) by Wild Knight Squadron, 2026-12-09.
// Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
// SPDX-License-Identifier: GPL-3.0-only
//! Quantised (int8) plate-finder pipeline: layer geometry, buffers, weight
//! quantisation and the float head epilogue from IRIS `FinderQuant`. The
//! scalar path uses `kernel_scalar`; the vector path is a stub here (IRIS
//! requires AVX2 there, and the wasm lane keeps scalar parity).

use crate::calibration::MIN_CLIP;
use crate::finder_file::FinderFile;
use crate::kernel_scalar::{epilogue_scalar, row_scalar};
use crate::quant8::{quantise, Buf, Layer, ACT_MAX, FIRST_WEIGHT_MAX, WEIGHT_MAX};

/// Input channels of the 8-bit finder path (BGR + padding), IRIS
/// `FinderQuant.InputChannels`.
pub const INPUT_CHANNELS: usize = 4;

fn head_index(file: &FinderFile, name: &str) -> i64 {
    file.heads.iter().position(|h| h == name).map(|p| p as i64).unwrap_or(-1)
}

/// Padded layer geometry, mirrors the `Quant8.Layer` construction in the IRIS
/// `FinderQuant` constructor.
#[derive(Debug)]
pub struct FinderQuant {
    layers: Vec<Layer>,
    bufs: Vec<Buf>,
    head_h: i32,
    head_w: i32,
    head_len: usize,
    input_stride: i32,
    head_speed: i64,
    head_rows: i64,
    head_top: i64,
    head_right: i64,
    head_edge: i64,
    head_end: i64,
}

/// Port of the `FinderQuant` constructor: validates the calibration and the
/// channel order, computes per-layer geometry and buffers, quantises weights
/// and allocates the float head tensor. Returns an error string for the same
/// rejection cases IRIS raises `ArgumentException` for (callers turn those
/// into a `QuantNote`).
pub fn new(
    file: &FinderFile,
    padded_height: i32,
    padded_width: i32,
    clips: &[f64],
) -> std::result::Result<FinderQuant, String> {
    let count = file.layers.len();
    if count < 2 || clips.len() != count - 1 || clips.iter().any(|c| !(*c >= MIN_CLIP || c.is_finite()))
        || file.layers.iter().any(|l| l.w.iter().any(|v| !v.is_finite()) || l.b.iter().any(|v| !v.is_finite()))
    {
        return Err("the calibration does not match the finder's layers".into());
    }
    if file.channels.len() != 3 || file.channels[0] != "B" || file.channels[1] != "G" || file.channels[2] != "R" {
        return Err("the 8-bit finder reads the channels B, G, R only".into());
    }
    let zero_point = -file.in_offset / file.in_scale;
    if (zero_point - zero_point.round()).abs() > 1e-9 || zero_point < 0.0 || zero_point > 255.0 {
        return Err("the finder's input offset is not a whole byte".into());
    }

    let mut all: Vec<Layer> = Vec::with_capacity(count);
    let mut h = padded_height;
    let mut w = padded_width;
    for l in &file.layers {
        let mut q = Layer {
            o: l.o as i32,
            op: ((l.o + 7) / 8 * 8) as i32,
            i: l.i as i32,
            ip: ((l.i + 3) / 4 * 4) as i32,
            kh: l.kh as i32,
            kw: l.kw as i32,
            sy: l.stride_y as i32,
            sx: l.stride_x as i32,
            py: l.pad_y as i32,
            px: l.pad_x as i32,
            dy: l.dil_y as i32,
            dx: l.dil_x as i32,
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
        q.ho = (h + 2 * q.py - q.dy * (q.kh - 1) - 1) / q.sy + 1;
        q.wo = (w + 2 * q.px - q.dx * (q.kw - 1) - 1) / q.sx + 1;
        q.wo_r = (q.wo + 7) / 8 * 8;
        if q.ho < 1 || q.wo < 1 {
            return Err("the picture is too small for the finder's layers".into());
        }
        let (nh, nw) = (q.ho, q.wo);
        all.push(q);
        h = nh;
        w = nw;
    }

    let zp = zero_point.round() as i32;
    let mut bufs: Vec<Buf> = Vec::with_capacity(count);
    for i in 0..count {
        let q = &all[i];
        let (ih, iw) = if i == 0 { (padded_height, padded_width) } else { (all[i - 1].ho, all[i - 1].wo) };
        let hb = ih + 2 * q.py + 1;
        let wb = iw + 2 * q.px + 8 * q.sx + q.dx * q.kw;
        let mut b = Buf {
            h: ih,
            w: iw,
            c: q.ip,
            py: q.py,
            px: q.px,
            hb,
            wb,
            zp: if i == 0 { zp } else { 0 },
            scale: if i == 0 { file.in_scale as f32 } else { (clips[i - 1] / ACT_MAX as f64) as f32 },
            a: vec![0u8; (hb * wb * q.ip + 64) as usize],
        };
        if b.zp != 0 {
            for v in b.a.iter_mut() {
                *v = b.zp as u8;
            }
        }
        bufs.push(b);
    }

    for i in 0..count {
        let input_max = if i == 0 { 255 } else { ACT_MAX };
        let weight_max = if i == 0 { FIRST_WEIGHT_MAX } else { WEIGHT_MAX };
        quantise(&file.layers[i].w, &file.layers[i].b, &mut all[i], &bufs[i], weight_max, input_max)
            .map_err(|e| e)?;
        let q = &mut all[i];
        q.acc = vec![0i32; (q.wo_r * q.op + 64) as usize];
    }

    let last = &all[count - 1];
    Ok(FinderQuant {
        head_h: last.ho,
        head_w: last.wo,
        head_len: (last.o as usize) * (last.ho as usize) * (last.wo as usize),
        input_stride: bufs[0].row_stride(),
        head_speed: head_index(file, "sg"),
        head_rows: head_index(file, "rows0"),
        head_top: head_index(file, "ntop"),
        head_right: head_index(file, "dright"),
        head_edge: if file.version == 3 { head_index(file, "r1l") } else { -1 },
        head_end: if file.version == 3 { head_index(file, "endl") } else { -1 },
        layers: all,
        bufs,
    })
}

impl FinderQuant {
    pub fn input_stride(&self) -> i32 {
        self.input_stride
    }

    /// Mutable view of the 4-channel input buffer (port of `FinderQuant.Input`).
    pub fn input_mut(&mut self) -> &mut [u8] {
        &mut self.bufs[0].a
    }

    pub fn input_len(&self) -> usize {
        self.bufs[0].a.len()
    }

    /// Offset of the quantised input row `y` inside the input buffer.
    pub fn input_offset(&self, y: i32) -> usize {
        self.bufs[0].off(y, 0)
    }

    /// Port of `FinderQuant.Run`: scalar convolution rows plus the float head
    /// epilogue. Returns the head tensor `[O][H][W]` (row-major, IRIS
    /// `PixelTensor` semantics).
    pub fn run(&mut self) -> Vec<f32> {
        let mut head = vec![0f32; self.head_len];
        let last_i = self.layers.len() - 1;
        for i in 0..self.layers.len() {
            let mut q = self.layers[i].clone();
            let inb = self.bufs[i].clone();
            for y in 0..q.ho {
                row_scalar(&mut q, &inb, y);
                if i == last_i {
                    head_epilogue(&q, &inb, y, &mut head, self.head_w);
                } else {
                    let mut next = self.bufs[i + 1].clone();
                    epilogue_scalar(&q, &inb, &mut next, y);
                    self.bufs[i + 1] = next;
                }
            }
        }
        head
    }
}

/// Port of `FinderQuant.HeadEpilogue`: dequantise the last layer's accumulators
/// with per-output scale/bias, optional ReLU, optional residual add from the
/// input buffer, no clamp.
fn head_epilogue(q: &Layer, inb: &Buf, y: i32, head: &mut [f32], head_w: i32) {
    let d = q.o as usize;
    for o in 0..q.o {
        let m = q.m[o as usize];
        let cb = q.cb[o as usize];
        for x in 0..q.wo {
            let mut v = q.acc[(x * q.op + o) as usize] as f32 * m + cb;
            if q.relu {
                v = v.max(0f32);
            }
            if q.residual {
                v += inb.a[inb.off(y, x) + o as usize] as f32 * inb.scale;
            }
            head[(o as usize) * (q.ho as usize) * (head_w as usize) + (y as usize) * (head_w as usize) + x as usize] = v;
        }
    }
    let _ = d;
}
