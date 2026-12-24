// Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Detection/Quant8.cs) by Wild Knight Squadron, 2026-12-07
// Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
// SPDX-License-Identifier: GPL-3.0-only
//! Quantised (int8) convolution data model: buffers, layers, weight
//! quantisation and the saturation guard from IRIS `Quant8`. The convolution
//! kernels themselves live in `kernel_scalar` (portable reference) and
//! `kernel_simd` (wasm simd128 path).

pub const ACT_MAX: i32 = 127;
pub const WEIGHT_MAX: i32 = 127;
pub const FIRST_WEIGHT_MAX: i32 = 64;

/// Activation buffer, mirrors IRIS `Quant8.Buf`.
#[derive(Debug, Clone)]
pub struct Buf {
    pub h: i32,
    pub w: i32,
    pub c: i32,
    pub py: i32,
    pub px: i32,
    pub hb: i32,
    pub wb: i32,
    pub zp: i32,
    pub scale: f32,
    pub a: Vec<u8>,
}

impl Buf {
    pub fn row_stride(&self) -> i32 {
        self.wb * self.c
    }
    pub fn off(&self, y: i32, x: i32) -> usize {
        (((y + self.py) * self.row_stride() + (x + self.px) * self.c) as usize)
    }
}

/// Convolution layer, mirrors IRIS `Quant8.Layer`. `Op`/`Ip` are the padded
/// channel counts used by the packed weight layout.
#[derive(Debug, Clone)]
pub struct Layer {
    pub o: i32,
    pub op: i32,
    pub i: i32,
    pub ip: i32,
    pub kh: i32,
    pub kw: i32,
    pub sy: i32,
    pub sx: i32,
    pub py: i32,
    pub px: i32,
    pub dy: i32,
    pub dx: i32,
    pub ho: i32,
    pub wo: i32,
    pub wo_r: i32,
    pub relu: bool,
    pub residual: bool,
    pub wq: Vec<i8>,
    pub w8: Vec<i8>,
    pub m: Vec<f32>,
    pub cb: Vec<f32>,
    pub acc: Vec<i32>,
}

/// Round half to even (C# `Math.Round(..., MidpointRounding.ToEven)`), then
/// clamp to `[lo, hi]`.
pub fn clamp_round_half_even(v: f64, lo: i64, hi: i64) -> i64 {
    let f = v.floor();
    let diff = v - f;
    let mut n = f as i64;
    if diff > 0.5 {
        n += 1;
    } else if diff == 0.5 && n % 2 != 0 {
        n += 1;
    }
    n.clamp(lo, hi)
}

/// Port of `Quant8.Quantise`: quantise weights per output channel, pack them
/// into the SIMD-friendly `W8` layout, and reject weight pairs whose int16
/// pair sum could saturate.
pub fn quantise(
    w: &[f32],
    b: &[f32],
    q: &mut Layer,
    input: &Buf,
    weight_max: i32,
    input_max: i32,
) -> Result<(), String> {
    let taps = (q.kh * q.kw) as usize;
    let per = (q.i * q.kh * q.kw) as usize;
    let oc = q.o as usize;
    let op = q.op as usize;
    q.wq = vec![0i8; oc * per];
    q.m = vec![0f32; op];
    q.cb = vec![0f32; op];
    for o in 0..oc {
        let mut max = 0f64;
        for k in 0..per {
            max = max.max((w[o * per + k] as f64).abs());
        }
        let scale = if max > 0.0 {
            max / weight_max as f64
        } else {
            1.0
        };
        let mut sum: i64 = 0;
        for k in 0..per {
            let v = clamp_round_half_even(
                w[o * per + k] as f64 / scale,
                -(weight_max as i64),
                weight_max as i64,
            );
            q.wq[o * per + k] = v as i8;
            sum += v;
        }
        q.m[o] = (input.scale as f64 * scale) as f32;
        q.cb[o] = (b[o] as f64
            - input.scale as f64 * scale * input.zp as f64 * sum as f64) as f32;
    }

    let groups = (q.ip / 4) as usize;
    q.w8 = vec![0i8; taps * groups * op * 4 + 64];
    for a in 0..q.kh {
        for c in 0..q.kw {
            for i in 0..q.i {
                for o in 0..oc {
                    q.w8[((((a * q.kw + c) * groups as i32 + i / 4) * q.op + o as i32) as usize) * 4
                        + (i % 4) as usize] = q.wq[((o * q.i as usize + i as usize) * q.kh as usize + a as usize) * q.kw as usize + c as usize];
                }
            }
        }
    }

    for t in 0..(taps * groups) {
        for o in 0..oc {
            for pair in 0..2 {
                let w0 = q.w8[(t * op + o) * 4 + 2 * pair] as i32;
                let w1 = q.w8[(t * op + o) * 4 + 2 * pair + 1] as i32;
                let pos = input_max * (w0.max(0) + w1.max(0));
                let neg = input_max * ((-w0).max(0) + (-w1).max(0));
                if pos > i16::MAX as i32 || neg > i16::MAX as i32 {
                    return Err("the network's 8-bit weights could saturate".to_string());
                }
            }
        }
    }
    Ok(())
}
