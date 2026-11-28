import * as vscode from "vscode";
import { featureOf, type Experiment } from "../api";
import { describeDecision, fmtLift, pct, phantomVariants, recommend, srmCheck, summarise, type MetricSummary } from "../insights";
import type { Store } from "../store";

/** One webview per experiment: honest results, and the actions that act on them. */
export class ResultsPanel {
  private static panels = new Map<number, ResultsPanel>();
  private readonly panel: vscode.WebviewPanel;
  private readonly sub: vscode.Disposable;

  static show(store: Store, experimentId: number) {
    const existing = ResultsPanel.panels.get(experimentId);
    if (existing) { existing.panel.reveal(); existing.render(); return; }
    ResultsPanel.panels.set(experimentId, new ResultsPanel(store, experimentId));
  }

  private constructor(private readonly store: Store, private readonly experimentId: number) {
    this.panel = vscode.window.createWebviewPanel("petri.results", "Experiment", vscode.ViewColumn.Beside, { enableScripts: true, enableCommandUris: true });
    this.panel.iconPath = new vscode.ThemeIcon("beaker");
    this.sub = store.onDidChange(() => this.render());
    this.panel.onDidDispose(() => { this.sub.dispose(); ResultsPanel.panels.delete(experimentId); });
    this.panel.webview.onDidReceiveMessage((m: { command: string }) => vscode.commands.executeCommand(m.command, this.experimentId));
    this.render();
  }

  private render() {
    const snap = this.store.snapshot;
    const e = snap.experiments.find((x) => x.id === this.experimentId);
    if (!e) { this.panel.webview.html = page("<p>Experiment not found in this environment.</p>"); return; }
    this.panel.title = e.name;
    const feature = snap.features.find((f) => f.id === featureOf(e));
    const results = snap.results.get(e.id) ?? null;
    const computation = this.store.computations.get(e.id);
    const summaries = results ? summarise(results, e, snap.metrics) : [];
    const phantoms = results && feature ? phantomVariants(results, feature) : [];
    const srm = results && feature ? srmCheck(results, e, feature) : { p: results?.srm_p_value ?? null, source: "flagsmith" as const };
    const rec = results ? recommend(summaries, srm.p, phantoms) : null;
    const exposed = summaries[0]?.arms.reduce((n, a) => n + a.n, 0) ?? 0;

    const actions: string[] = [];
    if (e.status === "created" || e.status === "paused") actions.push(button("petri.startExperiment", "▶ Start"));
    if (e.status === "running") actions.push(button("petri.refreshResults", "↻ Recompute results"), button("petri.pauseExperiment", "❚❚ Pause"));
    if (e.status === "running" || e.status === "paused") actions.push(button("petri.completeExperiment", "✓ Complete & roll out…", true));
    if (e.status === "completed") actions.push(button("petri.cleanupFlag", "🗑 Remove losing code path", true));

    const verdict = rec ? `
      <section class="verdict ${rec.verdict}">
        <div class="vh">${{ ship: `Ship <code>${esc(rec.variantKey ?? "")}</code>`, keep_control: "Keep control", keep_running: "Keep running", investigate: "Fix tracking first" }[rec.verdict]}</div>
        <ul>${rec.reasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>
        <div class="rule">Petri's rule: ship only at ≥95% chance to win on the primary metric, no guardrail likely hurt, no sample-ratio mismatch, no phantom arms.</div>
      </section>` : "";

    const body = `
      <header>
        <div class="title">${esc(e.name)} <span class="pill ${e.status}">${e.status}</span></div>
        <div class="sub">flag <code>${esc(feature?.name ?? "?")}</code> · ${e.started_at ? `started ${new Date(e.started_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}` : "not started"}${e.status === "completed" ? ` · ${esc(describeDecision(e, feature))}` : ""}</div>
        <p class="hyp">“${esc(e.hypothesis)}”</p>
        <div class="actions">${actions.join("")}</div>
      </header>
      ${verdict}
      ${(() => {
        const checks = this.store.health?.get(e.id) ?? [];
        if (!checks.length) return "";
        const icon = { pass: "✓", warn: "⚠", fail: "✖", "n/a": "·" } as const;
        return `<section class="health"><div class="vh">Health</div><table>${checks.map((c) => `<tr class="${c.status}"><td>${icon[c.status]}</td><td>${esc(c.label)}</td><td>${esc(c.detail)}</td></tr>`).join("")}</table></section>`;
      })()}
      <section class="facts">
        <div><b>${exposed}</b><span>identities exposed</span></div>
        <div><b>${srm.p === null ? "n/a" : srm.p < 0.001 ? "mismatch" : "ok"}</b><span>${srm.p === null ? "traffic split check needs 100 exposures" : `traffic split check, p = ${srm.p.toFixed(3)}${srm.source === "petri" ? " (Petri's chi-square; Flagsmith reports none while running)" : ""}`}</span></div>
        <div><b>${computation?.as_of ? timeAgo(computation.as_of) : "never"}</b><span>results computed</span></div>
      </section>
      ${phantoms.length ? `<section class="alert">⚠ Phantom arm${phantoms.length > 1 ? "s" : ""} ${phantoms.map((p) => `<code>${esc(p)}</code>`).join(", ")}: exposures were sent with a value that isn't a variant key. Those identities are split off and skew the comparison.</section>` : ""}
      ${summaries.map((s, i) => metricCard(s, i === 0)).join("") || `<p class="muted">No results yet. ${e.started_at ? "Results appear once Flagsmith has computed them (recompute at most every 5 minutes)." : "Start the experiment to begin collecting exposures."}</p>`}
    `;
    this.panel.webview.html = page(body);
  }
}

function metricCard(s: MetricSummary, primary: boolean): string {
  const arms = s.arms.filter((a) => a.key !== "control");
  const control = s.arms.find((a) => a.key === "control");
  const lo = Math.min(-0.1, ...arms.map((a) => a.inference?.ci_low ?? 0));
  const hi = Math.max(0.1, ...arms.map((a) => a.inference?.ci_high ?? 0));
  const x = (v: number) => 12 + ((v - lo) / (hi - lo)) * 476;
  const rows = arms.map((a, i) => {
    const y = 22 + i * 30;
    if (!a.inference) return `<text x="12" y="${y + 4}" class="muted">${esc(a.key)}: collecting data (needs 50 identities and 5 conversions per arm)</text>`;
    const good = a.inference.ci_low > 0, bad = a.inference.ci_high < 0;
    return `<line x1="${x(a.inference.ci_low)}" x2="${x(a.inference.ci_high)}" y1="${y}" y2="${y}" class="ci ${good ? "good" : bad ? "bad" : ""}"/>
      <circle cx="${x(a.inference.lift)}" cy="${y}" r="5" class="pt ${good ? "good" : bad ? "bad" : ""}"/>
      <text x="${x(a.inference.ci_high) + 8}" y="${y + 4}">${esc(a.key)} ${fmtLift(a.inference.lift)}</text>`;
  }).join("");
  const h = 30 + arms.length * 30;
  const fmt = (v: number) => (s.aggregation === "occurrence" ? pct(v) : v.toFixed(2));
  return `
    <section class="card">
      <div class="mh"><b>${esc(s.name)}</b> ${primary ? '<span class="tag">primary</span>' : `<span class="tag g">guardrail · ${esc(s.expected.replace("_", " "))}</span>`} <span class="muted">event <code>${esc(s.event)}</code> · ${esc(s.aggregation)}</span></div>
      <svg viewBox="0 0 640 ${h}" width="100%" height="${h}" role="img" aria-label="Lift vs control with 95% credible interval">
        <line x1="${x(0)}" x2="${x(0)}" y1="4" y2="${h - 4}" class="zero"/>
        <text x="${x(0) + 4}" y="12" class="muted">0 (control)</text>
        ${rows}
      </svg>
      <table>
        <tr><th>arm</th><th>identities</th><th>${s.aggregation === "occurrence" ? "converted" : "mean"}</th><th>lift</th><th>95% CI</th><th>chance to win</th><th title="How much worse than control this arm is on average, in the cases where it is worse">expected loss</th></tr>
        ${control ? `<tr><td>control</td><td>${control.n}</td><td>${fmt(control.mean)}</td><td>—</td><td>—</td><td>baseline</td></tr>` : ""}
        ${arms.map((a) => `<tr><td>${esc(a.key)}</td><td>${a.n}</td><td>${fmt(a.mean)}</td><td>${a.inference ? fmtLift(a.inference.lift) : "—"}</td><td>${a.inference ? `${fmtLift(a.inference.ci_low)} … ${fmtLift(a.inference.ci_high)}` : "—"}</td><td>${a.inference ? `<b>${pct(a.inference.chance_to_win)}</b>` : "collecting"}</td><td>${a.expectedLoss !== null ? `${(a.expectedLoss * 100).toFixed(2)}%` : "—"}</td></tr>`).join("")}
      </table>
    </section>`;
}

function button(command: string, label: string, primary = false) {
  return `<button class="${primary ? "primary" : ""}" onclick="vscode.postMessage({command:'${command}'})">${label}</button>`;
}

function timeAgo(iso: string) {
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`;
}

export function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function page(body: string) {
  return `<!doctype html><html><head><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
  <style>
    .health table{border-collapse:collapse;width:100%;font-size:12px}.health td{padding:3px 6px;border-bottom:1px solid var(--vscode-editorWidget-border)}.health tr.fail td:first-child{color:var(--vscode-errorForeground)}.health tr.warn td:first-child{color:var(--vscode-editorWarning-foreground)}.health tr.pass td:first-child{color:var(--vscode-testing-iconPassed)}
    body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); padding: 8px 18px 40px; max-width: 900px; }
    code { font-family: var(--vscode-editor-font-family); background: var(--vscode-textCodeBlock-background); padding: 1px 4px; border-radius: 3px; }
    .title { font-size: 1.5em; font-weight: 600; display: flex; gap: 10px; align-items: center; }
    .sub, .muted { color: var(--vscode-descriptionForeground); }
    .hyp { font-style: italic; margin: 10px 0 12px; }
    .pill { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .04em; border-radius: 10px; padding: 2px 8px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
    .pill.running { background: var(--vscode-testing-iconPassed); color: #fff; }
    .actions { display: flex; gap: 8px; flex-wrap: wrap; }
    button { font: inherit; border: 1px solid var(--vscode-button-border, transparent); border-radius: 4px; padding: 5px 12px; cursor: pointer; background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
    button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
    .verdict { margin: 18px 0; border-left: 4px solid var(--vscode-charts-blue); padding: 10px 14px; background: var(--vscode-editorWidget-background); border-radius: 4px; }
    .verdict.ship { border-color: var(--vscode-testing-iconPassed); }
    .verdict.investigate, .verdict.keep_control { border-color: var(--vscode-editorError-foreground); }
    .verdict .vh { font-size: 1.2em; font-weight: 600; }
    .verdict ul { margin: 6px 0; padding-left: 18px; }
    .verdict .rule { font-size: 12px; color: var(--vscode-descriptionForeground); }
    .facts { display: flex; gap: 12px; margin: 12px 0; }
    .facts div { flex: 1; background: var(--vscode-editorWidget-background); border-radius: 6px; padding: 10px 12px; display: flex; flex-direction: column; }
    .facts b { font-size: 1.4em; font-variant-numeric: tabular-nums; }
    .facts span { color: var(--vscode-descriptionForeground); font-size: 12px; }
    .alert { border: 1px solid var(--vscode-editorError-foreground); border-radius: 6px; padding: 10px 12px; margin: 12px 0; }
    .card { background: var(--vscode-editorWidget-background); border-radius: 6px; padding: 12px 14px; margin: 12px 0; }
    .mh { margin-bottom: 6px; display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
    .tag { font-size: 11px; border-radius: 8px; padding: 1px 7px; background: var(--vscode-charts-blue); color: #fff; }
    .tag.g { background: var(--vscode-charts-purple); }
    svg text { fill: var(--vscode-foreground); font-size: 12px; font-family: var(--vscode-font-family); }
    svg text.muted { fill: var(--vscode-descriptionForeground); }
    .zero { stroke: var(--vscode-descriptionForeground); stroke-dasharray: 3 3; }
    .ci { stroke: var(--vscode-charts-blue); stroke-width: 4; stroke-linecap: round; opacity: .55; }
    .pt { fill: var(--vscode-charts-blue); }
    .ci.good, .pt.good { stroke: var(--vscode-testing-iconPassed); fill: var(--vscode-testing-iconPassed); }
    .ci.bad, .pt.bad { stroke: var(--vscode-editorError-foreground); fill: var(--vscode-editorError-foreground); }
    table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; margin-top: 6px; }
    th, td { text-align: left; padding: 4px 8px; border-bottom: 1px solid var(--vscode-editorWidget-border, #8883); }
    th { color: var(--vscode-descriptionForeground); font-weight: 500; font-size: 12px; }
  </style></head><body>${body}<script>const vscode = acquireVsCodeApi();</script></body></html>`;
}
