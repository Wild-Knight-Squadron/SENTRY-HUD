// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: lightweight GitHub Releases update checker.
 *
 * Pure, Electron-free module. Checks the public Wild-Knight-Squadron/SENTRY-HUD
 * releases feed for a newer version (including development prereleases) and
 * returns a safe, allowlisted release URL so the user can open it in their
 * browser. Never downloads or executes binaries automatically.
 */

"use strict";

const RELEASES_API_URL = "https://api.github.com/repos/Wild-Knight-Squadron/SENTRY-HUD/releases?per_page=10";
const ALLOWED_RELEASE_PREFIX = "https://github.com/Wild-Knight-Squadron/SENTRY-HUD/releases/";

function parseVersion(raw) {
  const s = String(raw == null ? "" : raw).trim().replace(/^v/i, "");
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([A-Za-z0-9.-]+))?$/.exec(s);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] ? m[4].toLowerCase() : "",
  };
}

function compareVersions(aRaw, bRaw) {
  const a = parseVersion(aRaw);
  const b = parseVersion(bRaw);
  if (!a || !b) return 0;
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (!a.pre && b.pre) return 1;
  if (a.pre && !b.pre) return -1;
  if (a.pre === b.pre) return 0;
  return a.pre > b.pre ? 1 : -1;
}

function safeReleaseUrl(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s.startsWith(ALLOWED_RELEASE_PREFIX)) return "";
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" || u.hostname.toLowerCase() !== "github.com") return "";
    return u.href;
  } catch {
    return "";
  }
}

function pickNewerRelease(currentVersion, releases) {
  const list = Array.isArray(releases) ? releases : [];
  let best = null;
  for (const rel of list) {
    if (!rel || typeof rel !== "object" || rel.draft) continue;
    const tag = String(rel.tag_name || "").trim();
    const parsed = parseVersion(tag);
    if (!parsed) continue;
    const url = safeReleaseUrl(rel.html_url);
    if (!url) continue;
    if (!best || compareVersions(tag, best.tag) > 0) {
      best = {
        tag,
        version: parsed.major + "." + parsed.minor + "." + parsed.patch + (parsed.pre ? "-" + parsed.pre : ""),
        url,
        publishedAt: String(rel.published_at || ""),
        isPrerelease: Boolean(rel.prerelease),
      };
    }
  }
  if (!best) {
    return {
      ok: true,
      currentVersion: String(currentVersion || ""),
      updateAvailable: false,
      latestTag: "",
      latestVersion: "",
      releaseUrl: "",
      message: "You are running the latest known build.",
    };
  }
  const curNorm = parseVersion(currentVersion);
  const bestNorm = parseVersion(best.tag);
  let newer = compareVersions(best.tag, currentVersion) > 0;
  if (curNorm && bestNorm && !curNorm.pre && bestNorm.pre === "dev"
      && curNorm.major === bestNorm.major && curNorm.minor === bestNorm.minor && curNorm.patch === bestNorm.patch) {
    newer = false;
  }
  return {
    ok: true,
    currentVersion: String(currentVersion || ""),
    updateAvailable: newer,
    latestTag: best.tag,
    latestVersion: best.version,
    releaseUrl: best.url,
    publishedAt: best.publishedAt,
    isPrerelease: best.isPrerelease,
    message: newer
      ? "Update available: " + best.tag + " (you have " + currentVersion + ")."
      : "Up to date (" + currentVersion + ").",
  };
}

async function checkForUpdates(currentVersion, opts) {
  const fetchImpl = opts && typeof opts.fetchImpl === "function" ? opts.fetchImpl : (typeof fetch === "function" ? fetch : null);
  if (!fetchImpl) {
    return {
      ok: false,
      currentVersion: String(currentVersion || ""),
      updateAvailable: false,
      releaseUrl: "",
      message: "Update check unavailable.",
    };
  }
  try {
    const res = await fetchImpl(RELEASES_API_URL, {
      method: "GET",
      headers: {
        "Accept": "application/vnd.github+json",
        "User-Agent": "SENTRY-HUD/" + String(currentVersion || "0.0.0"),
      },
    });
    if (!res || !res.ok) {
      return {
        ok: false,
        currentVersion: String(currentVersion || ""),
        updateAvailable: false,
        releaseUrl: "",
        message: "Could not reach GitHub releases. Try again later.",
      };
    }
    const body = await res.json();
    return pickNewerRelease(currentVersion, body);
  } catch {
    return {
      ok: false,
      currentVersion: String(currentVersion || ""),
      updateAvailable: false,
      releaseUrl: "",
      message: "Could not reach GitHub releases. Try again later.",
    };
  }
}

module.exports = {
  RELEASES_API_URL,
  ALLOWED_RELEASE_PREFIX,
  parseVersion,
  compareVersions,
  safeReleaseUrl,
  pickNewerRelease,
  checkForUpdates,
};
