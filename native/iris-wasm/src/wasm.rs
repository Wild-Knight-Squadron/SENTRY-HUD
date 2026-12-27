// Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
// SPDX-License-Identifier: GPL-3.0-only
//! WASM entry point (GPL-19): a tiny JSON protocol used by the Electron
//! iris-worker. The shipped models and calibrations are compiled in with
//! `include_bytes!` from `models/` so the worker never reads files or
//! touches the network.
//!
//! The frame itself never travels as JSON: the worker allocates scratch
//! memory with `iris_alloc`, copies the raw RGB24 bytes there and calls
//! `iris_frame_set(ptr, len)` once; the module copies them into its own
//! storage. Requests are JSON objects carrying no frame:
//!   {"type": "detect_and_read", "width": 1920, "height": 1080,
//!    "window_height": 1080}
//!   {"type": "read_crop", "width": W, "height": H, "distance": false}
//!     The frame set with `iris_frame_set` IS the crop: reader-native BGR
//!     base bytes (the same layout IRIS fed its reader). The reader runs
//!     directly on those bytes (no internal center-band crop). Optional
//!     `distance` (default false) selects IRIS `PixelReader.Read(...,
//!     distance)`: names use greedy CTC, distance strips use
//!     `DistanceFormat.Text` for `text` (the `read.text` goldens). The
//!     reply always also carries `letters`: IRIS `PixelReader.ReadLetters`
//!     (peak-based greedy CTC), which is what live IRIS
//!     `PixelReadPath.DistanceAt` → `ReadDistance` → `ReadLetters` uses
//!     and what the `letters.text` goldens record. Reply:
//!     {"type": "result", "text": ..., "letters": ..., "logits": [int...]}
//!     (`logits` are the raw int32 head accumulators, not dequantized;
//!     row-major steps x classes; GPL-19C).
//! Replies out (JSON objects):
//!   {"type": "result", "items": [FinderCandidateWithOptionalName...]}
//!   {"type": "error", "message": ...}
//! Unknown request types are ignored and reported with an `error` reply.
//!
//! Requests and frames are parsed and replies are built with serde_json
//! rather than hand-rolled string slicing so malformed input cannot panic
//! or smuggle fields.

use crate::calibration::QuantCalibration;
use crate::ctc;
use crate::distance_format;
use crate::finder_file::FinderFile;
use crate::models;
use crate::pixel_reader::{self, PixelReader};
use crate::plate_finder::{FinderCandidate, PlateFinder};
use crate::reader_file::PixelReaderFile;
use crate::reader_quant::ReaderQuant;

pub const FINDER_BIN: &[u8] = include_bytes!("../models/finder-R9f.bin");
pub const FINDER_CALIB: &[u8] = include_bytes!("../models/finder-R9f-calib.json");
pub const READER_BIN: &[u8] = include_bytes!("../models/reader-B2-x1.bin");
pub const READER_CALIB: &[u8] = include_bytes!("../models/reader-B2-x1-calib.json");

// Minimum per-letter CTC margin (nats) to accept a plate name read.
// Real Star Citizen handles score >= ~4.5 nats; low-contrast HUD clutter
// scores <= ~1.2 nats.
const MIN_NAME_MARGIN: f64 = 1.5;

fn err(message: &str) -> String {
    serde_json::json!({ "type": "error", "message": message }).to_string()
}

// The frame bytes supplied by the worker through `iris_frame_set`, copied
// into module-owned storage. The protocol is single-threaded: one frame is
// set, then one `handle` call consumes it.
static mut FRAME: Vec<u8> = Vec::new();

/// Store the frame bytes for the next `handle` call. Raw RGB24 bytes; no
/// encoding is involved anywhere in the protocol.
pub fn set_frame(bytes: &[u8]) {
    unsafe {
        FRAME = bytes.to_vec();
    }
}

/// FAIL 4371: both the plate finder and the pixel reader expect BGR input
/// (port of IRIS PlateFinder.FillQuantInput / PixelReader.Base), while the
/// worker protocol delivers raw RGB24. Swap R and B once so both nets see
/// the exact channel order the golden runs used.
fn rgb24_to_bgr(image: &mut [u8]) {
    for px in image.chunks_exact_mut(3) {
        px.swap(0, 2);
    }
}

fn take_frame() -> Vec<u8> {
    unsafe { std::mem::take(&mut FRAME) }
}

// Cache parsed model weights + calibration across frames (single-threaded
// wasm32 protocol) so we do not re-parse ~7 MB of embedded binaries every
// frame. Model math is untouched.
static mut CACHED_FINDER: Option<(FinderFile, QuantCalibration)> = None;
static mut CACHED_READER: Option<PixelReader> = None;

fn cached_finder() -> Result<&'static (FinderFile, QuantCalibration), String> {
    unsafe {
        if CACHED_FINDER.is_none() {
            let file: FinderFile = finder_file_load(FINDER_BIN)
                .map_err(|e| format!("shipped finder failed to load: {}", e))?;
            let calib = QuantCalibration {
                file_name: models::FINDER_BIN.to_string(),
                clips: calibration_clips(FINDER_CALIB, &file)
                    .map_err(|e| format!("finder calib: {}", e))?,
            };
            CACHED_FINDER = Some((file, calib));
        }
        Ok(CACHED_FINDER.as_ref().unwrap())
    }
}

fn cached_pixel_reader() -> Result<&'static mut PixelReader, String> {
    unsafe {
        if CACHED_READER.is_none() {
            CACHED_READER = Some(build_pixel_reader()?);
        }
        Ok(CACHED_READER.as_mut().unwrap())
    }
}

fn finder_candidates_bgr(
    bgr: &[u8],
    width: i32,
    height: i32,
    window_height: i32,
) -> Result<Vec<FinderCandidate>, String> {
    let (file, calib) = cached_finder()?;
    let mut finder = PlateFinder::new(file, width, height, window_height, Some(calib))
        .map_err(|e| format!("finder rejected the frame geometry: {}", e))?;
    finder
        .run(bgr, file.tau)
        .map_err(|e| format!("finder run failed: {}", e))
}

fn finder_file_load(bytes: &[u8]) -> std::result::Result<FinderFile, crate::LoadError> {
    crate::finder_file::load(bytes)
}

fn calibration_clips(
    calib_json: &[u8],
    file: &FinderFile,
) -> std::result::Result<Vec<f64>, crate::LoadError> {
    let json = std::str::from_utf8(calib_json)
        .map_err(|e| crate::LoadError(format!("calibration is not utf-8: {}", e)))?;
    crate::calibration::parse(json, &file.layer_names()).map(|c| c.clips)
}

fn reader_file_load(bytes: &[u8]) -> std::result::Result<PixelReaderFile, crate::LoadError> {
    crate::reader_file::load(bytes)
}

fn build_pixel_reader() -> Result<PixelReader, String> {
    let file: PixelReaderFile =
        reader_file_load(READER_BIN).map_err(|e| format!("shipped reader failed to load: {}", e))?;
    let calib_json = std::str::from_utf8(READER_CALIB)
        .map_err(|e| format!("reader calibration is not utf-8: {}", e))?;
    let calib = crate::calibration::parse(calib_json, &file.layer_names())
        .map_err(|e| format!("reader calib: {}", e))?;
    PixelReader::new(file, &calib.clips)
        .map_err(|e| format!("reader rejected the shipped model: {}", e))
}

/// Basic Star Citizen handle character/edge shape check (IRIS NameShape):
/// 3..=64 chars from [A-Za-z0-9_-], no leading/trailing '-'.
fn is_plausible_handle(s: &str) -> bool {
    let len = s.len();
    if len < 3 || len > 64 {
        return false;
    }
    if s.starts_with('-') || s.ends_with('-') {
        return false;
    }
    s.bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Crop the name region for one detected nameplate candidate using its
/// predicted row edges (falling back to candidate box + name_top when edge
/// heads are absent) and run the shipped PixelReader on that BGR crop.
/// Issue #47: when the finder reports two or more rows the candidate is also
/// read as ONE joined strip covering every row (top cap to bottom ink), so a
/// player name wrapped onto two lines is read as one handle instead of
/// one-line-at-a-time fragments. The joined strip wins when it is plausible
/// and scores at least the best single row.
fn read_candidate_name(
    reader: &mut PixelReader,
    bgr: &[u8],
    width: i32,
    height: i32,
    unit: f64,
    c: &FinderCandidate,
) -> Option<(String, f64, f64)> {
    if c.rows <= 0 {
        return None;
    }
    let mut best: Option<(String, f64, f64)> = None;
    let consider = |reader: &mut PixelReader, ink_left: f64, ink_right: f64, cap_top: f64| -> Option<(String, f64, f64)> {
        if !(ink_left.is_finite() && ink_right.is_finite() && cap_top.is_finite()) {
            return None;
        }
        if ink_right <= ink_left {
            return None;
        }
        let letters = reader.read_name(bgr, width, height, ink_left, ink_right, cap_top, unit)?;
        let trimmed = letters.text.trim();
        let margin = letters.min_margin();
        if !(is_plausible_handle(trimmed) && margin.is_finite() && margin >= MIN_NAME_MARGIN) {
            return None;
        }
        Some((trimmed.to_string(), margin, letters.logp))
    };
    let mut note = |best: &mut Option<(String, f64, f64)>, read: Option<(String, f64, f64)>| {
        let (name, margin, logp) = match read {
            Some(v) => v,
            None => return,
        };
        let better = match best {
            None => true,
            Some((_, best_m, _)) => margin > *best_m,
        };
        if better {
            *best = Some((name, margin, logp));
        }
    };

    if let Some(edges) = &c.row_edges {
        if !edges.is_empty() {
            for r in edges {
                note(&mut best, consider(reader, r.left, r.right, r.cap));
            }
            // Issue #47: wrapped two-line (or multi-row) names. Read the
            // rows joined top-to-bottom as one strip spanning the full
            // candidate box: left = min row left, right = max row right,
            // cap = the topmost row's cap. The joined read must be plausible
            // and score at least as well as the best single row to win.
            if edges.len() >= 2 {
                let mut j_left = f64::INFINITY;
                let mut j_right = f64::NEG_INFINITY;
                let mut j_cap = f64::INFINITY;
                let mut finite = true;
                for r in edges {
                    if !(r.left.is_finite() && r.right.is_finite() && r.cap.is_finite()) {
                        finite = false;
                        break;
                    }
                    j_left = j_left.min(r.left);
                    j_right = j_right.max(r.right);
                    j_cap = j_cap.min(r.cap);
                }
                if finite && j_right > j_left {
                    let joined = consider(reader, j_left, j_right, j_cap);
                    let joined_wins = match (&joined, &best) {
                        (Some((_, jm, _)), Some((_, bm, _))) => *jm >= *bm,
                        (Some(_), None) => true,
                        _ => false,
                    };
                    if joined_wins {
                        best = joined;
                    }
                }
            }
            return best;
        }
    }
    if c.name_top.is_finite() && c.w > 0.0 {
        note(&mut best, consider(reader, c.x, c.x + c.w, c.name_top));
    }
    best
}

/// Reader-only request (GPL-19C): run the name reader directly
/// on the supplied crop bytes — no finder, no internal center-band crop — and
/// return the decoded text plus the raw int32 head accumulators. The bytes
/// set with `iris_frame_set` are the crop: reader-native BGR base bytes (the
/// same layout IRIS fed its reader). `width` and `height` must match the crop
/// geometry (width * height * 3 bytes). The reader math is untouched: the
/// logits are the raw int32 head accumulators (not dequantized).
fn read_crop(image: &[u8], width: i32, height: i32, distance: bool) -> Result<serde_json::Value, String> {
    if width < 1 || height < 1 || image.len() < (width as usize) * (height as usize) * 3 {
        return Err("crop size does not match width*height*3".into());
    }
    let file: PixelReaderFile =
        reader_file_load(READER_BIN).map_err(|e| format!("shipped reader failed to load: {}", e))?;
    let calib_json = std::str::from_utf8(READER_CALIB)
        .map_err(|e| format!("reader calibration is not utf-8: {}", e))?;
    let calib = crate::calibration::parse(calib_json, &file.layer_names())
        .map_err(|e| format!("reader calib: {}", e))?;
    let mut reader = ReaderQuant::new(&file, &calib.clips)
        .map_err(|e| format!("reader rejected the shipped model: {}", e))?;
    let charset = file.charset.clone();
    // The head has charset_len + 1 classes (class 0 is the CTC blank), and
    // the golden vectors record `classes` as charset_len + 1; decoding with
    // charset_len alone would misalign every log-softmax row.
    let classes = file.charset_len() + 1;
    let (lp, steps, logits) = reader
        .run_with_raw(image, width)
        .ok_or_else(|| "crop width cannot pass the reader layers".to_string())?;
    let (letters, _margin) = ctc::greedy(&lp, steps, classes, &charset);
    let text = if distance {
        let lp32: Vec<f32> = lp.iter().map(|v| *v as f32).collect();
        distance_format::text(&lp32, steps, classes, &charset).unwrap_or_else(|| letters.clone())
    } else {
        letters.clone()
    };
    // The golden vectors record the head logits as the raw int32 head
    // accumulator values; the reply carries them unchanged (no rounding,
    // no re-scaling — the reader math is untouched).
    // `letters` is always ReadLetters (peak-based greedy). Overlay must
    // use this for live distance (PixelReadPath.DistanceAt), not `text`
    // when distance=true (that is DistanceFormat / PixelReader.Read).
    Ok(serde_json::json!({
        "type": "result",
        "text": text,
        "letters": letters,
        "logits": logits,
    }))
}

/// Handle one JSON request and return one JSON reply. Pure logic, callable
/// from native tests as well as the worker.
pub fn handle(request_json: &str) -> String {
    let req: serde_json::Value = match serde_json::from_str(request_json) {
        Ok(v) => v,
        Err(e) => return err(&format!("request is not valid JSON: {}", e)),
    };
    let kind = req.get("type").and_then(|v| v.as_str()).unwrap_or("");
    let num = |key: &str| req.get(key).and_then(|v| v.as_i64()).unwrap_or(0) as i32;
    match kind {
        "detect_and_read" => {
            let width = num("width");
            let height = num("height");
            let window_height = num("window_height");
            let mut image = take_frame();
            if image.is_empty() {
                return err("frame is empty; set it with iris_frame_set first");
            }
            if width < 1 || height < 1
                || image.len() < (width as usize) * (height as usize) * 3
            {
                return err("frame size does not match width*height*3");
            }
            rgb24_to_bgr(&mut image);
            match finder_candidates_bgr(&image, width, height, window_height) {
                Ok(candidates) => {
                    let mut reader = if candidates.is_empty() {
                        None
                    } else {
                        cached_pixel_reader().ok()
                    };
                    let unit = pixel_reader::line_unit(window_height);
                    let mut out: Vec<serde_json::Value> = Vec::with_capacity(candidates.len());
                    for c in &candidates {
                        let read = reader
                            .as_deref_mut()
                            .and_then(|r| read_candidate_name(r, &image, width, height, unit, c));
                        let mut obj = serde_json::json!({
                            "x": c.x, "y": c.y, "w": c.w, "h": c.h,
                            "score": c.score, "rows": c.rows,
                            "name_top": c.name_top, "dist_right": c.dist_right,
                        });
                        if let Some((name, confidence, logp)) = read {
                            if let Some(map) = obj.as_object_mut() {
                                map.insert("name".to_string(), serde_json::json!(name));
                                map.insert("confidence".to_string(), serde_json::json!(confidence));
                                map.insert("logp".to_string(), serde_json::json!(logp));
                            }
                        }
                        out.push(obj);
                    }
                    serde_json::json!({ "type": "result", "items": out }).to_string()
                }
                Err(e) => err(&e),
            }
        }
        "read_crop" => {
            let width = num("width");
            let height = num("height");
            let image = take_frame();
            if image.is_empty() {
                return err("frame is empty; set it with iris_frame_set first");
            }
            let distance = req.get("distance").and_then(|v| v.as_bool()).unwrap_or(false);
            match read_crop(&image, width, height, distance) {
                Ok(v) => v.to_string(),
                Err(e) => err(&e),
            }
        }
        other => err(&format!("unknown request type ignored: {}", other)),
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm_entry {
    use super::handle;
    use super::set_frame;

    // Length of the reply from the most recent `iris_handle` call. JS reads
    // it with `iris_reply_len()` right after the call, single-threaded.
    static mut LAST_REPLY_LEN: usize = 0;

    /// Store the frame bytes the worker placed in wasm memory. The module
    /// copies them; the caller may free its buffer afterwards.
    #[no_mangle]
    pub extern "C" fn iris_frame_set(ptr: *const u8, len: usize) {
        if ptr.is_null() || len == 0 {
            set_frame(&[]);
            return;
        }
        let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
        set_frame(slice);
    }

    /// Allocate `len` zeroed bytes in wasm memory and return the pointer.
    /// The worker uses this for every frame and request buffer so no
    /// address is ever assumed; free it with `iris_dealloc`.
    #[no_mangle]
    pub extern "C" fn iris_alloc(len: usize) -> *mut u8 {
        if len == 0 {
            return std::ptr::null_mut();
        }
        let mut v = vec![0u8; len];
        let ptr = v.as_mut_ptr();
        std::mem::forget(v);
        ptr
    }

    /// Free a buffer previously returned by `iris_alloc`.
    ///
    /// SAFETY: the pointer and length must be exactly the pair returned by
    /// a single `iris_alloc` call.
    #[no_mangle]
    pub unsafe extern "C" fn iris_dealloc(ptr: *mut u8, len: usize) {
        if !ptr.is_null() && len > 0 {
            drop(Vec::from_raw_parts(ptr, len, len));
        }
    }

    /// Called by the worker once per request.
    #[no_mangle]
    pub extern "C" fn iris_handle(request_json: *const u8, len: usize) -> *mut u8 {
        let slice = unsafe { std::slice::from_raw_parts(request_json, len) };
        let reply = handle(std::str::from_utf8(slice).unwrap_or("{}"));
        let bytes = reply.into_bytes();
        unsafe {
            LAST_REPLY_LEN = bytes.len();
        }
        let ptr = Box::into_raw(bytes.into_boxed_slice()) as *mut u8;
        ptr
    }

    /// Byte length of the reply returned by the most recent `iris_handle`.
    #[no_mangle]
    pub extern "C" fn iris_reply_len() -> usize {
        unsafe { LAST_REPLY_LEN }
    }

    /// Free a reply returned by `iris_handle`.
    ///
    /// SAFETY: the pointer and length must be exactly the pair returned by a
    /// single `iris_handle` call.
    #[no_mangle]
    pub unsafe extern "C" fn iris_free(ptr: *mut u8, len: usize) {
        if !ptr.is_null() {
            drop(Box::from_raw(std::slice::from_raw_parts_mut(ptr, len)));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_type_is_reported_not_fatal() {
        let reply = handle(r#"{"type": "nope"}"#);
        assert!(reply.contains("\"error\""), "reply was: {}", reply);
        assert!(reply.contains("unknown request type"), "reply was: {}", reply);
    }

    #[test]
    fn bad_json_is_reported() {
        let reply = handle("not json");
        assert!(reply.contains("\"error\""), "reply was: {}", reply);
    }

    #[test]
    fn frame_size_mismatch_is_reported() {
        // width < 1 fails geometry regardless of the stored frame.
        let reply = handle(
            r#"{"type": "detect_and_read", "width": 0, "height": 480, "window_height": 480}"#,
        );
        assert!(reply.contains("\"error\""), "reply was: {}", reply);
    }

    #[test]
    fn shipped_models_load_and_a_blank_frame_yields_no_reads() {
        let width = 1920i32;
        let height = 1080i32;
        let grey = vec![128u8; (width * height * 3) as usize];

        set_frame(&grey);
        let reply = handle(&format!(
            "{{\"type\": \"detect_and_read\", \"width\": {}, \"height\": {}, \"window_height\": {}}}",
            width, height, height
        ));
        let parsed: serde_json::Value = serde_json::from_str(&reply)
            .unwrap_or_else(|e| panic!("reply is not JSON ({}): {}", e, reply));
        assert_eq!(parsed["type"], "result", "unexpected reply: {}", reply);
        let items = parsed["items"].as_array().unwrap_or_else(|| panic!("no items: {}", reply));
        assert_eq!(items.len(), 0, "blank grey must yield no items: {}", reply);
    }
}
