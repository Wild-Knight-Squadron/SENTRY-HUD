// Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Detection/QuantCalibration.cs) by Wild Knight Squadron, 2026-12-05.
// Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
// SPDX-License-Identifier: GPL-3.0-only
use crate::{LoadError, Result};
use std::collections::HashMap;

pub const MIN_CLIP: f64 = 1e-3;

#[derive(Debug, Clone)]
pub struct QuantCalibration { pub file_name: String, pub clips: Vec<f64> }

fn json_i64(v: Option<&serde_json::Value>) -> Option<i64> {
    let v = v?;
    if let Some(i) = v.as_i64() { return Some(i); }
    if let Some(x) = v.as_f64() {
        if x == x.trunc() && x >= -2147483648.0 && x <= 2147483647.0 { return Some(x as i64); }
    }
    None
}

pub fn named_file(json: &str) -> Result<Option<String>> {
    let v: serde_json::Value = serde_json::from_str(json)
        .map_err(|_| LoadError("the calibration is not readable JSON".into()))?;
    Ok(v.get("file").and_then(|f| f.as_str()).map(|s| s.to_string()))
}

pub fn parse(json: &str, layers: &[String]) -> Result<QuantCalibration> {
    let v: serde_json::Value = serde_json::from_str(json)
        .map_err(|_| LoadError("the calibration is not readable JSON".into()))?;
    let obj = v.as_object().ok_or_else(|| LoadError("the calibration has no layers".into()))?;
    let listed = obj.get("layers").and_then(|l| l.as_array())
        .ok_or_else(|| LoadError("the calibration has no layers".into()))?;
    let file_name = obj.get("file").and_then(|f| f.as_str()).unwrap_or("").to_string();
    let mut by_index: HashMap<i64, (String, f64)> = HashMap::new();
    for l in listed {
        let o = l.as_object().ok_or_else(|| LoadError("a calibration layer lacks its index, name or max".into()))?;
        let index = json_i64(o.get("index")).ok_or_else(|| LoadError("a calibration layer lacks its index, name or max".into()))?;
        let name = o.get("layer").and_then(|n| n.as_str())
            .ok_or_else(|| LoadError("a calibration layer lacks its index, name or max".into()))?.to_string();
        let max = o.get("max").and_then(|m| m.as_f64())
            .ok_or_else(|| LoadError("a calibration layer lacks its index, name or max".into()))?;
        if by_index.insert(index, (name, max)).is_some() {
            return Err(LoadError("a calibration layer is listed twice".into()));
        }
    }
    if layers.len() < 2 { return Err(LoadError("the network has no layer to calibrate".into())); }
    let mut clips = Vec::with_capacity(layers.len() - 1);
    for (i, lname) in layers.iter().enumerate().take(layers.len() - 1) {
        let (name, max) = by_index.get(&(i as i64))
            .ok_or_else(|| LoadError(format!("the calibration does not match the network's layer {}", lname)))?;
        if *name != *lname {
            return Err(LoadError(format!("the calibration does not match the network's layer {}", lname)));
        }
        if !(*max >= MIN_CLIP) || !max.is_finite() {
            return Err(LoadError(format!("the calibration's value for layer {} is out of range", lname)));
        }
        clips.push(*max);
    }
    Ok(QuantCalibration { file_name, clips })
}
