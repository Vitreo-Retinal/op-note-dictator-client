// Drugs paid below VRA's cost (Mari, Dec 29 2026: "This is critical that we don't miss
// when a payer is not covering the cost of our drugs"). Pure wording/shape helpers for
// DrugLossWarning.jsx, tested in scripts/drugLoss.test.js.
// Data: hub_drug_losses() through the hub server (doctor / manager sign-in only).
import { joinAnd, monthLabel, price } from "./rateText.js";

/** "Ranibizumab (Lucentis) — 0.5 mg (AMD/RVO dose)" → "Lucentis 0.5 mg". */
export function shortDrug(name) {
  const s = String(name || "");
  const brand = (/\(([^,()]+)/.exec(s) || [])[1];
  const dose = (/—\s*([\d.]+\s*mg)\b/.exec(s) || [])[1];
  if (!brand) return s;
  return dose ? `${brand.trim()} ${dose}` : brand.trim();
}

/** "Harvard Pilgrim (Point32)" → "Harvard Pilgrim". */
export const shortPayer = (name) => String(name || "").replace(/\s*\(.*\)\s*$/, "");

const list = (d, k) => (d && Array.isArray(d[k]) ? d[k] : []);
const uniq = (a) => [...new Set(a)];

/** "2027-01-01" → "Jan 1, 2027". */
export function dayLabel(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ""));
  const mon = m && monthLabel(`${m[1]}-${m[2]}`);
  return mon ? `${mon.slice(0, 3)} ${Number(m[3])}, ${m[1]}` : "";
}

/** The answer in display shape, or null when there is nothing usable. */
export function lossView(data) {
  if (!data || typeof data !== "object" || !Array.isArray(data.losses)) return null;
  const row = (r) => ({
    drug: shortDrug(r.drug), payer: shortPayer(r.payer), paid: price(r.net), cost: price(r.cost), loss: price(r.loss),
    afterCut: Number(r.net) < Number(r.paid), month: monthLabel(r.rate_month), from: dayLabel(r.effective_from), plans: r.plans || [],
    costDate: dayLabel(r.cost_as_of), costBehind: !!r.cost_behind,
  });
  return {
    losses: list(data, "losses").map(row),
    upcoming: list(data, "upcoming").map(row),
    oldRates: list(data, "old_rates").map((r) => ({ payer: shortPayer(r.payer), month: monthLabel(r.rate_month), plans: r.plans || [] })),
    noCost: list(data, "no_cost").map(shortDrug),
    costAsOf: dayLabel(data.cost_as_of),
    costOld: !!data.cost_old,
    costBehind: [...list(data, "losses"), ...list(data, "upcoming")].some((r) => r.cost_behind),
    oldCosts: list(data, "old_costs").map((r) => ({ drug: shortDrug(r.drug), date: dayLabel(r.as_of) })),
  };
}

/** Home-page headline, e.g. "Losing money: Lucentis 0.5 mg, Byooviz 0.5 mg" — null when nothing is wrong. */
export function lossHeadline(v) {
  if (!v) return null;
  const now = uniq(v.losses.map((r) => r.drug));
  if (now.length) return `Paid below our cost: ${joinAnd(now)}`;
  const soon = uniq(v.upcoming.map((r) => r.drug));
  if (soon.length) return `Below our cost from ${v.upcoming[0].from}: ${joinAnd(soon)}`;
  if (v.costOld) return "Drug costs need updating";
  if (v.oldRates.length) return `Insurer rates out of date: ${joinAnd(uniq(v.oldRates.map((r) => r.payer)))}`;
  return null;
}

/** Second line of the home banner. */
export function lossSubline(v) {
  if (!v) return "";
  const parts = [];
  if (v.losses.length) parts.push(`${uniq(v.losses.map((r) => r.payer)).length} payer${uniq(v.losses.map((r) => r.payer)).length === 1 ? "" : "s"}`);
  if (v.losses.length && v.upcoming.length) parts.push(`more from ${v.upcoming[0].from}`);
  if ((v.losses.length || v.upcoming.length) && v.oldRates.length) parts.push("some insurer rates out of date");
  return parts.join(" · ");
}
