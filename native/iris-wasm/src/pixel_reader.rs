// Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Detection/PixelReader.cs) by Wild Knight Squadron, 2026-12-09
// Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
// SPDX-License-Identifier: GPL-3.0-only
//! The name-strip reader: strip crop in, text plus per-letter margins out,
//! from IRIS `PixelReader` (int8 path only). API:
//! `read_name(strip_bgr, w, h, line_unit) -> Letters { text, logp, margins, o0 }`.

use crate::{
    ctc::{self, DecodedLetter},
    imgops,
    reader_file::PixelReaderFile,
    reader_quant::ReaderQuant,
};

pub const LINE_UNIT_AT_1440: f64 = 12.0;
const MAX_BASE_WIDTH: i32 = 1024;

/// One O/0 evidence entry: letter index and P(O) vs P(0).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct O0Glyph {
    pub index: usize,
    pub prob_o: f64,
}

/// Decoded name strip, same fields as IRIS `PixelLetters`.
#[derive(Debug, Clone)]
pub struct Letters {
    pub text: String,
    pub logp: f64,
    pub margins: Vec<f64>,
    pub o0: Vec<O0Glyph>,
}

impl Letters {
    pub fn min_margin(&self) -> f64 {
        self.margins.iter().cloned().fold(f64::NAN, f64::min)
    }
}

pub struct PixelReader {
    file: PixelReaderFile,
    quant: ReaderQuant,
    charset: Vec<char>,
    classes: usize,
    reads_names: bool,
}

/// `PixelReader.LineUnit`: the line unit for a window height.
pub fn line_unit(window_height: i32) -> f64 {
    LINE_UNIT_AT_1440 * window_height as f64 / 1440.0
}

impl PixelReader {
    /// Build from a loaded reader file and its calibration clips.
    pub fn new(file: PixelReaderFile, clips: &[f64]) -> Result<Self, String> {
        let quant = ReaderQuant::new(&file, clips)?;
        let charset: Vec<char> = file.charset.chars().collect();
        let classes = charset.len() + 1;
        let reads_names = charset.iter().any(|c| c.is_ascii_uppercase());
        Ok(Self { file, quant, charset, classes, reads_names })
    }

    pub fn source(&self) -> &PixelReaderFile {
        &self.file
    }

    pub fn classes(&self) -> usize {
        self.classes
    }

    pub fn reads_names(&self) -> bool {
        self.reads_names
    }

    /// Crop the strip (IRIS `PixelReader.Base`): replicate-padded cut around
    /// the ink box, resize to `base_height` rows (Area when shrinking,
    /// Linear otherwise), width padded to a multiple of
    /// `width_multiple / scale`. Returns `Some((padded_width, base_bytes))`
    /// or `None` when the geometry does not fit.
    pub fn base(&self, image: &[u8], w: i32, h: i32, ink_left: f64, ink_right: f64, cap_top: f64, line_unit: f64) -> Option<(i32, Vec<u8>)> {
        if w < 1 || h < 1 || image.len() < (w as usize) * (h as usize) * 3 || !(line_unit > 0.0) {
            return None;
        }
        let f = &self.file;
        let x0 = round_half_away(ink_left - f.side * line_unit);
        let y0 = round_half_away(cap_top - f.above * line_unit);
        let x1 = round_half_away(ink_right + 1.0 + f.side * line_unit);
        let y1 = round_half_away(cap_top + f.below * line_unit);
        if (x1 as i64) - (x0 as i64) > MAX_BASE_WIDTH as i64 * 4 || (y1 as i64) - (y0 as i64) > MAX_BASE_WIDTH as i64 || x1 <= x0 || y1 <= y0 {
            return None;
        }
        let pad_left = (-x0).max(0);
        let pad_top = (-y0).max(0);
        let pad_right = (x1 - w).max(0);
        let pad_bottom = (y1 - h).max(0);
        let left = x0.max(0);
        let top = y0.max(0);
        let right = w.min(x1);
        let bottom = h.min(y1);
        if right <= left || bottom <= top {
            return None;
        }
        let cw = (right - left) as usize;
        let ch = (bottom - top) as usize;
        let mut part = vec![0u8; cw * ch * 3];
        let (wu, lu, ru) = (w as usize, left as usize, right as usize);
        for y in 0..ch {
            part[y * cw * 3..(y + 1) * cw * 3].copy_from_slice(&image[((top as usize + y) * wu + lu) * 3..((top as usize + y) * wu + ru) * 3]);
        }
        let (cut_w, cut_h) = (cw as i32 + pad_left as i32 + pad_right as i32, ch as i32 + pad_top as i32 + pad_bottom as i32);
        let mut cut = vec![0u8; (cut_w as usize) * (cut_h as usize) * 3];
        imgops::replicate_border(&part, &mut cut, cw, ch, 3, pad_top as usize, pad_bottom as usize, pad_left as usize, pad_right as usize);
        // resize to base_height rows
        let rows = f.base_height;
        let base_width = ((cut_w as f64 * rows as f64 / cut_h as f64).round().max(8.0)) as i32;
        if base_width > MAX_BASE_WIDTH {
            return None;
        }
        let sized_w;
        let sized_h;
        let sized: Vec<u8>;
        if cut_h != rows as i32 || cut_w != base_width {
            let mut dst = vec![0u8; (base_width as usize) * (rows as usize) * 3];
            if (rows as i32) < cut_h {
                imgops::resize_area(&cut, &mut dst, cut_w as usize, cut_h as usize, base_width as usize, rows as usize, 3);
            } else {
                imgops::resize_linear(&cut, &mut dst, cut_w as usize, cut_h as usize, base_width as usize, rows as usize, 3);
            }
            sized = dst;
            sized_w = base_width;
            sized_h = rows as i32;
        } else {
            sized = cut;
            sized_w = cut_w;
            sized_h = cut_h;
        }
        let multiple = ((f.width_multiple as i64 / f.scale) as i32).max(1);
        let padded_width = (sized_w + multiple - 1) / multiple * multiple;
        if padded_width == sized_w {
            return Some((padded_width, sized));
        }
        let mut padded = vec![0u8; (padded_width as usize) * (sized_h as usize) * 3];
        imgops::replicate_border(&sized, &mut padded, sized_w as usize, sized_h as usize, 3, 0, 0, 0, (padded_width - sized_w) as usize);
        Some((padded_width, padded))
    }

    /// Read a name strip: crop, forward, greedy decode with margins and O/0
    /// evidence. `None` when the geometry or the net rejects the input.
    pub fn read_name(&mut self, strip_bgr: &[u8], w: i32, h: i32, ink_left: f64, ink_right: f64, cap_top: f64, line_unit: f64) -> Option<Letters> {
        let (padded_width, base) = self.base(strip_bgr, w, h, ink_left, ink_right, cap_top, line_unit)?;
        let (logp, steps) = self.quant.run(&base, padded_width)?;
        Some(self.decode(&logp, steps))
    }

    /// Greedy decode of a log-softmax head into `Letters`.
    pub fn decode(&self, logp_rows: &[f64], steps: usize) -> Letters {
        let letters: Vec<DecodedLetter> = ctc::greedy_letters(logp_rows, steps, self.classes);
        let mut text = String::with_capacity(letters.len());
        let mut margins = Vec::with_capacity(letters.len());
        let mut o0 = Vec::new();
        let o_class = self.charset.iter().position(|c| *c == 'O').map(|i| i + 1).unwrap_or(0);
        let zero_class = self.charset.iter().position(|c| *c == '0').map(|i| i + 1).unwrap_or(0);
        for (i, l) in letters.iter().enumerate() {
            let ch = self.charset.get(l.class - 1).copied().unwrap_or('\u{fffd}');
            text.push(ch);
            margins.push(l.margin);
            if (ch == 'O' || ch == '0') && o_class > 0 && zero_class > 0 {
                let lo = logp_rows[l.peak * self.classes + o_class];
                let l0 = logp_rows[l.peak * self.classes + zero_class];
                o0.push(O0Glyph { index: i, prob_o: 1.0 / (1.0 + (l0 - lo).exp()) });
            }
        }
        let logp_total = ctc::logp(logp_rows, steps, self.classes, &letters.iter().map(|l| l.class).collect::<Vec<_>>());
        Letters { text, logp: logp_total, margins, o0 }
    }
}

/// C# `Math.Round(double)`: round to the nearest integer, at .5 away from
/// zero.
fn round_half_away(v: f64) -> i32 {
    let f = v.floor();
    let diff = v - f;
    let n = f as i64;
    let r = if diff > 0.5 || (diff == 0.5 && (v >= 0.0)) {
        n + 1
    } else if diff == 0.5 {
        n
    } else {
        n
    };
    r as i32
}
