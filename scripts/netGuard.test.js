// Unit tests for src/lib/netGuard.js — hub API timeouts + plain error wording (R5, Dec 2026).
// Fake fetch and timers only; no network. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { hubApiPath, timeoutFor, makeGuardedFetch, hubErrorText, readHubJson, hubHttpError, MSG, DEFAULT_TIMEOUT } from "../src/lib/netGuard.js";

// Real timers would keep the test process alive for 30–150 s.
const noTimers = { setTimer: () => 0, clearTimer: () => {} };
const BASE = "https://op-note-dictator-server-production.up.railway.app";

// Manual timers: run() fires the pending one.
function fakeTimers() {
  const t = { fns: new Map(), id: 0, last: 0 };
  t.set = (fn, ms) => { t.id += 1; t.fns.set(t.id, { fn, ms }); t.last = ms; return t.id; };
  t.clear = (id) => { t.fns.delete(id); };
  t.fireAll = () => { for (const [id, { fn }] of [...t.fns]) { t.fns.delete(id); fn(); } };
  return t;
}
// A fetch that resolves/rejects when told, and rejects with AbortError when its signal aborts.
function controllableFetch() {
  const calls = [];
  const f = (input, init) => new Promise((resolve, reject) => {
    const c = { input, init, resolve, reject };
    calls.push(c);
    if (init && init.signal) init.signal.addEventListener("abort", () => { const e = new Error("aborted"); e.name = "AbortError"; reject(e); });
  });
  f.calls = calls;
  return f;
}

test("hubApiPath: hub API URLs only, query dropped", () => {
  assert.equal(hubApiPath(`${BASE}/api/generate-note`, BASE), "/api/generate-note");
  assert.equal(hubApiPath(`${BASE}/api/transcribe?purpose=insert&cleanup=1`, BASE), "/api/transcribe");
  assert.equal(hubApiPath("/api/schedule?x=1", BASE), "/api/schedule");
  assert.equal(hubApiPath("http://localhost:3001/api/ask", "http://localhost:3001"), "/api/ask");
  assert.equal(hubApiPath("https://other.up.railway.app/api/x", BASE), "/api/x");
  assert.equal(hubApiPath("https://abc.supabase.co/rest/v1/t", BASE), null);
  assert.equal(hubApiPath("/assets/logo.png", BASE), null);
  assert.equal(hubApiPath(`${BASE}/health`, BASE), null);
  assert.equal(hubApiPath({ url: `${BASE}/api/trials` }, BASE), "/api/trials");
  assert.equal(hubApiPath("", BASE), null);
});

test("timeoutFor: 150 s note generation, 90 s transcription, 30 s otherwise", () => {
  assert.equal(timeoutFor("/api/generate-note"), 150_000);
  assert.equal(timeoutFor("/api/generate-hpi"), 150_000);
  assert.equal(timeoutFor("/api/transcribe"), 90_000);
  assert.equal(timeoutFor("/api/cleanup-transcript"), 90_000);
  assert.equal(timeoutFor("/api/schedule"), DEFAULT_TIMEOUT);
  assert.equal(DEFAULT_TIMEOUT, 30_000);
  assert.equal(timeoutFor(null), 0);
});

test("non-API fetches pass straight through (no signal added)", async () => {
  const seen = [];
  const g = makeGuardedFetch({ rawFetch: async (i, init) => { seen.push(init); return { status: 200 }; }, apiBase: BASE });
  await g("https://abc.supabase.co/rest/v1/t", { method: "GET" });
  assert.equal(seen[0].signal, undefined);
});

test("timeout aborts, throws TimeoutError and reports it", async () => {
  const t = fakeTimers(); const raw = controllableFetch(); const events = [];
  const g = makeGuardedFetch({ rawFetch: raw, apiBase: BASE, report: (e) => events.push(e), setTimer: t.set, clearTimer: t.clear });
  const p = g(`${BASE}/api/generate-note`, { method: "POST" });
  assert.equal(t.last, 150_000);
  t.fireAll();
  await assert.rejects(p, (e) => e.name === "TimeoutError" && e.hubKind === "timeout");
  assert.deepEqual(events, [{ kind: "request", name: "timeout", where: "/api/generate-note", status: null }]);
});

test("caller's own signal still cancels, and is not reported", async () => {
  const t = fakeTimers(); const raw = controllableFetch(); const events = [];
  const g = makeGuardedFetch({ rawFetch: raw, apiBase: BASE, report: (e) => events.push(e), setTimer: t.set, clearTimer: t.clear });
  const mine = new AbortController();
  const p = g(`${BASE}/api/schedule`, { signal: mine.signal });
  mine.abort();
  await assert.rejects(p, (e) => e.name === "AbortError");
  assert.deepEqual(events, []);
});

test("network failure keeps the original error, tagged + reported", async () => {
  const events = [];
  const g = makeGuardedFetch({ rawFetch: async () => { throw new TypeError("Failed to fetch"); }, apiBase: BASE, report: (e) => events.push(e), ...noTimers });
  await assert.rejects(g(`${BASE}/api/transcribe?purpose=edit`), (e) => e instanceof TypeError && e.hubKind === "network");
  assert.deepEqual(events, [{ kind: "request", name: "network", where: "/api/transcribe", status: null }]);
});

test("HTTP 5xx and 429 are reported; 4xx and 401 are not; client-events never", async () => {
  const events = [];
  let status = 503;
  const g = makeGuardedFetch({ rawFetch: async () => ({ status }), apiBase: BASE, report: (e) => events.push(e), ...noTimers });
  await g(`${BASE}/api/generate-note`);
  status = 429; await g(`${BASE}/api/ask`);
  status = 400; await g(`${BASE}/api/ask`);
  status = 401; await g(`${BASE}/api/ask`);
  status = 200; await g(`${BASE}/api/ask`);
  status = 500; await g(`${BASE}/api/client-events`);
  assert.deepEqual(events, [
    { kind: "request", name: "http", where: "/api/generate-note", status: 503 },
    { kind: "request", name: "http", where: "/api/ask", status: 429 },
  ]);
});

test("a throwing reporter never breaks the request", async () => {
  const g = makeGuardedFetch({ rawFetch: async () => ({ status: 500 }), apiBase: BASE, report: () => { throw new Error("x"); }, ...noTimers });
  assert.equal((await g(`${BASE}/api/ask`)).status, 500);
});

test("readHubJson: ok → body; non-2xx → hubHttpError with status + body", async () => {
  assert.deepEqual(await readHubJson({ ok: true, status: 200, json: async () => ({ a: 1 }) }), { a: 1 });
  await assert.rejects(readHubJson({ ok: false, status: 502, json: async () => { throw new SyntaxError("Unexpected token <"); } }),
    (e) => e.status === 502 && e.data === null);
  await assert.rejects(readHubJson({ ok: false, status: 400, json: async () => ({ error: "Dictation is empty." }) }),
    (e) => e.status === 400 && e.data.error === "Dictation is empty.");
});

test("hubErrorText: plain sentences", () => {
  const timeout = Object.assign(new Error("x"), { name: "TimeoutError", hubKind: "timeout" });
  assert.equal(hubErrorText(timeout), MSG.timeout);
  assert.equal(hubErrorText(Object.assign(new TypeError("Failed to fetch"), { hubKind: "network" })), MSG.network);
  assert.equal(hubErrorText(new TypeError("Failed to fetch")), MSG.network);
  assert.equal(hubErrorText(new TypeError("Load failed")), MSG.network);
  assert.equal(hubErrorText(hubHttpError(429, null)), MSG.rate);
  assert.equal(hubErrorText(hubHttpError(500, null)), MSG.server);
  assert.equal(hubErrorText(hubHttpError(502, null)), MSG.server);
  assert.equal(hubErrorText(hubHttpError(503, { error: "raw upstream junk" })), MSG.server);
  assert.equal(hubErrorText(hubHttpError(401, null), "Sign in again."), "Sign in again.");
  assert.equal(hubErrorText(hubHttpError(401, { error: "Session expired." }), "x"), "Session expired.");
  assert.equal(hubErrorText(hubHttpError(400, { error: "Dictation is too long." })), "Dictation is too long.");
  assert.equal(hubErrorText(new Error("boom"), "fallback"), "fallback");
  assert.equal(hubErrorText(null, "fb"), "fb");
});

test("hubErrorText: the server's plain error wins when errorKind is present", () => {
  for (const kind of ["timeout", "overloaded", "model-error", "server"]) {
    assert.equal(hubErrorText(hubHttpError(503, { error: "The note model is busy. Try again in a minute.", errorKind: kind })), "The note model is busy. Try again in a minute.");
  }
  assert.equal(hubErrorText(hubHttpError(503, { error: "x", errorKind: "weird" })), MSG.server);
});
