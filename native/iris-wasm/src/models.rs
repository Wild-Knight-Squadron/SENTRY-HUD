// Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Detection/ShippedModels.cs) by Wild Knight Squadron, 2026-12-05.
// Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
// SPDX-License-Identifier: GPL-3.0-only
//! Shipped-model checks: the calibration must name the file it ships with, and both must parse.
//! The vendored models are embedded at compile time with include_bytes!/include_str! so the
//! crate also works on wasm32-unknown-unknown, where std::fs is unavailable.
//! NOTE: the shipped-reader "reads names and distances in 8-bit" check lives in the IRIS
//! PixelReader runtime class (Core/Detection/PixelReader.cs, GPL-16 scope) and is not part
//! of the file-format loaders in this crate yet.

use crate::calibration::{self, QuantCalibration};
use crate::finder_file::{self, FinderFile};
use crate::reader_file::{self, PixelReaderFile};
use crate::{LoadError, Result};

pub const FINDER_BIN: &str = "finder-R9f.bin";
pub const FINDER_CALIB: &str = "finder-R9f-calib.json";
pub const READER_BIN: &str = "reader-B2-x1.bin";
pub const READER_CALIB: &str = "reader-B2-x1-calib.json";

/// Embedded bytes of the shipped finder model (no std::fs needed on wasm32).
pub static FINDER_BIN_BYTES: &[u8] = include_bytes!("../models/finder-R9f.bin");
/// Embedded text of the shipped finder calibration.
pub static FINDER_CALIB_TEXT: &str = include_str!("../models/finder-R9f-calib.json");
/// Embedded bytes of the shipped reader model (no std::fs needed on wasm32).
pub static READER_BIN_BYTES: &[u8] = include_bytes!("../models/reader-B2-x1.bin");
/// Embedded text of the shipped reader calibration.
pub static READER_CALIB_TEXT: &str = include_str!("../models/reader-B2-x1-calib.json");

pub fn load_finder() -> Result<(FinderFile, QuantCalibration)> {
    let f = finder_file::load(FINDER_BIN_BYTES)?;
    let calib = calibration::parse(FINDER_CALIB_TEXT, &f.layer_names())?;
    if calib.file_name != FINDER_BIN {
        return Err(LoadError("the shipped finder's calibration names another file".into()));
    }
    Ok((f, calib))
}

pub fn load_reader() -> Result<(PixelReaderFile, QuantCalibration)> {
    let f = reader_file::load(READER_BIN_BYTES)?;
    let calib = calibration::parse(READER_CALIB_TEXT, &f.layer_names())?;
    if calib.file_name != READER_BIN {
        return Err(LoadError("the shipped reader's calibration names another file".into()));
    }
    Ok((f, calib))
}
