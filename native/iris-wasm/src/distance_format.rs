// Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Detection/DistanceFormat.cs) by Wild Knight Squadron, 2026-12-16.
// Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
// SPDX-License-Identifier: GPL-3.0-only
//! Constrained CTC decode for the distance/speed strip
//! (`29.0km [152m/s]`). IRIS `PixelReader.Read(..., distance: true)` uses
//! this instead of unconstrained greedy; the `.dist` golden texts are those
//! strings.

use std::collections::HashMap;

/// Characters the distance DFA accepts, IRIS `DistanceFormat.Alphabet`.
pub const ALPHABET: &str = "0123456789.kms[]/- ";

const BEAM: usize = 60;

/// `^\d{1,4}\.\d(k?m)( \[-?\d{1,4}m/s\])?$` without a regex crate.
fn matches_fmt(s: &str) -> bool {
    let b = s.as_bytes();
    let mut i = 0usize;
    let start = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    let n = i - start;
    if n < 1 || n > 4 {
        return false;
    }
    if i >= b.len() || b[i] != b'.' {
        return false;
    }
    i += 1;
    if i >= b.len() || !b[i].is_ascii_digit() {
        return false;
    }
    i += 1;
    if i < b.len() && b[i] == b'k' {
        i += 1;
    }
    if i >= b.len() || b[i] != b'm' {
        return false;
    }
    i += 1;
    if i == b.len() {
        return true;
    }
    // optional " [-?\d{1,4}m/s]"
    if i + 2 > b.len() || &b[i..i + 2] != b" [" {
        return false;
    }
    i += 2;
    if i < b.len() && b[i] == b'-' {
        i += 1;
    }
    let d0 = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    let dn = i - d0;
    if dn < 1 || dn > 4 {
        return false;
    }
    if i + 4 > b.len() || &b[i..i + 4] != b"m/s]" {
        return false;
    }
    i += 4;
    i == b.len()
}

fn edges() -> HashMap<(i32, char), i32> {
    let mut e = HashMap::new();
    const D: &[char] = &['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
    for i in 0..4 {
        for &d in D {
            e.insert((i, d), i + 1);
        }
    }
    for i in 1..5 {
        e.insert((i, '.'), 5);
    }
    for &d in D {
        e.insert((5, d), 6);
    }
    e.insert((6, 'k'), 7);
    e.insert((6, 'm'), 8);
    e.insert((7, 'm'), 8);
    e.insert((8, ' '), 9);
    e.insert((9, '['), 10);
    e.insert((10, '-'), 11);
    for &d in D {
        e.insert((10, d), 12);
        e.insert((11, d), 12);
        e.insert((12, d), 13);
        e.insert((13, d), 14);
        e.insert((14, d), 15);
    }
    for n in [12, 13, 14, 15] {
        e.insert((n, 'm'), 16);
    }
    e.insert((16, '/'), 17);
    e.insert((17, 's'), 18);
    e.insert((18, ']'), 19);
    e
}

fn is_final(n: i32) -> bool {
    n == 8 || n == 19
}

/// IRIS `PixelCtc.Greedy`: emit a class when it is non-blank and not a
/// repeat of the previous step's class (standard CTC collapse, no peaks).
fn pixel_ctc_greedy(lp: &[f32], steps: usize, classes: usize) -> Vec<usize> {
    let mut r = Vec::new();
    let mut prev = 0usize;
    for t in 0..steps {
        let mut k = 0usize;
        let mut m = lp[t * classes];
        for c in 1..classes {
            let v = lp[t * classes + c];
            if v > m {
                m = v;
                k = c;
            }
        }
        if k != 0 && k != prev {
            r.push(k);
        }
        prev = k;
    }
    r
}

/// IRIS `DistanceFormat.Text`: greedy if it already matches the distance
/// regex, else the DFA-constrained beam.
pub fn text(lp: &[f32], steps: usize, classes: usize, alpha: &str) -> Option<String> {
    let chars: Vec<char> = alpha.chars().collect();
    let greedy: String = pixel_ctc_greedy(lp, steps, classes)
        .into_iter()
        .filter_map(|k| chars.get(k - 1).copied())
        .collect();
    if matches_fmt(&greedy) {
        return Some(greedy);
    }
    constrained(lp, steps, classes, alpha)
}

/// IRIS `DistanceFormat.Constrained` (beam 60).
fn constrained(lp: &[f32], steps: usize, classes: usize, alpha: &str) -> Option<String> {
    let chars: Vec<char> = alpha.chars().collect();
    let edges = edges();
    #[derive(Clone)]
    struct Cand {
        n: i32,
        last: usize,
        sc: f32,
        tx: String,
    }
    let mut st = vec![Cand {
        n: 0,
        last: 0,
        sc: 0.0,
        tx: String::new(),
    }];
    for t in 0..steps {
        let mut index: HashMap<(i32, usize), usize> = HashMap::new();
        let mut nx: Vec<Cand> = Vec::new();
        let offer = |n: i32, last: usize, sc: f32, tx: String, index: &mut HashMap<(i32, usize), usize>, nx: &mut Vec<Cand>| {
            if let Some(&i) = index.get(&(n, last)) {
                if nx[i].sc < sc {
                    nx[i] = Cand { n, last, sc, tx };
                }
            } else {
                index.insert((n, last), nx.len());
                nx.push(Cand { n, last, sc, tx });
            }
        };
        let o = t * classes;
        for s in &st {
            offer(s.n, 0, s.sc + lp[o], s.tx.clone(), &mut index, &mut nx);
            if s.last != 0 {
                offer(
                    s.n,
                    s.last,
                    s.sc + lp[o + s.last],
                    s.tx.clone(),
                    &mut index,
                    &mut nx,
                );
            }
            for k in 1..=chars.len() {
                if k == s.last {
                    continue;
                }
                let ch = chars[k - 1];
                if let Some(&m) = edges.get(&(s.n, ch)) {
                    let mut tx = s.tx.clone();
                    tx.push(ch);
                    offer(m, k, s.sc + lp[o + k], tx, &mut index, &mut nx);
                }
            }
        }
        nx.sort_by(|a, b| b.sc.partial_cmp(&a.sc).unwrap_or(std::cmp::Ordering::Equal));
        nx.truncate(BEAM);
        st = nx;
    }
    let mut best: Option<String> = None;
    let mut bs = f32::NEG_INFINITY;
    for s in &st {
        if !is_final(s.n) {
            continue;
        }
        let take = match &best {
            None => true,
            Some(cur) => s.sc > bs || (s.sc == bs && s.tx.as_str() > cur.as_str()),
        };
        if take {
            best = Some(s.tx.clone());
            bs = s.sc;
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fmt_accepts_iris_distance_strings() {
        assert!(matches_fmt("29.0km [152m/s]"));
        assert!(matches_fmt("23.3km [-76m/s]"));
        assert!(matches_fmt("551.5m"));
        assert!(matches_fmt("8.7km"));
        assert!(!matches_fmt("THOIB1"));
        assert!(!matches_fmt("29.Okm[15.2ms]"));
        assert!(!matches_fmt("551_5m"));
    }
}
