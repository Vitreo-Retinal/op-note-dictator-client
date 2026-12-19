// Unit tests for src/lib/dictationDraft.js — unsent dictation kept in this tab only (R5, Dec 2026).
// Made-up dictation text only (no patient data). Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDraftStore, hasUnsentDictation, hasDraftText, DRAFT_KEY, DRAFT_MAX_AGE_MS } from "../src/lib/dictationDraft.js";

function memStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), _m: m };
}

test("save then read for the same doctor", () => {
  const s = memStorage(); const st = makeDraftStore(s, { now: () => 1000 });
  st.save("MR", { note: "OS wet AMD, V q8", intake: "", mode: "generate" });
  assert.deepEqual(st.read("MR"), { note: "OS wet AMD, V q8", intake: "", mode: "generate" });
  assert.ok(s._m.has(DRAFT_KEY));
  assert.equal(s._m.size, 1); // one key only
});

test("only input-box fields are stored", () => {
  const s = memStorage(); const st = makeDraftStore(s, { now: () => 1000 });
  st.save("MR", { note: "a", intake: "b", mode: "optimize", result: "GENERATED NOTE", audio: "blob" });
  const raw = JSON.parse(s.getItem(DRAFT_KEY));
  assert.deepEqual(Object.keys(raw).sort(), ["at", "intake", "mode", "note", "sid", "v"]);
});

test("empty boxes erase the draft", () => {
  const s = memStorage(); const st = makeDraftStore(s, { now: () => 1000 });
  st.save("MR", { note: "x" });
  st.save("MR", { note: "   ", intake: "" });
  assert.equal(s.getItem(DRAFT_KEY), null);
});

test("another doctor's draft is not restored (and not erased)", () => {
  const s = memStorage(); const st = makeDraftStore(s, { now: () => 1000 });
  st.save("MR", { note: "x" });
  assert.equal(st.read("BKH"), null);
  assert.ok(s.getItem(DRAFT_KEY));
});

test("old or malformed drafts are dropped", () => {
  const s = memStorage();
  makeDraftStore(s, { now: () => 0 }).save("MR", { note: "x" });
  assert.equal(makeDraftStore(s, { now: () => DRAFT_MAX_AGE_MS + 1 }).read("MR"), null);
  assert.equal(s.getItem(DRAFT_KEY), null);
  s.setItem(DRAFT_KEY, "{not json");
  assert.equal(makeDraftStore(s).read("MR"), null);
});

test("clear and a broken storage never throw", () => {
  const s = memStorage(); const st = makeDraftStore(s, { now: () => 1 });
  st.save("MR", { note: "x" }); st.clear();
  assert.equal(st.exists(), false);
  const bad = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("full"); }, removeItem() { throw new Error("x"); } };
  const b = makeDraftStore(bad);
  assert.doesNotThrow(() => b.save("MR", { note: "x" }));
  assert.equal(b.read("MR"), null);
  assert.doesNotThrow(() => b.clear());
  assert.equal(makeDraftStore(null).read("MR"), null);
});

test("unknown mode falls back to generate", () => {
  const s = memStorage(); const st = makeDraftStore(s, { now: () => 1 });
  st.save("MR", { note: "x", mode: "weird" });
  assert.equal(st.read("MR").mode, "generate");
});

test("hasDraftText", () => {
  assert.equal(hasDraftText({ note: " ", intake: "" }), false);
  assert.equal(hasDraftText({ note: "", intake: "cc" }), true);
  assert.equal(hasDraftText(null), false);
});

test("hasUnsentDictation", () => {
  assert.equal(hasUnsentDictation({ note: "", generatedFrom: null }), false);
  assert.equal(hasUnsentDictation({ note: "  ", generatedFrom: null }), false);
  assert.equal(hasUnsentDictation({ note: "OS wet AMD", generatedFrom: null }), true);
  assert.equal(hasUnsentDictation({ note: "OS wet AMD", generatedFrom: "OS wet AMD" }), false);
  assert.equal(hasUnsentDictation({ note: "OS wet AMD\n", generatedFrom: "OS wet AMD" }), false);
  assert.equal(hasUnsentDictation({ note: "OS wet AMD, F/U 4w", generatedFrom: "OS wet AMD" }), true);
  assert.equal(hasUnsentDictation({ note: "", recording: true }), true);
  assert.equal(hasUnsentDictation({ note: "", transcribing: true }), true);
});
