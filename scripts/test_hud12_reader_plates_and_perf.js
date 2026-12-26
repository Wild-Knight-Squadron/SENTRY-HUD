// SPDX-License-Identifier: GPL-3.0-only
/*
 * Regression tests for:
 * - Per-plate nameplate reading in iris.wasm (crops each detected plate instead
 *   of the old center-band stub; sets "name" on candidates; no unrelated band
 *   text on blank frames).
 * - Optional local screenshot regression (when SENTRY_HUD_TEST_SCREENSHOT is
 *   set, verifies player handles are read and ship contact codes are filtered
 *   by reader-supervisor.js).
 * - Off-main-thread iris-worker-thread.js (runs WASM in a Worker thread without
 *   blocking main-thread timers).
 * - Binary frame transfer & OffscreenCanvas reuse in capture-host.js / main.js.
 * - Overlay contact-list startup push in main.js createOverlayWindow().
 * - Settings UI "shown"/"hidden" badge sync in contact-lists-editor.js.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const vm = require("vm");
const { Worker } = require("worker_threads");

const root = path.join(__dirname, "..");
const wasmPath = path.join(root, "src", "renderer", "iris-reader", "iris.wasm");
const screenshotPath = process.env.SENTRY_HUD_TEST_SCREENSHOT || "";

// Minimal pure-Node PNG decoder (8-bit RGB/RGBA, non-interlaced) -> { width, height, rgb: Uint8Array }
function decodePngRgb24(filePath) {
  const buf = fs.readFileSync(filePath);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(buf.subarray(0, 8).equals(sig), "valid PNG signature");
  let offset = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0;
  const idatChunks = [];
  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString("ascii", offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    offset += 12 + len;
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === "IDAT") {
      idatChunks.push(data);
    } else if (type === "IEND") {
      break;
    }
  }
  assert.strictEqual(bitDepth, 8, "8-bit PNG expected");
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  assert.ok(bpp === 3 || bpp === 4, "RGB or RGBA PNG expected, got colorType=" + colorType);
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * bpp;
  const recon = new Uint8Array(height * stride);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : (pb <= pc ? b : c);
  };
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const srcOff = y * (stride + 1) + 1;
    const dstOff = y * stride;
    for (let x = 0; x < stride; x++) {
      const xVal = raw[srcOff + x];
      const a = x >= bpp ? recon[dstOff + x - bpp] : 0;
      const b = y > 0 ? recon[dstOff - stride + x] : 0;
      const c = (x >= bpp && y > 0) ? recon[dstOff - stride + x - bpp] : 0;
      let v = xVal;
      if (filter === 1) v = (xVal + a) & 0xff;
      else if (filter === 2) v = (xVal + b) & 0xff;
      else if (filter === 3) v = (xVal + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) v = (xVal + paeth(a, b, c)) & 0xff;
      recon[dstOff + x] = v;
    }
  }
  if (bpp === 3) return { width, height, rgb: recon };
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
    rgb[i] = recon[j];
    rgb[i + 1] = recon[j + 1];
    rgb[i + 2] = recon[j + 2];
  }
  return { width, height, rgb };
}

async function runWorkerCall(worker, payload, transferList) {
  return new Promise((resolve, reject) => {
    const id = Math.floor(Math.random() * 1e9);
    const onMsg = (msg) => {
      if (!msg || msg.id !== id) return;
      worker.off("message", onMsg);
      if (msg.ok) resolve(msg.reply);
      else reject(new Error(msg.error || "worker failed"));
    };
    worker.on("message", onMsg);
    worker.postMessage(Object.assign({ id }, payload), transferList || []);
  });
}

(async () => {
  const { replyToOverlayTags } = require(path.join(root, "src", "main", "reader-supervisor.js"));

  // 1. Contact-code filtering in reader-supervisor.js
  {
    const tags = replyToOverlayTags({
      type: "result",
      items: [
        { name: "EXAMPLE_PILOT", x: 1598, y: 768, w: 40, h: 12 },
        { name: "XB-6150-CT", x: 1845, y: 1066, w: 43, h: 12 },
        { text: "UNRELATED_BAND", confidence: 0.9 },
      ],
    }, 3416, 1419);
    assert.deepStrictEqual(tags.map((t) => t.display), ["EXAMPLE_PILOT"]);
    console.log("reader-supervisor: filters contact codes and band-only items: ok");
  }

  // 2. WASM per-plate reader + worker_threads non-blocking test
  if (fs.existsSync(wasmPath)) {
    const worker = new Worker(path.join(root, "src", "main", "iris-worker-thread.js"));
    try {
      await runWorkerCall(worker, { type: "load", wasmPath });

      // Blank grey frame -> 0 items (no unrelated center-band text)
      const blank = new Uint8Array(1920 * 1080 * 3).fill(128);
      const blankReply = await runWorkerCall(
        worker,
        { type: "readFrame", buffer: blank.buffer, width: 1920, height: 1080, windowHeight: 1080 },
        [blank.buffer]
      );
      assert.strictEqual(blankReply.type, "result");
      assert.strictEqual(blankReply.items.length, 0, "blank frame must yield 0 items");
      console.log("iris-wasm worker: blank frame yields 0 items: ok");

      // Optional local screenshot regression + main-thread responsiveness check
      if (screenshotPath && fs.existsSync(screenshotPath)) {
        const { width, height, rgb } = decodePngRgb24(screenshotPath);
        let ticks = 0;
        const ticker = setInterval(() => { ticks += 1; }, 25);
        const shotReply = await runWorkerCall(
          worker,
          { type: "readFrame", buffer: rgb.buffer, width, height, windowHeight: height },
          [rgb.buffer]
        );
        clearInterval(ticker);
        assert.strictEqual(shotReply.type, "result");
        assert.ok(ticks > 0, "main-thread timers must keep firing while worker runs WASM (ticks=" + ticks + ")");
        const named = shotReply.items.filter((it) => it && it.name).map((it) => it.name);
        const overlayTags = replyToOverlayTags(shotReply, width, height);
        const overlayNames = overlayTags.map((t) => t.display);
        const expected = (process.env.SENTRY_HUD_TEST_EXPECTED_HANDLES || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        if (expected.length > 0) {
          for (const handle of expected) {
            assert.ok(named.includes(handle), "must read expected handle, got: " + named.join(", "));
            assert.ok(overlayNames.includes(handle), "overlay tags must include expected handle");
          }
        } else {
          assert.ok(named.length > 0, "must read at least one player handle");
          assert.ok(overlayNames.length > 0, "overlay tags must include at least one player handle");
        }
        assert.ok(!overlayNames.includes("XB-6150-CT"), "overlay tags must filter ship contact code XB-6150-CT");
        console.log("iris-wasm screenshot regression: readCount=" + named.length + " overlayCount=" + overlayNames.length + " mainTicks=" + ticks + ": ok");
      } else {
        console.log("iris-wasm screenshot regression: skipped (local screenshot fixture not present)");
      }
    } finally {
      await worker.terminate();
    }
  } else {
    console.log("iris-wasm worker tests: skipped (iris.wasm not built)");
  }

  // 3. Binary frame grab + OffscreenCanvas reuse in capture-host.js
  {
    const hostSrc = fs.readFileSync(path.join(root, "src", "renderer", "capture-host.js"), "utf8");
    let canvasCount = 0;
    const rgba = new Uint8Array(8 * 4 * 4);
    for (let i = 0; i < rgba.length; i += 4) { rgba[i] = 10; rgba[i + 1] = 20; rgba[i + 2] = 30; rgba[i + 3] = 255; }
    const track = { readyState: "live", stop: () => {} };
    const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
    const videoStub = { muted: false, srcObject: null, videoWidth: 8, videoHeight: 4, play: async () => {} };
    const sandbox = {
      window: {},
      document: { createElement: () => videoStub },
      navigator: { mediaDevices: { getUserMedia: async () => stream } },
      OffscreenCanvas: function (w, h) {
        canvasCount += 1;
        this.width = w;
        this.height = h;
        this.getContext = () => ({ drawImage: () => {}, getImageData: () => ({ data: rgba }) });
      },
      Uint8Array,
      btoa: (s) => Buffer.from(s, "binary").toString("base64"),
      setTimeout,
      clearTimeout,
    };
    vm.createContext(sandbox);
    vm.runInContext(hostSrc, sandbox);
    const f1 = await sandbox.window.__sentryGrabFrame("window:1", { keepAlive: true, binary: true });
    const f2 = await sandbox.window.__sentryGrabFrame("window:1", { keepAlive: true, binary: true });
    assert.ok(f1 && ArrayBuffer.isView(f1.bytes) && f1.bytes.byteLength === 8 * 4 * 3);
    assert.ok(f2 && ArrayBuffer.isView(f2.bytes) && f2.bytes.byteLength === 8 * 4 * 3);
    assert.strictEqual(canvasCount, 1, "OffscreenCanvas must be reused across identical-size frames");
    sandbox.window.__sentryStopCapture();
    console.log("capture-host: binary frame transfer & OffscreenCanvas reuse: ok");
  }

  // 4. Overlay contact-list startup push & settings editor "shown"/"hidden" badge sync
  {
    const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
    const didFinishIdx = mainSrc.indexOf('overlayWindow.webContents.once("did-finish-load"');
    assert.ok(didFinishIdx > 0, "did-finish-load handler must exist");
    const didFinishBlock = mainSrc.slice(didFinishIdx, didFinishIdx + 600);
    assert.ok(didFinishBlock.includes("pushContactListsToOverlay()"), "overlay did-finish-load must push contact lists at startup");
    assert.ok(didFinishBlock.includes("refreshContactLists()"), "overlay did-finish-load must trigger refreshContactLists()");

    const edSrc = fs.readFileSync(path.join(root, "src", "renderer", "contact-lists-editor.js"), "utf8");
    assert.ok(
      edSrc.includes("list.show = showBox.checked; render();"),
      "contact-lists-editor must re-render badge when show checkbox toggles"
    );
    console.log("overlay startup push & settings show-badge sync: ok");
  }

  console.log("# done test_hud12_reader_plates_and_perf.js");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
