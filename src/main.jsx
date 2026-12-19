import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import LeaApp from './LeaApp.jsx'
import { isLeaPath } from './lib/retinaRx.js'
import ErrorBoundary from './ErrorBoundary.jsx'
import { makeGuardedFetch } from './lib/netGuard.js'
import { makeClientEvents, setClientEventsSink, reportClientEvent, errorName } from './lib/clientEvents.js'

// ── Auth token wrapper (added July 2026) ──────────────────────────────────
// After login, the server issues a token (stored in sessionStorage).
// This wrapper attaches it to every API call automatically, so the
// individual components don't need any changes.
const RAW_FETCH = window.fetch.bind(window);
const API_BASE = import.meta.env.VITE_API_BASE || "https://op-note-dictator-server-production.up.railway.app";

// Know when it breaks (R6, Dec 2026): crashes and failed hub requests are sent
// to POST /api/client-events as names only ({ kind, name, where, status } —
// never a message, stack, query string or note text). lib/clientEvents.js.
const clientEvents = makeClientEvents({
  send: (events, { keepalive }) => {
    let token = null;
    try { token = sessionStorage.getItem("vra_token"); } catch { token = null; }
    if (!token) return null; // the server would refuse it — drop quietly
    // Raw fetch: never timed, never counted, never reported (no loop on its own failures).
    return RAW_FETCH(`${API_BASE}/api/client-events`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ events }),
      keepalive,
    });
  },
});
setClientEventsSink(clientEvents.report);
window.addEventListener("pagehide", () => clientEvents.flush(true));
window.addEventListener("error", (e) => reportClientEvent({ kind: "crash", name: errorName(e && e.error), where: "window", status: null }));
window.addEventListener("unhandledrejection", (e) => reportClientEvent({ kind: "crash", name: errorName(e && e.reason), where: "window", status: null }));

// Clinic-day resilience (R5, Dec 2026): every hub API call gets a timeout
// (150 s note generation, 90 s transcription, 30 s otherwise — lib/netGuard.js)
// and its failures are counted above. Supabase, static files and the live
// dictation WebSocket are untouched.
const GUARDED_FETCH = makeGuardedFetch({ rawFetch: RAW_FETCH, apiBase: API_BASE, report: reportClientEvent });
window.fetch = (input, init = {}) => {
  const url = typeof input === "string" ? input : (input && input.url) || "";
  const token = sessionStorage.getItem("vra_token");
  if (token && (url.includes("railway.app") || url.startsWith("/api/"))) {
    init.headers = { ...(init.headers || {}), Authorization: `Bearer ${token}` };
  }
  return GUARDED_FETCH(input, init);
};

// LEA Hub (Oct 2026): the same client under /lea/ (retina-rx.vercel.app/lea/)
// runs LeaApp — Doctor + Tech only, signed in by the Retina-Rx front door.
// Every other path is the VRA hub, unchanged.
const Root = isLeaPath() ? LeaApp : App;

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary area="app">
      <Root />
    </ErrorBoundary>
  </React.StrictMode>
)
