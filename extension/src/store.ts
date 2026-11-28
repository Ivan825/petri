import * as vscode from "vscode";
import { FlagsmithClient, normaliseApiUrl, type Environment, type Project, type ResultsPayload, type Computation } from "./api";
import type { Snapshot } from "./insights";
import { scan } from "./scanner";
import { parseEnvFile } from "./envfile";
import { definitionDrift, lockEntry, newLock, type Decision, type TreatmentLock } from "./treatment";
import { watch, blame, armsAndSplit, afterCompletion, type WatchAlert } from "./watch";
import { recentCommits } from "./check";
import { healthChecks, type HealthCheck } from "./health";
import { phantomVariants, srmCheck } from "./insights";

const SECRET_KEY = "petri.credential";

export interface Selection { project: Project; environment: Environment }

/** Holds the connection, the selected environment and the latest data snapshot. */
export class Store implements vscode.Disposable {
  client: FlagsmithClient | null = null;
  selection: Selection | null = null;
  snapshot: Snapshot = emptySnapshot();
  /** petri.lock.json in the workspace root, and what changed in Flagsmith since it was written (by experiment id). */
  lock: TreatmentLock | null = null;
  lockDrift = new Map<number, string[]>();
  /** Segment overrides per feature id in the selected environment (for the launch gate). */
  segmentOverrides = new Map<number, number>();
  /** Petri Watch: measurement breaks in running experiments' timelines, by experiment id. */
  watchAlerts = new Map<number, WatchAlert[]>();
  /** The health scorecard per running experiment. */
  health = new Map<number, HealthCheck[]>();
  private readonly alerted = new Set<string>();
  computations = new Map<number, Computation<ResultsPayload> | null>();
  lastError: string | null = null;
  loading = false;

  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private timer: NodeJS.Timeout | undefined;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly ctx: vscode.ExtensionContext) {
    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration("petri")) void this.init(); }),
      vscode.workspace.onDidSaveTextDocument(() => void this.scanWorkspaceEvents().then(() => this.changed.fire())),
    );
  }

  get apiUrl(): string {
    return vscode.workspace.getConfiguration("petri").get<string>("apiUrl") ?? "http://localhost:8000/api/v1";
  }

  async init(): Promise<void> {
    // A repo bound with the Flagsmith CLI (`flagsmith init`) carries its API URL,
    // project and environment in flagsmith.json; use them unless the user chose otherwise.
    const binding = await readCliBinding();
    const apiUrl = binding?.apiUrl ?? this.apiUrl;
    const credential = (await this.ctx.secrets.get(SECRET_KEY)) ?? cliCredential(apiUrl, await readEnvFile());
    this.client = credential ? new FlagsmithClient(apiUrl, credential) : null;
    void vscode.commands.executeCommand("setContext", "petri.connected", !!this.client);
    this.selection = this.ctx.workspaceState.get<Selection>("petri.selection") ?? null;
    if (!this.selection && this.client && binding?.project && binding.environment) {
      try {
        const [project] = (await this.client.projects()).filter((p) => p.id === binding.project);
        const environment = project && (await this.client.environments(project.id)).find((e) => e.api_key === binding.environment);
        if (project && environment) this.selection = { project, environment };
      } catch { /* fall back to manual selection */ }
    }
    this.schedule();
    await this.refresh();
  }

  async connect(apiUrl: string, credential: string): Promise<void> {
    const client = new FlagsmithClient(apiUrl, credential);
    await client.organisations(); // throws on bad URL / credential
    await vscode.workspace.getConfiguration("petri").update("apiUrl", client.apiUrl, vscode.ConfigurationTarget.Global);
    await this.ctx.secrets.store(SECRET_KEY, credential);
    this.client = client;
    void vscode.commands.executeCommand("setContext", "petri.connected", true);
  }

  async disconnect(): Promise<void> {
    await this.ctx.secrets.delete(SECRET_KEY);
    await this.select(null);
    this.client = null;
    this.snapshot = emptySnapshot();
    void vscode.commands.executeCommand("setContext", "petri.connected", false);
    this.changed.fire();
  }

  async select(sel: Selection | null): Promise<void> {
    this.selection = sel;
    await this.ctx.workspaceState.update("petri.selection", sel ?? undefined);
    await this.refresh();
  }

  requireClient(): FlagsmithClient {
    if (!this.client) throw new Error("Not connected to Flagsmith. Run “Petri: Connect”.");
    return this.client;
  }

  requireSelection(): Selection {
    if (!this.selection) throw new Error("No environment selected. Run “Petri: Select Environment”.");
    return this.selection;
  }

  private schedule() {
    clearInterval(this.timer);
    const secs = vscode.workspace.getConfiguration("petri").get<number>("autoRefreshSeconds") ?? 60;
    if (secs > 0) this.timer = setInterval(() => void this.refresh(), secs * 1000);
  }

  async refresh(): Promise<void> {
    if (!this.client || !this.selection) { this.changed.fire(); return; }
    const { project, environment } = this.selection;
    this.loading = true;
    try {
      const [features, states, experiments, metrics, warehouse] = await Promise.all([
        this.client.features(project.id),
        this.client.featureStates(environment.api_key),
        this.client.experiments(environment.api_key).catch(() => []),
        this.client.metrics(environment.api_key).catch(() => []),
        this.client.warehouse(environment.api_key).catch(() => undefined),
      ]);
      const detailed = await Promise.all(experiments.map((e) => this.client!.experiment(environment.api_key, e.id).catch(() => e)));
      const results = new Map<number, ResultsPayload | null>();
      await Promise.all(detailed.filter((e) => e.started_at).map(async (e) => {
        const r = await this.client!.results(environment.api_key, e.id).catch(() => null);
        this.computations.set(e.id, r);
        results.set(e.id, r?.payload ?? null);
      }));
      this.segmentOverrides = new Map();
      for (const st of states) if (st.feature_segment !== null && st.identity === null) this.segmentOverrides.set(st.feature, (this.segmentOverrides.get(st.feature) ?? 0) + 1);
      this.snapshot = {
        features: features.filter((f) => !f.is_archived),
        states: new Map(states.filter((s) => s.identity === null && s.feature_segment === null).map((s) => [s.feature, s])),
        experiments: detailed,
        metrics,
        results,
        warehouseEnabled: warehouse === undefined ? null : !!warehouse,
        trackedEvents: this.snapshot.trackedEvents,
        selfHosted: !/(^|\.)flagsmith\.com$/.test(new URL(this.client.apiUrl).hostname),
      };
      if (!this.snapshot.trackedEvents.size) await this.scanWorkspaceEvents();
      await this.readLock();
      await this.runWatch();
      this.lastError = null;
    } catch (err) {
      this.lastError = (err as Error).message;
    } finally {
      this.loading = false;
      this.changed.fire();
    }
  }

  private lockUri(): vscode.Uri | null {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri;
    return root ? vscode.Uri.joinPath(root, "petri.lock.json") : null;
  }

  /** Loads petri.lock.json and compares it with the live experiments (PETRI013). */
  async readLock(): Promise<void> {
    const uri = this.lockUri();
    try {
      this.lock = uri ? JSON.parse(new TextDecoder().decode(await vscode.workspace.fs.readFile(uri))) : null;
    } catch { this.lock = null; }
    this.lockDrift = new Map();
    for (const l of this.lock?.experiments ?? []) {
      const e = this.snapshot.experiments.find((x) => x.id === l.id);
      const f = e && this.snapshot.features.find((x) => x.id === (typeof e.feature === "number" ? e.feature : e.feature.id));
      if (e && f && (e.status === "running" || e.status === "paused")) {
        const changes = definitionDrift(l, e, f, this.snapshot.metrics);
        if (changes.length) this.lockDrift.set(l.id, changes);
      }
    }
  }

  /** Records what these experiments serve now (all running ones by default) in petri.lock.json. */
  async writeLock(ids?: number[]): Promise<number> {
    const uri = this.lockUri();
    if (!uri) return 0;
    const files = await this.workspaceFiles();
    await this.readLock();
    const keep = (this.lock?.experiments ?? []).filter((x) => ids ? !ids.includes(x.id) : false);
    const fresh = this.snapshot.experiments
      .filter((e) => (ids ? ids.includes(e.id) : e.status === "running" || e.status === "paused"))
      .flatMap((e) => { const f = this.snapshot.features.find((x) => x.id === (typeof e.feature === "number" ? e.feature : e.feature.id)); return f ? [{ ...lockEntry(e, f, this.snapshot.metrics, files), ...(this.lock?.experiments.find((x) => x.id === e.id)?.plannedStop ? { plannedStop: this.lock!.experiments.find((x) => x.id === e.id)!.plannedStop } : {}) }] : []; });
    const lock = { ...newLock(this.selection?.environment.api_key ?? "", [...keep, ...fresh].sort((a, b) => a.id - b.id)), decisions: this.lock?.decisions ?? [] };
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(JSON.stringify(lock, null, 2) + "\n"));
    await this.readLock();
    this.changed.fire();
    return fresh.length;
  }

  /** Every source file Petri watches, with paths relative to the workspace. */
  async workspaceFiles(): Promise<{ path: string; text: string }[]> {
    const cfg = vscode.workspace.getConfiguration("petri");
    const uris = await vscode.workspace.findFiles(cfg.get<string>("include")!, cfg.get<string>("exclude"), 3000);
    return Promise.all(uris.map(async (u) => ({ path: vscode.workspace.asRelativePath(u, false), text: new TextDecoder().decode(await vscode.workspace.fs.readFile(u)) })));
  }

  /** Checks running experiments' hourly timelines for measurement breaks and blames the likely commit. */
  async runWatch(): Promise<void> {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const commits = root ? recentCommits(root) : [];
    const files = commits.length ? await this.workspaceFiles().catch(() => []) : [];
    const relevant = files.filter((f) => scan(f.text).length).map((f) => f.path);
    this.watchAlerts = new Map();
    this.health = new Map();
    // Completed experiments: is anyone still being put into a losing arm?
    for (const e of this.snapshot.experiments.filter((x) => x.status === "completed" && x.ended_at)) {
      const results = this.snapshot.results.get(e.id);
      const feature = this.snapshot.features.find((f) => f.id === (typeof e.feature === "number" ? e.feature : e.feature.id));
      if (!results || !feature) continue;
      const kept = e.rollout_decision === "variant" ? feature.multivariate_options.find((o) => o.id === e.rollout_variant)?.key ?? null : e.rollout_decision === "control" ? "control" : null;
      const alerts = afterCompletion(results, e.ended_at!, kept, armsAndSplit(e, feature).arms, this.computations.get(e.id)?.as_of ?? null);
      if (alerts.length) this.watchAlerts.set(e.id, alerts);
    }
    for (const e of this.snapshot.experiments.filter((x) => x.status === "running" || x.status === "paused")) {
      const results = this.snapshot.results.get(e.id);
      const feature = this.snapshot.features.find((f) => f.id === (typeof e.feature === "number" ? e.feature : e.feature.id));
      if (!results || !feature) continue;
      const { arms, split } = armsAndSplit(e, feature);
      const names = Object.fromEntries(this.snapshot.metrics.map((m) => [m.id, m.name]));
      const alerts = watch(results, arms, split, { asOf: this.computations.get(e.id)?.as_of ?? null, metricNames: names }).map((a) => ({ ...a, commit: blame(a, commits, relevant) }));
      this.health.set(e.id, healthChecks({ results, arms, srm: srmCheck(results, e, feature), phantoms: phantomVariants(results, feature),
        keysMissing: feature.multivariate_options.filter((o) => !o.key).length, warehouse: this.snapshot.warehouseEnabled,
        alerts, treatmentChanges: this.lockDrift.get(e.id) ?? [], locked: !!this.lock?.experiments.some((x) => x.id === e.id), asOf: this.computations.get(e.id)?.as_of ?? null }));
      if (!alerts.length) continue;
      this.watchAlerts.set(e.id, alerts);
      for (const a of alerts) {
        const key = `${e.id}:${a.kind}:${a.arm}:${a.since}`;
        if (this.alerted.has(key)) continue;
        this.alerted.add(key);
        // Offer to stop collecting broken data; the pause itself goes through the usual approval.
        void vscode.window.showErrorMessage(`Petri Watch · ${e.name}: ${a.message}${a.commit ? ` Likely cause: ${a.commit.sha} "${a.commit.subject}".` : ""}`, "Pause experiment", "Open results").then((pick) => {
          if (pick === "Pause experiment") void vscode.commands.executeCommand("petri.pauseExperiment", e.id);
          else if (pick) void vscode.commands.executeCommand("petri.openExperiment", e.id);
        });
      }
    }
  }

  /** Pre-registers when an experiment should be decided. */
  async setPlannedStop(id: number, stop: { at?: string; n?: number }): Promise<boolean> {
    const uri = this.lockUri();
    await this.readLock();
    if (!uri || !this.lock?.experiments.some((x) => x.id === id)) return false;
    const lock = { ...this.lock, experiments: this.lock.experiments.map((x) => (x.id === id ? { ...x, plannedStop: stop } : x)) };
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(JSON.stringify(lock, null, 2) + "\n"));
    await this.readLock();
    this.changed.fire();
    return true;
  }

  /** Keeps a finished experiment's decision and evidence next to the code it decided. */
  async recordDecision(d: Decision): Promise<void> {
    const uri = this.lockUri();
    if (!uri) return;
    await this.readLock();
    const base = this.lock ?? newLock(this.selection?.environment.api_key ?? "", []);
    const lock = { ...base, decisions: [...(base.decisions ?? []).filter((x) => x.id !== d.id), d] };
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(JSON.stringify(lock, null, 2) + "\n"));
    await this.readLock();
    this.changed.fire();
  }

  /** A finished experiment no longer constrains its code: drop it from the lock. */
  async unlock(id: number): Promise<void> {
    const uri = this.lockUri();
    await this.readLock();
    if (!uri || !this.lock?.experiments.some((x) => x.id === id)) return;
    const lock = { ...this.lock, experiments: this.lock.experiments.filter((x) => x.id !== id) };
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(JSON.stringify(lock, null, 2) + "\n"));
    await this.readLock();
  }

  /** Collects every trackEvent("…") name in the workspace, for the "metric never tracked" rule. */
  async scanWorkspaceEvents(): Promise<void> {
    const cfg = vscode.workspace.getConfiguration("petri");
    const files = await vscode.workspace.findFiles(cfg.get<string>("include")!, cfg.get<string>("exclude"), 3000);
    const events = new Set<string>();
    await Promise.all(files.map(async (uri) => {
      try {
        const text = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
        for (const r of scan(text)) if (r.kind === "event") events.add(r.name);
      } catch { /* unreadable file */ }
    }));
    this.snapshot = { ...this.snapshot, trackedEvents: events };
  }

  dispose() {
    clearInterval(this.timer);
    this.changed.dispose();
    this.disposables.forEach((d) => d.dispose());
  }
}

interface CliBinding { apiUrl?: string; project?: number; environment?: string }

async function readCliBinding(): Promise<CliBinding | null> {
  const root = vscode.workspace.workspaceFolders?.[0]?.uri;
  if (!root) return null;
  try {
    const json = JSON.parse(new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, "flagsmith.json"))));
    return { apiUrl: json.apiUrl, project: json.project, environment: json.environment };
  } catch {
    return null;
  }
}

/** flagsmith.env in the workspace root (written by selfhost/bootstrap.mjs), as KEY=value pairs. */
async function readEnvFile(): Promise<Record<string, string>> {
  const root = vscode.workspace.workspaceFolders?.[0]?.uri;
  if (!root) return {};
  try {
    return parseEnvFile(new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, "flagsmith.env"))));
  } catch {
    return {};
  }
}

/** The Flagsmith CLI's credential variables: FLAGSMITH_API_KEY_<host_port> for self-hosted, FLAGSMITH_API_KEY for Cloud. */
export function cliCredential(apiUrl: string, file: Record<string, string> = {}, env: Record<string, string | undefined> = process.env): string | undefined {
  const host = new URL(normaliseApiUrl(apiUrl)).host;
  const scoped = `FLAGSMITH_API_KEY_${host.replace(/-/g, "--").replace(/[.:]/g, "_")}`;
  const cloud = host === "api.flagsmith.com";
  return env[scoped] ?? file[scoped] ?? (cloud ? env.FLAGSMITH_API_KEY ?? file.FLAGSMITH_API_KEY : undefined);
}

function emptySnapshot(): Snapshot {
  return { features: [], states: new Map(), experiments: [], metrics: [], results: new Map(), warehouseEnabled: null, trackedEvents: new Set() };
}
