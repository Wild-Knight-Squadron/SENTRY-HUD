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
//!     and what the `letters.text` goldens record. Overlay production
//!     currently calls only `detect_and_read` (also ReadLetters / greedy);
//!     there is no live distance-strip crop yet. When Overlay wires a
//!     distance crop it must read `letters`, not `text` with
//!     `distance: true`. Reply:
//!     {"type": "result", "text": ..., "letters": ..., "logits": [int...]}
//!     (`logits` are the raw int32 head accumulators, not dequantized;
//!     row-major steps x classes; GPL-19C).
//! Replies out (JSON objects):
//!   {"type": "result", "items": [FinderCandidate..., ReadOut...]}
//!   {"type": "error", "message": ...}
//! Unknown request types are ignored and reported with an `error` reply.
//!
//! Requests and frames are parsed and replies are built with serde_json
//! only (no serde derive): the worker owns all wasm-memory layout through
//! `iris_alloc` / `iris_dealloc`, and the module never assumes an address.

use crate::calibration::QuantCalibration;
use crate::ctc;
use crate::distance_format;
use crate::finder_file::FinderFile;
use crate::models;
use crate::plate_finder::PlateFinder;
use crate::reader_file::PixelReaderFile;
use crate::reader_quant::ReaderQuant;

pub const FINDER_BIN: &[u8] = include_bytes!("../models/finder-R9f.bin");
pub const FINDER_CALIB: &[u8] = include_bytes!("../models/finder-R9f-calib.json");
pub const READER_BIN: &[u8] = include_bytes!("../models/reader-B2-x1.bin");
pub const READER_CALIB: &[u8] = include_bytes!("../models/reader-B2-x1-calib.json");

struct CandidateOut {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    score: f32,
    rows: i32,
    name_top: f64,
    dist_right: f64,
}

struct ReadOut {
    text: String,
    confidence: f64,
}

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

/// FAIL 4371: the plate finder net expects BGR/BGRA input
/// (port of IRIS PlateFinder.FillQuantInput), but the worker protocol
/// delivers raw RGB24. Swap R and B before the finder call so the net sees
/// the same channel order the golden runs used. Reader paths are untouched.
fn rgb24_to_bgr(image: &mut [u8]) {
    for px in image.chunks_exact_mut(3) {
        px.swap(0, 2);
    }
}

fn take_frame() -> Vec<u8> {
    unsafe { std::mem::take(&mut FRAME) }
}

fn finder_candidates(
    image: &[u8],
    width: i32,
    height: i32,
    window_height: i32,
) -> Result<(Vec<CandidateOut>, Option<QuantCalibration>), String> {
    let file: FinderFile =
        finder_file_load(FINDER_BIN).map_err(|e| format!("shipped finder failed to load: {}", e))?;
    let calib = QuantCalibration {
        file_name: models::FINDER_BIN.to_string(),
        clips: calibration_clips(FINDER_CALIB, &file).map_err(|e| format!("finder calib: {}", e))?,
    };
    let mut finder = PlateFinder::new(&file, width, height, window_height, Some(&calib))
        .map_err(|e| format!("finder rejected the frame geometry: {}", e))?;
    let mut bgr = image.to_vec();
    rgb24_to_bgr(&mut bgr);
    let found = finder
        .run(&bgr, file.tau)
        .map_err(|e| format!("finder run failed: {}", e))?;
    let items = found
        .into_iter()
        .map(|c| CandidateOut {
            x: c.x,
            y: c.y,
            w: c.w,
            h: c.h,
            score: c.score,
            rows: c.rows,
            name_top: c.name_top,
            dist_right: c.dist_right,
        })
        .collect();
    Ok((items, Some(calib)))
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

fn read_names(
    image: &[u8],
    width: i32,
    height: i32,
    window_height: i32,
    _calib: Option<&QuantCalibration>,
) -> Result<Vec<ReadOut>, String> {
    let file: PixelReaderFile =
        reader_file_load(READER_BIN).map_err(|e| format!("shipped reader failed to load: {}", e))?;
    let calib_json = std::str::from_utf8(READER_CALIB)
        .map_err(|e| format!("reader calibration is not utf-8: {}", e))?;
    let calib = crate::calibration::parse(calib_json, &file.layer_names())
        .map_err(|e| format!("reader calib: {}", e))?;
    let mut reader = ReaderQuant::new(&file, &calib.clips)
        .map_err(|e| format!("reader rejected the shipped model: {}", e))?;
    let charset = file.charset.clone();
    // Class 0 is the CTC blank; ReadLetters / PixelReader.decode use
    // charset_len + 1. Decoding with charset_len alone misaligns every
    // log-softmax row (the detect_and_read stub used to do that).
    let classes = file.charset_len() + 1;
    let unit = crate::pixel_reader::line_unit(window_height);
    let mut items = Vec::new();
    if let Some((padded_width, base_bytes)) = crop_base(image, width, height, unit) {
        if let Some((lp, steps)) = reader.run(&base_bytes, padded_width) {
            let (text, confidence) = ctc::greedy(&lp, steps, classes, &charset);
            if !text.trim().is_empty() {
                items.push(ReadOut { text, confidence });
            }
        }
    }
    Ok(items)
}

fn reader_file_load(bytes: &[u8]) -> std::result::Result<PixelReaderFile, crate::LoadError> {
    crate::reader_file::load(bytes)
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

/// A minimal crop of the frame to the lower-middle band the name reader
/// normally scans (the worker sends the full frame; wiring the real ink-box
/// detection is the name-reader integration ticket, not this one).
fn crop_base(image: &[u8], width: i32, height: i32, unit: f64) -> Option<(i32, Vec<u8>)> {
    let side = (unit * 2.0).max(1.0) as i32;
    let x0 = (width / 4).max(side);
    let x1 = (width - width / 4).min(width - side);
    let y0 = (height / 2).max(side);
    let y1 = height - side;
    if x1 <= x0 || y1 <= y0 {
        return None;
    }
    let mut base = Vec::with_capacity(((x1 - x0) as usize) * ((y1 - y0) as usize) * 3);
    for row in y0..y1 {
        let start = ((row as usize) * (width as usize) + (x0 as usize)) * 3;
        let end = start + ((x1 - x0) as usize) * 3;
        if end > image.len() {
            return None;
        }
        base.extend_from_slice(&image[start..end]);
    }
    Some((x1 - x0, base))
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
            let image = take_frame();
            if image.is_empty() {
                return err("frame is empty; set it with iris_frame_set first");
            }
            if width < 1 || height < 1
                || image.len() < (width as usize) * (height as usize) * 3
            {
                return err("frame size does not match width*height*3");
            }
            match finder_candidates(&image, width, height, window_height) {
                Ok((items, calib)) => {
                    let reads = read_names(&image, width, height, window_height, calib.as_ref())
                        .unwrap_or_default();
                    let mut merged: Vec<serde_json::Value> = items
                        .iter()
                        .map(|c| {
                            serde_json::json!({
                                "x": c.x, "y": c.y, "w": c.w, "h": c.h,
                                "score": c.score, "rows": c.rows,
                                "name_top": c.name_top, "dist_right": c.dist_right,
                            })
                        })
                        .collect();
                    merged.extend(reads.iter().map(|r| {
                        serde_json::json!({ "text": r.text, "confidence": r.confidence })
                    }));
                    serde_json::json!({ "type": "result", "items": merged }).to_string()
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
        // A uniform mid-grey 1920x1080 frame is valid geometry. The finder
        // must answer with a result (no candidates). detect_and_read still
        // stubs a center-band crop_base and runs ReadLetters on it.
        //
        // IRIS PixelReader.ReadLetters (ctc::greedy, classes = charset_len+1)
        // on that strip (first 24 rows of the 960-wide mid-grey band) returns
        // min-margin 0.1085824966430664 nats and text "1". That is the value
        // the Overlay's production detect_and_read path must report.
        //
        // The old bound confidence <= 0.05 was an artifact of the broken
        // py=0 Grow-buffer replacement (~0.008). Matching IRIS pad layout
        // raised it; loosening to MinDigitScore 0.55 was not a proof of the
        // IRIS number. If this pin fails below 0.05, the reader path has
        // regressed to the padded-layer bug.
        const IRIS_BLANK_READLETTERS_MARGIN: f64 = 0.1085824966430664;
        const MARGIN_EPS: f64 = 1e-12;

        let width = 1920i32;
        let height = 1080i32;
        let grey = vec![128u8; (width * height * 3) as usize];

        let unit = crate::pixel_reader::line_unit(height);
        let (bw, base) = super::crop_base(&grey, width, height, unit).expect("crop_base");
        let file = super::reader_file_load(super::READER_BIN).unwrap();
        let calib_json = std::str::from_utf8(super::READER_CALIB).unwrap();
        let calib = crate::calibration::parse(calib_json, &file.layer_names()).unwrap();
        let mut q = crate::reader_quant::ReaderQuant::new(&file, &calib.clips).unwrap();
        let rows = file.base_height as i32;
        let need = (rows * bw * 3) as usize;
        let strip = &base[..need];
        let (lp, steps) = q.run(strip, bw).expect("run");
        let classes = file.charset_len() + 1;
        let (iris_text, iris_margin) = crate::ctc::greedy(&lp, steps, classes, &file.charset);
        assert_eq!(iris_text, "1", "IRIS ReadLetters on blank grey strip");
        assert!(
            (iris_margin - IRIS_BLANK_READLETTERS_MARGIN).abs() < MARGIN_EPS,
            "IRIS ReadLetters min-margin on blank grey strip: got {} want {}",
            iris_margin,
            IRIS_BLANK_READLETTERS_MARGIN
        );

        set_frame(&grey);
        let reply = handle(&format!(
            "{{\"type\": \"detect_and_read\", \"width\": {}, \"height\": {}, \"window_height\": {}}}",
            width, height, height
        ));
        let parsed: serde_json::Value = serde_json::from_str(&reply)
            .unwrap_or_else(|e| panic!("reply is not JSON ({}): {}", e, reply));
        assert_eq!(parsed["type"], "result", "unexpected reply: {}", reply);
        let items = parsed["items"].as_array().unwrap_or_else(|| panic!("no items: {}", reply));
        let finder_n = items.iter().filter(|it| it.get("score").is_some()).count();
        assert_eq!(finder_n, 0, "blank grey must yield no finder candidates: {}", reply);
        let reads: Vec<&serde_json::Value> = items.iter().filter(|it| it.get("confidence").is_some()).collect();
        assert_eq!(reads.len(), 1, "detect_and_read stub emits one ReadLetters item: {}", reply);
        let conf = reads[0]["confidence"].as_f64().expect("confidence");
        let text = reads[0]["text"].as_str().unwrap_or("");
        assert_eq!(text, iris_text, "detect_and_read text vs IRIS ReadLetters: {}", reply);
        assert!(
            (conf - IRIS_BLANK_READLETTERS_MARGIN).abs() < MARGIN_EPS,
            "detect_and_read confidence {} != IRIS ReadLetters {}: {}",
            conf,
            IRIS_BLANK_READLETTERS_MARGIN,
            reply
        );
    }
}
