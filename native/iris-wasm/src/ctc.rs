// Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Detection/PixelReader.cs) by Wild Knight Squadron, 2026-12-09
// Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
// SPDX-License-Identifier: GPL-3.0-only
//! CTC helpers ported from IRIS `PixelReader`: greedy decode (blank collapse,
//! repeat runs, peak step), per-letter confidence margins in nats, and the
//! forced-decode log-probability `PixelCtc.LogP` stand-in.

/// One decoded letter: class (0 = blank), the step where its score peaks, and
/// the margin `logp[peak,k] - max(other logp at peak)` in nats.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DecodedLetter {
    pub class: usize,
    pub peak: usize,
    pub margin: f64,
}

fn best(lp: &[f64], step: usize, classes: usize) -> usize {
    let mut best = 0usize;
    for c in 1..classes {
        let i = step * classes + c;
        if i < lp.len() && lp[i] > lp[step * classes + best] {
            best = c;
        }
    }
    best
}

/// Greedy CTC decode: collapse blanks, group repeated classes, take the peak
/// step of each run and its margin. Class 0 is the blank class and never a
/// letter.
pub fn greedy_letters(lp: &[f64], steps: usize, classes: usize) -> Vec<DecodedLetter> {
    let mut letters = Vec::new();
    let mut t = 0usize;
    while t < steps {
        let k = best(lp, t, classes);
        if k == 0 {
            t += 1;
            continue;
        }
        let mut last = t;
        while last + 1 < steps && best(lp, last + 1, classes) == k {
            last += 1;
        }
        let mut peak = t;
        for step in (t + 1)..=last {
            if lp[step * classes + k] > lp[peak * classes + k] {
                peak = step;
            }
        }
        let mut other = f64::NEG_INFINITY;
        for c in 1..classes {
            if c != k && lp[peak * classes + c] > other {
                other = lp[peak * classes + c];
            }
        }
        letters.push(DecodedLetter { class: k, peak, margin: lp[peak * classes + k] - other });
        t = last + 1;
    }
    letters
}

/// Greedy decode to text plus the least letter margin (NaN for empty text).
pub fn greedy(lp: &[f64], steps: usize, classes: usize, charset: &str) -> (String, f64) {
    let mut text = String::new();
    let mut least = f64::NAN;
    let chars: Vec<char> = charset.chars().collect();
    for l in greedy_letters(lp, steps, classes) {
        least = if least.is_nan() { l.margin } else { least.min(l.margin) };
        if l.class >= 1 && l.class - 1 < chars.len() {
            text.push(chars[l.class - 1]);
        }
    }
    (text, least)
}

/// `PixelCtc.LogP`: log-probability of the label sequence under CTC
/// (blank = class 0), by the standard forward DP over 2n+1 states. Labels
/// are 1-based class ids. An empty label list returns the sum of the blank
/// log-probabilities (all-blank path).
pub fn logp(lp: &[f64], steps: usize, classes: usize, labels: &[usize]) -> f64 {
    let n = labels.len();
    if n == 0 {
        let mut s0 = 0.0;
        for t in 0..steps {
            s0 += lp[t * classes];
        }
        return s0;
    }
    if steps < n {
        return f64::NEG_INFINITY;
    }
    let s_count = 2 * n + 1;
    let mut a = vec![f64::NEG_INFINITY; s_count];
    let mut b = vec![f64::NEG_INFINITY; s_count];
    a[0] = lp[0];
    a[1] = lp[labels[0]];
    for t in 1..steps {
        for s in 0..s_count {
            let k = if s % 2 == 0 { 0 } else { labels[s / 2] };
            let mut v = a[s];
            if s >= 1 {
                v = logadd(v, a[s - 1]);
            }
            if s >= 2 && k != 0 && labels[s / 2] != labels[s / 2 - 1] {
                v = logadd(v, a[s - 2]);
            }
            b[s] = v + lp[t * classes + k];
        }
        std::mem::swap(&mut a, &mut b);
    }
    logadd(a[s_count - 1], a[s_count - 2])
}

fn logadd(x: f64, y: f64) -> f64 {
    if x == f64::NEG_INFINITY {
        return y;
    }
    if y == f64::NEG_INFINITY {
        return x;
    }
    let m = x.max(y);
    m + ((x - m).exp() + (y - m).exp()).ln()
}
