// petri check: Petri's diagnostics without an editor, for CI and for auditing a repo.
//
//   petri-check [dir] [--api-url URL] [--environment KEY] [--self-hosted] [--format text|github|json] [--fail-on error|warning|never]
//
// Offline (no Flagsmith credential) it runs the rules that need only the code:
// events disabled (PETRI007), events never flushed (PETRI008) and self-hosted
// SDKs sending events to Flagsmith Cloud (PETRI012). With FLAGSMITH_API_KEY and
// an environment (flag or flagsmith.json) it loads the live flags, experiments,
// metrics and results and runs all twelve rules, exactly as the extension does.

import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { runCheck, resolveConnection, RANK } from "./check.ts";
import { serveMcp } from "./mcp.ts";

// GitHub Actions passes inputs as INPUT_<NAME>; flags win over inputs.
const input = (name: string) => process.env[`INPUT_${name.toUpperCase()}`] || undefined;

const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "api-url": { type: "string" },
    environment: { type: "string" },
    "self-hosted": { type: "boolean" },
    format: { type: "string" },
    "fail-on": { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

if (o.help) {
  console.log(`petri-check: catch Flagsmith experiments that silently lose or skew their data.

Usage: petri-check [dir] [options]
       petri-check mcp        MCP server (stdio) for coding agents: claude mcp add petri -- npx -y petri-check mcp

  --api-url URL          Flagsmith API (default: flagsmith.json, then Flagsmith Cloud)
                         Credentials: FLAGSMITH_API_KEY, FLAGSMITH_API_KEY_<host>, or flagsmith.env in [dir]
  --environment KEY      Environment to check against (default: flagsmith.json)
  --self-hosted          Offline: treat the code as talking to self-hosted Flagsmith
  --format FORMAT        text | github | json (default: text, github in Actions)
  --fail-on LEVEL        error | warning | never (default: error)

Without FLAGSMITH_API_KEY and an environment, only the code-only rules run
(PETRI007, PETRI008, PETRI012). With them, all 12 run against live Flagsmith data.
Rules: https://github.com/Ivan825/petri/blob/main/docs/diagnostics.md`);
  process.exit(0);
}

// `petri-check mcp`: serve the same checks to coding agents over MCP (stdio).
if (positionals[0] === "mcp") {
  serveMcp("0.1.1");
  await new Promise(() => {}); // runs until stdin closes
}

const root = resolve(positionals[0] ?? input("path") ?? ".");
const format = o.format ?? input("format") ?? (process.env.GITHUB_ACTIONS ? "github" : "text");
const failOn = (o["fail-on"] ?? input("fail_on") ?? "error") as "error" | "warning" | "never";
const apiUrl = o["api-url"] ?? input("api_url");

const options = { root, apiUrl, environment: o.environment ?? input("environment"), selfHosted: Boolean(o["self-hosted"] || input("self_hosted") === "true") };
const report = await runCheck(options).catch((err: Error) => {
  const cause = (err as Error & { cause?: { code?: string } }).cause?.code;
  console.error(`petri-check: couldn't read Flagsmith at ${resolveConnection(options).apiUrl} (${cause ?? err.message}). Check --api-url and the API key, or run without credentials for the code-only rules.`);
  process.exit(2);
});
const { online, findings, counts } = report;
const files = { length: report.files };

if (format === "json") {
  console.log(JSON.stringify({ root, online, files: files.length, counts, findings }, null, 2));
} else if (format === "github") {
  const level = { error: "error", warning: "warning", info: "notice", hint: "notice" } as const;
  for (const f of findings) console.log(`::${level[f.severity]} file=${f.file},line=${f.line + 1},col=${f.start + 1},title=Petri ${f.code}::${f.message.replace(/\n/g, " ")}`);
  console.log(`Petri checked ${files.length} files (${online ? "connected to Flagsmith" : "offline: code-only rules"}): ${counts.error} errors, ${counts.warning} warnings.`);
} else {
  const icon = { error: "✖", warning: "⚠", info: "ℹ", hint: "·" };
  for (const f of findings) console.log(`${f.file}:${f.line + 1}:${f.start + 1}  ${icon[f.severity]} ${f.code}  ${f.message}`);
  console.log(`\n${files.length} files checked ${online ? "against Flagsmith" : "offline (code-only rules; set FLAGSMITH_API_KEY and an environment for all 12)"} · ${counts.error} errors · ${counts.warning} warnings · ${counts.info + counts.hint} notes`);
}

const threshold = failOn === "never" ? Infinity : RANK[failOn];
process.exit(findings.some((f) => RANK[f.severity] >= threshold) ? 1 : 0);
