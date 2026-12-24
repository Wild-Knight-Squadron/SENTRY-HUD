// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source#3: the Ctrl+Shift+S interact-mode shortcut on Wayland.
 *
 * Regression coverage for the leftover-helper bug (v0.1.3 testing on
 * CachyOS/KDE Plasma Wayland): crashed HUD copies left their portal
 * shortcut helper processes alive holding the binding, so a fresh HUD
 * start came up with no helper of its own and shortcut presses went to
 * the leftovers. Fixes pinned here:
 *
 * 1. The helper exits when the HUD process that started it dies:
 *    wayland-shortcut-helper.py sets PR_SET_PDEATHSIG (SIGKILL). We
 *    behaviorally prove the exact mechanism (parent dies -> child with
 *    prctl(1, SIGKILL) dies) and pin the helper source to it.
 * 2. A fresh HUD run is not left without its own helper: the Node client
 *    reports "helper-exited" and respawns the helper a bounded number of
 *    times; stop() prevents respawns; a successful bind resets retries.
 * 3. The control-window status surfaces the helper failure (helperError).
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const root = path.join(__dirname, "..");
const helperPath = path.join(root, "src", "main", "wayland-shortcut-helper.py");
const waylandShortcut = require(path.join(root, "src", "main", "wayland-global-shortcut.js"));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeFakeChild() {
  const listeners = { error: [], exit: [] };
  let dataCb = null;
  const child = {
    killed: false,
    stdin: { write() {}, end() {} },
    stdout: { on(evt, cb) { if (evt === "data") dataCb = cb; } },
    on(evt, cb) { (listeners[evt] = listeners[evt] || []).push(cb); return this; },
    kill() { child.killed = true; },
    emitError(err) { listeners.error.forEach((cb) => cb(err)); },
    emitExit(code) { listeners.exit.forEach((cb) => cb(code)); },
    push(line) { if (dataCb) dataCb(Buffer.from(line + "\n")); },
  };
  return child;
}

async function main() {
  // 1. helper source: parent-death signal (PR_SET_PDEATHSIG) + bus-disconnect exit
  {
    const src = fs.readFileSync(helperPath, "utf8");
    assert.ok(src.includes("PR_SET_PDEATHSIG"), "helper must set PR_SET_PDEATHSIG");
    assert.ok(src.includes("libc.prctl("), "helper must call prctl");
    assert.ok(src.includes("SIGKILL"), "helper death signal must be SIGKILL (unconditional)");
    assert.ok(src.includes('"disconnect"'), "helper must watch the session bus disconnect");
    assert.ok(src.includes("on_bus_disconnected"), "bus disconnect must make the helper exit");

    const compiled = spawnSync(process.execPath === "node" ? "python3" : "python3",
      ["-m", "py_compile", helperPath], { encoding: "utf8" });
    assert.strictEqual(compiled.status, 0, "helper must compile: " + (compiled.stderr || ""));
    console.log("wayland-shortcut-helper.py: pdeathsig + bus-disconnect + syntax: ok");
  }

  // 2. behavioral: parent (the "HUD") dies -> child with the exact
  //    prctl(1, SIGKILL) pattern dies too. This is the mechanism the
  //    helper uses, so leftover helpers cannot survive a HUD crash.
  {
    const pyScript = [
      "import ctypes, signal, sys, time",
      "try:",
      "    libc = ctypes.CDLL('libc.so.6', use_errno=True)",
      "    libc.prctl(1, signal.SIGKILL, 0, 0, 0)",
      "except Exception as e:",
      "    sys.stderr.write('PRCTL_FAIL %s\\n' % e)",
      "    sys.exit(2)",
      "sys.stdout.write('READY\\n')",
      "sys.stdout.flush()",
      "time.sleep(30)",
    ].join("\n");

    const hudScript = [
      'const { spawn } = require("child_process");',
      "const p = spawn(process.env.HUD3_PYTHON || \"python3\", [\"-u\", \"-\"], { stdio: [\"pipe\", \"pipe\", \"pipe\"] });",
      "p.stdin.write(process.env.HUD3_PY || \"\");",
      "p.stdin.end();",
      "p.stdout.on(\"data\", (d) => {",
      "  if (String(d).includes(\"READY\")) {",
      "    process.stdout.write(\"PID \" + p.pid + \"\\n\");",
      "    process.exit(0);", // the HUD process dies; the helper must die with it
      "  }",
      "});",
      "p.on(\"error\", () => process.exit(3));",
      "setTimeout(() => process.exit(4), 8000);",
    ].join("\n");

    const child = spawn(process.execPath, ["-e", hudScript], {
      env: Object.assign({}, process.env, { HUD3_PY: pyScript }),
      encoding: "utf8",
    });
    let out = "";
    child.stdout.on("data", (d) => { out += String(d); });
    await new Promise((resolve) => { child.on("close", () => resolve()); child.on("error", () => resolve()); });
    const m = /PID (\d+)/.exec(out);
    assert.ok(m, "helper child must reach READY before the HUD dies (out: " + out + ")");
    const helperPid = Number(m[1]);

    const isDead = () => {
      try {
        const stat = fs.readFileSync("/proc/" + helperPid + "/stat", "utf8");
        const state = stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/)[0];
        return state === "Z" || state === "X"; // zombie/terminated counts as dead
      } catch {
        return true; // /proc entry gone
      }
    };
    let dead = false;
    for (let i = 0; i < 60 && !dead; i += 1) {
      await sleep(50);
      dead = isDead();
    }
    assert.ok(dead, "helper with prctl(PR_SET_PDEATHSIG) must die when its parent (HUD) exits");
    console.log("pdeathsig: helper dies with its HUD parent (behavioral): ok");
  }

  // 3. Node client: successful bind -> status ok, state().bound true
  {
    const spawns = [];
    const statuses = [];
    const client = waylandShortcut.createWaylandGlobalShortcutClient({
      spawn: () => { const c = makeFakeChild(); spawns.push(c); return c; },
      readScript: () => "# fake helper",
      onStatus: (st) => statuses.push(st),
      maxRetries: 2,
      retryDelayMs: 5,
    });
    assert.strictEqual(client.start(), true);
    spawns[0].push(JSON.stringify({ type: "bound", ok: true, id: "interact-mode", trigger: "Ctrl+Shift+S" }));
    assert.strictEqual(statuses[0].ok, true);
    assert.strictEqual(client.state().bound, true);
    assert.strictEqual(client.state().running, true);
    client.stop();
    console.log("wayland-global-shortcut.js: successful bind state: ok");
  }

  // 4. Node client: helper exits before binding -> helper-exited status
  //    + a fresh HUD run gets its own helper again (respawn)
  {
    const statuses = [];
    let spawns = 0;
    const children = [];
    const client = waylandShortcut.createWaylandGlobalShortcutClient({
      spawn: () => { const c = makeFakeChild(); spawns += 1; children.push(c); return c; },
      readScript: () => "# fake helper",
      onStatus: (st) => statuses.push(st),
      maxRetries: 3,
      retryDelayMs: 5,
    });
    assert.strictEqual(client.start(), true);
    assert.strictEqual(spawns, 1);
    children[0].emitExit(1); // helper dies before it can bind
    assert.ok(statuses.some((s) => s.ok === false && s.error === "helper-exited"),
      "client must report the helper exit");
    await sleep(60);
    assert.strictEqual(spawns, 2, "client must respawn the helper for this HUD run");
    assert.strictEqual(client.state().running, true);
    assert.strictEqual(client.state().retries, 1);
    children[1].push(JSON.stringify({ type: "bound", ok: true, id: "interact-mode", trigger: "Ctrl+Shift+S" }));
    assert.strictEqual(client.state().bound, true);
    client.stop();
    console.log("wayland-global-shortcut.js: early exit -> status + respawn: ok");
  }

  // 5. Node client: retry budget is bounded (no infinite respawn loop)
  {
    const statuses = [];
    let spawns = 0;
    const children = [];
    const client = waylandShortcut.createWaylandGlobalShortcutClient({
      spawn: () => { const c = makeFakeChild(); spawns += 1; children.push(c); return c; },
      readScript: () => "# fake helper",
      onStatus: (st) => statuses.push(st),
      maxRetries: 1,
      retryDelayMs: 5,
    });
    client.start();
    assert.strictEqual(spawns, 1);
    children[0].emitExit(1); // retry 1 -> spawn 2
    await sleep(60);
    assert.strictEqual(spawns, 2);
    children[1].emitExit(1); // retries exhausted -> no spawn 3
    await sleep(60);
    assert.strictEqual(spawns, 2, "client must stop retrying after the budget");
    assert.strictEqual(client.state().running, false);
    assert.ok(statuses.filter((s) => s.error === "helper-exited").length >= 2);
    client.stop();
    console.log("wayland-global-shortcut.js: retry budget enforced: ok");
  }

  // 6. Node client: stop() tears down cleanly and prevents respawns
  {
    const statuses = [];
    let spawns = 0;
    const children = [];
    const client = waylandShortcut.createWaylandGlobalShortcutClient({
      spawn: () => { const c = makeFakeChild(); spawns += 1; children.push(c); return c; },
      readScript: () => "# fake helper",
      onStatus: (st) => statuses.push(st),
      maxRetries: 3,
      retryDelayMs: 5,
    });
    client.start();
    assert.strictEqual(spawns, 1);
    client.stop();
    assert.strictEqual(children[0].killed, true, "stop must kill the helper");
    const before = statuses.length;
    children[0].emitExit(14); // late exit after stop: ignored
    await sleep(60);
    assert.strictEqual(spawns, 1, "stop must prevent further respawns");
    assert.strictEqual(statuses.length, before, "no new status after stop");
    console.log("wayland-global-shortcut.js: stop tears down and blocks respawns: ok");
  }

  // 7. Node client: a successful bind on a respawned helper resets retries
  {
    let spawns = 0;
    const children = [];
    const client = waylandShortcut.createWaylandGlobalShortcutClient({
      spawn: () => { const c = makeFakeChild(); spawns += 1; children.push(c); return c; },
      readScript: () => "# fake helper",
      onStatus: () => {},
      maxRetries: 2,
      retryDelayMs: 5,
    });
    client.start();
    children[0].emitExit(1); // retries -> 1
    await sleep(60);
    assert.strictEqual(spawns, 2);
    children[1].push(JSON.stringify({ type: "bound", ok: true, id: "interact-mode", trigger: "Ctrl+Shift+S" }));
    assert.strictEqual(client.state().retries, 0, "bind must reset the retry counter");
    children[1].emitExit(1); // dies again -> retry budget fresh (retries -> 1)
    await sleep(60);
    assert.strictEqual(spawns, 3, "after a successful bind, a later death must be retried again");
    client.stop();
    console.log("wayland-global-shortcut.js: bind resets retry budget: ok");
  }

  // 8. status formatting: helper failure is surfaced to the control window
  {
    const fallback = waylandShortcut.formatShortcutStatus({ isWayland: true, helperError: "" });
    assert.strictEqual(fallback.backend, "local-only");
    assert.ok(!fallback.detail.includes("("), "no error parenthetical when there is no helper error");

    const withErr = waylandShortcut.formatShortcutStatus({ isWayland: true, helperError: "helper-exited" });
    assert.strictEqual(withErr.backend, "local-only");
    assert.ok(withErr.detail.includes("helper-exited"), "detail must name the helper failure");
    assert.ok(withErr.detail.includes("Restart SENTRY HUD"), "detail must say what to do");

    // portal bound wins over any stale helper error
    const portal = waylandShortcut.formatShortcutStatus({
      portalBound: true, portalTrigger: "Ctrl+Shift+S", isWayland: true, helperError: "helper-exited",
    });
    assert.strictEqual(portal.backend, "wayland-portal");
    assert.strictEqual(portal.active, true);

    // in-use still takes precedence over local-only fallback
    const inUse = waylandShortcut.formatShortcutStatus({ x11InUse: true, isWayland: true, helperError: "helper-exited" });
    assert.strictEqual(inUse.backend, "in-use");
    console.log("wayland-global-shortcut.js: helperError in status: ok");
  }

  console.log("# done test_hud3_shortcut_helper_lifecycle.js");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
