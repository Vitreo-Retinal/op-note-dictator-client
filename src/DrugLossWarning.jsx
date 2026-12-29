// Red warning when a payer pays less than VRA's cost for a drug (Dec 2026).
// <DrugLossBanner/>  — Home (doctor / manager signed in): one line, opens the Rates page.
// <DrugLossPanel/>   — top of the Rates page: every loss, what is coming, and which rates are too old to trust.
// The server answers only doctor / manager sign-ins; anyone else gets nothing and sees nothing.
import { useEffect, useState } from "react";
import { hubRpc } from "./lib/hubRpc.js";
import { lossView, lossHeadline, lossSubline } from "./lib/drugLoss.js";
import { joinAnd } from "./lib/rateText.js";
import { T, card } from "./theme.js";
import { AlertIcon, ChevronRightIcon } from "./icons.jsx";

const RED_LINE = "#F0C4BF";

function useDrugLosses(enabled) {
  const [state, setState] = useState({ view: null, failed: false });
  useEffect(() => {
    if (!enabled) { setState({ view: null, failed: false }); return undefined; }
    let live = true;
    hubRpc("hub_drug_losses").then(({ data, error }) => { if (live) setState({ view: error ? null : lossView(data), failed: !!error || !lossView(data) }); });
    return () => { live = false; };
  }, [enabled]);
  return state;
}

export function DrugLossBanner({ enabled, onOpen, style }) {
  const { view } = useDrugLosses(enabled);
  const head = lossHeadline(view);
  if (!enabled || !head) return null;
  const red = view.losses.length > 0 || view.upcoming.length > 0;
  const c = red ? T.red : T.amber;
  const sub = lossSubline(view);
  return (
    <button type="button" onClick={onOpen}
      style={{ display: "flex", alignItems: "center", gap: 12, width: "100%", boxSizing: "border-box", minHeight: 52, padding: "10px 14px", marginTop: 14, textAlign: "left", background: red ? T.redSoft : T.amberSoft, border: `1px solid ${red ? RED_LINE : T.goldSoft}`, borderRadius: T.r, color: c, fontFamily: T.sans, cursor: "pointer", ...style }}>
      <span style={{ display: "flex", flexShrink: 0 }}><AlertIcon size={18} /></span>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: "block", fontSize: 14, fontWeight: 600, lineHeight: 1.35 }}>{head}</span>
        {sub && <span style={{ display: "block", fontSize: 12.5, color: T.ink2, marginTop: 1 }}>{sub}</span>}
      </span>
      <span style={{ display: "flex", flexShrink: 0 }}><ChevronRightIcon /></span>
    </button>
  );
}

const Row = ({ r, first, upcoming }) => (
  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12, padding: "9px 14px", borderTop: first ? "none" : `1px solid ${T.line}` }}>
    <span style={{ minWidth: 0 }}>
      <span style={{ display: "block", fontSize: 13.5, color: T.ink }}><b style={{ fontWeight: 600 }}>{r.drug}</b> · {r.payer}</span>
      <span style={{ display: "block", fontSize: 12.5, color: T.muted, marginTop: 1, lineHeight: 1.45 }}>
        {upcoming ? `From ${r.from}: pays` : "Pays"} {r.paid}{r.afterCut ? " after the 2% Medicare cut" : ""}, costs us {r.cost}{!upcoming && r.month ? ` · ${r.month} rate` : ""}
      </span>
      {r.costDate && <span style={{ display: "block", fontSize: 12.5, color: r.costBehind ? T.amber : T.muted, marginTop: 1 }}>Our cost is from {r.costDate}{r.costBehind ? ", so it may have changed" : ""}</span>}
    </span>
    <span style={{ fontFamily: T.mono, fontSize: 13.5, fontWeight: 600, color: T.red, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>−{r.loss}/dose</span>
  </div>
);

const Head = ({ children }) => (
  <div style={{ padding: "8px 14px", background: T.redSoft, borderBottom: `1px solid ${RED_LINE}`, borderTop: `1px solid ${RED_LINE}`, fontSize: 13, fontWeight: 600, color: T.red }}>{children}</div>
);

export function DrugLossPanel() {
  const { view, failed } = useDrugLosses(true);
  if (failed) return <div style={{ fontSize: 13, color: T.amber, marginBottom: 16 }}>Could not check for drugs paid below our cost. Reload to try again.</div>;
  if (!view) return null;
  const small = { fontSize: 12.5, color: T.ink2, lineHeight: 1.55, padding: "9px 14px", borderTop: `1px solid ${T.line}` };
  const any = view.losses.length > 0 || view.upcoming.length > 0;
  return (
    <section aria-label="Drugs paid below our cost" style={card({ overflow: "hidden", marginBottom: 20, borderColor: any ? RED_LINE : T.line })}>
      {view.losses.length > 0
        ? <><Head>Paid below our cost now</Head>{view.losses.map((r, i) => <Row key={i} r={r} first={i === 0} />)}</>
        : <div style={{ ...small, borderTop: "none" }}>No drug is paid below our cost at current rates.</div>}
      {view.upcoming.length > 0 && <><Head>Coming next</Head>{view.upcoming.map((r, i) => <Row key={i} r={r} first={i === 0} upcoming />)}</>}
      {view.oldRates.length > 0 && (
        <div style={{ ...small, color: T.amber, background: T.amberSoft }}>
          <b style={{ fontWeight: 600 }}>Rates too old to trust, so a loss could be hidden:</b>{" "}
          {view.oldRates.map((o) => `${o.plans.length === 1 ? o.plans[0] : o.payer}, ${o.month || "month unknown"}`).join("; ")}.
        </div>
      )}
      {view.costOld
        ? <div style={{ ...small, color: T.amber, background: T.amberSoft }}>Our newest drug costs are from {view.costAsOf}. Ask Brittany for this quarter's cost sheet.</div>
        : view.oldCosts.length > 0 && <div style={{ ...small, color: T.amber, background: T.amberSoft }}>Our cost not checked this quarter: {joinAnd(view.oldCosts.map((o) => `${o.drug} (${o.date})`))}.</div>}
      <div style={{ ...small, color: T.muted, background: T.paper }}>
        Newest cost sheet: {view.costAsOf}. Costs are before rebates.{view.noCost.length > 0 ? ` Not checked, no cost on file: ${joinAnd(view.noCost)}.` : ""} Medicare Advantage plans don't publish rates.
      </div>
    </section>
  );
}
