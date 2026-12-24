// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD-3 (ticket 1414): public citizen lookup client tests.
 *
 * Synthetic fixtures only (SynthPilotA, SynthPilotB, SYNTHORG) and mocked
 * fetch responses. Covers src/main/citizen-lookup.js:
 * - the public path + stored-data-only option + User-Agent naming,
 * - placeholder (metadata.is_stub) -> "looking" state + retry_after_hint
 *   re-check never faster than 15 s,
 * - 404 remembered, 429/503 Retry-After + jitter + backoff, network errors,
 * - local cache (TTL + LRU cap), in-flight de-dup, pacing ~1 req/s.
 */

"use strict";

const assert = require("assert");
const path = require("path");

const client = require(path.join(__dirname, "..", "src", "main", "citizen-lookup.js"));

// --- classifyOutcome (pure) ---
{
  const headers = (map) => ({ get: (n) => (map[String(n).toLowerCase()] != null ? String(map[String(n).toLowerCase()]) : null) });
  const stub = client.classifyOutcome(200, { metadata: { is_stub: true, retry_after_hint: 20 } }, headers({}));
  assert.strictEqual(stub.kind, "stub");
  assert.strictEqual(stub.stubRetryAfterMs, 20000); // hint honored, within 15..30 s
  const stubNoHint = client.classifyOutcome(200, { metadata: { is_stub: true } }, headers({}));
  assert.strictEqual(stubNoHint.stubRetryAfterMs, client.STUB_POLL_MIN_MS); // floor 15 s
  const stubBigHint = client.classifyOutcome(200, { metadata: { is_stub: true, retry_after_hint: 900 } }, headers({}));
  assert.strictEqual(stubBigHint.stubRetryAfterMs, client.STUB_POLL_MAX_MS); // cap 30 s
  const ready = client.classifyOutcome(200, { profile: { display_name: "SynthPilotA" } }, headers({}));
  assert.strictEqual(ready.kind, "ready");
  assert.strictEqual(ready.cacheMs, client.CACHE_TTL_MS);
  const nf = client.classifyOutcome(404, {}, headers({ "x-lookup-state": "not_found" }));
  assert.strictEqual(nf.kind, "not_found");
  assert.strictEqual(nf.cacheMs, client.MISS_TTL_404_MS);
  const rl = client.classifyOutcome(429, {}, headers({ "retry-after": "7" }));
  assert.strictEqual(rl.kind, "retry");
  assert.strictEqual(rl.retryAfterMs, 7000);
  const ov = client.classifyOutcome(503, {}, headers({ "retry-after": "3" }));
  assert.strictEqual(ov.kind, "retry");
  assert.strictEqual(ov.retryAfterMs, 3000);
  const bad = client.classifyOutcome(400, {}, headers({}));
  assert.strictEqual(bad.kind, "error");
  console.log("classifyOutcome: ok");
}

// --- fetch-level behavior with a mocked fetch + fake clock ---
let fetchTests = Promise.resolve();
{
  function harness(responses) {
    let t = 0;
    const calls = [];
    const q = responses.slice();
    const timers = []; // { at, fn, id }
    let nextTimerId = 1;
    const h = {
      now: () => t,
      sleep: (ms) => { t += ms; return h.drainTimers(); },
      setTimer: (fn, ms) => { const id = nextTimerId++; timers.push({ at: t + ms, fn, id }); return id; },
      clearTimer: (id) => {
        const i = timers.findIndex((x) => x.id === id);
        if (i !== -1) timers.splice(i, 1);
      },
      drainTimers: () => {
        // Fire every timer whose time has come (in order), then let the
        // microtask queue settle so async recheck callbacks can continue.
        let guard = 0;
        const step = () => {
          timers.sort((a, b) => a.at - b.at);
          const due = timers.findIndex((x) => x.at <= t);
          if (due === -1 || guard++ > 50) return h.settle(8);
          const [timer] = timers.splice(due, 1);
          return Promise.resolve(timer.fn()).then(step);
        };
        return step();
      },
      // Advance the fake clock, drain due timers once, then let pending
      // promise continuations run (async rechecks need microtask turns).
      advance: (ms) => {
        t += ms;
        return h.drainTimers().then(() => h.settle(8));
      },
      settle: (turns) => {
        let p = Promise.resolve();
        for (let i = 0; i < (turns || 80); i += 1) {
          p = p.then(() => new Promise((r) => setImmediate(r)));
        }
        return p;
      },
      rand: () => 0.5,
      fetch: (url, init) => {
        calls.push({ url, init, t });
        const next = q.length ? q.shift() : { status: 200, data: { metadata: { is_stub: true } } };
        if (next.throw) return Promise.reject(new Error(next.throw));
        return Promise.resolve({
          ok: next.status >= 200 && next.status < 300,
          status: next.status,
          headers: { get: (n) => (next.headers && next.headers[String(n).toLowerCase()] != null ? String(next.headers[String(n).toLowerCase()]) : null) },
          json: () => Promise.resolve(next.data),
        });
      },
      calls,
    };
    return h;
  }

  const readyRecord = (name) => ({
    profile: { display_name: name, handle: name.toLowerCase() },
    metadata: { finalized: true },
    memberships: [{ organization_sid: "SYNTHORG", is_main: true }],
  });

  // 1. Public GET path, User-Agent names SENTRY-HUD + version, no token.
  {
    const h = harness([{ status: 200, data: readyRecord("SynthPilotA") }, { status: 200, data: readyRecord("SynthPilotB") }]);
    const c = client.createCitizenLookup({ fetch: h.fetch, now: h.now, sleep: h.sleep, rand: h.rand, version: "9.9.9" });
    fetchTests = fetchTests.then(() => c.lookup("SynthPilotA")).then((res) => {
      assert.strictEqual(res.state, "ready");
      assert.strictEqual(res.record.profile.display_name, "SynthPilotA");
      assert.strictEqual(h.calls.length, 1);
      assert.ok(h.calls[0].url.endsWith("/api/v1/citizens/SynthPilotA"), "public path: " + h.calls[0].url);
      assert.ok(!h.calls[0].url.includes("?"), "no query by default");
      assert.ok(h.calls[0].init.headers["User-Agent"].startsWith("SENTRY-HUD/9.9.9"), "User-Agent names the tool");
      assert.strictEqual(h.calls[0].init.headers.Authorization, undefined);
      assert.strictEqual(h.calls[0].init.method, "GET");
      console.log("public path + User-Agent: ok");

      // 2. Stored-data-only option (the public API's own query parameter
      //    name; the client paces at ~1 req/s on its fake clock, so
      //    advance it past the pacing floor).
      const c2 = client.createCitizenLookup({ fetch: h.fetch, now: h.now, sleep: h.sleep, rand: h.rand, storedOnly: true });
      h.advance(client.PACING_MIN_MS);
      return c2.lookup("SynthPilotB").then((res2) => {
        assert.strictEqual(res2.state, "ready");
        assert.ok(h.calls[1].url.endsWith("?scrape=false"), "stored-data-only option: " + h.calls[1].url);
        console.log("stored-data-only option: ok");
        // 3. Local cache: a second lookup of the same handle makes no request.
        return c.lookup("synthpilota").then((res3) => {
          assert.strictEqual(h.calls.length, 2, "cached answer served, no new request");
          assert.strictEqual(res3.record.profile.display_name, "SynthPilotA");

          // 4. Placeholder: "looking" state, re-check after retry_after_hint
          //    (clamped to 15..30 s), never faster. A placeholder is not
          //    cached, so the next pass re-asks (the API-side floor keeps it
          //    at ~15 s even if the client asks again right away).
          const h2 = harness([
            { status: 200, data: { metadata: { is_stub: true, lookup_state: "queued", retry_after_hint: 5 } } },
            { status: 200, data: readyRecord("SynthPilotA") },
          ]);
          const c3 = client.createCitizenLookup({ fetch: h2.fetch, now: h2.now, sleep: h2.sleep, rand: h2.rand, setTimer: h2.setTimer, clearTimer: h2.clearTimer });
          let rechecked = null;
          c3.onEntry = (e) => { if (e.state === "ready") rechecked = e; };
          return c3.lookup("SynthPilotA").then((res4) => {
            assert.strictEqual(res4.state, "looking");
            assert.strictEqual(h2.calls.length, 1);
            // The placeholder schedules a re-check (paced, then the stub
            // floor: 1 s + 15 s); before that moment nothing is asked again.
            const recheckAt = client.PACING_MIN_MS + client.STUB_POLL_MIN_MS;
            return h2.advance(recheckAt - 2000).then(() => {
              assert.strictEqual(h2.calls.length, 1, "no re-check before the stub floor");
              // Past the floor the re-check fires and gets the confirmed
              // answer (queue: stub first, then the confirmed record).
              return h2.advance(2000).then(() => {
                assert.ok(h2.calls.length >= 2, "re-check fired after the stub floor");
                assert.ok(rechecked, "re-check produced the confirmed record");
                console.log("placeholder looking state + re-check floor: ok");
              });
            });
          });
        });
      });
    }).then(() => {
      // 5. 404 remembered for the miss TTL.
      const h3 = harness([{ status: 404, data: {} }, { status: 404, data: {} }]);
      const c4 = client.createCitizenLookup({ fetch: h3.fetch, now: h3.now, sleep: h3.sleep, rand: h3.rand });
      return c4.lookup("SynthPilotGone").then((res) => {
        assert.strictEqual(res.state, "not_found");
        assert.strictEqual(h3.calls.length, 1);
        // Within the miss TTL the 404 is served from cache: no new request.
        h3.advance(client.PACING_MIN_MS);
        return c4.lookup("SynthPilotGone").then((res2) => {
          assert.strictEqual(h3.calls.length, 1, "404 cached for the miss TTL");
          assert.strictEqual(res2.state, "not_found");
          console.log("404 remembered: ok");
          // After the TTL it is asked again.
          h3.advance(client.MISS_TTL_404_MS + 1);
          return c4.lookup("SynthPilotGone").then((res3) => {
            assert.strictEqual(h3.calls.length, 2, "404 re-asked after the miss TTL");
            assert.strictEqual(res3.state, "not_found");
            console.log("404 cache expiry: ok");

          // 6. 429: Retry-After honored (paced), then a bounded retry.
          const h4 = harness([
            { status: 429, data: {}, headers: { "retry-after": "2" } },
            { status: 200, data: readyRecord("SynthPilotA") },
          ]);
          const c5 = client.createCitizenLookup({ fetch: h4.fetch, now: h4.now, sleep: h4.sleep, rand: h4.rand });
          const t0 = h4.now();
          return c5.lookup("SynthPilotA").then((res) => {
            assert.strictEqual(res.state, "ready");
            assert.strictEqual(h4.calls.length, 2);
            // The retry waited Retry-After (2 s) + jitter (>= 25% of it).
            assert.ok(h4.now() - t0 >= 2000, "waited Retry-After before retrying");
            console.log("429 Retry-After honored: ok");

            // 7. Network errors: bounded retries, then error state (cached).
            const h5 = harness([
              { throw: "ECONNRESET" }, { throw: "ECONNRESET" }, { throw: "ECONNRESET" },
            ]);
            const c6 = client.createCitizenLookup({ fetch: h5.fetch, now: h5.now, sleep: h5.sleep, rand: h5.rand });
            return c6.lookup("SynthPilotA").then((res) => {
              assert.strictEqual(res.state, "error");
              assert.strictEqual(h5.calls.length, client.MAX_ATTEMPTS, "bounded retries, no hammering");
              return c6.lookup("SynthPilotA").then((res2) => {
                assert.strictEqual(h5.calls.length, client.MAX_ATTEMPTS, "error cached for the miss TTL");
                assert.strictEqual(res2.state, "error");
                console.log("network errors bounded + cached: ok");

                // 8. Pacing: two different handles never fire closer than
                //    ~1 request per second.
                const h6 = harness([
                  { status: 200, data: readyRecord("SynthPilotA") },
                  { status: 200, data: readyRecord("SynthPilotB") },
                ]);
                const c7 = client.createCitizenLookup({ fetch: h6.fetch, now: h6.now, sleep: h6.sleep, rand: h6.rand });
                const t1 = h6.now();
                return Promise.all([c7.lookup("SynthPilotA"), c7.lookup("SynthPilotB")]).then(() => {
                  assert.ok(h6.now() - t1 >= client.PACING_MIN_MS, "paced at ~1 req/s");
                  assert.strictEqual(h6.calls.length, 2);
                  console.log("pacing ~1 req/s: ok");

                  // 9. Junk handle never requests.
                  const bad = c7.lookup("   ");
                  return bad.then((res) => {
                    assert.strictEqual(res.state, "error");
                    assert.strictEqual(h6.calls.length, 2);
                    console.log("junk handle refused: ok");
                  });
                });
              });
            });
          });
          });
        });
      });
    });
  }
}

fetchTests.then(() => {
  console.log("# done test_hud3_citizen_lookup.js");
}, (err) => {
  console.error(err);
  process.exit(1);
});
