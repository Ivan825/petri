// Experiments as pull requests: changes to experiments are proposed as entries
// in petri.plan.json, reviewed like any code, and applied on merge by
// `petri-check apply` (or the Action with `command: apply`). The review is the
// approval. Applying is idempotent: an entry already in effect is skipped.
import type { Experiment, Feature } from "./api.ts";

export interface PlannedChange {
  id: string;                         // a stable name for the change, e.g. "start-checkout-cta"
  experiment: number;
  action: "start" | "pause" | "complete";
  decision?: "variant" | "control" | "disable";   // complete only
  variant?: string;                   // complete with decision "variant": the winning key
  why?: string;
  production?: boolean;               // must be true to apply in an environment named like production
}

export interface Plan { environment?: string; changes: PlannedChange[] }

export interface Step { change: PlannedChange; status: "apply" | "skip" | "refuse"; reason: string; request?: { method: string; path: string; body?: unknown } }

/** What applying the plan would do, against the current state. Pure. */
export function planSteps(plan: Plan, envKey: string, envName: string, experiments: Experiment[], features: Feature[]): Step[] {
  const prod = /prod/i.test(envName);
  return plan.changes.map((change): Step => {
    const e = experiments.find((x) => x.id === change.experiment);
    if (!e) return { change, status: "refuse", reason: `no experiment #${change.experiment} in ${envName}` };
    if (prod && change.production !== true) return { change, status: "refuse", reason: `${envName} is production: set "production": true on this change to apply it there` };
    const base = `/environments/${envKey}/experiments/${e.id}`;
    if (change.action === "start") {
      if (e.status === "running") return { change, status: "skip", reason: "already running" };
      if (e.status === "completed") return { change, status: "refuse", reason: "already completed" };
      return { change, status: "apply", reason: `start “${e.name}”`, request: { method: "POST", path: `${base}/start/` } };
    }
    if (change.action === "pause") {
      if (e.status !== "running") return { change, status: "skip", reason: `not running (${e.status})` };
      return { change, status: "apply", reason: `pause “${e.name}”`, request: { method: "POST", path: `${base}/pause/` } };
    }
    if (e.status === "completed") return { change, status: "skip", reason: "already completed" };
    const decision = change.decision ?? "control";
    let body: Record<string, unknown> = { rollout_decision: decision };
    if (decision === "variant") {
      const f = features.find((x) => x.id === (typeof e.feature === "number" ? e.feature : e.feature.id));
      const opt = f?.multivariate_options.find((o) => o.key === change.variant);
      if (!opt) return { change, status: "refuse", reason: `"${change.variant}" isn't a variant key of this experiment's flag` };
      body = { rollout_decision: "variant", rollout_variant: opt.id };
    }
    return { change, status: "apply", reason: `complete “${e.name}” → ${decision === "variant" ? change.variant : decision}`, request: { method: "POST", path: `${base}/complete/`, body } };
  });
}

/** Adds a change to a plan (replacing one with the same id). */
export function proposeChange(plan: Plan | null, change: PlannedChange): Plan {
  const base = plan ?? { changes: [] };
  return { ...base, changes: [...base.changes.filter((c) => c.id !== change.id), change] };
}
