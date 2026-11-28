import * as vscode from "vscode";
import { FlagsmithClient, normaliseApiUrl, type Environment, type Project, type ResultsPayload, type Computation } from "./api";
import type { Snapshot } from "./insights";
import { scan } from "./scanner";
import { parseEnvFile } from "./envfile";

const SECRET_KEY = "petri.credential";

export interface Selection { project: Project; environment: Environment }

/** Holds the connection, the selected environment and the latest data snapshot. */
export class Store implements vscode.Disposable {
  client: FlagsmithClient | null = null;
  selection: Selection | null = null;
  snapshot: Snapshot = emptySnapshot();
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
      this.lastError = null;
    } catch (err) {
      this.lastError = (err as Error).message;
    } finally {
      this.loading = false;
      this.changed.fire();
    }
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
