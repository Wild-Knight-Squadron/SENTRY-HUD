// Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Detection/FinderFile.cs) by Wild Knight Squadron, 2026-12-05.
// Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
// SPDX-License-Identifier: GPL-3.0-only
use crate::{LoadError, Result};

pub const MAX_LAYERS: usize = 64;
pub const MAX_SIZE: u32 = 4096;
pub const MAX_TEXT_BYTES: u32 = 1 << 20;
pub const MAGIC: &[u8; 8] = b"IRISFD01";
pub const EDGE_HEADS: [&str; 14] = ["r1l","r1r","r1c","r2l","r2r","r2c","r3l","r3r","r3c","endl","endr","endl_dx","endr_dx","end_cap"];
pub const KNOWN_CHANNELS: [&str; 5] = ["B","G","R","max","maxmin"];

#[derive(Debug, Clone, Default)]
pub struct Layer {
    pub name: String, pub o: usize, pub i: usize, pub kh: usize, pub kw: usize,
    pub pad_y: usize, pub pad_x: usize, pub relu: bool, pub residual: bool,
    pub pool_h: usize, pub pool_w: usize, pub stride_y: usize, pub stride_x: usize,
    pub dil_y: usize, pub dil_x: usize, pub w: Vec<f32>, pub b: Vec<f32>,
}

#[derive(Debug, Clone, Default)]
pub struct FinderFile {
    pub version: u32, pub design: String, pub info: String,
    pub line_at_1440: f64, pub work_scale: f64, pub resize: usize, pub channel_order: String,
    pub in_scale: f64, pub in_offset: f64, pub pad_multiple: usize, pub pad_mode: usize,
    pub stride: usize, pub heads: Vec<String>, pub tau: f64, pub points: Vec<(String, f64)>,
    pub merge_dy_lines: f64, pub merge_overlap: f64, pub sg_aspect: f64,
    pub rows_row0: f64, pub rows_pitch: f64, pub rows_half: f64, pub rows_above: f64,
    pub rows_below: f64, pub rows_kernel: f64, pub rows_ink: f64, pub rows_share: f64,
    pub peak_kernel: usize, pub rows_max: usize,
    pub channels: Vec<String>, pub sg_threshold: f64,
    pub end_win_x: f64, pub end_win_y: f64, pub end_tau: f64, pub end_mid: f64,
    pub layers: Vec<Layer>,
}

impl FinderFile {
    pub fn layer_names(&self) -> Vec<String> { self.layers.iter().map(|l| l.name.clone()).collect() }
}

struct Cursor<'a> { b: &'a [u8], p: usize }
impl<'a> Cursor<'a> {
    fn u32(&mut self) -> Result<u32> {
        if self.p + 4 > self.b.len() { return Err(LoadError("the finder file is cut short or damaged".into())); }
        let v = u32::from_le_bytes(self.b[self.p..self.p + 4].try_into().unwrap());
        self.p += 4; Ok(v)
    }
    fn f64(&mut self) -> Result<f64> {
        if self.p + 8 > self.b.len() { return Err(LoadError("the finder file is cut short or damaged".into())); }
        let v = f64::from_le_bytes(self.b[self.p..self.p + 8].try_into().unwrap());
        self.p += 8; Ok(v)
    }
    fn size(&mut self) -> Result<usize> {
        let v = self.u32()?;
        if v > MAX_SIZE { return Err(LoadError("finder file value out of range".into())); }
        Ok(v as usize)
    }
    fn text(&mut self) -> Result<String> {
        let n = self.u32()? as usize;
        if n as u32 > MAX_TEXT_BYTES { return Err(LoadError("finder file text out of range".into())); }
        if self.p + n > self.b.len() { return Err(LoadError("the finder file is cut short or damaged".into())); }
        let s = std::str::from_utf8(&self.b[self.p..self.p + n])
            .map_err(|_| LoadError("finder file text is not valid UTF-8".into()))?;
        self.p += n; Ok(s.to_string())
    }
    fn floats(&mut self, count: usize) -> Result<Vec<f32>> {
        let need = count.checked_mul(4).ok_or_else(|| LoadError("finder file size overflow".into()))?;
        if self.p + need > self.b.len() { return Err(LoadError("the finder file is cut short or damaged".into())); }
        let mut v = Vec::with_capacity(count);
        for k in 0..count {
            v.push(f32::from_le_bytes(self.b[self.p + 4 * k..self.p + 4 * k + 4].try_into().unwrap()));
        }
        self.p += need; Ok(v)
    }
    fn done(&self) -> bool { self.p == self.b.len() }
}

pub fn load(bytes: &[u8]) -> Result<FinderFile> {
    if bytes.len() < 8 || &bytes[0..8] != MAGIC { return Err(LoadError("not a finder file".into())); }
    let mut c = Cursor { b: bytes, p: 8 }; // skip the magic
    let ver = c.u32()?;
    if ver < 1 || ver > 3 { return Err(LoadError("unknown finder file version".into())); }
    let mut f = FinderFile::default();
    f.version = ver;
    f.channels = vec!["B".into(), "G".into(), "R".into()];
    f.design = c.text()?; f.info = c.text()?;
    f.line_at_1440 = c.f64()?; f.work_scale = c.f64()?;
    f.resize = c.size()?;
    f.channel_order = c.text()?;
    f.in_scale = c.f64()?; f.in_offset = c.f64()?;
    f.pad_multiple = c.size()?; f.pad_mode = c.size()?;
    f.stride = c.size()?;
    f.heads = c.text()?.split(',').map(|s| s.to_string()).collect();
    f.tau = c.f64()?;
    let np = c.size()?;
    for _ in 0..np { let name = c.text()?; let v = c.f64()?; f.points.push((name, v)); }
    f.peak_kernel = c.size()?;
    f.merge_dy_lines = c.f64()?; f.merge_overlap = c.f64()?; f.sg_aspect = c.f64()?;
    f.rows_row0 = c.f64()?; f.rows_pitch = c.f64()?; f.rows_half = c.f64()?; f.rows_above = c.f64()?;
    f.rows_below = c.f64()?; f.rows_kernel = c.f64()?; f.rows_ink = c.f64()?; f.rows_share = c.f64()?;
    f.rows_max = c.size()?;
    if ver >= 2 {
        let ch = c.text()?;
        f.channels = ch.split(',').map(|s| s.to_string()).collect();
        f.sg_threshold = c.f64()?;
        if f.channels.is_empty() || f.channels.iter().any(|x| !KNOWN_CHANNELS.contains(&x.as_str()))
            || !(f.sg_threshold > 0.0 && f.sg_threshold < 1.0) {
            return Err(LoadError("finder file channels out of range".into()));
        }
    }
    if ver == 3 {
        f.end_win_x = c.f64()?; f.end_win_y = c.f64()?; f.end_tau = c.f64()?; f.end_mid = c.f64()?;
        if !(f.end_win_x > 0.0 && f.end_win_x <= 16.0) || !(f.end_win_y > 0.0 && f.end_win_y <= 16.0)
            || !(f.end_tau > 0.0 && f.end_tau < 1.0) || !(f.end_mid >= 0.0 && f.end_mid <= 4.0) {
            return Err(LoadError("finder file second step out of range".into()));
        }
    }
    let n = c.size()?;
    if n < 1 || n > MAX_LAYERS || f.resize != 1 || f.channel_order != "BGR" || f.pad_multiple < 1
        || f.pad_mode != 1 || f.stride < 1 || f.peak_kernel % 2 != 1 || !(f.line_at_1440 > 0.0)
        || !(f.work_scale > 0.0) || f.rows_max > 3 {
        return Err(LoadError("finder file header out of range".into()));
    }
    for _ in 0..n {
        let name = c.text()?;
        let kind = c.u32()?;
        let o = c.size()?; let i = c.size()?; let kh = c.size()?; let kw = c.size()?;
        let py = c.size()?; let px = c.size()?;
        let relu = c.u32()?; let res = c.u32()?;
        let ph = c.size()?; let pw = c.size()?; let sy = c.size()?; let sx = c.size()?;
        let dy = c.size()?; let dx = c.size()?;
        if kind != 2 || o < 1 || i < 1 || kh < 1 || kw < 1 || ph != 1 || pw != 1
            || sy < 1 || sx < 1 || dy < 1 || dx < 1 {
            return Err(LoadError("finder layer out of range".into()));
        }
        let wlen = o.checked_mul(i).and_then(|v| v.checked_mul(kh)).and_then(|v| v.checked_mul(kw))
            .ok_or_else(|| LoadError("finder file size overflow".into()))?;
        let w = c.floats(wlen)?;
        let b = c.floats(o)?;
        f.layers.push(Layer { name, o, i, kh, kw, pad_y: py, pad_x: px, relu: relu == 1,
            residual: res == 1, pool_h: ph, pool_w: pw, stride_y: sy, stride_x: sx,
            dil_y: dy, dil_x: dx, w, b });
    }
    if !c.done() { return Err(LoadError("extra bytes after the finder's layers".into())); }
    if f.layers.is_empty() || f.layers.last().unwrap().o != f.heads.len() {
        return Err(LoadError("the last layer does not match the heads".into()));
    }
    let pos = |name: &str| f.heads.iter().position(|h| h == name);
    if f.heads.len() < 5 || f.heads[0] != "heat" || f.heads[1] != "log_w" || f.heads[2] != "log_h"
        || f.heads[3] != "dx" || f.heads[4] != "dy" {
        return Err(LoadError("finder heads out of range".into()));
    }
    if let Some(r0) = pos("rows0") {
        if pos("rows1") != Some(r0 + 1) || pos("rows2") != Some(r0 + 2) || pos("rows3") != Some(r0 + 3) {
            return Err(LoadError("finder heads out of range".into()));
        }
    }
    if ver == 3 {
        let d = pos("dright").ok_or_else(|| LoadError("finder version 3 heads out of range".into()))?;
        let sg = pos("sg").ok_or_else(|| LoadError("finder version 3 heads out of range".into()))?;
        let r0 = pos("rows0").ok_or_else(|| LoadError("finder version 3 heads out of range".into()))?;
        let nt = pos("ntop").ok_or_else(|| LoadError("finder version 3 heads out of range".into()))?;
        if f.heads.len() != d + 1 + EDGE_HEADS.len()
            || !f.heads[d + 1..].iter().map(|s| s.as_str()).eq(EDGE_HEADS.iter().copied()) {
            return Err(LoadError("finder version 3 heads out of range".into()));
        }
        let _ = (sg, r0, nt);
    }
    let mut ch = f.channels.len();
    for l in &f.layers {
        if l.i != ch || (l.residual && (l.o != l.i || l.stride_y != 1 || l.stride_x != 1)) {
            return Err(LoadError(format!("the finder's layer {} does not fit the layers before it", l.name)));
        }
        ch = l.o;
    }
    let mut sy = 1usize; let mut sx = 1usize;
    for l in &f.layers {
        sy = sy.checked_mul(l.stride_y).ok_or_else(|| LoadError("the finder header's stride does not match its layers".into()))?;
        sx = sx.checked_mul(l.stride_x).ok_or_else(|| LoadError("the finder header's stride does not match its layers".into()))?;
    }
    if sy != f.stride || sx != f.stride {
        return Err(LoadError("the finder header's stride does not match its layers".into()));
    }
    Ok(f)
}

pub fn load_file(path: &str) -> Result<FinderFile> {
    let bytes = std::fs::read(path).map_err(|e| LoadError(format!("cannot read finder file: {}", e)))?;
    load(&bytes)
}
