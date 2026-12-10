// Ask reply extras (Ask AI Phase B, Mari Oct 31 2026) — pure helpers for the three Ask
// boxes (front desk, tech, doctor; all use AICodingAssistant in CptReference.jsx).
//   - The server may return coverage `cards` (the note's own card JSON) and `copyText`
//     (the ASCII COVERAGE REFERENCE block) with a reply; they ride on the assistant
//     message so the card renders under the reply text.
//   - Only { role, content } ever goes back to the server as history.
//   - "Flag" (thumbs-down) on a reply → POST /api/ask-flag with the question, the reply,
//     its cards and ids, and an optional reason. The server PHI-scrubs the text.
// No React here, so scripts/askReply.test.js can test it with node --test.

export const ASK_FLAG_REASON_MAX = 300;

/** The assistant message the chat keeps for one server reply. */
export function assistantMessage(data) {
  const d = data && typeof data === "object" ? data : {};
  const msg = { role: "assistant", content: typeof d.reply === "string" ? d.reply : "" };
  if (Array.isArray(d.cards) && d.cards.length) msg.cards = d.cards;
  if (typeof d.copyText === "string" && d.copyText.trim()) msg.copyText = d.copyText;
  if (d.meta && typeof d.meta === "object") msg.meta = d.meta;
  if (isClue(d.cardClue)) msg.cardClue = d.cardClue;
  return msg;
}

// ── Card clue strip (Mari, Dec 10 2026: "The tier line shows as plain text in Ask AI, with no colored chips") ──
// A card clue is something typed from the insurance card: a Medicare card code ("H2256-015") or a Blue
// prefix ("BKA"). The server answers it in one plain line inside the reply AND sends the same facts as JSON
// (cardClue: { status, clue: { kind, value }, title, items: [{ kind, tone, text }], source }), the shape the
// Retina-Rx app draws as chips. Here the plain line is swapped for the same chips, on screen only:
//   - msg.content is never changed. It goes back to the server as history, and the server reads its own
//     clue line there to keep the plan across turns.
//   - a chip is shown only when the server's line says it (with a secondary insurance the server leaves the
//     patient share out of the line, so the share chips stay out too)
//   - no line from the server, no strip
const CLUE_LABEL = { cms_code: "Card code", blue_prefix: "Blue prefix" };
const CHIP_LABEL = { tier: "Tier", share: "Share", referral: "Referral", company: "Company" };
function isClue(c) {
  return !!c && typeof c === "object" && !!c.clue && typeof c.clue === "object" && typeof c.clue.value === "string" && Array.isArray(c.items);
}
/** → { pill, title, chips: [{ kind, tone, label, text }], notes: [{ tone, text, url }], source, text } or null.
 *  text = the reply without the plain clue line (display only). */
export function clueStrip(msg) {
  const clue = msg && msg.cardClue;
  if (!isClue(clue)) return null;
  const content = typeof msg.content === "string" ? msg.content : "";
  const pill = `${CLUE_LABEL[clue.clue.kind] || "Card clue"} ${clue.clue.value}`;
  const items = clue.items.filter((it) => it && typeof it.text === "string" && it.text);
  const firstNotice = (items.find((it) => it.kind === "notice") || {}).text || "";
  const lines = content.split("\n");
  // the line the server wrote: "Card code H2256-015: …" / "Blue prefix BKA: …", or the bare warning for a clue it does not know
  const at = lines.findIndex((l) => l.startsWith(`${pill}: `) || (clue.status === "unknown" && !!firstNotice && l.includes(firstNotice)));
  if (at < 0) return null;
  const line = lines[at];
  const chips = items.filter((it) => it.kind !== "notice" && (it.kind === "tier" || line.includes(it.text)))
    .map((it) => ({ kind: String(it.kind || ""), tone: String(it.tone || ""), label: CHIP_LABEL[it.kind] || "", text: it.text }));
  const notes = items.filter((it) => it.kind === "notice" && line.includes(it.text))
    .map((it) => ({ tone: String(it.tone || ""), text: it.text, url: typeof it.url === "string" && /^https:\/\/www\.bcbs\.com\//.test(it.url) ? it.url : "" }));
  // what else was on that line stays as text (for a clue the server does not know, a question may share the line)
  const leftover = clue.status === "unknown" && !line.startsWith(`${pill}: `) ? line.replace(firstNotice, "").trim() : "";
  const kept = lines.slice();
  if (leftover) kept[at] = leftover; else kept.splice(at, 1);
  const text = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const title = typeof clue.title === "string" && clue.title !== pill ? clue.title : "";
  return { pill, title, chips, notes, source: typeof clue.source === "string" ? clue.source : "", text };
}

/** A mixed coverage + coding reply → { head, coding }: the card goes between them. */
export const CODING_MARK = "\n\n**Coding**\n";
export function splitCoverageReply(content) {
  const t = typeof content === "string" ? content : "";
  const i = t.indexOf(CODING_MARK);
  return i < 0 ? { head: t, coding: "" } : { head: t.slice(0, i), coding: t.slice(i + 2) };
}

/** History for the next request: role + string content only (no cards, no meta). */
export function historyForServer(messages) {
  return (Array.isArray(messages) ? messages : [])
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .map((m) => ({ role: m.role, content: m.content }));
}

/** The user question a reply answers (the nearest earlier user turn). */
export function questionFor(messages, index) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = Math.min(index, list.length) - 1; i >= 0; i--) {
    if (list[i] && list[i].role === "user" && typeof list[i].content === "string") return list[i].content;
  }
  return "";
}

/** POST /api/ask-flag body for the reply at messages[index]. */
export function askFlagPayload(messages, index, reason) {
  const msg = (Array.isArray(messages) ? messages : [])[index] || {};
  const meta = msg.meta || {};
  const cov = meta.coverage || {};
  const r = typeof reason === "string" ? reason.trim().slice(0, ASK_FLAG_REASON_MAX) : "";
  return {
    question: questionFor(messages, index),
    answer: typeof msg.content === "string" ? msg.content : "",
    cards: Array.isArray(msg.cards) ? msg.cards : [],
    intents: Array.isArray(meta.intents) ? meta.intents : null,
    planId: cov.planId == null ? null : cov.planId,
    drug: cov.drug || null,
    diagnosis: cov.diagnosis || null,
    ruleId: cov.ruleId || null,
    model: typeof meta.model === "string" ? meta.model : null,
    ...(r ? { reason: r } : {}),
  };
}

/** Send a flag. Resolves { ok, error? }; never rejects. */
export async function sendAskFlag(payload, { url, fetchImpl = (...a) => fetch(...a) } = {}) {
  try {
    const res = await fetchImpl(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    let body = null;
    try { body = await res.json(); } catch { body = null; }
    if (res.ok && body && body.ok === true) return { ok: true };
    return { ok: false, error: (body && body.error) || `HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, error: "network" };
  }
}
