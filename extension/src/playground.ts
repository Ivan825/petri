// Browser build of Petri's rules for the online playground (docs/index.html).
// It runs the same scanner, the same 12 diagnostics and the same decision rule
// as the extension, against a built-in Flagsmith project: the Petri Coffee
// experiment. The toggles change that project, so every rule can be triggered
// without a Flagsmith account.
import type { Experiment, Feature, Metric, ResultsPayload } from "./api.ts";
import { scan, fileFacts } from "./scanner.ts";
import { analyse, recommend, summarise, phantomVariants, srmCheck, fmtLift, pct, type Finding, type Snapshot } from "./insights.ts";

export interface World {
  selfHosted: boolean;
  warehouse: boolean;
  variantKeys: boolean;
  phantomArm: boolean;
  finished: boolean;
  skewedSplit: boolean;
}

export const defaultWorld: World = { selfHosted: true, warehouse: true, variantKeys: true, phantomArm: false, finished: false, skewedSplit: false };

const metrics: Metric[] = [
  { id: 1, name: "Checkout conversion", description: "", aggregation: "occurrence", direction: "up", definition: { version: 1, event: "checkout_completed" } },
  { id: 2, name: "Revenue per shopper", description: "", aggregation: "mean", direction: "up", definition: { version: 1, event: "order_value" } },
];

function feature(w: World): Feature {
  return {
    id: 1, name: "checkout_cta", type: "MULTIVARIATE", initial_value: "Buy now", default_enabled: true, description: "Label of the buy button",
    multivariate_options: [
      { id: 2, type: "unicode", string_value: "Buy now · free shipping", integer_value: null, boolean_value: null, default_percentage_allocation: 0, key: w.variantKeys ? "free_shipping" : null },
      { id: 3, type: "unicode", string_value: "Buy now · arrives tomorrow", integer_value: null, boolean_value: null, default_percentage_allocation: 0, key: w.variantKeys ? "arrives_tomorrow" : null },
    ],
  } as Feature;
}

function experiment(w: World): Experiment {
  return {
    id: 2, feature: 1, name: "Delivery promise on the buy button",
    hypothesis: "Stating a delivery promise on the buy button raises checkout conversion without lowering order value.",
    status: w.finished ? "completed" : "running", created_at: "2026-11-28T07:17:00Z", started_at: "2026-11-28T07:17:00Z", ended_at: w.finished ? "2026-11-29T07:30:00Z" : null,
    rollout_decision: w.finished ? "variant" : null, rollout_variant: w.finished ? 2 : null,
    metrics: [
      { id: 1, metric: 1, metric_name: "Checkout conversion", aggregation: "occurrence", direction: "up", expected_direction: "increase" },
      { id: 2, metric: 2, metric_name: "Revenue per shopper", aggregation: "mean", direction: "up", expected_direction: "not_decrease" },
    ],
    experiment_rollout: { enabled: true, rollout_percentage: 100, feature_state_value: { type: "string", value: "Buy now" },
      multivariate_feature_state_values: [{ multivariate_feature_option: 2, percentage_allocation: 33.3 }, { multivariate_feature_option: 3, percentage_allocation: 33.3 }] },
  } as Experiment;
}

// Flagsmith's own numbers for the real experiment on 28 Nov 2026, 17:23 IST (2,028 shoppers).
function results(w: World): ResultsPayload {
  const n = w.skewedSplit ? { control: 760, free_shipping: 598, arrives_tomorrow: 670 } : { control: 648, free_shipping: 671, arrives_tomorrow: 709 };
  const conv = { control: 0.08, free_shipping: 0.121, arrives_tomorrow: 0.093 };
  const arm = (k: keyof typeof n, m: number) => ({ n: n[k], sum: Math.round(n[k] * m), sum_squares: Math.round(n[k] * m) });
  const variants: Record<string, { n: number; sum: number; sum_squares: number }> = {
    control: arm("control", conv.control), free_shipping: arm("free_shipping", conv.free_shipping), arrives_tomorrow: arm("arrives_tomorrow", conv.arrives_tomorrow),
  };
  if (w.phantomArm) variants["Buy now · free shipping"] = { n: 212, sum: 25, sum_squares: 25 };
  const revenue = (k: keyof typeof n, mean: number) => ({ n: n[k], sum: Math.round(n[k] * mean), sum_squares: 1 });
  return {
    srm_p_value: null, // what Flagsmith returns while an experiment runs (Flagsmith#9128)
    exposures_timeseries: null,
    metrics: [
      { metric_id: 1, conversions_timeseries: null, variants, inference: {
        free_shipping: { lift: 0.504, ci_low: 0.006, ci_high: 1.003, chance_to_win: 0.98 },
        arrives_tomorrow: { lift: 0.16, ci_low: -0.243, ci_high: 0.563, chance_to_win: 0.78 },
      } },
      { metric_id: 2, conversions_timeseries: null, variants: { control: revenue("control", 79.4), free_shipping: revenue("free_shipping", 120.1), arrives_tomorrow: revenue("arrives_tomorrow", 92.6) }, inference: {
        free_shipping: { lift: 0.513, ci_low: 0.02, ci_high: 1.01, chance_to_win: 0.979 },
        arrives_tomorrow: { lift: 0.166, ci_low: -0.25, ci_high: 0.58, chance_to_win: 0.77 },
      } },
    ],
  } as unknown as ResultsPayload;
}

export interface CheckResult {
  findings: Finding[];
  refs: { kind: string; name: string; line: number }[];
  verdict: { verdict: string; variantKey: string | null; reasons: string[] };
  srm: { p: number | null; source: string | null };
  arms: { key: string; n: number; rate: string; lift: string; ci: string; chance: string; loss: string }[];
  flagsmithBanner: string;
}

export function check(code: string, w: World = defaultWorld): CheckResult {
  const f = feature(w), e = experiment(w), r = results(w);
  const refs = scan(code);
  const snap: Snapshot = {
    features: [f], states: new Map(), experiments: [e], metrics, results: new Map([[e.id, r]]),
    warehouseEnabled: w.warehouse, selfHosted: w.selfHosted,
    trackedEvents: new Set(refs.filter((x) => x.kind === "event").map((x) => x.name)),
  };
  const findings = analyse(refs, fileFacts(code), snap).sort((a, b) => a.line - b.line);
  const summaries = summarise(r, { ...e, feature: f } as Experiment, metrics);
  const srm = srmCheck(r, e, f);
  const verdict = recommend(summaries, srm.p, phantomVariants(r, f));
  const arms = summaries[0].arms.map((a) => ({
    key: a.key, n: a.n, rate: `${(a.mean * 100).toFixed(1)}%`,
    lift: a.inference ? fmtLift(a.inference.lift) : "—",
    ci: a.inference ? `${fmtLift(a.inference.ci_low)} … ${fmtLift(a.inference.ci_high)}` : "—",
    chance: a.inference ? pct(a.inference.chance_to_win) : "baseline",
    loss: a.expectedLoss !== null ? `${(a.expectedLoss * 100).toFixed(2)}%` : "—",
  }));
  return { findings, refs: refs.map((x) => ({ kind: x.kind, name: x.name, line: x.line })), verdict, srm, arms, flagsmithBanner: "98% Winner Probability Confirmed · Consider rolling out free_shipping to all users." };
}
