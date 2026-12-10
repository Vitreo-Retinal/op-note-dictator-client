// Unit tests for src/lib/askReply.js — Ask reply extras (Ask AI Phase B, Mari Oct 31 2026):
// coverage cards + copy block ride on the assistant message, only { role, content } goes back
// to the server, and the "Flag" payload / delivery. Synthetic text only — no patient data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { splitCoverageReply, assistantMessage, historyForServer, questionFor, askFlagPayload, sendAskFlag, ASK_FLAG_REASON_MAX } from "../src/lib/askReply.js";

const CARD = { kind: "rule", drug: "Eylea 2mg", insurance: "BCBS of MA PPO", status: "yellow", requirements: ["PA required"] };
const DATA = { success: true, reply: "Coverage for Eylea 2mg · BCBS of MA PPO · Wet AMD", cards: [CARD], copyText: "COVERAGE REFERENCE - Eylea 2mg / BCBS of MA PPO",
  meta: { intents: ["coverage"], model: null, coverage: { outcome: "card", planId: 578, drug: "Eylea 2mg", diagnosis: "Wet AMD", ruleId: "rs3:d4:g1" } } };

test("assistantMessage keeps cards, copyText and meta; a plain reply stays plain", () => {
  const m = assistantMessage(DATA);
  assert.deepEqual(Object.keys(m).sort(), ["cards", "content", "copyText", "meta", "role"]);
  assert.equal(m.cards[0], CARD);
  assert.deepEqual(assistantMessage({ reply: "Use -50." }), { role: "assistant", content: "Use -50." });
  assert.deepEqual(assistantMessage({ reply: "x", cards: [], copyText: "  " }), { role: "assistant", content: "x" });
});

test("historyForServer sends role + string content only", () => {
  const msgs = [{ role: "user", content: "Eylea on BCBS?" }, assistantMessage(DATA), { role: "user", content: "DME" }, { role: "system", content: "x" }, null];
  assert.deepEqual(historyForServer(msgs), [{ role: "user", content: "Eylea on BCBS?" }, { role: "assistant", content: DATA.reply }, { role: "user", content: "DME" }]);
});

test("askFlagPayload: the question the reply answers, the reply, its cards and ids, optional reason", () => {
  const msgs = [{ role: "user", content: "Does BCBS PPO need PA for Eylea for wet AMD?" }, assistantMessage(DATA)];
  assert.equal(questionFor(msgs, 1), "Does BCBS PPO need PA for Eylea for wet AMD?");
  assert.deepEqual(askFlagPayload(msgs, 1, "  wrong plan  "), {
    question: "Does BCBS PPO need PA for Eylea for wet AMD?", answer: DATA.reply, cards: [CARD], intents: ["coverage"],
    planId: 578, drug: "Eylea 2mg", diagnosis: "Wet AMD", ruleId: "rs3:d4:g1", model: null, reason: "wrong plan" });
  const plain = askFlagPayload([{ role: "user", content: "q" }, { role: "assistant", content: "a" }], 1, "");
  assert.deepEqual(plain, { question: "q", answer: "a", cards: [], intents: null, planId: null, drug: null, diagnosis: null, ruleId: null, model: null });
  assert.equal(askFlagPayload(msgs, 1, "x".repeat(400)).reason.length, ASK_FLAG_REASON_MAX);
});

test("sendAskFlag: ok only on { ok: true }; HTTP and network failures come back, never throw", async () => {
  const sent = [];
  const okFetch = async (url, init) => { sent.push([url, JSON.parse(init.body)]); return { ok: true, status: 200, json: async () => ({ ok: true }) }; };
  assert.deepEqual(await sendAskFlag({ question: "q", answer: "a" }, { url: "https://x.test/api/ask-flag", fetchImpl: okFetch }), { ok: true });
  assert.deepEqual(sent[0], ["https://x.test/api/ask-flag", { question: "q", answer: "a" }]);
  assert.deepEqual(await sendAskFlag({}, { url: "u", fetchImpl: async () => ({ ok: false, status: 400, json: async () => ({ ok: false, error: "Missing question or answer." }) }) }),
    { ok: false, error: "Missing question or answer." });
  assert.deepEqual(await sendAskFlag({}, { url: "u", fetchImpl: async () => { throw new Error("offline"); } }), { ok: false, error: "network" });
});

test("splitCoverageReply: the coverage line, then the coding section (the card goes between)", () => {
  assert.deepEqual(splitCoverageReply("Coverage for Eylea 2mg · X · Wet AMD\n\n**Coding**\nUse -50."), { head: "Coverage for Eylea 2mg · X · Wet AMD", coding: "**Coding**\nUse -50." });
  assert.deepEqual(splitCoverageReply("Which diagnosis — Wet AMD or DME?"), { head: "Which diagnosis — Wet AMD or DME?", coding: "" });
});

// ── Card clue strip (Dec 10 2026) ──────────────────────────────────────────────
import { clueStrip } from "../src/lib/askReply.js";
const I = (kind, tone, text) => ({ kind, tone, text });
const TUFTS = { status: "found", clue: { kind: "cms_code", value: "H2256-015" }, plan_ids: [571], title: "Tufts MC Preferred HMO, Prime Rx", source: "Medicare benefit file, plan years 2026 and 2027",
  items: [I("tier", "tier", "Prime Rx"), I("share", "zero", "Patient owes $0 through December 31"), I("share", "pay", "Patient owes up to 20% from January 1"), I("referral", "yes", "Referral needed")] };
const TUFTS_LINE = "Card code H2256-015: Tufts MC Preferred HMO, Prime Rx. Patient owes $0 through December 31. Patient owes up to 20% from January 1. Referral needed. Source: Medicare benefit file, plan years 2026 and 2027.";
const BKA = { status: "found", clue: { kind: "blue_prefix", value: "BKA" }, plan_ids: [80], title: "Anthem Blue Cross and Blue Shield New Hampshire, HMO Blue New England", source: "bcbs.com Find My Plan, checked 12/10/2026",
  items: [I("company", "other_state", "Anthem New Hampshire. Not a Massachusetts plan"), I("notice", "warn", "Massachusetts Blue rules do not apply. Use BCBS Anthem.")] };
const BKA_LINE = "Blue prefix BKA: Anthem Blue Cross and Blue Shield New Hampshire, HMO Blue New England. Anthem New Hampshire. Not a Massachusetts plan. Massachusetts Blue rules do not apply. Use BCBS Anthem. Source: bcbs.com Find My Plan, checked 12/10/2026.";
const QQQ = { status: "unknown", clue: { kind: "blue_prefix", value: "QQQ" }, plan_ids: [], title: "Blue prefix QQQ",
  items: [{ kind: "notice", tone: "warn", url: "https://www.bcbs.com/news-and-insights/article/find-my-plan", text: "Prefix QQQ is not on our list. It may not be a Massachusetts plan. Look it up at bcbs.com, Find My Plan." }] };

test("assistantMessage keeps the card clue, and history for the server is still role + content only", () => {
  const m = assistantMessage({ reply: `${TUFTS_LINE}\nName the drug and the diagnosis for the PA rule.`, cardClue: TUFTS });
  assert.equal(m.cardClue, TUFTS);
  assert.deepEqual(historyForServer([m]), [{ role: "assistant", content: `${TUFTS_LINE}\nName the drug and the diagnosis for the PA rule.` }]);
  assert.equal(assistantMessage({ reply: "x", cardClue: { nope: 1 } }).cardClue, undefined);
  assert.equal(assistantMessage({ reply: "x", cardClue: null }).cardClue, undefined);
});

test("clue only: the plain line becomes chips, each kind with its own tone, and the rest of the text stays", () => {
  const msg = assistantMessage({ reply: `${TUFTS_LINE}\nName the drug and the diagnosis for the PA rule.`, cardClue: TUFTS });
  const s = clueStrip(msg);
  assert.equal(s.pill, "Card code H2256-015");
  assert.equal(s.title, "Tufts MC Preferred HMO, Prime Rx");
  assert.deepEqual(s.chips.map((c) => `${c.label}|${c.kind}-${c.tone}|${c.text}`), [
    "Tier|tier-tier|Prime Rx", "Share|share-zero|Patient owes $0 through December 31", "Share|share-pay|Patient owes up to 20% from January 1", "Referral|referral-yes|Referral needed"]);
  assert.equal(s.source, "Medicare benefit file, plan years 2026 and 2027");
  assert.equal(s.text, "Name the drug and the diagnosis for the PA rule.");
  assert.equal(msg.content, `${TUFTS_LINE}\nName the drug and the diagnosis for the PA rule.`, "the stored reply is not changed");
});

test("under a coverage card: the answer and heading stay, the line goes, the coding section is kept", () => {
  const reply = `Yes. Tufts MC Preferred HMO requires prior authorization for Eylea 2mg for Wet AMD.\n\nCoverage for Eylea 2mg · Tufts MC Preferred HMO · Wet AMD\n\n${TUFTS_LINE}\n\n**Coding**\nBill 67028.`;
  const s = clueStrip(assistantMessage({ reply, cards: [CARD], cardClue: TUFTS }));
  assert.equal(s.text, "Yes. Tufts MC Preferred HMO requires prior authorization for Eylea 2mg for Wet AMD.\n\nCoverage for Eylea 2mg · Tufts MC Preferred HMO · Wet AMD\n\n**Coding**\nBill 67028.");
  assert.deepEqual(splitCoverageReply(s.text), { head: "Yes. Tufts MC Preferred HMO requires prior authorization for Eylea 2mg for Wet AMD.\n\nCoverage for Eylea 2mg · Tufts MC Preferred HMO · Wet AMD", coding: "**Coding**\nBill 67028." });
});

test("a secondary insurance: the server left the share out of its line, so the share chips stay out", () => {
  const line = "Card code H2256-015: Tufts MC Preferred HMO, Prime Rx. Referral needed. Source: Medicare benefit file, plan years 2026 and 2027.";
  const s = clueStrip(assistantMessage({ reply: `Coverage for Eylea 2mg · Tufts MC Preferred HMO + Medex · Wet AMD\n\n${line}`, cards: [CARD], cardClue: TUFTS }));
  assert.deepEqual(s.chips.map((c) => c.kind), ["tier", "referral"]);
});

test("Blue prefix: company chip, red note, and the 'Going by the card' sentence stays as text", () => {
  const reply = `Going by the card. Blue prefix BKA belongs to Anthem Blue Cross and Blue Shield New Hampshire, HMO Blue New England, but the question names BCBS HMO of MA.\n\nBCBS Anthem requires prior authorization for Avastin for Wet AMD.\n\nCoverage for Avastin · BCBS Anthem · Wet AMD\n\n${BKA_LINE}`;
  const s = clueStrip(assistantMessage({ reply, cards: [CARD], cardClue: BKA }));
  assert.equal(s.pill, "Blue prefix BKA");
  assert.deepEqual(s.chips, [{ kind: "company", tone: "other_state", label: "Company", text: "Anthem New Hampshire. Not a Massachusetts plan" }]);
  assert.deepEqual(s.notes, [{ tone: "warn", text: "Massachusetts Blue rules do not apply. Use BCBS Anthem.", url: "" }]);
  assert.ok(s.text.startsWith("Going by the card. Blue prefix BKA belongs to"));
  assert.doesNotMatch(s.text, /Source: bcbs\.com/);
});

test("a prefix the server does not know: the warning becomes a note with the bcbs.com link, and only that link", () => {
  const warn = QQQ.items[0].text;
  const s = clueStrip(assistantMessage({ reply: `Coverage for Avastin · BCBS HMO of MA · Wet AMD\n\n${warn}`, cards: [CARD], cardClue: QQQ }));
  assert.equal(s.pill, "Blue prefix QQQ");
  assert.equal(s.title, "", "the title only repeats the pill");
  assert.deepEqual(s.notes, [{ tone: "warn", text: warn, url: "https://www.bcbs.com/news-and-insights/article/find-my-plan" }]);
  assert.equal(s.text, "Coverage for Avastin · BCBS HMO of MA · Wet AMD");
  const evil = JSON.parse(JSON.stringify(QQQ)); evil.items[0].url = "javascript:alert(1)";
  assert.equal(clueStrip(assistantMessage({ reply: warn, cardClue: evil })).notes[0].url, "");
});

test("no strip when the reply has no clue line, when there is no clue, or when the clue is malformed", () => {
  assert.equal(clueStrip(assistantMessage({ reply: "Coverage for Eylea 2mg · BCBS of MA PPO · Wet AMD", cards: [CARD], cardClue: TUFTS })), null);
  assert.equal(clueStrip(assistantMessage(DATA)), null);
  assert.equal(clueStrip({ role: "assistant", content: TUFTS_LINE, cardClue: { clue: { value: 5 }, items: [] } }), null);
  assert.equal(clueStrip(null), null);
});
