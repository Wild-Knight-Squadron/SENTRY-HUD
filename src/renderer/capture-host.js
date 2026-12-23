// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: hidden capture-host page script (HUD-2, ticket 1413).
 *
 * The frame grab runs HERE (a real renderer with a DOM), not in the main
 * process: getUserMedia and OffscreenCanvas are renderer APIs. The main
 * process calls window.__sentryGrabFrame(sourceId) through
 * webContents.executeJavaScript and receives a JSON string:
 *   { width, height, data } where data is base64 of raw RGB24 bytes.
 *
 * Capture rules (same as capture-policy.js): the caller passes ONLY the
 * Star Citizen window source id; "screen:" ids are rejected here as well
 * (whole-desktop capture is never used). No telemetry, no game memory
 * reads, no injection, no input into the game.
 */
"use strict";

(function () {
  function toBase64(bytes) {
    let bin = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  // Grab one frame of the given window source as RGB24 bytes + dimensions,
  // JSON-stringified for the main process. Returns null on any failure
  // (the main process treats null as the pause path). Never throws.
  window.__sentryGrabFrame = async function (sourceId) {
    const id = String(sourceId == null ? "" : sourceId);
    if (!id || /^screen:/i.test(id)) return null;
    if (typeof navigator === "undefined" || !navigator.mediaDevices) return null;
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          mandatory: {
            chromeMediaSource: "desktop",
            chromeMediaSourceId: id,
          },
        },
      });
      const track = stream.getVideoTracks()[0];
      if (!track) return null;
      const video = document.createElement("video");
      video.muted = true;
      video.srcObject = stream;
      await video.play();
      const width = video.videoWidth;
      const height = video.videoHeight;
      if (!Number.isFinite(width) || width <= 0) return null;
      if (!Number.isFinite(height) || height <= 0) return null;
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(video, 0, 0);
      const data = ctx.getImageData(0, 0, width, height).data;
      const bytes = new Uint8Array(width * height * 3);
      for (let i = 0; i < bytes.length; i += 3) {
        const j = (i / 3) * 4;
        bytes[i] = data[j];
        bytes[i + 1] = data[j + 1];
        bytes[i + 2] = data[j + 2];
      }
      return JSON.stringify({ width, height, data: toBase64(bytes) });
    } catch (err) {
      return null;
    } finally {
      if (stream) {
        for (const t of stream.getTracks()) {
          try { t.stop(); } catch (e) { /* already stopped */ }
        }
      }
    }
  };
})();