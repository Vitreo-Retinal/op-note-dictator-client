import { Component } from "react";
import { T, btn } from "./theme.js";
import { reportClientEvent, errorName, areaName } from "./lib/clientEvents.js";
import { dictationDraft } from "./lib/dictationDraft.js";

// ── Crash guard (R5 / R6, Dec 2026) ───────────────────────────────────────
// A render error used to blank the whole hub (white page). Each boundary shows a
// short plain message + Reload instead, and reports the crash with only the
// error's constructor name and this boundary's `area` — never error.message or
// the stack (they can hold note text).
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    reportClientEvent({ kind: "crash", name: errorName(error), where: areaName(this.props.area), status: null });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    let draft = false;
    try { draft = dictationDraft().exists(); } catch { draft = false; }
    return (
      <div role="alert" style={{ maxWidth: 520, margin: "48px auto", padding: "24px 22px", background: T.surface, border: `1px solid ${T.line}`, borderRadius: T.rLg, fontFamily: T.sans, color: T.ink, textAlign: "center", boxSizing: "border-box" }}>
        <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 8 }}>Something went wrong on this screen.</div>
        {draft && (
          <div style={{ fontSize: 13.5, color: T.ink2, marginBottom: 8 }}>
            Your unsent dictation is saved in this tab and comes back after you reload.
          </div>
        )}
        <button type="button" onClick={() => window.location.reload()} style={btn("primary", { marginTop: 8 })}>Reload</button>
      </div>
    );
  }
}
