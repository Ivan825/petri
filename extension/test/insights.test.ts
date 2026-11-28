import { test } from "node:test";
import assert from "node:assert/strict";
import { analyse, recommend, summarise, phantomVariants, srmCheck, chiSquareSurvival, expectedLoss, normalCdf, launchBlockers, normalQuantile, requiredPerArm, CODES, type Snapshot } from "../src/insights.ts";
import { scan, fileFacts } from "../src/scanner.ts";
import type { Experiment, Feature, Metric, ResultsPayload } from "../src/api.ts";

const feature: Feature = { id: 1, name: "checkout_cta", type: "MULTIVARIATE", initial_value: "Buy now", default_enabled: true, description: null,
  multivariate_options: [{ id: 7, type: "unicode", string_value: "Free shipping", integer_value: null, boolean_value: null, default_percentage_allocation: 0, key: "free_shipping" }] };
const metrics: Metric[] = [
  { id: 1, name: "Checkout conversion", description: "", aggregation: "occurrence", direction: "up", definition: { version: 1, event: "checkout_completed" } },
  { id: 2, name: "Order value", description: "", aggregation: "mean", direction: "up", definition: { version: 1, event: "order_value" } },
];
const experiment: Experiment = { id: 5, feature: 1, name: "CTA", hypothesis: "h", status: "running", created_at: "", started_at: "2026-11-28", ended_at: null, rollout_decision: null, rollout_variant: null,
  metrics: [
    { id: 1, metric: 1, metric_name: "Checkout conversion", aggregation: "occurrence", direction: "up", expected_direction: "increase" },
    { id: 2, metric: 2, metric_name: "Order value", aggregation: "mean", direction: "up", expected_direction: "not_decrease" },
  ] };
const results = (win: number, guard = 0.5, extra: Record<string, unknown> = {}): ResultsPayload => ({
  srm_p_value: 0.4, exposures_timeseries: null,
  metrics: [
    { metric_id: 1, conversions_timeseries: null, variants: { control: { n: 500, sum: 50, sum_squares: 50 }, free_shipping: { n: 500, sum: 70, sum_squares: 70 }, ...extra }, inference: { free_shipping: { lift: 0.4, ci_low: 0.05, ci_high: 0.75, chance_to_win: win } } },
    { metric_id: 2, conversions_timeseries: null, variants: { control: { n: 500, sum: 3000, sum_squares: 1 }, free_shipping: { n: 500, sum: 3100, sum_squares: 1 } }, inference: { free_shipping: { lift: 0.03, ci_low: -0.1, ci_high: 0.16, chance_to_win: guard } } },
  ],
});
const snap = (over: Partial<Snapshot> = {}): Snapshot => ({ features: [feature], states: new Map(), experiments: [experiment], metrics, results: new Map([[5, results(0.97)]]), warehouseEnabled: true, trackedEvents: new Set(["checkout_completed", "order_value"]), ...over });
const codes = (src: string, s = snap()) => analyse(scan(src), fileFacts(src), s).map((f) => f.code);

test("event name case mismatch is an error with a rename fix", () => {
  const f = analyse(scan("flagsmith.trackEvent('Checkout_Completed')"), fileFacts(""), snap());
  assert.equal(f[0].code, CODES.eventMismatch);
  assert.equal(f[0].severity, "error");
  assert.deepEqual(f[0].fix, { title: 'Rename event to "checkout_completed"', kind: "rename", replacement: "checkout_completed" });
});

test("unknown flag suggests the closest name", () => {
  const [f] = analyse(scan("flagsmith.getValue('chekout_cta')"), fileFacts(""), snap());
  assert.equal(f.code, CODES.unknownFlag);
  assert.match(f.message, /Did you mean "checkout_cta"/);
});

test("plain read of a running experiment flag skips the exposure", () => {
  assert.ok(codes("flagsmith.getValue('checkout_cta')").includes(CODES.readBypassesExposure));
  assert.ok(!codes("flagsmith.getExperimentFlag('checkout_cta'); flagsmith.getValue('checkout_cta')").includes(CODES.readBypassesExposure));
});

test("browser init without enableEvents, server read without identifier", () => {
  assert.ok(codes("flagsmith.init({ environmentID: 'k' });\nflagsmith.identify('u');\nflagsmith.getExperimentFlag('checkout_cta')").includes(CODES.eventsDisabled));
  const node = "const fs = new Flagsmith({ environmentKey: k, enableEvents: true });\nawait fs.getExperimentFlag('checkout_cta');";
  const c = codes(node);
  assert.ok(c.includes(CODES.missingIdentity));
  assert.ok(c.includes(CODES.noFlush));
});

test("variant without key and phantom arm are flagged", () => {
  const noKey = { ...feature, multivariate_options: [{ ...feature.multivariate_options[0], key: null }] };
  assert.ok(codes("x.getExperimentFlag('checkout_cta', id)", snap({ features: [noKey] })).includes(CODES.variantWithoutKey));
  const withPhantom = snap({ results: new Map([[5, results(0.97, 0.5, { "Free shipping": { n: 7, sum: 0, sum_squares: 0 } })]]) });
  assert.ok(codes("x.getExperimentFlag('checkout_cta', id)", withPhantom).includes(CODES.phantomVariant));
  assert.deepEqual(phantomVariants(results(0.9, 0.5, { "Free shipping": { n: 1, sum: 0, sum_squares: 0 } }), feature), ["Free shipping"]);
});

test("metric event never tracked anywhere", () => {
  assert.ok(codes("x.getExperimentFlag('checkout_cta', id)", snap({ trackedEvents: new Set(["checkout_completed"]) })).includes(CODES.metricNeverTracked));
});

test("decision rule: ship, keep running, guardrail, SRM, phantom", () => {
  const s = (r: ResultsPayload) => summarise(r, experiment, metrics);
  assert.equal(recommend(s(results(0.97)), 0.4, []).verdict, "ship");
  assert.equal(recommend(s(results(0.97)), 0.4, []).variantKey, "free_shipping");
  assert.equal(recommend(s(results(0.8)), 0.4, []).verdict, "keep_running");
  assert.equal(recommend(s(results(0.97, 0.05)), 0.4, []).verdict, "keep_control");
  assert.equal(recommend(s(results(0.97)), 0.0001, []).verdict, "investigate");
  assert.equal(recommend(s(results(0.97)), 0.4, ["Free shipping"]).verdict, "investigate");
  assert.equal(recommend(s(results(0.02)), 0.4, []).verdict, "keep_control");
});

test("self-hosted SDK without eventsApiUrl sends events to Flagsmith Cloud", () => {
  const src = "const fs = new Flagsmith({ environmentKey: k, apiUrl: 'http://localhost:8000/api/v1/', enableEvents: true });\nawait fs.getExperimentFlag('checkout_cta', id); await fs.close();";
  assert.ok(codes(src, snap({ selfHosted: true })).includes(CODES.eventsToCloud));
  assert.ok(!codes(src, snap({ selfHosted: false })).includes(CODES.eventsToCloud));
  const fixed = src.replace("enableEvents: true", "enableEvents: true, eventProcessorConfig: { eventsApiUrl: 'http://localhost:8000/api/' }");
  assert.ok(!codes(fixed, snap({ selfHosted: true })).includes(CODES.eventsToCloud));
});

test("chi-square survival matches the textbook 5% critical values", () => {
  for (const [x, k] of [[3.841, 1], [5.991, 2], [7.815, 3], [11.07, 5]] as const) assert.ok(Math.abs(chiSquareSurvival(x, k) - 0.05) < 5e-4, `df=${k}`);
  assert.ok(Math.abs(chiSquareSurvival(4, 2) - Math.exp(-2)) < 1e-9);
  assert.equal(chiSquareSurvival(0, 3), 1);
});

test("SRM: Flagsmith's p-value wins; when it is null (Flagsmith#9128) Petri computes its own", () => {
  assert.deepEqual(srmCheck(results(0.97), experiment, feature), { p: 0.4, source: "flagsmith" });
  const withSplit = (control: number, fs: number, pctFs = 50): [ResultsPayload, Experiment] => [
    { ...results(0.97), srm_p_value: null, metrics: [{ metric_id: 1, conversions_timeseries: null, variants: { control: { n: control, sum: 1, sum_squares: 1 }, free_shipping: { n: fs, sum: 1, sum_squares: 1 } }, inference: {} }] },
    { ...experiment, experiment_rollout: { enabled: true, rollout_percentage: 100, feature_state_value: { type: "string", value: "Buy now" }, multivariate_feature_state_values: [{ multivariate_feature_option: 7, percentage_allocation: pctFs }] } },
  ];
  const fair = srmCheck(...withSplit(510, 490), feature);
  assert.equal(fair.source, "petri");
  assert.ok(fair.p! > 0.5);
  const skewed = srmCheck(...withSplit(550, 450), feature);
  assert.ok(skewed.p! < 0.01);
  // 70/30 configured, 700/300 observed: no mismatch.
  assert.ok(srmCheck(...withSplit(300, 700, 70), feature).p! > 0.9);
  // Too little traffic: no verdict either way.
  assert.deepEqual(srmCheck(...withSplit(30, 20), feature), { p: null, source: null });
  // A badly skewed split now blocks shipping even though Flagsmith said nothing.
  const [r, e] = withSplit(5600, 4400);
  assert.equal(recommend(summarise(results(0.99), experiment, metrics), srmCheck(r, e, feature).p, []).verdict, "investigate");
});

test("several variants: a ship verdict says whether it clears the Bonferroni bar", () => {
  const three = (fs: number, at: number): ResultsPayload => ({ srm_p_value: 0.4, exposures_timeseries: null, metrics: [
    { metric_id: 1, conversions_timeseries: null, variants: { control: { n: 500, sum: 50, sum_squares: 50 }, free_shipping: { n: 500, sum: 70, sum_squares: 70 }, arrives_tomorrow: { n: 500, sum: 60, sum_squares: 60 } },
      inference: { free_shipping: { lift: 0.4, ci_low: 0.05, ci_high: 0.75, chance_to_win: fs }, arrives_tomorrow: { lift: 0.2, ci_low: -0.1, ci_high: 0.5, chance_to_win: at } } },
  ] });
  const strong = recommend(summarise(three(0.98, 0.8), experiment, metrics), 0.4, []);
  assert.equal(strong.verdict, "ship");
  assert.match(strong.reasons.join(" "), /97\.5%: this result clears it too/);
  const weak = recommend(summarise(three(0.96, 0.8), experiment, metrics), 0.4, []);
  assert.equal(weak.verdict, "ship");
  assert.match(weak.reasons.join(" "), /doesn't, so treat it as weaker evidence/);
  assert.doesNotMatch(recommend(summarise(results(0.97), experiment, metrics), 0.4, []).reasons.join(" "), /Bonferroni/);
});

test("expected loss: normal approximation of Flagsmith's lift posterior", () => {
  assert.ok(Math.abs(normalCdf(1.959964) - 0.975) < 1e-6);
  assert.ok(Math.abs(normalCdf(0) - 0.5) < 1e-9);
  // Centred on zero with sd 0.1: E[max(-X,0)] = sd / sqrt(2π) ≈ 0.0399.
  const sd = 0.1, half = 1.959964 * sd;
  assert.ok(Math.abs(expectedLoss({ lift: 0, ci_low: -half, ci_high: half, chance_to_win: 0.5 }) - sd / Math.sqrt(2 * Math.PI)) < 1e-6);
  // A clear winner risks almost nothing; a clear loser loses about its lift.
  assert.ok(expectedLoss({ lift: 0.5, ci_low: 0.3, ci_high: 0.7, chance_to_win: 1 }) < 1e-6);
  assert.ok(Math.abs(expectedLoss({ lift: -0.5, ci_low: -0.7, ci_high: -0.3, chance_to_win: 0 }) - 0.5) < 1e-6);
  // For a metric that should go down, a drop is good.
  assert.ok(expectedLoss({ lift: -0.5, ci_low: -0.7, ci_high: -0.3, chance_to_win: 0 }, "decrease") < 1e-6);
  // It shows up in summaries and in a ship verdict's reasons.
  const s = summarise(results(0.97), experiment, metrics);
  assert.ok(s[0].arms.find((a) => a.key === "free_shipping")!.expectedLoss! >= 0);
  assert.match(recommend(s, 0.4, []).reasons.join(" "), /Expected loss if it's actually worse/);
});

test("launch blockers: rules run as if the experiment were already running", () => {
  const created = { ...experiment, status: "created", started_at: null } as Experiment;
  const s0 = snap({ experiments: [created], selfHosted: true, trackedEvents: new Set(["checkout_completed"]) });
  const code = `const fs = new Flagsmith({ environmentKey: k, enableEvents: true });\nconst v = await fs.getIdentityFlags(id).getValue("checkout_cta");\nfs.trackEvent("Checkout_Completed");\nfs.close();`;
  const codes = launchBlockers([{ path: "a.mjs", text: code }], s0, 5).map((f) => f.code).sort();
  assert.deepEqual(codes, ["PETRI002", "PETRI005", "PETRI012"]);
  assert.deepEqual(launchBlockers([{ path: "other.mjs", text: "export const x = 1;" }], s0, 5), []);
});

test("sample size: the textbook z values and our own pre-registered power calculation", () => {
  assert.ok(Math.abs(normalQuantile(0.975) - 1.959964) < 1e-5);
  assert.ok(Math.abs(normalQuantile(0.8) - 0.841621) < 1e-5);
  assert.ok(Math.abs(normalQuantile(0.01) + 2.326348) < 1e-5);
  // docs/experiment.md: 9% → 12.5% at 80% power and α = 0.05 needs ~1,200 per arm.
  const n = requiredPerArm(0.09, 0.125 / 0.09 - 1);
  assert.ok(n > 1100 && n < 1300, String(n));
  // Two variants share α (Bonferroni), so each needs more.
  assert.ok(requiredPerArm(0.09, 0.125 / 0.09 - 1, 2) > n);
});

test("keep running says how many more users would decide it at the current lift", () => {
  const s = (r: ResultsPayload) => summarise(r, experiment, metrics);
  // lift +40% with interval −40% … +120%: se ≈ 0.41, z ≈ 0.98 → (1.645/0.98)² ≈ 2.8× the users per arm.
  const noisy = recommend(s(results(0.8)).map((m, i) => i ? m : { ...m, best: m.best && { ...m.best, inference: { ...m.best.inference!, ci_low: -0.4, ci_high: 1.2 } } }), 0.4, []);
  assert.match(noisy.reasons.join(" "), /about [\d,]+ more users per arm would decide it/);
  // A tiny lift with a wide interval (real lab run: +0.5% [−37%, +38%]) would "need" millions: say it can't be detected.
  const tiny = recommend(s(results(0.8)).map((m, i) => i ? m : { ...m, best: m.best && { ...m.best, inference: { ...m.best.inference!, lift: 0.005, ci_low: -0.37, ci_high: 0.38 } } }), 0.51, []);
  assert.match(tiny.reasons.join(" "), /can't be detected at this traffic/);
  assert.doesNotMatch(tiny.reasons.join(" "), /\d{1,2},\d{2},\d{3}/);   // never lakh grouping
});

test("launch audience: overlapping experiments in the same code, and segment overrides", async () => {
  const { launchAudience } = await import("../src/insights.ts");
  const other = { ...experiment, id: 9, name: "Hero copy", feature: 2, status: "running" } as Experiment;
  const hero = { ...feature, id: 2, name: "hero_copy" } as Feature;
  const created = { ...experiment, status: "created", started_at: null } as Experiment;
  const s0 = snap({ features: [feature, hero], experiments: [created, other] });
  const both = `const a = await fs.getExperimentFlag("checkout_cta", id);\nconst b = await fs.getExperimentFlag("hero_copy", id);`;
  const out = launchAudience([{ path: "page.mjs", text: both }], s0, 5, 2);
  assert.match(out[0], /Running experiment “Hero copy” is read in the same code \(page\.mjs\)/);
  assert.match(out[1], /2 segment overrides/);
  assert.deepEqual(launchAudience([{ path: "a.mjs", text: `fs.getExperimentFlag("checkout_cta", id)` }, { path: "b.mjs", text: `fs.getExperimentFlag("hero_copy", id)` }], s0, 5, 0), []);
});
