// Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Detection/Quant8.cs) by Wild Knight Squadron, 2026-12-07
// Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
// SPDX-License-Identifier: GPL-3.0-only
//! wasm simd128 convolution row kernel.
//!
//! IRIS's AVX2 path uses `MultiplyAddAdjacent` twice (maddubs then madd with
//! ones), which saturates to int16. wasm has no maddubs, so this port widens
//! the unsigned input bytes to i16 and the signed weights to i16 by zeroing
//! all but the first lane of one i32x4 splat of the 4 bytes, then uses
//! `i32x4.dot_i16x8`, which adds adjacent i16 pairs in exact int32
//! arithmetic.
//!
//! Saturation analysis (why the paths are bit-identical): activations are
//! quantised to `[0, ActMax]` with `ActMax = 127`, and weights are bounded by
//! `WeightMax = 127` (or `FirstWeightMax = 64` for the first layer). The
//! largest possible int16 pair sum is therefore
//!   - 127 * (127 + 127) = 32258  (WeightMax = 127, inputMax = 127)
//!   - 255 * (64 + 64)    = 32640  (FirstWeightMax = 64, raw input byte 255)
//! both below int16::MAX = 32767, so the AVX2 maddubs never saturates and the
//! exact int32 `dot_i16x8` products equal the scalar int32 accumulation.
//! `Quantise` rejects any weight pair that would exceed this bound. The
//! extreme-value tests in `tests/kernel_parity.rs` exercise both bounds.

use crate::quant8::{Buf, Layer};

/// Convolution row kernel for one output row, identical result to
/// `kernel_scalar::row_scalar`. Behind `cfg(target_feature = "simd128")`; on
/// other targets it delegates to the scalar reference so the parity tests
/// still compile and pass everywhere.
#[cfg(target_feature = "simd128")]
pub fn row_vector(q: &mut Layer, b: &Buf, y: i32) {
    use core::arch::wasm32::*;
    let groups = (q.ip / 4) as usize;
    let rs = b.row_stride();
    for x in 0..q.wo {
        for o in 0..q.op {
            let mut acc = 0i32;
            if (o as i32) < q.o {
                for a in 0..q.kh {
                    let row = ((y * q.sy + a * q.dy) * rs) as usize;
                    for c in 0..q.kw {
                        let p = row + ((x * q.sx + c * q.dx) * b.c) as usize;
                        for g in 0..groups {
                            // 4 unsigned input bytes -> i16 lanes. The splat
                            // repeats the 4 bytes, so the lanes above the
                            // first 4 are duplicates, not zeroed; only the
                            // low 4 lanes carry data.
                            let xw = u32::from_le_bytes(
                                b.a[p + 4 * g..p + 4 * g + 4].try_into().unwrap(),
                            ) as i32;
                            let xi = i16x8_extmul_low_u8x16(
                                i32x4_splat(xw),
                                i32x4_splat(0x0101_0101),
                            );
                            // 4 signed weights -> i16 lanes. The splat
                            // repeats the 4 bytes, so the lanes above the
                            // first 4 are duplicates, not zeroed; only the
                            // low 4 lanes carry data. w8 packs 4 input
                            // channels per lane:
                            // (((a*kw + c)*groups + i/4)*op + o)*4 + i%4.
                            let base =
                                (((a * q.kw + c) * q.ip / 4 + g as i32) * q.op + o) as usize * 4;
                            let wb = [
                                q.w8[base] as u8,
                                q.w8[base + 1] as u8,
                                q.w8[base + 2] as u8,
                                q.w8[base + 3] as u8,
                            ];
                            let ww = u32::from_le_bytes(wb) as i32;
                            let wi = i16x8_extmul_low_i8x16(
                                i32x4_splat(ww),
                                i32x4_splat(0x0101_0101),
                            );
                            let prod = i32x4_dot_i16x8(xi, wi);
                            acc +=
                                i32x4_extract_lane::<0>(prod) + i32x4_extract_lane::<1>(prod);
                        }
                    }
                }
            }
            q.acc[(x * q.op + o) as usize] = acc;
        }
    }
}

#[cfg(not(target_feature = "simd128"))]
pub fn row_vector(q: &mut Layer, b: &Buf, y: i32) {
    crate::kernel_scalar::row_scalar(q, b, y);
}
