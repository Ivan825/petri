import * as vscode from "vscode";
import type { Agent } from "./agent";

/** The sidebar chat. All rendering happens in the webview; this class relays events. */
export class CopilotView implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private pending: string | null = null;

  constructor(private readonly agent: Agent) {}

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.html = HTML;
    view.webview.onDidReceiveMessage((m: { type: string; text?: string }) => {
      if (m.type === "send" && m.text) void this.ask(m.text);
      if (m.type === "stop") this.agent.stop();
      if (m.type === "reset") { this.agent.reset(); this.post({ type: "reset" }); }
      if (m.type === "ready" && this.pending) { const t = this.pending; this.pending = null; void this.ask(t); }
    });
  }

  /** Opens the panel and sends a prompt, e.g. from "Turn selection into experiment". */
  async askFromCommand(text: string) {
    await vscode.commands.executeCommand("petri.copilot.focus");
    if (!this.view) { this.pending = text; return; }
    await this.ask(text);
  }

  private async ask(text: string) {
    if (this.agent.busy) { void vscode.window.showInformationMessage("Petri is still working on the last request."); return; }
    this.post({ type: "user", text });
    this.post({ type: "busy", busy: true });
    await this.agent.send(text, {
      text: (delta) => this.post({ type: "delta", text: delta }),
      tool: (event) => this.post({ type: "tool", event }),
      done: () => this.post({ type: "busy", busy: false }),
      error: (message) => { this.post({ type: "error", text: message }); this.post({ type: "busy", busy: false }); },
    });
  }

  private post(msg: unknown) { void this.view?.webview.postMessage(msg); }
}

const HTML = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
<style>
  :root { color-scheme: light dark; }
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); margin: 0; padding: 0; display: flex; flex-direction: column; height: 100vh; }
  #log { flex: 1; overflow-y: auto; padding: 10px 12px; }
  .msg { margin: 0 0 12px; line-height: 1.5; }
  .user { background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); border-radius: 6px; padding: 6px 10px; }
  .assistant p { margin: 0 0 6px; }
  .assistant ul { margin: 0 0 6px; padding-left: 18px; }
  code { font-family: var(--vscode-editor-font-family); font-size: .92em; background: var(--vscode-textCodeBlock-background); padding: 0 3px; border-radius: 3px; }
  pre { background: var(--vscode-textCodeBlock-background); padding: 8px; border-radius: 4px; overflow-x: auto; }
  .tool { display: flex; gap: 8px; align-items: flex-start; border-left: 3px solid var(--vscode-charts-blue); padding: 4px 8px; margin: 0 0 8px; background: var(--vscode-editorWidget-background); border-radius: 0 4px 4px 0; font-size: 12px; }
  .tool.done { border-color: var(--vscode-testing-iconPassed); }
  .tool.declined { border-color: var(--vscode-charts-orange); }
  .tool.error { border-color: var(--vscode-editorError-foreground); }
  .tool .icon { width: 14px; text-align: center; }
  .tool details summary { cursor: pointer; }
  .tool pre { white-space: pre-wrap; margin: 4px 0 0; font-size: 11px; max-height: 160px; }
  .err { color: var(--vscode-editorError-foreground); }
  .chips { display: flex; flex-direction: column; gap: 6px; padding: 4px 0 10px; }
  .chip { text-align: left; font: inherit; cursor: pointer; border: 1px solid var(--vscode-button-border, var(--vscode-input-border, #8884)); background: transparent; color: var(--vscode-foreground); border-radius: 6px; padding: 6px 10px; }
  .chip:hover { background: var(--vscode-list-hoverBackground); }
  .intro { color: var(--vscode-descriptionForeground); margin-bottom: 8px; }
  form { border-top: 1px solid var(--vscode-panel-border, #8884); padding: 8px; display: flex; flex-direction: column; gap: 6px; }
  textarea { font: inherit; resize: none; min-height: 52px; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); border-radius: 4px; padding: 6px; }
  .row { display: flex; gap: 6px; justify-content: flex-end; align-items: center; }
  .row .status { flex: 1; color: var(--vscode-descriptionForeground); font-size: 12px; }
  button.b { font: inherit; cursor: pointer; border: none; border-radius: 4px; padding: 4px 12px; background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  button.s { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  .dots::after { content: "…"; animation: d 1.2s steps(4) infinite; }
  @keyframes d { 0% { content: ""; } 25% { content: "."; } 50% { content: ".."; } 75% { content: "..."; } }
</style></head><body>
<div id="log">
  <div class="intro"><b>Experiment Copilot</b><br>I set up, watch and finish experiments on your Flagsmith. Every change to Flagsmith or your code opens an approval in the editor first.</div>
  <div class="chips" id="chips">
    <button class="chip">Turn my selection into an experiment</button>
    <button class="chip">Is any running experiment measuring correctly?</button>
    <button class="chip">How is the running experiment doing? Should we ship?</button>
    <button class="chip">Ship the winner and remove the losing code</button>
  </div>
</div>
<form id="f">
  <textarea id="q" placeholder="Ask Petri… (Enter to send, Shift+Enter for a new line)"></textarea>
  <div class="row"><span class="status" id="st"></span><button type="button" class="b s" id="new">New chat</button><button type="button" class="b s" id="stop" hidden>Stop</button><button class="b" id="go">Send</button></div>
</form>
<script>
const vscode = acquireVsCodeApi();
const log = document.getElementById('log'), q = document.getElementById('q'), st = document.getElementById('st');
let current = null, buffer = '';
const tools = new Map();
function esc(s) { return s.replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }
function md(s) {
  const parts = s.split(/\`\`\`[a-z]*\\n?/);
  return parts.map((p, i) => i % 2 ? '<pre><code>' + esc(p) + '</code></pre>' : p.split(/\\n{2,}/).map(block => {
    const lines = block.split('\\n');
    if (lines.every(l => /^\\s*[-*] /.test(l) || !l.trim())) return '<ul>' + lines.filter(l => l.trim()).map(l => '<li>' + inline(l.replace(/^\\s*[-*] /, '')) + '</li>').join('') + '</ul>';
    return '<p>' + lines.map(inline).join('<br>') + '</p>';
  }).join('')).join('');
}
function inline(s) { return esc(s).replace(/\`([^\`]+)\`/g, '<code>$1</code>').replace(/\\*\\*([^*]+)\\*\\*/g, '<b>$1</b>'); }
function scroll() { log.scrollTop = log.scrollHeight; }
function add(cls, html) { const d = document.createElement('div'); d.className = 'msg ' + cls; d.innerHTML = html; log.appendChild(d); scroll(); return d; }
function send(text) { if (!text.trim()) return; document.getElementById('chips')?.remove(); vscode.postMessage({ type: 'send', text }); }
document.querySelectorAll('.chip').forEach(c => c.onclick = () => send(c.textContent));
document.getElementById('f').onsubmit = e => { e.preventDefault(); send(q.value); q.value = ''; };
q.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(q.value); q.value = ''; } };
document.getElementById('stop').onclick = () => vscode.postMessage({ type: 'stop' });
document.getElementById('new').onclick = () => vscode.postMessage({ type: 'reset' });
const ICON = { running: '◌', done: '✓', declined: '✕', error: '!' };
window.addEventListener('message', ({ data: m }) => {
  if (m.type === 'user') { add('user', esc(m.text)); current = null; }
  if (m.type === 'delta') { if (!current) { current = add('assistant', ''); buffer = ''; } buffer += m.text; current.innerHTML = md(buffer); scroll(); }
  if (m.type === 'tool') {
    current = null;
    let el = tools.get(m.event.id);
    if (!el) { el = document.createElement('div'); log.appendChild(el); tools.set(m.event.id, el); }
    const e = m.event;
    el.className = 'tool ' + e.status;
    el.innerHTML = '<span class="icon">' + ICON[e.status] + '</span><div>' + (e.detail ? '<details><summary>' + esc(e.summary) + (e.status === 'running' ? ' <span class="dots"></span>' : '') + '</summary><pre>' + esc(e.detail) + '</pre></details>' : esc(e.summary) + (e.status === 'running' ? ' <span class="dots"></span>' : '') + (e.status === 'running' && /^(Create|Start|Pause|Complete|Edit|Enable)/.test(e.summary) ? '<br><span style="opacity:.7">waiting for your approval</span>' : '')) + '</div>';
    scroll();
  }
  if (m.type === 'error') { current = null; add('err', esc(m.text)); }
  if (m.type === 'busy') { document.getElementById('stop').hidden = !m.busy; document.getElementById('go').disabled = m.busy; st.innerHTML = m.busy ? '<span class="dots">Working</span>' : ''; if (!m.busy) current = null; }
  if (m.type === 'reset') { log.innerHTML = ''; tools.clear(); current = null; }
});
vscode.postMessage({ type: 'ready' });
</script></body></html>`;
