// The experiment health scorecard: one pass / warn / fail line per check,
// using the thresholds mature experimentation platforms use (traffic split
// tested at α = 0.001, missing data per arm, data freshness), plus Petri's
// own (treatment lock, measurement continuity, novelty). Pure functions.
import type { ResultsPayload } from "./api.ts";
import type { WatchAlert } from "./watch.ts";

export type HealthStatus = "pass" | "warn" | "fail" | "n/a";
export interface HealthCheck { id: string; label: string; status: HealthStatus; detail: string }

export interface HealthInput {
  results: ResultsPayload | null;
  arms: string[];
  srm: { p: number | null; source: string | null };
  phantoms: string[];
  keysMissing: number;
  warehouse: boolean | null;
  alerts: WatchAlert[];
  treatmentChanges: string[];
  locked: boolean;
  asOf: string | null;
  now?: Date;
}

/** Novelty: the leading arm's lift in the first half of the run vs the second (log-ratio z-test). */
export function novelty(results: ResultsPayload | null, arms: string[]): { arm: string; early: number; late: number; z: number } | null {
  const exp = results?.exposures_timeseries?.points ?? [];
  const conv = results?.metrics[0]?.conversions_timeseries?.points ?? [];
  if (exp.length < 8 || conv.length < 8) return null;
  const half = Math.floor(exp.length / 2);
  const cut = exp[half].bucket;
  const sum = (pts: { bucket: string; [k: string]: unknown }[], field: string, arm: string, early: boolean) =>
    pts.filter((p) => (early ? p.bucket < cut : p.bucket >= cut)).reduce((s, p) => s + (((p[field] as Record<string, number>) ?? {})[arm] ?? 0), 0);
  let best: { arm: string; early: number; late: number; z: number } | null = null;
  for (const arm of arms.filter((a) => a !== "control")) {
    const rate = (a: string, early: boolean) => ({ c: sum(conv, "converted_identities", a, early), n: sum(exp, "new_identities", a, early) });
    const [ce, cl, te, tl] = [rate("control", true), rate("control", false), rate(arm, true), rate(arm, false)];
    if ([ce, cl, te, tl].some((r) => r.c < 5 || r.n < 50)) continue;
    const logLift = (t: { c: number; n: number }, c: { c: number; n: number }) => Math.log((t.c / t.n) / (c.c / c.n));
    const v = (t: { c: number; n: number }, c: { c: number; n: number }) => 1 / t.c - 1 / t.n + 1 / c.c - 1 / c.n;
    const e = logLift(te, ce), l = logLift(tl, cl);
    const z = (e - l) / Math.sqrt(v(te, ce) + v(tl, cl));
    if (!best || Math.exp(e) - 1 > best.early) best = { arm, early: Math.exp(e) - 1, late: Math.exp(l) - 1, z };
  }
  return best;
}

const pct = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(0)}%`;

export function healthChecks(h: HealthInput): HealthCheck[] {
  const out: HealthCheck[] = [];
  const now = h.now ?? new Date();
  const primary = h.results?.metrics[0];

  out.push(h.srm.p === null
    ? { id: "split", label: "Traffic split", status: "n/a", detail: "fewer than 100 matched exposures" }
    : h.srm.p < 0.001
      ? { id: "split", label: "Traffic split", status: "fail", detail: `mismatch, p = ${h.srm.p.toExponential(1)} (α = 0.001)` }
      : { id: "split", label: "Traffic split", status: "pass", detail: `p = ${h.srm.p.toFixed(3)}${h.srm.source === "petri" ? " (Petri's χ²)" : ""}` });

  out.push(h.phantoms.length || h.keysMissing
    ? { id: "arms", label: "Arms match the variants", status: "fail", detail: h.phantoms.length ? `phantom arm(s): ${h.phantoms.join(", ")}` : `${h.keysMissing} variant(s) without a key` }
    : { id: "arms", label: "Arms match the variants", status: "pass", detail: `${h.arms.length} arms, all keyed` });

  if (primary) {
    const conv = Object.fromEntries(h.arms.map((a) => [a, primary.variants[a]?.sum ?? 0]));
    const empty = h.arms.filter((a) => (primary.variants[a]?.n ?? 0) > 50 && conv[a] === 0);
    const others = h.arms.filter((a) => conv[a] >= 5);
    out.push(empty.length && others.length
      ? { id: "data", label: "Every arm records conversions", status: "fail", detail: `${empty.join(", ")}: 0 conversions while other arms have them (events not sent or not joined)` }
      : { id: "data", label: "Every arm records conversions", status: "pass", detail: h.arms.map((a) => `${a} ${conv[a]}`).join(" · ") });
  }

  out.push(h.warehouse === false
    ? { id: "storage", label: "Event storage", status: "fail", detail: "no warehouse connection: events are rejected" }
    : { id: "storage", label: "Event storage", status: h.warehouse === null ? "n/a" : "pass", detail: h.warehouse === null ? "unknown" : "connected" });

  out.push(h.alerts.length
    ? { id: "continuity", label: "Measurement continuity (Watch)", status: "fail", detail: h.alerts.map((a) => a.message.split(": ")[0]).join("; ") }
    : { id: "continuity", label: "Measurement continuity (Watch)", status: h.results?.exposures_timeseries ? "pass" : "n/a", detail: h.results?.exposures_timeseries ? "no breaks in the hourly timelines" : "no timeline yet" });

  out.push(!h.locked
    ? { id: "treatment", label: "Treatment unchanged", status: "n/a", detail: "not locked (petri-check lock)" }
    : h.treatmentChanges.length
      ? { id: "treatment", label: "Treatment unchanged", status: "fail", detail: h.treatmentChanges.join("; ") }
      : { id: "treatment", label: "Treatment unchanged", status: "pass", detail: "matches petri.lock.json" });

  if (h.asOf) {
    const hours = (now.getTime() - new Date(h.asOf).getTime()) / 3_600_000;
    out.push({ id: "fresh", label: "Results are fresh", status: hours <= 2 ? "pass" : hours <= 6 ? "warn" : "fail", detail: `computed ${hours < 1 ? `${Math.round(hours * 60)} min` : `${hours.toFixed(1)} h`} ago${hours > 2 ? " (recompute: petri-check watch --refresh)" : ""}` });
  }

  const nov = novelty(h.results, h.arms);
  if (nov) out.push(nov.z > 2.5 && nov.early > 0 && nov.late < nov.early / 2
    ? { id: "novelty", label: "Stable effect (novelty)", status: "warn", detail: `${nov.arm}: ${pct(nov.early)} in the first half, ${pct(nov.late)} since (z = ${nov.z.toFixed(1)}). The early lift may be novelty that fades.` }
    : { id: "novelty", label: "Stable effect (novelty)", status: "pass", detail: `${nov.arm}: ${pct(nov.early)} first half, ${pct(nov.late)} second half` });
  return out;
}

export const healthSummary = (checks: HealthCheck[]) => {
  const n = (s: HealthStatus) => checks.filter((c) => c.status === s).length;
  return `${n("pass")} pass${n("warn") ? ` · ${n("warn")} warn` : ""}${n("fail") ? ` · ${n("fail")} fail` : ""}`;
};

// ---- sequential (peek-safe) test

/** Mixture SPRT statistic for a difference in proportions (normal approximation), mixture scale τ = 0.3 × baseline. */
export function msprtLambda(ka: number, na: number, kb: number, nb: number, tauRel = 0.3): number {
  if (!na || !nb) return 1;
  const pa = ka / na, pb = kb / nb, V = (pa * (1 - pa)) / na + (pb * (1 - pb)) / nb;
  const tau2 = (tauRel * Math.max(pa, 1e-3)) ** 2;
  if (!(V > 0)) return 1;
  const d = pb - pa;
  return Math.sqrt(V / (V + tau2)) * Math.exp((tau2 * d * d) / (2 * V * (V + tau2)));
}

export interface SequentialResult { arm: string; p: number; better: boolean; significant: boolean }

/**
 * Peek-safe test of each variant against control on the primary metric:
 * the always-valid p-value is the minimum over hourly looks of 1/Λ, so it
 * stays valid however often anyone looks. Significance is at α = 0.05 split
 * across the variants. (Petri's decision rule is unchanged; this is for
 * people who need to watch an experiment live.)
 */
export function sequentialTest(results: ResultsPayload | null, arms: string[], alpha = 0.05): SequentialResult[] {
  const exp = results?.exposures_timeseries?.points ?? [];
  const conv = results?.metrics[0]?.conversions_timeseries?.points ?? [];
  if (!exp.length || !conv.length) return [];
  const variants = arms.filter((a) => a !== "control");
  const n: Record<string, number> = {}, k: Record<string, number> = {};
  const p: Record<string, number> = Object.fromEntries(variants.map((a) => [a, 1]));
  const hours = [...exp].sort((x, y) => x.bucket.localeCompare(y.bucket));
  const convs = [...conv].sort((x, y) => x.bucket.localeCompare(y.bucket));
  let j = 0;
  for (const h of hours) {
    for (const a of arms) n[a] = (n[a] ?? 0) + (h.new_identities[a] ?? 0);
    for (; j < convs.length && convs[j].bucket <= h.bucket; j++) for (const a of arms) k[a] = (k[a] ?? 0) + (convs[j].converted_identities[a] ?? 0);
    for (const a of variants) p[a] = Math.min(p[a], 1 / msprtLambda(k.control ?? 0, n.control ?? 0, k[a] ?? 0, n[a] ?? 0));
  }
  return variants.map((a) => {
    const better = (k[a] ?? 0) / (n[a] || 1) > (k.control ?? 0) / (n.control || 1);
    return { arm: a, p: p[a], better, significant: p[a] < alpha / variants.length };
  });
}
