// Everything Petri draws inside the editor: the sidebar tree, CodeLens,
// hovers, Problems entries and their quick fixes.

import * as vscode from "vscode";
import { featureOf, variantLabel, type Experiment, type Feature } from "./api";
import { activeExperimentFor, analyse, noEventSdk, describeDecision, fmtLift, pct, phantomVariants, recommend, srmCheck, summarise, type Finding } from "./insights";
import { codeDrift, decisionAnchors, describeEvidence, stopProgress } from "./treatment";
import { recentRate } from "./check";
import { healthSummary } from "./health";
import { fileFacts, scan } from "./scanner";
import type { Store } from "./store";

const SUPPORTED = ["javascript", "javascriptreact", "typescript", "typescriptreact", "python", "go", "ruby", "java", "kotlin", "swift", "dart", "php", "csharp", "rust", "vue", "svelte"];
export const SELECTOR: vscode.DocumentSelector = SUPPORTED.map((language) => ({ language }));

// ---------------------------------------------------------------- tree

type Node =
  | { kind: "status"; label: string; detail?: string; icon: string; command?: vscode.Command }
  | { kind: "group"; label: string; children: Node[]; icon: string }
  | { kind: "experiment"; experiment: Experiment }
  | { kind: "flag"; feature: Feature }
  | { kind: "line"; label: string; detail?: string; icon?: string; tooltip?: string };

export class ExplorerTree implements vscode.TreeDataProvider<Node> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  constructor(private readonly store: Store) { store.onDidChange(() => this.changed.fire()); }

  getChildren(node?: Node): Node[] {
    if (node?.kind === "group") return node.children;
    if (node?.kind === "experiment") return this.experimentChildren(node.experiment);
    if (node) return [];
    const { client, selection, snapshot, lastError } = this.store;
    if (!client) return [];
    const top: Node[] = [];
    top.push(selection
      ? { kind: "status", label: `${selection.project.name} › ${selection.environment.name}`, detail: new URL(client.apiUrl).host, icon: "server-environment", command: { title: "Select", command: "petri.selectEnvironment" } }
      : { kind: "status", label: "Select an environment…", icon: "server-environment", command: { title: "Select", command: "petri.selectEnvironment" } });
    if (lastError) top.push({ kind: "status", label: "Couldn't reach Flagsmith", detail: lastError, icon: "error" });
    if (!selection) return top;
    if (snapshot.warehouseEnabled === false) {
      top.push({ kind: "status", label: "Events aren't stored yet", detail: "click to enable", icon: "warning", command: { title: "Enable", command: "petri.enableWarehouse" } });
    }
    const order = { running: 0, paused: 1, created: 2, completed: 3 } as const;
    const experiments = [...snapshot.experiments].sort((a, b) => order[a.status] - order[b.status]);
    top.push({ kind: "group", label: `Experiments (${experiments.length})`, icon: "beaker", children: experiments.map((experiment) => ({ kind: "experiment", experiment })) });
    top.push({ kind: "group", label: `Flags (${snapshot.features.length})`, icon: "symbol-boolean", children: snapshot.features.map((feature) => ({ kind: "flag", feature })) });
    return top;
  }

  private experimentChildren(e: Experiment): Node[] {
    const snap = this.store.snapshot;
    const feature = snap.features.find((f) => f.id === featureOf(e));
    const out: Node[] = [{ kind: "line", label: e.hypothesis || "(no hypothesis)", icon: "lightbulb", tooltip: e.hypothesis }];
    const results = snap.results.get(e.id);
    if (!results) {
      out.push({ kind: "line", label: e.started_at ? "Waiting for first results…" : "Not started", icon: "clock" });
      return out;
    }
    const health = this.store.health.get(e.id);
    if (health?.length) {
      const bad = health.filter((c) => c.status === "fail" || c.status === "warn");
      out.push({ kind: "line", label: `Health: ${healthSummary(health)}`, detail: bad.map((c) => c.label).join(", "), tooltip: health.map((c) => `${{ pass: "✓", warn: "⚠", fail: "✖", "n/a": "·" }[c.status]} ${c.label}: ${c.detail}`).join("\n"), icon: health.some((c) => c.status === "fail") ? "error" : bad.length ? "warning" : "pass" });
    }
    for (const a of this.store.watchAlerts.get(e.id) ?? []) {
      out.push({ kind: "line", label: `Measurement broke${a.arm ? `: ${a.arm}` : ""}`, detail: a.commit ? `after ${a.commit.sha}` : "Petri Watch", tooltip: `${a.message}${a.commit ? `\nLikely cause: ${a.commit.sha} "${a.commit.subject}" (${a.commit.files.join(", ")})` : ""}`, icon: "error" });
    }
    const drift = this.store.lockDrift.get(e.id);
    if (drift?.length) out.push({ kind: "line", label: "Treatment changed while running", detail: "PETRI013", tooltip: drift.join("\n"), icon: "warning" });
    const summaries = summarise(results, e, snap.metrics);
    for (const s of summaries) {
      const b = s.best;
      out.push({ kind: "line", label: s.name, detail: b?.inference ? `${b.key} ${fmtLift(b.inference.lift)} · ${pct(b.inference.chance_to_win)} to win` : "collecting data", icon: "graph-line" });
    }
    const exposed = summaries[0]?.arms.reduce((n, a) => n + a.n, 0) ?? 0;
    const srm = feature ? srmCheck(results, e, feature) : { p: results.srm_p_value, source: "flagsmith" as const };
    out.push({ kind: "line", label: `${exposed} identities exposed`, detail: srm.p === null ? "" : `SRM p=${srm.p.toFixed(3)}${srm.source === "petri" ? " (Petri)" : ""}`, tooltip: srm.source === "petri" ? "Flagsmith didn't report a sample-ratio p-value (Flagsmith#9128), so Petri computed a chi-square test against the configured split." : undefined, icon: "person" });
    if (feature && e.status !== "completed") {
      const rec = recommend(summaries, srm.p, phantomVariants(results, feature));
      const label = { ship: `Ship ${rec.variantKey}`, keep_control: "Keep control", keep_running: "Keep running", investigate: "Investigate tracking" }[rec.verdict];
      out.push({ kind: "line", label: `Verdict: ${label}`, tooltip: rec.reasons.join("\n"), icon: rec.verdict === "ship" ? "pass-filled" : rec.verdict === "investigate" ? "error" : "info" });
    }
    return out;
  }

  getTreeItem(node: Node): vscode.TreeItem {
    switch (node.kind) {
      case "status": {
        const item = new vscode.TreeItem(node.label);
        item.description = node.detail;
        item.tooltip = node.detail;
        item.iconPath = new vscode.ThemeIcon(node.icon, node.icon === "error" ? new vscode.ThemeColor("errorForeground") : node.icon === "warning" ? new vscode.ThemeColor("problemsWarningIcon.foreground") : undefined);
        item.command = node.command;
        return item;
      }
      case "group": {
        const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Expanded);
        item.iconPath = new vscode.ThemeIcon(node.icon);
        return item;
      }
      case "experiment": {
        const e = node.experiment;
        const item = new vscode.TreeItem(e.name, vscode.TreeItemCollapsibleState.Collapsed);
        const feature = this.store.snapshot.features.find((f) => f.id === featureOf(e));
        item.description = `${e.status}${feature ? ` · ${feature.name}` : ""}${e.status === "completed" ? ` · ${describeDecision(e, feature)}` : ""}`;
        item.contextValue = `experiment.${e.status}`;
        item.iconPath = new vscode.ThemeIcon(
          { running: "pulse", paused: "debug-pause", created: "circle-large-outline", completed: "pass" }[e.status],
          e.status === "running" ? new vscode.ThemeColor("charts.green") : undefined,
        );
        item.command = { title: "Open results", command: "petri.openExperiment", arguments: [e.id] };
        return item;
      }
      case "flag": {
        const f = node.feature;
        const state = this.store.snapshot.states.get(f.id);
        const item = new vscode.TreeItem(f.name);
        const value = state?.feature_state_value ?? f.initial_value;
        item.description = `${state?.enabled ? "on" : "off"}${value !== null && value !== "" ? ` · ${JSON.stringify(value)}` : ""}${f.type === "MULTIVARIATE" ? ` · ${f.multivariate_options.length + 1} variants` : ""}`;
        item.iconPath = new vscode.ThemeIcon(state?.enabled ? "circle-filled" : "circle-outline", state?.enabled ? new vscode.ThemeColor("charts.green") : undefined);
        item.tooltip = f.description ?? undefined;
        return item;
      }
      case "line": {
        const item = new vscode.TreeItem(node.label);
        item.description = node.detail;
        item.tooltip = node.tooltip ?? node.label;
        if (node.icon) item.iconPath = new vscode.ThemeIcon(node.icon);
        return item;
      }
    }
  }
}

// ---------------------------------------------------------------- CodeLens

export class FlagLenses implements vscode.CodeLensProvider {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.changed.event;
  constructor(private readonly store: Store) { store.onDidChange(() => this.changed.fire()); }

  provideCodeLenses(doc: vscode.TextDocument): vscode.CodeLens[] {
    const snap = this.store.snapshot;
    if (!this.store.selection || !snap.features.length) return [];
    const lenses: vscode.CodeLens[] = [];
    const seen = new Set<string>();
    for (const ref of scan(doc.getText())) {
      if (ref.kind === "event") continue;
      const key = `${ref.line}:${ref.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const range = new vscode.Range(ref.line, 0, ref.line, 0);
      const feature = snap.features.find((f) => f.name === ref.name);
      if (!feature) continue;
      const experiment = activeExperimentFor(snap, feature.name);
      if (!experiment) {
        const state = snap.states.get(feature.id);
        lenses.push(new vscode.CodeLens(range, { title: `$(symbol-boolean) ${feature.name}: ${state?.enabled ? "on" : "off"}${state?.feature_state_value != null && state.feature_state_value !== "" ? ` · ${JSON.stringify(state.feature_state_value)}` : ""}`, command: "" }));
        continue;
      }
      const results = snap.results.get(experiment.id);
      let title = `$(beaker) ${experiment.name} · ${experiment.status}`;
      if (experiment.status === "completed") {
        title = `$(pass-filled) ${experiment.name} · ${describeDecision(experiment, feature)}`;
        lenses.push(new vscode.CodeLens(range, { title, command: "petri.openExperiment", arguments: [experiment.id] }));
        lenses.push(new vscode.CodeLens(range, { title: "$(trash) Remove losing code path", command: "petri.cleanupFlag", arguments: [{ feature: feature.name }] }));
        continue;
      }
      if (results) {
        const [primary] = summarise(results, experiment, snap.metrics);
        const n = primary?.arms.reduce((s, a) => s + a.n, 0) ?? 0;
        if (primary?.best?.inference) {
          const inf = primary.best.inference;
          title += ` · ${primary.best.key} ${fmtLift(inf.lift)} on ${primary.name} · ${pct(inf.chance_to_win)} to win · n=${n}`;
        } else {
          title += ` · collecting data · n=${n}`;
        }
        if (phantomVariants(results, feature).length) title += " · $(warning) phantom arm";
        const stop = stopProgress(this.store.lock?.experiments.find((x) => x.id === experiment.id), n, new Date(), recentRate(results));
        if (stop) title += ` · ${stop.reached ? "$(check)" : "$(watch)"} ${stop.text}`;
      }
      lenses.push(new vscode.CodeLens(range, { title, command: "petri.openExperiment", arguments: [experiment.id] }));
    }
    // Decision memory: the evidence behind a shipped value stays above it.
    const decisions = this.store.lock?.decisions ?? [];
    const decided = new Set<number>();
    for (const { line, decision } of decisionAnchors(doc.getText(), decisions)) {
      if (decided.has(line)) continue;
      decided.add(line);
      lenses.push(new vscode.CodeLens(new vscode.Range(line, 0, line, 0), { title: `$(verified) ${describeEvidence(decision)}`, tooltip: "From petri.lock.json. Changing this value reverses a tested decision; run a new experiment instead.", command: "" }));
    }
    return lenses;
  }
}

// ---------------------------------------------------------------- hover

export class FlagHover implements vscode.HoverProvider {
  constructor(private readonly store: Store) {}

  provideHover(doc: vscode.TextDocument, pos: vscode.Position): vscode.Hover | undefined {
    const ref = scan(doc.getText()).find((r) => r.line === pos.line && pos.character >= r.start - 1 && pos.character <= r.end + 1);
    if (!ref) return;
    const snap = this.store.snapshot;
    const md = new vscode.MarkdownString(undefined, true);
    md.isTrusted = true;
    const range = new vscode.Range(ref.line, ref.start, ref.line, ref.end);

    if (ref.kind === "event") {
      const metrics = snap.metrics.filter((m) => m.definition.event === ref.name);
      md.appendMarkdown(`**Event** \`${ref.name}\`\n\n`);
      md.appendMarkdown(metrics.length ? metrics.map((m) => `- counted by metric **${m.name}** (${m.aggregation}, ${m.direction === "up" ? "higher is better" : m.direction === "down" ? "lower is better" : "informational"})`).join("\n") : "_Not used by any experiment metric._");
      return new vscode.Hover(md, range);
    }

    const feature = snap.features.find((f) => f.name === ref.name);
    if (!feature) return;
    const state = snap.states.get(feature.id);
    md.appendMarkdown(`**$(symbol-boolean) ${feature.name}** · ${state?.enabled ? "on" : "off"} in **${this.store.selection?.environment.name}**\n\n`);
    if (feature.description) md.appendMarkdown(`${feature.description}\n\n`);
    const experiment = activeExperimentFor(snap, feature.name);
    if (feature.type === "MULTIVARIATE") {
      // While an experiment is live, its rollout decides the split, not the environment default.
      const live = experiment && (experiment.status === "running" || experiment.status === "paused") ? experiment.experiment_rollout : undefined;
      const source = live?.multivariate_feature_state_values ?? state?.multivariate_feature_state_values ?? [];
      const weights = new Map(source.map((v) => [v.multivariate_feature_option, v.percentage_allocation]));
      const round = (n: number) => Math.round(n * 10) / 10;
      const controlWeight = round(100 - [...weights.values()].reduce((a, b) => a + b, 0));
      const enrolled = live && live.rollout_percentage < 100 ? ` of the ${round(live.rollout_percentage)}% enrolled` : "";
      md.appendMarkdown(`| variant | value | ${live ? `experiment split${enrolled}` : "split"} |\n|---|---|---|\n| control | \`${JSON.stringify(live?.feature_state_value.value ?? state?.feature_state_value ?? feature.initial_value)}\` | ${controlWeight}% |\n`);
      for (const o of feature.multivariate_options) md.appendMarkdown(`| ${o.key ?? "⚠ _no key_"} | \`${JSON.stringify(o.string_value ?? o.integer_value ?? o.boolean_value)}\` | ${round(weights.get(o.id) ?? 0)}% |\n`);
      md.appendMarkdown("\n");
    } else {
      md.appendMarkdown(`value: \`${JSON.stringify(state?.feature_state_value ?? null)}\`\n\n`);
    }
    if (experiment) {
      md.appendMarkdown(`---\n**🧪 ${experiment.name}** · ${experiment.status}\n\n_${experiment.hypothesis}_\n\n`);
      const results = snap.results.get(experiment.id);
      if (results) {
        const summaries = summarise(results, experiment, snap.metrics);
        md.appendMarkdown(`| metric | arm | n | lift | 95% CI | chance to win |\n|---|---|---|---|---|---|\n`);
        for (const s of summaries) for (const a of s.arms) {
          md.appendMarkdown(`| ${a.key === "control" ? s.name : ""} | ${a.key} | ${a.n} | ${a.inference ? fmtLift(a.inference.lift) : "—"} | ${a.inference ? `${fmtLift(a.inference.ci_low)} … ${fmtLift(a.inference.ci_high)}` : "—"} | ${a.inference ? pct(a.inference.chance_to_win) : a.key === "control" ? "baseline" : "collecting"} |\n`);
        }
        const rec = recommend(summaries, srmCheck(results, experiment, feature).p, phantomVariants(results, feature));
        md.appendMarkdown(`\n**Verdict:** ${{ ship: `ship \`${rec.variantKey}\``, keep_control: "keep control", keep_running: "keep running", investigate: "investigate tracking first" }[rec.verdict]}. ${rec.reasons[rec.reasons.length - 1] ?? ""}\n\n`);
      }
      md.appendMarkdown(`[Open results](command:petri.openExperiment?${encodeURIComponent(JSON.stringify([experiment.id]))})`);
    }
    if (this.store.client) md.appendMarkdown(` · [Open in Flagsmith](${this.store.client.dashboardUrl}/project/${this.store.selection?.project.id}/environment/${this.store.selection?.environment.api_key}/features)`);
    return new vscode.Hover(md, range);
  }
}

// ---------------------------------------------------------------- diagnostics + quick fixes

const SEVERITY: Record<Finding["severity"], vscode.DiagnosticSeverity> = {
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
  info: vscode.DiagnosticSeverity.Information,
  hint: vscode.DiagnosticSeverity.Hint,
};

interface PetriDiagnostic extends vscode.Diagnostic { finding?: Finding }

export class Diagnostics implements vscode.Disposable {
  readonly collection = vscode.languages.createDiagnosticCollection("petri");
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly store: Store) {
    const run = (doc: vscode.TextDocument) => this.update(doc);
    this.disposables.push(
      vscode.workspace.onDidOpenTextDocument(run),
      vscode.workspace.onDidChangeTextDocument((e) => run(e.document)),
      vscode.workspace.onDidCloseTextDocument((d) => this.collection.delete(d.uri)),
      store.onDidChange(() => vscode.workspace.textDocuments.forEach(run)),
    );
    vscode.workspace.textDocuments.forEach(run);
  }

  update(doc: vscode.TextDocument): void {
    if (!SUPPORTED.includes(doc.languageId) || !this.store.selection || !this.store.snapshot.features.length) {
      this.collection.delete(doc.uri);
      return;
    }
    const text = doc.getText();
    const refs = scan(text);
    const findings = [...analyse(refs, fileFacts(text), this.store.snapshot), ...noEventSdk(doc.uri.path, refs, this.store.snapshot)];
    if (this.store.lock) {
      const running = new Set(this.store.snapshot.experiments.filter((e) => e.status === "running" || e.status === "paused").map((e) => e.id));
      findings.push(...codeDrift(this.store.lock, vscode.workspace.asRelativePath(doc.uri, false), text, running));
    }
    this.collection.set(doc.uri, findings.map((f) => {
      const line = doc.lineAt(Math.min(f.line, doc.lineCount - 1));
      const range = f.end >= 200
        ? new vscode.Range(line.lineNumber, line.firstNonWhitespaceCharacterIndex, line.lineNumber, line.text.length)
        : new vscode.Range(f.line, f.start, f.line, f.end);
      const d: PetriDiagnostic = new vscode.Diagnostic(range, f.message, SEVERITY[f.severity]);
      d.source = "Petri";
      d.code = f.code;
      d.finding = f;
      if (f.severity === "hint") d.tags = [vscode.DiagnosticTag.Unnecessary];
      return d;
    }));
  }

  dispose() { this.collection.dispose(); this.disposables.forEach((d) => d.dispose()); }
}

export class QuickFixes implements vscode.CodeActionProvider {
  static readonly kinds = [vscode.CodeActionKind.QuickFix];

  provideCodeActions(doc: vscode.TextDocument, _range: vscode.Range, ctx: vscode.CodeActionContext): vscode.CodeAction[] {
    const actions: vscode.CodeAction[] = [];
    for (const d of ctx.diagnostics as PetriDiagnostic[]) {
      const fix = d.finding?.fix;
      if (d.source !== "Petri" || !fix) continue;
      const action = new vscode.CodeAction(`Petri: ${fix.title}`, vscode.CodeActionKind.QuickFix);
      action.diagnostics = [d];
      action.isPreferred = true;
      if (fix.kind === "rename") {
        action.edit = new vscode.WorkspaceEdit();
        action.edit.replace(doc.uri, d.range, fix.replacement);
      } else {
        action.command = { title: fix.title, command: fix.command, arguments: [...fix.args, doc.uri] };
      }
      actions.push(action);
    }
    return actions;
  }
}

export function describeVariants(feature: Feature): string {
  return ["control", ...feature.multivariate_options.map(variantLabel)].join(", ");
}
