// ── Know when it breaks: client events, names only (R6, Dec 2026) ─────────
// The hub reports crashes and failed hub API requests to POST /api/client-events
// as { events: [{ kind, name, where, status }] }. Names only — never an error
// message, a stack, a URL query, dictation or note text. The server rejects
// anything outside these rules, and so does cleanEvent() here first:
//   kind   "crash" | "request"
//   name   /^[A-Za-z0-9_.:-]{1,40}$/  (crash: Error constructor name; request: timeout | network | http)
//   where  /^[A-Za-z0-9_./:-]{1,60}$/ (request: API path without query; crash: boundary area / "window")
//   status integer HTTP status for "http", else null
//
// Batched (debounced ~5 s, at most 20 per POST), flushed on pagehide, capped at
// ~50 per page load; a failed send is dropped, never retried in a loop.
// Pure: the sender is injected (main.jsx uses the raw fetch with keepalive).

export const NAME_RX = /^[A-Za-z0-9_.:-]{1,40}$/;
export const WHERE_RX = /^[A-Za-z0-9_./:-]{1,60}$/;
const KINDS = new Set(["crash", "request"]);
const REQUEST_NAMES = new Set(["timeout", "network", "http"]);

/** A valid event, or null. */
export function cleanEvent(ev) {
  if (!ev || typeof ev !== "object") return null;
  const { kind, name, where } = ev;
  if (!KINDS.has(kind)) return null;
  if (typeof name !== "string" || !NAME_RX.test(name)) return null;
  if (kind === "request" && !REQUEST_NAMES.has(name)) return null;
  if (typeof where !== "string" || !WHERE_RX.test(where)) return null;
  let status = null;
  if (kind === "request" && name === "http") {
    if (!Number.isInteger(ev.status) || ev.status < 100 || ev.status > 599) return null;
    status = ev.status;
  }
  return { kind, name, where, status };
}

/** The constructor name of a thrown value ("TypeError"), or "Error". Never its message. */
export function errorName(err) {
  let n = "";
  try {
    if (err && typeof err === "object") n = (err.constructor && err.constructor.name) || err.name || "";
  } catch { n = ""; }
  return typeof n === "string" && NAME_RX.test(n) && n !== "Object" ? n : "Error";
}

/** A boundary area name made safe for `where` ("page:doctor"). */
export function areaName(area) {
  const s = String(area || "app").replace(/[^A-Za-z0-9_./:-]/g, "-").slice(0, 60);
  return s || "app";
}

/**
 * makeClientEvents({ send, ... }) → { report(ev), flush(onLeave), pending() }
 *   send(events, { keepalive }) — posts one batch; its errors are swallowed
 */
export function makeClientEvents({ send, delay = 5000, batchMax = 20, maxPerLoad = 50, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let queue = [];
  let accepted = 0;
  let timer = null;
  function flush(onLeave = false) {
    if (timer) { clearTimer(timer); timer = null; }
    if (!queue.length) return;
    const batch = queue.slice(0, batchMax);
    queue = []; // extras beyond one batch are dropped
    try {
      const p = send(batch, { keepalive: !!onLeave });
      if (p && typeof p.catch === "function") p.catch(() => {});
    } catch { /* never throw from reporting */ }
  }
  function report(ev) {
    const e = cleanEvent(ev);
    if (!e || accepted >= maxPerLoad) return false;
    accepted += 1;
    queue.push(e);
    if (queue.length >= batchMax) flush(false);
    else if (!timer) timer = setTimer(() => { timer = null; flush(false); }, delay);
    return true;
  }
  return { report, flush, pending: () => queue.slice() };
}

// One sink for the whole page (main.jsx installs it; the error boundary and the
// fetch guard report through it). Before it is installed, reports are dropped.
let sink = null;
export function setClientEventsSink(fn) { sink = typeof fn === "function" ? fn : null; }
export function reportClientEvent(ev) { try { if (sink) sink(ev); } catch { /* never throw */ } }
