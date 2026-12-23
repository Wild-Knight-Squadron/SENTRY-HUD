<!-- SPDX-License-Identifier: GPL-3.0-only -->
# Shared Files

Files in this repository that were copied (unchanged) from another
Wild-Knight-Squadron repository. The origin repository, commit and path
are recorded for every shared file so the provenance is auditable.

## IRIS reader (from SENTRY Overlay)

| File (this repo) | Origin repo | Origin commit | Origin path |
|------------------|-------------|---------------|-------------|
| native/iris-wasm/models/finder-R9f.bin | Wild-Knight-Squadron/SENTRY-Overlay | 3244715 | native/iris-wasm/models/finder-R9f.bin |
| native/iris-wasm/models/finder-R9f-calib.json | Wild-Knight-Squadron/SENTRY-Overlay | 3244715 | native/iris-wasm/models/finder-R9f-calib.json |
| native/iris-wasm/models/reader-B2-x1.bin | Wild-Knight-Squadron/SENTRY-Overlay | 3244715 | native/iris-wasm/models/reader-B2-x1.bin |
| native/iris-wasm/models/reader-B2-x1-calib.json | Wild-Knight-Squadron/SENTRY-Overlay | 3244715 | native/iris-wasm/models/reader-B2-x1-calib.json |
| native/iris-wasm/models/MODELS.md | Wild-Knight-Squadron/SENTRY-Overlay | 3244715 | native/iris-wasm/models/MODELS.md |
| native/iris-wasm/src/ (all .rs files) | Wild-Knight-Squadron/SENTRY-Overlay | 3244715 | native/iris-wasm/src/ (all .rs files) |
| native/iris-wasm/Cargo.toml | Wild-Knight-Squadron/SENTRY-Overlay | 3244715 | native/iris-wasm/Cargo.toml |
| native/iris-wasm/Cargo.lock | Wild-Knight-Squadron/SENTRY-Overlay | 3244715 | native/iris-wasm/Cargo.lock |
| native/iris-wasm/build.sh | Wild-Knight-Squadron/SENTRY-Overlay | 3244715 | native/iris-wasm/build.sh |
| src/renderer/iris-reader/confirm.js | Wild-Knight-Squadron/SENTRY-Overlay | 3244715 | src/renderer/iris-reader/confirm.js |
| src/renderer/iris-reader/name-rules.js | Wild-Knight-Squadron/SENTRY-Overlay | 3244715 | src/renderer/iris-reader/name-rules.js |
| src/renderer/iris-reader/plate-color.js | Wild-Knight-Squadron/SENTRY-Overlay | 3244715 | src/renderer/iris-reader/plate-color.js |
| src/renderer/iris-reader/rates.js | Wild-Knight-Squadron/SENTRY-Overlay | 3244715 | src/renderer/iris-reader/rates.js |
| src/renderer/iris-reader/iris-reader.js | Wild-Knight-Squadron/SENTRY-Overlay | 3244715 | src/renderer/iris-reader/iris-reader.js |
| src/renderer/iris-reader/iris-worker.js | Wild-Knight-Squadron/SENTRY-Overlay | 3244715 | src/renderer/iris-reader/iris-worker.js |

Origin commit `3244715` is the current main of SENTRY Overlay at the time
of the copy (2026-12-23). All files are byte-for-byte copies; the SHA-256
hashes are recorded in `NOTICE` and `native/iris-wasm/models/MODELS.md`.

## IRIS (from Niteb1rd)

The IRIS model files (finder-R9f, reader-B2-x1) are unmodified copies from
the IRIS project (Niteb1rd, commit 49491d3, GPL-3.0). They are carried in
SENTRY Overlay's repository and copied here through SENTRY Overlay.

The Rust source in `native/iris-wasm/src/` is a port of IRIS 2.2.0 C# code
by Wild Knight Squadron. The port history is documented in SENTRY Overlay's
`NOTICE` file.

## iris.wasm (build artifact)

`src/renderer/iris-reader/iris.wasm` is NOT copied. It is a build artifact
produced by running `bash native/iris-wasm/build.sh` (requires Rust with
the wasm32-unknown-unknown target). The artifact is git-ignored; each
developer builds it locally. Run the build script once before testing the
reader.
