import test from "node:test";
import assert from "node:assert/strict";
import { shortDrug, shortPayer, dayLabel, lossView, lossHeadline, lossSubline } from "../src/lib/drugLoss.js";

const L5 = "Ranibizumab (Lucentis) — 0.5 mg (AMD/RVO dose)";
const row = (o) => ({ payer: "Medicare", code: "J2778", drug: L5, paid: 131.9, net: 129.79, cost: 194.22, loss: 64.43, rate_month: "2026-10", effective_from: null, plans: [], ...o });
const data = (o) => ({ losses: [], upcoming: [], old_rates: [], no_cost: [], cost_as_of: "2026-10-01", cost_old: false, ...o });

test("names", () => {
  assert.equal(shortDrug(L5), "Lucentis 0.5 mg");
  assert.equal(shortDrug("Something else"), "Something else");
  assert.equal(shortPayer("Harvard Pilgrim (Point32)"), "Harvard Pilgrim");
  assert.equal(dayLabel("2027-01-01"), "Jan 1, 2027");
  assert.equal(dayLabel(null), "");
});

test("a loss is shown net of the Medicare cut", () => {
  const v = lossView(data({ losses: [row(), row({ payer: "Wellpoint", paid: 136.85, net: 136.85, loss: 57.37 })] }));
  assert.equal(v.losses[0].paid, "$129.79");
  assert.equal(v.losses[0].loss, "$64.43");
  assert.equal(v.losses[0].afterCut, true);
  assert.equal(v.losses[1].afterCut, false);
  assert.equal(lossHeadline(v), "Paid below our cost: Lucentis 0.5 mg");
  assert.equal(lossSubline(v), "2 payers");
});

test("upcoming, old rates, old costs each still raise a warning", () => {
  const up = lossView(data({ upcoming: [row({ effective_from: "2027-01-01" })] }));
  assert.equal(lossHeadline(up), "Below our cost from Jan 1, 2027: Lucentis 0.5 mg");
  assert.equal(lossHeadline(lossView(data({ cost_old: true }))), "Drug costs need updating");
  assert.equal(lossHeadline(lossView(data({ old_rates: [{ payer: "Aetna", rate_month: "2026-07", plans: [] }] }))), "Insurer rates out of date: Aetna");
});

test("nothing wrong → no banner; a bad answer → null, never 'all clear'", () => {
  assert.equal(lossHeadline(lossView(data())), null);
  for (const bad of [null, undefined, "x", {}, { losses: null }]) assert.equal(lossView(bad), null);
  assert.equal(lossHeadline(null), null);
});
