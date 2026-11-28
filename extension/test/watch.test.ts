import { test } from "node:test";
import assert from "node:assert/strict";
import { watch, blame } from "../src/watch.ts";
import type { ResultsPayload } from "../src/api.ts";

const ARMS = ["control", "free_shipping", "arrives_tomorrow"];
const SPLIT = { control: 33.34, free_shipping: 33.33, arrives_tomorrow: 33.33 };
const hour = (i: number) => new Date(Date.UTC(2026, 10, 28, 6 + i)).toISOString().replace(".000Z", "+00:00");

/** n hours of steady traffic; `tweak(i, arm)` can change enrolments, `conv(i, arm)` conversions. */
function payload(n: number, tweak = (_i: number, _a: string, v: number) => v, conv = (_i: number, _a: string, v: number) => v): { p: ResultsPayload; asOf: string } {
  const exposures = Array.from({ length: n }, (_, i) => ({ bucket: hour(i), new_identities: Object.fromEntries(ARMS.map((a) => [a, tweak(i, a, 120)])) }));
  const conversions = Array.from({ length: n }, (_, i) => ({ bucket: hour(i), converted_identities: Object.fromEntries(ARMS.map((a) => [a, conv(i, a, a === "free_shipping" ? 15 : 11)])) }));
  return {
    p: { srm_p_value: null, exposures_timeseries: { granularity: "hour", points: exposures }, metrics: [{ metric_id: 1, variants: {}, inference: {}, conversions_timeseries: { granularity: "hour", points: conversions } }] } as unknown as ResultsPayload,
    asOf: new Date(Date.UTC(2026, 10, 28, 6 + n, 5)).toISOString(),
  };
}

test("healthy traffic raises nothing", () => {
  const { p, asOf } = payload(10);
  assert.deepEqual(watch(p, ARMS, SPLIT, { asOf }), []);
});

test("an arm that stops converting is caught, with when it started", () => {
  const { p, asOf } = payload(10, undefined, (i, a, v) => (a === "free_shipping" && i >= 6 ? 0 : v));
  const [a, ...rest] = watch(p, ARMS, SPLIT, { asOf, metricNames: { 1: "Checkout conversion" } });
  assert.equal(rest.length, 0);
  assert.equal(a.kind, "arm_conversions_stopped");
  assert.equal(a.arm, "free_shipping");
  assert.equal(a.since, hour(6));
  assert.match(a.message, /free_shipping stopped converting on Checkout conversion .*0 conversions from 480 new users in 4 h \(expected ~60\)/);
});

test("one quiet hour isn't an outage, and the hour still filling is ignored", () => {
  const one = payload(10, undefined, (i, a, v) => (a === "free_shipping" && i === 8 ? 0 : v));
  assert.deepEqual(watch(one.p, ARMS, SPLIT, { asOf: one.asOf }), []);
  const filling = payload(10, undefined, (i, a, v) => (i === 9 ? 0 : v));
  assert.deepEqual(watch(filling.p, ARMS, SPLIT, { asOf: filling.asOf }), []);
});

test("an arm that stops enrolling, and enrolment stopping altogether", () => {
  const arm = payload(10, (i, a, v) => (a === "arrives_tomorrow" && i >= 7 ? 0 : v));
  assert.equal(watch(arm.p, ARMS, SPLIT, { asOf: arm.asOf })[0].kind, "arm_enrolment_stopped");
  const all = payload(10, (i, _a, v) => (i >= 7 ? 0 : v), (i, _a, v) => (i >= 7 ? 0 : v));
  const alerts = watch(all.p, ARMS, SPLIT, { asOf: all.asOf });
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].kind, "enrolment_stopped");
});

test("a split that breaks from some hour on", () => {
  const { p, asOf } = payload(12, (i, a, v) => (i >= 6 ? (a === "control" ? 200 : 80) : v));
  const a = watch(p, ARMS, SPLIT, { asOf }).find((x) => x.kind === "split_drift");
  assert.ok(a);
  assert.equal(a!.since, hour(6));
});

test("blame: the last commit touching the experiment's files before the break", () => {
  const alert = { kind: "arm_conversions_stopped" as const, arm: "free_shipping", since: hour(6), message: "" };
  const commits = [
    { sha: "aaa1111", at: hour(2), subject: "older change", files: ["server.mjs"] },
    { sha: "bbb2222", at: new Date(Date.UTC(2026, 10, 28, 11, 40)).toISOString(), subject: "Free-shipping checkout route", files: ["server.mjs"] },
    { sha: "ccc3333", at: new Date(Date.UTC(2026, 10, 28, 11, 50)).toISOString(), subject: "docs", files: ["README.md"] },
    { sha: "ddd4444", at: hour(9), subject: "after the break", files: ["server.mjs"] },
  ];
  assert.equal(blame(alert, commits, ["server.mjs"])?.sha, "bbb2222");
});

test("after completion: users still enrolled in a losing arm are flagged; a clean switch isn't", async () => {
  const { afterCompletion } = await import("../src/watch.ts");
  const ended = hour(5);
  const dirty = payload(10, (i, a, v) => (i >= 6 ? (a === "free_shipping" ? 300 : a === "control" ? 12 : 0) : v)).p;
  const asOf = new Date(Date.UTC(2026, 10, 28, 16, 5)).toISOString();
  const alerts = afterCompletion(dirty, ended, "free_shipping", ARMS, asOf);
  assert.deepEqual(alerts.map((a) => a.arm), ["control"]);
  assert.match(alerts[0].message, /still enrolled in control/);
  const clean = payload(10, (i, a, v) => (i >= 6 ? (a === "free_shipping" ? 300 : 0) : v)).p;
  assert.deepEqual(afterCompletion(clean, ended, "free_shipping", ARMS, asOf), []);
});
