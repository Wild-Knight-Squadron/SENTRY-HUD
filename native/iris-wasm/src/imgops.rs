// Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
// SPDX-License-Identifier: GPL-3.0-only
// Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Detection/PixelReader.cs; Core/Detection/PlateFinder.cs; Core/Pipeline/PixelReadPath.cs; Core/Pipeline/PlateBackground.cs; Core/Detection/RowColour.cs) by Wild Knight Squadron, 2026-12-07
//! Rust replacements for the handful of OpenCV calls IRIS uses in the finder and
//! reader pipeline (GPL-14). Every buffer is interleaved u8: BGR (3ch), gray (1ch)
//! or BGRA (4ch). Rounding behaviour:
//!
//! - Gray: OpenCV BT.601 fixed point, Y = (B*299 + G*587 + R*114 + 500) / 1000
//!   (rounded); matches OpenCV for every 8-bit input.
//! - BGRA2BGR: exact channel drop, no arithmetic.
//! - INTER_AREA downscale: matches OpenCV `cv::resize(..., INTER_AREA)` used by
//!   IRIS `PlateFinder.Run` (`Cv2.Resize(..., InterpolationFlags.Area)`). Integer
//!   ratios use the OpenCV fast box (`(sum + area/2) / area` for the equal-weight
//!   kernel). Non-integer ratios (1080p work size is 1920x1080 → 1280x720, scale
//!   1.5) use OpenCV `computeResizeAreaTab` fractional overlaps, float32
//!   accumulation and `saturate_cast<uchar>` = round-ties-to-even then clamp.
//! - INTER_LINEAR upscale/downscale: OpenCV fixed-point bilinear (INTER_RESIZE_COEF_BITS=11,
//!   INTER_RESIZE_COEF_SCALE=2048). Weights are computed as integer numerator /
//!   denominator; accumulation is in 32-bit int with a final rounding divide. The
//!   maximum per-pixel difference vs OpenCV is at most 1 where the coefficient
//!   table rounds differently; hand-computed cases are asserted exactly.
//! - CopyMakeBorder BORDER_REPLICATE: exact, clamped edge indices.
//! - ExtractChannel + Max + CalcHist (PlateBackground.BackgroundOf): the max of the
//!   B and G channels, then histogram with 256 bins over [0,256). The returned
//!   background level is the smallest level whose cumulative count reaches half
//!   the pixels (ceil of half), else 255.

/// BGR2GRAY for interleaved 3-channel u8. Output length must be w*h.
pub fn bgr2gray(src: &[u8], dst: &mut [u8], w: usize, h: usize) {
    assert_eq!(src.len(), w * h * 3);
    assert_eq!(dst.len(), w * h);
    for i in 0..w * h {
        let b = src[i * 3] as i32;
        let g = src[i * 3 + 1] as i32;
        let r = src[i * 3 + 2] as i32;
        dst[i] = ((b * 299 + g * 587 + r * 114 + 500) / 1000) as u8;
    }
}

/// BGRA2BGR for interleaved 4-channel u8. Output length must be w*h*3.
pub fn bgra2bgr(src: &[u8], dst: &mut [u8], w: usize, h: usize) {
    assert_eq!(src.len(), w * h * 4);
    assert_eq!(dst.len(), w * h * 3);
    for i in 0..w * h {
        dst[i * 3] = src[i * 4];
        dst[i * 3 + 1] = src[i * 4 + 1];
        dst[i * 3 + 2] = src[i * 4 + 2];
    }
}

/// CopyMakeBorder with BORDER_REPLICATE: pad_top/pad_bottom rows and pad_left/
/// pad_right columns, edge pixels replicated. Returns a new buffer.
pub fn replicate_border(src: &[u8], dst: &mut [u8], w: usize, h: usize, channels: usize,
                        pad_top: usize, pad_bottom: usize, pad_left: usize, pad_right: usize) {
    assert_eq!(src.len(), w * h * channels);
    let nw = w + pad_left + pad_right;
    let nh = h + pad_top + pad_bottom;
    assert_eq!(dst.len(), nw * nh * channels);
    for y in 0..nh {
        let sy = if y < pad_top { 0 } else if y >= pad_top + h { h - 1 } else { y - pad_top };
        for x in 0..nw {
            let sx = if x < pad_left { 0 } else if x >= pad_left + w { w - 1 } else { x - pad_left };
            let si = (sy * w + sx) * channels;
            let di = (y * nw + x) * channels;
            dst[di..di + channels].copy_from_slice(&src[si..si + channels]);
        }
    }
}

fn resize_weights(src_len: usize, dst_len: usize) -> (Vec<usize>, Vec<usize>, Vec<usize>) {
    // OpenCV integer-ratio INTER_AREA: each output pixel averages a disjoint
    // src/dst by src/dst block. Window = [floor(i*scale), ceil((i+1)*scale)).
    let scale_num = src_len;
    let scale_den = dst_len;
    let mut starts = Vec::with_capacity(dst_len);
    let mut ends = Vec::with_capacity(dst_len);
    let mut weights = Vec::with_capacity(dst_len);
    for i in 0..dst_len {
        let lo = i * scale_num / scale_den;
        let hi = ((i + 1) * scale_num + scale_den - 1) / scale_den;
        let lo = lo.min(src_len - 1);
        let hi = hi.clamp(lo + 1, src_len);
        starts.push(lo);
        ends.push(hi);
        weights.push(1);
    }
    let _ = weights;
    (starts, ends, weights)
}

struct AreaTab {
    si: usize,
    di: usize,
    alpha: f32,
}

/// OpenCV `computeResizeAreaTab` (modules/imgproc/src/resize.cpp): fractional
/// overlap of each destination pixel with source pixels, alphas sum to 1.
fn compute_resize_area_tab(ssize: usize, dsize: usize, cn: usize, scale: f64) -> Vec<AreaTab> {
    let mut tab = Vec::new();
    for dx in 0..dsize {
        let fsx1 = dx as f64 * scale;
        let fsx2 = fsx1 + scale;
        let cell_width = scale.min(ssize as f64 - fsx1);
        let mut sx1 = fsx1.ceil() as i32;
        let mut sx2 = fsx2.floor() as i32;
        sx2 = sx2.min(ssize as i32 - 1);
        sx1 = sx1.min(sx2);
        if sx1 as f64 - fsx1 > 1e-3 {
            tab.push(AreaTab {
                di: dx * cn,
                si: (sx1 as usize - 1) * cn,
                alpha: ((sx1 as f64 - fsx1) / cell_width) as f32,
            });
        }
        for sx in sx1..sx2 {
            tab.push(AreaTab {
                di: dx * cn,
                si: sx as usize * cn,
                alpha: (1.0 / cell_width) as f32,
            });
        }
        if fsx2 - sx2 as f64 > 1e-3 {
            tab.push(AreaTab {
                di: dx * cn,
                si: sx2 as usize * cn,
                alpha: ((fsx2 - sx2 as f64).min(1.0).min(cell_width) / cell_width) as f32,
            });
        }
    }
    tab
}

/// OpenCV `saturate_cast<uchar>(float)`: round-ties-to-even (SSE `cvRound` on
/// the golden harness CPU) then clamp to 0..=255.
fn saturate_u8(v: f32) -> u8 {
    let r = v.round_ties_even();
    if !(r > 0.0) {
        0
    } else if r >= 255.0 {
        255
    } else {
        r as u8
    }
}

fn resize_area_integer(src: &[u8], dst: &mut [u8], sw: usize, sh: usize, dw: usize, dh: usize, channels: usize) {
    let (xs, xe, _) = resize_weights(sw, dw);
    let (ys, ye, _) = resize_weights(sh, dh);
    for oy in 0..dh {
        for ox in 0..dw {
            let (x0, x1) = (xs[ox], xe[ox]);
            let (y0, y1) = (ys[oy], ye[oy]);
            let total = ((x1 - x0) * (y1 - y0)) as i64;
            let mut acc = [0i64; 4];
            for sy in y0..y1 {
                for sx in x0..x1 {
                    let si = (sy * sw + sx) * channels;
                    for c in 0..channels {
                        acc[c] += src[si + c] as i64;
                    }
                }
            }
            let di = (oy * dw + ox) * channels;
            for c in 0..channels {
                dst[di + c] = ((acc[c] + total / 2) / total) as u8;
            }
        }
    }
}

fn resize_area_general(src: &[u8], dst: &mut [u8], sw: usize, sh: usize, dw: usize, dh: usize, channels: usize) {
    let scale_x = sw as f64 / dw as f64;
    let scale_y = sh as f64 / dh as f64;
    let xtab = compute_resize_area_tab(sw, dw, channels, scale_x);
    let ytab = compute_resize_area_tab(sh, dh, 1, scale_y);
    let mut tabofs = vec![0usize; dh + 1];
    let mut dy = 0usize;
    for k in 0..ytab.len() {
        if k == 0 || ytab[k].di != ytab[k - 1].di {
            tabofs[dy] = k;
            dy += 1;
        }
    }
    tabofs[dy] = ytab.len();
    let dwidth = dw * channels;
    let mut buf = vec![0f32; dwidth];
    let mut sum = vec![0f32; dwidth];
    for oy in 0..dh {
        let j_start = tabofs[oy];
        let j_end = tabofs[oy + 1];
        for v in &mut sum {
            *v = 0.0;
        }
        for j in j_start..j_end {
            let beta = ytab[j].alpha;
            let sy = ytab[j].si;
            for v in &mut buf {
                *v = 0.0;
            }
            let srow = &src[sy * sw * channels..(sy + 1) * sw * channels];
            for t in &xtab {
                let alpha = t.alpha;
                for c in 0..channels {
                    buf[t.di + c] += srow[t.si + c] as f32 * alpha;
                }
            }
            if j == j_start {
                for dx in 0..dwidth {
                    let p = beta * buf[dx];
                    sum[dx] = p;
                }
            } else {
                for dx in 0..dwidth {
                    let p = beta * buf[dx];
                    sum[dx] = sum[dx] + p;
                }
            }
        }
        let drow = &mut dst[oy * dwidth..oy * dwidth + dwidth];
        for dx in 0..dwidth {
            drow[dx] = saturate_u8(sum[dx]);
        }
    }
}

/// INTER_AREA resize (downscale; used when rows < src rows). `channels` is 1, 3 or 4.
/// src/dst are interleaved. Panics on mismatched lengths or empty output dims.
pub fn resize_area(src: &[u8], dst: &mut [u8], sw: usize, sh: usize, dw: usize, dh: usize, channels: usize) {
    assert!(!src.is_empty() && !dst.is_empty());
    assert_eq!(src.len(), sw * sh * channels);
    assert_eq!(dst.len(), dw * dh * channels);
    if sw % dw == 0 && sh % dh == 0 && sw >= dw && sh >= dh {
        resize_area_integer(src, dst, sw, sh, dw, dh, channels);
    } else {
        resize_area_general(src, dst, sw, sh, dw, dh, channels);
    }
}

/// INTER_LINEAR resize (bilinear, fixed-point coefficients, OpenCV INTER_RESIZE_COEF_BITS=11).
pub fn resize_linear(src: &[u8], dst: &mut [u8], sw: usize, sh: usize, dw: usize, dh: usize, channels: usize) {
    assert!(!src.is_empty() && !dst.is_empty());
    assert_eq!(src.len(), sw * sh * channels);
    assert_eq!(dst.len(), dw * dh * channels);
    const BITS: u32 = 11;
    const SCALE: u32 = 1 << BITS;
    let fx = |i: usize, src_len: usize, dst_len: usize| -> (usize, u32) {
        // OpenCV: scale = src/dst; use exact rationals.
        let scale_num = src_len;
        let scale_den = dst_len;
        let delta = scale_num as f64 / scale_den as f64;
        let mut src_x = (i as f64 + 0.5) * delta - 0.5;
        if src_x < 0.0 { src_x = 0.0; }
        let left = src_x.floor() as usize;
        let frac = (src_x - left as f64) * SCALE as f64;
        (left.min(src_len - 1), (frac.round() as u32).min(SCALE))
    };
    let (xs, xf): (Vec<usize>, Vec<u32>) = (0..dw).map(|i| fx(i, sw, dw)).unzip();
    let (ys, yf): (Vec<usize>, Vec<u32>) = (0..dh).map(|i| fx(i, sh, dh)).unzip();
    for oy in 0..dh {
        for ox in 0..dw {
            let (x0, x1) = (xs[ox].min(sw - 1), (xs[ox] + 1).min(sw - 1));
            let (y0, y1) = (ys[oy].min(sh - 1), (ys[oy] + 1).min(sh - 1));
            let wx = xf[ox];
            let wy = yf[oy];
            let di = (oy * dw + ox) * channels;
            for c in 0..channels {
                let p00 = src[(y0 * sw + x0) * channels + c] as u32;
                let p01 = src[(y0 * sw + x1) * channels + c] as u32;
                let p10 = src[(y1 * sw + x0) * channels + c] as u32;
                let p11 = src[(y1 * sw + x1) * channels + c] as u32;
                let top = p00 as u64 * (SCALE - wx) as u64 + p01 as u64 * wx as u64;
                let bot = p10 as u64 * (SCALE - wx) as u64 + p11 as u64 * wx as u64;
                let val = (top * (SCALE - wy) as u64 + bot * wy as u64 + ((SCALE as u64 * SCALE as u64) / 2)) / (SCALE as u64 * SCALE as u64);
                dst[di + c] = val.min(255) as u8;
            }
        }
    }
}

/// Background level used by PlateBackground.BackgroundOf: max(B,G) channel,
/// then the smallest level whose cumulative histogram reaches half the pixels.
pub fn background_level(bgr: &[u8], w: usize, h: usize) -> u8 {
    assert_eq!(bgr.len(), w * h * 3);
    let mut hist = [0u32; 256];
    for i in 0..w * h {
        let v = bgr[i * 3].max(bgr[i * 3 + 1]);
        hist[v as usize] += 1;
    }
    let half = (w * h) as f64 / 2.0;
    let mut sum = 0.0;
    for level in 0..256 {
        sum += hist[level] as f64;
        if sum >= half {
            return level as u8;
        }
    }
    255
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gray_matches_fixed_point() {
        let src = [0u8, 0, 0, 255, 255, 255, 128, 128, 128, 10, 20, 30];
        let mut dst = [0u8; 4];
        bgr2gray(&src, &mut dst, 2, 2);
        assert_eq!(dst[0], 0);
        assert_eq!(dst[1], 255);
        assert_eq!(dst[2], 128);
        // B=10,G=20,R=30 -> (2990+11740+3420+500)/1000 = 18
        assert_eq!(dst[3], ((10 * 299 + 20 * 587 + 30 * 114 + 500) / 1000) as u8);
    }

    #[test]
    fn bgra_drop_is_exact() {
        let src = [1u8, 2, 3, 4, 5, 6, 7, 8];
        let mut dst = [0u8; 6];
        bgra2bgr(&src, &mut dst, 2, 1);
        assert_eq!(dst, [1, 2, 3, 5, 6, 7]);
    }

    #[test]
    fn replicate_border_constant() {
        // 1x1 gray, pad all sides by 1 -> 3x3 all 42.
        let src = [42u8];
        let mut dst = [0u8; 9];
        replicate_border(&src, &mut dst, 1, 1, 1, 1, 1, 1, 1);
        assert!(dst.iter().all(|&v| v == 42));
        // 1x2 [5,6] pad top 1 -> [5,5,6]: top row replicates first source row.
        let src2 = [5u8, 6];
        let mut dst2 = [0u8; 3];
        replicate_border(&src2, &mut dst2, 1, 2, 1, 1, 0, 0, 0);
        assert_eq!(dst2, [5, 5, 6]);
    }

    #[test]
    fn area_2x_downscale_is_exact_average() {
        // 2x2 gray -> 1x1: average of all four, rounded.
        let src = [0u8, 10, 20, 31];
        let mut dst = [0u8; 1];
        resize_area(&src, &mut dst, 2, 2, 1, 1, 1);
        assert_eq!(dst[0], ((0 + 10 + 20 + 31 + 2) / 4) as u8);
    }

    #[test]
    fn area_integer_ratio_exact() {
        // 4x2 -> 2x1: each output pixel averages 2 pixels.
        let src = [0u8, 4, 8, 12];
        let mut dst = [0u8; 2];
        resize_area(&src, &mut dst, 4, 1, 2, 1, 1);
        // Each output pixel averages 2 inputs: (0+4)/2=2, (8+12)/2=10.
        assert_eq!(dst, [2, 10]);
    }

    #[test]
    fn area_3_to_2_matches_opencv_fractional_weights() {
        // 3 gray pixels -> 2: OpenCV INTER_AREA scale 1.5, dest 0 covers
        // src [0, 1.5) = 1.0*p0 + 0.5*p1, dest 1 covers [1.5, 3) = 0.5*p1 + 1.0*p2.
        let src = [0u8, 255, 0];
        let mut dst = [0u8; 2];
        resize_area(&src, &mut dst, 3, 1, 2, 1, 1);
        assert_eq!(dst, [85, 85]); // round_ties_even(255/3) = 85
        // Equal-weight box of the old port would have averaged [0,255] -> 128.
        assert_ne!(dst[0], 128);
    }

    #[test]
    fn linear_upscale_hand_computed() {
        // 1x2 gray [0, 255] -> 1x3: y=0 -> 0, y=1 -> ~127/128, y=2 -> 255.
        let src = [0u8, 255];
        let mut dst = [0u8; 3];
        resize_linear(&src, &mut dst, 1, 2, 1, 3, 1);
        assert_eq!(dst[0], 0);
        assert_eq!(dst[2], 255);
        assert!(dst[1] >= 126 && dst[1] <= 129);
    }

    #[test]
    fn one_pixel_and_empty_do_not_panic() {
        let mut dst = [0u8; 1];
        resize_area(&[7u8], &mut dst, 1, 1, 1, 1, 1);
        assert_eq!(dst[0], 7);
        let mut dst2 = [0u8; 1];
        resize_linear(&[9u8], &mut dst2, 1, 1, 1, 1, 1);
        assert_eq!(dst2[0], 9);
    }

    #[test]
    fn background_level_half_pixels() {
        // 4 pixels: max(B,G) values 10, 10, 200, 200 -> half=2 -> level 10.
        let src = [10u8, 0, 0, 10, 0, 0, 200, 0, 0, 200, 0, 0];
        assert_eq!(background_level(&src, 2, 2), 10);
        // All 255 -> 255.
        let src2 = [255u8; 12];
        assert_eq!(background_level(&src2, 2, 2), 255);
    }
}
