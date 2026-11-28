import * as vscode from "vscode";
import type Anthropic from "@anthropic-ai/sdk";
import type { Approvals } from "../approval";
import type { Operations } from "../operations";
import { scan } from "../scanner";
import type { Store } from "../store";
import { featureOf } from "../api";
import { verifyCommand, runVerify } from "../verify";

type Tool = Anthropic.Beta.BetaTool;

const str = (description: string) => ({ type: "string", description });

/** Tool definitions are static so the prompt cache prefix stays byte-identical. */
export const TOOLS: Tool[] = [
  {
    name: "workspace_context",
    description: "Current Flagsmith environment (flags, variants, experiments with status, metrics and the events they count, whether events are stored), every event name tracked in the code, the file open in the editor with the user's selection, and Petri's diagnostics for it. Call this first.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "read_file",
    description: "Read a workspace file (path relative to the workspace root). Returns it with line numbers.",
    input_schema: { type: "object", properties: { path: str("Workspace-relative path") }, required: ["path"], additionalProperties: false },
  },
  {
    name: "find_references",
    description: "Find every place in the workspace that reads a flag or tracks an event with this exact name.",
    input_schema: { type: "object", properties: { name: str("Flag or event name") }, required: ["name"], additionalProperties: false },
  },
  {
    name: "create_flag",
    description: "Create a multivariate flag for an experiment. The control value is what everyone sees outside the experiment. Every variant needs a short snake_case key. Requires the user's approval in the editor.",
    input_schema: {
      type: "object",
      properties: {
        name: str("snake_case flag name"),
        description: str("One sentence: what the flag changes"),
        control_value: str("Value served to control"),
        variants: { type: "array", items: { type: "object", properties: { key: str("snake_case variant key"), value: str("Value served to this variant") }, required: ["key", "value"], additionalProperties: false } },
        reason: str("Why, in one sentence, shown in the approval dialog"),
      },
      required: ["name", "control_value", "variants", "reason"],
      additionalProperties: false,
    },
  },
  {
    name: "create_metric",
    description: "Create an experiment metric that counts an SDK event. aggregation: occurrence (did the identity do it at least once: conversion rate), count, sum or mean (of the event value). Reuses an existing metric for the same event. Requires approval.",
    input_schema: {
      type: "object",
      properties: {
        name: str("Human name, e.g. 'Checkout conversion'"),
        event: str("Exact event name passed to trackEvent (case-sensitive)"),
        aggregation: { type: "string", enum: ["occurrence", "count", "sum", "mean"] },
        direction: { type: "string", enum: ["up", "down", "informational"] },
        description: str("What it measures"),
        reason: str("Why, shown in the approval dialog"),
      },
      required: ["name", "event", "aggregation", "direction", "reason"],
      additionalProperties: false,
    },
  },
  {
    name: "create_experiment",
    description: "Create an experiment on a multivariate flag. The first metric is the primary metric; others are guardrails (use not_decrease / not_increase). Split defaults to even. Requires approval. Does not start it.",
    input_schema: {
      type: "object",
      properties: {
        flag: str("Flag name"),
        name: str("Experiment name"),
        hypothesis: str("Because X, we believe Y will change metric Z"),
        metrics: { type: "array", items: { type: "object", properties: { event: str("Event the metric counts"), expected_direction: { type: "string", enum: ["increase", "decrease", "not_increase", "not_decrease"] } }, required: ["event", "expected_direction"], additionalProperties: false } },
        rollout_percentage: { type: "number", description: "Share of identities enrolled, 0-100 (default 100)" },
        reason: str("Why, shown in the approval dialog"),
      },
      required: ["flag", "name", "hypothesis", "metrics", "reason"],
      additionalProperties: false,
    },
  },
  {
    name: "start_experiment",
    description: "Start serving variants to real users. Only after the code that reads the flag and tracks the metric events is in place. Requires approval.",
    input_schema: { type: "object", properties: { experiment_id: { type: "integer" }, reason: str("Shown in the approval dialog") }, required: ["experiment_id", "reason"], additionalProperties: false },
  },
  {
    name: "pause_experiment",
    description: "Pause an experiment (e.g. measurement is broken). Requires approval.",
    input_schema: { type: "object", properties: { experiment_id: { type: "integer" }, reason: str("Shown in the approval dialog") }, required: ["experiment_id", "reason"], additionalProperties: false },
  },
  {
    name: "experiment_report",
    description: "Results for an experiment: per-metric lift, 95% credible interval and chance to win per arm, sample-ratio mismatch, phantom arms, and Petri's deterministic decision (ship / keep_control / keep_running / investigate). recompute=true asks Flagsmith to recompute first (at most every 5 minutes).",
    input_schema: { type: "object", properties: { experiment_id: { type: "integer" }, recompute: { type: "boolean" } }, required: ["experiment_id"], additionalProperties: false },
  },
  {
    name: "complete_experiment",
    description: "End an experiment and decide what everyone gets: 'variant' (with variant_key), 'control', or 'disable'. Follow Petri's decision from experiment_report; the user sees a warning if you don't. Requires approval.",
    input_schema: {
      type: "object",
      properties: { experiment_id: { type: "integer" }, decision: { type: "string", enum: ["variant", "control", "disable"] }, variant_key: str("Required for decision=variant"), reason: str("Shown in the approval dialog") },
      required: ["experiment_id", "decision", "reason"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_code_edit",
    description: "Propose new full contents for one workspace file. The user reviews a diff and applies or rejects it. Change only what the task needs and keep the file's style. Use it to wire a flag in, add trackEvent calls, fix measurement bugs, or remove a finished experiment's losing code path.",
    input_schema: {
      type: "object",
      properties: { path: str("Workspace-relative path"), new_content: str("Complete new file contents"), summary: str("What changed and why, one or two sentences") },
      required: ["path", "new_content", "summary"],
      additionalProperties: false,
    },
  },
  {
    name: "enable_event_storage",
    description: "Store SDK events in the Flagsmith database for this environment (needed before any experiment can get results). Requires approval.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
];

export interface ToolEvent { id: string; name: string; summary: string; status: "running" | "done" | "declined" | "error"; detail?: string }

export class ToolBox {
  constructor(private readonly store: Store, private readonly ops: Operations, private readonly approvals: Approvals) {}

  summarise(name: string, input: Record<string, unknown>): string {
    switch (name) {
      case "workspace_context": return "Reading your Flagsmith environment and editor";
      case "read_file": return `Reading ${input.path}`;
      case "find_references": return `Finding references to "${input.name}"`;
      case "create_flag": return `Create flag ${input.name}`;
      case "create_metric": return `Create metric “${input.name}” on event "${input.event}"`;
      case "create_experiment": return `Create experiment “${input.name}”`;
      case "start_experiment": return `Start experiment #${input.experiment_id}`;
      case "pause_experiment": return `Pause experiment #${input.experiment_id}`;
      case "experiment_report": return `${input.recompute ? "Recompute and read" : "Read"} results of #${input.experiment_id}`;
      case "complete_experiment": return `Complete #${input.experiment_id} → ${input.decision}${input.variant_key ? ` ${input.variant_key}` : ""}`;
      case "propose_code_edit": return `Edit ${input.path}`;
      case "enable_event_storage": return "Enable event storage";
      default: return name;
    }
  }

  async run(name: string, input: Record<string, unknown>): Promise<string> {
    const s = (k: string) => String(input[k] ?? "");
    switch (name) {
      case "workspace_context": return this.context();
      case "read_file": {
        const text = await this.readFile(s("path"));
        return text.split("\n").map((l, i) => `${String(i + 1).padStart(4)}  ${l}`).join("\n");
      }
      case "find_references": return this.findReferences(s("name"));
      case "create_flag": {
        const f = await this.ops.createFlag("copilot", { name: s("name"), description: s("description"), control: s("control_value"), variants: input.variants as { key: string; value: string }[] }, s("reason"));
        return `Created flag ${f.name} (id ${f.id}) with variants control, ${(input.variants as { key: string }[]).map((v) => v.key).join(", ")}.`;
      }
      case "create_metric": {
        const m = await this.ops.createMetric("copilot", { name: s("name"), event: s("event"), aggregation: input.aggregation as never, direction: input.direction as never, description: s("description") }, s("reason"));
        return `Metric ${m.name} (id ${m.id}) counts event "${m.definition.event}".`;
      }
      case "create_experiment": {
        const e = await this.ops.createExperiment("copilot", { flag: s("flag"), name: s("name"), hypothesis: s("hypothesis"), metrics: input.metrics as never, rollout_percentage: input.rollout_percentage as number | undefined }, s("reason"));
        return `Created experiment #${e.id} “${e.name}” (status ${e.status}). It isn't serving variants until started.`;
      }
      case "start_experiment": {
        const e = await this.ops.start("copilot", Number(input.experiment_id), s("reason"));
        return `Experiment #${e.id} is ${e.status}.`;
      }
      case "pause_experiment": {
        const e = await this.ops.pause("copilot", Number(input.experiment_id), s("reason"));
        return `Experiment #${e.id} is ${e.status}.`;
      }
      case "experiment_report": {
        const id = Number(input.experiment_id);
        const note = input.recompute ? await this.ops.refreshResults(id) : "";
        return `${note}\n${this.ops.report(id).text}`.trim();
      }
      case "complete_experiment": {
        const e = await this.ops.complete("copilot", Number(input.experiment_id), input.decision as never, input.variant_key as string | undefined, s("reason"));
        return `Experiment #${e.id} is ${e.status}; decision ${e.rollout_decision}. The losing code path can now be removed.`;
      }
      case "propose_code_edit": {
        const uri = this.resolve(s("path"));
        const before = await vscode.workspace.fs.readFile(uri).then((b) => b, () => null);
        const ok = await this.approvals.approveEdit({ actor: "copilot", title: `Edit ${s("path")}`, uri, newText: s("new_content"), why: s("summary") });
        if (!ok) return "The user rejected this edit. Ask what they'd like changed before trying again.";
        // Prove the project still works with the edit; undo it if not.
        const verified = await this.verifyAfterEdit(uri, before);
        await this.store.scanWorkspaceEvents();
        return verified ? `Applied the edit to ${s("path")}. ${verified}` : `Applied the edit to ${s("path")}.`;
      }
      case "enable_event_storage":
        await this.ops.enableWarehouse("copilot");
        return "Events for this environment are now stored in the Flagsmith database.";
      default:
        throw new Error(`Unknown tool ${name}`);
    }
  }

  /** Runs the project's own checks after an edit; on failure restores the file. Returns a note for the copilot, or "" if there is nothing to run. */
  private async verifyAfterEdit(uri: vscode.Uri, before: Uint8Array | null): Promise<string> {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri;
    if (!root) return "";
    // The nearest package.json between the file and the workspace root.
    let dir = vscode.Uri.joinPath(uri, "..");
    let pkg: string | null = null;
    for (let i = 0; i < 10; i++) {
      pkg = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(dir, "package.json")).then((b) => new TextDecoder().decode(b), () => null);
      if (pkg || dir.path === root.path || dir.path.length <= root.path.length) break;
      dir = vscode.Uri.joinPath(dir, "..");
    }
    const cmd = verifyCommand(pkg, vscode.workspace.getConfiguration("petri").get<string>("verifyCommand"));
    if (!cmd) return "No test command to verify with (set petri.verifyCommand to add one).";
    const cwd = pkg ? dir.fsPath : root.fsPath;
    const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Petri: verifying the edit (${cmd})…` }, async () => runVerify(cmd, cwd));
    if (result.ok) return `Verified: \`${cmd}\` passes with the edit.`;
    if (before) await vscode.workspace.fs.writeFile(uri, before);
    else await vscode.workspace.fs.delete(uri).then(undefined, () => undefined);
    void vscode.window.showWarningMessage(`Petri reverted the edit to ${vscode.workspace.asRelativePath(uri)}: \`${cmd}\` failed with it.`);
    return `BUT \`${cmd}\` failed with the edit, so Petri reverted the file. Output:\n${result.tail}\nFix the proposal and try again; don't claim the change was made.`;
  }

  private resolve(path: string): vscode.Uri {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri;
    if (!root) throw new Error("Open a folder first.");
    const clean = path.replace(/^\/+/, "");
    if (clean.split("/").includes("..")) throw new Error("Paths must stay inside the workspace.");
    return vscode.Uri.joinPath(root, clean);
  }

  private async readFile(path: string): Promise<string> {
    const uri = this.resolve(path);
    const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    return open ? open.getText() : new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
  }

  private async findReferences(name: string): Promise<string> {
    const cfg = vscode.workspace.getConfiguration("petri");
    const files = await vscode.workspace.findFiles(cfg.get<string>("include")!, cfg.get<string>("exclude"), 3000);
    const hits: string[] = [];
    for (const uri of files) {
      const text = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
      const lines = text.split("\n");
      for (const r of scan(text)) if (r.name === name) hits.push(`${vscode.workspace.asRelativePath(uri)}:${r.line + 1}  [${r.method}]  ${lines[r.line].trim()}`);
    }
    return hits.length ? hits.join("\n") : `No references to "${name}".`;
  }

  private context(): string {
    const sel = this.store.selection;
    if (!sel) return "Not connected to an environment. Ask the user to run 'Petri: Connect' and select an environment.";
    const snap = this.store.snapshot;
    const out: string[] = [`Flagsmith ${this.store.client?.apiUrl} — project “${sel.project.name}”, environment “${sel.environment.name}”.`];
    out.push(`Event storage: ${snap.warehouseEnabled === false ? "NOT enabled (events are rejected)" : snap.warehouseEnabled ? "enabled" : "unknown"}.`);
    out.push("Flags:");
    for (const f of snap.features) {
      const st = snap.states.get(f.id);
      out.push(`- ${f.name} [${f.type.toLowerCase()}] ${st?.enabled ? "on" : "off"}, value ${JSON.stringify(st?.feature_state_value ?? f.initial_value)}${f.multivariate_options.length ? `; variants: ${f.multivariate_options.map((o) => `${o.key ?? "(NO KEY)"}=${JSON.stringify(o.string_value ?? o.integer_value ?? o.boolean_value)}`).join(", ")}` : ""}`);
    }
    out.push("Experiments:");
    for (const e of snap.experiments) out.push(`- #${e.id} “${e.name}” on ${snap.features.find((f) => f.id === featureOf(e))?.name} — ${e.status}; metrics: ${(e.metrics ?? []).map((m) => `${m.metric_name} (${m.expected_direction})`).join(", ")}`);
    if (!snap.experiments.length) out.push("- none");
    out.push("Metrics:");
    for (const m of snap.metrics) out.push(`- #${m.id} ${m.name}: ${m.aggregation} of event "${m.definition.event}", ${m.direction}`);
    if (!snap.metrics.length) out.push("- none");
    out.push(`Events tracked anywhere in the code: ${[...snap.trackedEvents].map((e) => `"${e}"`).join(", ") || "none"}`);
    const editor = vscode.window.activeTextEditor;
    if (editor) {
      const path = vscode.workspace.asRelativePath(editor.document.uri);
      out.push(`Open file: ${path} (${editor.document.languageId})`);
      if (!editor.selection.isEmpty) out.push(`Selected lines ${editor.selection.start.line + 1}-${editor.selection.end.line + 1}:\n${editor.document.getText(editor.selection)}`);
      const diags = vscode.languages.getDiagnostics(editor.document.uri).filter((d) => d.source === "Petri");
      if (diags.length) out.push(`Petri diagnostics in ${path}:\n${diags.map((d) => `- line ${d.range.start.line + 1} ${d.code}: ${d.message}`).join("\n")}`);
    }
    return out.join("\n");
  }
}
