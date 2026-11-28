// Every change Petri makes — to Flagsmith or to your code — goes through here.
// A change is shown in full (the exact HTTP request, or a diff), a human
// approves or rejects it, and the outcome is appended to .petri/audit.jsonl.

import * as vscode from "vscode";
import type { PlannedRequest } from "./api";

export type Actor = "you" | "copilot";

export interface AuditEntry {
  at: string;
  actor: Actor;
  action: string;
  approved: boolean;
  request?: PlannedRequest;
  file?: string;
  note?: string;
}

export class Approvals {
  readonly log = vscode.window.createOutputChannel("Petri", { log: true });
  private readonly decided = new vscode.EventEmitter<AuditEntry>();
  readonly onDidDecide = this.decided.event;

  /** Ask before an API write. Returns true only on an explicit "Approve". */
  async approveRequest(opts: { actor: Actor; title: string; why?: string; warning?: string; request: PlannedRequest; approveLabel?: string }): Promise<boolean> {
    const lines = [
      opts.why ? `${opts.why}\n` : "",
      opts.warning ? `⚠ ${opts.warning}\n` : "",
      `${opts.request.method} ${opts.request.path}`,
      opts.request.body !== undefined ? JSON.stringify(opts.request.body, null, 2) : "",
    ].filter(Boolean);
    const approve = opts.approveLabel ?? "Approve";
    const pick = await vscode.window.showWarningMessage(
      `${opts.actor === "copilot" ? "Copilot wants to: " : ""}${opts.title}`,
      { modal: true, detail: lines.join("\n") },
      approve,
    );
    const approved = pick === approve;
    await this.record({ at: new Date().toISOString(), actor: opts.actor, action: opts.title, approved, request: opts.request, note: opts.warning });
    return approved;
  }

  /** Show a proposed file change as a diff and ask before applying it. */
  async approveEdit(opts: { actor: Actor; title: string; uri: vscode.Uri; newText: string; why?: string }): Promise<boolean> {
    const doc = await vscode.workspace.openTextDocument(opts.uri);
    const proposed = ProposedContent.register(opts.uri, opts.newText);
    await vscode.commands.executeCommand("vscode.diff", opts.uri, proposed, `${vscode.workspace.asRelativePath(opts.uri)} ↔ Petri proposal`, { preview: true });
    const pick = await vscode.window.showWarningMessage(
      `${opts.actor === "copilot" ? "Copilot wants to: " : ""}${opts.title}`,
      { modal: true, detail: `${opts.why ?? ""}\n\nThe diff is open beside this dialog. Applying uses a normal editor edit, so Undo works.` },
      "Apply change",
    );
    const approved = pick === "Apply change";
    if (approved) {
      const edit = new vscode.WorkspaceEdit();
      edit.replace(opts.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), opts.newText);
      await vscode.workspace.applyEdit(edit);
      await doc.save();
    }
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    await this.record({ at: new Date().toISOString(), actor: opts.actor, action: opts.title, approved, file: vscode.workspace.asRelativePath(opts.uri) });
    return approved;
  }

  async record(entry: AuditEntry): Promise<void> {
    this.log.info(`${entry.approved ? "APPROVED" : "REJECTED"} [${entry.actor}] ${entry.action}${entry.request ? ` — ${entry.request.method} ${entry.request.path}` : ""}${entry.file ? ` — ${entry.file}` : ""}`);
    this.decided.fire(entry);
    const root = vscode.workspace.workspaceFolders?.[0]?.uri;
    if (!root) return;
    const file = vscode.Uri.joinPath(root, ".petri", "audit.jsonl");
    let existing = "";
    try { existing = new TextDecoder().decode(await vscode.workspace.fs.readFile(file)); } catch { /* first entry */ }
    await vscode.workspace.fs.writeFile(file, new TextEncoder().encode(existing + JSON.stringify(entry) + "\n"));
  }
}

/** Serves proposed file contents to the diff editor under the petri-proposal: scheme. */
export class ProposedContent implements vscode.TextDocumentContentProvider {
  static readonly scheme = "petri-proposal";
  private static readonly contents = new Map<string, string>();
  private static counter = 0;

  static register(original: vscode.Uri, text: string): vscode.Uri {
    const uri = vscode.Uri.from({ scheme: ProposedContent.scheme, path: original.path, query: String(++ProposedContent.counter) });
    ProposedContent.contents.set(uri.toString(), text);
    return uri;
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return ProposedContent.contents.get(uri.toString()) ?? "";
  }
}
