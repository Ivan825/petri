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
