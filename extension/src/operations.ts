// The actions Petri can take. Buttons in the UI and the copilot's tools call
// the same functions, so a human approval guards every write either way.

import * as vscode from "vscode";
import { featureOf, type Experiment, type ExpectedDirection, type Feature, type Metric, type PlannedRequest } from "./api";
import type { Actor, Approvals } from "./approval";
import { launchAudience, launchBlockers, phantomVariants, recommend, srmCheck, summarise, describeDecision, fmtLift, pct } from "./insights";
import type { Store } from "./store";
import { decisionRecord, stopProgress } from "./treatment";

export class Declined extends Error {
  constructor(what: string) { super(`The user declined: ${what}`); }
}

export class Operations {
  constructor(private readonly store: Store, private readonly approvals: Approvals) {}

  private get env() { return this.store.requireSelection().environment; }
  private get project() { return this.store.requireSelection().project; }
  private get client() { return this.store.requireClient(); }

  private async write<T>(actor: Actor, title: string, request: PlannedRequest, extra: { why?: string; warning?: string; approveLabel?: string } = {}): Promise<T> {
    // Production guard: say so in the title and the warning, every time.
    if (/prod/i.test(this.env.name)) {
      title = `[${this.env.name.toUpperCase()}] ${title}`;
      extra = { ...extra, warning: [`This changes the ${this.env.name} environment: real users are affected.`, extra.warning].filter(Boolean).join(" ") };
    }
    const ok = await this.approvals.approveRequest({ actor, title, request, ...extra });
    if (!ok) throw new Declined(title);
    const result = await this.client.send<T>(request);
    void this.store.refresh();
    return result;
  }

  experiment(idOrName: number | string): Experiment {
    const e = this.store.snapshot.experiments.find((x) => x.id === idOrName || x.name === idOrName || this.featureOf(x)?.name === idOrName);
    if (!e) throw new Error(`No experiment "${idOrName}" in ${this.env.name}.`);
    return e;
  }

  featureOf(e: Experiment): Feature | undefined {
    return this.store.snapshot.features.find((f) => f.id === featureOf(e));
  }

  feature(name: string): Feature {
    const f = this.store.snapshot.features.find((x) => x.name === name);
    if (!f) throw new Error(`No flag named "${name}" in project ${this.project.name}.`);
    return f;
  }

  // ---- setup

  async createFlag(actor: Actor, f: { name: string; description?: string; control: string; variants: { key: string; value: string }[] }, why?: string): Promise<Feature> {
    if (this.store.snapshot.features.some((x) => x.name === f.name)) throw new Error(`Flag "${f.name}" already exists.`);
    const created = await this.write<Feature>(actor, `Create multivariate flag “${f.name}” in ${this.project.name}`, this.client.plan.createFeature(this.project.id, f), { why });
    await this.store.refresh();
    return created;
  }

  async createMetric(actor: Actor, m: { name: string; event: string; aggregation: Metric["aggregation"]; direction: Metric["direction"]; description?: string }, why?: string): Promise<Metric> {
    const existing = this.store.snapshot.metrics.find((x) => x.definition.event === m.event && x.aggregation === m.aggregation);
    if (existing) return existing;
    const created = await this.write<Metric>(actor, `Create metric “${m.name}” (counts event "${m.event}")`, this.client.plan.createMetric(this.env.api_key, { ...m, description: m.description ?? "" }), { why });
    await this.store.refresh();
    return created;
  }

  async enableWarehouse(actor: Actor): Promise<void> {
    await this.write(actor, `Store experiment events in the Flagsmith database for ${this.env.name}`, this.client.plan.enableWarehouse(this.env.api_key), {
      why: "Without a warehouse connection, Flagsmith rejects SDK events and experiments never get results. The built-in Postgres store is fine for self-hosted evaluation.",
    });
  }

  async fixVariantKeys(actor: Actor, featureName: string): Promise<void> {
    const feature = this.feature(featureName);
    for (const opt of feature.multivariate_options.filter((o) => !o.key)) {
      const suggested = slug(String(opt.string_value ?? opt.integer_value ?? opt.boolean_value ?? `variant_${opt.id}`));
      const key = await vscode.window.showInputBox({ title: `Key for variant ${JSON.stringify(opt.string_value)}`, value: suggested, validateInput: (v) => /^[a-z0-9_]+$/.test(v) ? undefined : "lowercase letters, digits and _ only" });
      if (!key) return;
      await this.write(actor, `Set key “${key}” on a variant of ${feature.name}`, this.client.plan.setVariantKey(this.project.id, feature.id, opt, key));
    }
  }

  async createExperiment(actor: Actor, e: { flag: string; name: string; hypothesis: string; metrics: { event: string; expected_direction: ExpectedDirection }[]; split?: Record<string, number>; rollout_percentage?: number }, why?: string): Promise<Experiment> {
    const feature = this.feature(e.flag);
    if (feature.type !== "MULTIVARIATE") throw new Error(`"${e.flag}" isn't a multivariate flag; experiments need variants.`);
    const state = this.store.snapshot.states.get(feature.id);
    const metrics = e.metrics.map((m) => {
      const metric = this.store.snapshot.metrics.find((x) => x.definition.event === m.event);
      if (!metric) throw new Error(`No metric counts event "${m.event}". Create it first.`);
      return { metric: metric.id, expected_direction: m.expected_direction };
    });
    const arms = feature.multivariate_options.length + 1;
    const even = Math.floor((100 / arms) * 100) / 100;
    const variants = feature.multivariate_options.map((o) => ({ multivariate_feature_option: o.id, percentage_allocation: e.split?.[o.key ?? ""] ?? even }));
    const control = state?.feature_state_value ?? feature.initial_value ?? "";
    const request = this.client.plan.createExperiment(this.env.api_key, {
      feature: feature.id,
      name: e.name,
      hypothesis: e.hypothesis,
      metrics,
      rollout: {
        enabled: true,
        rollout_percentage: e.rollout_percentage ?? 100,
        feature_state_value: { type: typeof control === "number" ? "integer" : typeof control === "boolean" ? "boolean" : "string", value: String(control) },
        multivariate_feature_state_values: variants,
      },
    });
    const created = await this.write<Experiment>(actor, `Create experiment “${e.name}” on ${feature.name}`, request, { why });
    await this.store.refresh();
    return created;
  }

  // ---- lifecycle

  async start(actor: Actor, id: number, why?: string) {
    const e = this.experiment(id);
    // Launch gate: run the rules as if it were already running, before anyone is enrolled.
    const files = (await this.store.workspaceFiles?.().catch(() => [])) ?? [];
    const blockers = launchBlockers(files, this.store.snapshot, id);
    const audience = launchAudience(files, this.store.snapshot, id, this.store.segmentOverrides?.get(this.featureOf(e)?.id ?? -1) ?? 0);
    const warnings = [
      this.store.snapshot.warehouseEnabled === false ? "This environment has no warehouse connection, so no events will be recorded." : "",
      ...audience,
      blockers.length ? `Starting now would measure this experiment wrongly: ${blockers.slice(0, 4).map((b) => `${b.file}:${b.line + 1} ${b.code} (${b.message.split(". ")[0]})`).join("; ")}${blockers.length > 4 ? `; and ${blockers.length - 4} more` : ""}. Fix these first; they're in the Problems panel.` : "",
    ].filter(Boolean);
    const started = await this.write<Experiment>(actor, `Start experiment “${e.name}” — real users will see variants`, this.client.plan.start(this.env.api_key, id), { why, warning: warnings.join(" ") || undefined, approveLabel: blockers.length ? "Start anyway" : "Start experiment" });
    // Record what it serves from now on (petri.lock.json), so later changes are caught (PETRI013).
    await this.store.refresh();
    await this.store.writeLock?.([id]).catch(() => undefined);
    return started;
  }

  async pause(actor: Actor, id: number, why?: string) {
    const e = this.experiment(id);
    return this.write<Experiment>(actor, `Pause experiment “${e.name}”`, this.client.plan.pause(this.env.api_key, id), { why });
  }

  /** Asks Flagsmith to recompute. No approval: it changes nothing users see. */
  async refreshResults(id: number): Promise<string> {
    try {
      await this.client.send(this.client.plan.refreshExposures(this.env.api_key, id)).catch(() => undefined);
      await this.client.send(this.client.plan.refreshResults(this.env.api_key, id));
    } catch (err) {
      const msg = (err as Error).message;
      if (/recently/i.test(msg)) return "Flagsmith recomputed results less than 5 minutes ago; showing the latest.";
      throw err;
    }
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      const r = await this.client.results(this.env.api_key, id);
      if (r?.as_of && r.refresh_requested_at && r.as_of >= r.refresh_requested_at) break;
    }
    await this.store.refresh();
    return "Results recomputed.";
  }

  /** Everything needed to judge an experiment, in one plain-text report. */
  report(id: number): { text: string; recommendation: ReturnType<typeof recommend> | null } {
    const e = this.experiment(id);
    const feature = this.featureOf(e);
    const results = this.store.snapshot.results.get(e.id);
    const lines = [`Experiment #${e.id} “${e.name}” on flag ${feature?.name} — status ${e.status}${e.status === "completed" ? ` (${describeDecision(e, feature)})` : ""}`, `Hypothesis: ${e.hypothesis}`];
    if (!results || !feature) return { text: [...lines, "No results computed yet."].join("\n"), recommendation: null };
    const summaries = summarise(results, e, this.store.snapshot.metrics);
    for (const s of summaries) {
      lines.push(`Metric ${s.name} (event "${s.event}", ${s.aggregation}, expected ${s.expected}):`);
      for (const a of s.arms) lines.push(`  ${a.key}: n=${a.n}, mean=${a.mean.toFixed(4)}${a.inference ? `, lift ${fmtLift(a.inference.lift)}, 95% CI [${fmtLift(a.inference.ci_low)}, ${fmtLift(a.inference.ci_high)}], chance to win ${pct(a.inference.chance_to_win)}, expected loss ${((a.expectedLoss ?? 0) * 100).toFixed(2)}%` : a.key === "control" ? "" : ", not enough data"}`);
    }
    const srm = srmCheck(results, e, feature);
    lines.push(`Sample ratio mismatch p-value: ${srm.p === null ? "not computed (fewer than 100 exposures)" : `${srm.p.toFixed(4)}${srm.source === "petri" ? " (Petri's chi-square against the configured split; Flagsmith reported none, see Flagsmith#9128)" : " (Flagsmith)"}`}`);
    const phantoms = phantomVariants(results, feature);
    if (phantoms.length) lines.push(`PHANTOM ARMS (not real variant keys): ${phantoms.join(", ")}`);
    const rec = recommend(summaries, srm.p, phantoms);
    const n = summaries[0]?.arms.reduce((s, a) => s + a.n, 0) ?? 0;
    const stop = stopProgress(this.store.lock?.experiments.find((x) => x.id === id), n);
    if (stop) lines.push(`Pre-registered stop: ${stop.text}.`);
    for (const a of this.store.watchAlerts?.get(id) ?? []) lines.push(`MEASUREMENT BROKE (Petri Watch): ${a.message}${a.commit ? ` Likely cause: commit ${a.commit.sha} "${a.commit.subject}" touching ${a.commit.files.join(", ")}.` : ""} Results after that point are incomplete for that arm; say so before any decision.`);
    const drift = this.store.lockDrift?.get(id);
    if (drift?.length) lines.push(`TREATMENT CHANGED while running (PETRI013): ${drift.join("; ")}. The results mix two treatments; say so before any decision.`);
    if (stop && !stop.reached && rec.verdict === "ship") lines.push("The planned stop isn't reached, so this verdict is provisional: report it, but don't complete the experiment yet.");
    lines.push(`Petri decision rule → ${rec.verdict}${rec.variantKey ? ` ${rec.variantKey}` : ""}. ${rec.reasons.join(" ")}`);
    return { text: lines.join("\n"), recommendation: rec };
  }

  async complete(actor: Actor, id: number, decision: "control" | "variant" | "disable", variantKey?: string, why?: string): Promise<Experiment> {
    const e = this.experiment(id);
    const feature = this.featureOf(e);
    if (!feature) throw new Error("Experiment flag not found.");
    let variantId: number | undefined;
    if (decision === "variant") {
      const opt = feature.multivariate_options.find((o) => o.key === variantKey);
      if (!opt) throw new Error(`"${variantKey}" isn't a variant key of ${feature.name}. Keys: ${feature.multivariate_options.map((o) => o.key).join(", ")}`);
      variantId = opt.id;
    }
    const { recommendation } = this.report(id);
    const disagrees = recommendation && !(
      (decision === "variant" && recommendation.verdict === "ship" && recommendation.variantKey === variantKey) ||
      (decision === "control" && (recommendation.verdict === "keep_control" || recommendation.verdict === "keep_running"))
    );
    const outcome = decision === "variant" ? `serve “${variantKey}” to everyone` : decision === "control" ? "keep serving control" : "turn the flag off";
    // Pre-registered stop: deciding before it is allowed, but never silently.
    const results = this.store.snapshot.results.get(id);
    const n = results ? (summarise(results, e, this.store.snapshot.metrics)[0]?.arms.reduce((s, a) => s + a.n, 0) ?? 0) : 0;
    const stop = stopProgress(this.store.lock?.experiments.find((x) => x.id === id), n);
    const early = stop && !stop.reached ? `Deciding before the pre-registered stop (${stop.text}). Results that look decisive early are often noise; this will be recorded as an early decision.` : undefined;
    // Capture the evidence now: after completion the results describe a finished experiment.
    const record = feature ? { ...decisionRecord(e, feature, this.store.snapshot.metrics, this.store.snapshot.results.get(id) ?? null, decision, variantKey), ...(early ? { early: stop!.text } : {}) } : null;
    const done = await this.write<Experiment>(actor, `Complete “${e.name}” and ${outcome}`, this.client.plan.complete(this.env.api_key, id, decision, variantId), {
      why,
      warning: [disagrees
        ? `This goes against Petri's decision rule (${recommendation!.verdict}${recommendation!.variantKey ? ` ${recommendation!.variantKey}` : ""}): ${recommendation!.reasons.join(" ")}`
        : !recommendation && decision === "variant" ? "This experiment has no results yet, so no data supports shipping a variant." : "", early ?? ""].filter(Boolean).join(" ") || undefined,
      approveLabel: early ? "Complete early" : decision === "variant" ? `Ship ${variantKey}` : "Complete",
    });
    await this.store.unlock?.(id).catch(() => undefined);
    if (record) await this.store.recordDecision?.(record).catch(() => undefined);
    return done;
  }
}

export function slug(s: string): string {
  return s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "variant";
}
