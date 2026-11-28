import * as vscode from "vscode";
import { FlagsmithClient, featureOf, type Environment, type Project } from "./api";
import { Approvals, ProposedContent } from "./approval";
import { Agent } from "./copilot/agent";
import { ToolBox } from "./copilot/tools";
import { CopilotView } from "./copilot/view";
import { Diagnostics, ExplorerTree, FlagHover, FlagLenses, QuickFixes, SELECTOR } from "./editor";
import { describeDecision, phantomVariants, recommend, srmCheck, summarise } from "./insights";
import { Declined, Operations } from "./operations";
import { ResultsPanel } from "./panels/results";
import { startSelfHosted } from "./selfhost";
import { Store } from "./store";

const ANTHROPIC_SECRET = "petri.anthropicKey";

export async function activate(ctx: vscode.ExtensionContext) {
  const store = new Store(ctx);
  const approvals = new Approvals();
  const ops = new Operations(store, approvals);
  const agent = new Agent(
    new ToolBox(store, ops, approvals),
    async () => (await ctx.secrets.get(ANTHROPIC_SECRET)) ?? process.env.ANTHROPIC_API_KEY,
    () => vscode.workspace.getConfiguration("petri").get<string>("model") ?? "claude-opus-5-5",
  );
  const copilot = new CopilotView(agent);
  const diagnostics = new Diagnostics(store);

  ctx.subscriptions.push(
    store,
    approvals.log,
    diagnostics,
    vscode.window.registerTreeDataProvider("petri.explorer", new ExplorerTree(store)),
    vscode.window.registerWebviewViewProvider("petri.copilot", copilot, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.languages.registerCodeLensProvider(SELECTOR, new FlagLenses(store)),
    vscode.languages.registerHoverProvider(SELECTOR, new FlagHover(store)),
    vscode.languages.registerCodeActionsProvider(SELECTOR, new QuickFixes(), { providedCodeActionKinds: QuickFixes.kinds }),
    vscode.workspace.registerTextDocumentContentProvider(ProposedContent.scheme, new ProposedContent()),
  );

  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  status.command = "petri.selectEnvironment";
  ctx.subscriptions.push(status);
  store.onDidChange(() => {
    if (!store.client) { status.hide(); return; }
    const running = store.snapshot.experiments.filter((e) => e.status === "running").length;
    status.text = `$(beaker) ${store.selection ? store.selection.environment.name : "Flagsmith"}${running ? ` · ${running} running` : ""}`;
    status.tooltip = store.lastError ?? `Petri: ${store.client.apiUrl}`;
    status.show();
  });

  /** Commands accept an experiment id, a tree node, or nothing (then ask). */
  const pickExperiment = async (arg: unknown, statuses?: string[]): Promise<number | undefined> => {
    if (typeof arg === "number") return arg;
    const fromNode = (arg as { experiment?: { id: number } })?.experiment?.id;
    if (fromNode) return fromNode;
    const candidates = store.snapshot.experiments.filter((e) => !statuses || statuses.includes(e.status));
    if (candidates.length === 1) return candidates[0].id;
    const pick = await vscode.window.showQuickPick(candidates.map((e) => ({ label: e.name, description: e.status, id: e.id })), { title: "Which experiment?" });
    return pick?.id;
  };

  const run = (fn: (...args: any[]) => Promise<unknown>) => async (...args: any[]) => {
    try { await fn(...args); } catch (err) {
      if (err instanceof Declined) return;
      void vscode.window.showErrorMessage(`Petri: ${(err as Error).message}`);
    }
  };

  const command = (id: string, fn: (...args: any[]) => Promise<unknown>) => ctx.subscriptions.push(vscode.commands.registerCommand(id, run(fn)));

  command("petri.connect", async () => {
    const apiUrl = await vscode.window.showInputBox({ title: "Flagsmith API URL (1/2)", value: store.apiUrl, prompt: "Self-hosted: http://localhost:8000 · Cloud: https://api.flagsmith.com", ignoreFocusOut: true });
    if (!apiUrl) return;
    const credential = await vscode.window.showInputBox({ title: "Flagsmith credential (2/2)", password: true, prompt: "An organisation API key (Organisation Settings › API Keys) or a user API token (Account › Keys). Stored in VS Code's secret storage.", ignoreFocusOut: true });
    if (!credential) return;
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Connecting to Flagsmith…" }, () => store.connect(apiUrl, credential));
    await vscode.commands.executeCommand("petri.selectEnvironment");
  });

  command("petri.disconnect", () => store.disconnect());
  command("petri.refresh", async () => { await store.scanWorkspaceEvents(); await store.refresh(); });
  command("petri.setPlannedStop", async () => {
    const running = store.snapshot.experiments.filter((e) => e.status === "running" || e.status === "paused");
    const pick = await vscode.window.showQuickPick(running.map((e) => ({ label: e.name, id: e.id })), { title: "Pre-register when to decide" });
    if (!pick) return;
    const at = await vscode.window.showInputBox({ title: "Stop at (date and time, e.g. 2026-11-29 13:00; empty for none)" });
    const n = await vscode.window.showInputBox({ title: "Stop at sample size (users; empty for none)", validateInput: (v) => !v || /^\d+$/.test(v) ? undefined : "a whole number" });
    if (!at && !n) return;
    if (!store.lock?.experiments.some((x) => x.id === pick.id)) await store.writeLock([pick.id]);
    const ok = await store.setPlannedStop(pick.id, { at: at ? new Date(at).toISOString() : undefined, n: n ? Number(n) : undefined });
    void vscode.window.showInformationMessage(ok ? "Planned stop recorded in petri.lock.json. The CodeLens shows progress; a SHIP before it is marked provisional." : "Couldn't record it: lock the experiment first.");
  });
  command("petri.lockExperiments", async () => {
    const n = await store.writeLock();
    void vscode.window.showInformationMessage(n ? `Locked ${n} running experiment${n === 1 ? "" : "s"} in petri.lock.json. Commit it: any change to what they serve is now flagged (PETRI013).` : "No running experiments to lock.");
  });
  command("petri.rescan", () => store.scanWorkspaceEvents().then(() => store.refresh()));

  command("petri.selectEnvironment", async () => {
    const client = store.client;
    if (!client) { await vscode.commands.executeCommand("petri.connect"); return; }
    const projects = await client.projects();
    const items: (vscode.QuickPickItem & { project?: Project; environment?: Environment })[] = [];
    for (const project of projects) {
      items.push({ label: project.name, kind: vscode.QuickPickItemKind.Separator });
      for (const environment of await client.environments(project.id)) items.push({ label: `$(server-environment) ${environment.name}`, description: project.name, project, environment });
    }
    const pick = await vscode.window.showQuickPick(items.filter((i) => i.environment || i.kind), { title: "Select a Flagsmith environment" });
    if (pick?.project && pick.environment) await store.select({ project: pick.project, environment: pick.environment });
  });

  command("petri.openExperiment", async (arg) => {
    const id = await pickExperiment(arg);
    if (id) ResultsPanel.show(store, id);
  });

  command("petri.refreshResults", async (arg) => {
    const id = await pickExperiment(arg, ["running", "paused", "completed"]);
    if (!id) return;
    const msg = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Recomputing experiment results…" }, () => ops.refreshResults(id));
    void vscode.window.setStatusBarMessage(`Petri: ${msg}`, 4000);
  });

  command("petri.startExperiment", async (arg) => { const id = await pickExperiment(arg, ["created", "paused"]); if (id) await ops.start("you", id); });
  command("petri.pauseExperiment", async (arg) => { const id = await pickExperiment(arg, ["running"]); if (id) await ops.pause("you", id); });

  command("petri.completeExperiment", async (arg) => {
    const id = await pickExperiment(arg, ["running", "paused"]);
    if (!id) return;
    const e = ops.experiment(id);
    const feature = ops.featureOf(e);
    if (!feature) return;
    const results = store.snapshot.results.get(id);
    const rec = results ? recommend(summarise(results, e, store.snapshot.metrics), srmCheck(results, e, feature).p, phantomVariants(results, feature)) : null;
    const options = [
      ...feature.multivariate_options.filter((o) => o.key).map((o) => ({ label: `$(rocket) Ship ${o.key}`, description: rec?.verdict === "ship" && rec.variantKey === o.key ? "recommended" : "", decision: "variant" as const, key: o.key! })),
      { label: "$(history) Keep control", description: rec && rec.verdict !== "ship" ? "recommended" : "", decision: "control" as const, key: undefined },
      { label: "$(circle-slash) Turn the flag off", description: "", decision: "disable" as const, key: undefined },
    ];
    const pick = await vscode.window.showQuickPick(options, { title: `Complete “${e.name}”`, placeHolder: rec ? `Petri's verdict: ${rec.verdict}${rec.variantKey ? ` ${rec.variantKey}` : ""}. ${rec.reasons[0] ?? ""}` : "No results yet" });
    if (!pick) return;
    await ops.complete("you", id, pick.decision, pick.key);
    const cleanup = await vscode.window.showInformationMessage(`“${e.name}” is complete. Remove the losing code path for ${feature.name}?`, "Remove losing code", "Later");
    if (cleanup === "Remove losing code") await vscode.commands.executeCommand("petri.cleanupFlag", { feature: feature.name });
  });

  command("petri.cleanupFlag", async (arg) => {
    let name = (arg as { feature?: string })?.feature;
    const expId = await (name ? Promise.resolve(undefined) : pickExperiment(arg, ["completed"]));
    if (!name && expId) name = ops.featureOf(ops.experiment(expId))?.name;
    if (!name) return;
    const e = store.snapshot.experiments.find((x) => ops.featureOf(x)?.name === name && x.status === "completed");
    const feature = ops.feature(name);
    const decision = e ? describeDecision(e, feature) : "decided";
    const winner = e?.rollout_decision === "variant" ? feature.multivariate_options.find((o) => o.id === e.rollout_variant) : null;
    await copilot.askFromCommand(`Experiment ${e ? `#${e.id} “${e.name}”` : ""} on flag ${name} is finished: ${decision}. ${winner ? `The winning variant "${winner.key}" serves ${JSON.stringify(winner.string_value ?? winner.integer_value ?? winner.boolean_value)}.` : "Control won, so keep the control behaviour."} Remove the losing code path everywhere the flag is read, keeping only the winning behaviour.`);
  });

  command("petri.askCopilot", async () => { await vscode.commands.executeCommand("petri.copilot.focus"); });

  command("petri.turnIntoExperiment", async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.selection.isEmpty) { void vscode.window.showInformationMessage("Select the code you want to experiment on first."); return; }
    const idea = await vscode.window.showInputBox({ title: "Turn selection into an experiment", prompt: "What do you want to try? (optional)", placeHolder: "e.g. mention free shipping on the buy button" });
    if (idea === undefined) return;
    const file = vscode.workspace.asRelativePath(editor.document.uri);
    await copilot.askFromCommand(`Turn my selection in ${file} (lines ${editor.selection.start.line + 1}-${editor.selection.end.line + 1}) into an experiment.${idea ? ` Idea: ${idea}.` : ""}`);
  });

  command("petri.useExperimentFlag", async (arg: { line: number; method: string }, uri?: vscode.Uri) => {
    const file = uri ? vscode.workspace.asRelativePath(uri) : "the open file";
    await copilot.askFromCommand(`In ${file} line ${arg.line + 1}, ${arg.method}() reads a flag that is in a running experiment, so no exposure is recorded. Switch it to getExperimentFlag() correctly for this SDK, keeping behaviour the same.`);
  });

  command("petri.fixVariantKeys", async (arg: { feature: string }) => ops.fixVariantKeys("you", arg.feature));
  command("petri.enableWarehouse", () => ops.enableWarehouse("you"));

  command("petri.setAnthropicKey", async () => {
    const key = await vscode.window.showInputBox({ title: "Anthropic API key", password: true, prompt: "Used only by the Experiment Copilot. Stored in VS Code's secret storage.", ignoreFocusOut: true });
    if (key) { await ctx.secrets.store(ANTHROPIC_SECRET, key.trim()); void vscode.window.showInformationMessage("Petri: Anthropic API key saved."); }
  });

  command("petri.selfHostStart", () => startSelfHosted(ctx));

  await store.init();
  void store.scanWorkspaceEvents();
  // Exposed for tests and the demo harness.
  return { store, ops, FlagsmithClient, featureOf };
}

export function deactivate() {}
