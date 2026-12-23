// Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
// SPDX-License-Identifier: GPL-3.0-only
//! Scaffold and loaders for the IRIS finder, pixel-reader and calibration files (GPL-12).

use std::fmt;

#[derive(Debug)]
pub struct LoadError(pub String);
impl fmt::Display for LoadError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result { write!(f, "{}", self.0) }
}
impl std::error::Error for LoadError {}
pub type Result<T> = std::result::Result<T, LoadError>;

pub mod calibration;
pub mod finder_file;
pub mod imgops;
pub mod models;
pub mod reader_file;
pub mod ctc;
pub mod distance_format;
pub mod reader_quant;
pub mod pixel_reader;
pub mod quant8;
pub mod kernel_scalar;
pub mod kernel_simd;
pub mod finder_quant;
pub mod plate_finder;
pub mod wasm;
