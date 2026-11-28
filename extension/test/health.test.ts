import { test } from "node:test";
import assert from "node:assert/strict";
import { healthChecks, novelty, healthSummary } from "../src/health.ts";
import type { ResultsPayload } from "../src/api.ts";

const ARMS = ["control", "free_shipping"];
const hour = (i: number) => new Date(Date.UTC(2026, 10, 28, i)).toISOString();
function payload(convFs: (i: number) => number, convC = (_i: number) => 11, hours = 12): ResultsPayload {
  return {
    srm_p_value: null,
    exposures_timeseries: { granularity: "hour", points: Array.from({ length: hours }, (_, i) => ({ bucket: hour(i), new_identities: { control: 120, free_shipping: 120 } })) },
    metrics: [{ metric_id: 1, inference: {},
      variants: { control: { n: 120 * hours, sum: Array.from({ length: hours }, (_, i) => convC(i)).reduce((a, b) => a + b, 0), sum_squares: 0 }, free_shipping: { n: 120 * hours, sum: Array.from({ length: hours }, (_, i) => convFs(i)).reduce((a, b) => a + b, 0), sum_squares: 0 } },
      conversions_timeseries: { granularity: "hour", points: Array.from({ length: hours }, (_, i) => ({ bucket: hour(i), converted_identities: { control: convC(i), free_shipping: convFs(i) } })) } }],
  } as unknown as ResultsPayload;
}
const base = { arms: ARMS, srm: { p: 0.4, source: "petri" }, phantoms: [], keysMissing: 0, warehouse: true, alerts: [], treatmentChanges: [], locked: true };

test("a healthy experiment passes every check", () => {
  const now = new Date(Date.UTC(2026, 10, 28, 12, 30));
  const checks = healthChecks({ ...base, results: payload(() => 15), asOf: new Date(Date.UTC(2026, 10, 28, 12)).toISOString(), now });
  assert.ok(checks.every((c) => c.status === "pass"), JSON.stringify(checks.filter((c) => c.status !== "pass")));
  assert.equal(healthSummary(checks), "8 pass");
});

test("failures and warnings: split, missing data, stale results, treatment change", () => {
  const now = new Date(Date.UTC(2026, 10, 28, 20));
  const c = Object.fromEntries(healthChecks({ ...base, srm: { p: 0.0002, source: "petri" }, results: payload(() => 0), treatmentChanges: ["code in server.mjs changed"], asOf: new Date(Date.UTC(2026, 10, 28, 12)).toISOString(), now }).map((x) => [x.id, x.status]));
  assert.equal(c.split, "fail");
  assert.equal(c.data, "fail");
  assert.equal(c.treatment, "fail");
  assert.equal(c.fresh, "fail");
});

test("novelty: a lift that fades is flagged, a steady one isn't", () => {
  const fading = novelty(payload((i) => (i < 6 ? 30 : 12)), ARMS)!;
  assert.ok(fading.early > 1 && fading.late < 0.2 && fading.z > 2.5, JSON.stringify(fading));
  const checks = healthChecks({ ...base, results: payload((i) => (i < 6 ? 30 : 12)), asOf: null });
  assert.equal(checks.find((x) => x.id === "novelty")!.status, "warn");
  assert.equal(healthChecks({ ...base, results: payload(() => 15), asOf: null }).find((x) => x.id === "novelty")!.status, "pass");
});

test("sequential test: always-valid p from the hourly timelines", async () => {
  const { sequentialTest, msprtLambda } = await import("../src/health.ts");
  assert.equal(msprtLambda(0, 0, 0, 0), 1);
  // Identical arms: nowhere near significant.
  const same = sequentialTest(payload(() => 11), ARMS)[0];
  assert.equal(same.significant, false);
  assert.ok(same.p > 0.2, String(same.p));
  // A large, steady lift: significant, and the p-value is the minimum over looks (never above 1).
  const big = sequentialTest(payload(() => 25), ARMS)[0];
  assert.equal(big.better, true);
  assert.equal(big.significant, true);
  assert.ok(big.p < 0.025);
});

test("a Watch alert's time survives in the health line", () => {
  const alert = { kind: "arm_conversions_stopped", message: "free_shipping stopped converting on Checkout conversion at 28 Nov, 22:30: 0 conversions from 246 new users in 2 h (expected ~25)." } as never;
  const c = healthChecks({ ...base, results: null, alerts: [alert], asOf: null }).find((x) => x.id === "continuity")!;
  assert.equal(c.status, "fail");
  assert.equal(c.detail, "free_shipping stopped converting on Checkout conversion at 28 Nov, 22:30");
});
