// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD-11: Wayland persistent capture, GlobalShortcuts portal helper,
 * in-overlay citizen/org lookup panel + Add to contacts explanation,
 * overlay filter-list layout mode (per-list vs combined), and observed-name
 * fall-off duration (1-60 min per list + global default).
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const capturePolicy = require(path.join(root, "src", "main", "capture-policy.js"));
const contactLists = require(path.join(root, "src", "main", "contact-lists.js"));
const observedPlayers = require(path.join(root, "src", "main", "observed-players.js"));
const waylandShortcut = require(path.join(root, "src", "main", "wayland-global-shortcut.js"));

async function main() {
  // 1. capture-policy: Wayland portal window source acceptance (still forbids screen:)
  {
    const waylandSources = [
      { id: "screen:0:0", name: "Screen 1", display_id: "0" },
      { id: "window:42:0", name: "Window", display_id: "" },
    ];
    assert.strictEqual(capturePolicy.pickGameSource(waylandSources), null);
    const picked = capturePolicy.pickGameSource(waylandSources, { allowWaylandPortalWindow: true });
    assert.ok(picked && picked.id === "window:42:0");
    assert.strictEqual(
      capturePolicy.pickGameSource([{ id: "screen:0:0", name: "Star Citizen", display_id: "0" }], { allowWaylandPortalWindow: true }),
      null,
      "screen: whole-desktop sources must never be accepted even on Wayland"
    );
    console.log("capture-policy.js: Wayland portal window pick (no screen:): ok");
  }

  // 2. capture-host.js: persistent stream reuse with keepAlive: true
  {
    const hostSrc = fs.readFileSync(path.join(root, "src", "renderer", "capture-host.js"), "utf8");
    const rgba = new Uint8Array(8 * 4 * 4).fill(128);
    let getUserMediaCalls = 0;
    let stopCalls = 0;
    let trackState = "live";
    const track = {
      get readyState() { return trackState; },
      stop: () => { stopCalls += 1; trackState = "ended"; },
      addEventListener: () => {},
    };
    const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
    const videoStub = { muted: false, srcObject: null, videoWidth: 8, videoHeight: 4, play: async () => {} };
    const winStub = {};
    const sandbox = {
      window: winStub,
      navigator: {
        mediaDevices: {
          getUserMedia: async () => {
            getUserMediaCalls += 1;
            trackState = "live";
            return stream;
          },
        },
      },
      document: { createElement: () => videoStub },
      OffscreenCanvas: class {
        constructor(w, h) { this.width = w; this.height = h; }
        getContext() {
          return {
            drawImage: () => {},
            getImageData: (_x, _y, w, h) => ({ data: rgba.slice(0, w * h * 4) }),
          };
        }
      },
      btoa: (s) => Buffer.from(s, "binary").toString("base64"),
      JSON, Number, String, Uint8Array, Promise, setTimeout, clearTimeout, console,
    };
    vm.createContext(sandbox);
    vm.runInContext(hostSrc, sandbox);

    const f1 = await winStub.__sentryGrabFrame("window:99", { keepAlive: true });
    const f2 = await winStub.__sentryGrabFrame("window:99", { keepAlive: true });
    assert.ok(f1 && f2, "both persistent grabs must succeed");
    assert.strictEqual(getUserMediaCalls, 1, "keepAlive must reuse the stream without calling getUserMedia again");
    assert.strictEqual(stopCalls, 0, "keepAlive must keep the stream open across rounds");

    winStub.__sentryStopCapture();
    assert.strictEqual(stopCalls, 1, "__sentryStopCapture must stop the persistent stream");
    console.log("capture-host.js: persistent keepAlive stream reuse: ok");
  }

  // 3. wayland-global-shortcut.js: helper line parsing + status formatting
  {
    assert.deepStrictEqual(
      waylandShortcut.parseHelperLine('{"type":"activated","id":"interact-mode","timestamp":123}'),
      { type: "activated", id: "interact-mode", timestamp: 123 }
    );
    assert.strictEqual(waylandShortcut.parseHelperLine("not json"), null);

    const portalSt = waylandShortcut.formatShortcutStatus({ portalBound: true, portalTrigger: "Ctrl+Shift+S", isWayland: true });
    assert.strictEqual(portalSt.backend, "wayland-portal");
    assert.strictEqual(portalSt.active, true);

    const inUseSt = waylandShortcut.formatShortcutStatus({ x11InUse: true, isWayland: true });
    assert.strictEqual(inUseSt.backend, "in-use");
    assert.strictEqual(inUseSt.active, false);
    assert.ok(inUseSt.detail.includes("already in use"));
    console.log("wayland-global-shortcut.js: parseHelperLine & formatShortcutStatus: ok");
  }

  // 4. contact-lists.js: overlayLayout (per-list vs combined) + fallOffMinutes (1-60)
  {
    assert.deepStrictEqual(Array.from(contactLists.FALL_OFF_STEPS_MINUTES), [1, 2, 5, 10, 15, 30, 45, 60]);
    assert.strictEqual(contactLists.normalizeFallOffMinutes(0, 10), 1);
    assert.strictEqual(contactLists.normalizeFallOffMinutes(120, 10), 60);
    assert.strictEqual(contactLists.normalizeFallOffMinutes(15, 10), 15);
    assert.strictEqual(contactLists.normalizeOverlayLayout("combined"), "combined");
    assert.strictEqual(contactLists.normalizeOverlayLayout("bogus"), "per-list");

    const book = contactLists.normalizeContactLists({
      overlayLayout: "combined",
      defaultFallOffMinutes: 15,
      lists: [
        {
          id: "squad",
          name: "Squad",
          filters: { join: "any", items: [{ f: "org", op: "eq", value: "WKS" }] },
          fields: ["org"],
          show: true,
          fallOffMinutes: 5,
        },
        {
          id: "defaulted",
          name: "Defaulted",
          filters: { join: "any", items: [{ f: "handle", op: "known", value: "" }] },
          fields: ["org"],
          show: true,
        },
      ],
    });
    assert.strictEqual(book.overlayLayout, "combined");
    assert.strictEqual(book.defaultFallOffMinutes, 15);
    assert.strictEqual(book.lists[0].fallOffMinutes, 5);
    assert.strictEqual(book.lists[1].fallOffMinutes, 15);
    console.log("contact-lists.js: overlayLayout & fallOffMinutes normalization: ok");
  }

  // 5. observed-players.js: per-list fall-off expiration
  {
    const book = observedPlayers.createObservedPlayersBook();
    const t0 = 1_700_000_000_000;
    book.recordObserved([{ display: "RecentPilot", state: "ready" }], t0 + 8 * 60_000);
    book.recordObserved([{ display: "StalePilot", state: "ready" }], t0);
    book.updateEnrichment("RecentPilot", { org: "WKS" }, "ready");
    book.updateEnrichment("StalePilot", { org: "WKS" }, "ready");

    const listsBook = contactLists.normalizeContactLists({
      defaultFallOffMinutes: 10,
      lists: [
        { id: "short", name: "Short (5m)", filters: { join: "any", items: [{ f: "org", op: "eq", value: "WKS" }] }, fields: ["org"], show: true, fallOffMinutes: 5 },
        { id: "long", name: "Long (30m)", filters: { join: "any", items: [{ f: "org", op: "eq", value: "WKS" }] }, fields: ["org"], show: true, fallOffMinutes: 30 },
      ],
    });

    const payload = book.buildTabbedPayload(listsBook, contactLists, t0 + 10 * 60_000);
    const shortTab = payload.tabs.find((t) => t.id === "short");
    const longTab = payload.tabs.find((t) => t.id === "long");
    assert.deepStrictEqual(shortTab.rows.map((r) => r.handle), ["RecentPilot"]);
    assert.deepStrictEqual(longTab.rows.map((r) => r.handle), ["RecentPilot", "StalePilot"]);
    console.log("observed-players.js: per-list fall-off expiration: ok");
  }

  // 6. overlay.js: the lookup action opens the focusable floating lookup
  //    window through the main process (issue #22), plus combined vs
  //    per-list overlay widget rendering
  {
    const overlaySrc = fs.readFileSync(path.join(root, "src", "renderer", "overlay.js"), "utf8");
    function makeEl(id) {
      return {
        id,
        hidden: true,
        textContent: "",
        className: "",
        dataset: {},
        style: {},
        children: [],
        listeners: {},
        classList: { add() {} },
        setAttribute(k, v) { this[k] = v; },
        appendChild(c) { this.children.push(c); return c; },
        addEventListener(t, cb) { (this.listeners[t] = this.listeners[t] || []).push(cb); },
        fire(t, ev) { (this.listeners[t] || []).forEach((cb) => cb(ev)); },
        focus() { this.focused = true; },
      };
    }
    const els = {
      "hud-stage": makeEl("hud-stage"),
      "hud-grid": makeEl("hud-grid"),
      "hud-mode-badge": makeEl("hud-mode-badge"),
      "hud-done": makeEl("hud-done"),
      "hud-account": makeEl("hud-account"),
      "hud-rep-open": makeEl("hud-rep-open"),
      "hud-lookup-open": makeEl("hud-lookup-open"),
      "hud-lists": makeEl("hud-lists"),
    };
    let modeHandler = null;
    let listsHandler = null;
    let opens = 0;
    const sandbox = {
      window: {
        SentryOverlayUi: { create: () => ({ render: () => 0 }) },
        sentryHud: {
          onTags: () => {},
          onWidgetSettings: () => {},
          onMode: (cb) => { modeHandler = cb; },
          onAccount: () => {},
          onContactLists: (cb) => { listsHandler = cb; },
          exitInteract: () => Promise.resolve({ mode: "play" }),
          openLookup: () => { opens += 1; return Promise.resolve({ ok: true }); },
        },
        innerWidth: 1920,
        innerHeight: 1080,
        addEventListener: () => {},
      },
      document: {
        body: { setAttribute: () => {} },
        getElementById: (id) => els[id] || null,
        createElement: (tag) => makeEl(tag),
      },
      console,
    };
    sandbox.SentryHudAuth = require(path.join(root, "src", "renderer", "auth-state.js"));
    vm.createContext(sandbox);
    vm.runInContext(overlaySrc, sandbox);

    // Issue #22: the action ALWAYS routes through the main process to the
    // focusable floating lookup window; the overlay window is created
    // focusable:false and KWin Wayland never grants it keyboard focus.
    modeHandler("interact");
    els["hud-lookup-open"].fire("click");
    assert.strictEqual(opens, 1, "the lookup action opens the floating lookup window through the main process");
    els["hud-lookup-open"].fire("click");
    assert.strictEqual(opens, 2, "every click opens (focuses) the window through the main process");
    // The overlay markup must not carry an in-overlay lookup panel any
    // more: it can never receive keyboard focus in the non-focusable
    // overlay window (issue #22 root cause).
    const overlayHtml = fs.readFileSync(path.join(root, "src", "renderer", "overlay.html"), "utf8");
    assert.ok(!overlayHtml.includes('id="hud-lookup-panel"'), "no in-overlay lookup panel markup (issue #22)");
    assert.ok(!overlayHtml.includes('id="lk-query"'), "no in-overlay query field markup (issue #22)");
    assert.ok(!overlaySrc.includes('getElementById("lk-query")'), "overlay.js must not read an in-overlay query field");

    // Combined vs per-list overlay widgets
    listsHandler({
      overlayLayout: "combined",
      lists: [
        { id: "a", name: "List A", fields: ["org"], rows: [], total: 0 },
        { id: "b", name: "List B", fields: ["org"], rows: [], total: 0 },
      ],
    });
    assert.strictEqual(els["hud-lists"].children.length, 1, "combined mode renders 1 widget");
    assert.strictEqual(els["hud-lists"].children[0].className, "overlay-lists-combined");

    els["hud-lists"].children = [];
    listsHandler({
      overlayLayout: "per-list",
      lists: [
        { id: "a", name: "List A", fields: ["org"], rows: [], total: 0 },
        { id: "b", name: "List B", fields: ["org"], rows: [], total: 0 },
      ],
    });
    assert.strictEqual(els["hud-lists"].children.length, 2, "per-list mode renders 1 widget per list");
    console.log("overlay.js: in-overlay lookup panel & combined/per-list widgets: ok");
  }

  // 7. lookup.js: clarifies Add to contacts for citizen vs org
  {
    const lookupSrc = fs.readFileSync(path.join(root, "src", "renderer", "lookup.js"), "utf8");
    function mk(id) {
      return {
        id, hidden: false, disabled: false, textContent: "", value: "", className: "",
        children: [], listeners: {},
        replaceChildren() { this.children = []; },
        appendChild(c) { this.children.push(c); return c; },
        addEventListener(t, cb) { (this.listeners[t] = this.listeners[t] || []).push(cb); },
      };
    }
    const els = {};
    for (const id of [
      "lk-query", "lk-look-up", "lk-search", "lk-status", "lk-results-section", "lk-results",
      "lk-answer-section", "lk-answer-title", "lk-rows", "lk-add-contact", "lk-contact-help",
      "lk-report", "lk-message", "lk-close"
    ]) els[id] = mk(id);
    let onRes = null;
    const sb = {
      window: {
        SentryLookupModel: require(path.join(root, "src", "renderer", "lookup-model.js")),
        sentryHudLookup: {
          onResult: (cb) => { onRes = cb; },
          onAccount: () => {},
          addContact: () => Promise.resolve({ ok: true }),
          close: () => Promise.resolve({ ok: true }),
        },
      },
      document: { getElementById: (id) => els[id] || null, createElement: (t) => mk(t) },
      Promise, console,
    };
    vm.createContext(sb);
    vm.runInContext(lookupSrc, sb);

    onRes({ state: "ok", kind: "citizen", rows: [{ label: "Handle", value: "EXAMPLE_PILOT" }], target: { type: "citizen", id: "EXAMPLE_PILOT" } });
    assert.ok(els["lk-contact-help"].textContent.includes("no server write"));
    assert.ok(els["lk-contact-help"].textContent.includes("filtered contact lists"));

    onRes({ state: "ok", kind: "org", rows: [{ label: "SID", value: "WKS" }], target: { type: "org", id: "WKS" } });
    assert.ok(els["lk-contact-help"].textContent.includes("no server write"));
    assert.ok(els["lk-contact-help"].textContent.includes("not player rows"));
    console.log("lookup.js: Add to contacts explanation for citizen & org: ok");
  }

  console.log("# done test_hud11_wayland_capture_shortcut_lookup.js");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
