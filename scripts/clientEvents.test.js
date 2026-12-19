// Unit tests for src/lib/clientEvents.js — crash / failed-request reports, names only (R6, Dec 2026).
// Fake sender and timers only; no network. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanEvent, errorName, areaName, makeClientEvents, setClientEventsSink, reportClientEvent } from "../src/lib/clientEvents.js";

function fakeTimers() {
  const t = { fns: new Map(), id: 0 };
  t.set = (fn) => { t.id += 1; t.fns.set(t.id, fn); return t.id; };
  t.clear = (id) => { t.fns.delete(id); };
  t.fireAll = () => { for (const [id, fn] of [...t.fns]) { t.fns.delete(id); fn(); } };
  return t;
}

test("cleanEvent keeps only the allowed fields and shapes", () => {
  assert.deepEqual(cleanEvent({ kind: "crash", name: "TypeError", where: "page:doctor", status: 5, message: "secret" }),
    { kind: "crash", name: "TypeError", where: "page:doctor", status: null });
  assert.deepEqual(cleanEvent({ kind: "request", name: "http", where: "/api/generate-note", status: 503 }),
    { kind: "request", name: "http", where: "/api/generate-note", status: 503 });
  assert.deepEqual(cleanEvent({ kind: "request", name: "timeout", where: "/api/transcribe", status: 0 }),
    { kind: "request", name: "timeout", where: "/api/transcribe", status: null });
  assert.equal(cleanEvent({ kind: "log", name: "x", where: "y" }), null);
  assert.equal(cleanEvent({ kind: "crash", name: "Cannot read properties of undefined", where: "app" }), null);
  assert.equal(cleanEvent({ kind: "request", name: "TypeError", where: "/api/x" }), null);
  assert.equal(cleanEvent({ kind: "request", name: "http", where: "/api/x", status: "503" }), null);
  assert.equal(cleanEvent({ kind: "request", name: "http", where: "/api/x?q=patient" }), null);
  assert.equal(cleanEvent({ kind: "crash", name: "E", where: "x".repeat(61) }), null);
  assert.equal(cleanEvent({ kind: "crash", name: "E".repeat(41), where: "app" }), null);
  assert.equal(cleanEvent(null), null);
});

test("errorName: constructor name, never the message", () => {
  assert.equal(errorName(new TypeError("PHI here")), "TypeError");
  assert.equal(errorName(new RangeError("x")), "RangeError");
  class WeirdThing extends Error {}
  assert.equal(errorName(new WeirdThing("x")), "WeirdThing");
  assert.equal(errorName("a string"), "Error");
  assert.equal(errorName({ a: 1 }), "Error");
  assert.equal(errorName(null), "Error");
});

test("areaName makes a safe `where`", () => {
  assert.equal(areaName("page:doctor"), "page:doctor");
  assert.equal(areaName("note output"), "note-output");
  assert.equal(areaName(""), "app");
  assert.equal(areaName("x".repeat(80)).length, 60);
});

test("batches after the debounce, max 20 per send, extras dropped", () => {
  const t = fakeTimers(); const sent = [];
  const ce = makeClientEvents({ send: (b, o) => { sent.push({ b, o }); }, setTimer: t.set, clearTimer: t.clear });
  ce.report({ kind: "crash", name: "TypeError", where: "app" });
  ce.report({ kind: "request", name: "network", where: "/api/ask" });
  assert.equal(sent.length, 0);
  t.fireAll();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].b.length, 2);
  assert.equal(sent[0].o.keepalive, false);
  for (let i = 0; i < 25; i++) ce.report({ kind: "crash", name: "Error", where: "window" });
  assert.equal(sent.length, 2); // 20 reached → sent at once
  assert.equal(sent[1].b.length, 20);
  t.fireAll();
  assert.equal(sent.length, 3);
  assert.equal(sent[2].b.length, 5);
});

test("flush on leave uses keepalive; empty flush sends nothing", () => {
  const t = fakeTimers(); const sent = [];
  const ce = makeClientEvents({ send: (b, o) => { sent.push({ b, o }); }, setTimer: t.set, clearTimer: t.clear });
  ce.flush(true);
  assert.equal(sent.length, 0);
  ce.report({ kind: "crash", name: "Error", where: "window" });
  ce.flush(true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].o.keepalive, true);
  t.fireAll();
  assert.equal(sent.length, 1);
});

test("cap per page load; invalid events don't count", () => {
  const t = fakeTimers(); let n = 0;
  const ce = makeClientEvents({ send: (b) => { n += b.length; }, setTimer: t.set, clearTimer: t.clear, maxPerLoad: 50 });
  assert.equal(ce.report({ kind: "bad" }), false);
  for (let i = 0; i < 80; i++) ce.report({ kind: "crash", name: "Error", where: "window" });
  t.fireAll();
  assert.equal(n, 50);
});

test("a failing send is swallowed and not retried", async () => {
  const t = fakeTimers(); let calls = 0;
  const ce = makeClientEvents({ send: () => { calls += 1; return Promise.reject(new Error("offline")); }, setTimer: t.set, clearTimer: t.clear });
  ce.report({ kind: "crash", name: "Error", where: "window" });
  t.fireAll();
  await new Promise((r) => setImmediate(r));
  t.fireAll();
  assert.equal(calls, 1);
  assert.deepEqual(ce.pending(), []);
  const ce2 = makeClientEvents({ send: () => { throw new Error("sync"); }, setTimer: t.set, clearTimer: t.clear });
  ce2.report({ kind: "crash", name: "Error", where: "window" });
  assert.doesNotThrow(() => ce2.flush(true));
});

test("the page sink: dropped before install, forwarded after", () => {
  const got = [];
  reportClientEvent({ kind: "crash", name: "Error", where: "app" });
  setClientEventsSink((e) => got.push(e));
  reportClientEvent({ kind: "crash", name: "Error", where: "app" });
  setClientEventsSink((e) => { throw new Error("x"); });
  assert.doesNotThrow(() => reportClientEvent({ kind: "crash", name: "Error", where: "app" }));
  setClientEventsSink(null);
  assert.equal(got.length, 1);
});
