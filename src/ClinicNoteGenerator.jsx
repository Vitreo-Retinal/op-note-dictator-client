import { useState, useCallback, useEffect, useRef } from "react";
import { NEXTGEN_URL, UMASS_EPIC_URL, UMASS_EPIC_TIP, LEA_EPIC_URL, LEA_EPIC_TIP } from "./hubData.js";
import { AICodingAssistant } from "./CptReference.jsx";
import RateComparison from "./RateComparison.jsx";
import PatientEducation from "./PatientEducation.jsx";
import DropSchedule from "./DropSchedule.jsx";
import OpNoteDictator from "./OpNoteDictator.jsx";
import { detectLanguage, matchHandouts, detectDropsFromPlan, generateEducationPrintHTML } from "./NoteEducationMatcher.jsx";
import PhoneText from "./PhoneText.jsx";
import { CoverageCards } from "./CoverageCard.jsx";
import AdvisorStrip from "./AdvisorStrip.jsx"; // clinical advisor strip (Oct 29 2026) — src/lib/advisor.js
import { advisorCards, insertPlanLine } from "./lib/advisor.js";
import { buildTrialCards } from "./lib/trialCard.js"; // VRA trial cards in the advisor strip (Nov 6 2026, D15)
import { fetchTrials } from "./TrialsPage.jsx";
import { HANDOUTS } from "./data/educationContent.js";
import { COVERAGE_FENCE_RX, reqTagClass } from "./lib/coverageCard.js";
import { DEFAULT_EXAMPLES, DEFAULT_INLINE_RULES, DEFAULT_PLAN_RULES } from "./data/noteExamples.js";
import { parseResponse, isEyeCode, getEmLabel, calcGlobalPeriodContext, calcPlaquenilDose, isIcdWarning, copyableIcdText, copyableNoteText, noteDisplayLines, coverageCardNotes } from "./lib/noteHelpers.js";
import { majorHoliday, halfDayNote, parseLocalNoon, injectionBlackout } from "./lib/practiceCalendar.js";
import { fuTargetYmdOf, fuCalReason as fuCalReasonOf } from "./lib/fuWindow.js";
import { useFuWindow, FuSiteNodes, FuSuggestions, fuReasonColor } from "./FuSuggestions.jsx";
import { hubRpc } from "./lib/hubRpc.js"; // schedule via the hub server (security stage 3, Oct 24 2026)
import { COVERAGE_URL, isLeaPath } from "./lib/retinaRx.js";
import { flagPayload, pendingFlagToSend, sendNoteFlag, flagErrorText, upsertFlagFailure, removeFlagFailure, markFlagFailureSending } from "./lib/noteFlag.js";
import { S, T, appBar, avatar, btn, btnSm, field, fieldLabel, chip, input, RESPONSIVE_CSS, doctorColor } from "./theme.js";
import { BackIcon, MicIcon, EditLinesIcon, CopyIcon, AlertIcon } from "./icons.jsx";
import logo from "./vra-logo.png";
import { usePhone, TABBAR_H } from "./phone.jsx";
import { liveDictationAllowed, liveWsUrl, chooseDelivery } from "./lib/liveDictation.js";
import { normalizeFamily, normalizeDefault, DEFAULT_LABELS, injectionCodeRequest, visitFamilySummary, switchLabel, safetyFlagsForList, secondDxRegenerate, compExamReminderFor } from "./lib/visitFamily.js"; // injection-day visit code (Nov 5 2026)
import { LONG_DEFAULTS, LONG_DEFAULT_LABELS, normalizeLongDefault, longitudinalRequest, longitudinalHint, defaultForTap, longitudinalSummary, applyLongitudinalEdit } from "./lib/longitudinal.js"; // G2211 / B1 switch (Nov 5 2026)
import { normalizeObservationSwitch, observationSwitchSummary, toggleObservationSwitch } from "./lib/observationSwitch.js"; // new patient, observation only → 92004 (Nov 5 2026)
import { parseWellpointReminder, wellpointReminderFor } from "./lib/wellpointReminder.js"; // Vabysmo + traditional Medicare: Wellpoint reminder (Nov 6 2026)
import { parseDecemberVisit, parseDecemberSwitch, decemberRequest, decemberFlagAfter, decemberStripFor } from "./lib/decemberVisit.js"; // "December visit?" switch, Jan 1-15 2027 (Nov 21 2026)
import { startLiveSession, liveDictationSupported, readHubToken } from "./lib/liveDictationSession.js";
import { readHubJson, hubErrorText, MSG as NET_MSG } from "./lib/netGuard.js"; // timeouts + plain error wording (Dec 2026)
import { dictationDraft, hasUnsentDictation } from "./lib/dictationDraft.js"; // unsent dictation, this tab only (Dec 2026)

// Tabs shown on phones (everything else is desktop-only).
const PHONE_TABS = ["input", "output", "evidence"]; // Coding lives in the bottom tab bar on phone (same AI assistant, reimbursement shown once PIN-unlocked)

const API_BASE = import.meta.env.VITE_API_BASE || "https://op-note-dictator-server-production.up.railway.app";


// ── Styles ──────────────────────────────────────────────────────────

// ── PRE-FLIGHT UNKNOWN-DRUG CHECK (July 2026) ── START (do not move markers;
// the node unit test extracts everything between START/END and evals it) ─────
// Layer 3 of the wrong-drug defense, and the only one that runs BEFORE the AI
// sees the input. Sonnet substitutes a real drug when it meets an unknown token
// (typo / new abbreviation / dictation garble). This catches the token in the
// physician's own shorthand and asks first. Pure synchronous regex — no API
// call, no async, zero added latency to generation.
//
// SOURCE OF TRUTH for the drug vocabulary is server/lib/injection-intervals.js
// (DRUG_TABLE / BILLED_DRUG_ALIASES). This is a deliberate static CLIENT COPY so
// the check costs no round-trip. WHEN A DRUG IS ADDED, UPDATE BOTH.
const KNOWN_DRUG_TOKENS = [
  // Brand names + generics (matched case-insensitively)
  "Eylea", "aflibercept", "Avastin", "bevacizumab", "Vabysmo", "faricimab",
  "Lucentis", "ranibizumab", "Beovu", "brolucizumab", "Izervay", "avacincaptad",
  "Syfovre", "pegcetacoplan", "Susvimo", "Byooviz", "Cimerli", "Ozurdex",
  "dexamethasone", "Yutiq", "Iluvien", "Kenalog", "Triesence", "triamcinolone",
  "Xipere", "tPA", "alteplase", "anti-VEGF", "antiVEGF", "IVI",
  // Non-billed agents that legitimately follow "inject" in retina shorthand —
  // listed so tap-and-inject / pneumatic dictation doesn't false-positive.
  "vancomycin", "vanc", "ceftazidime", "ceftaz", "amikacin", "voriconazole",
  "vori", "amphotericin", "ampho", "foscarnet", "ganciclovir", "clindamycin",
  "air", "gas", "SF6", "C3F8", "saline", "steroid", "silicone",
  // Mari's shorthand — matched CASE-SENSITIVELY, exactly as written here (owner, Nov 6 2026:
  // the server counts shorthand only in UPPERCASE, so "ehd" / "l3" / "ivv" are not drugs and the
  // pre-flight check asks about them). A lowercase "a"/"i"/"s" in prose is a word, not a drug.
  // Brand names, generics, IVI and the HCPCS codes stay case-insensitive.
  "A", "E", "E2", "E8", "EHD", "V", "L", "L3", "L5", "I", "Iz", "S",
  // Nov 5 2026 (owner): intravitreal Avastin / Eylea / Vabysmo / Cimerli and Cimerli 0.3 / 0.5 mg.
  "IVA", "IVE", "IVV", "IVC", "C3", "C5",
  // Literal HCPCS codes, in case the physician dictates the code itself
  "J0178", "J0177", "J9035", "J2777", "J2778", "J0179", "J2782", "J2781",
  "Q5124", "Q5128", "J1094", "J3301", "J3299", "J2997",
  // Oct 8 2026 drug map (server prompt + DRUG_TABLE): biosimilars, implants, PDT.
  "Pavblu", "Opuviz", "Yesafili", "Eydenzelt", "Enzeevu", "Ahzantive", "Mvasi", "Zirabev",
  "Visudyne", "verteporfin",
  "J7312", "J3300", "J7313", "J7314", "J2779", "J3396", "J7999",
  "Q5147", "Q5153", "Q5155", "Q5170", "Q5149", "Q5150", "Q5107", "Q5118",
];
// Case-sensitive shorthand (Nov 6 2026: multi-character shorthand joins the single letters).
const KNOWN_SHORTHAND_DRUGS = new Set(["A", "E", "V", "L", "I", "S", "E2", "E8", "EHD", "L3", "L5", "Iz", "IVA", "IVE", "IVV", "IVC", "C3", "C5"]);
const KNOWN_DRUG_LOWER = new Set(
  KNOWN_DRUG_TOKENS.filter(t => !KNOWN_SHORTHAND_DRUGS.has(t)).map(t => t.toLowerCase())
);
// Words that routinely follow "inject"/"switch to" and are obviously not drugs.
const DRUG_SLOT_STOPWORDS = new Set([
  "today", "tomorrow", "yesterday", "od", "os", "ou", "the", "a", "an", "and", "or",
  "with", "without", "now", "next", "patient", "pt", "both", "eye", "eyes", "right",
  "left", "in", "into", "at", "on", "to", "per", "for", "of", "no", "not", "again",
  "was", "were", "is", "are", "be", "been", "done", "given", "performed",
  "administered", "planned", "plan", "plans", "prn", "same", "day", "this", "that",
  "it", "her", "him", "his", "them", "if", "when", "then", "will", "would", "may",
  "might", "after", "before", "last", "first", "second", "third", "another",
  "repeat", "continue", "continued", "hold", "holding", "tap", "p", "s/p", "x",
  "q", "wk", "wks", "week", "weeks", "month", "months", "mo", "inj", "injection",
  "injections", "drug", "med", "meds", "medication", "dose", "today's", "sp",
]);
// Only look at the token sitting in a DRUG SLOT — right after an injection /
// switch / start verb, or right before "inj today". Deliberately conservative:
// a miss costs nothing (two server-side guards remain), a false alarm costs a click.
const DRUG_SLOT_AFTER_RX = /\b(?:inject(?:ion|ing)?|switch(?:ing)? to|start(?:ing|ed)? on?)\s+([A-Za-z][\w-]{0,15})\b/gi;
const DRUG_SLOT_BEFORE_RX = /\b([A-Za-z][\w-]{0,15})\s+inj(?:ection)?\s+today\b/gi;

function findUnknownDrugTokens(input) {
  if (!input || typeof input !== "string") return [];
  const out = [];
  const seen = new Set();
  const consider = (tok) => {
    if (!tok || seen.has(tok)) return;
    seen.add(tok);
    if (DRUG_SLOT_STOPWORDS.has(tok.toLowerCase())) return;
    if (/^\d/.test(tok)) return;                       // 4 (units), 2026 …
    if (/^(?:q|x)\d+$/i.test(tok)) return;             // q8, x2 — intervals, not drugs
    if (tok.length === 1 && tok !== tok.toUpperCase()) return; // lone lowercase letter ("s/p" → "p")
    if (KNOWN_SHORTHAND_DRUGS.has(tok)) return;        // shorthand exactly as written (A/E/V…, EHD, L3, IVV, C5…)
    if (KNOWN_DRUG_LOWER.has(tok.toLowerCase())) return;
    out.push(tok);
  };
  for (const rx of [DRUG_SLOT_AFTER_RX, DRUG_SLOT_BEFORE_RX]) {
    rx.lastIndex = 0; // module-level /g regexes are stateful — reset before each use
    let m;
    while ((m = rx.exec(input)) !== null) consider(m[1]);
    rx.lastIndex = 0;
  }
  return out;
}
// ── PRE-FLIGHT UNKNOWN-DRUG CHECK ── END ─────────────────────────────

// ── PBM/Valeda ICD-10 + billing modifier mapping (added July 2026) ───
// VRA policy: intermediate dry AMD ONLY for now (practice VA range 20/40–20/70).
// Non-foveal GA + drusen is a FUTURE toggle — the mapping is ready below but is NOT
// wired to any UI control. Do not expose it until Mari enables it.
const PBM_ICD_INTERMEDIATE = { OD: "H35.3112", OS: "H35.3122", OU: "H35.3132" };
const PBM_ICD_GA_FUTURE = { OD: "H35.3113", OS: "H35.3123", OU: "H35.3133" }; // NOT enabled — future toggle only
const PBM_CPT_MODIFIER = { OD: "-RT", OS: "-LT", OU: "-50" };

// ── Deterministic PBM session note builder (no AI call) ───────────────
// The Procedure and Tolerance lines are ALWAYS present, regardless of which
// optional fields (BCVA, cumulative count, next session) were captured.
function buildPbmNote(f) {
  const icd = PBM_ICD_INTERMEDIATE[f.eye] || "";
  const eyeMod = PBM_CPT_MODIFIER[f.eye] || "";
  const gaMod = f.abn === "Y" ? "-GA" : "";
  const vaLine = f.va ? ` Baseline BCVA ${f.va} (initiation examination).` : "";
  const cumLine = f.cumulative ? `, cumulative treatment ${f.cumulative} for this eye` : "";
  const nextLine = f.next ? ` Next session: ${f.next}.` : "";
  const lines = [
    "PHOTOBIOMODULATION (VALEDA) — SESSION NOTE",
    "",
    `Date of service: ${f.date}`,
    `Proceduralist: ${f.proceduralist} (performed personally by the physician)`,
    `Diagnosis: Nonexudative age-related macular degeneration, intermediate dry stage, ${f.eye} — ${icd}`,
    `Indication: Intermediate dry AMD meeting treatment criteria (qualifying drusen and BCVA documented at the initiation examination; no neovascular AMD; no center-involving geographic atrophy).${vaLine} Session ${f.session} of 9${cumLine}.`,
    `Procedure: Photobiomodulation therapy of the retina, ${f.eye}, using the Valeda Light Delivery System (590/660/850 nm multiwavelength LED) delivered per manufacturer protocol.`,
    `Tolerance: ${f.tolerance}`,
    `Discharge instructions: Resume normal activities. Call the office for new flashes, floaters, curtain over vision, or vision change.${nextLine}`,
    "",
    "---BILLING---",
    `0936T${eyeMod}${gaMod} — 1 unit — ${icd}`,
    "No E/M billed today (session-day rule). If a separate unrelated problem was examined today, bill that E/M with -25 under the unrelated diagnosis only.",
  ];
  return lines.join("\n");
}


// ── Component ───────────────────────────────────────────────────────
// First mount in this page load? (a later mount is a trip back into the doctor space, not a reload)
let mountedThisLoad = false;

export default function ClinicNoteGenerator({ onBack, surgeon, inputNonce }) {
  const { phone } = usePhone(); // phone shell: in-page heading instead of the app bar
  // Unsent dictation kept in this tab (Dec 2026, Mari: "Keep it in this tab only") —
  // sessionStorage, input boxes only (lib/dictationDraft.js). Restored on mount.
  const [restoredDraft] = useState(() => dictationDraft().read(surgeon && surgeon.id));
  const [draftNotice, setDraftNotice] = useState(() => (restoredDraft
    ? (mountedThisLoad ? "Restored your unsent dictation." : "Restored your unsent dictation from before the page reloaded.")
    : ""));
  const [mode, setMode] = useState(() => (restoredDraft ? restoredDraft.mode : "generate")); // generate | optimize
  const [note, setNote] = useState(() => (restoredDraft ? restoredDraft.note : ""));
  const noteState = note; // run() reads the dictation through this (it may override it)
  const [timeSpent, setTimeSpent] = useState(""); // optional — minutes spent with patient
  // ── Modifier-25 audit-proofing (Sep 2026, per Mari) ───────────────
  // WHY: the OCB $3.9M FCA settlement (DOJ, Jul 31 2026) put injection-day -25
  // E/M under audit. A CC/HPI that names the appointment ("here for injection",
  // "8-week visit") reads to an auditor as an exam that merely confirms a
  // planned procedure. Pasting the tech's intake line here gets a purpose-neutral
  // CC/HPI back in the same API call as the A/P. Per-visit, like the note itself.
  const [intakeText, setIntakeText] = useState(() => (restoredDraft ? restoredDraft.intake : ""));
  const [result, setResult] = useState(null);
  // Advisor strip (Oct 29 2026): ids of lines already added to the Plan for THIS note,
  // and the line to flash gold for a moment after "+ Add".
  const [advisorAdded, setAdvisorAdded] = useState(() => new Set());
  const [flashLine, setFlashLine] = useState("");
  // VRA trials (Nov 6 2026, D15): trial rows (status + card rules) from GET /api/trials,
  // loaded once. Trial-level data only; the note itself is never sent.
  const [trialRows, setTrialRows] = useState([]);
  useEffect(() => {
    let alive = true;
    fetchTrials().then((d) => { if (alive && d && !d.error && Array.isArray(d.trials)) setTrialRows(d.trials); });
    return () => { alive = false; };
  }, []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // Pre-flight unknown-drug warning: holds the offending token while the
  // physician decides. Set on the first Generate click, cleared by any edit
  // (effect below) or by the second "Generate anyway" click.
  const [pendingUnknown, setPendingUnknown] = useState(null);
  const [tab, setTab] = useState("input"); // input | output | examples | rules | codes
  // Phone shows only four tabs; if a hidden one is active there, fall back to Input.
  useEffect(() => { if (phone && !PHONE_TABS.includes(tab)) setTab("input"); }, [phone, tab]);
  // Phone Home "Dictate a note" bumps inputNonce → jump to the Input tab (Oct 2026).
  useEffect(() => { if (inputNonce) setTab("input"); }, [inputNonce]);
  const [codeSearch, setCodeSearch] = useState("");
  const [copied, setCopied] = useState(false);
  const [hpiCopied, setHpiCopied] = useState(false); // Sep 2026, per Mari — CC/HPI card copy feedback
  // Shadow coder v1 (Oct 2026, per Mari): "Flag for review" on the output → weekly review ledger.
  const [flagOpen, setFlagOpen] = useState(false);
  const [flagReason, setFlagReason] = useState("");
  const [flagSending, setFlagSending] = useState(false);
  // Oct 21 2026 (Mari lost a flag): failed sends stay on screen until dismissed or a
  // retry works — one entry per note id: { noteId, reason, message, sending }.
  const [flagFails, setFlagFails] = useState([]);
  const [flagNotice, setFlagNotice] = useState(false); // brief "previous note flagged" confirmation
  const flagNoticeTimer = useRef(null);
  const flagInFlightRef = useRef(new Set());  // note ids with a send in flight (no duplicate request)
  const resultNoteIdRef = useRef(null);       // the note on screen right now (async callbacks compare against it)
  const pendingFlagRef = useRef(null);        // the typed-but-unsent flag, for the unmount send below
  const [copiedCodes, setCopiedCodes] = useState(false);
  const [dataLoaded, setDataLoaded] = useState(false);

  // ICD-10 auto-suggest
  const [icd10Codes, setIcd10Codes] = useState([]);

  // Auto-detected drops from note output
  const [autoDrops, setAutoDrops] = useState([]);
  const [autoLang, setAutoLang] = useState("en");
  const [uncheckedHandouts, setUncheckedHandouts] = useState(new Set());
  const [eduLangOverride, setEduLangOverride] = useState(null); // null = use auto-detect

  // Injection calculator
  const [lastInjDate, setLastInjDate] = useState("");
  const [fuWeeks, setFuWeeks] = useState("");

  // Voice dictation (Whisper + Haiku cleanup)
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [recordingTime, setRecordingTime] = useState(0);
  const [pendingEdit, setPendingEdit] = useState(""); // dictated edit instruction being applied
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);
  const timerRef = useRef(null);
  const noteRef = useRef(null);              // the note textarea (for cursor position)
  const lastCursorRef = useRef(null);        // last cursor position in the note (null = append at end)
  const recordingPurposeRef = useRef("insert"); // "insert" (into note) | "edit" (spoken instruction) | "pbm" (session fields)
  const runRef = useRef(null);               // set below, lets dictation auto-trigger a regenerate
  // Failed transcription (Dec 2026): the recording is kept in memory (never storage) for
  // ONE retry of the same audio. Dropped after a success, a New note or a new recording.
  const failedAudioRef = useRef(null);       // { blob, purpose } | null
  const [transcribeFail, setTranscribeFail] = useState(null); // null = none; else the plain reason ("" if none)
  const [staleResult, setStaleResult] = useState(false); // a failed Generate put the previous note back
  const generatedFromRef = useRef(null);     // the dictation the note on screen was made from (Dec 2026)
  const unsentRef = useRef(false);           // unsent dictation / recording running → warn before leaving
  const draftArmedRef = useRef(!!restoredDraft); // the boxes changed since the draft was last cleared
  // Live dictation (Oct 2026, lib/liveDictation.js): words appear while the doctor
  // talks — regular Dictate only, allow-listed doctors only (MR). The MediaRecorder
  // above keeps recording in parallel; any live failure → the batch path as before.
  const [liveState, setLiveState] = useState(null);   // null | "connecting" | "live" | "failed" | "finishing"
  const [livePreview, setLivePreview] = useState([]); // [{ text, done }] in turn order
  const liveRef = useRef(null);                        // the running live session, if any
  const surgeonIdRef = useRef(surgeon && surgeon.id);  // startRecording is memoized once
  surgeonIdRef.current = surgeon && surgeon.id;
  useEffect(() => () => { if (liveRef.current) { liveRef.current.abort(); liveRef.current = null; } }, []);

  // ── PBM Session mode state (added July 2026) ──────────────────────
  const [pbmEye, setPbmEye] = useState("");                 // "" | "OD" | "OS" | "OU"
  const [pbmSession, setPbmSession] = useState("");         // "1".."9"
  const [pbmCumulative, setPbmCumulative] = useState("");   // optional cumulative-per-eye count
  const [pbmDate, setPbmDate] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  });
  const [pbmProceduralist, setPbmProceduralist] = useState(() => (surgeon && surgeon.name ? `Dr. ${surgeon.name}` : "Dr. ___"));
  const [pbmAbn, setPbmAbn] = useState("Y");                // "Y" | "N" — pre-checked per Mari's spec
  const [pbmTolerance, setPbmTolerance] = useState("Patient tolerated the procedure well; no complications.");
  const [pbmVA, setPbmVA] = useState("");                   // optional baseline BCVA (from initiation exam)
  const [pbmNext, setPbmNext] = useState("");               // optional next-session note
  const [pbmNote, setPbmNote] = useState("");               // assembled deterministic note (shown in Output tab)
  const [pbmCopied, setPbmCopied] = useState(false);
  const [pbmExtracting, setPbmExtracting] = useState(false);
  const [pbmExtractError, setPbmExtractError] = useState("");

  // Extract PBM session fields from a cleaned dictation transcript (Haiku, strict JSON).
  // Only stated fields are applied — unstated fields keep their current/default values.
  const extractPbmFields = async (text) => {
    setPbmExtracting(true);
    setPbmExtractError("");
    try {
      const resp = await fetch(`${API_BASE}/api/extract-pbm-fields`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transcript: text }),
      });
      const data = await readHubJson(resp);
      if (!data || !data.success || !data.fields) {
        setPbmExtractError((data && data.error) || "Could not read session details from dictation.");
        return;
      }
      const f = data.fields;
      if (f.eye === "OD" || f.eye === "OS" || f.eye === "OU") setPbmEye(f.eye);
      if (f.session && Number(f.session) >= 1 && Number(f.session) <= 9) setPbmSession(String(Math.round(Number(f.session))));
      if (f.cumulative) setPbmCumulative(String(f.cumulative));
      if (f.abn === "Y" || f.abn === "N") setPbmAbn(f.abn);
      if (f.tolerance) setPbmTolerance(f.tolerance);
      if (f.va) setPbmVA(f.va);
      if (f.next) setPbmNext(f.next);
      if (f.proceduralist) setPbmProceduralist(f.proceduralist);
    } catch (e) {
      setPbmExtractError(hubErrorText(e, "Could not read session details from dictation."));
    } finally {
      setPbmExtracting(false);
    }
  };

  // Deliver a finished transcript according to the recording's purpose
  const deliverTranscript = (text) => {
    if (recordingPurposeRef.current === "edit") {
      setPendingEdit(text);
      if (runRef.current) runRef.current(text); // apply the spoken edit + regenerate
      return;
    }
    if (recordingPurposeRef.current === "pbm") {
      extractPbmFields(text); // populate the PBM checklist/form from dictation
      return;
    }
    setNote(prev => {
      if (!prev) return text;
      const pos = lastCursorRef.current;
      if (pos == null || pos >= prev.length) return prev + "\n" + text; // no cursor known → append (original behavior)
      // Insert at the cursor with smart spacing
      const before = prev.slice(0, pos);
      const after = prev.slice(pos);
      const lead = before && !/\s$/.test(before) ? " " : "";
      const trail = after && !/^\s/.test(after) ? " " : "";
      lastCursorRef.current = pos + lead.length + text.length;
      return before + lead + text + trail + after;
    });
  };

  // Send a recording to /api/transcribe and deliver the text. On failure (non-2xx, timeout,
  // network) the blob is kept for one "Try again" (Dec 2026). Plain setters/refs only — the
  // memoized startRecording below calls the first render's copy.
  async function transcribeBlob(audioBlob, purpose) {
    recordingPurposeRef.current = purpose;
    setIsTranscribing(true);
    const fail = (reason) => {
      failedAudioRef.current = { blob: audioBlob, purpose };
      setTranscribeFail(reason || "");
    };
    try {
      // ONE round trip (Sep 2026): the server transcribes AND cleans up
      // (?cleanup=1 → { transcript, cleaned }). Pass the recording purpose so
      // the server can use the short command-oriented prompt for "Dictate an
      // Edit" (short clips fare worse with the full note glossary).
      const resp = await fetch(`${API_BASE}/api/transcribe?purpose=${encodeURIComponent(purpose)}&cleanup=1`, {
        method: "POST",
        headers: { "Content-Type": "audio/webm" },
        body: audioBlob,
      });
      const data = await readHubJson(resp);
      if (data && data.success && data.transcript) {
        failedAudioRef.current = null; setTranscribeFail(null);
      }
      if (data && data.success && data.transcript && "cleaned" in data) {
        deliverTranscript(data.cleaned || data.transcript);
      } else if (data && data.success && data.transcript) {
        // Older server (no `cleaned` field): the original two-step flow —
        // clean up medical terminology via /api/cleanup-transcript.
        try {
          const cleanResp = await fetch(`${API_BASE}/api/cleanup-transcript`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ transcript: data.transcript }),
          });
          const cleanData = await cleanResp.json();
          const finalText = cleanData.success && cleanData.cleaned ? cleanData.cleaned : data.transcript;
          deliverTranscript(finalText);
        } catch {
          // If cleanup fails, use raw transcript
          deliverTranscript(data.transcript);
        }
      } else {
        fail(data && typeof data.error === "string" ? data.error : "");
      }
    } catch (e) {
      fail(hubErrorText(e, ""));
    }
    setIsTranscribing(false);
  }
  function retryTranscription() {
    const f = failedAudioRef.current;
    if (!f || isTranscribing || isRecording) return;
    failedAudioRef.current = null; // one retry of the same audio
    setTranscribeFail(null);
    transcribeBlob(f.blob, f.purpose);
  }

  const startRecording = useCallback(async (purpose) => {
    recordingPurposeRef.current = purpose === "edit" ? "edit" : purpose === "pbm" ? "pbm" : "insert";
    failedAudioRef.current = null; setTranscribeFail(null); // a new recording replaces a failed one
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mediaRecorder = new MediaRecorder(stream, { mimeType: "audio/webm;codecs=opus" });
      audioChunksRef.current = [];
      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunksRef.current.push(e.data);
      };
      mediaRecorder.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        clearInterval(timerRef.current);
        setRecordingTime(0);
        const live = liveRef.current;
        liveRef.current = null;
        if (audioChunksRef.current.length === 0) {
          if (live) { live.abort(); setLiveState(null); setLivePreview([]); }
          return;
        }
        const audioBlob = new Blob(audioChunksRef.current, { type: "audio/webm" });
        setIsTranscribing(true);
        if (live) {
          // Live: wait for the server's final (≤ 15 s, "Finishing…"). Exactly one source reaches the
          // note — the live text, or (any failure / empty) the recording below.
          const out = await live.stop();
          setLiveState(null);
          setLivePreview([]);
          const pick = chooseDelivery(out, audioBlob.size);
          if (pick.use === "live") {
            deliverTranscript(pick.text);
            setIsTranscribing(false);
            return;
          }
        }
        await transcribeBlob(audioBlob, recordingPurposeRef.current);
      };
      liveRef.current = null;
      if (liveDictationAllowed(surgeonIdRef.current, recordingPurposeRef.current) && liveDictationSupported()) {
        const token = readHubToken();
        const wsUrl = liveWsUrl(API_BASE);
        if (token && wsUrl) {
          setLivePreview([]);
          liveRef.current = startLiveSession({ stream, wsUrl, token, onPreview: setLivePreview, onState: setLiveState });
        }
      }
      mediaRecorder.start(1000);
      mediaRecorderRef.current = mediaRecorder;
      setIsRecording(true);
      setRecordingTime(0);
      timerRef.current = setInterval(() => setRecordingTime(t => t + 1), 1000);
    } catch (e) {
      if (liveRef.current) { liveRef.current.abort(); liveRef.current = null; setLiveState(null); setLivePreview([]); }
      setError("Microphone access denied. Please allow mic access and try again.");
    }
  }, []);

  const stopRecording = useCallback(() => {
    if (liveRef.current) liveRef.current.stop(); // live: flush audio + ask for the final (idempotent; onstop awaits it)
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
    setIsRecording(false);
  }, []);

  // Holiday engine (easterMonthDay / majorHoliday / halfDayNote) and parseLocalNoon
  // now live in ./lib/practiceCalendar.js — shared verbatim with the homepage
  // call board so there is exactly one closure calendar in the app.

  // ── Schedule awareness (Mari / "MR" profile only, Sep 2026) ───────
  // Warns when the computed next-appt date lands on a day she's away, has no
  // clinic, or is in the OR, and flags her on-call weeks. Fetched ONCE in the
  // background so the calculator itself stays synchronous; fails silent (empty
  // list) so a dead RPC can never break the calculator. Other profiles never
  // fetch and see exactly the pre-existing behavior.
  const isMR = !!(surgeon && surgeon.id === "MR");
  const [schedule, setSchedule] = useState([]);
  const [callSchedule, setCallSchedule] = useState([]); // WHOLE practice rotation — helpful for post-op planning
  useEffect(() => {
    if (!isMR) { setSchedule([]); setCallSchedule([]); return; }
    let alive = true;
    hubRpc("hub_surgeon_schedule", { p_surgeon: "MR" })
      .then(({ data, error }) => { if (alive && !error) setSchedule(data || []); })
      .catch(() => { /* fail silent — calculator must never break */ });
    hubRpc("hub_call_schedule")
      .then(({ data, error }) => { if (alive && !error) setCallSchedule(data || []); })
      .catch(() => { /* fail silent */ });
    return () => { alive = false; };
  }, [isMR]);

  // parseLocalNoon ('YYYY-MM-DD' → local Date at noon) imported from ./lib/practiceCalendar.js

  // Sync array scan. Returns the first blocking row (vacation | no_clinic | or)
  // containing the date, plus the practice-wide call row containing it (whoever's
  // on call that week — useful for post-op planning, per Mari Sep 2026).
  const scheduleHit = (dateObj) => {
    const out = { block: null, call: null };
    if (!dateObj) return out;
    const t = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate(), 12).getTime();
    const inRange = (r) => {
      const s = parseLocalNoon(r.start_date);
      const e = parseLocalNoon(r.end_date);
      return s && e && t >= s.getTime() && t <= e.getTime(); // inclusive both ends
    };
    for (const r of schedule || []) {
      if (r.type === "call") continue; // call comes from the practice-wide rotation below
      if (!out.block && (r.type === "vacation" || r.type === "no_clinic" || r.type === "or") && inRange(r)) out.block = r;
    }
    for (const r of callSchedule || []) {
      if (!out.call && inRange(r)) out.call = r;
    }
    return out;
  };

  // ── F/U ± 6 days from the VRA calendar (all doctors, Oct 19 2026) ──
  // "14 weeks = 14 weeks ± 6 days": the shared VRA Google calendar (GET
  // /api/schedule) says whether the signed-in doctor has clinic on the target
  // day and, if not, the nearest clinic days within the window. Hub-aware: the
  // VRA hub ignores LEX (LEA) sessions, ±6 days (13-day fetch); the LEA hub
  // counts ONLY LEX sessions, ±7 days (15-day fetch — Mari is at LEA Fridays
  // only). One fetch per target (debounced while typing, cached by from+days,
  // stale replies dropped). Fails silent: no surgeon id, any error/timeout or
  // configured:false → the calculator renders exactly as before. Pure logic:
  // ./lib/fuWindow.js.
  const fuHub = isLeaPath() ? "lea" : "vra";
  const fuDoctor = surgeon && surgeon.id ? String(surgeon.id).toUpperCase() : "";
  const fuTargetYmd = fuTargetYmdOf(fuWeeks);
  // Fetch + today's-site preference + computeFuWindow — shared with the
  // homepage Call Board (./FuSuggestions.jsx).
  const fuWin = useFuWindow({
    doctor: fuDoctor,
    targetYmd: fuTargetYmd,
    hub: fuHub,
    isBlocked: (d) => !!scheduleHit(d).block, // MR's OR / no_clinic / vacation rows; empty for others
  });
  // First calendar reason (closed / vacation / no clinic) for a non-clinic target.
  const fuCalReason = fuCalReasonOf(fuWin);

  const injCalc = (() => {
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    let weeksSince = null;
    let daysSince = null;
    let nextDate = null;

    if (lastInjDate) {
      const last = new Date(lastInjDate + "T12:00:00");
      if (!isNaN(last)) {
        const diffMs = today - last;
        weeksSince = Math.floor(diffMs / (7 * 24 * 60 * 60 * 1000));
        daysSince = Math.floor(diffMs / (24 * 60 * 60 * 1000));
      }
    }

    if (fuWeeks && parseInt(fuWeeks) > 0) {
      nextDate = new Date(today.getTime() + parseInt(fuWeeks) * 7 * 24 * 60 * 60 * 1000);
    }

    if (weeksSince === null && nextDate === null) return null;
    return {
      weeksSince,
      daysSince,
      nextDate,
      holiday: nextDate ? majorHoliday(nextDate) : null,
      halfDay: nextDate ? halfDayNote(nextDate) : null, // open day, note only
      blackout: nextDate ? injectionBlackout(nextDate) : null,
      sched: nextDate ? scheduleHit(nextDate) : null, // empty for non-MR profiles
    };
  })();

  const formatDate = (d) => {
    if (!d) return "";
    return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`;
  };

  // Examples state
  const [examples, setExamples] = useState(DEFAULT_EXAMPLES);
  const [editingExample, setEditingExample] = useState(null);
  const [showAddExample, setShowAddExample] = useState(false);
  const [newExample, setNewExample] = useState({ label: "", shorthand: "" });

  // Custom instructions (free-form style/formatting rules for Claude)
  const [customInstructions, setCustomInstructions] = useState("");

  // ── Injection-day visit code (Nov 5 2026, owner decisions D13; server OWN-RULE-043) ──
  // E/M (99214-25) or the eye code (92014-25) on injection days. injDefault = the doctor's
  // own saved default (surgeon_profiles.billing_preferences via /api/user-data — never
  // inherited from MR); injFamily = the toggle on the Input tab; injTapped = she tapped it
  // for THIS note (a tap beats the server's Medicare 2027 suggestion; a typed word in the
  // dictation beats both). injRef lets a one-tap switch regenerate with the new choice.
  const [injDefault, setInjDefault] = useState("em");
  const [injFamily, setInjFamily] = useState("em");
  const [injTapped, setInjTapped] = useState(false);
  const [injSaving, setInjSaving] = useState(""); // "" | "saving" | "saved" | "failed"
  // injDefault may be "auto" (label "Auto"; Nov 5 2026): the server resolves E/M or eye per note;
  // an untapped toggle then sends { family: "auto", source: "default" }.
  const [secondDxText, setSecondDxText] = useState(""); // the "add a diagnosis" box (injection days: comp exam with one diagnosis, or E/M with no separate problem — Dec 1 2026)
  const injRef = useRef({ family: "em", tapped: false });
  // "December visit?" (Nov 21 2026, OWN-RULE-054): true after the doctor taps "Switch to 2026 codes"
  // on this note — every regenerate of the same note sends december_visit: true. New note clears it.
  const decRef = useRef(false);
  injRef.current = { family: injFamily, tapped: injTapped };
  // ── G2211 / B1 switch (Nov 5 2026, owner; server lib/g2211-choice.js) ──
  // lgDefault = the doctor's saved default (by_plan | always | never; billing_preferences
  // longitudinal_code); lgChoice / lgTapped = the Input-tab toggle for THIS note (neither
  // button lit until tapped). A typed "no G2211" / "add B1" in the dictation beats both.
  const [lgDefault, setLgDefault] = useState("by_plan");
  const [lgChoice, setLgChoice] = useState(null);
  const [lgTapped, setLgTapped] = useState(false);
  const [lgSaving, setLgSaving] = useState(""); // "" | "saving" | "saved" | "failed"
  const lgRef = useRef({ choice: null, tapped: false, def: "by_plan" });
  lgRef.current = { choice: lgChoice, tapped: lgTapped, def: lgDefault };

  // Expansion rules state
  const [inlineRules, setInlineRules] = useState(DEFAULT_INLINE_RULES);
  const [planRules, setPlanRules] = useState(DEFAULT_PLAN_RULES);
  const [editingRule, setEditingRule] = useState(null);
  const [showAddRule, setShowAddRule] = useState(false);
  const [newRule, setNewRule] = useState({ trigger: "", expansion: "", type: "inline" });

  // ── Load persistent data on mount ─────────────────────────────────
  // saveMode: "ok" = loaded, changes are saved to this doctor's settings;
  // "signin" = view-only (sign in with your PIN to save); "failed" = could not
  // load, so nothing is saved (avoids overwriting saved settings with defaults).
  const [saveMode, setSaveMode] = useState("pending");
  const savedSnapshot = useRef(null); // settings as last loaded/saved
  useEffect(() => {
    async function load() {
      let next = "failed";
      try {
        const res = await fetch(`${API_BASE}/api/user-data`);
        const json = await res.json();
        if (json.success && json.data) {
          if (json.data.examples?.length > 0) setExamples(json.data.examples);
          if (json.data.inlineRules?.length > 0) setInlineRules(json.data.inlineRules);
          if (json.data.planRules?.length > 0) setPlanRules(json.data.planRules);
          if (json.data.customInstructions) setCustomInstructions(json.data.customInstructions);
          // Injection-day visit code default (Nov 5 2026) — the doctor's own; "em" when absent.
          const injPref = normalizeDefault(json.billingPreferences && json.billingPreferences.injectionVisitCode);
          setInjDefault(injPref);
          if (!injRef.current.tapped) setInjFamily(injPref);
          // G2211 / B1 default (Nov 5 2026) — the doctor's own; "by_plan" when absent.
          setLgDefault(normalizeLongDefault(json.billingPreferences && json.billingPreferences.longitudinalCode));
          next = json.readOnly ? "signin" : "ok";
        }
      } catch (e) {
        console.log("Could not load user data, using defaults:", e.message);
      }
      setSaveMode(next);
      setDataLoaded(true);
    }
    load();
  }, []);

  // ── Auto-save when data changes ───────────────────────────────────
  // Only after a successful load, and only once something actually changed
  // (loading alone never saves).
  useEffect(() => {
    if (!dataLoaded || saveMode !== "ok") return;
    const snapshot = JSON.stringify({ examples, inlineRules, planRules, customInstructions });
    if (savedSnapshot.current === null) { savedSnapshot.current = snapshot; return; }
    if (snapshot === savedSnapshot.current) return;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`${API_BASE}/api/user-data`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: snapshot,
        });
        if (res.status === 403) { setSaveMode("signin"); return; }
        const json = await res.json().catch(() => null);
        if (json && json.success) savedSnapshot.current = snapshot;
      } catch { /* offline: the next change retries */ }
    }, 500);
    return () => clearTimeout(timer);
  }, [examples, inlineRules, planRules, customInstructions, dataLoaded, saveMode]);

  // Save the injection-day visit code as this doctor's default (her own row only; the
  // note settings above are not touched — server routes/coverage.js billingPreferences).
  async function saveInjDefault(f) {
    const fam = normalizeDefault(f);
    setInjSaving("saving");
    try {
      const res = await fetch(`${API_BASE}/api/user-data`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ billingPreferences: { injectionVisitCode: fam } }),
      });
      if (res.status === 403) { setInjSaving("failed"); return; }
      const json = await res.json().catch(() => null);
      if (json && json.success) {
        setInjDefault(fam);
        if (!injRef.current.tapped) setInjFamily(fam);
        setInjSaving("saved");
      } else setInjSaving("failed");
    } catch { setInjSaving("failed"); }
  }
  // G2211 / B1 default (by plan | always | never) — her own row, billing_preferences only.
  async function saveLgDefault(v) {
    const def = normalizeLongDefault(v);
    setLgSaving("saving");
    try {
      const res = await fetch(`${API_BASE}/api/user-data`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ billingPreferences: { longitudinalCode: def } }),
      });
      if (res.status === 403) { setLgSaving("failed"); return; }
      const json = await res.json().catch(() => null);
      if (json && json.success) { setLgDefault(def); setLgSaving("saved"); } else setLgSaving("failed");
    } catch { setLgSaving("failed"); }
  }
  // A tap on the G2211 / B1 toggle = this note only (source "toggle").
  function pickLg(choice) {
    const c = choice === "on" ? "on" : "off";
    lgRef.current = { ...lgRef.current, choice: c, tapped: true };
    setLgChoice(c);
    setLgTapped(true);
    setLgSaving("");
  }
  // Output line "Add / Remove G2211 (B1)": edits the note on screen, no regenerate.
  function toggleLongitudinalOnNote() {
    setResult((r) => (r && r.longitudinal ? applyLongitudinalEdit(r, !r.longitudinal.on) : r));
  }
  // Output strip "Switch to 92004" / "Back to 99204" (new patient, observation only): edits the
  // note on screen, no regenerate — CODE, G2211 and the two E/M-only [+] lines (lib/observationSwitch.js).
  function toggleObservationOnNote() {
    setResult((r) => toggleObservationSwitch(r));
  }
  // A tap on the toggle = an explicit choice for this note (source "toggle").
  function pickInjFamily(f) {
    const fam = normalizeFamily(f);
    injRef.current = { family: fam, tapped: true };
    setInjFamily(fam);
    setInjTapped(true);
    setInjSaving("");
  }
  // Output strip "Switch to …": tap + regenerate the same note with the other family.
  function switchInjFamilyAndRegenerate(f) {
    if (loading) return;
    pickInjFamily(f);
    run();
  }
  // Output strip "Switch to 2026 codes" (Nov 21 2026, OWN-RULE-054): this visit was in December 2026 —
  // regenerate the same note with december_visit: true. The injection-day choice is NOT touched
  // (an Auto default must stay Auto, or the toggle would override the switch).
  function switchToDecemberAndRegenerate() {
    if (loading) return;
    decRef.current = true;
    run();
  }
  // Output strip "Add & regenerate" (comp exam with one diagnosis, Nov 5 2026; E/M with no separate problem, Dec 1 2026): the typed diagnosis
  // becomes a new dictation line ("Also: …") and the note is regenerated with the SAME family —
  // sent as a tap, so the eye code stays whatever chose it (default, Auto, suggestion).
  function addSecondDxAndRegenerate() {
    if (loading || !result) return;
    const next = secondDxRegenerate(note, secondDxText, result.visitFamily);
    if (!next) return;
    setNote(next.note);
    setSecondDxText("");
    pickInjFamily(next.family);
    run(undefined, next.note);
  }

  const saveNote = saveMode === "signin"
    ? "Sign in with your PIN to save your settings."
    : saveMode === "failed"
      ? "Settings could not be loaded — changes won't be saved."
      : "";
  const saveNoteEl = saveNote ? <div style={{ fontSize: 12, color: T.muted, margin: "0 0 10px" }}>{saveNote}</div> : null;

  // ── Copy to clipboard ─────────────────────────────────────────────
  const copyNote = useCallback(async () => {
    if (!result?.note) return;
    const clean = copyableNoteText(result.note); // unchanged: "[+] " and "**" removed, nothing else (bold headers are screen-only)
    try {
      await navigator.clipboard.writeText(clean);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = clean;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  }, [result]);

  // ── Copy the generated CC/HPI (Sep 2026, per Mari) ────────────────
  // Separate from copyNote: the HPI is pasted over the intake HPI in NextGen,
  // the A/P goes in the A/P field. Same clipboard + "Copied" feedback pattern.
  const copyHpi = useCallback(async () => {
    if (!result?.hpi) return;
    const clean = result.hpi;
    try {
      await navigator.clipboard.writeText(clean);
      setHpiCopied(true);
      setTimeout(() => setHpiCopied(false), 2000);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = clean;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      setHpiCopied(true);
      setTimeout(() => setHpiCopied(false), 2000);
    }
  }, [result]);

  // ── Example management ────────────────────────────────────────────
  const addExample = () => {
    if (!newExample.label.trim() || !newExample.shorthand.trim()) return;
    const id = "ex_custom_" + Date.now();
    setExamples(prev => [...prev, { id, label: newExample.label.trim(), shorthand: newExample.shorthand.trim(), builtin: false }]);
    setNewExample({ label: "", shorthand: "" });
    setShowAddExample(false);
  };

  const deleteExample = (id) => {
    setExamples(prev => prev.filter(e => e.id !== id));
  };

  const saveEditingExample = () => {
    if (!editingExample) return;
    setExamples(prev => prev.map(e => e.id === editingExample.id ? { ...e, label: editingExample.label, shorthand: editingExample.shorthand } : e));
    setEditingExample(null);
  };

  // ── Rule management ───────────────────────────────────────────────
  const addRule = () => {
    if (!newRule.trigger.trim() || !newRule.expansion.trim()) return;
    const id = "custom_" + Date.now();
    if (newRule.type === "inline") {
      setInlineRules(prev => [...prev, { id, trigger: newRule.trigger.trim(), expansion: newRule.expansion.trim(), type: "inline", builtin: false }]);
    } else {
      setPlanRules(prev => [...prev, { id, triggers: newRule.trigger.trim(), expansion: newRule.expansion.trim(), type: "plan", builtin: false }]);
    }
    setNewRule({ trigger: "", expansion: "", type: "inline" });
    setShowAddRule(false);
  };

  const deleteRule = (id, type) => {
    if (type === "inline") setInlineRules(prev => prev.filter(r => r.id !== id));
    else setPlanRules(prev => prev.filter(r => r.id !== id));
  };

  const saveEditingRule = () => {
    if (!editingRule) return;
    if (editingRule.type === "inline") {
      setInlineRules(prev => prev.map(r => r.id === editingRule.id ? { ...r, trigger: editingRule.trigger, expansion: editingRule.expansion } : r));
    } else {
      setPlanRules(prev => prev.map(r => r.id === editingRule.id ? { ...r, triggers: editingRule.triggers, expansion: editingRule.expansion } : r));
    }
    setEditingRule(null);
  };


  // ── Run ───────────────────────────────────────────────────────────
  // Optional editInstruction: a dictated spoken edit to apply during regeneration
  // (guard against React passing the click event when used as onClick={run}).
  // Optional dictationOverride: the dictation to send instead of the textarea state (the
  // "Add & regenerate" path has just appended a line that state has not caught up with).
  async function run(editInstruction, dictationOverride) {
    const edit = typeof editInstruction === "string" ? editInstruction.trim() : "";
    const note = typeof dictationOverride === "string" ? dictationOverride : noteState;
    if (!note.trim()) return;
    sendPendingFlag(); // typed flag for the note being replaced goes out first (not awaited)
    // Dec 2026: a failed Generate puts the previous note back (with the error above it);
    // only a success replaces it. The screen while loading is unchanged.
    const prevResult = result, prevAdded = advisorAdded;
    setLoading(true); setError(""); setResult(null); setAdvisorAdded(new Set()); setStaleResult(false);
    setFlagOpen(false); setFlagReason("");
    try {
      // System prompt now lives server-side (server/prompts/note-generator-prompt.js, July 2026).
      // The server builds it from mode + examples + customInstructions sent below.
      const timeNote = timeSpent.trim() ? `\n\nTIME SPENT WITH PATIENT: ${timeSpent.trim()} minutes (use for time-based coding if it supports a higher E/M level than MDM alone)` : "";
      const globalContext = calcGlobalPeriodContext(note);
      const globalNote = globalContext ? `\n\n${globalContext}` : "";
      const plaquenilNote = calcPlaquenilDose(note);
      const editNote = edit ? `\n\nDICTATED EDIT INSTRUCTION — the physician spoke this change; apply it to the note content before finalizing (it is an instruction, not note text): ${edit}` : "";
      const userMessage = mode === "generate"
        ? `Expand this shorthand into a formatted A/P note with billing language:\n\n${note}${timeNote}${globalNote}${plaquenilNote}${editNote}`
        : `Optimize this existing A/P note with minimum billing language:\n\n${note}${timeNote}${globalNote}${plaquenilNote}${editNote}`;

      const res = await fetch(`${API_BASE}/api/generate-note`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode,
          examples,
          customInstructions,
          userMessage,
          // Sep 2026, per Mari — optional; when present the server appends
          // HPI_RULES and returns a CC/HPI block plus AUDIT: safety flags.
          ...(intakeText.trim() ? { intakeText: intakeText.trim() } : {}),
          // Sep 28 2026: Sonnet 5.5 (A/B: best coding accuracy — G2211, -24/-79, unknown-drug safety).
          // 8000 because 5.5 bills hidden thinking as output; 3000 truncated complex notes.
          model: "claude-sonnet-5-5",
          max_tokens: 8000,
          // Sep 29 2026: low effort + no up-front thinking — ~3–5 s/note, cheaper than 4.6.
          // Passed the full 16-scenario suite live; the server's -24/-79 guard and the
          // code ladder in the prompt cover what low effort used to miss.
          // Oct 6 2026 (Mari): medium effort — low took the global rules too literally (same-eye complication coded POST-OP).
          effort: "medium",
          thinking: "between_tools",
          // Shadow coder v1: surgeon initials for the PHI-free note ledger.
          surgeon: surgeon?.id || "",
          // Injection-day visit code (Nov 5 2026): the toggle + whether it was tapped for
          // this note. The server applies it only on an injection day (67028 billed).
          injectionCode: injectionCodeRequest(injRef.current.family, injRef.current.tapped),
          // G2211 / B1 (Nov 5 2026): the toggle if tapped for this note, else the doctor's default.
          longitudinal: longitudinalRequest(lgRef.current.choice, lgRef.current.tapped, lgRef.current.def),
          // "December visit?" (Nov 21 2026): only after the tap, for this note (server honors it Jan 1-15 2027).
          ...decemberRequest(decRef.current),
        }),
      });
      const data = await readHubJson(res); // non-2xx → plain wording below (Dec 2026)
      if (data.error) throw new Error(data.error.message || data.error);
      const text = (data.content || []).map(b => b.text || "").join("");
      if (!text.includes("---CODE---")) throw new Error("Unexpected response format. First 300 chars: " + text.substring(0, 300));
      const parsed = parseResponse(text);
      parsed.safetyFlags = Array.isArray(data.safetyFlags) ? data.safetyFlags : [];
      parsed.hpi = data.hpi || null; // Sep 2026, per Mari — only present when intakeText was sent
      parsed.coverage = Array.isArray(data.coverage) ? data.coverage : null; // Oct 2026 — structured coverage (older servers omit it)
      // R5 (Dec 2026): the coverage lookup failed — say so instead of showing nothing (no card used to
      // look like "no coverage issue"). Hub-only, never copied. Older servers omit it.
      parsed.coverageUnavailable = data.coverageUnavailable && typeof data.coverageUnavailable.text === "string" ? data.coverageUnavailable.text : null;
      parsed.noteId = typeof data.noteId === "string" ? data.noteId : null; // Oct 2026 — shadow coder ledger id (older servers omit it)
      parsed.flagged = !!data.flagged; // true when the dictation carried a "flag: …" line
      // Nov 5 2026 — injection days only: which visit-code family was used and why, the hub-only
      // reminder (never copied: copyNote copies result.note only). Older servers omit it.
      parsed.visitFamily = data.visitFamily && typeof data.visitFamily === "object" ? data.visitFamily : null;
      // Nov 5 2026 — every final 92014 / 92004 note: the hub-only comp-exam reminder (never copied).
      parsed.compExamReminder = typeof data.compExamReminder === "string" && data.compExamReminder ? data.compExamReminder : null;
      // Nov 6 2026 — Vabysmo on traditional Medicare / no insurance (server OWN-RULE-050): the hub-only
      // Wellpoint audit reminder (never copied: it is not part of result.note). Older servers omit it.
      parsed.wellpointReminder = parseWellpointReminder(data);
      // Nov 5 2026 — G2211 / B1: on or off and why, the sentence for the one-tap Add (hub only). Older servers omit it.
      parsed.longitudinal = data.longitudinal && typeof data.longitudinal === "object" ? data.longitudinal : null;
      // Nov 5 2026 — new patient, observation only, billed 99204: the server keeps 99204 and offers
      // 92004 (hub only; the switch is an instant edit below). Older servers omit it.
      parsed.observationSwitch = normalizeObservationSwitch(data.observationSwitch);
      // Nov 21 2026 — Jan 1-15 2027: the "December visit?" reminder and the answer to a tap (hub only,
      // never copied). A refused tap (outside the window) stops sending the flag. Older servers omit both.
      parsed.decemberVisit = parseDecemberVisit(data);
      parsed.decemberSwitch = parseDecemberSwitch(data);
      decRef.current = decemberFlagAfter(decRef.current, parsed.decemberSwitch);
      setSecondDxText("");
      setResult(parsed);
      generatedFromRef.current = note; // this dictation has produced a note (no leave warning)
      setDraftNotice("");
      setTab("output");
      if (edit) setPendingEdit(""); // spoken edit applied — clear the banner

      // Use deterministic ICD-10 codes from server (dictionary lookup, no Haiku)
      if (data.icd10Codes && data.icd10Codes.length > 0) {
        setIcd10Codes(data.icd10Codes);
      } else {
        setIcd10Codes([]);
      }
    } catch (e) {
      // Plain wording for timeouts / network / 429 / 5xx (lib/netGuard.js); other errors as before.
      setError(hubErrorText(e, e && e.name === "SyntaxError" ? NET_MSG.server
        : e && e.status ? "The hub could not make this note. Your dictation is still here — try again."
        : (e && e.message) || String(e)));
      if (prevResult) { setResult((r) => r || prevResult); setAdvisorAdded(prevAdded); setStaleResult(true); }
    } finally {
      setLoading(false);
    }
  }
  // ── Flag for review (shadow coder v1, Oct 2026) ── codes/modifiers only, no PHI.
  // Oct 21 2026: delivery lives in src/lib/noteFlag.js (one auto-retry on a network
  // failure, none on a 4xx/5xx). Every failure lands in flagFails and stays visible.
  resultNoteIdRef.current = result?.noteId || null;
  pendingFlagRef.current = pendingFlagToSend({
    noteId: result?.noteId, flagOpen, flagReason, flagged: !!result?.flagged,
    sending: !!(result?.noteId && flagInFlightRef.current.has(result.noteId)),
  });

  async function deliverFlag(noteId, reason) {
    flagInFlightRef.current.add(noteId);
    const out = await sendNoteFlag({ noteId, reason }, { url: `${API_BASE}/api/note-flag` });
    flagInFlightRef.current.delete(noteId);
    if (out.ok) {
      setFlagFails((l) => removeFlagFailure(l, noteId));
      setResult((r) => (r && r.noteId === noteId ? { ...r, flagged: true } : r));
      if (resultNoteIdRef.current !== noteId) { // a note that is no longer on screen
        setFlagNotice(true);
        clearTimeout(flagNoticeTimer.current);
        flagNoticeTimer.current = setTimeout(() => setFlagNotice(false), 5000);
      }
    } else {
      setFlagFails((l) => upsertFlagFailure(l, { noteId, reason, message: flagErrorText(out) }));
    }
    return out;
  }

  async function sendFlag() {
    if (!result?.noteId || flagSending) return;
    const { noteId, reason } = flagPayload(result.noteId, flagReason);
    setFlagSending(true);
    await deliverFlag(noteId, reason);
    setFlagSending(false);
    // Success → the chip shows. Failure → the red banner keeps the reason, with Try again.
    if (resultNoteIdRef.current === noteId) { setFlagOpen(false); setFlagReason(""); }
  }

  // Before anything replaces the note on screen: an open flag box with typed text is
  // sent for THAT note (same request as Send). Fire and continue — never blocks.
  function sendPendingFlag() {
    const p = pendingFlagRef.current;
    if (p) deliverFlag(p.noteId, p.reason);
  }

  function retryFlag(f) {
    if (f.sending || flagInFlightRef.current.has(f.noteId)) return;
    setFlagFails((l) => markFlagFailureSending(l, f.noteId, true));
    deliverFlag(f.noteId, f.reason);
  }

  // "← New note" (desktop header and phone footer).
  function newNote() {
    sendPendingFlag();
    setFlagOpen(false); setFlagReason("");
    // A toggle tap is for one note: the next patient starts from the doctor's default.
    injRef.current = { family: injDefault, tapped: false };
    setInjTapped(false); setInjFamily(injDefault); setInjSaving("");
    lgRef.current = { choice: null, tapped: false, def: lgDefault };
    setLgTapped(false); setLgChoice(null); setLgSaving("");
    decRef.current = false; // the December switch is for one note
    setTab("input"); setResult(null); setAdvisorAdded(new Set()); setStaleResult(false);
    // Dec 2026: the next patient — forget the tab's saved dictation and any kept recording.
    dictationDraft().clear(); draftArmedRef.current = false; setDraftNotice("");
    failedAudioRef.current = null; setTranscribeFail(null);
  }

  // Leaving the page (Back to hub/doctors, phone tab bar) unmounts this screen:
  // a typed flag still goes out. Nothing can be shown afterwards, so this is best effort.
  useEffect(() => () => {
    clearTimeout(flagNoticeTimer.current);
    const p = pendingFlagRef.current;
    if (p) sendNoteFlag(p, { url: `${API_BASE}/api/note-flag` });
  }, []);

  runRef.current = run; // lets the dictation pipeline auto-trigger a regenerate with a spoken edit

  // ── Unsent dictation: keep it in this tab, warn before leaving (Dec 2026) ──
  // sessionStorage only (one key, lib/dictationDraft.js), debounced 1 s, plus a last
  // save on pagehide. Input boxes only — never the generated note, cards or audio.
  const draftRef = useRef(null);
  draftRef.current = { note, intake: intakeText, mode };
  const draftSid = surgeon && surgeon.id;
  const draftFirstRun = useRef(true);
  useEffect(() => {
    if (draftFirstRun.current) { draftFirstRun.current = false; mountedThisLoad = true; return undefined; }
    draftArmedRef.current = true;
    const t = setTimeout(() => dictationDraft().save(draftSid, draftRef.current), 1000);
    return () => clearTimeout(t);
  }, [note, intakeText, mode, draftSid]);
  unsentRef.current = hasUnsentDictation({ note, generatedFrom: generatedFromRef.current, recording: isRecording, transcribing: isTranscribing });
  useEffect(() => {
    const onLeave = () => { if (draftArmedRef.current) dictationDraft().save(draftSid, draftRef.current); };
    const onBeforeUnload = (e) => {
      onLeave();
      if (!unsentRef.current) return undefined;
      e.preventDefault();
      e.returnValue = ""; // the browser shows its own "Leave site?" prompt
      return "";
    };
    window.addEventListener("pagehide", onLeave);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("pagehide", onLeave);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [draftSid]);

  // ── Generate click: deterministic pre-flight before any network call ──
  // Generate mode only (optimize gets pasted full notes; PBM never calls the AI).
  // Synchronous regex on text already in memory — no added latency.
  function handleGenerate() {
    if (mode === "generate" && !pendingUnknown) {
      const unknown = findUnknownDrugTokens(note);
      if (unknown.length > 0) {
        setPendingUnknown(unknown[0]); // ask first — do NOT call the API
        return;
      }
    }
    setPendingUnknown(null); // "Generate anyway" (or nothing to warn about)
    run();
  }
  // Any edit to the input — or a mode switch — invalidates the warning.
  useEffect(() => { setPendingUnknown(null); }, [note, mode]);

  // ── Render note with [+] badges ───────────────────────────────────
  function renderBold(segment, segKey) {
    // Split on **bold** patterns and render as <strong>; a stray unpaired "**" is dropped on
    // screen (Copy note removes every "**" too).
    const parts = segment.split(/\*\*(.+?)\*\*/g);
    return parts.map((p, j) =>
      j % 2 === 1
        ? <strong key={`${segKey}-b${j}`}>{p}</strong>
        : <span key={`${segKey}-t${j}`}>{p.replace(/\*\*/g, "")}</span>
    );
  }

  function renderInline(line, key) {
    return line.split("[+]").map((part, i) => (
      <span key={`${key}-${i}`}>
        {i > 0 && <span style={{ background: T.goldSoft, color: T.ink, fontWeight: 600, fontSize: "0.72em", padding: "0 4px", borderRadius: 3, marginRight: 3, verticalAlign: "1px" }}>+</span>}
        {renderBold(part, `${key}-${i}`)}
      </span>
    ));
  }

  // Oct 2026 (owner, Oct 12): numbered diagnosis headers ("1. AMD", "2) ERM OS") render bold
  // on SCREEN only (desktop and phone). Display-only — result.note and every copy path
  // (Copy note, phone footer copy, Copy codes) are byte-identical to before.
  function renderNote(text) {
    if (!text) return null;
    return noteDisplayLines(text).map((l, i) => (
      <span key={i}>
        {i > 0 && "\n"}
        {l.header
          ? <strong style={{ fontWeight: 700, color: T.ink }}>{renderInline(l.text, i)}</strong>
          : flashLine && l.text.trim() === flashLine.trim()
            ? <span style={{ background: T.goldSoft, transition: "background 0.6s" }}>{renderInline(l.text, i)}</span>
            : renderInline(l.text, i)}
      </span>
    ));
  }

  // ── Advisor strip actions (Oct 29 2026) ───────────────────────────────
  // "+ Add" puts the line at the end of the Plan (before the trailing MDM/G2211
  // sentences, above any coverage block). Nothing is added unless clicked.
  function addAdvisorLine(line) {
    if (!result?.note) return;
    const ins = insertPlanLine(result.note, line.text);
    if (ins.added) {
      setResult((r) => (r ? { ...r, note: ins.text } : r));
      setFlashLine(ins.line);
      setTimeout(() => setFlashLine(""), 1800);
    }
    setAdvisorAdded((prev) => new Set(prev).add(line.id));
  }
  async function printIrdPamphlet(lang) {
    const h = HANDOUTS.find((x) => x.id === "cond-ird-genetic-testing");
    if (!h) return;
    try {
      const res = await fetch(`${API_BASE}/api/education-pdf`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ handouts: [{ title: h.title[lang] || h.title.en, content: h.content[lang] || h.content.en }], lang }),
      });
      if (!res.ok) throw new Error("PDF generation failed");
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = "Genetic_Testing_IRD.pdf";
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      console.error("Pamphlet download error:", e && e.name);
      if (e && e.hubKind) throw new Error(hubErrorText(e)); // Dec 2026: plain wording for timeout / network
      throw e; // the strip shows the error next to the button
    }
  }

  // ── [DOCUMENT: …] highlighting for the CC/HPI card (Sep 2026, per Mari) ──
  // The HPI generator never invents a symptom: anything it could not source from
  // the intake text comes back as a placeholder. Amber so it can't be pasted past.
  function renderHpi(text) {
    if (!text) return null;
    return String(text).split(/(\[DOCUMENT:[^\]]*\])/g).map((p, i) =>
      /^\[DOCUMENT:/.test(p)
        ? <span key={i} style={{ background: T.amberSoft, color: T.amber, border: `1px solid ${S.amber}`, borderRadius: 4, padding: "0 4px", fontWeight: 700 }}>{p}</span>
        : <span key={i}>{p}</span>
    );
  }

  // ── Coverage reference display (Phase 2 redesign, display only) ──────
  // The server (routes/notes.js renderCoverageBlock / renderBiosimilarBlock /
  // renderAmbiguousInsuranceBlock) appends each coverage block to the END of the
  // note text, fenced by a line of "=" characters (Oct 20 2026: plain ASCII, so it
  // pastes into NextGen; older servers used "─"). Here we only split it out to
  // render as a card; result.note itself (and copyNote) are untouched. If the
  // fence isn't found, the whole note renders exactly as before.
  function splitCoverage(text) {
    if (!text) return { body: text, blocks: [] };
    const rx = new RegExp(COVERAGE_FENCE_RX.source, "g");   // src/lib/coverageCard.js — same fence the copy fold uses
    const blocks = [];
    const body = text.replace(rx, (_, inner) => { blocks.push(inner); return ""; });
    if (blocks.length === 0) return { body: text, blocks: [] };
    return { body: body.replace(/\s+$/, ""), blocks };
  }

  // Status words: Oct 20 2026 server text ("APPROVED - …", "VERIFY FIRST - …", "PARTIAL COVERAGE - …",
  // "NOT COVERED - …") and the older color words (GREEN / YELLOW / ORANGE / RED).
  const statusTone = (v) => /\b(GREEN|APPROVED)\b/i.test(v) ? "green" : /\b(ORANGE|PARTIAL)\b/i.test(v) ? "orange"
    : /\b(YELLOW|VERIFY|NO DATA)\b/i.test(v) ? "amber" : /\b(RED|NOT COVERED)\b/i.test(v) ? "red" : "muted";

  function renderCoverageCard(block, key) {
    const lines = String(block).split("\n").map(l => l.trim()).filter(Boolean);
    let meta = "";
    const rows = [];   // [label, value]
    const plain = [];  // lines that aren't "Label: value"
    for (const line of lines) {
      const head = line.match(/^(?:📋\s*)?COVERAGE REFERENCE\s*[—-]\s*(.*)$/);
      if (head) { meta = head[1]; continue; }
      const kv = line.match(/^(?:⚡\s*)?([A-Z][A-Za-z ]{1,24}):\s+(.*)$/);
      if (kv) rows.push([kv[1], kv[2]]);
      else plain.push(line.replace(/^(?:ℹ️|Info:)\s*/, ""));
    }
    return (
      <div key={key} style={{ background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.rLg, marginTop: 12 }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap", padding: "10px 16px", borderBottom: `1px solid ${T.line}` }}>
          <div style={{ fontSize: 14, color: T.accent, fontWeight: 600 }}>Coverage check</div>
          {/* Oct 19 2026 (Mari): the coverage text is part of result.note, so Copy note carries it into NextGen/Epic — say so on screen. */}
          <div style={{ fontSize: 11.5, color: T.muted, fontStyle: "italic" }}>Included when you copy the note</div>
          {meta && <div style={{ fontSize: 12, color: T.muted, minWidth: 0 }}>{meta}</div>}
        </div>
        <div style={{ padding: "12px 16px", display: "grid", gridTemplateColumns: "max-content 1fr", gap: "8px 16px", alignItems: "baseline" }}>
          {rows.map(([k, v], i) => {
            const label = <div key={`k${i}`} style={{ fontSize: 12.5, color: T.muted, whiteSpace: "nowrap" }}>{k}</div>;
            let value;
            if (/^status$/i.test(k)) {
              const word = v.replace(/^[^A-Za-z]+/, "");
              value = <span style={chip(statusTone(word), { fontSize: 12, padding: "2px 10px" })}>{word}</span>;
            } else if (/^requirements$/i.test(k)) {
              const items = v.split(/,\s+(?=[A-Z])/);
              value = (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {items.map((it, j) => (
                    <span key={j} style={chip(reqTagClass(it) === "pa-no" ? "green" : "accent", { fontSize: 12, padding: "2px 10px", borderRadius: T.r })}>{it}</span>
                  ))}
                </div>
              );
            } else {
              value = <span style={{ color: /billing alert/i.test(k) ? T.amber : T.ink, fontWeight: /billing alert/i.test(k) ? 500 : 400 }}><PhoneText text={v} fax={/fax/i.test(k)} /></span>;
            }
            return [label, <div key={`v${i}`} style={{ fontSize: 13.5, lineHeight: 1.5, minWidth: 0 }}>{value}</div>];
          })}
          {plain.map((l, i) => (
            <div key={`p${i}`} style={{ gridColumn: "1 / -1", fontSize: 13, color: T.ink2, lineHeight: 1.5 }}><PhoneText text={l} /></div>
          ))}
        </div>
      </div>
    );
  }

  // ── Structured coverage card — src/CoverageCard.jsx (Oct 20 2026, owner decision A):
  // Retina-Rx's result card look, one card per entry of the server's data.coverage
  // array (routes/notes.js ruleCard / dual cards / biosimilar / ambiguous / invalid).
  // When result.coverage is absent (older server) the text parser above is used instead.

  // Code chip in the note's codes strip (mockup .code)
  const codeChip = (extra = {}) => ({
    display: "inline-flex", alignItems: "center", gap: 7, minHeight: 28, padding: "3px 10px",
    borderRadius: T.r, background: T.surface, border: `1px solid ${T.line}`, fontSize: 12.5,
    fontFamily: T.sans, boxSizing: "border-box", ...extra,
  });

  const getCodeStyle = (code) => {
    const base = (code || "").replace(/[-+\s].*/g, "").trim();
    if (base === "99215" || base === "99205") return { bg: T.greenSoft, color: T.green, border: T.green };
    if (base === "99214" || base === "99204") return { bg: T.accentSoft, color: T.accent, border: T.accent };
    if (base === "99213" || base === "99203") return { bg: T.paper, color: T.muted, border: T.lineStrong };
    if (base === "92014" || base === "92004") return { bg: T.accentSoft, color: T.accent, border: T.accent };
    return { bg: T.paper, color: T.muted, border: T.lineStrong };
  };

  const cc = result ? getCodeStyle(result.code) : {};

  const inputStyle = (extra = {}) => ({
    background: S.bg, border: `1px solid ${S.border}`, borderRadius: 6,
    padding: "7px 10px", color: S.text, fontFamily: S.font, fontSize: "0.82rem",
    width: "100%", boxSizing: "border-box", ...extra,
  });

  const btnStyle = (bg, color, extra = {}) => ({
    background: bg, color, border: "none", borderRadius: 6,
    padding: "6px 14px", fontSize: "0.78rem", fontFamily: S.font,
    fontWeight: 600, cursor: "pointer", ...extra,
  });

  // Phone calculator block (one per input group).
  const calcBlock = { display: "flex", flexDirection: "column", gap: 6, background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.rLg, padding: "10px 14px", minWidth: 0 };
  // "Live" badge while a live dictation session streams (Oct 2026; MR's Dictate only).
  const liveBadge = (extra = {}) => (liveState === "connecting" || liveState === "live") ? (
    <span data-testid="live-badge" title={liveState === "live" ? "Live dictation — words appear as you speak" : "Connecting live dictation…"}
      style={{ display: "inline-flex", alignItems: "center", gap: 4, padding: "1px 7px", borderRadius: 999, background: T.greenSoft, color: T.green, fontSize: 11, fontWeight: 700, letterSpacing: 0.3, verticalAlign: "middle", flexShrink: 0, ...extra }}>
      <span style={{ width: 6, height: 6, borderRadius: "50%", background: T.green, opacity: liveState === "live" ? 1 : 0.4 }} />
      Live
    </span>
  ) : null;
  const generateBtn = (extra = {}) => (
    <button onClick={handleGenerate} disabled={loading || !note.trim()} style={btn("primary", {
      background: loading || !note.trim() ? T.accentSoft : pendingUnknown ? T.amber : T.accent,
      borderColor: loading || !note.trim() ? T.line : pendingUnknown ? T.amber : T.accent,
      color: loading || !note.trim() ? T.muted : T.onAccent,
      fontSize: 13.5, cursor: loading || !note.trim() ? "not-allowed" : "pointer",
      ...extra,
    })}>
      {loading ? "Working..." : pendingUnknown ? "Generate anyway →" : mode === "generate" ? "Generate Note →" : "Optimize →"}
    </button>
  );

  const copyPbm = async () => {
    try {
      await navigator.clipboard.writeText(pbmNote);
      setPbmCopied(true);
      setTimeout(() => setPbmCopied(false), 2000);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = pbmNote;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      setPbmCopied(true);
      setTimeout(() => setPbmCopied(false), 2000);
    }
  };
  // Phone Output: back + Copy in a footer that sticks just above the hub tab bar.
  const phoneFooter = (onBackClick, backLabel, onCopy, isCopied) => (
    <div style={{ position: "sticky", bottom: `calc(${TABBAR_H + 1}px + env(safe-area-inset-bottom, 0px))`, zIndex: 5, display: "flex", gap: 8, padding: "8px 0", marginTop: 8, background: S.bg }}>
      <button onClick={onBackClick} style={btnSm("secondary", { height: 44, padding: "0 14px", fontSize: 14, flexShrink: 0 })}>&#8592; {backLabel}</button>
      <button onClick={onCopy} style={btnSm("primary", { height: 44, padding: "0 14px", fontSize: 15, flex: 1, justifyContent: "center", ...(isCopied ? { background: T.green, borderColor: T.green } : {}) })}>
        <CopyIcon />{isCopied ? "Copied!" : "Copy note"}
      </button>
    </div>
  );

  // ── Flag for review (shadow coder v1, Oct 2026) ── lives in the note header row,
  // left of "← New note" (phone: slim row at the top of the note card). Sends the
  // note id to the weekly-review ledger; callers hide it when no noteId was sent.
  const phoneBtn = phone ? { height: 44, padding: "0 14px", fontSize: 14 } : {};
  const flagTrigger = () => (
    result?.flagged ? (
      <span style={chip("amber")}>Flagged for weekly review</span>
    ) : (
      <button onClick={() => setFlagOpen(true)} disabled={flagOpen} style={btnSm("secondary", phoneBtn)}>Flag for review</button>
    )
  );
  const flagForm = () => (
    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", padding: phone ? "8px 14px" : "8px 12px 8px 16px", borderBottom: `1px solid ${T.line}`, background: T.paper, fontSize: 13 }}>
      <input
        value={flagReason}
        onChange={(e) => setFlagReason(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") sendFlag(); if (e.key === "Escape") setFlagOpen(false); }}
        maxLength={140}
        placeholder="What's off? Codes/modifiers only — no patient names"
        autoFocus
        style={input({ flex: 1, minWidth: 200 })}
      />
      <button onClick={sendFlag} disabled={flagSending} style={btnSm("secondary", phoneBtn)}>{flagSending ? "Sending…" : "Send"}</button>
      <button onClick={() => setFlagOpen(false)} style={btnSm("ghost", phoneBtn)}>Cancel</button>
    </div>
  );
  // Oct 21 2026: a flag that did not save. Same red as the Input tab's error box.
  // In the note card for the note on screen; at the top of the page for an older note.
  const flagFailBanner = (f, inCard) => (
    <div key={f.noteId} role="alert" data-flag-fail={f.noteId} style={{
      display: "flex", gap: 10, alignItems: "flex-start", color: T.red, fontSize: 13.5, lineHeight: 1.5,
      background: T.redSoft, padding: phone ? "10px 14px" : "10px 16px", boxSizing: "border-box", minWidth: 0,
      ...(inCard ? { borderBottom: `1px solid ${T.redLine}` } : { border: `1px solid ${T.redLine}`, borderRadius: T.r, marginBottom: 12 }),
    }}>
      <span style={{ marginTop: 2, flexShrink: 0 }}><AlertIcon /></span>
      <div style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
        <b style={{ fontWeight: 600, display: "block" }}>{inCard ? "Flag not sent for this note" : "Flag not sent for the previous note"}</b>
        <div style={{ color: T.ink2 }}>{f.message}</div>
        {f.reason && <div style={{ color: T.ink2 }}>Reason: &ldquo;{f.reason}&rdquo;</div>}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
          <button onClick={() => retryFlag(f)} disabled={f.sending} style={btnSm("secondary", { borderColor: T.redLine, color: T.red, ...phoneBtn })}>{f.sending ? "Sending…" : "Try again"}</button>
          <button onClick={() => setFlagFails((l) => removeFlagFailure(l, f.noteId))} style={btnSm("ghost", phoneBtn)}>Dismiss</button>
        </div>
      </div>
    </div>
  );
  const otherFlagFails = flagFails.filter((f) => f.noteId !== result?.noteId);
  const currentFlagFails = flagFails.filter((f) => f.noteId === result?.noteId);

  return (
    <div style={{ minHeight: "100vh", background: S.bg, color: S.text, fontFamily: S.font }}>

      <style>{RESPONSIVE_CSS}</style>
      {/* Header (phone: the shell has the bar; "Doctors" goes back to the picker) */}
      {phone ? (
        // Phone (Oct 2026): no title row — one slim 34px row with a small
        // "‹ Doctors" text button and the surgeon pill.
        <div style={{ display: "flex", alignItems: "center", gap: 8, height: 34, padding: "0 16px 0 8px", background: T.surface, borderBottom: `1px solid ${T.line}`, fontFamily: T.sans }}>
          {onBack && (
            <button onClick={onBack} style={{ display: "inline-flex", alignItems: "center", gap: 2, height: 34, padding: "0 8px", background: "none", border: "none", color: T.accent, fontFamily: T.sans, fontSize: 14, cursor: "pointer" }}>
              <BackIcon />Doctors
            </button>
          )}
          <div style={{ flex: 1 }} />
          {surgeon && <span style={{ background: doctorColor(surgeon.name).soft, color: doctorColor(surgeon.name).fg, borderRadius: 999, padding: "2px 10px", fontSize: 12.5, fontWeight: 600, flexShrink: 0 }}>{surgeon.name}</span>}
        </div>
      ) : (
      <header className="vra-bar" style={appBar}>
        {onBack && (
          <button onClick={onBack} style={{ display: "inline-flex", alignItems: "center", gap: 6, background: "none", border: `1px solid ${T.line}`, borderRadius: T.r, color: T.ink2, padding: "6px 10px 6px 6px", cursor: "pointer", fontFamily: T.sans, fontSize: 13, flexShrink: 0 }}>
            <BackIcon />Hub
          </button>
        )}
        <img className="vra-bar-hide" src={logo} alt="Vitreo-Retinal Associates" style={{ height: 48, width: "auto", display: "block", flexShrink: 0 }} />
        <span className="vra-bar-hide" style={{ width: 1, height: 22, background: T.line, flexShrink: 0 }} />
        <div style={{ fontSize: 15, fontWeight: 600, color: T.ink, fontFamily: T.sans, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 }}>Clinic Note Generator</div>
        <div style={{ flex: 1 }} />
        {surgeon && (
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: T.ink2, fontFamily: T.sans, whiteSpace: "nowrap" }}>
            <span style={avatar(26)}>{surgeon.name}</span>
            {surgeon.surname ? `Dr. ${surgeon.surname}` : surgeon.name}
          </div>
        )}
      </header>
      )}

      {/* Tabs */}
      {/* Phone: one chip row with just the four phone tabs — fits at 390px, no scroll, no fade. */}
      <nav style={{ background: phone ? T.paper : T.surface, borderBottom: phone ? "none" : `1px solid ${T.line}` }}>
        <div className={phone ? "vra-chiprow" : "vra-wrap"} style={phone
          ? { display: "flex", gap: 6, flexWrap: "nowrap", overflowX: "auto", padding: "10px 16px 2px", scrollbarWidth: "none" }
          : { maxWidth: 880, margin: "0 auto", padding: "0 24px", display: "flex", gap: 2, flexWrap: "wrap" }}>
        {[
          ["input", "Input"],
          ["output", "Output"],
          ["examples", "Examples"],
          ["rules", "Rules"],
          ["instructions", "Instructions"],
          ["coding", "Coding"],
          ["rates", "Rates"],
          ["inject", "Can we inject?"],
          ["education", "Patient ed"],
          ["drops", "Drops"],
          ["evidence", "Evidence"],
          ...(surgeon && surgeon.hasRobocall ? [["robocall", "Robocall"]] : []),
        ].filter(([id]) => !phone || PHONE_TABS.includes(id)).map(([id, label]) => (
          <button key={id} onClick={() => setTab(id)} aria-current={tab === id ? "page" : undefined} style={phone ? {
            flexShrink: 0, height: 34, padding: "0 14px", borderRadius: 999, whiteSpace: "nowrap", cursor: "pointer",
            border: `1px solid ${tab === id ? T.accent : T.line}`, background: tab === id ? T.accent : T.surface,
            color: tab === id ? T.onAccent : T.ink2, fontFamily: T.sans, fontSize: 14, fontWeight: tab === id ? 600 : 400,
          } : {
            padding: "11px 10px 9px", background: "none", border: "none", marginBottom: -1,
            borderBottom: tab === id ? `2px solid ${T.accent}` : "2px solid transparent",
            color: tab === id ? T.accentInk : T.muted,
            fontFamily: T.sans, fontSize: 13, cursor: "pointer", fontWeight: tab === id ? 500 : 400,
            whiteSpace: "nowrap",
          }}>
            {label}
          </button>
        ))}
        </div>
      </nav>

      {/* Injection / F/U Calculator — always visible.
          Two columns. Each result sits UNDER the input it comes from; the next-appt notes stack under the date, one per line. */}
      {/* Phone: no outer card — a section label and the two groups as stacked blocks
          (.vra-calc already stacks them under 720px). Inputs are 16px so iOS
          does not zoom on focus.
          Hidden on phones (Oct 2026): state and logic stay, the strip just isn't rendered. */}
      {!phone && <div className="vra-wrap" style={{ padding: phone ? "14px 16px 0" : "18px 24px 0", maxWidth: 880, margin: "0 auto", boxSizing: "border-box" }}>
        <div className="vra-calc" style={phone
          ? { display: "flex", flexDirection: "column", gap: 8, alignItems: "stretch", fontSize: 14, fontFamily: T.sans }
          : { display: "flex", gap: "12px 20px", alignItems: "flex-start", background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.rLg, padding: "12px 16px", fontSize: 13, fontFamily: T.sans }}>
          <span style={phone
            ? { fontSize: 12, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: T.muted }
            : { fontSize: 13, fontWeight: 600, color: T.ink, whiteSpace: "nowrap", lineHeight: "30px" }}>Injection & F/U Calculator</span>
          {/* Last injection, with weeks since under it */}
          <div style={phone ? calcBlock : { display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <label style={{ color: T.muted, whiteSpace: "nowrap" }}>Last inj:</label>
              <input
                type="date"
                value={lastInjDate}
                onChange={e => setLastInjDate(e.target.value)}
                style={{ height: phone ? 36 : 30, background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.r, padding: "0 8px", color: T.ink, fontFamily: T.sans, fontSize: phone ? 16 : 13, boxSizing: "border-box", ...(phone ? { flex: 1, minWidth: 0 } : {}) }}
              />
            </div>
            {injCalc && injCalc.weeksSince !== null && (
              <div style={{ whiteSpace: "nowrap" }}>
                <b style={{ fontWeight: 600, color: T.ink }}>{injCalc.weeksSince}w{injCalc.daysSince % 7 > 0 ? ` ${injCalc.daysSince % 7}d` : ""}</b>
                <span style={{ color: T.muted }}> since last inj</span>
              </div>
            )}
          </div>
          <span aria-hidden="true" className="vra-calc-div" style={{ alignSelf: "stretch", width: 1, background: T.line }} />
          {/* F/U weeks, with next appt and its notes under it */}
          <div style={phone ? calcBlock : { display: "flex", flexDirection: "column", gap: 6, flex: "1 1 0", minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <label style={{ color: T.muted, whiteSpace: "nowrap" }}>F/u in:</label>
              <input
                type="number"
                value={fuWeeks}
                onChange={e => setFuWeeks(e.target.value)}
                placeholder="wks"
                inputMode="numeric"
                style={{ height: phone ? 36 : 30, background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.r, padding: "0 8px", color: T.ink, fontFamily: T.sans, fontSize: phone ? 16 : 13, width: phone ? 72 : 60, boxSizing: "border-box" }}
              />
              <span style={{ color: T.muted }}>weeks</span>
            </div>
            {injCalc && injCalc.nextDate && (
              <div>
                <span style={{ color: T.muted }}>Next appt: </span>
                <b style={{ fontWeight: 600, color: injCalc.holiday || (injCalc.sched && injCalc.sched.block) || (fuWin && !fuWin.target.clinic) ? T.amber : T.green }}>{formatDate(injCalc.nextDate)}</b>
                {/* VRA calendar: the doctor's site that day (+ AM/PM for a half day) */}
                {fuWin && fuWin.target.clinic && (
                  <span style={{ color: T.ink2 }}> · <FuSiteNodes segments={fuWin.target.segments} /></span>
                )}
              </div>
            )}
            {/* Half-day clinic: what fills the other half (Mari, Oct 28 2026) */}
            {injCalc && injCalc.nextDate && fuWin && fuWin.target.clinic && fuWin.target.note && (
              <div style={{ color: T.amber, fontSize: 12.5 }}>{fuWin.target.note}</div>
            )}
            {/* Notes about that date — each on its own line */}
            {injCalc && injCalc.nextDate && injCalc.holiday && (
              <div style={{ color: T.amber, fontWeight: 600, fontSize: 12.5 }}>
                ⚠ {injCalc.holiday} — office closed, pick an adjacent day
              </div>
            )}
            {/* Holiday wins; otherwise the schedule conflict, if any. MR only. */}
            {injCalc && injCalc.nextDate && !injCalc.holiday && injCalc.sched && injCalc.sched.block && (
              <div style={{ color: T.amber, fontWeight: 600, fontSize: 12.5 }}>
                {injCalc.sched.block.type === "vacation"
                  ? `⚠ You're away: ${injCalc.sched.block.title}`
                  : injCalc.sched.block.type === "no_clinic"
                  ? `⚠ No clinic that day (${injCalc.sched.block.title})`
                  : `⚠ OR day: ${injCalc.sched.block.title}`}
              </div>
            )}
            {/* VRA calendar reason (vacation / no clinic / closed) — only when the
                holiday and MR-schedule lines above haven't already said why.
                "No clinic that day" in red; vacation / closed amber (Mari, Oct 19 2026). */}
            {injCalc && injCalc.nextDate && !injCalc.holiday && !(injCalc.sched && injCalc.sched.block) && fuCalReason && (
              <div style={{ color: fuReasonColor(fuCalReason), fontWeight: 600, fontSize: 12.5 }}>
                ⚠ {fuCalReason.text}
              </div>
            )}
            {/* Day before Thanksgiving — open, usually a half day. Note only. */}
            {injCalc && injCalc.nextDate && injCalc.halfDay && (
              <div style={{ color: T.amber, fontSize: 12.5 }}>{injCalc.halfDay}</div>
            )}
            {/* Independent of the above — call week is a note, not a conflict. */}
            {injCalc && injCalc.nextDate && injCalc.sched && injCalc.sched.call && (
              <div style={{ color: T.muted, fontSize: 12.5 }}>
                {injCalc.sched.call.surgeon_id === "MR" ? "Your call week" : `On call that week: ${injCalc.sched.call.surgeon_id}`}
              </div>
            )}
            {/* Injection blackout — independent of holiday/schedule (per Mari, Sep 2026) */}
            {injCalc && injCalc.nextDate && injCalc.blackout && (
              <div style={{ color: T.red, fontWeight: 600, fontSize: 12.5 }}>
                🚫 {injCalc.blackout}
              </div>
            )}
            {/* Not a clinic day → nearest clinic days within ±6 (VRA hub) / ±7 (LEA hub) */}
            {injCalc && injCalc.nextDate && fuWin && !fuWin.target.clinic && (
              <div style={{ fontSize: 12.5, color: T.ink2 }}>
                <FuSuggestions win={fuWin} hub={fuHub} />
              </div>
            )}
          </div>
        </div>
      </div>}

      <div className="vra-wrap" style={{ padding: phone ? "10px 16px 28px" : "20px 24px 40px", maxWidth: 880, margin: "0 auto", boxSizing: "border-box", ...(phone ? { overflowWrap: "anywhere" } : {}) }}>

        {/* Flags for an earlier note that did not save — on every tab until dismissed or resent */}
        {otherFlagFails.map((f) => flagFailBanner(f, false))}
        {flagNotice && (
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 12, fontSize: 13, color: T.muted }}>
            Previous note: <span style={chip("amber")}>Flagged for weekly review</span>
          </div>
        )}

        {/* ── INPUT TAB ──────────────────────────────────────────── */}
        {tab === "input" && (
          <div>
            {/* Mode toggle — segmented control (phone: with a small "No PHI" badge beside it) */}
            <div style={phone ? { display: "flex", alignItems: "center", gap: 8 } : { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <div className="vra-seg" role="group" aria-label="Mode" style={{ display: "inline-flex", background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.r, padding: 3, marginTop: 4, boxSizing: "border-box" }}>
              {(phone
                ? [["generate", "Generate"], ["optimize", "Optimize"], ["pbm", "PBM"]]
                : [["generate", "Generate from shorthand"], ["optimize", "Optimize existing note"], ["pbm", "PBM session"]]
              ).map(([m, label]) => (
                <button key={m} onClick={() => setMode(m)} aria-pressed={mode === m} style={{
                  ...(phone ? { height: 36, whiteSpace: "nowrap" } : {}),
                  padding: "6px 14px", borderRadius: 4, background: mode === m ? T.accent : "transparent",
                  color: mode === m ? T.onAccent : T.ink2, border: "none",
                  fontFamily: T.sans, fontSize: 13.5, fontWeight: mode === m ? 500 : 400, cursor: "pointer",
                }}>
                  {label}
                </button>
              ))}
            </div>
            {phone && <span style={{ flexShrink: 0, marginTop: 4, fontSize: 11.5, fontWeight: 600, color: T.amber, background: T.amberSoft, border: `1px solid ${T.goldSoft}`, borderRadius: 999, padding: "2px 8px", whiteSpace: "nowrap" }}>No PHI</span>}
            {/* NextGen (desktop only, per Mari Oct 2026): opens the AWS remote-desktop sign-in in a new tab. Nothing passes through the hub. */}
            {/* UMass Epic (Mari Oct 20 2026): UMass "FollowMe Desktop" sign-in, beside NextGen. */}
            {!phone && (
              <div style={{ marginLeft: "auto", marginTop: 4, display: "flex", gap: 8, flexShrink: 0 }}>
                <a href={NEXTGEN_URL} target="_blank" rel="noopener noreferrer" title="Open NextGen (remote desktop sign-in) in a new tab"
                  style={{ display: "inline-flex", alignItems: "center", gap: 6, height: 32, padding: "0 12px", borderRadius: T.r, border: `1px solid ${T.line}`, background: T.surface, color: T.accent, fontFamily: T.sans, fontSize: 13, fontWeight: 500, textDecoration: "none", whiteSpace: "nowrap" }}>
                  NextGen <span aria-hidden style={{ fontSize: 12 }}>↗</span>
                </a>
                <a href={UMASS_EPIC_URL} target="_blank" rel="noopener noreferrer" title={UMASS_EPIC_TIP}
                  style={{ display: "inline-flex", alignItems: "center", gap: 6, height: 32, padding: "0 12px", borderRadius: T.r, border: `1px solid ${T.line}`, background: T.surface, color: T.accent, fontFamily: T.sans, fontSize: 13, fontWeight: 500, textDecoration: "none", whiteSpace: "nowrap" }}>
                  UMass Epic <span aria-hidden style={{ fontSize: 12 }}>↗</span>
                </a>
                {/* LEA Epic (Mari Oct 24 2026): Partners Citrix portal, beside UMass Epic. On the phone it is "LEA" in the EMR row under the mic. */}
                <a href={LEA_EPIC_URL} target="_blank" rel="noopener noreferrer" title={LEA_EPIC_TIP}
                  style={{ display: "inline-flex", alignItems: "center", gap: 6, height: 32, padding: "0 12px", borderRadius: T.r, border: `1px solid ${T.line}`, background: T.surface, color: T.accent, fontFamily: T.sans, fontSize: 13, fontWeight: 500, textDecoration: "none", whiteSpace: "nowrap" }}>
                  LEA Epic <span aria-hidden style={{ fontSize: 12 }}>↗</span>
                </a>
              </div>
            )}
            </div>

            {/* Dec 2026: the unsent dictation came back from this tab's draft (hub only) */}
            {draftNotice && (
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, fontSize: 12.5, color: T.muted }}>
                <span>{draftNotice}</span>
                <button onClick={() => setDraftNotice("")} aria-label="Dismiss" style={{ background: "none", border: "none", color: T.muted, cursor: "pointer", fontSize: 13, padding: "0 4px" }}>✕</button>
              </div>
            )}
            {/* Dec 2026: transcription failed — the recording is kept for one retry */}
            {transcribeFail !== null ? (
              <div role="alert" style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", color: T.red, fontSize: 13, background: T.redSoft, padding: "8px 12px", borderRadius: T.r, border: "1px solid #F0C4BF", marginTop: 10 }}>
                <span style={{ flex: "1 1 200px", minWidth: 0 }}>
                  <b style={{ fontWeight: 600 }}>Transcription failed.</b>{transcribeFail ? ` ${transcribeFail}` : ""}
                </span>
                {failedAudioRef.current && (
                  <button onClick={retryTranscription} disabled={isTranscribing || isRecording} style={btnSm("secondary", { color: T.red, borderColor: "#F0C4BF" })}>
                    Try again
                  </button>
                )}
              </div>
            ) : null}

            {mode !== "pbm" && (<>
            {/* Injection-day visit code (Nov 5 2026): E/M | Eye code. A typed "eye code" / "99214"
                in the dictation wins; from Jan 1 2027 the server may pre-select the eye code
                for traditional Medicare (established patients). Days in a global, -57, Level 5
                or with another procedure always stay E/M (server). */}
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
              <span id="inj-code-label" title={'A typed "eye code" or "99214" in the dictation wins. From Jan 1 2027 the hub pre-selects the eye code for traditional Medicare (established patients); with the Auto default it picks E/M or the eye code by date and insurance. You can switch.'}
                style={{ fontSize: 12.5, color: T.ink2, fontFamily: T.sans, whiteSpace: "nowrap" }}>
                {phone ? "Injection day:" : "Visit code on injection days:"}
              </span>
              <div role="group" aria-labelledby="inj-code-label" style={{ display: "inline-flex", background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.r, padding: 2, boxSizing: "border-box" }}>
                {[["em", "E/M"], ["eye", "Eye code"]].map(([f, label]) => (
                  <button key={f} type="button" onClick={() => pickInjFamily(f)} aria-pressed={injFamily === f} style={{
                    height: phone ? 34 : 28, padding: "0 12px", borderRadius: 4, border: "none", whiteSpace: "nowrap",
                    background: injFamily === f ? T.accent : "transparent", color: injFamily === f ? T.onAccent : T.ink2,
                    fontFamily: T.sans, fontSize: 13, fontWeight: injFamily === f ? 500 : 400, cursor: "pointer",
                  }}>
                    {label}
                  </button>
                ))}
              </div>
              {!injTapped && <span style={{ fontSize: 12, color: T.muted, whiteSpace: "nowrap" }}>{injDefault === "auto" ? (saveMode === "ok" ? "Auto (your default)" : "Auto") : saveMode === "ok" ? "your default" : "default"}</span>}
              {injTapped && injFamily !== injDefault && saveMode === "ok" && injSaving !== "saving" && (
                <button type="button" onClick={() => saveInjDefault(injFamily)} style={{ background: "none", border: "none", padding: 0, color: T.accent, fontSize: 12.5, fontFamily: T.sans, cursor: "pointer", textDecoration: "underline", whiteSpace: "nowrap" }}>
                  Make this my default
                </button>
              )}
              {injSaving === "saved" && <span style={{ fontSize: 12, color: T.green, whiteSpace: "nowrap" }}>Saved as your default</span>}
              {injSaving === "failed" && <span style={{ fontSize: 12, color: T.red, whiteSpace: "nowrap" }}>Default not saved</span>}
            </div>
            {/* G2211 / B1 (Nov 5 2026): On | Off for THIS note; neither lit = the doctor's default
                (by plan / always / never). Typed "no G2211" / "add B1" in the dictation wins.
                Never on an injection or procedure day, with -25 or with an eye code (server). */}
            <div data-testid="longitudinal-toggle" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
              <span id="lg-code-label" title={'Typed "no G2211" or "add B1" in the dictation wins. By plan: on for traditional Medicare or when no insurance is written; off for other plans. Never on an injection or procedure day.'}
                style={{ fontSize: 12.5, color: T.ink2, fontFamily: T.sans, whiteSpace: "nowrap" }}>
                G2211 / B1:
              </span>
              <div role="group" aria-labelledby="lg-code-label" style={{ display: "inline-flex", background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.r, padding: 2, boxSizing: "border-box" }}>
                {[["on", "On"], ["off", "Off"]].map(([c, label]) => {
                  const lit = lgTapped && lgChoice === c;
                  return (
                    <button key={c} type="button" onClick={() => pickLg(c)} aria-pressed={lit} style={{
                      height: phone ? 34 : 28, padding: "0 12px", borderRadius: 4, border: "none", whiteSpace: "nowrap",
                      background: lit ? T.accent : "transparent", color: lit ? T.onAccent : T.ink2,
                      fontFamily: T.sans, fontSize: 13, fontWeight: lit ? 500 : 400, cursor: "pointer",
                    }}>
                      {label}
                    </button>
                  );
                })}
              </div>
              {!lgTapped && <span style={{ fontSize: 12, color: T.muted, whiteSpace: "nowrap" }}>{longitudinalHint(lgDefault, saveMode === "ok")}</span>}
              {lgTapped && defaultForTap(lgChoice, lgDefault) && saveMode === "ok" && lgSaving !== "saving" && (
                <button type="button" onClick={() => saveLgDefault(defaultForTap(lgChoice, lgDefault))} style={{ background: "none", border: "none", padding: 0, color: T.accent, fontSize: 12.5, fontFamily: T.sans, cursor: "pointer", textDecoration: "underline", whiteSpace: "nowrap" }}>
                  Make this my default
                </button>
              )}
              {lgSaving === "saved" && <span style={{ fontSize: 12, color: T.green, whiteSpace: "nowrap" }}>Saved as your default</span>}
              {lgSaving === "failed" && <span style={{ fontSize: 12, color: T.red, whiteSpace: "nowrap" }}>Default not saved</span>}
            </div>
            {/* Hint (desktop only — phones show the "No PHI" badge instead) */}
            {!phone && <p style={{ fontSize: 13, color: T.ink2, lineHeight: 1.5, margin: "14px 0 12px", fontFamily: T.sans }}>
              <b style={{ color: T.amber, fontWeight: 600 }}>No PHI.</b>{" "}
              {mode === "generate"
                ? "Type your shorthand — the tool expands it into a formatted A/P note with billing language."
                : "Paste your structured A/P note — the tool inserts minimum billing-compliant language."}
            </p>}

            {pendingEdit && (
              <div style={{ display: "flex", alignItems: "center", gap: 8, background: T.accentSoft, border: `1px solid ${T.accentLine}`, borderRadius: T.r, padding: "8px 12px", marginBottom: 10, fontSize: 13, color: T.accent }}>
                <span style={{ fontWeight: 600, flexShrink: 0 }}>{loading ? "Applying edit:" : "Edit heard:"}</span>
                <span style={{ flex: 1, fontStyle: "italic" }}>&ldquo;{pendingEdit}&rdquo;</span>
                <button onClick={() => setPendingEdit("")} style={{ background: "none", border: "none", color: T.accent, cursor: "pointer", fontSize: "0.9rem", flexShrink: 0 }}>✕</button>
              </div>
            )}

            {/* Phone: one large centered mic (inserts at the cursor, same as Dictate). */}
            {phone && (
              <div style={{ display: "flex", alignItems: "center", gap: 12, height: 64, margin: "6px 0 8px" }}>
                <button
                  onClick={isRecording ? stopRecording : () => startRecording("insert")}
                  disabled={isTranscribing}
                  aria-label={isRecording ? "Stop dictation" : "Dictate"}
                  style={{
                    width: 56, height: 56, borderRadius: "50%", display: "grid", placeItems: "center", flexShrink: 0,
                    border: `4px solid ${isRecording ? T.redSoft : T.accentSoft}`, boxSizing: "content-box",
                    background: isRecording ? T.red : T.accent, color: T.onAccent,
                    cursor: isTranscribing ? "wait" : "pointer", opacity: isTranscribing ? 0.6 : 1,
                  }}
                >
                  {isRecording
                    ? <span style={{ width: 20, height: 20, borderRadius: 3, background: T.onAccent, display: "block" }} />
                    : <MicIcon size={24} />}
                </button>
                <span style={{ fontSize: 14, color: isRecording ? T.red : T.ink2, fontWeight: isRecording ? 600 : 400, minWidth: 0 }}>
                  {isRecording
                    ? `Recording ${Math.floor(recordingTime / 60)}:${String(recordingTime % 60).padStart(2, "0")} — tap to stop`
                    : isTranscribing ? (liveState === "finishing" ? "Finishing…" : "Transcribing...") : "Tap to dictate"}
                </span>
                {isRecording && liveBadge()}
              </div>
            )}
            {/* EMR links (phone, Mari Oct 24 2026): NextGen · UMass · LEA on their own row under the mic — three don't fit beside "Tap to dictate". Same links as desktop. */}
            {phone && (
              <div style={{ display: "flex", gap: 6, margin: "0 0 8px" }}>
                <a href={NEXTGEN_URL} target="_blank" rel="noopener noreferrer" title="Open NextGen (remote desktop sign-in)"
                  style={{ flex: 1, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 4, height: 34, padding: "0 10px", borderRadius: T.r, border: `1px solid ${T.line}`, background: T.surface, color: T.accent, fontFamily: T.sans, fontSize: 13, fontWeight: 500, textDecoration: "none", whiteSpace: "nowrap" }}>
                  NextGen <span aria-hidden style={{ fontSize: 12 }}>↗</span>
                </a>
                <a href={UMASS_EPIC_URL} target="_blank" rel="noopener noreferrer" title={UMASS_EPIC_TIP}
                  style={{ flex: 1, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 4, height: 34, padding: "0 10px", borderRadius: T.r, border: `1px solid ${T.line}`, background: T.surface, color: T.accent, fontFamily: T.sans, fontSize: 13, fontWeight: 500, textDecoration: "none", whiteSpace: "nowrap" }}>
                  UMass <span aria-hidden style={{ fontSize: 12 }}>↗</span>
                </a>
                <a href={LEA_EPIC_URL} target="_blank" rel="noopener noreferrer" title={LEA_EPIC_TIP}
                  style={{ flex: 1, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 4, height: 34, padding: "0 10px", borderRadius: T.r, border: `1px solid ${T.line}`, background: T.surface, color: T.accent, fontFamily: T.sans, fontSize: 13, fontWeight: 500, textDecoration: "none", whiteSpace: "nowrap" }}>
                  LEA <span aria-hidden style={{ fontSize: 12 }}>↗</span>
                </a>
              </div>
            )}

            {/* Editor card: textarea + footer bar */}
            <div className="vra-editor" style={{ background: T.surface, border: `1px solid ${isRecording ? T.red : T.line}`, borderRadius: T.rLg, overflow: "hidden" }}>
              <textarea
                ref={noteRef}
                value={note}
                onChange={e => { setNote(e.target.value); lastCursorRef.current = e.target.selectionStart; }}
                onSelect={e => { lastCursorRef.current = e.target.selectionStart; }}
                onKeyUp={e => { lastCursorRef.current = e.target.selectionStart; }}
                placeholder={mode === "generate"
                  ? "67 yo W, AMD denies Fhx, non-smoker, OD I dry, OS wet AMD failed A and E, on V q8..."
                  : "Paste your structured A/P note here..."}
                rows={phone ? 5 : 14}
                style={{ display: "block", width: "100%", minHeight: phone ? 150 : 250, ...(phone ? { height: 150 } : {}), border: 0, background: "transparent", padding: phone ? "12px 14px" : "16px 18px", color: T.ink, fontFamily: T.mono, fontSize: phone ? 16 : 14, lineHeight: 1.65, resize: "vertical", boxSizing: "border-box", outline: "none" }}
              />
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", padding: phone ? "4px 8px" : "10px 12px", borderTop: `1px solid ${T.line}`, background: T.paper }}>
                {/* Dictation mic buttons (phone: the big mic above replaces this one) */}
                {!phone && <button
                  onClick={isRecording ? stopRecording : () => startRecording("insert")}
                  disabled={isTranscribing}
                  style={btnSm("secondary", {
                    border: `1px solid ${isRecording ? T.red : T.line}`,
                    background: isRecording ? T.redSoft : T.surface,
                    color: isRecording ? T.red : T.ink,
                    cursor: isTranscribing ? "wait" : "pointer",
                    transition: "all 0.2s",
                  })}
                >
                  {isRecording ? (
                    <>
                      <span style={{ width: 10, height: 10, borderRadius: 2, background: T.red, display: "inline-block" }} />
                      Stop ({Math.floor(recordingTime / 60)}:{String(recordingTime % 60).padStart(2, "0")})
                    </>
                  ) : isTranscribing ? (
                    <>
                      <span style={{ fontSize: "0.9rem" }}>⏳</span>
                      {liveState === "finishing" ? "Finishing…" : "Transcribing..."}
                    </>
                  ) : (
                    <>
                      <MicIcon />
                      Dictate
                    </>
                  )}
                </button>}
                {!isRecording && (
                  <button
                    onClick={() => startRecording("edit")}
                    disabled={isTranscribing || loading || !note.trim()}
                    title={!note.trim() ? "Enter or dictate a note first" : "Speak a change — it will be applied and the note regenerated"}
                    style={btnSm("secondary", {
                      color: !note.trim() || loading ? T.muted : T.accent,
                      cursor: isTranscribing || loading || !note.trim() ? "not-allowed" : "pointer",
                      transition: "all 0.2s",
                      ...(phone ? { background: "none", border: "none", padding: "6px 6px", height: 32, fontSize: 13 } : {}),
                    })}
                  >
                    <EditLinesIcon />
                    {phone ? "Dictate edit" : "Dictate an Edit"}
                  </button>
                )}
                {isRecording && (
                  <span style={{ fontSize: 12, color: T.red, fontWeight: 600, flex: "1 1 180px", minWidth: 0 }}>
                    ● Recording — {recordingPurposeRef.current === "edit" ? "speak the change you want (e.g. “change follow-up to 2 weeks”)" : "speak now"}
                    {!phone && liveBadge({ marginLeft: 8 })}
                  </span>
                )}
                {/* Dictation tip */}
                {!phone && !isRecording && !pendingEdit && (
                  <span style={{ fontSize: 12, color: T.muted, flex: "1 1 220px", minWidth: 0, lineHeight: 1.4 }}>
                    Tip: click a spot in the note, then Dictate — your words are inserted right there. Or use Dictate an Edit to speak a change and regenerate hands-free.
                  </span>
                )}
                <div style={{ marginLeft: "auto", display: "flex", gap: 8, alignItems: "center" }}>
                  {!isRecording && note.trim() && (
                    <button
                      onClick={() => { setNote(""); setIntakeText(""); setError(""); setPendingEdit(""); setDraftNotice(""); dictationDraft().clear(); if (noteRef.current) noteRef.current.focus(); }}
                      title="Clear the input box"
                      style={btnSm("secondary", { color: T.ink2, ...(phone ? { background: "none", border: "none", padding: "6px 6px", height: 32, fontSize: 13 } : {}) })}
                    >✕ Clear</button>
                  )}
                  {!phone && generateBtn()}
                </div>
              </div>
            </div>
            {liveState && (
              <div aria-live="polite" data-testid="live-preview"
                style={{ marginTop: 8, padding: "8px 12px", background: T.paper, border: `1px dashed ${T.line}`, borderRadius: T.r, color: T.muted, fontSize: 13, lineHeight: 1.55, maxHeight: phone ? 96 : 140, overflowY: "auto", wordBreak: "break-word" }}>
                {liveState === "failed"
                  ? "Live preview stopped — still recording. Your dictation will be transcribed when you stop."
                  : livePreview.length
                    ? livePreview.map((seg, i) => (
                        <span key={i} style={{ color: seg.done ? T.ink2 : T.muted, fontStyle: seg.done ? "normal" : "italic" }}>{seg.text}{" "}</span>
                      ))
                    : liveState === "finishing" ? "Finishing…" : "Listening…"}
              </div>
            )}
            {phone && generateBtn({ width: "100%", height: 48, fontSize: 15, marginTop: 10, justifyContent: "center" })}

            {error && (
              <div style={{ display: "flex", gap: 10, alignItems: "flex-start", color: T.red, fontSize: 13, background: T.redSoft, padding: "10px 14px", borderRadius: T.r, border: "1px solid #F0C4BF", marginTop: 12, wordBreak: "break-all", maxHeight: 100, overflowY: "auto" }}>
                {error}
              </div>
            )}

            {/* Pre-flight unknown-drug warning — no API call was made */}
            {pendingUnknown && (
              <div style={{ display: "flex", gap: 10, alignItems: "flex-start", background: T.amberSoft, border: `1px solid ${T.goldSoft}`, borderRadius: T.r, padding: "10px 14px", marginTop: 12, fontSize: 13, color: T.amber, lineHeight: 1.5 }}>
                <span style={{ marginTop: 1 }}><AlertIcon /></span>
                <div>
                  <b style={{ fontWeight: 600, color: T.amber }}>Unknown drug &ldquo;{pendingUnknown}&rdquo;</b>{" "}
                  — not a recognized drug or abbreviation. Fix the input, or generate anyway.
                </div>
              </div>
            )}

            {/* Optional time field (desktop only — on phones the CC/HPI box moves up so the Input tab fits one screen) */}
            <div className="vra-row2" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginTop: 12 }}>
              {!phone && <div style={field({ gridColumn: "1 / -1" })}>
                <label style={fieldLabel()}>Time with patient (optional):</label>
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  <input
                    type="number"
                    value={timeSpent}
                    onChange={e => setTimeSpent(e.target.value)}
                    placeholder="min"
                    style={{ height: 32, background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.r, padding: "0 10px", color: T.ink, fontFamily: T.sans, fontSize: 13.5, width: 90, boxSizing: "border-box" }}
                  />
                  <span style={{ fontSize: 12, color: T.muted }}>99213=20 min · 99214=30 min · 99215=40 min</span>
                </div>
              </div>}

              {/* ── Optional CC/HPI intake (Sep 2026, per Mari) ──────────
                  Audit-proofing for injection-day modifier-25 after the OCB FCA
                  settlement: paste what the tech wrote and the same API call
                  returns a purpose-neutral CC/HPI alongside the A/P. */}
              <div style={field({ gridColumn: "1 / -1" })}>
                <label style={fieldLabel()}>
                  {phone ? "CC/HPI intake (optional)" : <>CC/HPI intake (optional) — paste the tech&rsquo;s line or type your own</>}
                </label>
                <textarea
                  value={intakeText}
                  onChange={e => setIntakeText(e.target.value)}
                  placeholder="87 yo M wet AMD OD, mild distortion OD, no complaints OS; dry AMD OS"
                  rows={phone ? 2 : 3}
                  style={{ display: "block", width: "100%", background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.r, padding: "10px 12px", color: T.ink, fontFamily: T.mono, fontSize: 13, lineHeight: 1.6, resize: "vertical", boxSizing: "border-box" }}
                />
                {!phone && <div style={{ fontSize: 12, color: T.muted, marginTop: 6 }}>
                  Leave blank to skip. Dates and treatment history stay in the A/P — never in the CC/HPI.
                </div>}
              </div>
            </div>
            </>)}

            {/* ── PBM SESSION MODE ────────────────────────────────── */}
            {mode === "pbm" && (
              <div>
                {/* Hint */}
                <p style={{ fontSize: 13, color: T.ink2, lineHeight: 1.5, margin: "14px 0 12px", fontFamily: T.sans }}>
                  <b style={{ color: T.amber, fontWeight: 600 }}>No PHI.</b>{" "}
                  Dictate the session details or fill the form — the note is assembled deterministically (no AI call). Review the checklist, then click Generate.
                </p>

                {/* Say these points checklist + Dictate button */}
                <div className="vra-row2" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                  <div style={field()}>
                    <div style={fieldLabel({ fontWeight: 500 })}>
                      Say these points
                    </div>
                    {[
                      { key: "eye", label: "Eye(s) — OD / OS / OU", value: pbmEye, required: true },
                      { key: "session", label: "Session number (of 9)", value: pbmSession ? `${pbmSession} of 9` : "", required: true },
                      { key: "abn", label: "ABN on file", value: pbmAbn === "Y" ? "Yes" : "No", required: true },
                      { key: "tolerance", label: "Tolerance", value: pbmTolerance, required: false },
                      { key: "va", label: "Baseline BCVA (optional)", value: pbmVA, required: false },
                      { key: "next", label: "Next session (optional)", value: pbmNext, required: false },
                    ].map((item) => {
                      const captured = !!item.value;
                      return (
                        <div key={item.key} style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 5 }}>
                          <span style={{ color: captured ? T.green : T.muted, fontWeight: 700, fontSize: 13, flexShrink: 0, width: 14 }}>
                            {captured ? "✓" : "○"}
                          </span>
                          <span style={{ fontSize: 13, color: captured ? T.ink : T.muted }}>
                            {item.label}{item.required && !captured ? " (required)" : ""}
                            {captured && item.key !== "tolerance" ? ` — ${item.value}` : ""}
                          </span>
                        </div>
                      );
                    })}
                    <div style={{ fontSize: 12, color: T.muted, fontStyle: "italic", marginTop: 4, paddingLeft: 22 }}>
                      &ldquo;{pbmTolerance}&rdquo;
                    </div>
                  </div>

                  <div style={field({ display: "flex", flexDirection: "column", gap: 8, justifyContent: "flex-start" })}>
                    <button
                      onClick={isRecording ? stopRecording : () => startRecording("pbm")}
                      disabled={isTranscribing || pbmExtracting}
                      style={btn("secondary", {
                        border: `1px solid ${isRecording ? T.red : T.line}`,
                        background: isRecording ? T.redSoft : T.surface,
                        color: isRecording ? T.red : T.ink,
                        cursor: isTranscribing || pbmExtracting ? "wait" : "pointer",
                        transition: "all 0.2s",
                      })}
                    >
                      <MicIcon />
                      {isRecording
                        ? `Stop (${Math.floor(recordingTime / 60)}:${String(recordingTime % 60).padStart(2, "0")})`
                        : isTranscribing ? "Transcribing..."
                        : pbmExtracting ? "Reading session details..."
                        : "Dictate Session"}
                    </button>
                    {isRecording && recordingPurposeRef.current === "pbm" && (
                      <span style={{ fontSize: 12, color: T.red, fontWeight: 600 }}>
                        ● Recording — speak eye, session number, ABN status, and anything different from the defaults
                      </span>
                    )}
                    {pbmExtractError && (
                      <span style={{ fontSize: 12, color: T.red }}>{pbmExtractError}</span>
                    )}
                  </div>
                </div>

                {/* Form fields */}
                <div className="vra-row2" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginTop: 12 }}>
                  <div style={field()}>
                    <label style={fieldLabel()}>Eye (required)</label>
                    <div style={{ display: "inline-flex", background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.r, padding: 3 }}>
                      {["OD", "OS", "OU"].map(e => (
                        <button key={e} onClick={() => setPbmEye(e)} style={{
                          padding: "5px 16px", borderRadius: 4, background: pbmEye === e ? T.accent : "transparent",
                          color: pbmEye === e ? T.onAccent : T.ink2, border: "none",
                          fontFamily: T.sans, fontSize: 13, fontWeight: 600, cursor: "pointer",
                        }}>
                          {e}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div style={field()}>
                    <label style={fieldLabel()}>ABN on file (required — drives -GA)</label>
                    <div style={{ display: "inline-flex", background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.r, padding: 3 }}>
                      {["Y", "N"].map(v => (
                        <button key={v} onClick={() => setPbmAbn(v)} style={{
                          padding: "5px 16px", borderRadius: 4, background: pbmAbn === v ? T.accent : "transparent",
                          color: pbmAbn === v ? T.onAccent : T.ink2, border: "none",
                          fontFamily: T.sans, fontSize: 13, fontWeight: 600, cursor: "pointer",
                        }}>
                          {v === "Y" ? "Yes" : "No"}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div style={field()}>
                    <label style={fieldLabel()}>Session # of 9 (required)</label>
                    <input type="number" min={1} max={9} value={pbmSession} onChange={e => setPbmSession(e.target.value)} style={{ height: 32, width: "100%", background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.r, padding: "0 10px", color: T.ink, fontFamily: T.sans, fontSize: 13.5, boxSizing: "border-box" }} />
                  </div>

                  <div style={field()}>
                    <label style={fieldLabel()}>Cumulative for this eye (optional)</label>
                    <input type="number" min={1} value={pbmCumulative} onChange={e => setPbmCumulative(e.target.value)} style={{ height: 32, width: "100%", background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.r, padding: "0 10px", color: T.ink, fontFamily: T.sans, fontSize: 13.5, boxSizing: "border-box" }} />
                    {pbmCumulative && Number(pbmCumulative) > 54 && (
                      <div style={{ color: T.amber, fontSize: 12, marginTop: 4, fontWeight: 600 }}>
                        ⚠ Exceeds the 54-treatment evidence cap for this eye
                      </div>
                    )}
                  </div>

                  <div style={field()}>
                    <label style={fieldLabel()}>Date of service</label>
                    <input type="date" value={pbmDate} onChange={e => setPbmDate(e.target.value)} style={{ height: 32, width: "100%", background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.r, padding: "0 10px", color: T.ink, fontFamily: T.sans, fontSize: 13.5, boxSizing: "border-box" }} />
                  </div>

                  <div style={field()}>
                    <label style={fieldLabel()}>Proceduralist</label>
                    <input type="text" value={pbmProceduralist} onChange={e => setPbmProceduralist(e.target.value)} style={{ height: 32, width: "100%", background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.r, padding: "0 10px", color: T.ink, fontFamily: T.sans, fontSize: 13.5, boxSizing: "border-box" }} />
                  </div>

                  <div style={field({ gridColumn: "1 / -1" })}>
                    <label style={fieldLabel()}>Tolerance</label>
                    <input type="text" value={pbmTolerance} onChange={e => setPbmTolerance(e.target.value)} style={{ height: 32, width: "100%", background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.r, padding: "0 10px", color: T.ink, fontFamily: T.sans, fontSize: 13.5, boxSizing: "border-box" }} />
                  </div>

                  <div style={field()}>
                    <label style={fieldLabel()}>Baseline BCVA (optional — from initiation exam)</label>
                    <input type="text" placeholder="e.g. 20/50" value={pbmVA} onChange={e => setPbmVA(e.target.value)} style={{ height: 32, width: "100%", background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.r, padding: "0 10px", color: T.ink, fontFamily: T.sans, fontSize: 13.5, boxSizing: "border-box" }} />
                  </div>

                  <div style={field()}>
                    <label style={fieldLabel()}>Next session (optional)</label>
                    <input type="text" placeholder="e.g. in 2 weeks" value={pbmNext} onChange={e => setPbmNext(e.target.value)} style={{ height: 32, width: "100%", background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.r, padding: "0 10px", color: T.ink, fontFamily: T.sans, fontSize: 13.5, boxSizing: "border-box" }} />
                  </div>
                </div>

                <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 16 }}>
                  <button
                    onClick={() => {
                      const dateObj = pbmDate ? new Date(pbmDate + "T12:00:00") : new Date();
                      const assembled = buildPbmNote({
                        date: formatDate(dateObj),
                        proceduralist: pbmProceduralist.trim() || "Dr. ___",
                        eye: pbmEye,
                        session: pbmSession,
                        cumulative: pbmCumulative,
                        abn: pbmAbn,
                        tolerance: pbmTolerance.trim() || "Patient tolerated the procedure well; no complications.",
                        va: pbmVA.trim(),
                        next: pbmNext.trim(),
                      });
                      setPbmNote(assembled);
                      setTab("output");
                    }}
                    disabled={!pbmEye || !pbmSession}
                    style={btn("primary", {
                      background: !pbmEye || !pbmSession ? T.accentSoft : T.accent,
                      borderColor: !pbmEye || !pbmSession ? T.line : T.accent,
                      color: !pbmEye || !pbmSession ? T.muted : T.onAccent,
                      cursor: !pbmEye || !pbmSession ? "not-allowed" : "pointer",
                    })}
                  >
                    Generate Session Note →
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── OUTPUT TAB ─────────────────────────────────────────── */}
        {tab === "output" && (
          <div>
            {mode === "pbm" ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                {!pbmNote && <div style={{ textAlign: "center", padding: "60px 0", color: T.muted }}>Fill out the PBM Session form and click Generate first.</div>}
                {pbmNote && (
                  <div style={{ background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.rLg }}>
                    {!phone && <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px 10px 16px", borderBottom: `1px solid ${T.line}`, flexWrap: "wrap" }}>
                      <div style={{ fontSize: 14, color: T.accent, fontWeight: 600 }}>
                        PBM / Valeda Session Note
                      </div>
                      <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
                        <button onClick={() => setTab("input")} style={btnSm("secondary", phone ? { height: 44, padding: "0 14px", fontSize: 14 } : {})}>
                          &#8592; Back to PBM form
                        </button>
                        <button onClick={copyPbm} style={btnSm("primary", { ...(phone ? { height: 44, padding: "0 14px", fontSize: 14 } : {}), ...(pbmCopied ? { background: T.green, borderColor: T.green } : {}) })}>
                          <CopyIcon />{pbmCopied ? "Copied!" : "Copy note"}
                        </button>
                      </div>
                    </div>}
                    <div style={{ fontFamily: T.mono, fontSize: 13.5, lineHeight: 1.75, color: T.ink, whiteSpace: "pre-wrap", padding: phone ? "12px 14px" : "16px 18px" }}>
                      {pbmNote}
                    </div>
                  </div>
                )}
                {pbmNote && phone && phoneFooter(() => setTab("input"), "PBM form", copyPbm, pbmCopied)}
              </div>
            ) : (<>
            {loading && (
              <div style={{ textAlign: "center", padding: "60px 0", color: T.muted }}>
                <div style={{ width: 34, height: 34, border: `3px solid ${T.line}`, borderTopColor: T.accent, borderRadius: "50%", animation: "spin .8s linear infinite", margin: "0 auto 12px" }} />
                <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
                Working...
              </div>
            )}
            {/* Dec 2026: a failed Generate keeps the previous note — the error shows above it */}
            {!loading && error && result && staleResult && (
              <div role="alert" style={{ color: T.red, fontSize: 13, background: T.redSoft, padding: "10px 14px", borderRadius: T.r, border: "1px solid #F0C4BF", marginBottom: 12 }}>
                {error} <span style={{ color: T.ink2 }}>The note below is the previous one.</span>
              </div>
            )}
            {!loading && !result && <div style={{ textAlign: "center", padding: "60px 0", color: T.muted }}>Generate or optimize a note first.</div>}
            {result && (() => {
              const { body: noteBody, blocks: coverageBlocks } = splitCoverage(result.note);
              return (
              <div style={{ display: "flex", flexDirection: "column" }}>

                {/* Safety flags — deterministic warnings from the server; never part of the copied note */}
                {/* Nov 5 2026: the comp-exam "add a second diagnosis" ask shows in the visit-code strip
                    (with its box), so the list skips it when the strip is there. */}
                {safetyFlagsForList(result).length > 0 && (
                  <div style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: "10px 14px", borderRadius: T.r, fontSize: 13, background: T.amberSoft, border: `1px solid ${T.goldSoft}`, color: T.amber, marginBottom: 14 }}>
                    <span style={{ marginTop: 1 }}><AlertIcon /></span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <b style={{ fontWeight: 600, display: "block", marginBottom: 4 }}>
                        Safety flags — review before signing (not included in the copied note)
                      </b>
                      {safetyFlagsForList(result).map((f, i) => {
                        // Sep 2026, per Mari — modifier-25 audit flags (CC/HPI lint,
                        // header lint, truth check, -25 defensibility) arrive prefixed
                        // "AUDIT: ". They get their own badge so they read as an
                        // audit-exposure note, not a clinical safety guard.
                        const isAudit = typeof f === "string" && f.startsWith("AUDIT: ");
                        const body = isAudit ? f.slice(7) : f;
                        return (
                          <div key={i} style={{ lineHeight: 1.5, marginBottom: 4, display: "flex", gap: 8 }}>
                            {isAudit ? (
                              <span style={chip("amber", { flexShrink: 0, fontSize: 10.5, alignSelf: "flex-start", marginTop: 2 })}>AUDIT</span>
                            ) : (
                              <span style={{ flexShrink: 0 }}>•</span>
                            )}
                            <span>{body}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* ── CC/HPI card (Sep 2026, per Mari) ────────────────
                    Only rendered when an intake line was supplied. Sits ABOVE the
                    A/P on purpose: that is the order it is pasted into NextGen. */}
                {result.hpi && (
                  <div style={field({ marginBottom: 14 })}>
                    <div style={{ fontSize: 13.5, color: T.ink, fontWeight: 600, marginBottom: 6 }}>
                      CC / HPI (audit-safe)
                    </div>
                    <div style={{ fontSize: 13, lineHeight: 1.6, color: T.ink2, whiteSpace: "pre-wrap" }}>
                      {renderHpi(result.hpi)}
                    </div>
                    <div style={{ fontSize: 12, color: T.muted, marginTop: 8, lineHeight: 1.5 }}>
                      Paste over the intake HPI in NextGen. Dates and treatment history stay in the A/P.
                    </div>
                    <button onClick={copyHpi} style={btnSm("secondary", { marginTop: 10, ...(phone ? { height: 44, padding: "0 14px", fontSize: 14 } : {}), ...(hpiCopied ? { background: T.green, borderColor: T.green, color: T.onAccent } : {}) })}>
                      <CopyIcon />{hpiCopied ? "Copied!" : "Copy CC/HPI"}
                    </button>
                  </div>
                )}

                {/* The note */}
                <div style={{ background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.rLg }}>
                  {/* Phone: no title row — the note starts right under the tabs; actions sit in the sticky footer below.
                      The flag control gets its own slim row at the top of the card instead (not the footer). */}
                  {phone && result.noteId && (
                    <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 14px", borderBottom: `1px solid ${T.line}` }}>
                      {flagTrigger()}
                    </div>
                  )}
                  {!phone && <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px 10px 16px", borderBottom: `1px solid ${T.line}`, flexWrap: "wrap" }}>
                    <div style={{ fontSize: 14, color: T.accent, fontWeight: 600 }}>
                      {mode === "generate" ? "Generated A/P Note" : "Optimized A/P Note"}
                    </div>
                    <div style={{ fontSize: 12, color: T.muted, fontFamily: T.sans }}>
                      <span style={{ background: T.goldSoft, color: T.ink, padding: "0 4px", borderRadius: 3, fontWeight: 600, marginRight: 4 }}>+</span>= billing language
                    </div>
                    <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 }}>
                      {result.noteId && flagTrigger()}
                      <button onClick={newNote} style={btnSm("secondary", phone ? { height: 44, padding: "0 14px", fontSize: 14 } : {})}>
                        &#8592; New note
                      </button>
                      <button onClick={copyNote} style={btnSm("primary", { ...(phone ? { height: 44, padding: "0 14px", fontSize: 14 } : {}), ...(copied ? { background: T.green, borderColor: T.green } : {}) })}>
                        <CopyIcon />{copied ? "Copied!" : "Copy note"}
                      </button>
                    </div>
                  </div>}
                  {result.noteId && !result.flagged && flagOpen && flagForm()}
                  {result.noteId && currentFlagFails.map((f) => flagFailBanner(f, true))}
                  <div style={{ fontFamily: T.mono, fontSize: 13.5, lineHeight: 1.75, color: T.ink, whiteSpace: "pre-wrap", padding: phone ? "12px 14px" : "16px 18px" }}>
                    {renderNote(noteBody)}
                  </div>

                  {/* Codes strip — E/M, procedure, G2211, ICD-10 */}
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", padding: "12px 16px", borderTop: `1px solid ${T.line}`, background: T.paper, borderRadius: `0 0 ${T.rLg}px ${T.rLg}px` }}>
                    <span style={codeChip({ background: cc.bg, borderColor: cc.border })}>
                      <b style={{ fontFamily: T.mono, fontWeight: 500, color: cc.color }}>{result.code}</b>
                      {getEmLabel(result.code) && <span style={{ color: T.muted }}>{getEmLabel(result.code)}</span>}
                    </span>
                    {result.procedure && result.procedure !== "None" && (
                      <span style={codeChip({ background: T.accentSoft, borderColor: T.accentLine })}>
                        <b style={{ fontFamily: T.mono, fontWeight: 500, color: T.accent }}>+ {result.procedure}</b>
                      </span>
                    )}
                    {result.g2211 && (
                      <span style={codeChip({ background: T.goldSoft, borderColor: T.gold })}>
                        <b style={{ fontFamily: T.mono, fontWeight: 500, color: T.ink }}>+ G2211</b>
                      </span>
                    )}
                    {/* Nov 5 2026 (CMS CY2027): from Jan 1 2027 G2211 is modifier B1 on the E/M ("99214-B1"). */}
                    {result.b1 && !result.g2211 && (
                      <span style={codeChip({ background: T.goldSoft, borderColor: T.gold })} title="From Jan 1 2027 G2211 is billed as modifier B1 on the E/M code">
                        <b style={{ fontFamily: T.mono, fontWeight: 500, color: T.ink }}>+ B1</b>
                      </span>
                    )}
                    {/* TESTS (Oct 12 2026): diagnostic tests performed today — its own line in the
                        coding block. HUB ONLY: never part of Copy note or Copy codes. */}
                    {result.tests && !/^none\b/i.test(result.tests.trim()) && (
                      <div style={{ flexBasis: "100%", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <span style={codeChip({})} title="Diagnostic tests performed today (hub only — not copied into the chart)">
                          <span style={{ color: T.muted }}>Tests</span>
                          <b style={{ fontFamily: T.mono, fontWeight: 500, color: T.ink }}>{result.tests}</b>
                        </span>
                      </div>
                    )}
                    {/* v2 Oct 8 2026: an Eye visit code with -25 on an injection day under the E/M rules DOES
                        need the MDM sentence. Nov 5 2026: the eye code chosen for an injection day
                        (visitFamily eye) never has one — its support is the comprehensive-exam line. */}
                    {isEyeCode(result.code) && (!/-25\b/.test(result.code || "") || (result.visitFamily && result.visitFamily.family === "eye")) && (
                      <span style={{ fontSize: 12.5, color: T.accent, fontStyle: "italic" }}>— no MDM documentation needed</span>
                    )}
                    {/* ICD-10 Codes */}
                    {/* Oct 13 2026: server ICD-10 warning entries render as amber chips and are never copied. */}
                    {icd10Codes.map((c, i) => isIcdWarning(c) ? (
                      <span key={i} style={codeChip({ background: T.amberSoft, borderColor: T.goldSoft, color: T.amber })}>
                        <b style={{ fontWeight: 600, color: T.amber }}>{c.code}</b>
                        <span>{c.description}</span>
                      </span>
                    ) : (
                      <span key={i} style={codeChip(c.primary ? { background: T.accentSoft, borderColor: T.accentLine } : {})}>
                        <b style={{ fontFamily: T.mono, fontWeight: 500, color: c.primary ? T.accent : T.ink }}>{c.code}</b>
                        <span style={{ color: T.muted }}>{c.description}</span>
                        {c.primary && <span style={{ fontSize: 10.5, color: T.accent, fontWeight: 700 }}>PRIMARY</span>}
                      </span>
                    ))}
                    {icd10Codes.some(c => !isIcdWarning(c)) && (
                      <button onClick={async () => {
                        const text = copyableIcdText(icd10Codes); // real codes only — warnings skipped
                        try { await navigator.clipboard.writeText(text); setCopiedCodes(true); setTimeout(() => setCopiedCodes(false), 2000); }
                        catch { setCopiedCodes(false); }
                      }} style={btnSm("secondary", { marginLeft: "auto", ...(phone ? { height: 44, padding: "0 14px", fontSize: 14 } : {}), ...(copiedCodes ? { background: T.green, borderColor: T.green, color: T.onAccent } : {}) })}>
                        {copiedCodes ? "Copied!" : "Copy codes"}
                      </button>
                    )}
                  </div>
                </div>
                {/* Injection-day visit code (Nov 5 2026) — HUB ONLY, never in the copied note:
                    which family was used and why, the 92014 exam reminder, one-tap switch. */}
                {(() => {
                  const fs = visitFamilySummary(result.visitFamily);
                  if (!fs) return null;
                  return (
                    <div data-testid="visit-family" style={{ marginTop: 10, padding: "9px 12px", borderRadius: T.r, border: `1px solid ${T.line}`, background: T.paper, fontFamily: T.sans, fontSize: 13, color: T.ink2, display: "flex", flexDirection: "column", gap: 7 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <span style={{ color: T.muted }}>Injection-day visit code</span>
                        <b style={{ color: T.ink, fontWeight: 600 }}>{fs.title}</b>
                        <span style={{ color: T.muted }}>{phone ? `(${fs.why})` : `· ${fs.why}`}</span>
                        {fs.switchTo && (
                          <button type="button" onClick={() => switchInjFamilyAndRegenerate(fs.switchTo)} disabled={loading}
                            style={btnSm("secondary", { marginLeft: "auto", ...(phone ? { height: 40, padding: "0 12px", fontSize: 13.5 } : {}) })}>
                            {switchLabel(fs.switchTo)}
                          </button>
                        )}
                      </div>
                      {fs.secondDx && (
                        <div data-testid="second-dx" style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12.5, lineHeight: 1.45, color: T.amber, background: T.amberSoft, border: `1px solid ${T.goldSoft}`, borderRadius: 4, padding: "6px 9px" }}>
                          <span>{fs.secondDx}</span>
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                            <input type="text" value={secondDxText} onChange={(e) => setSecondDxText(e.target.value)} disabled={loading}
                              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addSecondDxAndRegenerate(); } }}
                              placeholder="e.g. ERM OD, stable — observe" aria-label="Second diagnosis addressed today"
                              style={{ flex: "1 1 220px", minWidth: 0, height: phone ? 40 : 30, padding: "0 9px", border: `1px solid ${T.line}`, borderRadius: 4, fontFamily: T.sans, fontSize: phone ? 15 : 13, color: T.ink, background: T.surface, boxSizing: "border-box" }} />
                            <button type="button" onClick={addSecondDxAndRegenerate} disabled={loading || !secondDxText.trim()}
                              style={btnSm("secondary", { ...(phone ? { height: 40, padding: "0 12px", fontSize: 13.5 } : {}) })}>
                              Add &amp; regenerate
                            </button>
                          </div>
                        </div>
                      )}
                      {fs.reminder && (
                        <div style={{ fontSize: 12.5, lineHeight: 1.45, color: T.amber, background: T.amberSoft, border: `1px solid ${T.goldSoft}`, borderRadius: 4, padding: "6px 9px" }}>
                          {fs.reminder}
                        </div>
                      )}
                      <div style={{ fontSize: 11.5, color: T.muted }}>Hub only — not copied into the note.</div>
                    </div>
                  );
                })()}

                {/* "December visit?" (Nov 21 2026, owner D16; server OWN-RULE-054) — Jan 1-15 2027 only, when a
                    2027 switch (B1, Auto / Medicare eye code) changed this note. HUB ONLY, never copied.
                    The button regenerates the same note with the 2026 codes. */}
                {(() => {
                  const dv = decemberStripFor(result);
                  if (!dv) return null;
                  const offer = dv.kind === "offer";
                  return (
                    <div data-testid="december-visit" style={{ marginTop: 10, padding: "9px 12px", borderRadius: T.r, border: `1px solid ${offer ? T.goldSoft : T.line}`, background: offer ? T.amberSoft : T.paper, fontFamily: T.sans, fontSize: 13, color: T.ink2, display: "flex", flexDirection: "column", gap: 7 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <span style={{ fontSize: 12.5, lineHeight: 1.45, color: offer ? T.amber : T.ink2, flex: "1 1 240px" }}>{dv.text}</span>
                        {offer && (
                          <button type="button" onClick={switchToDecemberAndRegenerate} disabled={loading}
                            style={btnSm("secondary", { marginLeft: "auto", ...(phone ? { height: 40, padding: "0 12px", fontSize: 13.5 } : {}) })}>
                            {dv.button}
                          </button>
                        )}
                      </div>
                      <div style={{ fontSize: 11.5, color: T.muted }}>Hub only — not copied into the note.</div>
                    </div>
                  );
                })()}

                {/* New patient, observation only, billed 99204 (Nov 5 2026, owner 2:35 PM; server
                    OWN-RULE-011) — HUB ONLY, never in the copied note: the flag and a one-tap switch
                    to 92004 that edits the note on screen (no regenerate), and back. */}
                {(() => {
                  const ob = observationSwitchSummary(result);
                  if (!ob) return null;
                  return (
                    <div data-testid="observation-switch" style={{ marginTop: 10, padding: "9px 12px", borderRadius: T.r, border: `1px solid ${ob.switched ? T.line : T.goldSoft}`, background: ob.switched ? T.paper : T.amberSoft, fontFamily: T.sans, fontSize: 13, color: T.ink2, display: "flex", flexDirection: "column", gap: 7 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <b style={{ color: ob.switched ? T.ink : T.amber, fontWeight: 600 }}>{ob.title}</b>
                        <button type="button" onClick={toggleObservationOnNote} disabled={loading}
                          style={btnSm("secondary", { marginLeft: "auto", ...(phone ? { height: 40, padding: "0 12px", fontSize: 13.5 } : {}) })}>
                          {ob.button}
                        </button>
                      </div>
                      <div style={{ fontSize: 12.5, lineHeight: 1.45, color: ob.switched ? T.ink2 : T.amber }}>{ob.text}</div>
                      <div style={{ fontSize: 11.5, color: T.muted }}>Hub only — not copied into the note.</div>
                    </div>
                  );
                })()}

                {/* G2211 / B1 (Nov 5 2026) — HUB ONLY, never in the copied note: on or off and why,
                    and a one-tap Add / Remove that edits the note on screen (no regenerate).
                    Hidden on injection / procedure days, -25 and eye-code notes (server allowed:false). */}
                {(() => {
                  const ls = longitudinalSummary(result.longitudinal);
                  if (!ls) return null;
                  return (
                    <div data-testid="longitudinal" style={{ marginTop: 10, padding: "9px 12px", borderRadius: T.r, border: `1px solid ${T.line}`, background: T.paper, fontFamily: T.sans, fontSize: 13, color: T.ink2, display: "flex", flexDirection: "column", gap: 7 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <b style={{ color: T.ink, fontWeight: 600 }}>{ls.title}</b>
                        {ls.why && <span style={{ color: T.muted }}>{phone ? `(${ls.why})` : `· ${ls.why}`}</span>}
                        <button type="button" onClick={toggleLongitudinalOnNote} disabled={loading}
                          style={btnSm("secondary", { marginLeft: "auto", ...(phone ? { height: 40, padding: "0 12px", fontSize: 13.5 } : {}) })}>
                          {ls.button}
                        </button>
                      </div>
                      <div style={{ fontSize: 11.5, color: T.muted }}>Hub only — not copied into the note.</div>
                    </div>
                  );
                })()}

                {/* Comp exam reminder (Nov 5 2026, server OWN-RULE-044) — every final 92014 / 92004 note
                    without the injection-day strip (the strip shows the same text). HUB ONLY, never copied. */}
                {(() => {
                  const rem = compExamReminderFor(result);
                  if (!rem) return null;
                  return (
                    <div data-testid="comp-exam-reminder" style={{ marginTop: 10, padding: "8px 12px", borderRadius: T.r, border: `1px solid ${T.goldSoft}`, background: T.amberSoft, fontFamily: T.sans, fontSize: 12.5, lineHeight: 1.45, color: T.amber }}>
                      {rem}
                      <div style={{ fontSize: 11.5, color: T.muted, marginTop: 3 }}>Hub only — not copied into the note.</div>
                    </div>
                  );
                })()}

                {/* Wellpoint audit reminder (Nov 6 2026, server OWN-RULE-050) — Vabysmo billed today on
                    traditional Medicare or with no insurance written. HUB ONLY, never copied. */}
                {(() => {
                  const wp = wellpointReminderFor(result);
                  if (!wp) return null;
                  return (
                    <div data-testid="wellpoint-reminder" style={{ marginTop: 10, padding: "8px 12px", borderRadius: T.r, border: `1px solid ${T.goldSoft}`, background: T.amberSoft, fontFamily: T.sans, fontSize: 12.5, lineHeight: 1.45, color: T.amber }}>
                      {wp}
                      <div style={{ fontSize: 11.5, color: T.muted, marginTop: 3 }}>Hub only — not copied into the note.</div>
                    </div>
                  );
                })()}

                {phone && phoneFooter(newNote, "New note", copyNote, copied)}

                {/* Clinical advisor strip (Oct 29 2026) — under the note, above coverage.
                    Never copied; "+ Add" puts a line in the Plan. src/AdvisorStrip.jsx.
                    Nov 6 2026: + VRA trial cards and the study-patient reminder (src/lib/trialCard.js). */}
                <AdvisorStrip cards={[...advisorCards(noteBody, icd10Codes || []), ...buildTrialCards(noteBody, icd10Codes || [], trialRows)]} added={advisorAdded} onAdd={addAdvisorLine} onPrintPamphlet={printIrdPamphlet} />

                {/* R5 (Dec 2026): coverage lookup failed → a visible card, never silence. */}
                {result.coverageUnavailable && (
                  <div data-testid="coverage-unavailable" style={{ marginTop: 12, padding: "10px 12px", borderRadius: 8, background: T.amberSoft, border: `1px solid ${T.amber}`, color: T.ink, fontSize: 13.5 }}>
                    <b style={{ color: T.amber }}>Coverage check unavailable.</b> {result.coverageUnavailable.replace(/^Coverage check unavailable\s*[—-]\s*/, "")}
                  </div>
                )}

                {/* Coverage reference(s) — server appends these to the note text */}
                {Array.isArray(result.coverage) && result.coverage.length > 0
                  ? <CoverageCards cards={result.coverage} notes={coverageCardNotes(result.coverage)} />
                  : coverageBlocks.map((blk, i) => renderCoverageCard(blk, i))}

                {/* Coding additions */}
                {result.changes?.filter(c => c && c !== "None needed").length > 0 && (
                  <div style={field({ marginTop: 12 })}>
                    <div style={{ fontSize: 13.5, color: T.ink, fontWeight: 600, marginBottom: 6 }}>Billing additions</div>
                    {result.changes.filter(c => c && c !== "None needed").map((c, i) => (
                      <div key={i} style={{ fontSize: 13, color: T.ink2, paddingLeft: 16, position: "relative", marginBottom: 3, lineHeight: 1.5 }}>
                        <span style={{ position: "absolute", left: 0, color: T.green }}>&#10003;</span>{c}
                      </div>
                    ))}
                  </div>
                )}

                <div className="vra-row2" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginTop: 12 }}>
                {/* ── Auto-generated Patient Education ──────────────── */}
                {(() => {
                  try {
                  const fullText = (note || "") + "\n" + (result.note || "");
                  const detectedLang = detectLanguage(fullText);
                  // Match handouts against ONLY the generated note (assessment/plan) + ICD codes
                  // — NOT the raw dictation input, which may mention conditions from history
                  // that aren't the focus of today's visit
                  const matched = matchHandouts(result.note || "", icd10Codes || []);
                  const detectedDrops = detectDropsFromPlan(result.note || "");
                  if (matched.length === 0 && detectedDrops.length === 0) return null;
                  return (
                    <div style={field({ gridColumn: "1 / -1" })}>
                      {(() => { const eduLang = eduLangOverride || detectedLang; return (<>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8, flexWrap: "wrap", gap: 8 }}>
                        <div style={{ fontSize: 13.5, color: T.ink, fontWeight: 600 }}>
                          Patient Education — auto-matched from this note
                        </div>
                        <div style={{ display: "flex", gap: 3 }}>
                          {[{id:"en",label:"EN"},{id:"es",label:"ES"},{id:"vi",label:"VI"},{id:"pt",label:"PT"}].map(l => (
                            <button key={l.id} onClick={() => setEduLangOverride(l.id === detectedLang ? null : l.id)}
                              style={{ background: (eduLangOverride || detectedLang) === l.id ? T.accent : "transparent", color: (eduLangOverride || detectedLang) === l.id ? T.onAccent : T.muted, border: `1px solid ${(eduLangOverride || detectedLang) === l.id ? T.accent : T.line}`, borderRadius: 4, padding: "2px 7px", fontSize: 11, fontFamily: T.mono, fontWeight: 700, cursor: "pointer" }}>
                              {l.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div style={{ fontSize: 13, color: T.ink2, marginBottom: 10, lineHeight: 1.5 }}>
                        {matched.length > 0 && <span>{matched.length} handout{matched.length !== 1 ? "s" : ""} matched — select which to include:</span>}
                        {matched.length > 0 && detectedDrops.length > 0 && <span> &bull; </span>}
                        {detectedDrops.length > 0 && <span>{detectedDrops.length} drop{detectedDrops.length !== 1 ? "s" : ""} detected</span>}
                      </div>
                      {matched.length > 0 && (
                        <div style={{ marginBottom: 10 }}>
                          {matched.map(h => {
                            const isChecked = !uncheckedHandouts.has(h.id);
                            return (
                              <label key={h.id} style={{ display: "inline-flex", alignItems: "center", gap: 5, background: isChecked ? T.surface : T.paper, border: `1px solid ${isChecked ? T.line : T.line}`, borderRadius: 6, padding: "4px 10px", fontSize: 12.5, color: isChecked ? T.ink : T.muted, marginRight: 6, marginBottom: 4, cursor: "pointer", opacity: isChecked ? 1 : 0.6 }}>
                                <input type="checkbox" checked={isChecked} onChange={() => {
                                  setUncheckedHandouts(prev => {
                                    const next = new Set(prev);
                                    if (next.has(h.id)) next.delete(h.id); else next.add(h.id);
                                    return next;
                                  });
                                }} style={{ accentColor: T.accent }} />
                                {h.title[eduLang] || h.title.en}
                              </label>
                            );
                          })}
                        </div>
                      )}
                      {detectedDrops.length > 0 && (
                        <div style={{ marginBottom: 10 }}>
                          <div style={{ fontSize: 12.5, color: T.muted, marginBottom: 4 }}>Detected drops:</div>
                          {detectedDrops.map((d, i) => (
                            <span key={i} style={{ display: "inline-block", background: T.surface, border: `1px solid ${T.line}`, borderRadius: 6, padding: "3px 10px", fontSize: 12.5, color: T.green, marginRight: 6, marginBottom: 4 }}>
                              {d.name} {d.schedule} {d.eye}
                            </span>
                          ))}
                        </div>
                      )}
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        {matched.length > 0 && (() => {
                          const selected = matched.filter(h => !uncheckedHandouts.has(h.id));
                          return selected.length > 0 && (
                          <button
                            onClick={async () => {
                              try {
                                const payload = {
                                  handouts: selected.map(h => ({
                                    title: h.title[eduLang] || h.title.en,
                                    content: h.content[eduLang] || h.content.en,
                                  })),
                                  lang: eduLang,
                                };
                                const res = await fetch(`${API_BASE}/api/education-pdf`, {
                                  method: "POST",
                                  headers: { "Content-Type": "application/json" },
                                  body: JSON.stringify(payload),
                                });
                                if (!res.ok) throw new Error("PDF generation failed");
                                const blob = await res.blob();
                                const url = URL.createObjectURL(blob);
                                const a = document.createElement("a");
                                a.href = url;
                                a.download = "Patient_Education.pdf";
                                a.click();
                                URL.revokeObjectURL(url);
                              } catch (e) {
                                console.error("PDF download error:", e);
                                // Fallback to HTML print
                                const html = generateEducationPrintHTML(selected, eduLang);
                                const win = window.open("", "_blank");
                                win.document.write(html);
                                win.document.close();
                                setTimeout(() => win.print(), 400);
                              }
                            }}
                            style={btnSm("primary")}
                          >
                            Download {selected.length === 1 ? "1 Handout" : `${selected.length} Handouts`} PDF ({(eduLang || "en").toUpperCase()})
                          </button>
                          );
                        })()}
                        {detectedDrops.length > 0 && (
                          <button
                            onClick={() => { setAutoDrops(detectedDrops); setAutoLang(detectedLang); setTab("drops"); }}
                            style={btnSm("secondary", { color: T.green })}
                          >
                            Print Drop Schedule ({(detectedLang || "en").toUpperCase()})
                          </button>
                        )}
                      </div>
                      </>); })()}
                    </div>
                  );
                  } catch (e) { console.error("Education matcher error:", e); return null; }
                })()}
                </div>
              </div>
              );
            })()}
            </>)}
          </div>
        )}

        {/* ── EXAMPLES TAB ───────────────────────────────────────── */}
        {tab === "examples" && (
          <div>
            {saveNoteEl}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
              <div>
                <div style={{ fontSize: "0.9rem", fontWeight: 700, color: S.bright }}>Reference Examples</div>
                <div style={{ fontSize: "0.72rem", color: S.muted, marginTop: 2 }}>These teach the AI your note style. More examples = better output.</div>
              </div>
              <button onClick={() => { setShowAddExample(!showAddExample); setNewExample({ label: "", shorthand: "" }); }} style={btnStyle(T.accent, T.onAccent, { padding: "7px 16px" })}>
                {showAddExample ? "Cancel" : "+ Add Example"}
              </button>
            </div>

            {/* Add form */}
            {showAddExample && (
              <div style={{ background: S.card, border: `1px solid ${S.accent}`, borderRadius: 8, padding: 16, marginBottom: 16 }}>
                <div style={{ fontSize: "0.8rem", color: S.accentLight, fontWeight: 600, marginBottom: 10 }}>New Example</div>
                <div style={{ marginBottom: 8 }}>
                  <label style={{ fontSize: "0.66rem", color: S.muted, display: "block", marginBottom: 3 }}>Label (e.g. "DME — injection visit")</label>
                  <input value={newExample.label} onChange={e => setNewExample(p => ({ ...p, label: e.target.value }))} style={inputStyle()} placeholder="Visit type description" />
                </div>
                <div style={{ marginBottom: 10 }}>
                  <label style={{ fontSize: "0.66rem", color: S.muted, display: "block", marginBottom: 3 }}>Full note (the way you want the output to look)</label>
                  <textarea value={newExample.shorthand} onChange={e => setNewExample(p => ({ ...p, shorthand: e.target.value }))} rows={8} placeholder="Paste a complete A/P note example..." style={inputStyle({ resize: "vertical", lineHeight: 1.5 })} />
                </div>
                <button onClick={addExample} disabled={!newExample.label.trim() || !newExample.shorthand.trim()} style={btnStyle(!newExample.label.trim() || !newExample.shorthand.trim() ? T.accentSoft : T.green, !newExample.label.trim() || !newExample.shorthand.trim() ? T.muted : T.onAccent)}>
                  Save Example
                </button>
              </div>
            )}

            {/* Example list */}
            {examples.map(ex => (
              <div key={ex.id} style={{ background: S.card, border: `1px solid ${S.border}`, borderRadius: 8, padding: "12px 14px", marginBottom: 8 }}>
                {editingExample?.id === ex.id ? (
                  <div>
                    <input value={editingExample.label} onChange={e => setEditingExample(p => ({ ...p, label: e.target.value }))} style={inputStyle({ marginBottom: 8 })} />
                    <textarea value={editingExample.shorthand} onChange={e => setEditingExample(p => ({ ...p, shorthand: e.target.value }))} rows={6} style={inputStyle({ resize: "vertical", lineHeight: 1.5, marginBottom: 8 })} />
                    <div style={{ display: "flex", gap: 6 }}>
                      <button onClick={saveEditingExample} style={btnStyle(T.green, T.onAccent, { fontSize: "0.68rem", padding: "4px 10px" })}>Save</button>
                      <button onClick={() => setEditingExample(null)} style={btnStyle("transparent", S.muted, { fontSize: "0.68rem", padding: "4px 10px", border: `1px solid ${S.border}` })}>Cancel</button>
                    </div>
                  </div>
                ) : (
                  <div>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                      <span style={{ background: T.accentSoft, color: S.accentLight, padding: "3px 10px", borderRadius: 4, fontSize: "0.76rem", fontWeight: 700 }}>{ex.label}</span>
                      <div style={{ display: "flex", gap: 4 }}>
                        <button onClick={() => setEditingExample({ ...ex })} style={btnStyle("transparent", S.muted, { fontSize: "0.64rem", padding: "3px 8px", border: `1px solid ${S.border}` })}>Edit</button>
                        {!ex.builtin && <button onClick={() => deleteExample(ex.id)} style={btnStyle("transparent", T.red, { fontSize: "0.64rem", padding: "3px 8px", border: `1px solid ${T.red}` })}>Del</button>}
                      </div>
                    </div>
                    <div style={{ fontSize: "0.75rem", color: T.muted, lineHeight: 1.5, whiteSpace: "pre-wrap", maxHeight: 120, overflowY: "auto", fontFamily: S.mono }}>
                      {ex.shorthand}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* ── RULES TAB ──────────────────────────────────────────── */}
        {tab === "rules" && (
          <div>
            {saveNoteEl}
            {/* Injection-day visit code default (Nov 5 2026) — this doctor's own; never shared with partners. */}
            <div style={field({ marginBottom: 16 })}>
              <div style={{ fontSize: 13.5, fontWeight: 600, color: T.ink }}>Injection-day visit code — my default</div>
              <div style={{ fontSize: 12.5, color: T.muted, margin: "2px 0 8px", lineHeight: 1.45 }}>
                Used on injection days unless you type a code word ("eye code", "99214") or tap the toggle on the note page. E/M = 99214-25; Eye code = 92014-25 (92004-25 new), no MDM sentence. Auto: E/M before Jan 1 2027 and for new patients; from Jan 1 2027 the eye code for established patients with traditional Medicare (alone, with a Medigap / Tricare for Life or MassHealth secondary), Harvard Pilgrim commercial or Tufts commercial / Together / One Care; E/M for every other or unclear insurance. Your own setting — partners keep theirs.
              </div>
              <div role="group" aria-label="Injection-day visit code default" style={{ display: "inline-flex", flexWrap: "wrap", background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.r, padding: 2 }}>
                {[["em", DEFAULT_LABELS.em], ["eye", DEFAULT_LABELS.eye], ["auto", DEFAULT_LABELS.auto]].map(([f, label]) => (
                  <button key={f} type="button" disabled={saveMode !== "ok" || injSaving === "saving"} onClick={() => saveInjDefault(f)} aria-pressed={injDefault === f} style={{
                    height: 30, padding: "0 12px", borderRadius: 4, border: "none", whiteSpace: "nowrap",
                    background: injDefault === f ? T.accent : "transparent", color: injDefault === f ? T.onAccent : T.ink2,
                    fontFamily: T.sans, fontSize: 13, fontWeight: injDefault === f ? 500 : 400, cursor: saveMode === "ok" ? "pointer" : "default",
                  }}>
                    {label}
                  </button>
                ))}
              </div>
              {injSaving === "saved" && <span style={{ marginLeft: 10, fontSize: 12, color: T.green }}>Saved</span>}
              {injSaving === "failed" && <span style={{ marginLeft: 10, fontSize: 12, color: T.red }}>Not saved — try again</span>}
            </div>
            {/* G2211 / B1 default (Nov 5 2026) — this doctor's own; never shared with partners. */}
            <div data-testid="longitudinal-default" style={field({ marginBottom: 16 })}>
              <div style={{ fontSize: 13.5, fontWeight: 600, color: T.ink }}>G2211 / B1 — my default</div>
              <div style={{ fontSize: 12.5, color: T.muted, margin: "2px 0 8px", lineHeight: 1.45 }}>
                Used on office E/M visits that qualify, unless you type "no G2211" / "add G2211" (or B1) or tap the toggle on the note page. From Jan 1 2027 G2211 is billed as modifier B1 on the E/M (99214-B1). Never on an injection or procedure day, with -25 or with an eye code. Your own setting — partners keep theirs.
              </div>
              <div role="group" aria-label="G2211 / B1 default" style={{ display: "inline-flex", flexWrap: "wrap", background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.r, padding: 2 }}>
                {LONG_DEFAULTS.map((d) => (
                  <button key={d} type="button" disabled={saveMode !== "ok" || lgSaving === "saving"} onClick={() => saveLgDefault(d)} aria-pressed={lgDefault === d} style={{
                    minHeight: 30, padding: "4px 12px", borderRadius: 4, border: "none", textAlign: "left",
                    background: lgDefault === d ? T.accent : "transparent", color: lgDefault === d ? T.onAccent : T.ink2,
                    fontFamily: T.sans, fontSize: 13, fontWeight: lgDefault === d ? 500 : 400, cursor: saveMode === "ok" ? "pointer" : "default",
                  }}>
                    {LONG_DEFAULT_LABELS[d]}
                  </button>
                ))}
              </div>
              {lgSaving === "saved" && <span style={{ marginLeft: 10, fontSize: 12, color: T.green }}>Saved</span>}
              {lgSaving === "failed" && <span style={{ marginLeft: 10, fontSize: 12, color: T.red }}>Not saved — try again</span>}
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
              <div>
                <div style={{ fontSize: "0.9rem", fontWeight: 700, color: S.bright }}>Expansion Rules</div>
                <div style={{ fontSize: "0.72rem", color: S.muted, marginTop: 2 }}>Auto-applied to counseling language. No API call needed.</div>
              </div>
              <button onClick={() => { setShowAddRule(!showAddRule); setNewRule({ trigger: "", expansion: "", type: "inline" }); }} style={btnStyle(T.accent, T.onAccent, { padding: "7px 16px" })}>
                {showAddRule ? "Cancel" : "+ Add Rule"}
              </button>
            </div>

            {showAddRule && (
              <div style={{ background: S.card, border: `1px solid ${S.accent}`, borderRadius: 8, padding: 16, marginBottom: 16 }}>
                <div style={{ fontSize: "0.8rem", color: S.accentLight, fontWeight: 600, marginBottom: 10 }}>New Rule</div>
                <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
                  <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: "0.76rem", color: S.text, cursor: "pointer" }}>
                    <input type="radio" name="newRuleType" checked={newRule.type === "inline"} onChange={() => setNewRule(p => ({ ...p, type: "inline" }))} /> Inline
                  </label>
                  <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: "0.76rem", color: S.text, cursor: "pointer" }}>
                    <input type="radio" name="newRuleType" checked={newRule.type === "plan"} onChange={() => setNewRule(p => ({ ...p, type: "plan" }))} /> Plan-appended
                  </label>
                </div>
                <div style={{ marginBottom: 8 }}>
                  <label style={{ fontSize: "0.66rem", color: S.muted, display: "block", marginBottom: 3 }}>
                    {newRule.type === "inline" ? "Trigger term" : "Trigger terms (comma-separated)"}
                  </label>
                  <input value={newRule.trigger} onChange={e => setNewRule(p => ({ ...p, trigger: e.target.value }))} placeholder={newRule.type === "inline" ? "e.g. DME" : "e.g. RD, PVD"} style={inputStyle()} />
                </div>
                <div style={{ marginBottom: 10 }}>
                  <label style={{ fontSize: "0.66rem", color: S.muted, display: "block", marginBottom: 3 }}>Expansion text</label>
                  <textarea value={newRule.expansion} onChange={e => setNewRule(p => ({ ...p, expansion: e.target.value }))} rows={2} placeholder="The text that replaces or is appended..." style={inputStyle({ resize: "vertical", lineHeight: 1.5 })} />
                </div>
                <button onClick={addRule} disabled={!newRule.trigger.trim() || !newRule.expansion.trim()} style={btnStyle(!newRule.trigger.trim() || !newRule.expansion.trim() ? T.accentSoft : T.green, !newRule.trigger.trim() || !newRule.expansion.trim() ? T.muted : T.onAccent)}>
                  Save Rule
                </button>
              </div>
            )}

            {/* Inline rules */}
            <div style={{ marginBottom: 20 }}>
              <div style={{ fontSize: "0.7rem", color: S.muted, fontWeight: 600, marginBottom: 8, borderBottom: `1px solid ${S.border}`, paddingBottom: 4 }}>
                Inline Replacements ({inlineRules.length})
              </div>
              {inlineRules.map(rule => (
                <div key={rule.id} style={{ background: S.card, border: `1px solid ${S.border}`, borderRadius: 6, padding: "10px 12px", marginBottom: 6 }}>
                  {editingRule?.id === rule.id ? (
                    <div>
                      <div style={{ display: "flex", gap: 8, marginBottom: 6 }}>
                        <input value={editingRule.trigger} onChange={e => setEditingRule(p => ({ ...p, trigger: e.target.value }))} style={inputStyle({ flex: "0 0 120px" })} />
                        <input value={editingRule.expansion} onChange={e => setEditingRule(p => ({ ...p, expansion: e.target.value }))} style={inputStyle({ flex: 1 })} />
                      </div>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button onClick={saveEditingRule} style={btnStyle(T.green, T.onAccent, { fontSize: "0.68rem", padding: "4px 10px" })}>Save</button>
                        <button onClick={() => setEditingRule(null)} style={btnStyle("transparent", S.muted, { fontSize: "0.68rem", padding: "4px 10px", border: `1px solid ${S.border}` })}>Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <span style={{ background: T.accentSoft, color: S.accentLight, padding: "2px 8px", borderRadius: 4, fontSize: "0.74rem", fontFamily: S.mono, fontWeight: 700 }}>{rule.trigger}</span>
                        <div style={{ fontSize: "0.78rem", color: T.muted, marginTop: 4, lineHeight: 1.4, wordBreak: "break-word" }}>{rule.expansion}</div>
                      </div>
                      <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                        <button onClick={() => setEditingRule({ ...rule })} style={btnStyle("transparent", S.muted, { fontSize: "0.64rem", padding: "3px 8px", border: `1px solid ${S.border}` })}>Edit</button>
                        {!rule.builtin && <button onClick={() => deleteRule(rule.id, "inline")} style={btnStyle("transparent", T.red, { fontSize: "0.64rem", padding: "3px 8px", border: `1px solid ${T.red}` })}>Del</button>}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>

            {/* Plan rules */}
            <div>
              <div style={{ fontSize: "0.7rem", color: S.muted, fontWeight: 600, marginBottom: 8, borderBottom: `1px solid ${S.border}`, paddingBottom: 4 }}>
                Plan-Appended ({planRules.length})
              </div>
              {planRules.map(rule => (
                <div key={rule.id} style={{ background: S.card, border: `1px solid ${S.border}`, borderRadius: 6, padding: "10px 12px", marginBottom: 6 }}>
                  {editingRule?.id === rule.id ? (
                    <div>
                      <div style={{ display: "flex", gap: 8, marginBottom: 6 }}>
                        <input value={editingRule.triggers} onChange={e => setEditingRule(p => ({ ...p, triggers: e.target.value }))} style={inputStyle({ flex: "0 0 160px" })} placeholder="RD, PVD, HST" />
                        <input value={editingRule.expansion} onChange={e => setEditingRule(p => ({ ...p, expansion: e.target.value }))} style={inputStyle({ flex: 1 })} />
                      </div>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button onClick={saveEditingRule} style={btnStyle(T.green, T.onAccent, { fontSize: "0.68rem", padding: "4px 10px" })}>Save</button>
                        <button onClick={() => setEditingRule(null)} style={btnStyle("transparent", S.muted, { fontSize: "0.68rem", padding: "4px 10px", border: `1px solid ${S.border}` })}>Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <span style={{ background: T.accentSoft, color: S.accentLight, padding: "2px 8px", borderRadius: 4, fontSize: "0.74rem", fontFamily: S.mono, fontWeight: 700 }}>{rule.triggers}</span>
                        <span style={{ fontSize: "0.64rem", color: S.muted, marginLeft: 6 }}>&#8594; appended under Plan</span>
                        <div style={{ fontSize: "0.78rem", color: T.muted, marginTop: 4, lineHeight: 1.4, wordBreak: "break-word" }}>{rule.expansion}</div>
                      </div>
                      <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                        <button onClick={() => setEditingRule({ ...rule })} style={btnStyle("transparent", S.muted, { fontSize: "0.64rem", padding: "3px 8px", border: `1px solid ${S.border}` })}>Edit</button>
                        {!rule.builtin && <button onClick={() => deleteRule(rule.id, "plan")} style={btnStyle("transparent", T.red, { fontSize: "0.64rem", padding: "3px 8px", border: `1px solid ${T.red}` })}>Del</button>}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ── MY INSTRUCTIONS TAB ─────────────────────────────────── */}
        {tab === "instructions" && (
          <div>
            {saveNoteEl}
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: "0.9rem", fontWeight: 700, color: S.bright }}>My Instructions</div>
              <div style={{ fontSize: "0.72rem", color: S.muted, marginTop: 2 }}>Tell Claude how you want your notes formatted. Write in plain English — these get sent directly to Claude with every note.</div>
            </div>
            <textarea
              value={customInstructions}
              onChange={e => setCustomInstructions(e.target.value)}
              placeholder={"Examples:\n- OCT-A review goes after OD and OS as a global statement for AMD patients\n- Never use ocriplasmin for VMT\n- Surgical history in reverse chronological order\n- Always mention AREDS2 for intermediate dry AMD\n- For PDT, RBA includes photosensitivity and systemic allergic reaction, NOT endophthalmitis/RD"}
              style={{
                ...inputStyle({ width: "100%", minHeight: 200 }),
                resize: "vertical",
                lineHeight: 1.6,
                fontSize: "0.82rem",
                fontFamily: "inherit",
              }}
            />
            <div style={{ fontSize: "0.68rem", color: S.muted, marginTop: 8 }}>
              Auto-saved to your profile. Changes apply to the next note you generate.
            </div>
          </div>
        )}

        {/* ── AI CODING TAB ────────────────────────────────────── */}
        {tab === "coding" && (
          <div style={{ maxWidth: 880, margin: "0 auto" }}>
            <AICodingAssistant showReimbursement={true} />
          </div>
        )}

        {/* ── RATE COMPARISON TAB ──────────────────────────────── */}
        {tab === "rates" && (
          <div style={{ maxWidth: 880, margin: "0 auto" }}>
            <RateComparison embedded />
          </div>
        )}

        {/* ── CAN WE INJECT TAB ──────────────────────────────── */}
        {tab === "inject" && (
          <div style={{ margin: "0 auto", maxWidth: "100%" }}>
            <iframe
              src={COVERAGE_URL}
              title="Can We Inject? — Coverage Lookup"
              style={{ border: "none", width: "100%", height: "calc(100vh - 160px)" }}
              allow="clipboard-write"
            />
          </div>
        )}

        {/* ── PATIENT EDUCATION TAB ──────────────────────────── */}
        {tab === "education" && (
          <PatientEducation embedded backLabel="Back to note" onBack={() => setTab("input")} />
        )}

        {/* ── EVIDENCE (OpenEvidence) TAB ──────────────────── */}
        {tab === "evidence" && (
          <div style={{ padding: "24px", maxWidth: 720, margin: "0 auto" }}>
            <div style={{ background: S.card, border: `1px solid ${S.border}`, borderRadius: 14, overflow: "hidden" }}>
              <div style={{ background: T.accent, padding: "16px 20px", display: "flex", alignItems: "center", gap: 12 }}>
                <span style={{ fontSize: "1.6rem" }}>📚</span>
                <div style={{ fontSize: "1rem", fontWeight: 700, color: T.onAccent, fontFamily: S.font }}>OpenEvidence — AI Clinical Literature Search</div>
              </div>
              <div style={{ padding: "18px 22px" }}>
                <div style={{ fontSize: "0.85rem", color: T.ink2, lineHeight: 1.55, marginBottom: 14 }}>
                  Evidence-based, peer-reviewed answers to clinical questions. Useful for quick lookups during a visit, complex case workups, and reviewing the latest literature on treatments and outcomes. Free for verified clinicians.
                </div>
                <div style={{ fontSize: "0.78rem", color: S.muted, marginBottom: 16, lineHeight: 1.5 }}>
                  Opens openevidence.com in a new tab. You'll need to be signed in to your OpenEvidence account. Each surgeon needs an individual account (sign up at openevidence.com if you don't have one).
                </div>
                <a
                  href="https://www.openevidence.com/"
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    display: "inline-block",
                    background: T.accent,
                    color: T.onAccent,
                    padding: "10px 22px",
                    borderRadius: 8,
                    textDecoration: "none",
                    fontFamily: S.font,
                    fontWeight: 600,
                    fontSize: "0.88rem",
                  }}
                >
                  Open OpenEvidence ↗
                </a>
              </div>
            </div>

            <div style={{ marginTop: 18, padding: "12px 16px", background: S.card, border: `1px dashed ${S.border}`, borderRadius: 10 }}>
              <div style={{ fontSize: "0.75rem", color: S.muted, fontWeight: 600, marginBottom: 6 }}>Examples to try</div>
              <div style={{ fontSize: "0.78rem", color: T.ink2, lineHeight: 1.6 }}>
                "Latest evidence for Vabysmo dosing intervals in nAMD" &middot; "PRP vs anti-VEGF for PDR — long-term outcomes" &middot; "Best management of post-vitrectomy hypotony" &middot; "Pneumatic retinopexy success rates by detachment configuration"
              </div>
            </div>
          </div>
        )}

        {/* ── AUTO DROP SCHEDULE (pre-populated from note) ────── */}
        {tab === "drops" && (
          <DropSchedule
            embedded
            backLabel={result ? "Output" : "Back to note"}
            onBack={() => setTab(result ? "output" : "input")}
            initialDrops={autoDrops}
            initialLang={autoLang}
          />
        )}

        {/* ── ROBOCALL TAB (MR only) ─────────────────────────── */}
        {tab === "robocall" && surgeon && surgeon.hasRobocall && (
          <OpNoteDictator embedded backLabel="Output" onBack={() => setTab("output")} />
        )}

        {/* ── LEGACY CODES TAB (hidden, kept for reference) ─── */}
        {false && tab === "codes" && (() => {
          const ICD10_DB = [
            { cat: "AMD", code: "H35.3110", desc: "Unspecified stage (OD)" },
            { cat: "AMD", code: "H35.3111", desc: "Early dry AMD (OD)" },
            { cat: "AMD", code: "H35.3112", desc: "Intermediate dry AMD (OD)" },
            { cat: "AMD", code: "H35.3113", desc: "Advanced atrophic, foveal-sparing GA (OD)" },
            { cat: "AMD", code: "H35.3114", desc: "Advanced atrophic, subfoveal GA (OD)" },
            { cat: "AMD", code: "H35.3120", desc: "Unspecified stage (OS)" },
            { cat: "AMD", code: "H35.3121", desc: "Early dry AMD (OS)" },
            { cat: "AMD", code: "H35.3122", desc: "Intermediate dry AMD (OS)" },
            { cat: "AMD", code: "H35.3123", desc: "Advanced atrophic, foveal-sparing GA (OS)" },
            { cat: "AMD", code: "H35.3124", desc: "Advanced atrophic, subfoveal GA (OS)" },
            { cat: "AMD", code: "H35.3130", desc: "Unspecified stage (OU)" },
            { cat: "AMD", code: "H35.3131", desc: "Early dry AMD (OU)" },
            { cat: "AMD", code: "H35.3132", desc: "Intermediate dry AMD (OU)" },
            { cat: "AMD", code: "H35.3133", desc: "Advanced atrophic, foveal-sparing GA (OU)" },
            { cat: "AMD", code: "H35.3134", desc: "Advanced atrophic, subfoveal GA (OU)" },
            { cat: "AMD", code: "H35.3210", desc: "Stage unspecified (OD)" },
            { cat: "AMD", code: "H35.3211", desc: "Active CNV— use when injecting anti-VEGF (OD)" },
            { cat: "AMD", code: "H35.3212", desc: "Inactive/involuted CNV (OD)" },
            { cat: "AMD", code: "H35.3213", desc: "Inactive scar (OD)" },
            { cat: "AMD", code: "H35.3220", desc: "Stage unspecified (OS)" },
            { cat: "AMD", code: "H35.3221", desc: "Active CNV— use when injecting anti-VEGF (OS)" },
            { cat: "AMD", code: "H35.3222", desc: "Inactive/involuted CNV (OS)" },
            { cat: "AMD", code: "H35.3223", desc: "Inactive scar (OS)" },
            { cat: "AMD", code: "H35.3230", desc: "Stage unspecified (OU)" },
            { cat: "AMD", code: "H35.3231", desc: "Active CNV— use when injecting anti-VEGF (OU)" },
            { cat: "AMD", code: "H35.3232", desc: "Inactive/involuted CNV (OU)" },
            { cat: "AMD", code: "H35.3233", desc: "Inactive scar (OU)" },
            { cat: "AMD", code: "H35.361", desc: "Drusen of macula (OD)" },
            { cat: "AMD", code: "H35.362", desc: "Drusen of macula (OS)" },
            { cat: "AMD", code: "H35.363", desc: "Drusen of macula (OU)" },
            { cat: "Anterior Segment", code: "H20.051", desc: "Hypopyon (OD)" },
            { cat: "Anterior Segment", code: "H20.052", desc: "Hypopyon (OS)" },
            { cat: "Anterior Segment", code: "H20.053", desc: "Hypopyon (OU)" },
            { cat: "Anterior Segment", code: "H21.01", desc: "Hyphema (OD)" },
            { cat: "Anterior Segment", code: "H21.02", desc: "Hyphema (OS)" },
            { cat: "Anterior Segment", code: "H21.03", desc: "Hyphema (OU)" },
            { cat: "Anterior Segment", code: "H21.82", desc: "Plateau iris syndrome (post-iridectomy)" },
            { cat: "Anterior Segment", code: "H27.111", desc: "Lens subluxation (OD)" },
            { cat: "Anterior Segment", code: "H27.112", desc: "Lens subluxation (OS)" },
            { cat: "Anterior Segment", code: "H27.113", desc: "Lens subluxation (OU)" },
            { cat: "Anterior Segment", code: "H40.131", desc: "pigmentary glaucoma (OD)" },
            { cat: "Anterior Segment", code: "H40.132", desc: "pigmentary glaucoma (OS)" },
            { cat: "Anterior Segment", code: "H40.133", desc: "pigmentary glaucoma (OU)" },
            { cat: "Artery Occlusion", code: "G45.3", desc: "Amaurosis fugax (transient monocular visual loss — vascular)" },
            { cat: "Artery Occlusion", code: "H34.11", desc: "CRAO (OD)" },
            { cat: "Artery Occlusion", code: "H34.12", desc: "CRAO (OS)" },
            { cat: "Artery Occlusion", code: "H34.13", desc: "CRAO (OU)" },
            { cat: "Artery Occlusion", code: "H34.211", desc: "Partial retinal artery occlusion / Hollenhorst plaque (OD)" },
            { cat: "Artery Occlusion", code: "H34.212", desc: "Partial retinal artery occlusion / Hollenhorst plaque (OS)" },
            { cat: "Artery Occlusion", code: "H34.213", desc: "Partial retinal artery occlusion / Hollenhorst plaque (OU)" },
            { cat: "Artery Occlusion", code: "H34.231", desc: "BRAO (OD)" },
            { cat: "Artery Occlusion", code: "H34.232", desc: "BRAO (OS)" },
            { cat: "Artery Occlusion", code: "H34.233", desc: "BRAO (OU)" },
            { cat: "Artery Occlusion", code: "H34.9", desc: "Unspecified retinal vascular occlusion" },
            { cat: "Cataract & Lens", code: "H25.011", desc: "Cortical cataract (OD)" },
            { cat: "Cataract & Lens", code: "H25.012", desc: "Cortical cataract (OS)" },
            { cat: "Cataract & Lens", code: "H25.013", desc: "Cortical cataract (OU)" },
            { cat: "Cataract & Lens", code: "H25.041", desc: "Posterior subcapsular cataract (PSC) (OD)" },
            { cat: "Cataract & Lens", code: "H25.042", desc: "Posterior subcapsular cataract (PSC) (OS)" },
            { cat: "Cataract & Lens", code: "H25.043", desc: "Posterior subcapsular cataract (PSC) (OU)" },
            { cat: "Cataract & Lens", code: "H25.11", desc: "Nuclear sclerotic cataract (OD)" },
            { cat: "Cataract & Lens", code: "H25.12", desc: "Nuclear sclerotic cataract (OS)" },
            { cat: "Cataract & Lens", code: "H25.13", desc: "Nuclear sclerotic cataract (OU)" },
            { cat: "Cataract & Lens", code: "H25.9", desc: "Unspecified age-related cataract" },
            { cat: "Cataract & Lens", code: "H26.001", desc: "Infantile/congenital cataract (OD)" },
            { cat: "Cataract & Lens", code: "H26.002", desc: "Infantile/congenital cataract (OS)" },
            { cat: "Cataract & Lens", code: "H26.003", desc: "Infantile/congenital cataract (OU)" },
            { cat: "Cataract & Lens", code: "H26.9", desc: "Unspecified cataract" },
            { cat: "Cataract & Lens", code: "H27.00", desc: "Aphakia" },
            { cat: "Cataract & Lens", code: "H27.121", desc: "Anterior dislocation of lens (OD)" },
            { cat: "Cataract & Lens", code: "H27.122", desc: "Anterior dislocation of lens (OS)" },
            { cat: "Cataract & Lens", code: "H27.123", desc: "Anterior dislocation of lens (OU)" },
            { cat: "Cataract & Lens", code: "H59.021", desc: "Retained lens fragments after cataract surgery (OD)" },
            { cat: "Cataract & Lens", code: "H59.022", desc: "Retained lens fragments after cataract surgery (OS)" },
            { cat: "Cataract & Lens", code: "H59.023", desc: "Retained lens fragments after cataract surgery (OU)" },
            { cat: "Cataract & Lens", code: "H59.031", desc: "CME following cataract surgery (OD)" },
            { cat: "Cataract & Lens", code: "H59.032", desc: "CME following cataract surgery (OS)" },
            { cat: "Cataract & Lens", code: "H59.033", desc: "CME following cataract surgery (OU)" },
            { cat: "Cataract & Lens", code: "T85.22xA", desc: "Displaced IOL (dislocated IOL)" },
            { cat: "Cataract & Lens", code: "Z96.1", desc: "Pseudophakia (IOL implant status)" },
            { cat: "Choroidal", code: "H30.91", desc: "Chorioretinal inflammation unspecified (OD)" },
            { cat: "Choroidal", code: "H30.92", desc: "Chorioretinal inflammation unspecified (OS)" },
            { cat: "Choroidal", code: "H30.93", desc: "Chorioretinal inflammation unspecified (OU)" },
            { cat: "Choroidal", code: "H31.011", desc: "Macula scars of posterior pole (post-inflammatory/post-traumatic) (OD)" },
            { cat: "Choroidal", code: "H31.012", desc: "Macula scars of posterior pole (post-inflammatory/post-traumatic) (OS)" },
            { cat: "Choroidal", code: "H31.013", desc: "Macula scars of posterior pole (post-inflammatory/post-traumatic) (OU)" },
            { cat: "Choroidal", code: "H31.021", desc: "Solar retinopathy (OD)" },
            { cat: "Choroidal", code: "H31.022", desc: "Solar retinopathy (OS)" },
            { cat: "Choroidal", code: "H31.023", desc: "Solar retinopathy (OU)" },
            { cat: "Choroidal", code: "H31.21", desc: "Choroideremia (OD)" },
            { cat: "Choroidal", code: "H31.22", desc: "Choroideremia (OS)" },
            { cat: "Choroidal", code: "H31.23", desc: "Choroideremia (OU)" },
            { cat: "Choroidal", code: "H31.301", desc: "Choroidal hemorrhage unspecified (OD)" },
            { cat: "Choroidal", code: "H31.302", desc: "Choroidal hemorrhage unspecified (OS)" },
            { cat: "Choroidal", code: "H31.303", desc: "Choroidal hemorrhage unspecified (OU)" },
            { cat: "Choroidal", code: "H31.321", desc: "Choroidal rupture (OD)" },
            { cat: "Choroidal", code: "H31.322", desc: "Choroidal rupture (OS)" },
            { cat: "Choroidal", code: "H31.323", desc: "Choroidal rupture (OU)" },
            { cat: "Choroidal", code: "H31.411", desc: "Hemorrhagic choroidal detachment (OD)" },
            { cat: "Choroidal", code: "H31.412", desc: "Hemorrhagic choroidal detachment (OS)" },
            { cat: "Choroidal", code: "H31.413", desc: "Hemorrhagic choroidal detachment (OU)" },
            { cat: "Choroidal", code: "H31.421", desc: "Serous choroidal detachment (OD)" },
            { cat: "Choroidal", code: "H31.422", desc: "Serous choroidal detachment (OS)" },
            { cat: "Choroidal", code: "H31.423", desc: "Serous choroidal detachment (OU)" },
            { cat: "Choroidal", code: "H59.811", desc: "Chorioretinal scars after surgery for detachment (OD)" },
            { cat: "Choroidal", code: "H59.812", desc: "Chorioretinal scars after surgery for detachment (OS)" },
            { cat: "Choroidal", code: "H59.813", desc: "Chorioretinal scars after surgery for detachment (OU)" },
            { cat: "Cornea & External", code: "H04.121", desc: "Dry eye (OD)" },
            { cat: "Cornea & External", code: "H04.122", desc: "Dry eye (OS)" },
            { cat: "Cornea & External", code: "H04.123", desc: "Dry eye (OU)" },
            { cat: "Cornea & External", code: "H10.011", desc: "Acute follicular conjunctivitis (OD)" },
            { cat: "Cornea & External", code: "H10.012", desc: "Acute follicular conjunctivitis (OS)" },
            { cat: "Cornea & External", code: "H10.013", desc: "Acute follicular conjunctivitis (OU)" },
            { cat: "Cornea & External", code: "H11.051", desc: "Pterygium (OD)" },
            { cat: "Cornea & External", code: "H11.052", desc: "Pterygium (OS)" },
            { cat: "Cornea & External", code: "H11.053", desc: "Pterygium (OU)" },
            { cat: "Cornea & External", code: "H16.01", desc: "Corneal ulcer (OD)" },
            { cat: "Cornea & External", code: "H16.02", desc: "Corneal ulcer (OS)" },
            { cat: "Cornea & External", code: "H16.03", desc: "Corneal ulcer (OU)" },
            { cat: "Cornea & External", code: "H16.031", desc: "Corneal abscess (OD)" },
            { cat: "Cornea & External", code: "H16.032", desc: "Corneal abscess (OS)" },
            { cat: "Cornea & External", code: "H16.033", desc: "Corneal abscess (OU)" },
            { cat: "Cornea & External", code: "H16.111", desc: "HSV keratitis (code B00.52 too) (OD)" },
            { cat: "Cornea & External", code: "H16.112", desc: "HSV keratitis (code B00.52 too) (OS)" },
            { cat: "Cornea & External", code: "H16.113", desc: "HSV keratitis (code B00.52 too) (OU)" },
            { cat: "Cornea & External", code: "H18.601", desc: "Keratoconus (OD)" },
            { cat: "Cornea & External", code: "H18.602", desc: "Keratoconus (OS)" },
            { cat: "Cornea & External", code: "H18.603", desc: "Keratoconus (OU)" },
            { cat: "Cornea & External", code: "S05.01xA", desc: "Corneal abrasion, initial encounter" },
            { cat: "Cornea & External", code: "T15.01xA", desc: "Corneal foreign body (OD)" },
            { cat: "Cornea & External", code: "T15.02xA", desc: "Corneal foreign body (OS)" },
            { cat: "Degenerative Myopia", code: "H44.2A1", desc: "Degenerative myopia with choroidal neovascularization (OD)" },
            { cat: "Degenerative Myopia", code: "H44.2A2", desc: "Degenerative myopia with choroidal neovascularization (OS)" },
            { cat: "Degenerative Myopia", code: "H44.2A3", desc: "Degenerative myopia with choroidal neovascularization (OU)" },
            { cat: "Degenerative Myopia", code: "H44.2B1", desc: "Degenerative myopia with macular hole (OD)" },
            { cat: "Degenerative Myopia", code: "H44.2B2", desc: "Degenerative myopia with macular hole (OS)" },
            { cat: "Degenerative Myopia", code: "H44.2B3", desc: "Degenerative myopia with macular hole (OU)" },
            { cat: "Degenerative Myopia", code: "H44.2C1", desc: "Degenerative myopia with retinal detachment (OD)" },
            { cat: "Degenerative Myopia", code: "H44.2C2", desc: "Degenerative myopia with retinal detachment (OS)" },
            { cat: "Degenerative Myopia", code: "H44.2C3", desc: "Degenerative myopia with retinal detachment (OU)" },
            { cat: "Degenerative Myopia", code: "H44.2D1", desc: "Degenerative myopia with foveoschisis (OD)" },
            { cat: "Degenerative Myopia", code: "H44.2D2", desc: "Degenerative myopia with foveoschisis (OS)" },
            { cat: "Degenerative Myopia", code: "H44.2D3", desc: "Degenerative myopia with foveoschisis (OU)" },
            { cat: "Degenerative Myopia", code: "H44.2E1", desc: "Degenerative myopia with other maculopathy (OD)" },
            { cat: "Degenerative Myopia", code: "H44.2E2", desc: "Degenerative myopia with other maculopathy (OS)" },
            { cat: "Degenerative Myopia", code: "H44.2E3", desc: "Degenerative myopia with other maculopathy (OU)" },
            { cat: "Diabetic", code: "E10.3111", desc: "T1DM Unspecified DR with DME (OD)" },
            { cat: "Diabetic", code: "E10.3112", desc: "T1DM Unspecified DR with DME (OS)" },
            { cat: "Diabetic", code: "E10.3113", desc: "T1DM Unspecified DR with DME (OU)" },
            { cat: "Diabetic", code: "E10.3191", desc: "T1DM Unspecified DR without DME (OD)" },
            { cat: "Diabetic", code: "E10.3192", desc: "T1DM Unspecified DR without DME (OS)" },
            { cat: "Diabetic", code: "E10.3193", desc: "T1DM Unspecified DR without DME (OU)" },
            { cat: "Diabetic", code: "E10.3211", desc: "T1DM Mild NPDR with DME (OD)" },
            { cat: "Diabetic", code: "E10.3212", desc: "T1DM Mild NPDR with DME (OS)" },
            { cat: "Diabetic", code: "E10.3213", desc: "T1DM Mild NPDR with DME (OU)" },
            { cat: "Diabetic", code: "E10.3291", desc: "T1DM Mild NPDR without DME (OD)" },
            { cat: "Diabetic", code: "E10.3292", desc: "T1DM Mild NPDR without DME (OS)" },
            { cat: "Diabetic", code: "E10.3293", desc: "T1DM Mild NPDR without DME (OU)" },
            { cat: "Diabetic", code: "E10.3311", desc: "T1DM Moderate NPDR with DME (OD)" },
            { cat: "Diabetic", code: "E10.3312", desc: "T1DM Moderate NPDR with DME (OS)" },
            { cat: "Diabetic", code: "E10.3313", desc: "T1DM Moderate NPDR with DME (OU)" },
            { cat: "Diabetic", code: "E10.3391", desc: "T1DM Moderate NPDR without DME (OD)" },
            { cat: "Diabetic", code: "E10.3392", desc: "T1DM Moderate NPDR without DME (OS)" },
            { cat: "Diabetic", code: "E10.3393", desc: "T1DM Moderate NPDR without DME (OU)" },
            { cat: "Diabetic", code: "E10.3411", desc: "T1DM Severe NPDR with DME (OD)" },
            { cat: "Diabetic", code: "E10.3412", desc: "T1DM Severe NPDR with DME (OS)" },
            { cat: "Diabetic", code: "E10.3413", desc: "T1DM Severe NPDR with DME (OU)" },
            { cat: "Diabetic", code: "E10.3491", desc: "T1DM Severe NPDR without DME (OD)" },
            { cat: "Diabetic", code: "E10.3492", desc: "T1DM Severe NPDR without DME (OS)" },
            { cat: "Diabetic", code: "E10.3493", desc: "T1DM Severe NPDR without DME (OU)" },
            { cat: "Diabetic", code: "E10.3511", desc: "T1DM PDR with DME (OD)" },
            { cat: "Diabetic", code: "E10.3512", desc: "T1DM PDR with DME (OS)" },
            { cat: "Diabetic", code: "E10.3513", desc: "T1DM PDR with DME (OU)" },
            { cat: "Diabetic", code: "E10.3521", desc: "T1DM PDR with TRD involving macula (OD)" },
            { cat: "Diabetic", code: "E10.3522", desc: "T1DM PDR with TRD involving macula (OS)" },
            { cat: "Diabetic", code: "E10.3523", desc: "T1DM PDR with TRD involving macula (OU)" },
            { cat: "Diabetic", code: "E10.3531", desc: "T1DM PDR with TRD not involving macula (OD)" },
            { cat: "Diabetic", code: "E10.3532", desc: "T1DM PDR with TRD not involving macula (OS)" },
            { cat: "Diabetic", code: "E10.3533", desc: "T1DM PDR with TRD not involving macula (OU)" },
            { cat: "Diabetic", code: "E10.3541", desc: "T1DM PDR with combined TRD and RRD (OD)" },
            { cat: "Diabetic", code: "E10.3542", desc: "T1DM PDR with combined TRD and RRD (OS)" },
            { cat: "Diabetic", code: "E10.3543", desc: "T1DM PDR with combined TRD and RRD (OU)" },
            { cat: "Diabetic", code: "E10.3551", desc: "T1DM PDR with stable proliferative DR (OD)" },
            { cat: "Diabetic", code: "E10.3552", desc: "T1DM PDR with stable proliferative DR (OS)" },
            { cat: "Diabetic", code: "E10.3553", desc: "T1DM PDR with stable proliferative DR (OU)" },
            { cat: "Diabetic", code: "E10.3591", desc: "T1DM PDR with other complications incl VH (OD)" },
            { cat: "Diabetic", code: "E10.3592", desc: "T1DM PDR with other complications (includes VH) (OS)" },
            { cat: "Diabetic", code: "E10.3593", desc: "T1DM PDR with other complications (includes VH) (OU)" },
            { cat: "Diabetic", code: "E10.37X1", desc: "T1DM DME resolved following treatment (OD)" },
            { cat: "Diabetic", code: "E10.37X2", desc: "T1DM DME resolved following treatment (OS)" },
            { cat: "Diabetic", code: "E10.37X3", desc: "T1DM DME resolved following treatment (OU)" },
            { cat: "Diabetic", code: "E10.39", desc: "T1DM Other diabetic ophthalmic complications (includes diabetic glaucoma)" },
            { cat: "Diabetic", code: "E11.3111", desc: "T2DM Unspecified DR with DME (OD)" },
            { cat: "Diabetic", code: "E11.3112", desc: "T2DM Unspecified DR with DME (OS)" },
            { cat: "Diabetic", code: "E11.3113", desc: "T2DM Unspecified DR with DME (OU)" },
            { cat: "Diabetic", code: "E11.3191", desc: "T2DM Unspecified DR without DME (OD)" },
            { cat: "Diabetic", code: "E11.3192", desc: "T2DM Unspecified DR without DME (OS)" },
            { cat: "Diabetic", code: "E11.3193", desc: "T2DM Unspecified DR without DME (OU)" },
            { cat: "Diabetic", code: "E11.3211", desc: "T2DM Mild NPDR with DME (OD)" },
            { cat: "Diabetic", code: "E11.3212", desc: "T2DM Mild NPDR with DME (OS)" },
            { cat: "Diabetic", code: "E11.3213", desc: "T2DM Mild NPDR with DME (OU)" },
            { cat: "Diabetic", code: "E11.3291", desc: "T2DM Mild NPDR without DME (OD)" },
            { cat: "Diabetic", code: "E11.3292", desc: "T2DM Mild NPDR without DME (OS)" },
            { cat: "Diabetic", code: "E11.3293", desc: "T2DM Mild NPDR without DME (OU)" },
            { cat: "Diabetic", code: "E11.3311", desc: "T2DM Moderate NPDR with DME (OD)" },
            { cat: "Diabetic", code: "E11.3312", desc: "T2DM Moderate NPDR with DME (OS)" },
            { cat: "Diabetic", code: "E11.3313", desc: "T2DM Moderate NPDR with DME (OU)" },
            { cat: "Diabetic", code: "E11.3391", desc: "T2DM Moderate NPDR without DME (OD)" },
            { cat: "Diabetic", code: "E11.3392", desc: "T2DM Moderate NPDR without DME (OS)" },
            { cat: "Diabetic", code: "E11.3393", desc: "T2DM Moderate NPDR without DME (OU)" },
            { cat: "Diabetic", code: "E11.3411", desc: "T2DM Severe NPDR with DME (OD)" },
            { cat: "Diabetic", code: "E11.3412", desc: "T2DM Severe NPDR with DME (OS)" },
            { cat: "Diabetic", code: "E11.3413", desc: "T2DM Severe NPDR with DME (OU)" },
            { cat: "Diabetic", code: "E11.3491", desc: "T2DM Severe NPDR without DME (OD)" },
            { cat: "Diabetic", code: "E11.3492", desc: "T2DM Severe NPDR without DME (OS)" },
            { cat: "Diabetic", code: "E11.3493", desc: "T2DM Severe NPDR without DME (OU)" },
            { cat: "Diabetic", code: "E11.3511", desc: "T2DM PDR with DME (OD)" },
            { cat: "Diabetic", code: "E11.3512", desc: "T2DM PDR with DME (OS)" },
            { cat: "Diabetic", code: "E11.3513", desc: "T2DM PDR with DME (OU)" },
            { cat: "Diabetic", code: "E11.3521", desc: "T2DM PDR with TRD involving macula (OD)" },
            { cat: "Diabetic", code: "E11.3522", desc: "T2DM PDR with TRD involving macula (OS)" },
            { cat: "Diabetic", code: "E11.3523", desc: "T2DM PDR with TRD involving macula (OU)" },
            { cat: "Diabetic", code: "E11.3531", desc: "T2DM PDR with TRD not involving macula (OD)" },
            { cat: "Diabetic", code: "E11.3532", desc: "T2DM PDR with TRD not involving macula (OS)" },
            { cat: "Diabetic", code: "E11.3533", desc: "T2DM PDR with TRD not involving macula (OU)" },
            { cat: "Diabetic", code: "E11.3541", desc: "T2DM PDR with combined TRD and RRD (OD)" },
            { cat: "Diabetic", code: "E11.3542", desc: "T2DM PDR with combined TRD and RRD (OS)" },
            { cat: "Diabetic", code: "E11.3543", desc: "T2DM PDR with combined TRD and RRD (OU)" },
            { cat: "Diabetic", code: "E11.3551", desc: "T2DM PDR with stable proliferative DR (OD)" },
            { cat: "Diabetic", code: "E11.3552", desc: "T2DM PDR with stable proliferative DR (OS)" },
            { cat: "Diabetic", code: "E11.3553", desc: "T2DM PDR with stable proliferative DR (OU)" },
            { cat: "Diabetic", code: "E11.3591", desc: "T2DM PDR with other complications incl VH (OD)" },
            { cat: "Diabetic", code: "E11.3592", desc: "T2DM PDR with other complications (includes VH) (OS)" },
            { cat: "Diabetic", code: "E11.3593", desc: "T2DM PDR with other complications (includes VH) (OU)" },
            { cat: "Diabetic", code: "E11.37X1", desc: "T2DM DME resolved following treatment(OD)" },
            { cat: "Diabetic", code: "E11.37X2", desc: "T2DM DME resolved following treatment(OS)" },
            { cat: "Diabetic", code: "E11.37X3", desc: "T2DM DME resolved following treatment(OU)" },
            { cat: "Diabetic", code: "E11.39", desc: "T2DM Other diabetic ophthalmic complications (includes diabetic glaucoma)" },
            { cat: "Diabetic", code: "H40.89", desc: "Other specified glaucoma (use H40.84x for NVG instead)" },
            { cat: "Diabetic", code: "H43.11", desc: "VH) → only for NON-diabetic VH (RVO (OD)" },
            { cat: "Diabetic", code: "H43.12", desc: "VH) → only for NON-diabetic VH (RVO (OS)" },
            { cat: "Diabetic", code: "H43.13", desc: "VH) → only for NON-diabetic VH (RVO (OU)" },
            { cat: "Diabetic", code: "R73.03", desc: "Prediabetes" },
            { cat: "Diabetic", code: "R73.09", desc: "Other abnormal glucose (e.g., prediabetes)" },
            { cat: "Endophthalmitis", code: "H44.001", desc: "Purulent endophthalmitis (OD)" },
            { cat: "Endophthalmitis", code: "H44.002", desc: "Purulent endophthalmitis (OS)" },
            { cat: "Endophthalmitis", code: "H44.003", desc: "Purulent endophthalmitis (OU)" },
            { cat: "Endophthalmitis", code: "H44.011", desc: "Panophthalmitis (acute) (OD)" },
            { cat: "Endophthalmitis", code: "H44.012", desc: "Panophthalmitis (acute) (OS)" },
            { cat: "Endophthalmitis", code: "H44.013", desc: "Panophthalmitis (acute) (OU)" },
            { cat: "Endophthalmitis", code: "H44.111", desc: "Panuveitis (OD)" },
            { cat: "Endophthalmitis", code: "H44.112", desc: "Panuveitis (OS)" },
            { cat: "Endophthalmitis", code: "H44.113", desc: "Panuveitis (OU)" },
            { cat: "Endophthalmitis", code: "H44.131", desc: "Sympathetic uveitis (OD)" },
            { cat: "Endophthalmitis", code: "H44.132", desc: "Sympathetic uveitis (OS)" },
            { cat: "Endophthalmitis", code: "H44.133", desc: "Sympathetic uveitis (OU)" },
            { cat: "Endophthalmitis", code: "H44.19", desc: "Other endophthalmitis" },
            { cat: "Glaucoma", code: "H40.001", desc: "Preglaucoma unspecified (OD)" },
            { cat: "Glaucoma", code: "H40.002", desc: "Preglaucoma unspecified (OS)" },
            { cat: "Glaucoma", code: "H40.003", desc: "Preglaucoma unspecified (OU)" },
            { cat: "Glaucoma", code: "H40.011", desc: "OAG suspect, low risk (1–2 risk factors) (OD)" },
            { cat: "Glaucoma", code: "H40.012", desc: "OAG suspect, low risk (1–2 risk factors) (OS)" },
            { cat: "Glaucoma", code: "H40.013", desc: "OAG suspect, low risk (1–2 risk factors) (OU)" },
            { cat: "Glaucoma", code: "H40.021", desc: "OAG suspect, high risk (3+ risk factors) (OD)" },
            { cat: "Glaucoma", code: "H40.022", desc: "OAG suspect, high risk (3+ risk factors) (OS)" },
            { cat: "Glaucoma", code: "H40.023", desc: "OAG suspect, high risk (3+ risk factors) (OU)" },
            { cat: "Glaucoma", code: "H40.031", desc: "Anatomical narrow angle / primary angle closure suspect (OD)" },
            { cat: "Glaucoma", code: "H40.032", desc: "Anatomical narrow angle / primary angle closure suspect (OS)" },
            { cat: "Glaucoma", code: "H40.033", desc: "Anatomical narrow angle / primary angle closure suspect (OU)" },
            { cat: "Glaucoma", code: "H40.041", desc: "Steroid responder (OD)" },
            { cat: "Glaucoma", code: "H40.042", desc: "Steroid responder (OS)" },
            { cat: "Glaucoma", code: "H40.043", desc: "Steroid responder (OU)" },
            { cat: "Glaucoma", code: "H40.051", desc: "Ocular hypertension (OHT) (OD)" },
            { cat: "Glaucoma", code: "H40.052", desc: "Ocular hypertension (OHT) (OS)" },
            { cat: "Glaucoma", code: "H40.053", desc: "Ocular hypertension (OHT) (OU)" },
            { cat: "Glaucoma", code: "H40.061", desc: "Primary angle closure without glaucoma damage (PAS or high IOP, no ON or VF loss) (OD)" },
            { cat: "Glaucoma", code: "H40.062", desc: "Primary angle closure without glaucoma damage (PAS or high IOP, no ON or VF loss) (OS)" },
            { cat: "Glaucoma", code: "H40.063", desc: "Primary angle closure without glaucoma damage (PAS or high IOP, no ON or VF loss) (OU)" },
            { cat: "Glaucoma", code: "H40.10X_", desc: "Unspecified open-angle glaucoma (no eye indicator; X placeholder in 6th, stage in 7th)" },
            { cat: "Glaucoma", code: "H40.111_", desc: "POAG OD (_=stage: 0=unspecified,1=mild,2=moderate,3=severe,4=indeterminate)" },
            { cat: "Glaucoma", code: "H40.112_", desc: "POAG OS (_=stage: 0=unspecified,1=mild,2=moderate,3=severe,4=indeterminate)" },
            { cat: "Glaucoma", code: "H40.113_", desc: "POAG OU (_=stage: 0=unspecified,1=mild,2=moderate,3=severe,4=indeterminate)" },
            { cat: "Glaucoma", code: "H40.121_", desc: "Low-tension glaucoma (NTG) (OD/OS/OU + staging) (OD)" },
            { cat: "Glaucoma", code: "H40.122_", desc: "Low-tension glaucoma (NTG) (OD/OS/OU + staging) (OS)" },
            { cat: "Glaucoma", code: "H40.123_", desc: "Low-tension glaucoma (NTG) (OD/OS/OU + staging) (OU)" },
            { cat: "Glaucoma", code: "H40.131_", desc: "Pigmentary glaucoma (OD/OS/OU + staging) (OD)" },
            { cat: "Glaucoma", code: "H40.132_", desc: "Pigmentary glaucoma (OD/OS/OU + staging) (OS)" },
            { cat: "Glaucoma", code: "H40.133_", desc: "Pigmentary glaucoma (OD/OS/OU + staging) (OU)" },
            { cat: "Glaucoma", code: "H40.141_", desc: "Capsular glaucoma with pseudoexfoliation (PXF) (OD/OS/OU + staging) (OD)" },
            { cat: "Glaucoma", code: "H40.142_", desc: "Capsular glaucoma with pseudoexfoliation (PXF) (OD/OS/OU + staging) (OS)" },
            { cat: "Glaucoma", code: "H40.143_", desc: "Capsular glaucoma with pseudoexfoliation (PXF) (OD/OS/OU + staging) (OU)" },
            { cat: "Glaucoma", code: "H40.151", desc: "Residual stage of open-angle glaucoma— NO staging (OD)" },
            { cat: "Glaucoma", code: "H40.152", desc: "Residual stage of open-angle glaucoma— NO staging (OS)" },
            { cat: "Glaucoma", code: "H40.153", desc: "Residual stage of open-angle glaucoma— NO staging (OU)" },
            { cat: "Glaucoma", code: "H40.20X_", desc: "Unspecified primary angle-closure glaucoma (no eye indicator; X placeholder, stage in 7th)" },
            { cat: "Glaucoma", code: "H40.211_", desc: "Acute angle-closure glaucoma attack / crisis— NO staging (OD)" },
            { cat: "Glaucoma", code: "H40.212_", desc: "Acute angle-closure glaucoma attack / crisis— NO staging (OS)" },
            { cat: "Glaucoma", code: "H40.213_", desc: "Acute angle-closure glaucoma attack / crisis— NO staging (OU)" },
            { cat: "Glaucoma", code: "H40.221_", desc: "Chronic angle-closure glaucoma (OD/OS/OU + staging) (OD)" },
            { cat: "Glaucoma", code: "H40.222_", desc: "Chronic angle-closure glaucoma (OD/OS/OU + staging) (OS)" },
            { cat: "Glaucoma", code: "H40.223_", desc: "Chronic angle-closure glaucoma (OD/OS/OU + staging) (OU)" },
            { cat: "Glaucoma", code: "H40.231_", desc: "Intermittent angle-closure glaucoma— NO staging (OD)" },
            { cat: "Glaucoma", code: "H40.232_", desc: "Intermittent angle-closure glaucoma— NO staging (OS)" },
            { cat: "Glaucoma", code: "H40.233_", desc: "Intermittent angle-closure glaucoma— NO staging (OU)" },
            { cat: "Glaucoma", code: "H40.241", desc: "Residual stage of angle-closure glaucoma— NO staging (OD)" },
            { cat: "Glaucoma", code: "H40.242", desc: "Residual stage of angle-closure glaucoma— NO staging (OS)" },
            { cat: "Glaucoma", code: "H40.243", desc: "Residual stage of angle-closure glaucoma— NO staging (OU)" },
            { cat: "Glaucoma", code: "H40.3", desc: "H40.6) require:" },
            { cat: "Glaucoma", code: "H40.31", desc: "H40.6x (code underlying condition first + staging in 7th):** (OD)" },
            { cat: "Glaucoma", code: "H40.31X_", desc: "(OD/OS/OU; X placeholder in 6th, staging in 7th) (OD)" },
            { cat: "Glaucoma", code: "H40.32", desc: "H40.6x (code underlying condition first + staging in 7th):** (OS)" },
            { cat: "Glaucoma", code: "H40.32X_", desc: "(OD/OS/OU; X placeholder in 6th, staging in 7th) (OS)" },
            { cat: "Glaucoma", code: "H40.33", desc: "H40.6x (code underlying condition first + staging in 7th):** (OU)" },
            { cat: "Glaucoma", code: "H40.33X_", desc: "(OD/OS/OU; X placeholder in 6th, staging in 7th) (OU)" },
            { cat: "Glaucoma", code: "H40.4", desc: "Secondary to eye inflammation: code inflammatory condition first" },
            { cat: "Glaucoma", code: "H40.41X_", desc: "(OD/OS/OU + staging) (OD)" },
            { cat: "Glaucoma", code: "H40.42X_", desc: "(OD/OS/OU + staging) (OS)" },
            { cat: "Glaucoma", code: "H40.43X_", desc: "(OD/OS/OU + staging) (OU)" },
            { cat: "Glaucoma", code: "H40.5", desc: "Secondary to other eye disorders: code underlying disorder first (RVO H34.-, diabetic E10.39/E11.39, cataract H25-H28, IOL disorder T85.2-, tumor D31.-/C69.-, other ocular surgery H59.89)" },
            { cat: "Glaucoma", code: "H40.51X_", desc: "(OD/OS/OU + staging) (OD)" },
            { cat: "Glaucoma", code: "H40.52X_", desc: "(OD/OS/OU + staging) (OS)" },
            { cat: "Glaucoma", code: "H40.53X_", desc: "(OD/OS/OU + staging) (OU)" },
            { cat: "Glaucoma", code: "H40.6", desc: "Secondary to drugs: code drug adverse effect (T49.5X5A, T38.0X5A, T43.3X5A) first" },
            { cat: "Glaucoma", code: "H40.61", desc: "code underlying condition first + staging in 7th):** (OD)" },
            { cat: "Glaucoma", code: "H40.61X_", desc: "(OD/OS/OU + staging) (OD)" },
            { cat: "Glaucoma", code: "H40.62", desc: "code underlying condition first + staging in 7th):** (OS)" },
            { cat: "Glaucoma", code: "H40.62X_", desc: "(OD/OS/OU + staging) (OS)" },
            { cat: "Glaucoma", code: "H40.63", desc: "code underlying condition first + staging in 7th):** (OU)" },
            { cat: "Glaucoma", code: "H40.63X_", desc: "(OD/OS/OU + staging) (OU)" },
            { cat: "Glaucoma", code: "H40.811", desc: "Glaucoma with increased episcleral venous pressure— NO staging (OD)" },
            { cat: "Glaucoma", code: "H40.812", desc: "Glaucoma with increased episcleral venous pressure— NO staging (OS)" },
            { cat: "Glaucoma", code: "H40.813", desc: "Glaucoma with increased episcleral venous pressure— NO staging (OU)" },
            { cat: "Glaucoma", code: "H40.821", desc: "Hypersecretion glaucoma— NO staging (OD)" },
            { cat: "Glaucoma", code: "H40.822", desc: "Hypersecretion glaucoma— NO staging (OS)" },
            { cat: "Glaucoma", code: "H40.823", desc: "Hypersecretion glaucoma— NO staging (OU)" },
            { cat: "Glaucoma", code: "H40.831", desc: "Aqueous misdirection / malignant glaucoma— NO staging (OD)" },
            { cat: "Glaucoma", code: "H40.832", desc: "Aqueous misdirection / malignant glaucoma— NO staging (OS)" },
            { cat: "Glaucoma", code: "H40.833", desc: "Aqueous misdirection / malignant glaucoma— NO staging (OU)" },
            { cat: "Glaucoma", code: "H40.841", desc: "Neovascular glaucoma (NVG) — secondary angle closure (OD). Code also: underlying condition (H34.81 CRVO, E11.x DM, H35.82 retinal ischemia)" },
            { cat: "Glaucoma", code: "H40.842", desc: "Neovascular glaucoma (NVG) — secondary angle closure (OS). Code also: underlying condition (H34.81 CRVO, E11.x DM, H35.82 retinal ischemia)" },
            { cat: "Glaucoma", code: "H40.843", desc: "Neovascular glaucoma (NVG) — secondary angle closure (OU). Code also: underlying condition (H34.81 CRVO, E11.x DM, H35.82 retinal ischemia)" },
            { cat: "Glaucoma", code: "H40.9", desc: "Unspecified glaucoma" },
            { cat: "Glaucoma", code: "H44.411", desc: "Flat anterior chamber hypotony (OD)" },
            { cat: "Glaucoma", code: "H44.412", desc: "Flat anterior chamber hypotony (OS)" },
            { cat: "Glaucoma", code: "H44.413", desc: "Flat anterior chamber hypotony (OU)" },
            { cat: "Glaucoma", code: "H44.421", desc: "Hypotony of eye due to ocular fistula (OD)" },
            { cat: "Glaucoma", code: "H44.422", desc: "Hypotony of eye due to ocular fistula (OS)" },
            { cat: "Glaucoma", code: "H44.423", desc: "Hypotony of eye due to ocular fistula (OU)" },
            { cat: "Glaucoma", code: "H44.511", desc: "Absolute glaucoma (OD)" },
            { cat: "Glaucoma", code: "H44.512", desc: "Absolute glaucoma (OS)" },
            { cat: "Glaucoma", code: "H44.513", desc: "Absolute glaucoma (OU)" },
            { cat: "Glaucoma", code: "H59.41", desc: "Postprocedural blebitis, stage 1 (blebitis only)" },
            { cat: "Glaucoma", code: "H59.42", desc: "Postprocedural blebitis, stage 2 (blebitis + anterior chamber reaction)" },
            { cat: "Glaucoma", code: "H59.43", desc: "Postprocedural blebitis, stage 3 (blebitis associated endophthalmitis)" },
            { cat: "Glaucoma", code: "Q15.0", desc: "Congenital glaucoma (includes buphthalmos, hydrophthalmos, keratoglobus/macrocornea/megalocornea with glaucoma, macrophthalmos in congenital glaucoma, Axenfeld's anomaly)" },
            { cat: "Glaucoma", code: "T38.0X5A", desc: "systemic steroids/glucocorticoids" },
            { cat: "Glaucoma", code: "T43.3X5A", desc: "psychotropic drugs" },
            { cat: "Glaucoma", code: "T49.5X5A", desc: "ophthalmic drugs" },
            { cat: "Glaucoma", code: "T81.31X", desc: "A/D/S) — Disruption of external wound / wound dehiscence (A=initial" },
            { cat: "Glaucoma", code: "T81.83X", desc: "A/D/S) — Persistent postprocedural fistula (A=initial" },
            { cat: "Glaucoma", code: "T85.390", desc: "A/D/S) — Mechanical complication" },
            { cat: "Glaucoma", code: "T85.391", desc: "A/D/S) — Mechanical complication" },
            { cat: "Glaucoma", code: "T85.398", desc: "A/D/S) — Other mechanical complication of ocular prosthetic devices/implants/grafts" },
            { cat: "Hereditary/Dystrophy", code: "H33.101", desc: "Retinoschisis (OD)" },
            { cat: "Hereditary/Dystrophy", code: "H33.102", desc: "Retinoschisis (OS)" },
            { cat: "Hereditary/Dystrophy", code: "H33.103", desc: "Retinoschisis (OU)" },
            { cat: "Hereditary/Dystrophy", code: "H35.50", desc: "Macular dystrophy unspecified (Best disease, vitelliform)" },
            { cat: "Hereditary/Dystrophy", code: "H35.51", desc: "Stargardt disease (vitreoretinal dystrophy)" },
            { cat: "Hereditary/Dystrophy", code: "H35.52", desc: "Retinitis pigmentosa (RP)" },
            { cat: "Hereditary/Dystrophy", code: "H35.53", desc: "Other dystrophies primarily involving sensory retina (Stargardt-like)" },
            { cat: "Hereditary/Dystrophy", code: "H35.54", desc: "Dystrophies primarily involving RPE (pattern dystrophy, Doyne honeycomb)" },
            { cat: "Hereditary/Dystrophy", code: "Q14.1", desc: "Congenital malformation of retina (Leber congenital amaurosis / LCA)" },
            { cat: "Hereditary/Dystrophy", code: "Q82.8", desc: "FEVR (familial exudative vitreoretinopathy)" },
            { cat: "Infectious", code: "A18.50", desc: "Tuberculosis of eye" },
            { cat: "Infectious", code: "A52.15", desc: "Syphilitic retinitis" },
            { cat: "Infectious", code: "B00.52", desc: "HSV keratitis" },
            { cat: "Infectious", code: "B00.59", desc: "HSV other ocular (ARN from HSV)" },
            { cat: "Infectious", code: "B02.30", desc: "HZO (zoster ophthalmicus)" },
            { cat: "Infectious", code: "B02.39", desc: "Other zoster ocular (ARN from VZV)" },
            { cat: "Infectious", code: "B20", desc: "HIV disease (code as primary when causing retinopathy)" },
            { cat: "Infectious", code: "B25.11", desc: "CMV retinitis" },
            { cat: "Infectious", code: "B39.4", desc: "Histoplasmosis (code alongside ocular)" },
            { cat: "Infectious", code: "B58.01", desc: "Toxoplasmosis retinochoroiditis" },
            { cat: "Infectious", code: "B83.0", desc: "Toxocara" },
            { cat: "Macular", code: "H35.021", desc: "Exudative retinopathy (Coats disease) (OD)" },
            { cat: "Macular", code: "H35.022", desc: "Exudative retinopathy (Coats disease) (OS)" },
            { cat: "Macular", code: "H35.023", desc: "Exudative retinopathy (Coats disease) (OU)" },
            { cat: "Macular", code: "H35.041", desc: "Retinal micro-aneurysms/ RAM (retinal artery macroaneurysm) (OD)" },
            { cat: "Macular", code: "H35.042", desc: "Retinal micro-aneurysms/ RAM (retinal artery macroaneurysm) (OS)" },
            { cat: "Macular", code: "H35.043", desc: "Retinal micro-aneurysms/ RAM (retinal artery macroaneurysm) (OU)" },
            { cat: "Macular", code: "H35.051", desc: "Retinal neovascularization— CNVM (non-AMD) (OD)" },
            { cat: "Macular", code: "H35.052", desc: "Retinal neovascularization— CNVM (non-AMD) (OS)" },
            { cat: "Macular", code: "H35.053", desc: "Retinal neovascularization— CNVM (non-AMD) (OU)" },
            { cat: "Macular", code: "H35.071", desc: "Macular telangiectasia (MacTel) (OD)" },
            { cat: "Macular", code: "H35.072", desc: "Macular telangiectasia (MacTel) (OS)" },
            { cat: "Macular", code: "H35.073", desc: "Macular telangiectasia (MacTel) (OU)" },
            { cat: "Macular", code: "H35.091", desc: "Other intraretinal microvascular abnormalities (OD)" },
            { cat: "Macular", code: "H35.092", desc: "Other intraretinal microvascular abnormalities (OS)" },
            { cat: "Macular", code: "H35.093", desc: "Other intraretinal microvascular abnormalities (OU)" },
            { cat: "Macular", code: "H35.30", desc: "Unspecified macular degeneration" },
            { cat: "Macular", code: "H35.33", desc: "Macular cyst/pseudohole" },
            { cat: "Macular", code: "H35.341", desc: "Full-thickness macular hole (OD)" },
            { cat: "Macular", code: "H35.342", desc: "Full-thickness macular hole (OS)" },
            { cat: "Macular", code: "H35.343", desc: "Full-thickness macular hole (OU)" },
            { cat: "Macular", code: "H35.351", desc: "Cystoid macular edema (CME) (OD)" },
            { cat: "Macular", code: "H35.352", desc: "Cystoid macular edema (CME) (OS)" },
            { cat: "Macular", code: "H35.353", desc: "Cystoid macular edema (CME) (OU)" },
            { cat: "Macular", code: "H35.371", desc: "Epiretinal membrane (ERM) / macular pucker (OD)" },
            { cat: "Macular", code: "H35.372", desc: "Epiretinal membrane (ERM) / macular pucker (OS)" },
            { cat: "Macular", code: "H35.373", desc: "Epiretinal membrane (ERM) / macular pucker (OU)" },
            { cat: "Macular", code: "H35.381", desc: "Toxic maculopathy— Plaquenil toxicity, tamoxifen (OD)" },
            { cat: "Macular", code: "H35.382", desc: "Toxic maculopathy— Plaquenil toxicity, tamoxifen (OS)" },
            { cat: "Macular", code: "H35.383", desc: "Toxic maculopathy— Plaquenil toxicity, tamoxifen (OU)" },
            { cat: "Macular", code: "H35.711", desc: "Central serous chorioretinopathy (CSR/CSCR) (OD)" },
            { cat: "Macular", code: "H35.712", desc: "Central serous chorioretinopathy (CSR/CSCR) (OS)" },
            { cat: "Macular", code: "H35.713", desc: "Central serous chorioretinopathy (CSR/CSCR) (OU)" },
            { cat: "Macular", code: "H35.721", desc: "Serous PED (pigment epithelial detachment) (OD)" },
            { cat: "Macular", code: "H35.722", desc: "Serous PED (pigment epithelial detachment) (OS)" },
            { cat: "Macular", code: "H35.723", desc: "Serous PED (pigment epithelial detachment) (OU)" },
            { cat: "Macular", code: "H35.731", desc: "Hemorrhagic PED / RPE detachment (OD)" },
            { cat: "Macular", code: "H35.732", desc: "Hemorrhagic PED / RPE detachment (OS)" },
            { cat: "Macular", code: "H35.733", desc: "Hemorrhagic PED / RPE detachment (OU)" },
            { cat: "Macular", code: "H35.89", desc: "Other retinal disorders (bull's eye maculopathy, solar retinopathy if no specific code)" },
            { cat: "Neuro-Ophthalmology", code: "C69.61", desc: "Malignant neoplasm of orbit (OD)" },
            { cat: "Neuro-Ophthalmology", code: "C69.62", desc: "Malignant neoplasm of orbit (OS)" },
            { cat: "Neuro-Ophthalmology", code: "D31.61", desc: "Benign neoplasm of orbit (OD)" },
            { cat: "Neuro-Ophthalmology", code: "D31.62", desc: "Benign neoplasm of orbit (OS)" },
            { cat: "Neuro-Ophthalmology", code: "D32.0", desc: "Benign neoplasm of cerebral meninges (meningioma)" },
            { cat: "Neuro-Ophthalmology", code: "D35.2", desc: "Benign neoplasm of pituitary gland (pituitary adenoma)" },
            { cat: "Neuro-Ophthalmology", code: "E05.00", desc: "Graves' disease / thyrotoxicosis without thyrotoxic crisis" },
            { cat: "Neuro-Ophthalmology", code: "E05.01", desc: "Graves' disease / thyrotoxicosis with thyrotoxic crisis" },
            { cat: "Neuro-Ophthalmology", code: "F08.71", desc: "Postconcussion syndrome" },
            { cat: "Neuro-Ophthalmology", code: "F44.6", desc: "Conversion disorder with sensory symptom or deficit" },
            { cat: "Neuro-Ophthalmology", code: "G20", desc: "Parkinson's disease" },
            { cat: "Neuro-Ophthalmology", code: "G24.5", desc: "Blepharospasm" },
            { cat: "Neuro-Ophthalmology", code: "G35", desc: "Multiple sclerosis (MS)" },
            { cat: "Neuro-Ophthalmology", code: "G43.109", desc: "Migraine with aura, not intractable, without status migrainosus" },
            { cat: "Neuro-Ophthalmology", code: "G43.111", desc: "Migraine with aura, intractable, with status migrainosus" },
            { cat: "Neuro-Ophthalmology", code: "G43.119", desc: "Migraine with aura, not intractable, with status migrainosus" },
            { cat: "Neuro-Ophthalmology", code: "G43.801", desc: "Other migraine variants" },
            { cat: "Neuro-Ophthalmology", code: "G43.809", desc: "Other migraine variants" },
            { cat: "Neuro-Ophthalmology", code: "G43.811", desc: "Other migraine variants" },
            { cat: "Neuro-Ophthalmology", code: "G43.819", desc: "Other migraine variants" },
            { cat: "Neuro-Ophthalmology", code: "G43.B0", desc: "Ophthalmoplegic migraine, not intractable" },
            { cat: "Neuro-Ophthalmology", code: "G43.B1", desc: "Ophthalmoplegic migraine, intractable" },
            { cat: "Neuro-Ophthalmology", code: "G43.E01", desc: "Chronic migraine with aura, not intractable, with status migrainosus" },
            { cat: "Neuro-Ophthalmology", code: "G43.E09", desc: "Chronic migraine with aura, not intractable, without status migrainosus" },
            { cat: "Neuro-Ophthalmology", code: "G43.E11", desc: "Chronic migraine with aura, intractable, with status migrainosus" },
            { cat: "Neuro-Ophthalmology", code: "G43.E19", desc: "Chronic migraine with aura, intractable, without status migrainosus" },
            { cat: "Neuro-Ophthalmology", code: "G45.9", desc: "Transient cerebral ischemic attack (TIA), unspecified" },
            { cat: "Neuro-Ophthalmology", code: "G51.0", desc: "Bell's Palsy (facial nerve palsy)" },
            { cat: "Neuro-Ophthalmology", code: "G51.31", desc: "Clonic hemifacial spasm (OD)" },
            { cat: "Neuro-Ophthalmology", code: "G51.32", desc: "Clonic hemifacial spasm (OS)" },
            { cat: "Neuro-Ophthalmology", code: "G51.33", desc: "Clonic hemifacial spasm (OU)" },
            { cat: "Neuro-Ophthalmology", code: "G70.00", desc: "Myasthenia gravis without acute exacerbation" },
            { cat: "Neuro-Ophthalmology", code: "G70.01", desc: "Myasthenia gravis with acute exacerbation" },
            { cat: "Neuro-Ophthalmology", code: "G90.2", desc: "Horner syndrome" },
            { cat: "Neuro-Ophthalmology", code: "G93.2", desc: "IIH / pseudotumor cerebri / benign intracranial hypertension (systemic exception)" },
            { cat: "Neuro-Ophthalmology", code: "G93.5", desc: "Arnold-Chiari malformation (Type I)" },
            { cat: "Neuro-Ophthalmology", code: "H02.411", desc: "Mechanical ptosis (OD)" },
            { cat: "Neuro-Ophthalmology", code: "H02.412", desc: "Mechanical ptosis (OS)" },
            { cat: "Neuro-Ophthalmology", code: "H02.413", desc: "Mechanical ptosis (OU)" },
            { cat: "Neuro-Ophthalmology", code: "H02.421", desc: "Myogenic ptosis (OD)" },
            { cat: "Neuro-Ophthalmology", code: "H02.422", desc: "Myogenic ptosis (OS)" },
            { cat: "Neuro-Ophthalmology", code: "H02.423", desc: "Myogenic ptosis (OU)" },
            { cat: "Neuro-Ophthalmology", code: "H02.431", desc: "Paralytic ptosis (OD)" },
            { cat: "Neuro-Ophthalmology", code: "H02.432", desc: "Paralytic ptosis (OS)" },
            { cat: "Neuro-Ophthalmology", code: "H02.433", desc: "Paralytic ptosis (OU)" },
            { cat: "Neuro-Ophthalmology", code: "H05.111", desc: "Granuloma of orbit / orbital pseudotumor (OD)" },
            { cat: "Neuro-Ophthalmology", code: "H05.112", desc: "Granuloma of orbit / orbital pseudotumor (OS)" },
            { cat: "Neuro-Ophthalmology", code: "H05.113", desc: "Granuloma of orbit / orbital pseudotumor (OU)" },
            { cat: "Neuro-Ophthalmology", code: "H46.01", desc: "Optic papillitis (OD)" },
            { cat: "Neuro-Ophthalmology", code: "H46.02", desc: "Optic papillitis (OS)" },
            { cat: "Neuro-Ophthalmology", code: "H46.03", desc: "Optic papillitis (OU)" },
            { cat: "Neuro-Ophthalmology", code: "H46.11", desc: "Retrobulbar neuritis (OD)" },
            { cat: "Neuro-Ophthalmology", code: "H46.12", desc: "Retrobulbar neuritis (OS)" },
            { cat: "Neuro-Ophthalmology", code: "H46.13", desc: "Retrobulbar neuritis (OU)" },
            { cat: "Neuro-Ophthalmology", code: "H46.2", desc: "Nutritional optic neuropathy" },
            { cat: "Neuro-Ophthalmology", code: "H46.3", desc: "Toxic optic neuropathy" },
            { cat: "Neuro-Ophthalmology", code: "H46.8", desc: "Other optic neuritis" },
            { cat: "Neuro-Ophthalmology", code: "H46.9", desc: "Unspecified optic neuritis" },
            { cat: "Neuro-Ophthalmology", code: "H47.011", desc: "Ischemic optic neuropathy / NAION (OD)" },
            { cat: "Neuro-Ophthalmology", code: "H47.012", desc: "Ischemic optic neuropathy / NAION (OS)" },
            { cat: "Neuro-Ophthalmology", code: "H47.013", desc: "Ischemic optic neuropathy / NAION (OU)" },
            { cat: "Neuro-Ophthalmology", code: "H47.091", desc: "Other optic nerve disorder / arteritic AION— code GCA (M31.6) too (OD)" },
            { cat: "Neuro-Ophthalmology", code: "H47.092", desc: "Other optic nerve disorder / arteritic AION— code GCA (M31.6) too (OS)" },
            { cat: "Neuro-Ophthalmology", code: "H47.093", desc: "Other optic nerve disorder / arteritic AION— code GCA (M31.6) too (OU)" },
            { cat: "Neuro-Ophthalmology", code: "H47.10", desc: "Unspecified papilledema" },
            { cat: "Neuro-Ophthalmology", code: "H47.11", desc: "Papilledema associated with increased intracranial pressure" },
            { cat: "Neuro-Ophthalmology", code: "H47.20", desc: "Unspecified optic atrophy" },
            { cat: "Neuro-Ophthalmology", code: "H47.211", desc: "Primary optic atrophy (OD)" },
            { cat: "Neuro-Ophthalmology", code: "H47.212", desc: "Primary optic atrophy (OS)" },
            { cat: "Neuro-Ophthalmology", code: "H47.213", desc: "Primary optic atrophy (OU)" },
            { cat: "Neuro-Ophthalmology", code: "H47.22", desc: "Hereditary optic atrophy" },
            { cat: "Neuro-Ophthalmology", code: "H47.231", desc: "Glaucomatous optic atrophy (OD)" },
            { cat: "Neuro-Ophthalmology", code: "H47.232", desc: "Glaucomatous optic atrophy (OS)" },
            { cat: "Neuro-Ophthalmology", code: "H47.233", desc: "Glaucomatous optic atrophy (OU)" },
            { cat: "Neuro-Ophthalmology", code: "H47.291", desc: "Other optic atrophy (OD)" },
            { cat: "Neuro-Ophthalmology", code: "H47.292", desc: "Other optic atrophy (OS)" },
            { cat: "Neuro-Ophthalmology", code: "H47.293", desc: "Other optic atrophy (OU)" },
            { cat: "Neuro-Ophthalmology", code: "H47.311", desc: "Coloboma of optic disc (OD)" },
            { cat: "Neuro-Ophthalmology", code: "H47.312", desc: "Coloboma of optic disc (OS)" },
            { cat: "Neuro-Ophthalmology", code: "H47.313", desc: "Coloboma of optic disc (OU)" },
            { cat: "Neuro-Ophthalmology", code: "H47.321", desc: "Optic disc drusen (OD)" },
            { cat: "Neuro-Ophthalmology", code: "H47.322", desc: "Optic disc drusen (OS)" },
            { cat: "Neuro-Ophthalmology", code: "H47.323", desc: "Optic disc drusen (OU)" },
            { cat: "Neuro-Ophthalmology", code: "H47.331", desc: "Pseudopapilledema of optic disc (OD)" },
            { cat: "Neuro-Ophthalmology", code: "H47.332", desc: "Pseudopapilledema of optic disc (OS)" },
            { cat: "Neuro-Ophthalmology", code: "H47.333", desc: "Pseudopapilledema of optic disc (OU)" },
            { cat: "Neuro-Ophthalmology", code: "H47.41", desc: "Disorders of optic chiasm with inflammatory disorders" },
            { cat: "Neuro-Ophthalmology", code: "H47.42", desc: "Disorders of optic chiasm with neoplasms" },
            { cat: "Neuro-Ophthalmology", code: "H47.43", desc: "Disorders of optic chiasm with vascular disorders" },
            { cat: "Neuro-Ophthalmology", code: "H47.49", desc: "Disorders of optic chiasm, other" },
            { cat: "Neuro-Ophthalmology", code: "H47.611", desc: "Cortical blindness (OD)" },
            { cat: "Neuro-Ophthalmology", code: "H47.612", desc: "Cortical blindness (OS)" },
            { cat: "Neuro-Ophthalmology", code: "H49.01", desc: "CN III palsy / oculomotor (OD)" },
            { cat: "Neuro-Ophthalmology", code: "H49.02", desc: "CN III palsy / oculomotor (OS)" },
            { cat: "Neuro-Ophthalmology", code: "H49.03", desc: "CN III palsy / oculomotor (OU)" },
            { cat: "Neuro-Ophthalmology", code: "H49.11", desc: "CN IV palsy / trochlear (OD)" },
            { cat: "Neuro-Ophthalmology", code: "H49.12", desc: "CN IV palsy / trochlear (OS)" },
            { cat: "Neuro-Ophthalmology", code: "H49.13", desc: "CN IV palsy / trochlear (OU)" },
            { cat: "Neuro-Ophthalmology", code: "H49.21", desc: "CN VI palsy / abducens (OD)" },
            { cat: "Neuro-Ophthalmology", code: "H49.22", desc: "CN VI palsy / abducens (OS)" },
            { cat: "Neuro-Ophthalmology", code: "H49.23", desc: "CN VI palsy / abducens (OU)" },
            { cat: "Neuro-Ophthalmology", code: "H49.41", desc: "Progressive external ophthalmoplegia (OD)" },
            { cat: "Neuro-Ophthalmology", code: "H49.42", desc: "Progressive external ophthalmoplegia (OS)" },
            { cat: "Neuro-Ophthalmology", code: "H49.43", desc: "Progressive external ophthalmoplegia (OU)" },
            { cat: "Neuro-Ophthalmology", code: "H51.11", desc: "Convergence insufficiency" },
            { cat: "Neuro-Ophthalmology", code: "H51.21", desc: "Internuclear ophthalmoplegia / INO (OD)" },
            { cat: "Neuro-Ophthalmology", code: "H51.22", desc: "Internuclear ophthalmoplegia / INO (OS)" },
            { cat: "Neuro-Ophthalmology", code: "H51.23", desc: "Internuclear ophthalmoplegia / INO (OU)" },
            { cat: "Neuro-Ophthalmology", code: "H51.8", desc: "Other specified disorders of binocular movement (skew deviation)" },
            { cat: "Neuro-Ophthalmology", code: "H55.01", desc: "Congenital nystagmus" },
            { cat: "Neuro-Ophthalmology", code: "H55.02", desc: "Latent nystagmus" },
            { cat: "Neuro-Ophthalmology", code: "H55.04", desc: "Dissociated nystagmus" },
            { cat: "Neuro-Ophthalmology", code: "H55.09", desc: "Other forms of nystagmus" },
            { cat: "Neuro-Ophthalmology", code: "H55.81", desc: "Deficiency of saccades" },
            { cat: "Neuro-Ophthalmology", code: "H55.89", desc: "Other irregular eye movements" },
            { cat: "Neuro-Ophthalmology", code: "H57.02", desc: "Anisocoria" },
            { cat: "Neuro-Ophthalmology", code: "H57.04", desc: "Mydriasis" },
            { cat: "Neuro-Ophthalmology", code: "H57.051", desc: "Tonic pupil / Adie pupil (OD)" },
            { cat: "Neuro-Ophthalmology", code: "H57.052", desc: "Tonic pupil / Adie pupil (OS)" },
            { cat: "Neuro-Ophthalmology", code: "H57.053", desc: "Tonic pupil / Adie pupil (OU)" },
            { cat: "Neuro-Ophthalmology", code: "H81.11", desc: "Benign paroxysmal positional vertigo (BPPV) (OD)" },
            { cat: "Neuro-Ophthalmology", code: "H81.12", desc: "Benign paroxysmal positional vertigo (BPPV) (OS)" },
            { cat: "Neuro-Ophthalmology", code: "H81.13", desc: "Benign paroxysmal positional vertigo (BPPV) (OU)" },
            { cat: "Neuro-Ophthalmology", code: "H81.391", desc: "Other peripheral vertigo (OD)" },
            { cat: "Neuro-Ophthalmology", code: "H81.392", desc: "Other peripheral vertigo (OS)" },
            { cat: "Neuro-Ophthalmology", code: "H81.393", desc: "Other peripheral vertigo (OU)" },
            { cat: "Neuro-Ophthalmology", code: "I63.9", desc: "Cerebral infarction / stroke, unspecified" },
            { cat: "Neuro-Ophthalmology", code: "I67.6", desc: "Nonpyogenic thrombosis of intracranial venous system" },
            { cat: "Neuro-Ophthalmology", code: "Q10.0", desc: "Congenital ptosis" },
            { cat: "Neuro-Ophthalmology", code: "R42", desc: "Dizziness / vertigo NOS" },
            { cat: "Neuro-Ophthalmology", code: "R48.3", desc: "Visual hallucination agnosia" },
            { cat: "Neuro-Ophthalmology", code: "R70.0", desc: "Elevated erythrocyte sedimentation rate (ESR)" },
            { cat: "Other", code: "H35.61", desc: "OD) / H35.62 (OS) / H35.63 (OU) — retinal hemorrhage with laterality" },
            { cat: "Other", code: "H35.62", desc: "OS) / H35.63 (OU) — retinal hemorrhage with laterality" },
            { cat: "Other", code: "H35.63", desc: "OU) — retinal hemorrhage with laterality" },
            { cat: "Other", code: "H35.81", desc: "Retinal edema (cotton-wool spots — specific code)" },
            { cat: "Other", code: "H43.20", desc: "Asteroid hyalosis" },
            { cat: "Other", code: "H44.601", desc: "Retained intraocular foreign body, magnetic (OD)" },
            { cat: "Other", code: "H44.602", desc: "Retained intraocular foreign body, magnetic (OS)" },
            { cat: "Other", code: "H57.89", desc: "Other specified disorders of eye and adnexa" },
            { cat: "Other Retinal", code: "H35.031", desc: "Hypertensive retinopathy (OD)" },
            { cat: "Other Retinal", code: "H35.032", desc: "Hypertensive retinopathy (OS)" },
            { cat: "Other Retinal", code: "H35.033", desc: "Hypertensive retinopathy (OU)" },
            { cat: "Other Retinal", code: "H35.061", desc: "Retinal vasculitis (OD)" },
            { cat: "Other Retinal", code: "H35.062", desc: "Retinal vasculitis (OS)" },
            { cat: "Other Retinal", code: "H35.063", desc: "Retinal vasculitis (OU)" },
            { cat: "Other Retinal", code: "H35.21", desc: "Other non-diabetic proliferative retinopathy (OD)" },
            { cat: "Other Retinal", code: "H35.22", desc: "Other non-diabetic proliferative retinopathy (OS)" },
            { cat: "Other Retinal", code: "H35.23", desc: "Other non-diabetic proliferative retinopathy (OU)" },
            { cat: "Other Retinal", code: "H35.82", desc: "Retinal ischemia (NEW — FY2026, effective October 2025)" },
            { cat: "Peripheral Retinal", code: "H35.411", desc: "Lattice degeneration (OD)" },
            { cat: "Peripheral Retinal", code: "H35.412", desc: "Lattice degeneration (OS)" },
            { cat: "Peripheral Retinal", code: "H35.413", desc: "Lattice degeneration (OU)" },
            { cat: "Peripheral Retinal", code: "H35.421", desc: "Microcystoid degeneration (OD)" },
            { cat: "Peripheral Retinal", code: "H35.422", desc: "Microcystoid degeneration (OS)" },
            { cat: "Peripheral Retinal", code: "H35.423", desc: "Microcystoid degeneration (OU)" },
            { cat: "Peripheral Retinal", code: "H35.431", desc: "Pavingstone degeneration (OD)" },
            { cat: "Peripheral Retinal", code: "H35.432", desc: "Pavingstone degeneration (OS)" },
            { cat: "Peripheral Retinal", code: "H35.433", desc: "Pavingstone degeneration (OU)" },
            { cat: "Peripheral Retinal", code: "H35.441", desc: "Age-related reticular degeneration (OD)" },
            { cat: "Peripheral Retinal", code: "H35.442", desc: "Age-related reticular degeneration (OS)" },
            { cat: "Peripheral Retinal", code: "H35.443", desc: "Age-related reticular degeneration (OU)" },
            { cat: "Peripheral Retinal", code: "H35.461", desc: "Secondary vitreoretinal degeneration (OD)" },
            { cat: "Peripheral Retinal", code: "H35.462", desc: "Secondary vitreoretinal degeneration (OS)" },
            { cat: "Peripheral Retinal", code: "H35.463", desc: "Secondary vitreoretinal degeneration (OU)" },
            { cat: "RD & Breaks", code: "H33.011", desc: "RRD with single break (OD)" },
            { cat: "RD & Breaks", code: "H33.012", desc: "RRD with single break (OS)" },
            { cat: "RD & Breaks", code: "H33.013", desc: "RRD with single break (OU)" },
            { cat: "RD & Breaks", code: "H33.021", desc: "RRD with multiple breaks (OD)" },
            { cat: "RD & Breaks", code: "H33.022", desc: "RRD with multiple breaks (OS)" },
            { cat: "RD & Breaks", code: "H33.023", desc: "RRD with multiple breaks (OU)" },
            { cat: "RD & Breaks", code: "H33.031", desc: "RRD with giant retinal tear (OD)" },
            { cat: "RD & Breaks", code: "H33.032", desc: "RRD with giant retinal tear (OS)" },
            { cat: "RD & Breaks", code: "H33.033", desc: "RRD with giant retinal tear (OU)" },
            { cat: "RD & Breaks", code: "H33.041", desc: "RRD with retinal dialysis (OD)" },
            { cat: "RD & Breaks", code: "H33.042", desc: "RRD with retinal dialysis (OS)" },
            { cat: "RD & Breaks", code: "H33.043", desc: "RRD with retinal dialysis (OU)" },
            { cat: "RD & Breaks", code: "H33.051", desc: "Total retinal detachment (OD)" },
            { cat: "RD & Breaks", code: "H33.052", desc: "Total retinal detachment (OS)" },
            { cat: "RD & Breaks", code: "H33.053", desc: "Total retinal detachment (OU)" },
            { cat: "RD & Breaks", code: "H33.101", desc: "Unspecified retinoschisis (OD)" },
            { cat: "RD & Breaks", code: "H33.102", desc: "Unspecified retinoschisis (OS)" },
            { cat: "RD & Breaks", code: "H33.103", desc: "Unspecified retinoschisis (OU)" },
            { cat: "RD & Breaks", code: "H33.191", desc: "Other retinoschisis and retinal cysts (OD)" },
            { cat: "RD & Breaks", code: "H33.192", desc: "Other retinoschisis and retinal cysts (OS)" },
            { cat: "RD & Breaks", code: "H33.193", desc: "Other retinoschisis and retinal cysts (OU)" },
            { cat: "RD & Breaks", code: "H33.23", desc: "OD/OS/OU" },
            { cat: "RD & Breaks", code: "H33.301", desc: "Unspecified retinal break (OD)" },
            { cat: "RD & Breaks", code: "H33.302", desc: "Unspecified retinal break (OS)" },
            { cat: "RD & Breaks", code: "H33.303", desc: "Unspecified retinal break (OU)" },
            { cat: "RD & Breaks", code: "H33.31", desc: "retinal breaks (OD)" },
            { cat: "RD & Breaks", code: "H33.311", desc: "Horseshoe tear (OD)" },
            { cat: "RD & Breaks", code: "H33.312", desc: "Horseshoe tear (OS)" },
            { cat: "RD & Breaks", code: "H33.313", desc: "Horseshoe tear (OU)" },
            { cat: "RD & Breaks", code: "H33.32", desc: "retinal breaks (OS)" },
            { cat: "RD & Breaks", code: "H33.321", desc: "Round hole (OD)" },
            { cat: "RD & Breaks", code: "H33.322", desc: "Round hole (OS)" },
            { cat: "RD & Breaks", code: "H33.323", desc: "Round hole (OU)" },
            { cat: "RD & Breaks", code: "H33.33", desc: "retinal breaks (OU)" },
            { cat: "RD & Breaks", code: "H33.331", desc: "Multiple defects (OD)" },
            { cat: "RD & Breaks", code: "H33.332", desc: "Multiple defects (OS)" },
            { cat: "RD & Breaks", code: "H33.333", desc: "Multiple defects (OU)" },
            { cat: "RD & Breaks", code: "H33.43", desc: "OD/OS/OU" },
            { cat: "RD & Breaks", code: "H33.8", desc: "Other retinal detachments" },
            { cat: "ROP", code: "H35.111", desc: "ROP stage 0 (OD)" },
            { cat: "ROP", code: "H35.112", desc: "ROP stage 0 (OS)" },
            { cat: "ROP", code: "H35.113", desc: "ROP stage 0 (OU)" },
            { cat: "ROP", code: "H35.121", desc: "ROP stage 1 (OD)" },
            { cat: "ROP", code: "H35.122", desc: "ROP stage 1 (OS)" },
            { cat: "ROP", code: "H35.123", desc: "ROP stage 1 (OU)" },
            { cat: "ROP", code: "H35.131", desc: "ROP stage 2 (OD)" },
            { cat: "ROP", code: "H35.132", desc: "ROP stage 2 (OS)" },
            { cat: "ROP", code: "H35.133", desc: "ROP stage 2 (OU)" },
            { cat: "ROP", code: "H35.141", desc: "ROP stage 3 (OD)" },
            { cat: "ROP", code: "H35.142", desc: "ROP stage 3 (OS)" },
            { cat: "ROP", code: "H35.143", desc: "ROP stage 3 (OU)" },
            { cat: "ROP", code: "H35.151", desc: "ROP stage 4 (OD)" },
            { cat: "ROP", code: "H35.152", desc: "ROP stage 4 (OS)" },
            { cat: "ROP", code: "H35.153", desc: "ROP stage 4 (OU)" },
            { cat: "ROP", code: "H35.161", desc: "ROP stage 5 (OD)" },
            { cat: "ROP", code: "H35.162", desc: "ROP stage 5 (OS)" },
            { cat: "ROP", code: "H35.163", desc: "ROP stage 5 (OU)" },
            { cat: "RVO", code: "H34.8110", desc: "CRVO with macular edema (OD)" },
            { cat: "RVO", code: "H34.8111", desc: "CRVO with retinal neovascularization (OD)" },
            { cat: "RVO", code: "H34.8112", desc: "CRVO stable (OD)" },
            { cat: "RVO", code: "H34.8120", desc: "CRVO with macular edema (OS)" },
            { cat: "RVO", code: "H34.8121", desc: "CRVO with retinal neovascularization (OS)" },
            { cat: "RVO", code: "H34.8122", desc: "CRVO stable (OS)" },
            { cat: "RVO", code: "H34.8130", desc: "CRVO with macular edema (OU)" },
            { cat: "RVO", code: "H34.8131", desc: "CRVO with retinal neovascularization (OU)" },
            { cat: "RVO", code: "H34.8132", desc: "CRVO stable (OU)" },
            { cat: "RVO", code: "H34.8310", desc: "BRVO with macular edema (OD)" },
            { cat: "RVO", code: "H34.8311", desc: "BRVO with retinal neovascularization (OD)" },
            { cat: "RVO", code: "H34.8312", desc: "BRVO stable (OD)" },
            { cat: "RVO", code: "H34.8320", desc: "BRVO with macular edema (OS)" },
            { cat: "RVO", code: "H34.8321", desc: "BRVO with retinal neovascularization (OS)" },
            { cat: "RVO", code: "H34.8322", desc: "BRVO stable (OS)" },
            { cat: "RVO", code: "H34.8330", desc: "BRVO with macular edema (OU)" },
            { cat: "RVO", code: "H34.8331", desc: "BRVO with retinal neovascularization (OU)" },
            { cat: "RVO", code: "H34.8332", desc: "BRVO stable (OU)" },
            { cat: "Strabismus", code: "H50.011", desc: "Esotropia (OD)" },
            { cat: "Strabismus", code: "H50.012", desc: "Esotropia (OS)" },
            { cat: "Strabismus", code: "H50.111", desc: "Exotropia (OD)" },
            { cat: "Strabismus", code: "H50.112", desc: "Exotropia (OS)" },
            { cat: "Strabismus", code: "H50.21", desc: "Vertical strabismus / hypertropia / hypotropia (OD)" },
            { cat: "Strabismus", code: "H50.22", desc: "Vertical strabismus / hypertropia / hypotropia (OS)" },
            { cat: "Strabismus", code: "Z87.721", desc: "History of strabismus surgery" },
            { cat: "Symptoms", code: "H53.001", desc: "Amblyopia unspecified (OD)" },
            { cat: "Symptoms", code: "H53.002", desc: "Amblyopia unspecified (OS)" },
            { cat: "Symptoms", code: "H53.003", desc: "Amblyopia unspecified (OU)" },
            { cat: "Symptoms", code: "H53.021", desc: "Amblyopia refractive (OD)" },
            { cat: "Symptoms", code: "H53.022", desc: "Amblyopia refractive (OS)" },
            { cat: "Symptoms", code: "H53.023", desc: "Amblyopia refractive (OU)" },
            { cat: "Symptoms", code: "H53.031", desc: "Amblyopia strabismic (OD)" },
            { cat: "Symptoms", code: "H53.032", desc: "Amblyopia strabismic (OS)" },
            { cat: "Symptoms", code: "H53.033", desc: "Amblyopia strabismic (OU)" },
            { cat: "Symptoms", code: "H53.10", desc: "Scotoma, unspecified" },
            { cat: "Symptoms", code: "H53.121", desc: "Transient visual loss (scintillating scotoma) (OD)" },
            { cat: "Symptoms", code: "H53.122", desc: "Transient visual loss (scintillating scotoma) (OS)" },
            { cat: "Symptoms", code: "H53.123", desc: "Transient visual loss (scintillating scotoma) (OU)" },
            { cat: "Symptoms", code: "H53.131", desc: "Sudden visual loss (OD)" },
            { cat: "Symptoms", code: "H53.132", desc: "Sudden visual loss (OS)" },
            { cat: "Symptoms", code: "H53.133", desc: "Sudden visual loss (OU)" },
            { cat: "Symptoms", code: "H53.19", desc: "Other subjective visual disturbances (photopsias, visual halos)" },
            { cat: "Symptoms", code: "H53.2", desc: "Diplopia (double vision)" },
            { cat: "Symptoms", code: "H53.40", desc: "Unspecified visual field defects" },
            { cat: "Symptoms", code: "H53.421", desc: "Scotoma of blind spot (OD)" },
            { cat: "Symptoms", code: "H53.422", desc: "Scotoma of blind spot (OS)" },
            { cat: "Symptoms", code: "H53.423", desc: "Scotoma of blind spot (OU)" },
            { cat: "Symptoms", code: "H53.461", desc: "Homonymous bilateral field defects (OD)" },
            { cat: "Symptoms", code: "H53.462", desc: "Homonymous bilateral field defects (OS)" },
            { cat: "Symptoms", code: "H53.47", desc: "Heteronymous bilateral field defects" },
            { cat: "Symptoms", code: "H53.52", desc: "Acquired color vision deficiency" },
            { cat: "Symptoms", code: "H53.8", desc: "Other specified visual disturbances (blurred vision)" },
            { cat: "Symptoms", code: "H57.11", desc: "Ocular pain (OD)" },
            { cat: "Symptoms", code: "H57.12", desc: "Ocular pain (OS)" },
            { cat: "Symptoms", code: "H57.13", desc: "Ocular pain (OU)" },
            { cat: "Symptoms", code: "R51.0", desc: "Headache with orthostatic component" },
            { cat: "Symptoms", code: "R51.9", desc: "Headache, unspecified" },
            { cat: "Trauma", code: "H44.521", desc: "Atrophy of globe / phthisis bulbi (OD)" },
            { cat: "Trauma", code: "H44.522", desc: "Atrophy of globe / phthisis bulbi (OS)" },
            { cat: "Trauma", code: "H44.523", desc: "Atrophy of globe / phthisis bulbi (OU)" },
            { cat: "Trauma", code: "S00.1", desc: "Contusion of eyelid" },
            { cat: "Trauma", code: "S05.02xA", desc: "Corneal injury (OS)" },
            { cat: "Trauma", code: "S05.11xA", desc: "Open globe without IOFB (OD)" },
            { cat: "Trauma", code: "S05.12xA", desc: "Open globe without IOFB (OS)" },
            { cat: "Trauma", code: "S05.21xA", desc: "Open globe with IOFB, initial encounter (OD)" },
            { cat: "Trauma", code: "S05.22xA", desc: "Open globe with IOFB, initial encounter (OS)" },
            { cat: "Trauma", code: "S05.81", desc: "Other injuries of eye/orbit (OD)" },
            { cat: "Trauma", code: "S05.82", desc: "Other injuries of eye/orbit (OS)" },
            { cat: "Trauma", code: "S05.83", desc: "Other injuries of eye/orbit (OU)" },
            { cat: "Trauma", code: "Z97.0", desc: "Ocular prosthesis" },
            { cat: "Tumors", code: "C69.21", desc: "Retinoblastoma (OD)" },
            { cat: "Tumors", code: "C69.22", desc: "Retinoblastoma (OS)" },
            { cat: "Tumors", code: "C69.31", desc: "Choroidal melanoma (OD)" },
            { cat: "Tumors", code: "C69.32", desc: "Choroidal melanoma (OS)" },
            { cat: "Tumors", code: "C69.81", desc: "Ocular lymphoma / vitreoretinal lymphoma (OD)" },
            { cat: "Tumors", code: "C69.82", desc: "Ocular lymphoma / vitreoretinal lymphoma (OS)" },
            { cat: "Tumors", code: "C69.83", desc: "Ocular lymphoma / vitreoretinal lymphoma (OU)" },
            { cat: "Tumors", code: "C79.81", desc: "Choroidal metastasis (code primary malignancy too)" },
            { cat: "Tumors", code: "C83.31", desc: "DLBCL (code subtype if known alongside C69) (OD)" },
            { cat: "Tumors", code: "C83.32", desc: "DLBCL (code subtype if known alongside C69) (OS)" },
            { cat: "Tumors", code: "C83.33", desc: "DLBCL (code subtype if known alongside C69) (OU)" },
            { cat: "Tumors", code: "C85.91", desc: "NHL unspecified (if no subtype given) (OD)" },
            { cat: "Tumors", code: "C85.92", desc: "NHL unspecified (if no subtype given) (OS)" },
            { cat: "Tumors", code: "C85.93", desc: "NHL unspecified (if no subtype given) (OU)" },
            { cat: "Tumors", code: "D18.09", desc: "Choroidal hemangioma" },
            { cat: "Tumors", code: "D31.30", desc: "Benign neoplasm of choroid unspecified" },
            { cat: "Tumors", code: "D31.31", desc: "Choroidal nevus— benign neoplasm of choroid (OD)" },
            { cat: "Tumors", code: "D31.32", desc: "Choroidal nevus— benign neoplasm of choroid (OS)" },
            { cat: "Tumors", code: "D31.40", desc: "CHRPE (congenital hypertrophy of RPE)" },
            { cat: "Tumors", code: "D31.63", desc: "Astrocytic hamartoma / astrocytoma (OU)" },
            { cat: "Uveitis", code: "H20.011", desc: "Primary acute anterior uveitis (OD)" },
            { cat: "Uveitis", code: "H20.012", desc: "Primary acute anterior uveitis (OS)" },
            { cat: "Uveitis", code: "H20.013", desc: "Primary acute anterior uveitis (OU)" },
            { cat: "Uveitis", code: "H20.021", desc: "Recurrent acute anterior uveitis (OD)" },
            { cat: "Uveitis", code: "H20.022", desc: "Recurrent acute anterior uveitis (OS)" },
            { cat: "Uveitis", code: "H20.023", desc: "Recurrent acute anterior uveitis (OU)" },
            { cat: "Uveitis", code: "H20.031", desc: "Secondary infectious iridocyclitis (OD)" },
            { cat: "Uveitis", code: "H20.032", desc: "Secondary infectious iridocyclitis (OS)" },
            { cat: "Uveitis", code: "H20.033", desc: "Secondary infectious iridocyclitis (OU)" },
            { cat: "Uveitis", code: "H20.041", desc: "Secondary noninfectious iridocyclitis (OD)" },
            { cat: "Uveitis", code: "H20.042", desc: "Secondary noninfectious iridocyclitis (OS)" },
            { cat: "Uveitis", code: "H20.043", desc: "Secondary noninfectious iridocyclitis (OU)" },
            { cat: "Uveitis", code: "H20.11", desc: "Chronic iridocyclitis (OD)" },
            { cat: "Uveitis", code: "H20.12", desc: "Chronic iridocyclitis (OS)" },
            { cat: "Uveitis", code: "H20.13", desc: "Chronic iridocyclitis (OU)" },
            { cat: "Uveitis", code: "H20.21", desc: "Lens-induced iridocyclitis (OD)" },
            { cat: "Uveitis", code: "H20.22", desc: "Lens-induced iridocyclitis (OS)" },
            { cat: "Uveitis", code: "H20.23", desc: "Lens-induced iridocyclitis (OU)" },
            { cat: "Uveitis", code: "H30.001", desc: "H30.003 — Focal chorioretinal inflammation" },
            { cat: "Uveitis", code: "H30.011", desc: "H30.013 — Focal juxtapapillary" },
            { cat: "Uveitis", code: "H30.101", desc: "H30.103 — Disseminated chorioretinitis" },
            { cat: "Uveitis", code: "H30.811", desc: "Harada disease / VKH (OD)" },
            { cat: "Uveitis", code: "H30.812", desc: "Harada disease / VKH (OS)" },
            { cat: "Uveitis", code: "H30.813", desc: "Harada disease / VKH (OU)" },
            { cat: "Vascular/Systemic", code: "D57.1", desc: "Sickle cell with crisis (for sickle cell retinopathy)" },
            { cat: "Vascular/Systemic", code: "L93.0", desc: "Lupus erythematosus (discoid/cutaneous — distinct from SLE M32.9)" },
            { cat: "Vascular/Systemic", code: "M06.9", desc: "Rheumatoid arthritis unspecified" },
            { cat: "Vascular/Systemic", code: "Q87.40", desc: "Marfan syndrome with ocular manifestations" },
            { cat: "Vitreous", code: "H43.01", desc: "Vitreous prolapse (OD)" },
            { cat: "Vitreous", code: "H43.02", desc: "Vitreous prolapse (OS)" },
            { cat: "Vitreous", code: "H43.03", desc: "Vitreous prolapse (OU)" },
            { cat: "Vitreous", code: "H43.10", desc: "VMA (vitreomacular adhesion)" },
            { cat: "Vitreous", code: "H43.21", desc: "Crystalline deposits in vitreous body (OD)" },
            { cat: "Vitreous", code: "H43.22", desc: "Crystalline deposits in vitreous body (OS)" },
            { cat: "Vitreous", code: "H43.23", desc: "Crystalline deposits in vitreous body (OU)" },
            { cat: "Vitreous", code: "H43.391", desc: "Other vitreous opacities / floaters (OD)" },
            { cat: "Vitreous", code: "H43.392", desc: "Other vitreous opacities / floaters (OS)" },
            { cat: "Vitreous", code: "H43.393", desc: "Other vitreous opacities / floaters (OU)" },
            { cat: "Vitreous", code: "H43.811", desc: "Posterior vitreous detachment (PVD) (OD)" },
            { cat: "Vitreous", code: "H43.812", desc: "Posterior vitreous detachment (PVD) (OS)" },
            { cat: "Vitreous", code: "H43.813", desc: "Posterior vitreous detachment (PVD) (OU)" },
            { cat: "Vitreous", code: "H43.821", desc: "Vitreomacular traction (VMT) (OD)" },
            { cat: "Vitreous", code: "H43.822", desc: "Vitreomacular traction (VMT) (OS)" },
            { cat: "Vitreous", code: "H43.823", desc: "Vitreomacular traction (VMT) (OU)" },
            { cat: "Vitreous", code: "H43.89", desc: "Other disorders of vitreous body" },
            { cat: "Vitreous", code: "H43.891", desc: "Other vitreous degeneration— includes white without pressure (OD)" },
            { cat: "Vitreous", code: "H43.892", desc: "Other vitreous degeneration— includes white without pressure (OS)" },
            { cat: "Vitreous", code: "H43.893", desc: "Other vitreous degeneration— includes white without pressure (OU)" },
            { cat: "Z-Codes & Status", code: "H54.01", desc: "Low vision / blindness classification (OD)" },
            { cat: "Z-Codes & Status", code: "H54.02", desc: "Low vision / blindness classification (OS)" },
            { cat: "Z-Codes & Status", code: "H54.03", desc: "Low vision / blindness classification (OU)" },
            { cat: "Z-Codes & Status", code: "Z14.8", desc: "Genetic carrier status (HLA-B27)" },
            { cat: "Z-Codes & Status", code: "Z79.4", desc: "Long-term (current) use of insulin (T2DM only)" },
            { cat: "Z-Codes & Status", code: "Z79.84", desc: "Long-term (current) use of oral hypoglycemic drugs (metformin, glipizide)" },
            { cat: "Z-Codes & Status", code: "Z79.85", desc: "Long-term (current) use of injectable non-insulin antidiabetic drugs (Ozempic, Trulicity)" },
            { cat: "Z-Codes & Status", code: "Z79.899", desc: "Other long-term drug therapy (Plaquenil, tamoxifen, etc.)" },
            { cat: "Z-Codes & Status", code: "Z03.89", desc: "Encounter for observation for other suspected diseases ruled out — use BEFORE starting Plaquenil/chloroquine (baseline screening OCT)" },
            { cat: "Z-Codes & Status", code: "Z03.823", desc: "Encounter for observation for suspected inserted (injected) foreign body ruled out" },
            { cat: "Z-Codes & Status", code: "Z09", desc: "Encounter for follow-up exam after completed treatment — use with Z79.899 for ongoing Plaquenil/chloroquine monitoring OCT" }
          ];

          // Smart search: expand clinical shorthand before matching
          const expandQuery = (raw) => {
            let q = raw.toLowerCase().trim();

            // Laterality synonyms
            q = q.replace(/\bright\s*eye\b/g, "(od)").replace(/\bleft\s*eye\b/g, "(os)").replace(/\bboth\s*eyes\b/g, "(ou)").replace(/\bbilateral\b/g, "(ou)");
            q = q.replace(/\bright\b/g, "(od)").replace(/\bleft\b/g, "(os)");

            // Common abbreviations → DB terms
            q = q.replace(/\bw\/o\b/g, "without").replace(/\bw\/\b/g, "with").replace(/\bw\s/g, "with ");

            // AMD variants — "wet amd" → search for exudative/active CNV category
            q = q.replace(/\bwet\s*amd\b/g, "amd cnv");
            q = q.replace(/\bdry\s*amd\b/g, "amd dry");
            q = q.replace(/\bwet\s*macular\s*degeneration\b/g, "amd cnv");
            q = q.replace(/\bdry\s*macular\s*degeneration\b/g, "amd dry");
            q = q.replace(/\bmacular\s*degeneration\b/g, "amd");
            q = q.replace(/\bneovascular\s*amd\b/g, "amd cnv");
            q = q.replace(/\bexudative\s*amd\b/g, "amd cnv");
            q = q.replace(/\bnon-?exudative\s*amd\b/g, "amd dry");
            q = q.replace(/\batrophic\s*amd\b/g, "amd atrophic");
            q = q.replace(/\bwet\b/g, "cnv");

            // Diabetic
            q = q.replace(/\bdiabetic\s*macular\s*edema\b/g, "dme");
            q = q.replace(/\bdiabetic\s*retinopathy\b/g, "diabetic");
            q = q.replace(/\bnon-?proliferative\s*diabetic\b/g, "npdr");
            q = q.replace(/\bproliferative\s*diabetic\b/g, "pdr");
            q = q.replace(/\bdiabetes\b/g, "diabetic");
            q = q.replace(/\bnpdr\b/g, "npdr");
            q = q.replace(/\bpdr\b/g, "pdr");
            q = q.replace(/\bdme\b/g, "dme");

            // Glaucoma
            q = q.replace(/\bpoag\b/g, "primary open-angle");
            q = q.replace(/\bntg\b/g, "low-tension");
            q = q.replace(/\bnvg\b/g, "neovascular glaucoma");
            q = q.replace(/\bpxf\b/g, "pseudoexfoliation");
            q = q.replace(/\bopen\s*angle\s*glaucoma\b/g, "primary open-angle");
            q = q.replace(/\bangle\s*closure\b/g, "angle-closure");
            q = q.replace(/\bnarrow\s*angle\b/g, "angle-closure");
            q = q.replace(/\bocular\s*hypertension\b/g, "ocular hypertension");
            q = q.replace(/\boht\b/g, "ocular hypertension");

            // Vein/artery occlusions
            q = q.replace(/\bbranch\s*retinal\s*vein\s*occlusion\b/g, "brvo");
            q = q.replace(/\bcentral\s*retinal\s*vein\s*occlusion\b/g, "crvo");
            q = q.replace(/\bhemi\s*retinal\s*vein\s*occlusion\b/g, "hrvo");
            q = q.replace(/\bcentral\s*retinal\s*artery\s*occlusion\b/g, "crao");
            q = q.replace(/\bbranch\s*retinal\s*artery\s*occlusion\b/g, "brao");
            q = q.replace(/\bvein\s*occlusion\b/g, "rvo");
            q = q.replace(/\bartery\s*occlusion\b/g, "artery occlusion");
            q = q.replace(/\bcrvo\b/g, "crvo").replace(/\bbrvo\b/g, "brvo").replace(/\bhrvo\b/g, "hrvo");
            q = q.replace(/\bcrao\b/g, "crao").replace(/\bbrao\b/g, "brao");

            // Retinal conditions
            q = q.replace(/\bretinal\s*detachment\b/g, "retinal detachment");
            q = q.replace(/\brd\b/g, "retinal detachment").replace(/\brrd\b/g, "rhegmatogenous");
            q = q.replace(/\bepiretinal\s*membrane\b/g, "epiretinal");
            q = q.replace(/\bmacular\s*pucker\b/g, "epiretinal");
            q = q.replace(/\berm\b/g, "epiretinal");
            q = q.replace(/\bmacular\s*hole\b/g, "macular hole");
            q = q.replace(/\bfull\s*thickness\s*macular\s*hole\b/g, "macular hole");
            q = q.replace(/\bftmh\b/g, "macular hole");
            q = q.replace(/\blamellar\s*hole\b/g, "lamellar");
            q = q.replace(/\bpvd\b/g, "vitreous detachment");
            q = q.replace(/\bvmt\b/g, "vitreomacular traction");
            q = q.replace(/\bvh\b/g, "vitreous hemorrhage");
            q = q.replace(/\bfloaters\b/g, "vitreous");
            q = q.replace(/\bcsr\b/g, "central serous").replace(/\bcscr\b/g, "central serous");
            q = q.replace(/\bcme\b/g, "cystoid macular edema");

            // Cataracts & lens
            q = q.replace(/\bcataract\b/g, "cataract");
            q = q.replace(/\bpsc\b/g, "posterior subcapsular");
            q = q.replace(/\bnuclear\s*sclerosis\b/g, "nuclear");
            q = q.replace(/\bns\b/g, "nuclear");
            q = q.replace(/\bpseudophakia\b/g, "pseudophakia");
            q = q.replace(/\biol\b/g, "pseudophakia");
            q = q.replace(/\baphakia\b/g, "aphakia");
            q = q.replace(/\bdislocated\s*lens\b/g, "subluxation");
            q = q.replace(/\bdislocated\s*iol\b/g, "dislocated");

            // Geographic atrophy
            q = q.replace(/\bgeographic\s*atrophy\b/g, "geographic atrophy");
            q = q.replace(/\bga\b/g, "geographic atrophy");

            // Other mappings
            q = q.replace(/\bcnv\b/g, "choroidal neovascularization");
            q = q.replace(/\bcnvm\b/g, "choroidal neovascularization");
            q = q.replace(/\bped\b/g, "pigment epithelial detachment");
            q = q.replace(/\brp\b/g, "retinitis pigmentosa").replace(/\brop\b/g, "retinopathy of prematurity");
            q = q.replace(/\bnaion\b/g, "ischemic optic neuropathy").replace(/\baion\b/g, "ischemic optic");
            q = q.replace(/\bhtn\s*retinopathy\b/g, "hypertensive retinopathy");
            q = q.replace(/\bhtn\b/g, "hypertensive");
            q = q.replace(/\bt1dm\b/g, "t1dm").replace(/\bt2dm\b/g, "t2dm");
            q = q.replace(/\btype\s*1\s*diabetes\b/g, "t1dm").replace(/\btype\s*2\s*diabetes\b/g, "t2dm");
            q = q.replace(/\btype\s*1\b/g, "t1dm").replace(/\btype\s*2\b/g, "t2dm");

            // Symptoms
            q = q.replace(/\bblurry\s*vision\b/g, "visual disturbance");
            q = q.replace(/\bblurred\s*vision\b/g, "visual disturbance");
            q = q.replace(/\bvision\s*loss\b/g, "visual disturbance");
            q = q.replace(/\bflashes\b/g, "photopsia");
            q = q.replace(/\bflash\b/g, "photopsia");

            return q;
          };

          const q = expandQuery(codeSearch);
          // Split into words for AND matching — all terms must appear somewhere in enriched haystack
          const terms = q.split(/\s+/).filter(Boolean);

          // Enrich each entry with extra searchable aliases so natural-language queries match
          const enrichHay = (c) => {
            let hay = (c.code + " " + c.desc + " " + c.cat).toLowerCase();
            // Add laterality aliases: (OD) → right eye right od, (OS) → left eye left os, (OU) → both eyes bilateral ou
            if (hay.includes("(od)")) hay += " right eye right od";
            if (hay.includes("(os)")) hay += " left eye left os";
            if (hay.includes("(ou)")) hay += " both eyes bilateral ou";
            // AMD aliases
            if (hay.includes("cnv") || hay.includes("exudative")) hay += " wet wet amd neovascular";
            if (hay.includes("dry amd") || hay.includes("early dry") || hay.includes("intermediate dry") || hay.includes("drusen")) hay += " dry dry amd non-exudative nonexudative";
            if (hay.includes("geographic atrophy") || hay.includes("atrophic")) hay += " ga geographic atrophy advanced dry";
            if (c.cat === "AMD") hay += " macular degeneration armd";
            // Diabetic aliases
            if (hay.includes("dme")) hay += " diabetic macular edema";
            if (hay.includes("npdr")) hay += " non-proliferative nonproliferative diabetic retinopathy";
            if (hay.includes("pdr")) hay += " proliferative diabetic retinopathy";
            if (c.cat === "Diabetic") hay += " diabetes diabetic retinopathy dr";
            // RVO aliases
            if (hay.includes("brvo")) hay += " branch retinal vein occlusion";
            if (hay.includes("crvo")) hay += " central retinal vein occlusion";
            if (hay.includes("hrvo")) hay += " hemiretinal hemi retinal vein occlusion";
            if (c.cat === "RVO") hay += " vein occlusion rvo";
            // Artery occlusion aliases
            if (hay.includes("crao")) hay += " central retinal artery occlusion";
            if (hay.includes("brao")) hay += " branch retinal artery occlusion";
            // Macular aliases
            if (hay.includes("epiretinal")) hay += " erm macular pucker membrane";
            if (hay.includes("macular hole")) hay += " ftmh full thickness";
            if (hay.includes("vitreomacular traction")) hay += " vmt";
            if (hay.includes("cystoid macular edema")) hay += " cme";
            if (hay.includes("central serous")) hay += " csr cscr";
            if (hay.includes("pigment epithelial detachment")) hay += " ped";
            if (hay.includes("choroidal neovascularization")) hay += " cnv cnvm";
            // Vitreous aliases
            if (hay.includes("vitreous detachment")) hay += " pvd posterior vitreous detachment";
            if (hay.includes("vitreous hemorrhage")) hay += " vh";
            if (hay.includes("vitreous opacities") || hay.includes("floaters")) hay += " floaters spots";
            // Cataract aliases
            if (hay.includes("nuclear")) hay += " ns nuclear sclerosis";
            if (hay.includes("posterior subcapsular")) hay += " psc";
            if (hay.includes("pseudophakia") || hay.includes("pseudophakic")) hay += " iol implant lens";
            // Glaucoma aliases
            if (hay.includes("primary open-angle")) hay += " poag open angle";
            if (hay.includes("low-tension")) hay += " ntg normal tension";
            if (hay.includes("neovascular glaucoma")) hay += " nvg";
            if (hay.includes("pseudoexfoliation")) hay += " pxf pex";
            if (hay.includes("ocular hypertension")) hay += " oht";
            if (hay.includes("angle-closure")) hay += " narrow angle closed angle";
            // Retinal detachment aliases
            if (hay.includes("retinal detachment")) hay += " rd";
            if (hay.includes("rhegmatogenous")) hay += " rrd";
            // Other aliases
            if (hay.includes("retinitis pigmentosa")) hay += " rp";
            if (hay.includes("retinopathy of prematurity")) hay += " rop";
            if (hay.includes("ischemic optic neuropathy")) hay += " naion aion";
            if (hay.includes("hypertensive retinopathy")) hay += " htn";
            if (hay.includes("photopsia")) hay += " flashes flash";
            if (hay.includes("visual disturbance")) hay += " blurry blurred vision loss";
            if (hay.includes("metamorphopsia")) hay += " distortion wavy";
            if (hay.includes("scotoma")) hay += " blind spot";
            return hay;
          };

          const filtered = terms.length ? ICD10_DB.filter(c => {
            const hay = enrichHay(c);
            return terms.every(t => hay.includes(t));
          }) : ICD10_DB;
          const cats = [...new Set(filtered.map(c => c.cat))];

          return (
            <div>
              <div style={{ marginBottom: 14 }}>
                <div style={{ fontSize: "0.9rem", fontWeight: 700, color: S.bright }}>ICD-10 Code Lookup</div>
                <div style={{ fontSize: "0.72rem", color: S.muted, marginTop: 2 }}>Search by code, diagnosis, or category. Quick reference from your retina coding dictionary.</div>
              </div>
              <input
                value={codeSearch}
                onChange={e => setCodeSearch(e.target.value)}
                placeholder="Search codes... (e.g., wet amd left eye, BRVO, diabetic macular edema, floaters)"
                style={{
                  display: "block", width: "100%", background: S.bg, border: `1px solid ${S.border}`, borderRadius: 8,
                  padding: "10px 14px", color: S.text, fontFamily: S.font, fontSize: "0.84rem", boxSizing: "border-box", marginBottom: 14,
                }}
              />
              <div style={{ fontSize: "0.68rem", color: S.muted, marginBottom: 10 }}>
                {filtered.length} codes {q ? "matching" : "total"} across {cats.length} categories
              </div>
              {cats.map(cat => (
                <div key={cat} style={{ marginBottom: 14 }}>
                  <div style={{ fontSize: "0.7rem", color: S.accent, fontWeight: 600, marginBottom: 6, borderBottom: `1px solid ${S.border}`, paddingBottom: 4 }}>
                    {cat}
                  </div>
                  {filtered.filter(c => c.cat === cat).map((c, i) => (
                    <div key={i} style={{ display: "flex", alignItems: "baseline", gap: 10, padding: "3px 0" }}>
                      <span style={{ background: S.bg, border: `1px solid ${S.border}`, borderRadius: 4, padding: "1px 7px", fontSize: "0.74rem", fontFamily: S.mono, fontWeight: 700, color: S.accentLight, flexShrink: 0, minWidth: 90 }}>
                        {c.code}
                      </span>
                      <span style={{ fontSize: "0.78rem", color: T.muted, lineHeight: 1.4 }}>{c.desc}</span>
                    </div>
                  ))}
                </div>
              ))}
              {filtered.length === 0 && (
                <div style={{ textAlign: "center", padding: "40px 0", color: T.muted }}>No codes match "{codeSearch}"</div>
              )}
            </div>
          );
        })()}
      </div>
    </div>
  );
}
