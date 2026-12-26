// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: avatar image cache (v0.1.6 foundation, issue #25).
 *
 * Pure module, no Electron: fetches profile.avatar_url images in the main
 * process ONLY from https URLs on robertsspaceindustries.com (and its
 * subdomains), caps size (256 KB) and type (png/jpeg/webp), caches the
 * bytes (LRU + TTL) and hands renderers data: URIs. Missing, disallowed
 * or failed avatars give null, never an error. The overlay CSP stays
 * img-src 'self' data: - renderers never fetch the images themselves.
 *
 * The fetch function is injected (deps.fetchImage) so tests drive it with
 * mocked responses; the module itself never throws.
 */

"use strict";

const MAX_AVATAR_BYTES = 256 * 1024; // 256 KB cap per image
const CACHE_TTL_MS = 60 * 60 * 1000; // one hour
const CACHE_MAX = 64;
const ALLOWED_MIME_TYPES = Object.freeze(["image/png", "image/jpeg", "image/webp"]);
const ALLOWED_HOST_SUFFIX = ".robertsspaceindustries.com";
const ALLOWED_HOST = "robertsspaceindustries.com";

// True for https URLs on robertsspaceindustries.com or its subdomains,
// with no embedded credentials and no non-default port.
function isAllowedAvatarUrl(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s) return false;
  let url;
  try { url = new URL(s); } catch { return false; }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== "443") return false;
  const host = url.hostname.toLowerCase();
  return host === ALLOWED_HOST || host.endsWith(ALLOWED_HOST_SUFFIX);
}

function contentTypeOk(value) {
  const raw = String(value == null ? "" : value).split(";")[0].trim().toLowerCase();
  return ALLOWED_MIME_TYPES.indexOf(raw) !== -1;
}

function mimeToDataUrl(mime, buf) {
  const type = contentTypeOk(mime) ? String(mime).split(";")[0].trim().toLowerCase() : "image/png";
  return "data:" + type + ";base64," + Buffer.from(buf).toString("base64");
}

/**
 * createAvatarCache(deps) -> { get(url) -> Promise<dataUrl|null>, reset, _cache }
 * deps: { fetchImage(url) -> Promise<{ status, headers, body(Buffer) }>,
 *         now(), maxBytes, ttlMs, maxEntries }
 *
 * get(url) resolves to a data: URI, or null when the URL is not allowed,
 * the answer is missing/too large/the wrong type, or the fetch fails.
 * Never rejects.
 */
function createAvatarCache(deps) {
  const d = deps && typeof deps === "object" ? deps : {};
  const fetchImage = typeof d.fetchImage === "function" ? d.fetchImage : null;
  const now = typeof d.now === "function" ? d.now : () => Date.now();
  const maxBytes = Number(d.maxBytes) > 0 ? Number(d.maxBytes) : MAX_AVATAR_BYTES;
  const ttlMs = Number(d.ttlMs) > 0 ? Number(d.ttlMs) : CACHE_TTL_MS;
  const maxEntries = Number(d.maxEntries) > 0 ? Number(d.maxEntries) : CACHE_MAX;

  const cache = new Map();  // url -> { at, ttl, value }
  const pending = new Map(); // url -> Promise

  function cacheGet(key) {
    const hit = cache.get(key);
    if (!hit) return null;
    if (now() - hit.at > hit.ttl) {
      cache.delete(key);
      return null;
    }
    cache.delete(key);
    cache.set(key, hit);
    return hit.value;
  }

  function cacheSet(key, value) {
    cache.delete(key);
    cache.set(key, { at: now(), ttl: ttlMs, value });
    while (cache.size > maxEntries) cache.delete(cache.keys().next().value);
  }

  async function load(url) {
    if (!fetchImage) return null;
    let res;
    try {
      res = await fetchImage(url);
    } catch {
      return null;
    }
    const status = Number(res && res.status) || 0;
    if (status < 200 || status >= 300) return null;
    const body = res && res.body;
    if (!body || !Buffer.isBuffer(body) || body.length === 0 || body.length > maxBytes) return null;
    const headers = (res && res.headers) || null;
    let mime = "";
    if (headers && typeof headers.get === "function") {
      try { mime = String(headers.get("content-type") || ""); } catch { mime = ""; }
    }
    if (!contentTypeOk(mime)) return null;
    return mimeToDataUrl(mime, body);
  }

  async function get(rawUrl) {
    const url = String(rawUrl == null ? "" : rawUrl).trim();
    if (!isAllowedAvatarUrl(url)) return null;
    const cached = cacheGet(url);
    if (cached) return cached;
    if (pending.has(url)) return pending.get(url);
    const p = load(url).then((dataUrl) => {
      pending.delete(url);
      if (dataUrl) cacheSet(url, dataUrl);
      return dataUrl;
    }, () => {
      pending.delete(url);
      return null;
    });
    pending.set(url, p);
    return p;
  }

  function reset() {
    cache.clear();
    pending.clear();
  }

  return { get, reset, _cache: cache, isAllowedAvatarUrl };
}

module.exports = {
  createAvatarCache,
  isAllowedAvatarUrl,
  contentTypeOk,
  mimeToDataUrl,
  MAX_AVATAR_BYTES,
  CACHE_TTL_MS,
  CACHE_MAX,
  ALLOWED_MIME_TYPES,
};