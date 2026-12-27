// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: SENTRY-API sign-in helpers (HUD-5, ticket 1416).
 *
 * Pure module, no Electron. Two flows, both against the SENTRY-API origin
 * only (the API base is fixed, never user- or server-supplied):
 *
 * 1. NAVCOM-ID device code (RFC 8628 style, the same flow SENTRY Overlay
 *    uses on Linux): POST {apiBase}/api/v1/auth/device/start returns a
 *    user code + verification address + an opaque poll token; the user
 *    approves on the verification page; POST {apiBase}/api/v1/auth/device/
 *    poll returns a one-time pickup; the pickup redeems through
 *    POST {apiBase}/api/v1/auth/pickup for the session token. The poll
 *    token and the pickup stay in memory only and are never logged.
 *
 * 2. SENTRY-API key: the key the user pastes is checked once against
 *    GET {apiBase}/api/v1/auth/me with "Authorization: Bearer <key>"; a
 *    200 with a handle confirms it. The key itself is never logged.
 *
 * Only https SENTRY-API origins are accepted (API_BASE_ALLOWLIST); the
 * verification address from /device/start must be https navcom.ai (never
 * a server-supplied arbitrary link), mirroring SENTRY Overlay's device
 * login rules.
 */

"use strict";

const DEVICE_MIN_INTERVAL_S = 5;
const DEVICE_MAX_INTERVAL_S = 30;
const DEVICE_MAX_LIFETIME_S = 900;
const POLL_RE = /^[A-Za-z0-9_-]{32,64}$/;
const USER_CODE_RE = /^[A-Z0-9]{4}-?[A-Z0-9]{4}$/;
const VERIFY_HOSTS = ["navcom.ai"];
const API_BASE_ALLOWLIST = ["https://sentry.wildknightsquadron.com"];

function normalizeApiBase(value) {
  const raw = String(value == null ? "" : value).trim().replace(/\/+$/, "");
  if (!raw) return "";
  let u;
  try { u = new URL(raw); } catch { return ""; }
  if (u.protocol !== "https:") return "";
  if (u.username || u.password) return "";
  if (u.port && u.port !== "443") return "";
  return API_BASE_ALLOWLIST.includes(u.origin) ? u.origin : "";
}

function apiRoot(apiBase) {
  return String(apiBase || "").replace(/\/+$/, "");
}

function deviceStartUrl(apiBase) {
  return `${apiRoot(apiBase)}/api/v1/auth/device/start`;
}

function devicePollUrl(apiBase) {
  return `${apiRoot(apiBase)}/api/v1/auth/device/poll`;
}

function pickupRedeemUrl(apiBase) {
  return `${apiRoot(apiBase)}/api/v1/auth/pickup`;
}

function meUrl(apiBase) {
  return `${apiRoot(apiBase)}/api/v1/auth/me`;
}

function clampInt(value, lo, hi, dflt) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return dflt;
  return Math.max(lo, Math.min(hi, n));
}

/** Only show https navcom.ai addresses (never a server-supplied arbitrary link). */
function safeVerificationUrl(value) {
  try {
    const u = new URL(String(value || ""));
    if (u.protocol !== "https:") return "";
    if (!VERIFY_HOSTS.includes(u.hostname.toLowerCase())) return "";
    if (u.username || u.password || (u.port && u.port !== "443")) return "";
    return u.href;
  } catch {
    return "";
  }
}

/** "https://navcom.ai/device" -> "navcom.ai/device" for display. */
function displayUrl(value) {
  const safe = safeVerificationUrl(value);
  if (!safe) return "";
  const u = new URL(safe);
  return `${u.hostname}${u.pathname === "/" ? "" : u.pathname.replace(/\/+$/, "")}`;
}

function normalizeUserCode(value) {
  const raw = String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (raw.length !== 8) return "";
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

/** Validate the /device/start response. Returns null when unusable. */
function parseDeviceStart(httpStatus, body) {
  const status = Number(httpStatus) || 0;
  const data = body && typeof body === "object" ? body : null;
  if (status === 429) return { error: "rate_limited", lastStatus: 429 };
  if (status === 0 || status === 499 || (status >= 500 && status <= 599)) return { error: "transient", lastStatus: status };
  if (status !== 200 || !data) return { error: "failed", lastStatus: status };
  const poll = String(data.poll || "");
  const userCode = normalizeUserCode(data.user_code);
  const verify = safeVerificationUrl(data.verification_uri);
  if (!POLL_RE.test(poll) || !userCode || !USER_CODE_RE.test(userCode) || !verify) return { error: "failed" };
  const complete = safeVerificationUrl(data.verification_uri_complete);
  return {
    poll,
    userCode,
    verificationUri: verify,
    verificationDisplay: displayUrl(verify),
    verificationUriComplete: complete,
    expiresIn: clampInt(data.expires_in, 60, DEVICE_MAX_LIFETIME_S, 600),
    interval: clampInt(data.interval, DEVICE_MIN_INTERVAL_S, DEVICE_MAX_INTERVAL_S, DEVICE_MIN_INTERVAL_S),
  };
}

/**
 * Classify one /device/poll response. pending / slow_down keep polling
 * (slow_down widens the interval); ok carries the pickup; denied / expired
 * / error are terminal. 429 and 5xx (API deploys) are transient.
 */
function classifyDevicePoll(httpStatus, body, currentInterval) {
  const status = Number(httpStatus) || 0;
  const data = body && typeof body === "object" ? body : {};
  const cur = clampInt(currentInterval, DEVICE_MIN_INTERVAL_S, DEVICE_MAX_INTERVAL_S, DEVICE_MIN_INTERVAL_S);
  const serverInterval = clampInt(data.interval, DEVICE_MIN_INTERVAL_S, DEVICE_MAX_INTERVAL_S, cur);
  if (status === 200 && data.status === "ok" && data.pickup) {
    return { state: "ok", pickup: String(data.pickup) };
  }
  if (status === 202) {
    if (data.status === "slow_down") {
      return { state: "pending", interval: Math.min(DEVICE_MAX_INTERVAL_S, Math.max(serverInterval, cur + 5)) };
    }
    return { state: "pending", interval: Math.max(serverInterval, cur) };
  }
  if (status === 403) return { state: "denied" };
  if (status === 410) return { state: "expired" };
  if (status === 429) return { state: "pending", interval: Math.min(DEVICE_MAX_INTERVAL_S, cur + 5) };
  if (status === 0 || (status >= 500 && status <= 599)) return { state: "pending", interval: cur };
  return { state: "error" };
}

function deviceStatusText(state) {
  switch (state) {
    case "starting": return "Getting a code…";
    case "pending": return "Waiting for you to approve on the other device���";
    case "ok": return "Approved. Signing in…";
    case "denied": return "Sign-in was declined or this account can't sign in.";
    case "expired": return "The code expired. Get a new code to try again.";
    case "rate_limited": return "Too many codes requested. Wait a few minutes and try again.";
    case "unavailable": return "Code sign-in is not available right now. Try again soon.";
    default: return "Code sign-in failed. Get a new code to try again.";
  }
}

/**
 * Progress text for the "requesting sign-in code" phase (HUD-41). Shown
 * in the Account tab while the /device/start retries run, so a 503
 * ("Service busy"), a 429 or a network failure never looks like a dead
 * button.
 */
function deviceStartProgressText(progress) {
  const p = progress && typeof progress === "object" ? progress : {};
  if (p.error === "rate_limited" || Number(p.lastStatus) === 429) return "Too many codes requested. Waiting a moment…";
  if (Number(p.lastStatus) === 503) return "The server is busy (HTTP 503). Retrying…";
  if (p.lastStatus !== undefined && Number(p.lastStatus) === 0) return "Can't reach the sign-in server. Retrying…";
  return "Requesting sign-in code…";
}

async function readJson(res) {
  try {
    return res && typeof res.json === "function" ? await res.json() : null;
  } catch {
    return null;
  }
}

/** Start errors worth retrying quietly (network, 429, 5xx/499). */
function isTransientStartError(err) {
  return err === "unavailable" || err === "rate_limited" || err === "transient";
}

async function startDeviceLogin(apiBase, fetchImpl) {
  const base = normalizeApiBase(apiBase);
  if (!base) return { error: "unavailable", lastStatus: 0 };
  try {
    const res = await fetchImpl(deviceStartUrl(base), {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: "{}",
    });
    return parseDeviceStart(res && res.status, await readJson(res));
  } catch {
    return { error: "unavailable", lastStatus: 0 };
  }
}

/**
 * startDeviceLogin with retries/backoff on transient errors. Gives up
 * (returns the last error) only after maxAttempts or when stopped().
 * HUD-41: opts.onProgress(progress) is invoked before every retry sleep
 * and once for the final failure, with { attempt, maxAttempts, error,
 * lastStatus, retrying } - the caller shows the user what is happening
 * (busy server, unreachable, ...) instead of waiting in silence.
 */
async function startDeviceLoginWithRetry(apiBase, fetchImpl, opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const max = Number(o.maxAttempts) || 6;
  const sleep = typeof o.sleep === "function" ? o.sleep : (ms) => new Promise((r) => setTimeout(r, ms));
  const stopped = typeof o.stopped === "function" ? o.stopped : () => false;
  const onProgress = typeof o.onProgress === "function" ? o.onProgress : null;
  const report = (attempt, retrying, lastErr) => {
    if (!onProgress) return;
    onProgress({
      attempt,
      maxAttempts: max,
      error: lastErr && lastErr.error ? lastErr.error : "unavailable",
      lastStatus: lastErr && Number(lastErr.lastStatus) || 0,
      retrying: Boolean(retrying),
    });
  };
  let delay = Number(o.baseDelayMs) || 1000;
  let last = { error: "unavailable", lastStatus: 0 };
  for (let i = 0; i < max; i += 1) {
    if (stopped()) return { error: "cancelled" };
    last = await startDeviceLogin(apiBase, fetchImpl);
    if (!last || !last.error || !isTransientStartError(last.error)) return last;
    if (i + 1 < max) {
      report(i + 1, true, last);
      await sleep(delay);
      delay = Math.min(15000, delay * 2);
    }
  }
  report(max, false, last);
  return last;
}

/**
 * Poll until ok / denied / expired / error / cancelled, respecting the
 * server interval and the code lifetime. `sleep` and `now` are injectable
 * for tests. Resolves { state, pickup? }.
 */
function createDevicePoller(opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const fetchImpl = o.fetchImpl;
  const url = o.url || devicePollUrl(o.apiBase);
  const poll = String(o.poll || "");
  const nowFn = typeof o.now === "function" ? o.now : Date.now;
  const lifetimeMs = clampInt(o.expiresIn, 60, DEVICE_MAX_LIFETIME_S, 600) * 1000;
  let interval = clampInt(o.interval, DEVICE_MIN_INTERVAL_S, DEVICE_MAX_INTERVAL_S, DEVICE_MIN_INTERVAL_S);
  let stopped = false;
  let wake = null;
  const sleep = typeof o.sleep === "function"
    ? o.sleep
    : (ms) => new Promise((resolve) => {
      const t = setTimeout(() => { wake = null; resolve(); }, ms);
      wake = () => { clearTimeout(t); wake = null; resolve(); };
    });

  async function once() {
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ poll }),
      });
      return classifyDevicePoll(res && res.status, await readJson(res), interval);
    } catch {
      return { state: "pending", interval };
    }
  }

  async function run() {
    if (!POLL_RE.test(poll)) return { state: "error" };
    const startedAt = nowFn();
    for (;;) {
      await sleep(interval * 1000);
      if (stopped) return { state: "cancelled" };
      if (nowFn() - startedAt >= lifetimeMs) return { state: "expired" };
      const r = await once();
      if (stopped) return { state: "cancelled" };
      if (r.state !== "pending") return r;
      interval = r.interval || interval;
      if (typeof o.onPending === "function") o.onPending(interval);
    }
  }

  return {
    start: run,
    stop: () => {
      stopped = true;
      if (typeof wake === "function") wake();
    },
    getInterval: () => interval,
  };
}

/**
 * Redeem the one-time pickup for the session token (POST /api/v1/auth/
 * pickup { pickup }). Returns { ok, token, handle } or { ok: false,
 * error }. The pickup and the token are never logged; retries on 429/5xx/
 * network with backoff (the pickup is valid a few minutes), like SENTRY
 * Overlay's redeem path.
 */
async function redeemPickup(apiBase, pickup, opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const fetchImpl = typeof o.fetchImpl === "function" ? o.fetchImpl : fetch;
  const sleep = typeof o.sleep === "function" ? o.sleep : (ms) => new Promise((r) => setTimeout(r, ms));
  const base = normalizeApiBase(apiBase);
  const token = String(pickup == null ? "" : pickup).trim();
  if (!base || !token) return { ok: false, error: "missing input" };
  let delay = Number(o.baseDelayMs) || 1000;
  const max = Number(o.maxAttempts) || 7;
  let res = null;
  for (let attempt = 0; attempt < max; attempt += 1) {
    try {
      res = await fetchImpl(pickupRedeemUrl(base), {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ pickup: token }),
      });
    } catch {
      res = null;
    }
    const st = res ? res.status : 0;
    if (res && st !== 429 && !(st >= 500 && st <= 599)) break;
    if (attempt === max - 1) break;
    await sleep(delay);
    delay = Math.min(15000, delay * 2);
  }
  if (!res) return { ok: false, error: "pickup failed (network)" };
  const data = await readJson(res);
  if (!res.ok || !data || !data.token) return { ok: false, error: "pickup failed" };
  return {
    ok: true,
    token: String(data.token),
    handle: data.handle && typeof data.handle === "string" ? data.handle : "",
  };
}

/**
 * Check a SENTRY-API key once: GET /api/v1/auth/me with
 * "Authorization: Bearer <key>". Returns { ok, handle } or { ok: false,
 * error }. The key itself is never logged or returned.
 */
async function checkApiKey(apiBase, key, opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const fetchImpl = typeof o.fetchImpl === "function" ? o.fetchImpl : fetch;
  const base = normalizeApiBase(apiBase);
  const k = String(key == null ? "" : key).trim();
  if (!base || !k) return { ok: false, error: "missing input" };
  let res;
  try {
    res = await fetchImpl(meUrl(base), {
      method: "GET",
      headers: { Accept: "application/json", Authorization: `Bearer ${k}` },
    });
  } catch {
    return { ok: false, error: "unavailable" };
  }
  const data = await readJson(res);
  if (res.status === 401 || res.status === 403) return { ok: false, error: "invalid key" };
  if (res.status === 429 || res.status >= 500 || res.status === 0) return { ok: false, error: "unavailable" };
  if (!res.ok || !data) return { ok: false, error: "invalid key" };
  const handle = data.handle || (data.user && typeof data.user === "object" ? data.user.handle : "") || "";
  return { ok: true, handle: typeof handle === "string" ? handle : "" };
}

/** Extract a one-time pickup from an /oauth/done?pickup= URL (https only). */
function pickupFromDoneUrl(value) {
  try {
    const u = new URL(String(value || ""));
    if (u.protocol !== "https:") return "";
    if (!/\/oauth\/done\/?$/i.test(`/${u.pathname}`.replace(/\/+/g, "/"))) return "";
    return String(u.searchParams.get("pickup") || "").trim();
  } catch {
    return "";
  }
}

/**
 * HUD-41: clean the AppImage environment for a child process. Inside a
 * Linux AppImage, APPIMAGE/APPDIR/ARGV0/OWD point into the extracted
 * image (a /tmp/.mount_... directory) and the AppImage-injected
 * LD_LIBRARY_PATH entries break host browsers started through xdg-open.
 * Returns a NEW env object with those stripped (the caller's env is
 * never mutated); outside an AppImage this is a plain copy.
 */
function sanitizeAppImageEnv(env) {
  const src = env && typeof env === "object" ? env : {};
  const out = {};
  for (const [k, v] of Object.entries(src)) out[k] = v;
  if (!out.APPIMAGE && !out.APPDIR) return out;
  const appdir = String(out.APPDIR || "");
  const appimage = String(out.APPIMAGE || "");
  delete out.APPIMAGE;
  delete out.APPDIR;
  delete out.ARGV0;
  delete out.OWD;
  if (typeof out.LD_LIBRARY_PATH === "string" && out.LD_LIBRARY_PATH.length > 0) {
    const kept = out.LD_LIBRARY_PATH.split(":")
      .map((e) => e.trim())
      .filter((e) => {
        if (!e) return false;
        if (e.includes(".mount_")) return false;
        if (e.includes("AppRun")) return false;
        if (appdir && (e === appdir || e.startsWith(appdir + "/"))) return false;
        if (appimage && e.includes(appimage)) return false;
        return true;
      });
    if (kept.length === 0) delete out.LD_LIBRARY_PATH;
    else out.LD_LIBRARY_PATH = kept.join(":");
  }
  return out;
}

// Ordered Linux browser launchers (each gets the sanitized env).
const BROWSER_CMD_CHAIN = [
  ["xdg-open"],
  ["gio", "open"],
];

/**
 * HUD-41: spawn one launcher for the URL. Resolves true when the process
 * exits 0 (a handler opened the URL), false on a spawn error, a non-zero
 * exit or a timeout. Never throws.
 */
function spawnBrowserAttempt(cmdArgs, url, ctx) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    if (typeof ctx.spawnBrowser !== "function") { finish(false); return; }
    let child = null;
    try {
      child = ctx.spawnBrowser(cmdArgs[0], cmdArgs.slice(1).concat(url), {
        env: ctx.env,
        stdio: "ignore",
      });
    } catch {
      finish(false);
      return;
    }
    const timeoutMs = Number(ctx.spawnTimeoutMs) > 0 ? Number(ctx.spawnTimeoutMs) : 5000;
    let timer = null;
    if (typeof setTimeout === "function") timer = setTimeout(() => finish(false), timeoutMs);
    if (child && typeof child.once === "function") {
      child.once("error", () => { if (timer) clearTimeout(timer); finish(false); });
      child.once("exit", (code) => { if (timer) clearTimeout(timer); finish(code === 0); });
    } else {
      if (timer) clearTimeout(timer);
      finish(false);
    }
  });
}

/**
 * HUD-41: launch a URL in the system browser. On a Linux AppImage,
 * xdg-open and then gio are spawned with a sanitized environment
 * (sanitizeAppImageEnv); everywhere else the injected
 * shellOpenExternal (Electron's opener) is used. The URL must be a safe
 * verification address. Returns { ok, via } where via is "xdg-open",
 * "gio" or "shell" ("all" when every AppImage launcher failed and no
 * opener was left, "" when nothing could be done). Never throws.
 */
async function launchBrowserUrl(url, ctx) {
  const c = ctx && typeof ctx === "object" ? ctx : {};
  const safe = safeVerificationUrl(url);
  if (!safe) return { ok: false, via: "" };
  const inAppImage = Boolean(c.env && (c.env.APPIMAGE || c.env.APPDIR));
  if (c.platform === "linux" && inAppImage) {
    const env = sanitizeAppImageEnv(c.env);
    for (const cmd of BROWSER_CMD_CHAIN) {
      const ok = await spawnBrowserAttempt(cmd, safe, {
        env,
        spawnBrowser: c.spawnBrowser,
        spawnTimeoutMs: c.spawnTimeoutMs,
      });
      if (ok) return { ok: true, via: cmd[0] };
    }
    if (typeof c.shellOpenExternal === "function") {
      try {
        await c.shellOpenExternal(safe);
        return { ok: true, via: "shell" };
      } catch { /* last resort failed too */ }
    }
    return { ok: false, via: "all" };
  }
  if (typeof c.shellOpenExternal === "function") {
    try {
      await c.shellOpenExternal(safe);
      return { ok: true, via: "shell" };
    } catch {
      return { ok: false, via: "shell" };
    }
  }
  return { ok: false, via: "" };
}

module.exports = {
  API_BASE_ALLOWLIST,
  BROWSER_CMD_CHAIN,
  DEVICE_MAX_INTERVAL_S,
  DEVICE_MIN_INTERVAL_S,
  checkApiKey,
  classifyDevicePoll,
  createDevicePoller,
  devicePollUrl,
  deviceStartProgressText,
  deviceStartUrl,
  deviceStatusText,
  displayUrl,
  isTransientStartError,
  launchBrowserUrl,
  normalizeApiBase,
  normalizeUserCode,
  parseDeviceStart,
  pickupFromDoneUrl,
  pickupRedeemUrl,
  meUrl,
  redeemPickup,
  safeVerificationUrl,
  sanitizeAppImageEnv,
  spawnBrowserAttempt,
  startDeviceLogin,
  startDeviceLoginWithRetry,
};
