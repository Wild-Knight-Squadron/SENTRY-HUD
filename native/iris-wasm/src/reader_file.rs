// Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Detection/PixelReader.cs) by Wild Knight Squadron, 2026-12-05.
// Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
// SPDX-License-Identifier: GPL-3.0-only
use crate::{LoadError, Result};

pub const MAX_LAYERS: usize = 64;
pub const MAX_SIZE: u32 = 4096;
pub const MAX_TEXT_BYTES: u32 = 1 << 20;
pub const MAGIC: &[u8; 8] = b"IRISPR01";

#[derive(Debug, Clone, Default)]
pub struct Layer {
    pub name: String, pub o: usize, pub i: usize, pub kh: usize, pub kw: usize,
    pub pad_y: usize, pub pad_x: usize, pub relu: bool, pub residual: bool,
    pub pool_h: usize, pub pool_w: usize, pub w: Vec<f32>, pub b: Vec<f32>,
}

#[derive(Debug, Clone)]
pub struct RawRule { pub in_scale: f64, pub zero_point: i64, pub scale: i64, pub base_height: i64 }

#[derive(Debug, Clone, Default)]
pub struct PixelReaderFile {
    pub design: String, pub info: String, pub charset: String, pub height: usize,
    pub width_multiple: usize, pub above: f64, pub below: f64, pub side: f64,
    pub std_floor: f64, pub cut_a: f64, pub cut_b: f64, pub layers: Vec<Layer>,
    pub raw: Option<RawRule>, pub in_scale: f64, pub zero_point: i64,
    pub scale: i64, pub base_height: i64,
}

impl PixelReaderFile {
    pub fn layer_names(&self) -> Vec<String> { self.layers.iter().map(|l| l.name.clone()).collect() }
    pub fn charset_len(&self) -> usize { self.charset.chars().count() }
}

struct Cursor<'a> { b: &'a [u8], p: usize }
impl<'a> Cursor<'a> {
    fn u32(&mut self) -> Result<u32> {
        if self.p + 4 > self.b.len() { return Err(LoadError("the pixel reader file is cut short or damaged".into())); }
        let v = u32::from_le_bytes(self.b[self.p..self.p + 4].try_into().unwrap());
        self.p += 4; Ok(v)
    }
    fn f64(&mut self) -> Result<f64> {
        if self.p + 8 > self.b.len() { return Err(LoadError("the pixel reader file is cut short or damaged".into())); }
        let v = f64::from_le_bytes(self.b[self.p..self.p + 8].try_into().unwrap());
        self.p += 8; Ok(v)
    }
    fn size(&mut self) -> Result<usize> {
        let v = self.u32()?;
        if v > MAX_SIZE { return Err(LoadError("pixel reader file value out of range".into())); }
        Ok(v as usize)
    }
    fn text(&mut self) -> Result<String> {
        let n = self.u32()? as usize;
        if n as u32 > MAX_TEXT_BYTES { return Err(LoadError("pixel reader file text out of range".into())); }
        if self.p + n > self.b.len() { return Err(LoadError("the pixel reader file is cut short or damaged".into())); }
        let s = std::str::from_utf8(&self.b[self.p..self.p + n])
            .map_err(|_| LoadError("pixel reader file text is not valid UTF-8".into()))?;
        self.p += n; Ok(s.to_string())
    }
    fn floats(&mut self, count: usize) -> Result<Vec<f32>> {
        let need = count.checked_mul(4).ok_or_else(|| LoadError("pixel reader file size overflow".into()))?;
        if self.p + need > self.b.len() { return Err(LoadError("the pixel reader file is cut short or damaged".into())); }
        let mut v = Vec::with_capacity(count);
        for k in 0..count {
            v.push(f32::from_le_bytes(self.b[self.p + 4 * k..self.p + 4 * k + 4].try_into().unwrap()));
        }
        self.p += need; Ok(v)
    }
    fn done(&self) -> bool { self.p == self.b.len() }
}

fn json_i64(v: Option<&serde_json::Value>) -> Option<i64> {
    let v = v?;
    if let Some(i) = v.as_i64() { return Some(i); }
    if let Some(x) = v.as_f64() {
        if x == x.trunc() && x >= -9.2e18 && x <= 9.2e18 { return Some(x as i64); }
    }
    None
}

fn check_shapes(layers: &[Layer], height: usize) -> Result<()> {
    let mut channels = 3usize;
    let mut rows = height as isize;
    for l in layers {
        let same = 2 * l.pad_y == l.kh - 1 && 2 * l.pad_x == l.kw - 1;
        let pool_ok = (l.pool_h, l.pool_w) == (1, 1) || (l.pool_h, l.pool_w) == (2, 1) || (l.pool_h, l.pool_w) == (2, 2);
        rows = rows + 2 * l.pad_y as isize - l.kh as isize + 1;
        if l.i != channels || !pool_ok || rows < 1 || rows % l.pool_h as isize != 0
            || (l.residual && (l.o != l.i || !same)) {
            return Err(LoadError(format!("the pixel reader's layer {} does not fit the layers before it", l.name)));
        }
        rows /= l.pool_h as isize;
        channels = l.o;
    }
    if rows != 1 { return Err(LoadError("the pixel reader's layers do not reduce its input height to one row".into())); }
    Ok(())
}

fn raw_rule(info: &str, height: usize, width_multiple: usize) -> Result<Option<RawRule>> {
    let v: serde_json::Value = match serde_json::from_str(info) { Ok(v) => v, Err(_) => return Ok(None) };
    let obj = match v.as_object() { Some(o) => o, None => return Ok(None) };
    let (Some(ins), Some(zp)) = (obj.get("in_scale"), obj.get("zero_point")) else { return Ok(None) };
    let s = ins.as_f64().ok_or_else(|| LoadError("the pixel reader's raw input rule is incomplete".into()))?;
    let z = zp.as_f64().ok_or_else(|| LoadError("the pixel reader's raw input rule is incomplete".into()))?;
    let k = json_i64(obj.get("scale")).ok_or_else(|| LoadError("the pixel reader's raw input rule is incomplete".into()))?;
    let b = json_i64(obj.get("base_h")).ok_or_else(|| LoadError("the pixel reader's raw input rule is incomplete".into()))?;
    if k < 1 || k > 4 || b < 1 || b * k != height as i64 || width_multiple % (k as usize) != 0
        || !(s > 0.0 && s.is_finite()) || z != z.round() || z < 0.0 || z > 255.0 {
        return Err(LoadError("the pixel reader's raw input rule does not fit its header".into()));
    }
    Ok(Some(RawRule { in_scale: s, zero_point: z as i64, scale: k, base_height: b }))
}

pub fn load(bytes: &[u8]) -> Result<PixelReaderFile> {
    if bytes.len() < 8 || &bytes[0..8] != MAGIC { return Err(LoadError("not a pixel reader file".into())); }
    let mut c = Cursor { b: bytes, p: 8 }; // skip the magic
    if c.u32()? != 1 { return Err(LoadError("unknown pixel reader file version".into())); }
    let mut f = PixelReaderFile::default();
    f.design = c.text()?; f.info = c.text()?;
    f.height = c.size()?;
    f.above = c.f64()?; f.below = c.f64()?; f.side = c.f64()?; f.std_floor = c.f64()?;
    f.width_multiple = c.size()?;
    f.charset = c.text()?;
    f.cut_a = c.f64()?; f.cut_b = c.f64()?;
    let count = c.size()?;
    if count > MAX_LAYERS || f.height < 1 || f.width_multiple < 1 || f.charset.is_empty() || !(f.std_floor > 0.0) {
        return Err(LoadError("pixel reader file header out of range".into()));
    }
    for _ in 0..count {
        let name = c.text()?;
        let _kind = c.u32()?;
        let o = c.size()?; let i = c.size()?; let kh = c.size()?; let kw = c.size()?;
        let py = c.size()?; let px = c.size()?;
        let relu = c.u32()?; let res = c.u32()?;
        let ph = c.size()?; let pw = c.size()?;
        if o < 1 || i < 1 || kh < 1 || kw < 1 || ph < 1 || pw < 1 {
            return Err(LoadError("pixel reader layer out of range".into()));
        }
        let wlen = o.checked_mul(i).and_then(|v| v.checked_mul(kh)).and_then(|v| v.checked_mul(kw))
            .ok_or_else(|| LoadError("pixel reader file size overflow".into()))?;
        let w = c.floats(wlen)?;
        let b = c.floats(o)?;
        f.layers.push(Layer { name, o, i, kh, kw, pad_y: py, pad_x: px, relu: relu == 1,
            residual: res == 1, pool_h: ph, pool_w: pw, w, b });
    }
    if !c.done() { return Err(LoadError("extra bytes after the pixel reader's layers".into())); }
    if f.layers.is_empty() || f.layers.last().unwrap().o != f.charset_len() + 1 {
        return Err(LoadError("the pixel reader's last layer does not match its alphabet".into()));
    }
    check_shapes(&f.layers, f.height)?;
    if let Some(raw) = raw_rule(&f.info, f.height, f.width_multiple)? {
        f.in_scale = raw.in_scale; f.zero_point = raw.zero_point;
        f.scale = raw.scale; f.base_height = raw.base_height; f.raw = Some(raw);
    }
    Ok(f)
}

pub fn load_file(path: &str) -> Result<PixelReaderFile> {
    let bytes = std::fs::read(path).map_err(|e| LoadError(format!("cannot read pixel reader file: {}", e)))?;
    load(&bytes)
}
