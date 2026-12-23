#!/usr/bin/env bash
# Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
# SPDX-License-Identifier: GPL-3.0-only
# GPL-19: build the IRIS reader crate to wasm32 and place iris.wasm where the
# overlay expects it. The output is git-ignored; it is a build artifact.
set -euo pipefail
cd "$(dirname "$0")"

# rustc-based probe (no rustup dependency): compiling an empty lib for the
# target proves the wasm32 std core is installed. rustc needs the sysroot
# std rlibs on the search path (normally provided through rustup's wrapper),
# so point -L at this rustc's own sysroot. Otherwise fail loudly.
PROBE="$(mktemp /tmp/iris-target-probe-XXXXXX)"
: > "${PROBE}"
STD_LIBS="$(rustc --print sysroot)/lib/rustlib/wasm32-unknown-unknown/lib"
if ! rustc --target wasm32-unknown-unknown --crate-type lib --emit=metadata "-L" "${STD_LIBS}" "${PROBE}" -o "${PROBE}.meta" >/dev/null 2>&1; then
    echo "ERROR: cannot build for wasm32-unknown-unknown; the target is not installed." >&2
    echo "Run: rustup target add wasm32-unknown-unknown" >&2
    rm -f "${PROBE}" "${PROBE}.meta"
    exit 1
fi
rm -f "${PROBE}" "${PROBE}.meta"

export RUSTFLAGS='-C target-feature=+simd128 --remap-path-prefix=$PWD=.'
# Binary-frame protocol (GPL-19 #949 rework): the module owns its linear memory
# (exported, growable); frames are copied in via iris_frame_set(ptr, len).
# No --import-memory: the host passes {} to instantiate().
cargo build --release --target wasm32-unknown-unknown

WASM="$(find target/wasm32-unknown-unknown/release -maxdepth 1 -name '*.wasm' | head -n 1)"
if [ -z "${WASM}" ]; then
    echo "ERROR: cargo build produced no .wasm file" >&2
    exit 1
fi

OUT=../../src/renderer/iris-reader/iris.wasm
mkdir -p "$(dirname "${OUT}")"
cp "${WASM}" "${OUT}"

if command -v wasm-opt >/dev/null 2>&1; then
    wasm-opt -O "${OUT}" -o "${OUT}"
fi

sha256sum "${OUT}"
echo "built ${OUT}"
