// Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
// SPDX-License-Identifier: GPL-3.0-only
// GPL-19: thin wrapper over IrisWorker. start() loads the wasm module
// (compiled-in models), stop() disposes it, readFrame() runs one
// detect_and_read round trip. Load errors are surfaced to the caller.
//
// GPL-19B: loads as BOTH a Node CommonJS module and a classic browser
// <script> (root.IrisReader). In the browser path there is no fs/path:
// the wasm bytes must be passed to start() by the caller (the reader host
// window gets them through the narrow preload bridge, which reads the one
// packaged iris.wasm next to the main module).
// Production Overlay has no distance-strip crop yet. When one is wired,
// call worker.readCrop(bgr, w, h) and use reply.letters (IRIS ReadLetters
// / PixelReadPath.DistanceAt). Do not pass distance:true and use
// reply.text — that is DistanceFormat / PixelReader.Read, the golden
// harness path, not the live app.
'use strict';

(function (root, factory) {
    const api = factory(typeof require === 'function' ? require : null);
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    } else {
        root.IrisReader = api.IrisReader;
    }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (nodeRequire) {
    'use strict';

    // Node-only disk fallback for the existing tests: read the build product
    // next to this file when no bytes are passed. Never used in the browser
    // (nodeRequire is null there), so the browser path touches no fs/path.
    let fs = null;
    let path = null;
    let wasmPath = null;
    let IrisWorkerClass = null;

    function initNodeModules() {
        if (IrisWorkerClass || !nodeRequire) {
            return;
        }
        fs = nodeRequire('fs');
        path = nodeRequire('path');
        wasmPath = path.join(__dirname, 'iris.wasm');
        IrisWorkerClass = nodeRequire('./iris-worker').IrisWorker;
    }

    class IrisReader {
        constructor() {
            initNodeModules();
            const WorkerCtor = IrisWorkerClass || (typeof IrisWorker !== "undefined" ? IrisWorker : root.IrisWorker);
            this.worker = new WorkerCtor();
            this.running = false;
        }

        async start(wasmBytes) {
            if (this.running) {
                throw new Error('iris-reader: already started');
            }
            let bytes = wasmBytes;
            if (!bytes) {
                if (!fs) {
                    throw new Error(
                        'iris-reader: in the browser path start() needs the wasm bytes from the main-process bridge'
                    );
                }
                if (!fs.existsSync(wasmPath)) {
                    throw new Error(
                        'iris-reader: iris.wasm not built; run npm run build:iris-wasm first'
                    );
                }
                bytes = fs.readFileSync(wasmPath);
            }
            await this.worker.init(bytes);
            this.running = true;
        }

        stop() {
            if (!this.running) {
                return;
            }
            this.worker.dispose();
            this.running = false;
        }

        readFrame(frameBytes, width, height, windowHeight) {
            if (!this.running) {
                throw new Error('iris-reader: not started');
            }
            return this.worker.detectAndRead(frameBytes, width, height, windowHeight);
        }
    }

    return { IrisReader };
}));
