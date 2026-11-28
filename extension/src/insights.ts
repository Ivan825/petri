// Turns Flagsmith data + code references into human-readable findings.
// Pure logic, no vscode import, so it is unit-tested directly.

import type { Experiment, Feature, FeatureState, Metric, ResultsPayload, Inference } from "./api.ts";
import { closest, scan, fileFacts, type FileFacts, type Ref } from "./scanner.ts";

export interface Snapshot {
  features: Feature[];
  states: Map<number, FeatureState>;            // by feature id (environment default)
  experiments: Experiment[];                     // newest first
  metrics: Metric[];
  results: Map<number, ResultsPayload | null>;   // by experiment id
  warehouseEnabled: boolean | null;
  trackedEvents: Set<string>;                    // every trackEvent name in the workspace
  selfHosted?: boolean;                          // connected API isn't Flagsmith Cloud
  asOf?: Map<number, string | null>;             // when Flagsmith last computed each experiment's results
}

export type Severity = "error" | "warning" | "info" | "hint";

export interface Finding {
  code: string;
  severity: Severity;
  line: number;
  start: number;
  end: number;
  message: string;
  fix?: { title: string; kind: "rename"; replacement: string } | { title: string; kind: "command"; command: string; args: unknown[] };
}

export const CODES = {
  unknownFlag: "PETRI001",
  eventMismatch: "PETRI002",
  metricNeverTracked: "PETRI003",
  variantWithoutKey: "PETRI004",
  readBypassesExposure: "PETRI005",
  missingIdentity: "PETRI006",
  eventsDisabled: "PETRI007",
  noFlush: "PETRI008",
  phantomVariant: "PETRI009",
  decidedFlag: "PETRI010",
  noWarehouse: "PETRI011",
  eventsToCloud: "PETRI012",
  treatmentChanged: "PETRI013",
  identityMismatch: "PETRI014",
  freshIdentity: "PETRI015",
  sdkTooOld: "PETRI016",
  cachedPage: "PETRI017",
  lostOnNavigate: "PETRI018",
  pythonBuffer: "PETRI019",
  noEventSdk: "PETRI020",
} as const;

export function activeExperimentFor(snap: Snapshot, featureName: string): Experiment | undefined {
  const feature = snap.features.find((f) => f.name === featureName);
  if (!feature) return undefined;
  const forFeature = snap.experiments.filter((e) => (typeof e.feature === "number" ? e.feature : e.feature.id) === feature.id);
  return forFeature.find((e) => e.status !== "completed") ?? forFeature[0];
}

export function variantKeys(feature: Feature): string[] {
  return ["control", ...feature.multivariate_options.map((o) => o.key).filter((k): k is string => !!k)];
}

export function analyse(refs: Ref[], facts: FileFacts, snap: Snapshot): Finding[] {
  const out: Finding[] = [];
  const featureNames = snap.features.map((f) => f.name);
  const metricEvents = new Map(snap.metrics.map((m) => [m.definition.event, m]));
  const experimentRefs = refs.filter((r) => r.kind === "experiment");

  for (const ref of refs) {
    const at = { line: ref.line, start: ref.start, end: ref.end };

    if (ref.kind === "event") {
      if (ref.name.startsWith("$")) continue;
      if (!metricEvents.has(ref.name)) {
        const near = closest(ref.name, [...metricEvents.keys()]);
        if (near) {
          out.push({ ...at, code: CODES.eventMismatch, severity: "error",
            message: `Event "${ref.name}" doesn't match any metric. Metric "${metricEvents.get(near)!.name}" listens for "${near}". Event names are case-sensitive, so these events are stored but never counted.`,
            fix: { title: `Rename event to "${near}"`, kind: "rename", replacement: near } });
        } else if (snap.metrics.length) {
          out.push({ ...at, code: CODES.eventMismatch, severity: "info",
            message: `No experiment metric uses event "${ref.name}" yet. It's stored, but no experiment will read it.` });
        }
      }
      continue;
    }

    const feature = snap.features.find((f) => f.name === ref.name);
    if (!feature) {
      const near = closest(ref.name, featureNames);
      out.push({ ...at, code: CODES.unknownFlag, severity: "warning",
        message: near
          ? `No flag named "${ref.name}" in this project. Did you mean "${near}"? Right now this always returns the SDK default.`
          : `No flag named "${ref.name}" in this project, so this always returns the SDK default.`,
        fix: near ? { title: `Change to "${near}"`, kind: "rename", replacement: near } : undefined });
      continue;
    }

    const experiment = activeExperimentFor(snap, feature.name);
    if (!experiment) continue;
    const live = experiment.status === "running" || experiment.status === "paused";

    if (experiment.status === "completed" && ref.kind !== "exposure") {
      out.push({ ...at, code: CODES.decidedFlag, severity: "hint",
        message: `Experiment "${experiment.name}" is finished (${describeDecision(experiment, feature)}). The other code path is now dead code.`,
        fix: { title: "Remove the losing code path…", kind: "command", command: "petri.cleanupFlag", args: [{ feature: feature.name }] } });
      continue;
    }

    if (ref.kind === "experiment" || ref.kind === "exposure") {
      const missingKeys = feature.multivariate_options.filter((o) => !o.key);
      if (missingKeys.length && live) {
        out.push({ ...at, code: CODES.variantWithoutKey, severity: "error",
          message: `${missingKeys.length} variant(s) of "${feature.name}" have no key (${missingKeys.map((o) => JSON.stringify(o.string_value)).join(", ")}). Exposures can't be matched to a variant reliably.`,
          fix: { title: "Set variant keys…", kind: "command", command: "petri.fixVariantKeys", args: [{ feature: feature.name }] } });
      }
      const results = snap.results.get(experiment.id);
      const phantoms = results ? phantomVariants(results, feature) : [];
      if (phantoms.length) {
        out.push({ ...at, code: CODES.phantomVariant, severity: "error",
          message: `Results contain ${phantoms.length === 1 ? "an arm" : "arms"} that isn't a variant of "${feature.name}": ${phantoms.map((p) => `"${p}"`).join(", ")}. Something sent $flag_exposure with the served value instead of the variant key, so those identities are split off and the comparison is skewed.` });
      }
      if (ref.kind === "experiment" && facts.isServerSide && ref.argCount < 2 && ref.method !== "useExperiment") {
        out.push({ ...at, code: CODES.missingIdentity, severity: "error",
          message: `getExperimentFlag("${ref.name}") needs an identifier on the server SDK. Without one, nobody is enrolled and no exposure is recorded.` });
      } else if (ref.kind === "experiment" && !facts.isServerSide && !facts.hasIdentify && facts.initLine !== null) {
        out.push({ ...at, code: CODES.missingIdentity, severity: "warning",
          message: `"${ref.name}" is an experiment flag, but this file never calls identify(). Anonymous visitors aren't bucketed into variants or counted.` });
      }
    }

    if (ref.kind === "read" && live && !experimentRefs.some((r) => r.name === ref.name) && !refs.some((r) => r.kind === "exposure" && r.name === ref.name)) {
      out.push({ ...at, code: CODES.readBypassesExposure, severity: "warning",
        message: `"${ref.name}" is in running experiment "${experiment.name}", but ${ref.method}() doesn't send an exposure event. Users who see this code path won't be counted. Use getExperimentFlag().`,
        fix: ref.method === "getValue" || ref.method === "getFeatureValue" || ref.method === "hasFeature"
          ? { title: "Switch to getExperimentFlag()", kind: "command", command: "petri.useExperimentFlag", args: [{ line: ref.line, method: ref.method }] }
          : undefined });
    }

    if (live && snap.warehouseEnabled === false && ref.kind === "experiment") {
      out.push({ ...at, code: CODES.noWarehouse, severity: "error",
        message: `This environment has no warehouse connection, so exposures and events are rejected (404) and "${experiment.name}" will never get results.`,
        fix: { title: "Store events in the Flagsmith database…", kind: "command", command: "petri.enableWarehouse", args: [] } });
    }

    if (live && ref.kind === "experiment") {
      for (const m of experiment.metrics ?? []) {
        const metric = snap.metrics.find((x) => x.id === m.metric);
        if (metric && !snap.trackedEvents.has(metric.definition.event)) {
          out.push({ ...at, code: CODES.metricNeverTracked, severity: "warning",
            message: `Metric "${metric.name}" counts event "${metric.definition.event}", but nothing in this workspace calls trackEvent("${metric.definition.event}"). It will read 0 for every variant.` });
        }
      }
    }
  }

  // Identity: exposures and conversions are joined per identity, so they must use the same one.
  const RANDOM_ID = /\b(randomUUID|uuidv4|uuid\.v4|v4|nanoid|cuid|Math\.random|Date\.now|uuid4|uuid\.uuid4|secrets\.token_hex)\s*\(/;
  const enrolled = refs.filter((r) => (r.kind === "experiment" || r.kind === "exposure") && r.identity);
  for (const r of refs.filter((x) => x.identity && RANDOM_ID.test(x.identity!))) {
    out.push({ code: CODES.freshIdentity, severity: "error", line: r.line, start: r.start, end: r.end,
      message: `"${r.name}" is ${r.kind === "event" ? "tracked" : "read"} with a new random identity (${r.identity}) on every call, so each visit counts as a new user: the same person is enrolled again and again, and conversions can't be joined to their exposure. Use a stable id (a user id, or a visitor id kept in a cookie).` });
  }
  const differ = (a: string, b: string) => {
    const x = a.replace(/\s+/g, ""), y = b.replace(/\s+/g, "");
    if (x === y) return false;
    const dot = (s: string) => s.lastIndexOf(".");
    if (dot(x) > 0 && dot(y) > 0 && x.slice(0, dot(x)) === y.slice(0, dot(y))) return true;   // user.id vs user.email
    return /email/i.test(x) !== /email/i.test(y);
  };
  for (const ev of refs.filter((r) => r.kind === "event" && r.identity && !RANDOM_ID.test(r.identity))) {
    const exp = enrolled.find((r) => !RANDOM_ID.test(r.identity!) && differ(r.identity!, ev.identity!));
    if (exp) out.push({ code: CODES.identityMismatch, severity: "warning", line: ev.line, start: ev.start, end: ev.end,
      message: `"${ev.name}" is tracked under ${ev.identity}, but "${exp.name}" enrolls users under ${exp.identity} (line ${exp.line + 1}). Flagsmith joins conversions to exposures per identity, so these conversions are never attributed to an arm. Use the same identity for both.` });
  }

  // PETRI017: the variant is chosen per user, but the page is cached or statically generated, so many users get one cached variant.
  const CACHED = /Cache-Control[^\n]{0,80}(public|s-maxage)|cacheControl\s*\(\s*["'`][^"'`]*(public|s-maxage)|export\s+const\s+revalidate\s*=\s*[1-9]|export\s+const\s+dynamic\s*=\s*["'`]force-static|export\s+(async\s+)?function\s+getStaticProps|generateStaticParams\s*\(/;
  const cache = CACHED.exec(textOf(facts));
  if (cache) for (const r of refs.filter((x) => x.kind === "experiment" || x.kind === "read")) {
    if (!snap.features.length || activeExperimentFor(snap, r.name) || r.kind === "experiment") {
      out.push({ code: CODES.cachedPage, severity: "warning", line: r.line, start: r.start, end: r.end,
        message: `"${r.name}" picks a variant per user, but this response is cached or statically generated (${cache[0].slice(0, 40)}…). Many users then get one cached variant while exposures are recorded for the arm each was assigned, so the arms are mislabelled. Read the flag where the response isn't shared (no public caching, render per request), or on the client.` });
      break;
    }
  }
  // PETRI018: the browser SDK batches events; navigating right after trackEvent loses the batch.
  if (!facts.isServerSide) for (const r of refs.filter((x) => x.kind === "event")) {
    const after = textOf(facts).split("\n").slice(r.line, r.line + 6).join("\n");
    if (/(window\.)?location(\.href)?\s*=|location\.(assign|replace)\s*\(|router\.(push|replace)\s*\(|\.submit\s*\(\s*\)|window\.open\s*\(/.test(after) && !/await\s+[\w.]*flush\s*\(/.test(after)) {
      out.push({ code: CODES.lostOnNavigate, severity: "warning", line: r.line, start: r.start, end: r.end,
        message: `"${r.name}" is tracked right before the page navigates away. The browser SDK sends events in batches, so this one is usually lost with the page. Call \`await flagsmith.flush()\` before navigating.` });
    }
  }
  // PETRI019: Python max_buffer_items=1 drops events tracked back to back.
  const buf = /max_buffer_items\s*=\s*1\b/.exec(textOf(facts));
  if (buf) {
    const line = textOf(facts).slice(0, buf.index).split("\n").length - 1;
    out.push({ code: CODES.pythonBuffer, severity: "warning", line, start: 0, end: 200,
      message: "max_buffer_items=1 makes the Python SDK drop events tracked back to back (an exposure followed by a conversion, for example). Leave the default and call flagsmith.close() before the process exits." });
  }

  const needsEvents = refs.some((r) => r.kind === "experiment" || r.kind === "event" || r.kind === "exposure");
  if (needsEvents && facts.initLine !== null && !facts.initHasEnableEvents) {
    out.push({ code: CODES.eventsDisabled, severity: "error", line: facts.initLine, start: 0, end: 200,
      message: "This SDK is initialised without enableEvents: true, so exposures and trackEvent calls are silently dropped." });
  }
  if (needsEvents && snap.selfHosted && facts.initLine !== null && facts.initHasEnableEvents && !facts.initHasEventsApiUrl) {
    out.push({ code: CODES.eventsToCloud, severity: "error", line: facts.initLine, start: 0, end: 200,
      message: "You're on self-hosted Flagsmith, but eventProcessorConfig.eventsApiUrl isn't set, so the SDK sends exposures and events to Flagsmith Cloud (events.api.flagsmith.com). Your experiments will never see them. Set eventsApiUrl to your Flagsmith's /api/ URL." });
  }
  if (needsEvents && facts.isServerSide && facts.initLine !== null && !facts.hasFlush) {
    out.push({ code: CODES.noFlush, severity: "warning", line: facts.initLine, start: 0, end: 200,
      message: "Events are batched in memory. Call flagsmith.close() (or flushEvents()) before the process exits, or the last batch is lost." });
  }
  return out;
}

/** Arms in the results that aren't control or a known variant key. */
export function phantomVariants(results: ResultsPayload, feature: Feature): string[] {
  const known = new Set(variantKeys(feature));
  const seen = new Set<string>();
  for (const m of results.metrics) for (const k of Object.keys(m.variants)) if (!known.has(k)) seen.add(k);
  return [...seen];
}

export interface SrmCheck {
  p: number | null;
  source: "flagsmith" | "petri" | null;
}

/**
 * The sample-ratio-mismatch p-value. Flagsmith's own when it reports one;
 * otherwise Petri's chi-square of exposures against the configured split.
 * Flagsmith returns null while an experiment runs if the flag's default
 * weights are 0, which starting an experiment sets (Flagsmith#9128), so
 * without this fallback the SRM guard would silently never fire.
 */
export function srmCheck(results: ResultsPayload, experiment: Experiment, feature: Feature): SrmCheck {
  if (results.srm_p_value !== null && results.srm_p_value !== undefined) return { p: results.srm_p_value, source: "flagsmith" };
  const counts = results.metrics[0]?.variants ?? {};
  const keyOf = new Map(feature.multivariate_options.map((o) => [o.id, o.key ?? ""]));
  const split = experiment.experiment_rollout?.multivariate_feature_state_values ?? [];
  const weights = new Map<string, number>(split.map((v) => [keyOf.get(v.multivariate_feature_option) ?? "", v.percentage_allocation]));
  weights.delete("");
  const variantTotal = [...weights.values()].reduce((s, w) => s + w, 0);
  weights.set("control", Math.max(0, 100 - variantTotal));
  // No configured split we can read: assume the even split Petri sets up.
  if (!split.length) for (const k of ["control", ...variantKeys(feature)]) weights.set(k, 1);
  const arms = [...weights.entries()].filter(([, w]) => w > 0);
  const n = arms.reduce((s, [k]) => s + (counts[k]?.n ?? 0), 0);
  if (arms.length < 2 || n < 100) return { p: null, source: null };
  const wSum = arms.reduce((s, [, w]) => s + w, 0);
  const chi = arms.reduce((s, [k, w]) => {
    const expected = (n * w) / wSum;
    return s + ((counts[k]?.n ?? 0) - expected) ** 2 / expected;
  }, 0);
  return { p: chiSquareSurvival(chi, arms.length - 1), source: "petri" };
}

/** P(X ≥ x) for a chi-square with k degrees of freedom: the regularised upper incomplete gamma Q(k/2, x/2). */
export function chiSquareSurvival(x: number, k: number): number {
  const a = k / 2, z = x / 2;
  if (z <= 0) return 1;
  const lnGamma = (v: number): number => {
    const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
    let y = v, t = v + 5.5, ser = 1.000000000190015;
    t -= (v + 0.5) * Math.log(t);
    for (const ci of c) ser += ci / ++y;
    return -t + Math.log((2.5066282746310005 * ser) / v);
  };
  const front = Math.exp(-z + a * Math.log(z) - lnGamma(a));
  if (z < a + 1) {
    let sum = 1 / a, term = sum;
    for (let i = 1; i < 500 && Math.abs(term) > Math.abs(sum) * 1e-15; i++) { term *= z / (a + i); sum += term; }
    return Math.min(1, Math.max(0, 1 - front * sum));
  }
  let b = z + 1 - a, c = 1e300, d = 1 / b, h = d;
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b; if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c; if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < 1e-15) break;
  }
  return Math.min(1, Math.max(0, front * h));
}

export function describeDecision(e: Experiment, feature?: Feature): string {
  if (e.rollout_decision === "control") return "kept control";
  if (e.rollout_decision === "disable") return "flag disabled";
  if (e.rollout_decision === "variant") {
    const opt = feature?.multivariate_options.find((o) => o.id === e.rollout_variant);
    return `rolled out ${opt?.key ?? "variant"}`;
  }
  return "no decision";
}

export interface ArmSummary {
  key: string;
  n: number;
  mean: number;
  inference: Inference | null;
  expectedLoss: number | null;   // relative to control, if you ship this arm (see expectedLoss)
}

/**
 * Expected loss of shipping an arm: how much worse than control it is on average
 * in the cases where it is worse, as a relative lift. Uses a normal approximation
 * of Flagsmith's posterior for the lift (mean = lift, sd from the 95% interval).
 * "98% to win" can still hide a costly downside; this number says how costly.
 */
export function expectedLoss(inf: Inference, expected: string = "increase"): number {
  const down = expected === "decrease" || expected === "not_increase";
  const mu = down ? -inf.lift : inf.lift;
  const sigma = (inf.ci_high - inf.ci_low) / (2 * 1.959964);
  if (!(sigma > 0)) return Math.max(-mu, 0);
  const z = mu / sigma;
  const pdf = Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);
  return Math.max(0, sigma * pdf - mu * normalCdf(-z));
}

export function normalCdf(x: number): number {
  // Abramowitz-Stegun 7.1.26 on erf, |error| < 1.5e-7.
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

export interface MetricSummary {
  metricId: number;
  name: string;
  event: string;
  aggregation: string;
  expected: string;
  arms: ArmSummary[];
  best: ArmSummary | null;     // treatment arm with the highest chance to win
  collecting: boolean;         // below Flagsmith's per-variant minimums
}

export function summarise(results: ResultsPayload, experiment: Experiment, metrics: Metric[]): MetricSummary[] {
  return results.metrics.map((m) => {
    const link = experiment.metrics?.find((x) => x.metric === m.metric_id);
    const metric = metrics.find((x) => x.id === m.metric_id);
    const arms: ArmSummary[] = Object.entries(m.variants).map(([key, v]) => ({
      key, n: v.n, mean: v.n ? v.sum / v.n : 0, inference: m.inference[key] ?? null,
      expectedLoss: m.inference[key] ? expectedLoss(m.inference[key], link?.expected_direction ?? "increase") : null,
    }));
    arms.sort((a, b) => (a.key === "control" ? -1 : b.key === "control" ? 1 : b.n - a.n));
    const treatments = arms.filter((a) => a.key !== "control" && a.inference);
    const best = treatments.sort((a, b) => b.inference!.chance_to_win - a.inference!.chance_to_win)[0] ?? null;
    return {
      metricId: m.metric_id,
      name: link?.metric_name ?? metric?.name ?? `Metric ${m.metric_id}`,
      event: metric?.definition.event ?? "?",
      aggregation: link?.aggregation ?? metric?.aggregation ?? "?",
      expected: link?.expected_direction ?? "increase",
      arms,
      best,
      collecting: !best,
    };
  });
}

/**
 * The decision rule the copilot and the UI share. Conservative on purpose:
 * ship only when the primary metric is very likely better and no guardrail is
 * likely hurt, and refuse when traffic was split unfairly.
 */
export interface Recommendation {
  verdict: "ship" | "keep_control" | "keep_running" | "investigate";
  variantKey: string | null;
  reasons: string[];
}

export function recommend(summaries: MetricSummary[], srm: number | null, phantoms: string[]): Recommendation {
  const reasons: string[] = [];
  if (phantoms.length) return { verdict: "investigate", variantKey: null, reasons: [`Phantom arm(s) ${phantoms.join(", ")} mean exposures are being sent with the wrong value. Fix the tracking before trusting this result.`] };
  if (srm !== null && srm < 0.001) return { verdict: "investigate", variantKey: null, reasons: [`Sample ratio mismatch (p = ${srm.toExponential(1)}): traffic isn't split the way it was configured, so the comparison isn't fair.`] };
  const [primary, ...guardrails] = summaries;
  if (!primary || primary.collecting || !primary.best?.inference) {
    return { verdict: "keep_running", variantKey: null, reasons: ["Not enough data yet. Flagsmith needs at least 50 identities and 5 conversions per variant before it reports a result."] };
  }
  const best = primary.best;
  const p = best.inference!.chance_to_win;
  const wantDown = primary.expected === "decrease";
  const winProb = wantDown ? 1 - p : p;
  reasons.push(`${primary.name}: ${best.key} ${fmtLift(best.inference!.lift)} vs control, ${pct(winProb)} chance to be better (95% CI ${fmtLift(best.inference!.ci_low)} to ${fmtLift(best.inference!.ci_high)}).`);
  for (const g of guardrails) {
    const arm = g.arms.find((a) => a.key === best.key);
    if (!arm?.inference) continue;
    const hurt = g.expected === "not_decrease" ? 1 - arm.inference.chance_to_win : g.expected === "not_increase" ? arm.inference.chance_to_win : 0;
    if (hurt > 0.8) {
      return { verdict: "keep_control", variantKey: null, reasons: [...reasons, `Guardrail ${g.name} is probably hurt (${pct(hurt)} chance it moved the wrong way).`] };
    }
    reasons.push(`Guardrail ${g.name}: ${fmtLift(arm.inference.lift)}, ok.`);
  }
  if (winProb >= 0.95) {
    if (best.expectedLoss !== null) reasons.push(`Expected loss if it's actually worse: ${(best.expectedLoss * 100).toFixed(2)}% of ${primary.name.toLowerCase()} relative to control.`);
    // Several variants each get a shot at the 95% bar, so say how the result fares
    // against a Bonferroni-corrected bar too. The rule itself stays as pre-registered.
    const k = primary.arms.filter((a) => a.key !== "control" && a.inference).length;
    if (k >= 2) {
      const bar = 1 - 0.05 / k;
      reasons.push(`${k} variants were compared with control. With a Bonferroni correction the bar would be ${(bar * 100).toFixed(1)}%: this result ${winProb >= bar ? "clears it too" : "doesn't, so treat it as weaker evidence"}.`);
    }
    return { verdict: "ship", variantKey: best.key, reasons };
  }
  if (winProb <= 0.05) return { verdict: "keep_control", variantKey: null, reasons };
  return { verdict: "keep_running", variantKey: null, reasons: [...reasons, "Not conclusive yet: the bar is 95% chance to win.", ...usersToDecide(primary, best, winProb)] };
}

export const pct = (x: number) => `${Math.round(x * 100)}%`;
export const fmtLift = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(1)}%`;

/** Codes that mean an experiment would record wrong or no data. */
const LAUNCH_BLOCKERS = new Set(["PETRI002", "PETRI003", "PETRI004", "PETRI005", "PETRI006", "PETRI007", "PETRI009", "PETRI011", "PETRI012"]);

/**
 * Before an experiment starts: the measurement problems it would run with.
 * Runs the rules as if the experiment were already running, over every file
 * that reads its flag or initialises the SDK, and keeps the ones that would
 * make it record wrong or no data.
 */
export function launchBlockers(files: { path: string; text: string }[], snap: Snapshot, experimentId: number): (Finding & { file: string })[] {
  const e = snap.experiments.find((x) => x.id === experimentId);
  const feature = e && snap.features.find((f) => f.id === (typeof e.feature === "number" ? e.feature : e.feature.id));
  if (!e || !feature) return [];
  const asRunning: Snapshot = { ...snap, experiments: snap.experiments.map((x) => (x.id === e.id ? { ...x, status: "running" } : x)) };
  const out: (Finding & { file: string })[] = [];
  for (const f of files) {
    const refs = scan(f.text);
    const facts = fileFacts(f.text);
    const relevant = refs.some((r) => r.name === feature.name) || facts.initLine !== null || refs.some((r) => r.kind === "event");
    if (!relevant) continue;
    for (const finding of analyse(refs, facts, asRunning)) {
      if (LAUNCH_BLOCKERS.has(finding.code) && (finding.severity === "error" || finding.code === "PETRI003" || finding.code === "PETRI005")) out.push({ ...finding, file: f.path });
    }
  }
  return out;
}

/** Inverse of the standard normal CDF (Acklam's rational approximation, |error| < 1.2e-9). */
export function normalQuantile(p: number): number {
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  if (p < lo) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  if (p > 1 - lo) return -normalQuantile(1 - p);
  const q = p - 0.5, r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/**
 * Users needed per arm to detect a relative lift `mde` on a conversion rate
 * `baseline` (two-proportion z-test), at `power`, with alpha split across
 * `variants` treatment arms (Bonferroni).
 */
export function requiredPerArm(baseline: number, mde: number, variants = 1, alpha = 0.05, power = 0.8): number {
  const p1 = baseline, p2 = Math.min(0.999, baseline * (1 + mde));
  const z = normalQuantile(1 - alpha / variants / 2) + normalQuantile(power);
  return Math.ceil((z * z * (p1 * (1 - p1) + p2 * (1 - p2))) / ((p2 - p1) ** 2));
}

/**
 * "How much more traffic until it's decided?" If the current lift held, the
 * standard error shrinks with 1/√n, so reaching 95% needs n × (1.645 / z)²
 * users per arm, where z is the current lift over its standard error (from
 * the 95% interval). Only when the lift points the expected way.
 */
function usersToDecide(primary: MetricSummary, best: ArmSummary, winProb: number): string[] {
  const inf = best.inference!;
  const se = (inf.ci_high - inf.ci_low) / (2 * 1.959964);
  const lift = primary.expected === "decrease" ? -inf.lift : inf.lift;
  if (!(se > 0) || lift <= 0 || winProb >= 0.95) return [];
  const z = lift / se;
  const perArm = Math.min(best.n, primary.arms.find((a) => a.key === "control")?.n ?? best.n);
  const more = Math.ceil(perArm * ((1.644854 / z) ** 2 - 1));
  if (!(more > 0) || !Number.isFinite(more)) return [];
  if (more > 50 * perArm) return [`At the current ${fmtLift(inf.lift)} lift, more than ${(50 * perArm).toLocaleString("en-US")} more users per arm would be needed: an effect this small can't be detected at this traffic. Size the experiment for the smallest effect worth shipping (petri-check lock --mde).`];
  return [`If the current ${fmtLift(inf.lift)} lift holds, about ${more.toLocaleString("en-US")} more users per arm would decide it (${(perArm + more).toLocaleString("en-US")} in all). A smaller true effect needs more.`];
}

const textOf = (facts: FileFacts) => facts.text ?? "";

/** Languages whose Flagsmith SDK sends no experiment events (Flagsmith docs: only JS, React, Python, Java, Node, Go and Flutter do). */
const NO_EVENT_SDK: Record<string, string> = { ".cs": ".NET", ".rb": "Ruby", ".php": "PHP", ".rs": "Rust", ".swift": "iOS", ".ex": "Elixir", ".exs": "Elixir" };

/** PETRI020: an experiment flag read from a language whose SDK can't record the exposure. */
export function noEventSdk(path: string, refs: Ref[], snap: Snapshot): Finding[] {
  const ext = /\.[a-z]+$/i.exec(path)?.[0]?.toLowerCase() ?? "";
  const lang = NO_EVENT_SDK[ext];
  if (!lang) return [];
  return refs.filter((r) => r.kind !== "event" && (r.kind === "experiment" || (snap.features.length && activeExperimentFor(snap, r.name)?.status === "running"))).slice(0, 1).map((r) => ({
    code: CODES.noEventSdk, severity: "error" as const, line: r.line, start: r.start, end: r.end,
    message: `"${r.name}" is in an experiment, but Flagsmith's ${lang} SDK doesn't send experiment events (only the JS, React, Python, Java, Node, Go and Flutter SDKs do), so users served here are never counted. Read this flag from a supported SDK, or send the exposure from one.`,
  }));
}

/**
 * Audience checks before a start: other running experiments read in the same
 * files (users land in both, effects interact), and segment overrides on the
 * flag (users in those segments may get a fixed value instead of their arm).
 */
export function launchAudience(files: { path: string; text: string }[], snap: Snapshot, experimentId: number, segmentOverrides = 0): string[] {
  const e = snap.experiments.find((x) => x.id === experimentId);
  const feature = e && snap.features.find((f) => f.id === (typeof e.feature === "number" ? e.feature : e.feature.id));
  if (!e || !feature) return [];
  const out: string[] = [];
  const running = snap.experiments.filter((x) => x.id !== e.id && (x.status === "running" || x.status === "paused"));
  const flagOf = (x: Experiment) => snap.features.find((f) => f.id === (typeof x.feature === "number" ? x.feature : x.feature.id))?.name;
  const overlaps = new Map<string, string[]>();
  for (const f of files) {
    const names = new Set(scan(f.text).filter((r) => r.kind !== "event").map((r) => r.name));
    if (!names.has(feature.name)) continue;
    for (const x of running) { const n = flagOf(x); if (n && names.has(n)) overlaps.set(x.name, [...(overlaps.get(x.name) ?? []), f.path]); }
  }
  for (const [name, paths] of overlaps) out.push(`Running experiment “${name}” is read in the same code (${paths.slice(0, 2).join(", ")}), so users will be in both and the effects can interact. Run them one after the other, or on separate audiences.`);
  if (segmentOverrides > 0) out.push(`"${feature.name}" has ${segmentOverrides} segment override${segmentOverrides === 1 ? "" : "s"} in this environment. Users in those segments may get the override's fixed value instead of their arm; check the segments before starting.`);
  return out;
}
