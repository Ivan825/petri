// Petri as an MCP server (stdio), so any coding agent (Claude Code, Cursor,
// Codex, Copilot) can run Petri's checks and read experiments with Petri's
// verdict. Read-only on purpose: it has no tool that changes Flagsmith or
// code, so an agent can't start, stop or ship an experiment through it.
// Changes stay in the editor, behind Petri's approval dialogs.
//
//   claude mcp add petri -- npx -y petri-check mcp
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { runCheck, experimentStatus } from "./check.ts";
import { CODES } from "./insights.ts";

const RULES: Record<string, string> = {
  PETRI001: "A flag read uses a name that doesn't exist in the project, so it always returns the SDK default.",
  PETRI002: "trackEvent sends a name that no metric listens for (often a case mismatch), so it is never counted.",
  PETRI003: "A running experiment's metric counts an event that nothing in the code sends, so it reads 0 for every arm.",
  PETRI004: "A multivariate variant has no key, so exposures can't be matched to a variant.",
  PETRI005: "Code reads a flag that is in a running experiment without sending an exposure, so those users aren't counted.",
  PETRI006: "getExperimentFlag is called without an identity (server) or without identify() (client), so nobody is enrolled.",
  PETRI007: "The SDK is initialised without enableEvents: true, so exposures and events are dropped.",
  PETRI008: "A server SDK never flushes or closes, so the last batch of events is lost on exit.",
  PETRI009: "Results contain an arm that isn't a variant key: exposures were sent with the served value. The comparison is skewed.",
  PETRI010: "The experiment is finished; the losing code path is dead code.",
  PETRI011: "The environment has no event storage, so events are rejected (404) and the experiment never gets results.",
  PETRI012: "A self-hosted SDK sends events to Flagsmith Cloud because eventsApiUrl isn't set; the experiment gets no data and nothing errors.",
};

const TOOLS = [
  {
    name: "petri_check",
    description: "Run Petri's experiment diagnostics on a repository: broken Flagsmith experiment wiring such as events sent to Flagsmith Cloud from a self-hosted SDK, case-mismatched event names, reads that skip the exposure, missing identities. Without Flagsmith credentials only the code-only rules run (PETRI007, 008, 012); with them (flagsmith.env, FLAGSMITH_API_KEY_<host>, or flagsmith.json + key) all 12 run against live flags, metrics and results.",
    inputSchema: { type: "object", properties: {
      path: { type: "string", description: "Repository or folder to check (default: the server's working directory)." },
      self_hosted: { type: "boolean", description: "Offline only: treat the code as talking to self-hosted Flagsmith." },
      environment: { type: "string", description: "Flagsmith environment key (default: flagsmith.json)." },
      api_url: { type: "string", description: "Flagsmith API URL (default: flagsmith.json, then Flagsmith Cloud)." },
    } },
  },
  {
    name: "petri_experiments",
    description: "List the Flagsmith environment's experiments with per-arm results (lift, 95% credible interval, chance to win, expected loss), a sample-ratio check (Petri's own chi-square when Flagsmith reports none), and Petri's verdict from its fixed decision rule: ship <variant>, keep running, keep control, or investigate. Read-only. Needs Flagsmith credentials and an environment.",
    inputSchema: { type: "object", properties: {
      path: { type: "string", description: "Folder holding flagsmith.json / flagsmith.env (default: the working directory)." },
      environment: { type: "string", description: "Flagsmith environment key (default: flagsmith.json)." },
      api_url: { type: "string", description: "Flagsmith API URL (default: flagsmith.json, then Flagsmith Cloud)." },
    } },
  },
  {
    name: "petri_rule",
    description: "Explain one of Petri's diagnostics (PETRI001 to PETRI012): what goes wrong and why it silently breaks an experiment.",
    inputSchema: { type: "object", properties: { code: { type: "string", enum: Object.values(CODES) } }, required: ["code"] },
  },
];

type Args = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

async function call(name: string, args: Args): Promise<string> {
  const root = resolve(str(args.path) ?? process.cwd());
  if (name === "petri_check") {
    const r = await runCheck({ root, environment: str(args.environment), apiUrl: str(args.api_url), selfHosted: args.self_hosted === true });
    const lines = r.findings.map((f) => `${f.file}:${f.line + 1}  ${f.severity.toUpperCase()} ${f.code}  ${f.message}`);
    return [`${r.files} files checked ${r.online ? "against live Flagsmith (all 12 rules)" : "offline (code-only rules)"}: ${r.counts.error} errors, ${r.counts.warning} warnings, ${r.counts.info + r.counts.hint} notes.`, ...lines,
      r.findings.length ? "Details: https://github.com/Ivan825/petri/blob/main/docs/diagnostics.md" : "No problems found."].join("\n");
  }
  if (name === "petri_experiments") {
    const list = await experimentStatus({ root, environment: str(args.environment), apiUrl: str(args.api_url) });
    return list.length ? JSON.stringify(list, null, 2) : "No experiments in this environment.";
  }
  if (name === "petri_rule") {
    const code = String(args.code ?? "").toUpperCase();
    if (!RULES[code]) throw new Error(`Unknown rule ${code}. Rules are PETRI001 to PETRI012.`);
    return `${code}: ${RULES[code]}\nMore, with the fix: https://github.com/Ivan825/petri/blob/main/docs/diagnostics.md`;
  }
  throw new Error(`Unknown tool ${name}`);
}

export function serveMcp(version: string): void {
  const send = (msg: unknown) => process.stdout.write(JSON.stringify(msg) + "\n");
  const rl = createInterface({ input: process.stdin });
  const pending = new Set<Promise<void>>();
  rl.on("close", () => void Promise.allSettled([...pending]).then(() => process.exit(0)));
  rl.on("line", (line) => {
    const task = handle(line).finally(() => pending.delete(task));
    pending.add(task);
  });
  async function handle(line: string): Promise<void> {
    if (!line.trim()) return;
    let msg: { id?: number | string; method?: string; params?: Record<string, unknown> };
    try { msg = JSON.parse(line); } catch { send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); return; }
    const { id, method, params } = msg;
    if (id === undefined) return; // notifications (initialized, cancelled)
    const reply = (result: unknown) => send({ jsonrpc: "2.0", id, result });
    try {
      if (method === "initialize") {
        reply({ protocolVersion: (params?.protocolVersion as string) ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "petri", version },
          instructions: "Petri checks Flagsmith experiment wiring and reads experiments with a fixed decision rule. It is read-only: to change flags or experiments, use the Petri VS Code extension, which asks for approval." });
      } else if (method === "ping") reply({});
      else if (method === "tools/list") reply({ tools: TOOLS });
      else if (method === "tools/call") {
        const p = params as { name: string; arguments?: Args };
        try { reply({ content: [{ type: "text", text: await call(p.name, p.arguments ?? {}) }] }); }
        catch (err) { reply({ content: [{ type: "text", text: (err as Error).message }], isError: true }); }
      } else send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
    } catch (err) {
      send({ jsonrpc: "2.0", id, error: { code: -32603, message: (err as Error).message } });
    }
  }
}
