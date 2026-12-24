// Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
// SPDX-License-Identifier: GPL-3.0-only
// GPL-19: worker for the IRIS reader wasm module. The models and calibrations
// are compiled into the module (include_bytes!), so init takes only the wasm
// bytes; nothing here reads files or touches the network.
//
// GPL-19B: this file loads as BOTH a Node CommonJS module (the existing
// tests require it) and a classic browser <script> (the reader host window
// runs nodeIntegration false + contextIsolation true). The browser path must
// never use fs/path: the wasm bytes arrive through the narrow preload bridge.
//
// Protocol (JSON, one request -> one reply, matching native/iris-wasm/src/wasm.rs):
//   init(wasmBytes)
//   detect_and_read(frameBytes: Uint8Array RGB24, width, height, window_height)
//     The raw frame is copied into wasm memory and stored by the module via
//     iris_frame_set(ptr, len); the request JSON carries no frame.
//   readCrop(cropBytes: Uint8Array BGR, width, height, distance=false)
//     HESK #1176 (GPL-19C): the bytes ARE the crop (reader-native BGR base
//     bytes, the same layout IRIS fed its reader); the module runs the
//     reader directly on them (no finder, no internal center-band crop).
//     `distance` selects IRIS PixelReader.Read(..., distance) for `text`:
//     names use greedy CTC, distance strips use DistanceFormat.Text
//     (read.text goldens). Reply always also has `letters`: IRIS
//     PixelReader.ReadLetters (peak-based greedy), matching letters.text
//     and live PixelReadPath.DistanceAt. Overlay production currently
//     calls only detectAndRead; when it wires a distance crop it must
//     use reply.letters, not distance:true / reply.text. Reply
//     {type:'result', text, letters, logits:[int...]} with the raw int32
//     head accumulators. Same iris_frame_set transport. Don't convert
//     BGR->RGB; detectAndRead still takes RGB24.
//   dispose()
// Unknown request types are ignored by the module and reported back.
'use strict';

(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    } else {
        root.IrisWorker = api.IrisWorker;
    }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    class IrisWorker {
        constructor() {
            this.exports = null;
            this.memory = null;
            this.started = false;
        }

        async init(wasmBytes) {
            if (this.started) {
                throw new Error('iris-worker: already initialized');
            }
            if (!(wasmBytes instanceof Uint8Array) || wasmBytes.length === 0) {
                throw new Error('iris-worker: init requires the wasm bytes');
            }
            const module = await WebAssembly.compile(wasmBytes);
            const instance = await WebAssembly.instantiate(module, {});
            this.exports = instance.exports;
            this.memory = this.exports.memory;
            this.started = true;
        }

        _ensureStarted() {
            if (!this.started) {
                throw new Error('iris-worker: not initialized; call init() first');
            }
        }

        _writeBytes(bytes) {
            // Allocate scratch through the module's own allocator and re-read
            // memory.buffer: a grow inside iris_alloc detaches the old view.
            // Never write at a hardcoded address (the module owns its memory:
            // shadow stack, include_bytes! models, heap).
            const ptr = this.exports.iris_alloc(bytes.length);
            if (!ptr) {
                throw new Error('iris-worker: iris_alloc returned null');
            }
            const view = new Uint8Array(this.memory.buffer, ptr, bytes.length);
            view.set(bytes);
            return ptr;
        }

        _writeRequest(text) {
            return this._writeBytes(new TextEncoder().encode(text));
        }

        _readReply(ptr, len) {
            const view = new Uint8Array(this.memory.buffer, ptr, len);
            const text = new TextDecoder().decode(view);
            this.exports.iris_free(ptr, len);
            return text;
        }

        _callHandle(text) {
            const reqPtr = this._writeRequest(text);
            try {
                const ptr = this.exports.iris_handle(reqPtr, text.length);
                const replyLen = this.exports.iris_reply_len();
                if (!ptr || replyLen === 0) {
                    throw new Error('iris-worker: module returned an empty reply');
                }
                return JSON.parse(this._readReply(ptr, replyLen));
            } finally {
                this.exports.iris_dealloc(reqPtr, text.length);
            }
        }

        detectAndRead(frameBytes, width, height, windowHeight) {
            this._ensureStarted();
            if (!(frameBytes instanceof Uint8Array) || frameBytes.length === 0) {
                throw new Error('iris-worker: detectAndRead requires the raw RGB24 frame bytes');
            }
            // Copy the raw frame into module-allocated scratch; the module
            // copies the bytes into its own storage, so the scratch is freed
            // right away. The request JSON lives in a separate allocation.
            const framePtr = this.exports.iris_alloc(frameBytes.length);
            if (!framePtr) {
                throw new Error('iris-worker: iris_alloc returned null for the frame');
            }
            new Uint8Array(this.memory.buffer, framePtr, frameBytes.length).set(frameBytes);
            this.exports.iris_frame_set(framePtr, frameBytes.length);
            this.exports.iris_dealloc(framePtr, frameBytes.length);
            const request = JSON.stringify({
                type: 'detect_and_read',
                width,
                height,
                window_height: windowHeight,
            });
            return this._callHandle(request);
        }

        readCrop(cropBytes, width, height, distance) {
            this._ensureStarted();
            if (!(cropBytes instanceof Uint8Array) || cropBytes.length === 0) {
                throw new Error('iris-worker: readCrop requires the raw BGR crop bytes');
            }
            if (!(Number.isInteger(width) && width > 0) || !(Number.isInteger(height) && height > 0)) {
                throw new Error('iris-worker: readCrop requires positive integer width and height');
            }
            // Same transport as detectAndRead: the module copies the bytes into
            // its own storage, so the scratch is freed right away.
            const framePtr = this.exports.iris_alloc(cropBytes.length);
            if (!framePtr) {
                throw new Error('iris-worker: iris_alloc returned null for the crop');
            }
            new Uint8Array(this.memory.buffer, framePtr, cropBytes.length).set(cropBytes);
            this.exports.iris_frame_set(framePtr, cropBytes.length);
            this.exports.iris_dealloc(framePtr, cropBytes.length);
            const request = JSON.stringify({ type: 'read_crop', width, height, distance: !!distance });
            return this._callHandle(request);
        }

        sendUnknown(kind) {
            this._ensureStarted();
            return this._callHandle(JSON.stringify({ type: kind }));
        }

        dispose() {
            this.exports = null;
            this.memory = null;
            this.started = false;
        }
    }

    return { IrisWorker };
}));
