import { test } from "node:test";
import assert from "node:assert/strict";
import { treatmentRegions, lockEntry, newLock, codeDrift, definitionDrift, decisionRecord, describeEvidence, decisionAnchors, stopProgress, lockEventChecks } from "../src/treatment.ts";
import type { Experiment, Feature, Metric } from "../src/api.ts";

const shop = `import { Flagsmith } from "@flagsmith/nodejs";
const flagsmith = new Flagsmith({ environmentKey: k, enableEvents: true });
async function buyButtonLabel(shopperId) {
  const flag = await flagsmith.getExperimentFlag("checkout_cta", shopperId);
  return flag.enabled && flag.value ? String(flag.value) : "Buy now";
}
function unrelated() { return 1; }
`;
const feature = { id: 1, name: "checkout_cta", type: "MULTIVARIATE", initial_value: "Buy now", default_enabled: true, description: null,
  multivariate_options: [{ id: 7, type: "unicode", string_value: "Free shipping", integer_value: null, boolean_value: null, default_percentage_allocation: 0, key: "free_shipping" }] } as unknown as Feature;
const metrics = [{ id: 3, name: "Checkout", description: "", aggregation: "occurrence", direction: "up", definition: { version: 1, event: "checkout_completed" } }] as Metric[];
const experiment = { id: 2, feature: 1, name: "CTA", hypothesis: "h", status: "running", created_at: "", started_at: "2026-11-28T07:17:00Z", ended_at: null, rollout_decision: null, rollout_variant: null,
  metrics: [{ id: 1, metric: 3, metric_name: "Checkout", aggregation: "occurrence", direction: "up", expected_direction: "increase" }],
  experiment_rollout: { enabled: true, rollout_percentage: 100, feature_state_value: { type: "string", value: "Buy now" }, multivariate_feature_state_values: [{ multivariate_feature_option: 7, percentage_allocation: 50 }] } } as unknown as Experiment;
const lock = newLock("ENV", [lockEntry(experiment, feature, metrics, [{ path: "server.mjs", text: shop }])]);

test("treatment regions: the enclosing function, for JS functions, arrows, methods and Python", () => {
  const [r] = treatmentRegions(shop);
  assert.deepEqual([r.flag, r.fn, r.line, r.startLine, r.endLine], ["checkout_cta", "buyButtonLabel", 3, 2, 5]);
  const names = treatmentRegions(`const Btn = ({ id }) => {\n  const f = useFlags(["cta"]);\n  return f;\n};\nclass S {\n  async label(u) {\n    if (u) { return fs.getExperimentFlag("cta", u); }\n  }\n}\n`).map((x) => x.fn);
  assert.deepEqual(names, ["Btn", "label"]);
  assert.equal(treatmentRegions(`def checkout(user):\n    flag = fs.get_experiment_flag("cta", user.id)\n    return flag.value\n`)[0].fn, "checkout");
});

test("fingerprints ignore whitespace and comments, not logic", () => {
  const fp = (t: string) => treatmentRegions(t)[0].fingerprint;
  assert.equal(fp(shop.replace("  return flag.enabled", "  // why\n  return   flag.enabled")), fp(shop));
  assert.notEqual(fp(shop.replace('String(flag.value) : "Buy now"', 'String(flag.value).toUpperCase() : "Buy now"')), fp(shop));
});

test("code drift: a changed treatment is an error, a new code path a warning, unrelated edits nothing", () => {
  assert.deepEqual(codeDrift(lock, "server.mjs", shop), []);
  assert.deepEqual(codeDrift(lock, "server.mjs", shop.replace("return 1", "return 2")), []);
  const changed = codeDrift(lock, "server.mjs", shop.replace('"Buy now";', '"Buy it";'));
  assert.equal(changed.length, 1);
  assert.equal(changed[0].code, "PETRI013");
  assert.equal(changed[0].severity, "error");
  assert.match(changed[0].message, /buyButtonLabel\(\) serves running experiment "CTA" and has changed/);
  const added = codeDrift(lock, "banner.js", `function banner(u) { return fs.getExperimentFlag("checkout_cta", u); }`);
  assert.equal(added[0].severity, "warning");
  // A completed experiment's code is free to change.
  assert.deepEqual(codeDrift(lock, "server.mjs", shop.replace('"Buy now";', '"Buy it";'), new Set()), []);
});

test("definition drift: variant values, the split and the metrics", () => {
  const l = lock.experiments[0];
  assert.deepEqual(definitionDrift(l, experiment, feature, metrics), []);
  const f2 = { ...feature, multivariate_options: [{ ...feature.multivariate_options[0], string_value: "FREE shipping!" }] } as Feature;
  assert.match(definitionDrift(l, experiment, f2, metrics)[0], /variant "free_shipping" now serves "FREE shipping!" instead of "Free shipping"/);
  const e2 = { ...experiment, experiment_rollout: { ...experiment.experiment_rollout!, multivariate_feature_state_values: [{ multivariate_feature_option: 7, percentage_allocation: 80 }] } } as Experiment;
  assert.match(definitionDrift(l, e2, feature, metrics)[0], /split changed from free_shipping 50% \/ control 50% to free_shipping 80% \/ control 20%/);
  const m2 = [{ ...metrics[0], definition: { version: 1, event: "purchase" } }] as Metric[];
  assert.match(definitionDrift(l, experiment, feature, m2)[0], /metrics changed/);
});

test("decision memory: the evidence is captured at completion and anchored to the shipped value", () => {
  const results = { srm_p_value: null, exposures_timeseries: null, metrics: [{ metric_id: 3, conversions_timeseries: null,
    variants: { control: { n: 1000, sum: 80, sum_squares: 80 }, free_shipping: { n: 1028, sum: 124, sum_squares: 124 } },
    inference: { free_shipping: { lift: 0.504, ci_low: 0.006, ci_high: 1.003, chance_to_win: 0.98 } } }] } as never;
  const d = decisionRecord(experiment, feature, metrics, results, "variant", "free_shipping", new Date("2026-11-29T07:30:00Z"));
  assert.equal(d.value, "Free shipping");
  assert.equal(d.n, 2028);
  assert.equal(describeEvidence(d), "Decided by experiment “CTA” on 29 Nov 2026, free_shipping won: +50.4% checkout [+0.6% … +100.3%], 98% to beat control, 2,028 users");
  const shipped = `function buyButtonLabel() {\n  return "Free shipping";\n}\nconst other = "Buy now";`;
  assert.deepEqual(decisionAnchors(shipped, [d]).map((a) => a.line), [1]);
  // Keeping control anchors control's value; values too short to be specific don't anchor.
  const kept = decisionRecord(experiment, feature, metrics, results, "control");
  assert.deepEqual(decisionAnchors(shipped, [kept]).map((a) => a.line), [3]);
  assert.deepEqual(decisionAnchors(`x = "on"`, [{ ...d, value: "on" }]), []);
});

test("planned stop: progress by sample size and time, display only", () => {
  const l = lock.experiments[0];
  assert.equal(stopProgress(l, 100), null);
  const now = new Date("2026-11-28T14:00:00Z");
  const both = { ...l, plannedStop: { at: "2026-11-29T07:30:00Z", n: 3600 } };
  const early = stopProgress(both, 2028, now)!;
  assert.equal(early.reached, false);
  assert.match(early.text, /^pre-registered: 2,028 \/ 3,600 users, stops 29 Nov.* \(18 h left\)$/);
  const late = stopProgress(both, 3700, new Date("2026-11-29T08:00:00Z"))!;
  assert.equal(late.reached, true);
  assert.match(late.text, /^planned stop reached/);
  // Enough users but not yet time: not reached.
  assert.equal(stopProgress(both, 4000, now)!.reached, false);
});

test("offline event checks from the lock: a renamed event and a metric nothing sends", () => {
  const good = shop + `\nflagsmith.trackEvent("checkout_completed", { identifier: id });\n`;
  assert.deepEqual(lockEventChecks(lock, [{ path: "server.mjs", text: good }]), []);
  const renamed = shop + `\nflagsmith.trackEvent("checkoutCompleted", { identifier: id });\n`;
  const out = lockEventChecks(lock, [{ path: "server.mjs", text: renamed }]).map((f) => `${f.code}:${f.severity}`);
  assert.deepEqual(out, ["PETRI002:error", "PETRI003:warning"]);
});

test("planned stop by sample size shows the effect it's sized for and an ETA", () => {
  const l = { ...lock.experiments[0], plannedStop: { n: 3600, mde: 0.2 } };
  assert.equal(stopProgress(l, 2028, new Date(), 360)!.text, "pre-registered: 2,028 / 3,600 users (enough for +20%), ETA 4 h at 360/h");
});
