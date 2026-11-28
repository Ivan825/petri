import { test } from "node:test";
import assert from "node:assert/strict";
import { planSteps, proposeChange } from "../src/plan.ts";
import type { Experiment, Feature } from "../src/api.ts";

const feature = { id: 1, name: "cta", multivariate_options: [{ id: 7, key: "free_shipping" }] } as unknown as Feature;
const exp = (status: string) => ({ id: 2, feature: 1, name: "CTA", status } as unknown as Experiment);

test("plan: start, pause, complete become exact requests; repeats are skipped", () => {
  const plan = { changes: [{ id: "start", experiment: 2, action: "start" as const }] };
  const [s] = planSteps(plan, "ENV", "Development", [exp("created")], [feature]);
  assert.equal(s.status, "apply");
  assert.deepEqual(s.request, { method: "POST", path: "/environments/ENV/experiments/2/start/" });
  assert.equal(planSteps(plan, "ENV", "Development", [exp("running")], [feature])[0].status, "skip");
  const ship = { changes: [{ id: "ship", experiment: 2, action: "complete" as const, decision: "variant" as const, variant: "free_shipping" }] };
  assert.deepEqual(planSteps(ship, "ENV", "Development", [exp("running")], [feature])[0].request?.body, { rollout_decision: "variant", rollout_variant: 7 });
  assert.equal(planSteps({ changes: [{ ...ship.changes[0], variant: "nope" }] }, "ENV", "Development", [exp("running")], [feature])[0].status, "refuse");
});

test("plan: production needs an explicit opt-in on the change", () => {
  const plan = { changes: [{ id: "pause", experiment: 2, action: "pause" as const }] };
  assert.equal(planSteps(plan, "P", "Production", [exp("running")], [feature])[0].status, "refuse");
  assert.equal(planSteps({ changes: [{ ...plan.changes[0], production: true }] }, "P", "Production", [exp("running")], [feature])[0].status, "apply");
});

test("propose: replaces a change with the same id", () => {
  const p = proposeChange(proposeChange(null, { id: "a", experiment: 2, action: "start" }), { id: "a", experiment: 2, action: "pause" });
  assert.deepEqual(p.changes.map((c) => c.action), ["pause"]);
});

test("ramp: serve the decided winner to a share of users, in reviewed steps", () => {
  const state = { id: 4, feature: 1, enabled: true, feature_state_value: "Buy now", identity: null, feature_segment: null, multivariate_feature_state_values: [{ id: 9, multivariate_feature_option: 7, percentage_allocation: 0 }, { id: 10, multivariate_feature_option: 8, percentage_allocation: 0 }] };
  const states = new Map([[1, state as never]]);
  const two = { ...feature, multivariate_options: [{ id: 7, key: "free_shipping" }, { id: 8, key: "arrives_tomorrow" }] } as unknown as Feature;
  const ramp = (percent: number, extra = {}) => ({ changes: [{ id: "r", action: "ramp" as const, flag: "cta", variant: "free_shipping", percent, ...extra }] });
  const [s] = planSteps(ramp(10), "ENV", "Development", [], [two], states);
  assert.equal(s.status, "apply");
  assert.equal(s.request?.method, "PUT");
  assert.deepEqual((s.request?.body as { multivariate_feature_state_values: { percentage_allocation: number }[] }).multivariate_feature_state_values.map((v) => v.percentage_allocation), [10, 0]);
  // Still experimenting on the flag: decide first.
  assert.equal(planSteps(ramp(10), "ENV", "Development", [exp("running")], [two], states)[0].status, "refuse");
  // Already there: skip. Out of range: refuse.
  const at10 = new Map([[1, { ...state, multivariate_feature_state_values: [{ id: 9, multivariate_feature_option: 7, percentage_allocation: 10 }, { id: 10, multivariate_feature_option: 8, percentage_allocation: 0 }] } as never]]);
  assert.equal(planSteps(ramp(10), "ENV", "Development", [], [two], at10)[0].status, "skip");
  assert.equal(planSteps(ramp(150), "ENV", "Development", [], [two], states)[0].status, "refuse");
});
