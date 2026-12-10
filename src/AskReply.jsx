// Under every Ask reply (Ask AI Phase B, Mari Oct 31 2026): the coverage card(s) the
// server built (same CoverageCard as the note), a "Copy coverage reference" button for
// the ASCII block, and a small "Flag" (thumbs-down) control → POST /api/ask-flag with an
// optional reason. Used by AICodingAssistant (front desk, tech and doctor Ask boxes).
import { useState } from "react";
import { T, btnSm } from "./theme.js";
import { CoverageCards } from "./CoverageCard.jsx";
import { askFlagPayload, sendAskFlag, splitCoverageReply, clueStrip, ASK_FLAG_REASON_MAX } from "./lib/askReply.js";

function ThumbDown({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.7a2 2 0 0 0-2 1.7l-1.4 9A2 2 0 0 0 4.3 15H10z" />
      <path d="M17 2h2.7A2.3 2.3 0 0 1 22 4.3v6.4a2.3 2.3 0 0 1-2.3 2.3H17" />
    </svg>
  );
}

export function CopyCoverageButton({ text }) {
  const [state, setState] = useState("");
  if (!text) return null;
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setState("Copied"); }
    catch { setState("Copy failed — select the text in the note instead"); }
    setTimeout(() => setState(""), 2000);
  };
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
      <button type="button" onClick={copy} data-ask-copy="1" style={btnSm("secondary", { color: T.ink2 })}>Copy coverage reference</button>
      {state && <span style={{ fontSize: 12, color: T.muted }} role="status">{state}</span>}
    </div>
  );
}

export function AskFlag({ messages, index, url }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [state, setState] = useState("idle");   // idle | sending | done | error
  if (state === "done") return <div style={{ fontSize: 12, color: T.muted, marginTop: 8 }} role="status" data-ask-flagged="1">Flagged — thank you</div>;
  const send = async () => {
    setState("sending");
    const out = await sendAskFlag(askFlagPayload(messages, index, reason), { url });
    setState(out.ok ? "done" : "error");
  };
  return (
    <div style={{ marginTop: 8 }}>
      {!open ? (
        <button type="button" onClick={() => setOpen(true)} aria-label="Flag this answer" title="Flag this answer as wrong"
          data-ask-flag="1"
          style={{ display: "inline-flex", alignItems: "center", gap: 5, background: "none", border: "none", padding: "2px 0", color: T.muted, fontSize: 12, fontFamily: T.sans, cursor: "pointer" }}>
          <ThumbDown /> Flag
        </button>
      ) : (
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", minWidth: 0 }}>
          <input value={reason} onChange={(e) => setReason(e.target.value.slice(0, ASK_FLAG_REASON_MAX))} placeholder="What's wrong? (optional, no names)"
            aria-label="Reason (optional)" data-ask-flag-reason="1"
            style={{ flex: "1 1 160px", minWidth: 0, height: 32, padding: "0 10px", borderRadius: 8, border: `1px solid ${T.line}`, background: T.paper, color: T.ink, fontSize: 13, fontFamily: T.sans, boxSizing: "border-box" }} />
          <button type="button" onClick={send} disabled={state === "sending"} data-ask-flag-send="1" style={btnSm("secondary", { color: T.ink2 })}>
            {state === "sending" ? "Sending..." : "Send flag"}
          </button>
          <button type="button" onClick={() => { setOpen(false); setState("idle"); }} style={{ background: "none", border: "none", color: T.muted, fontSize: 12, cursor: "pointer", fontFamily: T.sans }}>Cancel</button>
          {state === "error" && <span style={{ fontSize: 12, color: T.red, flexBasis: "100%" }}>Could not send — try again.</span>}
        </div>
      )}
    </div>
  );
}

/** The coverage card(s) of messages[index], if any. */
export function AskCards({ messages, index }) {
  const msg = messages[index] || {};
  const cards = Array.isArray(msg.cards) ? msg.cards : [];
  if (!cards.length) return null;
  return (
    <div data-ask-cards={cards.length} style={{ minWidth: 0, marginBottom: 4 }}>
      <CoverageCards cards={cards} footText="From Retina-Rx — copy the coverage reference below" />
    </div>
  );
}

// Card clue strip (Dec 10 2026): what the code or the prefix on the insurance card says, as colored chips.
// Same colors as the Retina-Rx strip, one per kind of fact, and every chip carries its word label, so color
// is never the only signal. A kind this page has never seen draws as a neutral chip.
const CHIP_TONE = {
  tier: { color: T.accent, background: T.accentSoft, borderColor: T.accentLine },
  "share-zero": { color: T.green, background: T.greenSoft, borderColor: T.greenLine },
  "share-pay": { color: T.amber, background: T.amberSoft, borderColor: T.amberLine },
  "referral-yes": { color: T.plum, background: T.plumSoft, borderColor: T.plumLine },
  "referral-no": { color: T.muted, background: T.surface, borderColor: T.line },
  "referral-unsure": { color: T.orange, background: T.orangeSoft, borderColor: T.orangeLine },
  "company-ma": { color: T.green, background: T.greenSoft, borderColor: T.greenLine },
  "company-other_state": { color: T.red, background: T.redSoft, borderColor: T.redLine },
};
const NOTE_TONE = {
  ends: { borderLeftColor: T.orange, background: T.orangeSoft, color: T.orange },
  warn: { borderLeftColor: T.red, background: T.redSoft, color: T.red, fontWeight: 600 },
};
export function ClueStrip({ strip }) {
  if (!strip) return null;
  return (
    <div data-ask-clue="1" style={{ background: T.surface, border: `1px solid ${T.line}`, borderRadius: 12, padding: "10px 12px", margin: "8px 0", minWidth: 0 }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: 8, marginBottom: strip.chips.length || strip.notes.length ? 8 : 0 }}>
        <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: ".05em", textTransform: "uppercase", color: T.accent, background: T.accentSoft, border: `1px solid ${T.accentLine}`, borderRadius: 999, padding: "2px 9px" }}>{strip.pill}</span>
        {strip.title && <span style={{ fontWeight: 600, color: T.ink, overflowWrap: "anywhere" }}>{strip.title}</span>}
      </div>
      {strip.chips.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {strip.chips.map((c, i) => (
            <span key={i} data-clue-chip={c.tone && c.tone !== c.kind ? `${c.kind}-${c.tone}` : c.kind}
              style={{ border: "1px solid", borderRadius: 8, padding: "4px 10px", fontSize: 13, fontWeight: 600, color: T.ink2, background: T.paper, borderColor: T.line,
                ...(CHIP_TONE[c.tone && c.tone !== c.kind ? `${c.kind}-${c.tone}` : c.kind] || {}) }}>
              {c.label && <small style={{ fontWeight: 600, opacity: 0.7, marginRight: 6, textTransform: "uppercase", fontSize: 10.5, letterSpacing: ".05em" }}>{c.label}</small>}
              {c.text}
            </span>
          ))}
        </div>
      )}
      {strip.notes.map((n, i) => (
        <div key={i} data-clue-note={n.tone || "info"}
          style={{ marginTop: 8, padding: "6px 10px", borderLeft: `3px solid ${T.accentLine}`, background: T.paper, borderRadius: "0 8px 8px 0", fontSize: 13, color: T.ink2, overflowWrap: "anywhere", ...(NOTE_TONE[n.tone] || {}) }}>
          {n.text}
          {n.url && <> <a href={n.url} target="_blank" rel="noopener" style={{ color: "inherit", textDecoration: "underline", fontWeight: 600 }}>Open Find My Plan</a></>}
        </div>
      ))}
      {strip.source && <div style={{ marginTop: 8, fontSize: 11.5, color: T.muted }}>Source: {strip.source}</div>}
    </div>
  );
}

/**
 * One assistant reply: its text, the coverage card(s) right after the coverage line (a mixed
 * coverage + coding reply puts the coding section after the card), then copy + flag.
 * renderText = the chat's own markdown-ish renderer.
 */
export default function AskReply({ messages, index, flagUrl, renderText }) {
  const msg = messages[index] || {};
  const hasCards = Array.isArray(msg.cards) && msg.cards.length > 0;
  // The card clue is drawn as chips. Its plain line leaves the text on screen only; msg.content is untouched.
  const strip = clueStrip(msg);
  const shown = strip ? strip.text : msg.content;
  const { head, coding } = hasCards ? splitCoverageReply(shown) : { head: shown, coding: "" };
  return (
    <div data-ask-extras="1" style={{ minWidth: 0 }}>
      {!hasCards && <ClueStrip strip={strip} />}
      {head ? renderText(head) : null}
      {hasCards && <ClueStrip strip={strip} />}
      <AskCards messages={messages} index={index} />
      {coding && <div style={{ marginTop: 10 }}>{renderText(coding)}</div>}
      <CopyCoverageButton text={msg.copyText} />
      <AskFlag messages={messages} index={index} url={flagUrl} />
    </div>
  );
}
