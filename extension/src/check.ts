// The headless engine behind `petri-check` and the Petri MCP server: walk a
// repo, load live Flagsmith data when there are credentials, run the same
// rules as the extension, and report experiments with Petri's verdict.
import { readFileSync, readdirSync, statSync, existsSync, writeFileSync } from "node:fs";
import { join, relative, resolve, extname, dirname } from "node:path";
import { FlagsmithClient, normaliseApiUrl, type Experiment, type ResultsPayload } from "./api.ts";
import { scan, fileFacts } from "./scanner.ts";
import { parseEnvFile } from "./envfile.ts";
import { analyse, summarise, recommend, phantomVariants, srmCheck, requiredPerArm, noEventSdk, type Finding, type Snapshot } from "./insights.ts";
import { codeDrift, definitionDrift, lockEntry, lockEventChecks, newLock, stopProgress, TREATMENT_CODE, type TreatmentLock } from "./treatment.ts";
import { watch, blame, armsAndSplit, afterCompletion, type CommitRef, type WatchAlert } from "./watch.ts";
import { healthChecks, sequentialTest, type HealthCheck, type SequentialResult } from "./health.ts";
import { sdkFindings } from "./sdk.ts";
import { planSteps, type Plan, type Step } from "./plan.ts";
import { execFileSync } from "node:child_process";

const EXTENSIONS = new Set([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".py", ".go", ".rb", ".java", ".kt", ".swift", ".dart", ".php", ".cs", ".rs", ".vue", ".svelte"]);
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "out", ".git", "vendor", "coverage", ".next", "__pycache__", "venv", ".venv"]);
export const OFFLINE_CODES = new Set(["PETRI007", "PETRI008", "PETRI012", "PETRI013", "PETRI014", "PETRI015", "PETRI016", "PETRI017", "PETRI018", "PETRI019", "PETRI020"]);
export const LOCK_FILE = "petri.lock.json";

export function readLock(root: string): TreatmentLock | null {
  const p = join(root, LOCK_FILE);
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
}
const rel = (root: string, path: string) => relative(root, path).split("\\").join("/");
export const RANK = { error: 3, warning: 2, info: 1, hint: 0 } as const;

export interface CheckOptions {
  /** `lock` only: pre-register when to decide (ISO time and/or sample size). */
  stop?: { at?: string; n?: number };
  /** `lock` only: minimum effect to detect (relative, e.g. 0.2); sets the planned stop's sample size. */
  mde?: number;
  root: string;
  apiUrl?: string;
  environment?: string;
  selfHosted?: boolean;
  /** Extra variables (e.g. GitHub Action inputs); process.env and flagsmith.env fill the rest. */
  env?: Record<string, string | undefined>;
}

export interface Connection {
  root: string;
  apiUrl: string;
  envKey?: string;
  credential?: string;
  binding: { apiUrl?: string; environment?: string };
}

export const isCloud = (url: string) => /(^|\.)flagsmith\.com$/.test(new URL(normaliseApiUrl(url)).hostname);

/** Where to connect, from flags, the environment, flagsmith.env and flagsmith.json, in that order. */
export function resolveConnection(o: CheckOptions): Connection {
  const root = resolve(o.root);
  const binding = existsSync(join(root, "flagsmith.json")) ? JSON.parse(readFileSync(join(root, "flagsmith.json"), "utf8")) : {};
  const file: Record<string, string> = existsSync(join(root, "flagsmith.env")) ? parseEnvFile(readFileSync(join(root, "flagsmith.env"), "utf8")) : {};
  const env = (name: string) => o.env?.[name] ?? process.env[name] ?? file[name];
  const apiUrl = o.apiUrl ?? env("FLAGSMITH_API_URL") ?? binding.apiUrl ?? "https://api.flagsmith.com";
  const envKey = o.environment ?? env("FLAGSMITH_ENVIRONMENT") ?? binding.environment;
  const host = new URL(normaliseApiUrl(apiUrl)).host;
  const credential = env("FLAGSMITH_API_KEY") || env(`FLAGSMITH_API_KEY_${host.replace(/-/g, "--").replace(/[.:]/g, "_")}`) || undefined;
  return { root, apiUrl, envKey, credential, binding };
}

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name) || name.startsWith(".") && name !== ".") continue;
    const path = join(dir, name);
    const st = statSync(path, { throwIfNoEntry: false });
    if (!st) continue;
    if (st.isDirectory()) yield* walk(path);
    else if (EXTENSIONS.has(extname(name)) && st.size < 1_000_000) yield path;
  }
}

async function liveSnapshot(c: Connection, trackedEvents: Set<string>): Promise<Snapshot> {
  const client = new FlagsmithClient(c.apiUrl, c.credential!);
  let projectId: number | undefined;
  for (const p of await client.projects()) {
    if ((await client.environments(p.id)).some((e) => e.api_key === c.envKey)) { projectId = p.id; break; }
  }
  if (projectId === undefined) throw new Error(`Environment ${c.envKey} not found with this credential at ${client.apiUrl}`);
  const envKey = c.envKey!;
  const [features, states, experiments, metrics, warehouse] = await Promise.all([
    client.features(projectId),
    client.featureStates(envKey),
    client.experiments(envKey).catch(() => []),
    client.metrics(envKey).catch(() => []),
    client.warehouse(envKey).catch(() => undefined),
  ]);
  const detailed = await Promise.all(experiments.map((e) => client.experiment(envKey, e.id).catch(() => e)));
  const results = new Map<number, ResultsPayload | null>();
  const asOf = new Map<number, string | null>();
  await Promise.all(detailed.filter((e) => e.started_at).map(async (e) => {
    const r = await client.results(envKey, e.id).catch(() => null);
    results.set(e.id, r?.payload ?? null);
    asOf.set(e.id, r?.as_of ?? null);
  }));
  return {
    features: features.filter((f) => !f.is_archived),
    states: new Map(states.filter((s) => s.identity === null && s.feature_segment === null).map((s) => [s.feature, s])),
    experiments: detailed,
    metrics,
    results,
    warehouseEnabled: warehouse === undefined ? null : !!warehouse,
    trackedEvents,
    selfHosted: !isCloud(client.apiUrl),
    asOf,
  };
}

/** Recent commits in the repo holding `root`, with paths relative to `root` (empty outside git). */
export function recentCommits(root: string, hours = 72): CommitRef[] {
  try {
    const prefix = execFileSync("git", ["-C", root, "rev-parse", "--show-prefix"], { encoding: "utf8" }).trim();
    const log = execFileSync("git", ["-C", root, "log", `--since=${hours} hours ago`, "--format=%x1e%H%x09%cI%x09%s", "--name-only"], { encoding: "utf8" });
    return log.split("\x1e").filter((b) => b.trim()).map((b) => {
      const [head, ...files] = b.trim().split("\n");
      const [sha, at, subject] = head.split("\t");
      return { sha: sha.slice(0, 7), at, subject, files: files.filter(Boolean).map((f) => (prefix && f.startsWith(prefix) ? f.slice(prefix.length) : f)) };
    });
  } catch { return []; }
}

export interface CheckReport {
  root: string;
  online: boolean;
  files: number;
  counts: Record<"error" | "warning" | "info" | "hint", number>;
  findings: (Finding & { file: string })[];
  snapshot: Snapshot;
}

export async function runCheck(o: CheckOptions): Promise<CheckReport> {
  const c = resolveConnection(o);
  const files = [...walk(c.root)].map((path) => ({ path, text: readFileSync(path, "utf8") }));
  const trackedEvents = new Set(files.flatMap((f) => scan(f.text).filter((r) => r.kind === "event").map((r) => r.name)));
  const online = Boolean(c.credential && c.envKey);
  const snapshot: Snapshot = online
    ? await liveSnapshot(c, trackedEvents)
    : { features: [], states: new Map(), experiments: [], metrics: [], results: new Map(), warehouseEnabled: null, trackedEvents };
  const findings: (Finding & { file: string })[] = [];
  const lock = readLock(c.root);
  const running = online ? new Set(snapshot.experiments.filter((e) => e.status === "running" || e.status === "paused").map((e) => e.id)) : undefined;
  if (lock) {
    for (const f of files) for (const d of codeDrift(lock, rel(c.root, f.path), f.text, running)) findings.push({ ...d, file: relative(process.cwd(), f.path) });
    // Offline only: online, the live metrics run the same rules (PETRI002/003) already.
    if (!online) for (const d of lockEventChecks(lock, files.map((f) => ({ path: rel(c.root, f.path), text: f.text })))) findings.push({ ...d, file: relative(process.cwd(), join(c.root, d.file)) });
    if (online) for (const l of lock.experiments) {
      const e = snapshot.experiments.find((x) => x.id === l.id);
      const feature = e && snapshot.features.find((x) => x.id === (typeof e.feature === "number" ? e.feature : e.feature.id));
      if (!e || !feature || !running!.has(e.id)) continue;
      const changes = definitionDrift(l, e, feature, snapshot.metrics);
      if (changes.length) findings.push({ code: TREATMENT_CODE, severity: "error", line: 0, start: 0, end: 0, file: relative(process.cwd(), join(c.root, LOCK_FILE)),
        message: `Running experiment "${l.name}" changed in Flagsmith since it was locked: ${changes.join("; ")}. Users before and after saw different treatments, so the results mix them.` });
    }
  }
  for (const f of files) {
    const refs = scan(f.text);
    const facts = fileFacts(f.text);
    if (!refs.length && facts.initLine === null) continue;
    // Offline, a file counts as self-hosted if told so, if flagsmith.json says so,
    // or if the SDK is initialised with a literal API URL that isn't Flagsmith Cloud.
    const selfHosted = online ? snapshot.selfHosted : Boolean(o.selfHosted || (c.binding.apiUrl && !isCloud(c.binding.apiUrl)) || (facts.initApiUrl && /^https?:\/\//.test(facts.initApiUrl) && !isCloud(facts.initApiUrl)));
    for (const finding of [...analyse(refs, facts, { ...snapshot, selfHosted }), ...noEventSdk(f.path, refs, snapshot)]) {
      if (!online && !OFFLINE_CODES.has(finding.code)) continue;
      findings.push({ ...finding, file: relative(process.cwd(), f.path) });
    }
  }
  // PETRI016: SDK versions, for every package.json next to code that uses the experiment API.
  const usesExperiments = files.some((f) => scan(f.text).some((r) => r.kind === "experiment" || r.kind === "event" || r.kind === "exposure"));
  for (const dir of new Set([c.root, ...files.map((f) => dirname(f.path))])) {
    const pj = join(dir, "package.json");
    if (!existsSync(pj)) continue;
    const installed: Record<string, string | undefined> = {};
    for (const pkg of ["@flagsmith/nodejs", "@flagsmith/flagsmith", "flagsmith", "flagsmith-nodejs"]) {
      const ip = join(dir, "node_modules", ...pkg.split("/"), "package.json");
      if (existsSync(ip)) { try { installed[pkg] = JSON.parse(readFileSync(ip, "utf8")).version; } catch { /* ignore */ } }
    }
    for (const d of sdkFindings(readFileSync(pj, "utf8"), installed, usesExperiments)) findings.push({ ...d, file: relative(process.cwd(), pj) });
  }
  findings.sort((a, b) => RANK[b.severity] - RANK[a.severity] || a.file.localeCompare(b.file) || a.line - b.line);
  const counts = { error: 0, warning: 0, info: 0, hint: 0 };
  for (const f of findings) counts[f.severity]++;
  return { root: c.root, online, files: files.length, counts, findings, snapshot };
}

export interface ExperimentStatus {
  id: number;
  name: string;
  flag: string;
  status: string;
  hypothesis: string;
  verdict: string;
  variantKey: string | null;
  /** The multivariate option id to pass as rollout_variant when completing with the recommended variant. */
  variantId: number | null;
  /** What changed since petri.lock.json recorded the experiment (empty if nothing, or no lock). */
  treatmentChanges: string[];
  /** Progress towards a pre-registered stop in petri.lock.json, if any. */
  stop: { reached: boolean; text: string } | null;
  /** Petri Watch: measurement breaks in the hourly timelines, with the commit that likely caused each. */
  alerts: WatchAlert[];
  /** The health scorecard: pass / warn / fail per check. */
  health: HealthCheck[];
  /** Peek-safe (sequential) test per variant: always-valid p-values from the hourly timelines. */
  sequential: SequentialResult[];
  reasons: string[];
  srm: { p: number | null; source: string | null };
  metrics: { name: string; expected: string; arms: { key: string; n: number; mean: number; lift: number | null; ciLow: number | null; ciHigh: number | null; chanceToWin: number | null; expectedLoss: number | null }[] }[];
}

/** Every experiment in the environment with its results and Petri's verdict. Needs a credential and an environment. */
export async function experimentStatus(o: CheckOptions): Promise<ExperimentStatus[]> {
  const c = resolveConnection(o);
  if (!c.credential || !c.envKey) throw new Error("Needs a Flagsmith API key (FLAGSMITH_API_KEY, FLAGSMITH_API_KEY_<host> or flagsmith.env) and an environment (flagsmith.json or the environment argument).");
  const snap = await liveSnapshot(c, new Set());
  const lock = readLock(c.root);
  const files = [...walk(c.root)].map((path) => ({ path: rel(c.root, path), text: readFileSync(path, "utf8") }));
  const commits = recentCommits(c.root);
  return snap.experiments.map((e: Experiment) => statusOf(e)).map((st) => {
    const e = snap.experiments.find((x) => x.id === st.id)!;
    const feature = snap.features.find((f) => f.id === (typeof e.feature === "number" ? e.feature : e.feature.id));
    const results = snap.results.get(e.id) ?? null;
    st.sequential = feature && results ? sequentialTest(results, armsAndSplit(e, feature).arms) : [];
    st.health = !feature || !results || e.status === "completed" ? [] : healthChecks({
      results, arms: armsAndSplit(e, feature).arms, srm: st.srm, phantoms: phantomVariants(results, feature),
      keysMissing: feature.multivariate_options.filter((o) => !o.key).length, warehouse: snap.warehouseEnabled,
      alerts: st.alerts, treatmentChanges: st.treatmentChanges, locked: !!lock?.experiments.some((x) => x.id === e.id), asOf: snap.asOf?.get(e.id) ?? null,
    });
    return st;
  });
  function statusOf(e: Experiment): ExperimentStatus {
    const feature = snap.features.find((f) => f.id === (typeof e.feature === "number" ? e.feature : e.feature.id));
    const results = snap.results.get(e.id) ?? null;
    const summaries = results ? summarise(results, e, snap.metrics) : [];
    const srm = results && feature ? srmCheck(results, e, feature) : { p: null, source: null };
    const rec = results && feature ? recommend(summaries, srm.p, phantomVariants(results, feature)) : { verdict: e.started_at ? "keep_running" : "not_started", variantKey: null, reasons: [results ? "" : "No results computed yet."].filter(Boolean) };
    return {
      id: e.id, name: e.name, flag: feature?.name ?? "?", status: e.status, hypothesis: e.hypothesis,
      verdict: e.status === "completed" ? "completed" : rec.verdict, variantKey: rec.variantKey,
      variantId: feature?.multivariate_options.find((m) => m.key === rec.variantKey)?.id ?? null, reasons: rec.reasons, srm, health: [], sequential: [],
      alerts: (() => {
        if (!results || !feature) return [];
        if (e.status === "completed") {
          if (!e.ended_at) return [];
          const kept = e.rollout_decision === "variant" ? feature.multivariate_options.find((o) => o.id === e.rollout_variant)?.key ?? null : e.rollout_decision === "control" ? "control" : null;
          return afterCompletion(results, e.ended_at, kept, armsAndSplit(e, feature).arms, snap.asOf?.get(e.id) ?? null);
        }
        const { arms, split } = armsAndSplit(e, feature);
        const names = Object.fromEntries(snap.metrics.map((m) => [m.id, m.name]));
        const relevant = files.filter((f) => scan(f.text).some((r) => r.name === feature.name || r.kind === "event") || fileFacts(f.text).initLine !== null).map((f) => f.path);
        return watch(results, arms, split, { asOf: snap.asOf?.get(e.id) ?? null, metricNames: names }).map((a) => ({ ...a, commit: blame(a, commits, relevant) }));
      })(),
      stop: stopProgress(lock?.experiments.find((x) => x.id === e.id), summaries[0]?.arms.reduce((n, a) => n + a.n, 0) ?? 0, new Date(), recentRate(results)),
      treatmentChanges: (() => {
        const l = lock?.experiments.find((x) => x.id === e.id);
        if (!l || !feature || e.status === "completed") return [];
        const code = files.flatMap((f) => codeDrift({ ...lock!, experiments: [l] }, f.path, f.text).filter((d) => d.severity === "error").map(() => `code in ${f.path} changed`));
        return [...definitionDrift(l, e, feature, snap.metrics), ...code];
      })(),
      metrics: summaries.map((s) => ({ name: s.name, expected: s.expected, arms: s.arms.map((a) => ({
        key: a.key, n: a.n, mean: a.mean,
        lift: a.inference?.lift ?? null, ciLow: a.inference?.ci_low ?? null, ciHigh: a.inference?.ci_high ?? null,
        chanceToWin: a.inference?.chance_to_win ?? null, expectedLoss: a.expectedLoss,
      })) })),
    };
  }
}

/** Records every running experiment's treatment in petri.lock.json (needs live access). */
export async function writeLockFor(o: CheckOptions): Promise<TreatmentLock> {
  const c = resolveConnection(o);
  if (!c.credential || !c.envKey) throw new Error("Needs a Flagsmith API key and an environment to read the running experiments.");
  const snap = await liveSnapshot(c, new Set());
  const files = [...walk(c.root)].map((path) => ({ path: rel(c.root, path), text: readFileSync(path, "utf8") }));
  const entries = snap.experiments.filter((e) => e.status === "running" || e.status === "paused").flatMap((e) => {
    const f = snap.features.find((x) => x.id === (typeof e.feature === "number" ? e.feature : e.feature.id));
    if (!f) return [];
    const previous = readLock(c.root)?.experiments.find((x) => x.id === e.id)?.plannedStop;
    let stop: { at?: string; n?: number; mde?: number } | undefined = o.stop && (o.stop.at || o.stop.n) ? { ...o.stop } : previous;
    if (o.mde) {
      // Power from the experiment's own control rate on the primary metric.
      const res = snap.results.get(e.id);
      const control = res ? summarise(res, e, snap.metrics)[0]?.arms.find((a) => a.key === "control") : undefined;
      if (!control || control.n < 50 || control.mean <= 0) throw new Error(`Experiment #${e.id} has no control baseline yet; pass --stop-n instead of --mde.`);
      const variants = f.multivariate_options.length;
      stop = { ...(stop ?? {}), n: requiredPerArm(control.mean, o.mde, variants) * (variants + 1), mde: o.mde };
    }
    return [{ ...lockEntry(e, f, snap.metrics, files), ...(stop ? { plannedStop: stop } : {}) }];
  });
  const lock = { ...newLock(c.envKey, entries), decisions: readLock(c.root)?.decisions ?? [] };
  writeFileSync(join(c.root, LOCK_FILE), JSON.stringify(lock, null, 2) + "\n");
  return lock;
}

/** Asks Flagsmith to recompute running experiments' exposures and results (changes nothing users see). */
export async function refreshRunning(o: CheckOptions): Promise<void> {
  const c = resolveConnection(o);
  if (!c.credential || !c.envKey) return;
  const client = new FlagsmithClient(c.apiUrl, c.credential);
  const list = await client.experiments(c.envKey);
  for (const e of list.filter((x) => x.status === "running" || x.status === "paused")) {
    await client.send(client.plan.refreshExposures(c.envKey, e.id)).catch(() => undefined);
    await client.send(client.plan.refreshResults(c.envKey, e.id)).catch(() => undefined);
  }
  await new Promise((r) => setTimeout(r, 15_000));
}

/** New users per hour over the last 3 complete hours of the exposure timeline. */
export function recentRate(results: ResultsPayload | null): number | undefined {
  const pts = results?.exposures_timeseries?.points ?? [];
  const last = pts.slice(-4, -1);
  if (!last.length) return undefined;
  return last.reduce((s, p) => s + Object.values(p.new_identities).reduce((a, b) => a + b, 0), 0) / last.length;
}

const pc = (x: number | null, d = 1) => (x === null ? "—" : `${(x * 100).toFixed(d)}%`);
const sg = (x: number | null) => (x === null ? "—" : `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(1)}%`);

/** A Markdown decision record for one experiment: what was planned, what happened, what the rule says. */
export async function experimentReport(o: CheckOptions, id?: number): Promise<string> {
  const list = await experimentStatus(o);
  const e = id ? list.find((x) => x.id === id) : list.find((x) => x.status === "running") ?? list[0];
  if (!e) throw new Error(id ? `No experiment #${id} in this environment.` : "No experiments in this environment.");
  const lock = readLock(resolveConnection(o).root);
  const locked = lock?.experiments.find((x) => x.id === e.id);
  const decided = lock?.decisions?.find((x) => x.id === e.id);
  const md: string[] = [];
  md.push(`## ${e.name}`, "", `\`${e.flag}\` · experiment #${e.id} · **${e.status}**`, "", `> ${e.hypothesis || "(no hypothesis)"}`, "");
  if (locked) {
    md.push("### Pre-registered (petri.lock.json)", "");
    md.push(`- Variants: ${Object.entries(locked.variants).map(([k, v]) => `\`${k}\` ${JSON.stringify(v)}`).join(" · ")}`);
    md.push(`- Split: ${Object.entries(locked.split).map(([k, v]) => `${k} ${v}%`).join(" / ") || "—"}`);
    md.push(`- Metrics: ${locked.metrics.join("; ")}`);
    if (locked.plannedStop) md.push(`- Planned stop: ${[locked.plannedStop.at && new Date(locked.plannedStop.at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }), locked.plannedStop.n && `${locked.plannedStop.n.toLocaleString("en-US")} users${locked.plannedStop.mde ? ` (sized for ${sg(locked.plannedStop.mde)})` : ""}`].filter(Boolean).join(", ")}`);
    md.push(`- Code serving it: ${locked.code.map((c) => `\`${c.file}:${c.fn}()\``).join(", ") || "—"}`, "");
  }
  for (const m of e.metrics) {
    md.push(`### ${m.name} (${m.expected.replace("_", " ")})`, "", "| arm | users | rate / mean | lift | 95% interval | chance to beat control | expected loss |", "|---|---:|---:|---:|---|---:|---:|");
    for (const a of m.arms) md.push(`| ${a.key} | ${a.n.toLocaleString("en-US")} | ${a.mean < 1 ? pc(a.mean) : a.mean.toFixed(2)} | ${sg(a.lift)} | ${a.ciLow === null ? "—" : `${sg(a.ciLow)} … ${sg(a.ciHigh)}`} | ${a.chanceToWin === null ? "baseline" : pc(a.chanceToWin, 0)} | ${pc(a.expectedLoss, 2)} |`);
    md.push("");
  }
  md.push("### Health", "", "| | check | detail |", "|:---:|---|---|");
  const icon = { pass: "✓", warn: "⚠", fail: "✖", "n/a": "·" } as const;
  for (const c of e.health) md.push(`| ${icon[c.status]} | ${c.label} | ${c.detail} |`);
  for (const a of e.alerts) if (a.commit) md.push(`| | ↳ likely cause | \`${a.commit.sha}\` "${a.commit.subject}" |`);
  if (e.stop) md.push(`| ${e.stop.reached ? "✓" : "⏱"} | Planned stop | ${e.stop.text} |`);
  if (e.sequential.length) md.push("", `Peek-safe sequential test (mixture SPRT, valid at any look): ${e.sequential.map((s) => `${s.arm} ${s.better ? "better" : "not better"}, always-valid p = ${s.p < 0.001 ? s.p.toExponential(1) : s.p.toFixed(3)}${s.significant ? " ✓ significant" : ""}`).join("; ")}.`);
  md.push("", "### Verdict", "", `**${e.verdict === "ship" ? `Ship \`${e.variantKey}\`` : e.verdict.replace("_", " ")}**${e.verdict === "ship" && e.stop && !e.stop.reached ? " (provisional: the planned stop isn't reached)" : ""}`, "");
  for (const r of e.reasons) md.push(`- ${r}`);
  if (decided) md.push("", "### Decision", "", `${decided.decision === "variant" ? `Shipped \`${decided.winner}\`` : decided.decision === "control" ? "Kept control" : "Turned the flag off"} on ${new Date(decided.decidedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}${decided.early ? ", **before its planned stop**" : ""}.`);
  md.push("", `<sub>Generated by [Petri](https://github.com/Ivan825/petri) \`petri-check report\`.</sub>`);
  return md.join("\n") + "\n";
}

export const PLAN_FILE = "petri.plan.json";

/** Applies petri.plan.json to Flagsmith (or, with dryRun, only says what it would do). */
export async function applyPlan(o: CheckOptions, dryRun: boolean, planOverride?: Plan): Promise<{ steps: Step[]; applied: number }> {
  const c = resolveConnection(o);
  if (!c.credential || !c.envKey) throw new Error("Needs a Flagsmith API key and an environment to apply a plan.");
  const plan: Plan = planOverride ?? (existsSync(join(c.root, PLAN_FILE)) ? JSON.parse(readFileSync(join(c.root, PLAN_FILE), "utf8")) : { changes: [] });
  const client = new FlagsmithClient(c.apiUrl, c.credential);
  let envName = c.envKey;
  for (const p of await client.projects()) { const e = (await client.environments(p.id)).find((x) => x.api_key === c.envKey); if (e) { envName = e.name; break; } }
  const snap = await liveSnapshot(c, new Set());
  const steps = planSteps(plan, c.envKey, envName, snap.experiments, snap.features, snap.states);
  let applied = 0;
  if (!dryRun) for (const s of steps) if (s.status === "apply" && s.request) { await client.send(s.request as never); applied++; }
  return { steps, applied };
}
