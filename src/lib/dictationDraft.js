// ── Unsent dictation draft, this tab only (R5, Dec 2026) ──────────────────
// Owner decision (Mari, Dec 19 2026): "Keep it in this tab only". The Clinic
// Note Generator's input boxes (dictation / pasted note, CC/HPI intake, mode)
// are kept in sessionStorage under ONE key so a reload or a tab crash does not
// lose them. Never localStorage, never sent anywhere, never the generated note,
// coverage cards or audio. Erased on New note, Clear, Lock, Switch view and
// LEA sign-out. Tied to the doctor whose space wrote it.

export const DRAFT_KEY = "vra-dictation-draft";
export const DRAFT_MAX_AGE_MS = 12 * 60 * 60 * 1000; // a clinic day
export const DRAFT_MAX_CHARS = 50_000;
const MODES = new Set(["generate", "optimize", "pbm"]);

function safeGet(storage, key) { try { return storage ? storage.getItem(key) : null; } catch { return null; } }
function safeSet(storage, key, v) { try { if (!storage) return; if (v == null) storage.removeItem(key); else storage.setItem(key, v); } catch { /* full / private mode */ } }

const str = (v) => (typeof v === "string" ? v.slice(0, DRAFT_MAX_CHARS) : "");

/** True when the boxes hold something worth keeping. */
export function hasDraftText(d) {
  return !!(d && ((typeof d.note === "string" && d.note.trim()) || (typeof d.intake === "string" && d.intake.trim())));
}

/**
 * makeDraftStore(storage) → { read(sid), save(sid, { note, intake, mode }), clear(), exists() }
 * read() drops a draft that is too old, malformed, or another doctor's.
 */
export function makeDraftStore(storage, { now = () => Date.now() } = {}) {
  return {
    read(sid) {
      let v = null;
      try { v = JSON.parse(safeGet(storage, DRAFT_KEY) || "null"); } catch { v = null; }
      if (!v) return null;
      const ok = v.v === 1 && typeof v.at === "number" && now() - v.at < DRAFT_MAX_AGE_MS && now() - v.at > -60_000
        && (v.sid || "") === (sid || "") && hasDraftText(v);
      if (!ok) { if ((v.sid || "") === (sid || "")) safeSet(storage, DRAFT_KEY, null); return null; }
      return { note: str(v.note), intake: str(v.intake), mode: MODES.has(v.mode) ? v.mode : "generate" };
    },
    save(sid, { note, intake, mode } = {}) {
      const d = { note: str(note), intake: str(intake) };
      if (!hasDraftText(d)) { safeSet(storage, DRAFT_KEY, null); return; }
      safeSet(storage, DRAFT_KEY, JSON.stringify({ v: 1, sid: sid || "", at: now(), ...d, mode: MODES.has(mode) ? mode : "generate" }));
    },
    clear() { safeSet(storage, DRAFT_KEY, null); },
    exists() { return !!safeGet(storage, DRAFT_KEY); },
  };
}

const ss = () => { try { return typeof sessionStorage !== "undefined" ? sessionStorage : null; } catch { return null; } };
/** The tab's draft store (sessionStorage). */
export const dictationDraft = () => makeDraftStore(ss());
/** Lock / sign-out / switch view: forget the draft. */
export function clearDictationDraft() { dictationDraft().clear(); }

/**
 * Warn before leaving? Yes when a recording / transcription is running, or the
 * dictation has text that has not produced a note yet (generatedFrom = the
 * dictation the note on screen was made from).
 */
export function hasUnsentDictation({ note, generatedFrom, recording, transcribing }) {
  if (recording || transcribing) return true;
  const n = typeof note === "string" ? note.trim() : "";
  if (!n) return false;
  return n !== (typeof generatedFrom === "string" ? generatedFrom.trim() : null);
}
