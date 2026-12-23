// Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Detection/Quant8.cs) by Wild Knight Squadron, 2026-12-07
// Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
// SPDX-License-Identifier: GPL-3.0-only
//! Scalar reference kernels: convolution row, requantise epilogue with
//! residual, and the byte max helper. Compiles on any target; the simd128
//! path in `kernel_simd` must produce bit-identical results (see the
//! saturation analysis in `tests/kernel_parity.rs`).

use crate::quant8::{Buf, Layer, ACT_MAX};

/// Port of `Quant8.RowScalar`: int8 convolutions for one output row into
/// `q.acc` (padded `Op` channels; padded outputs stay zero).
pub fn row_scalar(q: &mut Layer, b: &Buf, y: i32) {
    let rs = b.row_stride();
    for x in 0..q.wo {
        for o in 0..q.op {
            let mut acc = 0i32;
            if o < q.o {
                for a in 0..q.kh {
                    for c in 0..q.kw {
                        let p = ((y * q.sy + a * q.dy) * rs + (x * q.sx + c * q.dx) * b.c) as usize;
                        for i in 0..q.i {
                            acc += q.wq[(((o * q.i + i) * q.kh + a) * q.kw + c) as usize] as i32
                                * b.a[p + i as usize] as i32;
                        }
                    }
                }
            }
            q.acc[(x * q.op + o) as usize] = acc;
        }
    }
}

/// Port of `Quant8.EpilogueScalar`: requantise `q.acc` with per-channel
/// scale/bias, optional ReLU, optional residual add, clamp to `[0, ActMax]`
/// with f32 round-half-to-even (`MathF.Round`).
pub fn epilogue_scalar(q: &Layer, inb: &Buf, outb: &mut Buf, y: i32) {
    let inv_out = 1f32 / outb.scale;
    for x in 0..q.wo {
        let oo = outb.off(y, x);
        let ii = inb.off(y, x);
        for o in 0..q.o {
            let mut v = q.acc[(x * q.op + o) as usize] as f32 * q.m[o as usize] + q.cb[o as usize];
            if q.relu {
                v = v.max(0f32);
            }
            if q.residual {
                v += inb.a[ii + o as usize] as f32 * inb.scale;
            }
            // IRIS EpilogueScalar: (byte)Math.Clamp((int)MathF.Round(v * invOut), 0, ActMax)
            // with MidpointRounding.ToEven on f32. f64 mul drifted Acc on
            // f1440_a.plate0.dist (500/1100 logits, maxabs 479).
            let r = (v * inv_out).round_ties_even() as i32;
            outb.a[oo + o as usize] = r.clamp(0, ACT_MAX) as u8;
        }
    }
}

/// Port of `Quant8.MaxBytes`: elementwise unsigned byte max.
pub fn max_bytes(a: &[u8], ai: usize, b: &[u8], bi: usize, dst: &mut [u8], di: usize, n: usize) {
    for k in 0..n {
        dst[di + k] = a[ai + k].max(b[bi + k]);
    }
}
