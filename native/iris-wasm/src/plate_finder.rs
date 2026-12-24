// Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Detection/PlateFinder.cs) by Wild Knight Squadron, 2026-12-09.
// Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
// SPDX-License-Identifier: GPL-3.0-only
//! Plate finder: work-size scaling, LUT input fill, quantised (8-bit) and
//! float fallback heads, peak readout, merge suppression and the v3 head
//! rows/edges from IRIS `PlateFinder`. The float fallback carries a small
//! float convolution because `PixelConv` is not ported elsewhere in the crate.

use crate::calibration::QuantCalibration;
use crate::finder_file::FinderFile;
use crate::imgops::resize_area;
use crate::{finder_quant, LoadError, Result};

fn head_index(file: &FinderFile, name: &str) -> i64 {
    file.heads.iter().position(|h| h == name).map(|p| p as i64).unwrap_or(-1)
}

fn round_half_even(v: f64) -> i32 {
    let f = v.floor();
    let diff = v - f;
    let mut n = f as i64;
    if diff > 0.5 || (diff == 0.5 && n % 2 != 0) {
        n += 1;
    }
    n as i32
}

fn sigmoid(logit: f32) -> f32 {
    1f32 / (1f32 + (-logit).exp())
}

/// One plate candidate, IRIS `FinderCandidate`.
#[derive(Debug, Clone)]
pub struct FinderCandidate {
    pub score: f32,
    pub cell_y: i32,
    pub cell_x: i32,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub speed_group: bool,
    pub rows: i32,
    pub name_top: f64,
    pub dist_right: f64,
    pub row_edges: Option<Vec<FinderRow>>,
}

/// Per-text-row edges from the v3 edge heads, IRIS `FinderRow`.
#[derive(Debug, Clone)]
pub struct FinderRow {
    pub left: f64,
    pub right: f64,
    pub cap: f64,
    pub left_found: bool,
    pub right_found: bool,
}

/// Port of the `PlateFinder` struct fields and constructor.
#[derive(Debug)]
pub struct PlateFinder {
    source: FinderFile,
    width: i32,
    height: i32,
    work_width: i32,
    work_height: i32,
    padded_width: i32,
    padded_height: i32,
    scale_x: f64,
    scale_y: f64,
    line_work: f64,
    lut: Vec<f32>,
    channels: Vec<usize>,
    head_speed: i64,
    head_rows: i64,
    head_top: i64,
    head_right: i64,
    head_edge: i64,
    head_end: i64,
    quant: Option<finder_quant::FinderQuant>,
    last_peaks: usize,
    quant_note: String,
}

impl PlateFinder {
    /// Port of the `PlateFinder` constructor. `calibration` selects the 8-bit
    /// path; without it (or when the calibration is rejected) the float path
    /// runs, exactly like IRIS's `QuantNote`.
    pub fn new(
        file: &FinderFile,
        width: i32,
        height: i32,
        window_height: i32,
        calibration: Option<&QuantCalibration>,
    ) -> Result<PlateFinder> {
        if !fits(file, width, height, window_height) {
            return Err(LoadError("the finder cannot read a picture of this size".into()));
        }
        let (work_width, work_height) = work_size(file, width, height, window_height);
        let padded_width = ((work_width + file.pad_multiple as i32 - 1) / file.pad_multiple as i32) * file.pad_multiple as i32;
        let padded_height = ((work_height + file.pad_multiple as i32 - 1) / file.pad_multiple as i32) * file.pad_multiple as i32;
        let scale_x = width as f64 / work_width as f64;
        let scale_y = height as f64 / work_height as f64;
        let line_work = file.line_at_1440 * file.work_scale;
        let channels: Vec<usize> = file
            .channels
            .iter()
            .map(|c| crate::finder_file::KNOWN_CHANNELS.iter().position(|k| *k == c.as_str()).unwrap_or(0))
            .collect();
        let mut lut = vec![0f32; 256];
        for v in 0..256 {
            lut[v] = v as f32 * file.in_scale as f32 + file.in_offset as f32;
        }
        let (quant, quant_note) = match calibration {
            None => (None, "no calibration".to_string()),
            Some(cal) => match finder_quant::new(file, padded_height, padded_width, &cal.clips) {
                Ok(q) => (Some(q), "8-bit".to_string()),
                Err(e) => (None, e),
            },
        };
        Ok(PlateFinder {
            source: file.clone(),
            width,
            height,
            work_width,
            work_height,
            padded_width,
            padded_height,
            scale_x,
            scale_y,
            line_work,
            lut,
            channels,
            head_speed: head_index(file, "sg"),
            head_rows: head_index(file, "rows0"),
            head_top: head_index(file, "ntop"),
            head_right: head_index(file, "dright"),
            head_edge: if file.version == 3 { head_index(file, "r1l") } else { -1 },
            head_end: if file.version == 3 { head_index(file, "endl") } else { -1 },
            quant,
            last_peaks: 0,
            quant_note,
        })
    }

    pub fn quantised(&self) -> bool {
        self.quant.is_some()
    }

    pub fn quant_note(&self) -> &str {
        &self.quant_note
    }

    pub fn source(&self) -> &FinderFile {
        &self.source
    }

    pub fn width(&self) -> i32 {
        self.width
    }

    pub fn height(&self) -> i32 {
        self.height
    }

    pub fn last_peaks(&self) -> usize {
        self.last_peaks
    }

    /// Port of `PlateFinder.Run`: rescale to the work size when needed, fill
    /// the quantised or float input and read out the peaks. `image` is BGR or
    /// BGRA 8-bit with exactly `width` x `height`.
    pub fn run(&mut self, image: &[u8], tau: f64) -> Result<Vec<FinderCandidate>> {
        let step: usize = if image.len() / ((self.width * self.height) as usize) >= 4 { 4 } else { 3 };
        if image.len() != (self.width * self.height * step as i32) as usize || (step != 3 && step != 4) {
            return Err(LoadError("the picture does not match the finder's size".into()));
        }
        let work: Vec<u8>;
        let work_ref: &[u8] = if self.work_width != self.width || self.work_height != self.height {
            let mut small = vec![0u8; (self.work_width * self.work_height * step as i32) as usize];
            resize_area(image, &mut small, self.width as usize, self.height as usize, self.work_width as usize, self.work_height as usize, step as usize);
            work = small;
            &work
        } else {
            image
        };
        let head: Vec<f32> = if let Some(q) = self.quant.as_mut() {
            fill_quant_input(work_ref, step as usize, self.work_width, self.work_height, self.padded_width, self.padded_height, q);
            q.run()
        } else {
            let mut data = vec![0f32; (self.channels.len() * self.padded_height as usize * self.padded_width as usize)];
            fill_input(work_ref, step as usize, &self.channels, &self.lut, self.work_width, self.work_height, self.padded_width, self.padded_height, &mut data);
            run_float_layers(&self.source, &data, self.channels.len(), self.padded_height, self.padded_width)
        };
        self.last_peaks = 0;
        self.read_out(&head, tau)
    }

    fn read_out(&mut self, head: &Vec<f32>, tau: f64) -> Result<Vec<FinderCandidate>> {
        let file = &self.source;
        let (cell_rows, cell_cols) = self.head_dim();
        let mut peaks: Vec<FinderCandidate> = Vec::new();
        let reach = (file.peak_kernel / 2) as i32;
        let threshold = tau as f32;
        let at = |c: usize, y: i32, x: i32| -> f32 {
            head[(c * cell_rows as usize * cell_cols as usize + y as usize * cell_cols as usize + x as usize)]
        };
        for y in 0..cell_rows {
            for x in 0..cell_cols {
                let score = sigmoid(at(0, y, x));
                if !(score >= threshold) {
                    continue;
                }
                let mut peak = true;
                let yy0 = (y - reach).max(0);
                let yy1 = (y + reach).min(cell_rows - 1);
                let xx0 = (x - reach).max(0);
                let xx1 = (x + reach).min(cell_cols - 1);
                'outer: for yy in yy0..=yy1 {
                    for xx in xx0..=xx1 {
                        if sigmoid(at(0, yy, xx)) > score {
                            peak = false;
                            break 'outer;
                        }
                    }
                }
                if !peak {
                    continue;
                }
                // IRIS ReadOut: Math.Exp(head.At(...)) is the double overload
                // (float logit is promoted); f32::exp then cast drifts the box.
                let w = (at(1, y, x) as f64).exp() * self.line_work;
                let h = (at(2, y, x) as f64).exp() * self.line_work;
                let cx = (x as f64 + 0.5 + at(3, y, x) as f64) * file.stride as f64;
                let cy = (y as f64 + 0.5 + at(4, y, x) as f64) * file.stride as f64;
                peaks.push(FinderCandidate {
                    score,
                    cell_y: y,
                    cell_x: x,
                    x: (cx - w / 2.0) * self.scale_x,
                    y: (cy - h / 2.0) * self.scale_y,
                    w: w * self.scale_x,
                    h: h * self.scale_y,
                    speed_group: false,
                    rows: 0,
                    name_top: f64::NAN,
                    dist_right: f64::NAN,
                    row_edges: None,
                });
            }
        }
        self.last_peaks = peaks.len();
        peaks.sort_by(|p, q| {
            q.score
                .partial_cmp(&p.score)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then(p.cell_y.cmp(&q.cell_y))
                .then(p.cell_x.cmp(&q.cell_x))
        });
        let mut kept: Vec<FinderCandidate> = Vec::new();
        for c in peaks {
            let mut drop = false;
            for k in &kept {
                if ((c.y + c.h / 2.0) - (k.y + k.h / 2.0)).abs() - file.merge_dy_lines * c.h.min(k.h) > 0.0 {
                    continue;
                }
                let overlap = (c.x + c.w).min(k.x + k.w) - c.x.max(k.x);
                if overlap >= file.merge_overlap * c.w.min(k.w) {
                    drop = true;
                    break;
                }
            }
            if !drop {
                kept.push(c);
            }
        }
        let has_heads = self.head_speed >= 0 && self.head_rows >= 0 && self.head_top >= 0 && self.head_right >= 0;
        for c in kept.iter_mut() {
            if !has_heads {
                c.speed_group = c.w / c.h >= file.sg_aspect;
                continue;
            }
            let (cell_y, cell_x) = (c.cell_y, c.cell_x);
            let h_at = |ch: i64, y: i32, x: i32| -> f32 {
                head[ch as usize * cell_rows as usize * cell_cols as usize + y as usize * cell_cols as usize + x as usize]
            };
            let mut rows = 0i32;
            for k in 1..4 {
                if h_at(self.head_rows + k as i64, cell_y, cell_x) > h_at(self.head_rows + rows as i64, cell_y, cell_x) {
                    rows = k;
                }
            }
            let name_top = if rows > 0 {
                c.y - h_at(self.head_top, cell_y, cell_x) as f64 * self.line_work * self.scale_y
            } else {
                f64::NAN
            };
            let dist_right = c.x + c.w - h_at(self.head_right, cell_y, cell_x).max(0f32) as f64 * self.line_work * self.scale_x;
            c.speed_group = sigmoid(h_at(self.head_speed, cell_y, cell_x)) >= file.sg_threshold as f32;
            c.rows = rows;
            c.name_top = name_top;
            c.dist_right = dist_right;
        }
        if self.head_edge >= 0 && self.head_end >= 0 {
            for c in kept.iter_mut() {
                let edges = self.row_edges(head, c, cell_rows, cell_cols);
                c.row_edges = Some(edges);
            }
        }
        Ok(kept)
    }

    fn head_dim(&self) -> (i32, i32) {
        // The head is [O][H][W]; recover H/W from the last layer geometry.
        let last = self.source.layers.last().expect("finder has layers");
        let mut h = self.padded_height;
        let mut w = self.padded_width;
        for l in &self.source.layers {
            h = (h + 2 * l.pad_y as i32 - l.dil_y as i32 * (l.kh as i32 - 1) - 1) / l.stride_y as i32 + 1;
            w = (w + 2 * l.pad_x as i32 - l.dil_x as i32 * (l.kw as i32 - 1) - 1) / l.stride_x as i32 + 1;
        }
        (h, w)
    }

    fn row_edges(&self, head: &Vec<f32>, c: &FinderCandidate, cell_rows: i32, cell_cols: i32) -> Vec<FinderRow> {
        let file = &self.source;
        let line = self.line_work;
        let at = |ch: usize, y: i32, x: i32| -> f32 {
            head[ch * cell_rows as usize * cell_cols as usize + y as usize * cell_cols as usize + x as usize]
        };
        let (cell_y, cell_x) = (c.cell_y, c.cell_x);
        let height = (at(2, cell_y, cell_x) as f64).exp() * line;
        let centre = (cell_x as f64 + 0.5 + at(3, cell_y, cell_x) as f64) * file.stride as f64;
        let top = (cell_y as f64 + 0.5 + at(4, cell_y, cell_x) as f64) * file.stride as f64 - height / 2.0;
        let mut rows = Vec::with_capacity(c.rows.max(0) as usize);
        for k in 0..c.rows.max(0) {
            let h0 = self.head_edge + 3 * k as i64;
            let left = centre - at((h0) as usize, cell_y, cell_x) as f64 * line;
            let right = centre + at((h0 + 1) as usize, cell_y, cell_x) as f64 * line;
            let cap = top - at((h0 + 2) as usize, cell_y, cell_x) as f64 * line;
            let (left_x, left_found, left_cap) = self.end_search(head, self.head_end, self.head_end + 2, left, cap, cell_rows, cell_cols);
            let (right_x, right_found, right_cap) = self.end_search(head, self.head_end + 1, self.head_end + 3, right, cap, cell_rows, cell_cols);
            let cap_top = if left_found && right_found {
                (left_cap + right_cap) / 2.0
            } else if left_found {
                left_cap
            } else if right_found {
                right_cap
            } else {
                cap
            };
            rows.push(FinderRow {
                left: left_x * self.scale_x,
                right: right_x * self.scale_x,
                cap: cap_top * self.scale_y,
                left_found,
                right_found,
            });
        }
        rows
    }

    fn end_search(&self, head: &Vec<f32>, head_score: i64, head_dx: i64, x: f64, cap: f64, cell_rows: i32, cell_cols: i32) -> (f64, bool, f64) {
        let file = &self.source;
        let line = self.line_work;
        let stride = file.stride as f64;
        let reach_x = file.end_win_x * line;
        let reach_y = file.end_win_y * line;
        let middle = cap + file.end_mid * line;
        let y0 = ((middle - reach_y) / stride).floor().max(0.0) as i32;
        let y1 = (((middle + reach_y) / stride).floor().min((cell_rows - 1) as f64)) as i32;
        let x0 = ((x - reach_x) / stride).floor().max(0.0) as i32;
        let x1 = (((x + reach_x) / stride).floor().min((cell_cols - 1) as f64)) as i32;
        let mut best = f32::NAN;
        let mut best_y = -1i32;
        let mut best_x = -1i32;
        for yy in y0..=y1 {
            if ((yy as f64 + 0.5) * stride - middle).abs() > reach_y {
                continue;
            }
            for xx in x0..=x1 {
                if ((xx as f64 + 0.5) * stride - x).abs() > reach_x {
                    continue;
                }
                let score = sigmoid(head[head_score as usize * cell_rows as usize * cell_cols as usize + yy as usize * cell_cols as usize + xx as usize]);
                if best_y < 0 || score > best {
                    best = score;
                    best_y = yy;
                    best_x = xx;
                }
            }
        }
        if best_y < 0 || !((best as f64) >= file.end_tau) {
            return (x, false, f64::NAN);
        }
        let idx = |ch: i64| -> f32 {
            head[ch as usize * cell_rows as usize * cell_cols as usize + best_y as usize * cell_cols as usize + best_x as usize]
        };
        (
            (best_x as f64 + 0.5) * stride + idx(head_dx) as f64 * line,
            true,
            (best_y as f64 + 0.5) * stride - idx(self.head_end + 4) as f64 * line,
        )
    }
}

/// IRIS `WorkSize`: scale the picture to the 1440-line work size.
pub fn work_size(file: &FinderFile, width: i32, height: i32, window_height: i32) -> (i32, i32) {
    let factor = file.work_scale * 1440.0 / window_height as f64;
    (round_half_even(width as f64 * factor), round_half_even(height as f64 * factor))
}

/// IRIS `PlateFinder.Fits`.
pub fn fits(file: &FinderFile, width: i32, height: i32, window_height: i32) -> bool {
    if width < 1 || height < 1 || window_height < 1 {
        return false;
    }
    let (work_width, work_height) = work_size(file, width, height, window_height);
    work_width >= 1 && work_height >= 1 && work_width <= width && work_height <= height
}

/// Port of `PlateFinder.FillQuantInput`: BGR (+ padding byte) into the 4-channel
/// quantised input, replicating the last work pixel across the pad and the
/// last work row across the extra rows.
fn fill_quant_input(
    work: &[u8],
    step: usize,
    work_width: i32,
    work_height: i32,
    padded_width: i32,
    padded_height: i32,
    q: &mut finder_quant::FinderQuant,
) {
    let channels = finder_quant::INPUT_CHANNELS;
    for y in 0..padded_height {
        let at = q.input_offset(y);
        if y < work_height {
            for x in 0..work_width {
                let s = (y as usize * work_width as usize + x as usize) * step;
                q.input_mut()[at + x as usize * channels] = work[s];
                q.input_mut()[at + x as usize * channels + 1] = work[s + 1];
                q.input_mut()[at + x as usize * channels + 2] = work[s + 2];
            }
            let last = at + (work_width as usize - 1) * channels;
            for x in work_width..padded_width {
                for k in 0..channels {
                    q.input_mut()[at + x as usize * channels + k] = q.input_mut()[last + k];
                }
            }
        } else {
            let prev = q.input_offset(work_height - 1);
            for x in 0..padded_width {
                for k in 0..channels {
                    q.input_mut()[at + x as usize * channels + k] = q.input_mut()[prev + x as usize * channels + k];
                }
            }
        }
    }
}

/// Port of `PlateFinder.FillInput`: replicate the work edge into the pad and
/// fill the float tensor through the dequant LUT and the channel mapping.
fn fill_input(
    work: &[u8],
    step: usize,
    channels: &[usize],
    lut: &[f32],
    work_width: i32,
    work_height: i32,
    padded_width: i32,
    padded_height: i32,
    data: &mut [f32],
) {
    let idx = |k: usize, y: i32, x: i32| -> usize {
        k * (padded_height as usize) * (padded_width as usize) + y as usize * padded_width as usize + x as usize
    };
    for y in 0..padded_height {
        let sy = y.min(work_height - 1) as usize;
        for x in 0..padded_width {
            let sx = x.min(work_width - 1) as usize;
            let s = (sy * work_width as usize + sx) * step;
            let (b, g, r) = (work[s], work[s + 1], work[s + 2]);
            for k in 0..channels.len() {
                let value = match channels[k] {
                    0 => b,
                    1 => g,
                    2 => r,
                    3 => b.max(g.max(r)),
                    _ => b.max(g.max(r)) - b.min(g.min(r)),
                };
                data[idx(k, y, x)] = lut[value as usize];
            }
        }
    }
}

/// Small float convolution fallback used only when no calibration is present
/// (IRIS runs `PixelConv` layer by layer; `PixelConv` is not ported, so the
/// equivalent scalar convolution runs here).
pub fn run_float_layers(file: &FinderFile, input: &[f32], channels: usize, padded_height: i32, padded_width: i32) -> Vec<f32> {
    let mut data = input.to_vec();
    let mut h = padded_height;
    let mut w = padded_width;
    let mut c = channels;
    for l in &file.layers {
        let kh = l.kh as i32;
        let kw = l.kw as i32;
        let ho = (h + 2 * l.pad_y as i32 - l.dil_y as i32 * (kh - 1) - 1) / l.stride_y as i32 + 1;
        let wo = (w + 2 * l.pad_x as i32 - l.dil_x as i32 * (kw - 1) - 1) / l.stride_x as i32 + 1;
        let mut out = vec![0f32; l.o * ho as usize * wo as usize];
        for oy in 0..ho {
            for ox in 0..wo {
                for o in 0..l.o {
                    let mut acc = l.b[o];
                    for a in 0..kh {
                        for cc in 0..kw {
                            let iy = oy * l.stride_y as i32 + a * l.dil_y as i32 - l.pad_y as i32;
                            let ix = ox * l.stride_x as i32 + cc * l.dil_x as i32 - l.pad_x as i32;
                            if iy < 0 || ix < 0 || iy >= h || ix >= w {
                                continue;
                            }
                            for i in 0..l.i {
                                acc += l.w[(o * l.i + i) * (l.kh as usize) * (l.kw as usize) + (a * kw) as usize + cc as usize] * data[i * (h as usize) * (w as usize) + (iy as usize) * (w as usize) + (ix as usize)];
                            }
                        }
                    }
                    if l.relu {
                        acc = acc.max(0.0);
                    }
                    out[o * ho as usize * wo as usize + oy as usize * wo as usize + ox as usize] = acc;
                }
            }
        }
        data = out;
        h = ho;
        w = wo;
        c = l.o;
    }
    let _ = c;
    data
}
