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
import { RULES } from "./rules.ts";
import { applyPlan } from "./check.ts";
import { proposeChange, type PlannedChange } from "./plan.ts";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";



const TOOLS = [
  {
    name: "petri_check",
    description: "Run Petri's experiment diagnostics on a repository: broken Flagsmith experiment wiring such as events sent to Flagsmith Cloud from a self-hosted SDK, case-mismatched event names, reads that skip the exposure, missing identities. Without Flagsmith credentials only the code-only rules run (PETRI007, 008, 012, 014, 015–020, and 013 against a committed petri.lock.json); with them (flagsmith.env, FLAGSMITH_API_KEY_<host>, or flagsmith.json + key) all 20 run against live flags, metrics and results.",
    inputSchema: { type: "object", properties: {
      path: { type: "string", description: "Repository or folder to check (default: the server's working directory)." },
      self_hosted: { type: "boolean", description: "Offline only: treat the code as talking to self-hosted Flagsmith." },
      environment: { type: "string", description: "Flagsmith environment key (default: flagsmith.json)." },
      api_url: { type: "string", description: "Flagsmith API URL (default: flagsmith.json, then Flagsmith Cloud)." },
    } },
  },
  {
    name: "petri_experiments",
    description: "List the Flagsmith environment's experiments with Petri Watch alerts (an arm that stopped enrolling or converting, a split that broke, each with the commit that likely caused it), per-arm results (lift, 95% credible interval, chance to win, expected loss), a sample-ratio check (Petri's own chi-square when Flagsmith reports none), and Petri's verdict from its fixed decision rule: ship <variant>, keep running, keep control, or investigate. Read-only. Needs Flagsmith credentials and an environment.",
    inputSchema: { type: "object", properties: {
      path: { type: "string", description: "Folder holding flagsmith.json / flagsmith.env (default: the working directory)." },
      environment: { type: "string", description: "Flagsmith environment key (default: flagsmith.json)." },
      api_url: { type: "string", description: "Flagsmith API URL (default: flagsmith.json, then Flagsmith Cloud)." },
    } },
  },
  {
    name: "petri_plan_change",
    description: "Propose a change to an experiment (start, pause, complete with a decision, or ramp a decided winner to a share of users) as an entry for petri.plan.json, and preview what applying it would do against live Flagsmith (a dry run). Changes nothing: write the returned entry into petri.plan.json yourself and open a pull request; the review is the approval, and `petri-check apply` (or the Action with command: apply) applies it on merge.",
    inputSchema: { type: "object", properties: {
      path: { type: "string", description: "Folder holding flagsmith.json / petri.plan.json (default: the working directory)." },
      id: { type: "string", description: "A stable name for the change, e.g. start-checkout-cta." },
      experiment: { type: "number", description: "Experiment id (start, pause, complete)." }, action: { type: "string", enum: ["start", "pause", "complete", "ramp"] },
      decision: { type: "string", enum: ["variant", "control", "disable"] }, variant: { type: "string", description: "complete with decision variant, or ramp: the variant key." }, why: { type: "string" },
      flag: { type: "string", description: "ramp: the flag name." }, percent: { type: "number", description: "ramp: share of users (0-100) who get the variant; ramp in steps, e.g. 10, 50, 100." },
      production: { type: "boolean", description: "Must be true for the change to apply in an environment named like production." },
    }, required: ["id", "action"] },
  },
  {
    name: "petri_rule",
    description: "Explain one of Petri's diagnostics (PETRI001 to PETRI020): what goes wrong and why it silently breaks an experiment.",
    inputSchema: { type: "object", properties: { code: { type: "string", enum: Object.values(CODES) } }, required: ["code"] },
  },
];

// A wiring checklist built from the same rules petri_check enforces, so an agent
// gets it right first time and then proves it. (Agents given only a vendor prompt
// often wire experiments that run and measure nothing.)
const CHECKLIST = [
  "Use a Flagsmith SDK with the experiment API: `@flagsmith/nodejs` ≥ 9.1.0 on the server, `@flagsmith/flagsmith` ≥ 12.1.0 in the browser; the legacy `flagsmith` / `flagsmith-nodejs` packages have none (PETRI016).",
  "Initialise the server SDK with `enableEvents: true` and close it (or flushEvents()) on shutdown (PETRI007, PETRI008).",
  "On self-hosted Flagsmith, also set `eventProcessorConfig.eventsApiUrl` to your server's `/api/` URL, or every event goes to Flagsmith Cloud (PETRI012).",
  "Read the flag with `getExperimentFlag(flag, identity)` exactly where the variant is rendered, never `getValue`/`hasFeature`, which record no exposure (PETRI005).",
  "Pass a stable identity: a user id, or a visitor id kept in a cookie. Never a fresh `randomUUID()` per request (PETRI006, PETRI015).",
  "Track conversions with `trackEvent(name, { identifier })` using the same identity as the flag read, not `user.email` vs `user.id` (PETRI014).",
  "Use each metric's event name exactly, since names are case-sensitive (PETRI002), and send every event a metric counts, guardrails included (PETRI003).",
  "Give every variant a key, and expose under that key, never the served value (PETRI004, PETRI009).",
  "Make sure the environment stores events (a warehouse connection) before starting (PETRI011).",
  "Don't read the flag in a cached or statically generated response (PETRI017); in the browser, `await flagsmith.flush()` before navigating after trackEvent (PETRI018); in Python, don't set `max_buffer_items=1` (PETRI019); and don't read an experiment flag from .NET, Ruby, PHP, Rust, iOS or Elixir, whose SDKs send no experiment events (PETRI020).",
  "Don't change the code serving a running experiment; lock it with `npx petri-check lock` and let CI enforce it (PETRI013).",
];

const PROMPTS = [{
  name: "wire_experiment",
  description: "How to wire a Flagsmith experiment so it actually measures: Petri's checklist, then verify with petri_check.",
  arguments: [{ name: "flag", description: "The experiment's flag name", required: false }, { name: "events", description: "The metric event names, comma-separated", required: false }],
}];

type Args = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

async function call(name: string, args: Args): Promise<string> {
  const root = resolve(str(args.path) ?? process.cwd());
  if (name === "petri_check") {
    const r = await runCheck({ root, environment: str(args.environment), apiUrl: str(args.api_url), selfHosted: args.self_hosted === true });
    const lines = r.findings.map((f) => `${f.file}:${f.line + 1}  ${f.severity.toUpperCase()} ${f.code}  ${f.message}`);
    return [`${r.files} files checked ${r.online ? "against live Flagsmith (all 20 rules)" : "offline (code-only rules)"}: ${r.counts.error} errors, ${r.counts.warning} warnings, ${r.counts.info + r.counts.hint} notes.`, ...lines,
      r.findings.length ? "Details: https://github.com/Ivan825/petri/blob/main/docs/diagnostics.md" : "No problems found."].join("\n");
  }
  if (name === "petri_experiments") {
    const list = await experimentStatus({ root, environment: str(args.environment), apiUrl: str(args.api_url) });
    return list.length ? JSON.stringify(list, null, 2) : "No experiments in this environment.";
  }
  if (name === "petri_plan_change") {
    const change: PlannedChange = { id: String(args.id), action: args.action as PlannedChange["action"], ...(args.experiment !== undefined ? { experiment: Number(args.experiment) } : {}), ...(args.flag ? { flag: String(args.flag) } : {}), ...(args.percent !== undefined ? { percent: Number(args.percent) } : {}), ...(args.production === true ? { production: true } : {}), ...(args.decision ? { decision: args.decision as PlannedChange["decision"] } : {}), ...(args.variant ? { variant: String(args.variant) } : {}), ...(args.why ? { why: String(args.why) } : {}) };
    const file = join(root, "petri.plan.json");
    const plan = proposeChange(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null, change);
    const preview = await applyPlan({ root }, true, { ...plan, changes: [change] }).catch((e: Error) => ({ steps: [], error: e.message }));
    return [`Add this to petri.plan.json (changes array), then open a pull request:`, JSON.stringify(change, null, 2), "", "Dry run against Flagsmith:", ...("error" in preview ? [`(couldn't preview: ${preview.error})`] : preview.steps.map((s) => `${s.status}: ${s.reason}${s.request ? ` (${s.request.method} ${s.request.path})` : ""}`))].join("\n");
  }
  if (name === "petri_rule") {
    const code = String(args.code ?? "").toUpperCase();
    if (!RULES[code]) throw new Error(`Unknown rule ${code}. Rules are PETRI001 to PETRI020.`);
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
        reply({ protocolVersion: (params?.protocolVersion as string) ?? "2025-06-18", capabilities: { tools: {}, prompts: {} }, serverInfo: { name: "petri", version },
          instructions: "Petri checks Flagsmith experiment wiring and reads experiments with a fixed decision rule. It is read-only: to change flags or experiments, use the Petri VS Code extension, which asks for approval." });
      } else if (method === "ping") reply({});
      else if (method === "tools/list") reply({ tools: TOOLS });
      else if (method === "prompts/list") reply({ prompts: PROMPTS });
      else if (method === "prompts/get") {
        const a = (params?.arguments ?? {}) as Record<string, string>;
        if (params?.name !== "wire_experiment") { send({ jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown prompt ${params?.name}` } }); return; }
        const target = [a.flag && `flag \`${a.flag}\``, a.events && `metric events ${a.events.split(",").map((e) => `\`${e.trim()}\``).join(", ")}`].filter(Boolean).join(" and ");
        reply({ description: PROMPTS[0].description, messages: [{ role: "user", content: { type: "text", text:
          `Wire this Flagsmith experiment${target ? ` (${target})` : ""} so it records real data. Follow every item:\n\n${CHECKLIST.map((c, i) => `${i + 1}. ${c}`).join("\n")}\n\nThen call the petri_check tool on the repository and fix every error it reports before saying you're done. An app that runs isn't proof; a clean petri_check is.` } }] });
      }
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
