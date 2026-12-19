// ── Hub API timeouts + plain error wording (R5, Dec 2026) ─────────────────
// Clinic-day resilience: a hung request used to leave the spinner on forever,
// and a failure showed raw text ("Failed to fetch"). Every hub API call now has
// a timeout (AbortController; a caller's own signal still works), and failures
// map to a plain sentence the doctor can act on.
//
// Pure module: no window / React. main.jsx wires guardedFetch into window.fetch;
// the pages call hubErrorText() in their catch blocks. Nothing here reads or
// keeps request bodies, response text or error messages — failure reports carry
// only { kind, name, where, status } (see clientEvents.js).

// Per-path timeouts (ms). Note generation may legitimately take long.
export const TIMEOUTS = {
  "/api/generate-note": 150_000,
  "/api/generate-hpi": 150_000,
  "/api/transcribe": 90_000,
  "/api/cleanup-transcript": 90_000,
  // Judgement call (Dec 2026): these also wait on a model or render a PDF —
  // 30 s would cut off a long but healthy answer.
  "/api/ask": 90_000,
  "/api/desk-assist": 90_000,
  "/api/cpt-assist": 90_000,
  "/api/extract-pbm-fields": 90_000,
  "/api/education-pdf": 90_000,
  "/api/surgical-package-pdf": 90_000,
  "/api/new-patient-package-pdf": 90_000,
};
export const DEFAULT_TIMEOUT = 30_000;

// The doctor-facing sentences.
export const MSG = {
  timeout: "The hub took too long to answer. Your dictation is still here — try again.",
  network: "Can't reach the hub right now. Check the internet connection — your dictation is still here.",
  rate: "Too many requests in a short time. Wait a minute and try again.",
  server: "The hub had a problem making this note. Your dictation is still here — try again in a moment.",
};
const SERVER_KINDS = new Set(["timeout", "overloaded", "model-error", "server"]);

const urlOf = (input) => (typeof input === "string" ? input : input && typeof input.url === "string" ? input.url : input ? String(input) : "");

/**
 * The hub API path ("/api/generate-note", no query) of a request URL, or null
 * when the URL is not a hub API call (Supabase, static files, other sites).
 */
export function hubApiPath(input, apiBase) {
  const url = urlOf(input);
  if (!url) return null;
  let rest = null;
  const base = typeof apiBase === "string" ? apiBase.replace(/\/+$/, "") : "";
  if (url.startsWith("/api/")) rest = url;
  else if (base && url.startsWith(base + "/api/")) rest = url.slice(base.length);
  else if (/^https?:\/\/[^/]*railway\.app\/api\//i.test(url)) rest = url.replace(/^https?:\/\/[^/]+/i, "");
  if (!rest) return null;
  const path = rest.split(/[?#]/)[0];
  return path.length > 1 ? path : null;
}

export function timeoutFor(path) {
  if (!path) return 0;
  return TIMEOUTS[path] || DEFAULT_TIMEOUT;
}

/** Failures worth reporting: timeout, network, HTTP 429 and 5xx (never 4xx validation or 401). */
export function shouldReportStatus(status) {
  return status === 429 || (Number.isInteger(status) && status >= 500 && status <= 599);
}

/**
 * Wrap a fetch so hub API calls get a timeout and failures are counted.
 *   rawFetch(input, init) — the fetch to call
 *   report({ kind, name, where, status }) — failure sink (optional)
 * Non-API URLs pass straight through. Calls to `skipReportPath` are never reported.
 * A timeout rejects with an Error named "TimeoutError" (hubKind "timeout");
 * a network failure rethrows the original error with hubKind "network".
 */
export function makeGuardedFetch({ rawFetch, apiBase, report = () => {}, skipReportPath = "/api/client-events", setTimer = setTimeout, clearTimer = clearTimeout, AbortCtl = globalThis.AbortController }) {
  const safeReport = (ev) => { try { report(ev); } catch { /* never break a request */ } };
  return function guardedFetch(input, init = {}) {
    const path = hubApiPath(input, apiBase);
    const ms = timeoutFor(path);
    if (!path || !ms || typeof AbortCtl !== "function") return rawFetch(input, init);
    const reportable = path !== skipReportPath;
    const ctl = new AbortCtl();
    const outer = init && init.signal;
    let timedOut = false;
    if (outer) {
      if (outer.aborted) ctl.abort(outer.reason);
      else outer.addEventListener("abort", () => ctl.abort(outer.reason), { once: true });
    }
    // The timer keeps running while the body is read (res.json()), so a stalled
    // body also ends; aborting an already-finished request does nothing.
    const timer = setTimer(() => { timedOut = true; ctl.abort(); }, ms);
    return rawFetch(input, { ...init, signal: ctl.signal }).then(
      (res) => {
        if (reportable && res && shouldReportStatus(res.status)) {
          safeReport({ kind: "request", name: "http", where: path, status: res.status });
        }
        return res;
      },
      (err) => {
        clearTimer(timer);
        if (timedOut) {
          const e = new Error("The hub took too long to answer.");
          e.name = "TimeoutError";
          e.hubKind = "timeout";
          if (reportable) safeReport({ kind: "request", name: "timeout", where: path, status: null });
          throw e;
        }
        if (outer && outer.aborted) throw err; // the caller cancelled — not a failure
        if (err && typeof err === "object") { try { err.hubKind = "network"; } catch { /* frozen */ } }
        if (reportable) safeReport({ kind: "request", name: "network", where: path, status: null });
        throw err;
      },
    );
  };
}

/** An Error for a non-2xx hub response: carries status and the parsed body (if JSON). */
export function hubHttpError(status, data) {
  const e = new Error(`HTTP ${status}`);
  e.name = "HubHttpError";
  e.status = status;
  e.data = data && typeof data === "object" ? data : null;
  return e;
}

/** Read a hub response as JSON; a non-2xx answer throws hubHttpError (body kept for wording). */
export async function readHubJson(res) {
  let data = null;
  try { data = await res.json(); } catch (e) {
    if (res.ok) throw e;
  }
  if (!res.ok) throw hubHttpError(res.status, data);
  return data;
}

const isOffline = () => { try { return typeof navigator !== "undefined" && navigator.onLine === false; } catch { return false; } };

/**
 * Plain sentence for a failed hub call.
 *   err      — the thrown error (timeout / network / hubHttpError / other)
 *   fallback — text when nothing here applies (e.g. the app's own wording)
 * Order: the server's own plain { error, errorKind } → timeout → network →
 * 429 → 5xx → other 4xx with a server error string → fallback.
 * HTTP 401 keeps what the app did before: the server's error text, else `fallback`.
 */
export function hubErrorText(err, fallback = "Something went wrong. Your dictation is still here — try again.") {
  const data = err && err.data && typeof err.data === "object" ? err.data : null;
  if (data && SERVER_KINDS.has(data.errorKind) && typeof data.error === "string" && data.error.trim()) return data.error.trim();
  const kind = err && err.hubKind;
  const name = err && err.name;
  if (kind === "timeout" || name === "TimeoutError" || name === "AbortError") return MSG.timeout;
  if (kind === "network" || (name === "TypeError" && /fetch|network|load failed/i.test(String(err.message || ""))) || isOffline()) return MSG.network;
  const status = err && Number.isInteger(err.status) ? err.status : null;
  if (status === 429) return MSG.rate;
  if (status && status >= 500) return MSG.server;
  if (status && data) {
    if (typeof data.error === "string" && data.error.trim()) return data.error.trim();
    if (data.error && typeof data.error.message === "string") return data.error.message;
  }
  return fallback;
}
