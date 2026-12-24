// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: off-main-thread IRIS WASM reader worker.
 *
 * Runs PlateFinder + PixelReader WASM inference inside a Node worker_threads
 * Worker so full-frame OCR never blocks the Electron main process event loop
 * or freezes the control window. Receives raw RGB24 ArrayBuffers via
 * zero-copy transfer.
 */
"use strict";

const { parentPort } = require("worker_threads");
const fs = require("fs");
const path = require("path");
const { IrisReader } = require(path.join(__dirname, "..", "renderer", "iris-reader", "iris-reader.js"));

let reader = null;

parentPort.on("message", async (msg) => {
  if (!msg || typeof msg !== "object") return;
  const id = msg.id;
  try {
    if (msg.type === "load") {
      if (!reader) reader = new IrisReader();
      if (!reader.running) {
        const bytes = fs.readFileSync(String(msg.wasmPath || ""));
        await reader.start(bytes);
      }
      parentPort.postMessage({ id, ok: true });
      return;
    }
    if (msg.type === "readFrame") {
      if (!reader || !reader.running) {
        throw new Error("iris-worker-thread: reader not loaded");
      }
      const bytes = new Uint8Array(msg.buffer);
      const reply = reader.readFrame(bytes, msg.width, msg.height, msg.windowHeight);
      parentPort.postMessage({ id, ok: true, reply });
      return;
    }
    if (msg.type === "stop") {
      if (reader) {
        try { reader.stop(); } catch { /* already stopped */ }
        reader = null;
      }
      parentPort.postMessage({ id, ok: true });
      return;
    }
    parentPort.postMessage({ id, ok: false, error: "unknown message type" });
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: String((err && err.message) || err) });
  }
});
