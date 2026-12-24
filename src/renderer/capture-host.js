// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: hidden capture-host page script (HUD-2, ticket 1413).
 *
 * The frame grab runs HERE (a real renderer with a DOM), not in the main
 * process: getUserMedia and OffscreenCanvas are renderer APIs. The main
 * process calls window.__sentryGrabFrame(sourceId, { keepAlive: true })
 * through webContents.executeJavaScript and receives a JSON string:
 *   { width, height, data } where data is base64 of raw RGB24 bytes.
 *
 * When keepAlive is true (the production capture loop), the MediaStream is
 * kept open across rounds so Wayland/PipeWire does not close the ScreenCast
 * session and re-prompt the user every poll. window.__sentryStopCapture()
 * stops and releases the active stream when reading pauses or stops.
 *
 * Capture rules (same as capture-policy.js): the caller passes ONLY the
 * Star Citizen window source id; "screen:" ids are rejected here as well
 * (whole-desktop capture is never used). No telemetry, no game memory
 * reads, no injection, no input into the game.
 */
"use strict";

(function () {
  let active = null; // { sourceId, stream, video, track }
  // Issue #16: when the desktop's saved screen-share permission no longer
  // grants the remembered window, the restore attempt is refused by the
  // portal. Remember that refusal so at most ONE chooser opens per
  // approval epoch: the main process clears it on an explicit retry and
  // after a successful re-pick. Never loops the prompt after a cancel.
  let lastDenied = null; // { sourceId, at }
  const DENY_TTL_MS = 30 * 60 * 1000;
  let reusableCanvas = null;
  let reusableCtx = null;
  let reusableW = 0;
  let reusableH = 0;

  function toBase64(bytes) {
    let bin = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function stopStream(stream) {
    if (!stream || typeof stream.getTracks !== "function") return;
    for (const t of stream.getTracks()) {
      try { t.stop(); } catch (e) { /* already stopped */ }
    }
  }

  function stopActiveCapture() {
    if (!active) return;
    const prev = active;
    active = null;
    if (prev.video) {
      try { prev.video.srcObject = null; } catch (e) { /* best effort */ }
    }
    stopStream(prev.stream);
  }

  function isTrackLive(track) {
    if (!track) return false;
    if (typeof track.readyState === "string" && track.readyState === "ended") return false;
    return true;
  }

  function waitForVideoDimensions(video, timeoutMs) {
    if (!video) return Promise.resolve(false);
    if (Number.isFinite(video.videoWidth) && video.videoWidth > 0 && Number.isFinite(video.videoHeight) && video.videoHeight > 0) {
      return Promise.resolve(true);
    }
    if (typeof video.addEventListener !== "function" || typeof setTimeout !== "function") {
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (typeof video.removeEventListener === "function") {
          try {
            video.removeEventListener("loadedmetadata", check);
            video.removeEventListener("resize", check);
          } catch (e) { /* ignore */ }
        }
        resolve(ok);
      };
      const check = () => {
        if (Number.isFinite(video.videoWidth) && video.videoWidth > 0 && Number.isFinite(video.videoHeight) && video.videoHeight > 0) {
          finish(true);
        }
      };
      const timer = setTimeout(() => finish(
        Number.isFinite(video.videoWidth) && video.videoWidth > 0 && Number.isFinite(video.videoHeight) && video.videoHeight > 0
      ), timeoutMs);
      video.addEventListener("loadedmetadata", check);
      video.addEventListener("resize", check);
    });
  }

  function grabFromVideo(video, binary) {
    const width = video.videoWidth;
    const height = video.videoHeight;
    if (!Number.isFinite(width) || width <= 0) return null;
    if (!Number.isFinite(height) || height <= 0) return null;
    if (!reusableCanvas || reusableW !== width || reusableH !== height) {
      reusableCanvas = new OffscreenCanvas(width, height);
      reusableCtx = reusableCanvas.getContext("2d", { willReadFrequently: true }) || reusableCanvas.getContext("2d");
      reusableW = width;
      reusableH = height;
    }
    const ctx = reusableCtx;
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0);
    const data = ctx.getImageData(0, 0, width, height).data;
    const bytes = new Uint8Array(width * height * 3);
    for (let i = 0, j = 0; i < bytes.length; i += 3, j += 4) {
      bytes[i] = data[j];
      bytes[i + 1] = data[j + 1];
      bytes[i + 2] = data[j + 2];
    }
    if (binary) return { width, height, bytes };
    return JSON.stringify({ width, height, data: toBase64(bytes) });
  }

  window.__sentryStopCapture = function () {
    stopActiveCapture();
    return true;
  };

  // Issue #16: clear the single-chooser denial memory. Called by the main
  // process after a successful re-pick and on an explicit Retry capture.
  window.__sentryClearDenial = function () {
    lastDenied = null;
    return true;
  };

  function isDeniedRecently(id) {
    if (!lastDenied || lastDenied.sourceId !== id) return false;
    const now = typeof Date.now === "function" ? Date.now() : 0;
    if (now - lastDenied.at > DENY_TTL_MS) {
      lastDenied = null;
      return false;
    }
    return true;
  }

  function markDenied(id) {
    const now = typeof Date.now === "function" ? Date.now() : 0;
    lastDenied = { sourceId: id, at: now };
  }

  // Grab one frame of the given window source as RGB24 bytes + dimensions,
  // JSON-stringified for the main process. Returns null on any failure
  // (the main process treats null as the pause path). Never throws.
  window.__sentryGrabFrame = async function (sourceId, opts) {
    const id = String(sourceId == null ? "" : sourceId);
    if (!id || /^screen:/i.test(id)) return null;
    const keepAlive = Boolean(opts && typeof opts === "object" && opts.keepAlive === true);
    const binary = Boolean(opts && typeof opts === "object" && opts.binary === true);

    if (keepAlive && active && active.sourceId === id && isTrackLive(active.track) && active.video) {
      try {
        const ready = await waitForVideoDimensions(active.video, 300);
        if (ready) {
          const frame = grabFromVideo(active.video, binary);
          if (frame) return frame;
        }
      } catch (err) {
        /* fall through to reopen */
      }
      stopActiveCapture();
    }

    if (typeof navigator === "undefined" || !navigator.mediaDevices) return null;
    if (keepAlive && active) stopActiveCapture();

    // Issue #16: a recently-denied source must not re-open the portal
    // chooser every poll round (that is the prompt-loop this issue fixes).
    if (isDeniedRecently(id)) return null;

    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          mandatory: {
            chromeMediaSource: "desktop",
            chromeMediaSourceId: id,
            maxFrameRate: 5,
          },
        },
      });
      const track = stream.getVideoTracks()[0];
      if (!track) return null;
      const video = document.createElement("video");
      video.muted = true;
      video.srcObject = stream;
      await video.play();
      const ready = await waitForVideoDimensions(video, 600);
      if (!ready) return null;
      const result = grabFromVideo(video, binary);
      if (!result) return null;
      if (keepAlive) {
        const entry = { sourceId: id, stream, video, track };
        active = entry;
        lastDenied = null; // a fresh approval clears the denial memory
        if (typeof track.addEventListener === "function") {
          track.addEventListener("ended", () => {
            if (active === entry) stopActiveCapture();
          });
        }
        stream = null; // ownership transferred to active
      }
      return result;
    } catch (err) {
      // Issue #16: a refused/cancelled getUserMedia means the saved
      // permission is gone or the user cancelled: remember the refusal so
      // the next round does not open another chooser (one chooser per
      // approval epoch, never a loop after a cancel).
      markDenied(id);
      if (keepAlive) stopActiveCapture();
      return null;
    } finally {
      if (stream) stopStream(stream);
    }
  };
})();
