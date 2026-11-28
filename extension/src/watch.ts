// Petri Watch: a flight recorder for running experiments. Flagsmith's results
// carry hourly per-arm timelines of new identities and conversions. A
// measurement outage after a deploy looks perfectly normal in a "chance to
// win" number, but it shows in those timelines: an arm stops enrolling, an
// arm stops converting, or the split drifts from some hour on. This finds
// those breaks, says when they began, and blames the commit that landed
// just before. Pure functions, no vscode import.
import type { Experiment, Feature, ResultsPayload } from "./api.ts";
import { chiSquareSurvival } from "./insights.ts";

export interface WatchAlert {
  kind: "enrolment_stopped" | "arm_enrolment_stopped" | "arm_conversions_stopped" | "split_drift" | "loser_still_served";
  arm: string | null;
  since: string;          // ISO hour the break began
  message: string;
  commit?: CommitRef;
}

export interface CommitRef { sha: string; at: string; subject: string; files: string[] }

interface Hour { at: string; values: Record<string, number> }

const hours = (points: { bucket: string; [k: string]: unknown }[] | undefined, field: string): Hour[] =>
  (points ?? []).map((p) => ({ at: p.bucket, values: (p[field] as Record<string, number>) ?? {} })).sort((a, b) => a.at.localeCompare(b.at));

const fmtHour = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * Completed hours only: the newest bucket is still filling (and Flagsmith
 * computes results with a lag), so it says nothing about an outage yet.
 */
function completed(series: Hour[], asOf: string | null): Hour[] {
  if (!asOf || !series.length) return series.slice(0, -1);
  const cutoff = new Date(asOf).getTime() - 3_600_000;
  return series.filter((h) => new Date(h.at).getTime() <= cutoff);
}

/** The first hour of the trailing run of hours where `quiet(h)` holds, and how many hours it spans. */
function trailingRun(series: Hour[], quiet: (h: Hour) => boolean): { start: number; length: number } {
  let i = series.length;
  while (i > 0 && quiet(series[i - 1])) i--;
  return { start: i, length: series.length - i };
}

/**
 * The checks. `arms` are the variant keys plus "control"; `split` their
 * configured percentages. `minHours` is how long a silence must last.
 */
export function watch(results: ResultsPayload, arms: string[], split: Record<string, number>, opts: { asOf: string | null; minHours?: number; metricNames?: Record<number, string> } = { asOf: null }): WatchAlert[] {
  const minHours = opts.minHours ?? 2;
  const out: WatchAlert[] = [];
  const exp = completed(hours(results.exposures_timeseries?.points, "new_identities"), opts.asOf);
  if (exp.length < minHours + 2) return out;   // too little history to call a break
  const total = (h: Hour) => arms.reduce((s, a) => s + (h.values[a] ?? 0), 0);

  // 1. Nobody enrolled any more.
  const all = trailingRun(exp, (h) => total(h) === 0);
  const before = exp.slice(0, all.start);
  const rate = before.length ? before.reduce((s, h) => s + total(h), 0) / before.length : 0;
  if (all.length >= minHours && rate >= 3) {
    out.push({ kind: "enrolment_stopped", arm: null, since: exp[all.start].at,
      message: `No new users enrolled since ${fmtHour(exp[all.start].at)} (0 in ${all.length} h; it was ~${Math.round(rate)}/h). The flag read or its exposure stopped running, or traffic stopped.` });
    return out;  // everything below would just repeat this
  }

  // 2. One arm stopped enrolling while the others continue.
  for (const arm of arms) {
    const run = trailingRun(exp, (h) => (h.values[arm] ?? 0) === 0 && total(h) > 0);
    const prior = exp.slice(0, run.start);
    const share = prior.reduce((s, h) => s + (h.values[arm] ?? 0), 0) / Math.max(1, prior.reduce((s, h) => s + total(h), 0));
    const expected = exp.slice(run.start).reduce((s, h) => s + total(h), 0) * share;
    if (run.length >= minHours && Math.exp(-expected) < 0.01) {
      out.push({ kind: "arm_enrolment_stopped", arm, since: exp[run.start].at,
        message: `${arm} stopped enrolling users at ${fmtHour(exp[run.start].at)}: 0 in ${run.length} h while the other arms kept going (expected ~${Math.round(expected)}). Its exposures are no longer recorded.` });
    }
  }

  // 3. One arm stopped converting while its users keep arriving.
  const enrolledAt = (arm: string, from: number) => exp.slice(from).reduce((s, h) => s + (h.values[arm] ?? 0), 0);
  for (const m of results.metrics) {
    const conv = completed(hours(m.conversions_timeseries?.points as never, "converted_identities"), opts.asOf);
    if (conv.length < minHours + 2) continue;
    for (const arm of arms) {
      if (out.some((a) => a.arm === arm)) continue;
      const run = trailingRun(conv, (h) => (h.values[arm] ?? 0) === 0);
      if (run.length < minHours || run.start === 0) continue;
      const since = conv[run.start].at;
      const fromExp = exp.findIndex((h) => h.at >= since);
      if (fromExp < 0) continue;
      const priorConv = conv.slice(0, run.start).reduce((s, h) => s + (h.values[arm] ?? 0), 0);
      const priorUsers = exp.slice(0, fromExp).reduce((s, h) => s + (h.values[arm] ?? 0), 0);
      const users = enrolledAt(arm, fromExp);
      const expected = priorUsers ? (priorConv / priorUsers) * users : 0;
      // Zero conversions where ~expected were due: P(0) = e^-expected under a Poisson model.
      if (Math.exp(-expected) < 0.01) {
        out.push({ kind: "arm_conversions_stopped", arm, since,
          message: `${arm} stopped converting on ${opts.metricNames?.[m.metric_id] ?? `metric ${m.metric_id}`} at ${fmtHour(since)}: 0 conversions from ${users} new users in ${run.length} h (expected ~${Math.round(expected)}). Its events are no longer sent or counted.` });
      }
    }
  }

  // 4. The split drifted from some hour on, though it looked fine before.
  const weights = arms.map((a) => split[a] ?? 0);
  const wSum = weights.reduce((s, w) => s + w, 0);
  if (wSum > 0 && exp.length >= 6) {
    const chiOf = (slice: Hour[]) => {
      const n = arms.map((a) => slice.reduce((s, h) => s + (h.values[a] ?? 0), 0));
      const N = n.reduce((s, x) => s + x, 0);
      if (N < 100) return null;
      return n.reduce((s, x, i) => { const e = (N * weights[i]) / wSum; return e ? s + (x - e) ** 2 / e : s; }, 0);
    };
    // The change point: of the cuts with a fair split before and a mismatch after,
    // the one whose "after" window mismatches most per hour (earliest on a tie).
    let best: { cut: number; perHour: number; early: number; late: number } | null = null;
    for (let cut = 3; cut <= exp.length - 3; cut++) {
      const ce = chiOf(exp.slice(0, cut)), cl = chiOf(exp.slice(cut));
      if (ce === null || cl === null) continue;
      const early = chiSquareSurvival(ce, arms.length - 1), late = chiSquareSurvival(cl, arms.length - 1);
      if (early <= 0.05 || late >= 0.001) continue;
      const perHour = cl / (exp.length - cut);
      if (!best || perHour > best.perHour * 1.05) best = { cut, perHour, early, late };
    }
    if (best) out.push({ kind: "split_drift", arm: null, since: exp[best.cut].at,
      message: `The traffic split broke at ${fmtHour(exp[best.cut].at)}: fair before (p = ${best.early.toFixed(2)}), mismatched since (p = ${best.late.toExponential(1)}). Something after that point assigns or records arms unevenly.` });
  }
  return out;
}

/** The last commit that touched any of `files` before an alert began: the likely cause. */
export function blame(alert: WatchAlert, commits: CommitRef[], files: string[], lookbackHours = 12): CommitRef | undefined {
  const t = new Date(alert.since).getTime() + 3_600_000; // anything up to the end of the first quiet hour
  return commits
    .filter((c) => { const at = new Date(c.at).getTime(); return at <= t && at >= t - lookbackHours * 3_600_000 && (!files.length || c.files.some((f) => files.includes(f))); })
    .sort((a, b) => b.at.localeCompare(a.at))[0];
}

/** The arms and their configured split, as Watch expects them. */
export function armsAndSplit(e: Experiment, feature: Feature): { arms: string[]; split: Record<string, number> } {
  const arms = ["control", ...feature.multivariate_options.map((o) => o.key).filter((k): k is string => !!k)];
  const split: Record<string, number> = {};
  const vals = e.experiment_rollout?.multivariate_feature_state_values ?? [];
  for (const v of vals) { const k = feature.multivariate_options.find((o) => o.id === v.multivariate_feature_option)?.key; if (k) split[k] = v.percentage_allocation; }
  if (vals.length) split.control = 100 - Object.values(split).reduce((s, x) => s + x, 0); else for (const a of arms) split[a] = 1;
  return { arms, split };
}

/**
 * After completion everyone should get the decided value. If complete hours
 * after the end still show new users enrolled in a losing arm, something
 * still serves the experiment: a cached SDK, local evaluation with a stale
 * environment, or a second environment. `kept` is the arm that won (the
 * winning key, or "control"); null when the flag was turned off.
 */
export function afterCompletion(results: ResultsPayload, endedAt: string, kept: string | null, arms: string[], asOf: string | null): WatchAlert[] {
  const end = new Date(endedAt).getTime();
  const after = completed(hours(results.exposures_timeseries?.points, "new_identities"), asOf).filter((h) => new Date(h.at).getTime() >= end + 3_600_000);
  if (!after.length) return [];
  const out: WatchAlert[] = [];
  for (const arm of arms.filter((a) => a !== kept)) {
    const n = after.reduce((s, h) => s + (h.values[arm] ?? 0), 0);
    if (n > 0) out.push({ kind: "loser_still_served", arm, since: after.find((h) => (h.values[arm] ?? 0) > 0)!.at,
      message: `The experiment was completed${kept ? ` keeping ${kept}` : ""}, but ${n} new user${n === 1 ? " was" : "s were"} still enrolled in ${arm} afterwards (from ${fmtHour(after.find((h) => (h.values[arm] ?? 0) > 0)!.at)}). Something still serves the experiment: a cached or locally evaluated SDK, or another environment.` });
  }
  return out;
}
