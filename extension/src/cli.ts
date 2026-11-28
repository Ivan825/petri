// petri check: Petri's diagnostics without an editor, for CI and for auditing a repo.
//
//   petri-check [dir] [--api-url URL] [--environment KEY] [--self-hosted] [--format text|github|json] [--fail-on error|warning|never]
//
// Offline (no Flagsmith credential) it runs the rules that need only the code:
// events disabled (PETRI007), events never flushed (PETRI008) and self-hosted
// SDKs sending events to Flagsmith Cloud (PETRI012). With FLAGSMITH_API_KEY and
// an environment (flag or flagsmith.json) it loads the live flags, experiments,
// metrics and results and runs all twelve rules, exactly as the extension does.

import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, resolve, extname } from "node:path";
import { parseArgs } from "node:util";
import { FlagsmithClient, normaliseApiUrl, type ResultsPayload } from "./api.ts";
import { scan, fileFacts } from "./scanner.ts";
import { parseEnvFile } from "./envfile.ts";
import { analyse, type Finding, type Snapshot } from "./insights.ts";

const EXTENSIONS = new Set([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".py", ".go", ".rb", ".java", ".kt", ".swift", ".dart", ".php", ".cs", ".rs", ".vue", ".svelte"]);
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "out", ".git", ".next", "vendor", "venv", ".venv", "coverage", "__pycache__"]);
const OFFLINE_CODES = new Set(["PETRI007", "PETRI008", "PETRI012"]);
const RANK = { error: 3, warning: 2, info: 1, hint: 0 } as const;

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

const root = resolve(positionals[0] ?? input("path") ?? ".");
const format = o.format ?? input("format") ?? (process.env.GITHUB_ACTIONS ? "github" : "text");
const failOn = (o["fail-on"] ?? input("fail_on") ?? "error") as "error" | "warning" | "never";

interface Binding { apiUrl?: string; environment?: string }
const binding: Binding = existsSync(join(root, "flagsmith.json")) ? JSON.parse(readFileSync(join(root, "flagsmith.json"), "utf8")) : {};
// flagsmith.env (written by selfhost/bootstrap.mjs) fills in what the environment doesn't set.
const envFile: Record<string, string> = existsSync(join(root, "flagsmith.env")) ? parseEnvFile(readFileSync(join(root, "flagsmith.env"), "utf8")) : {};
const env = (name: string) => process.env[name] ?? envFile[name];
const apiUrl = o["api-url"] ?? input("api_url") ?? env("FLAGSMITH_API_URL") ?? binding.apiUrl ?? "https://api.flagsmith.com";
const envKey = o.environment ?? input("environment") ?? env("FLAGSMITH_ENVIRONMENT") ?? binding.environment;
const credential = env("FLAGSMITH_API_KEY") ?? cliCredential(apiUrl);
const isCloud = (url: string) => /(^|\.)flagsmith\.com$/.test(new URL(normaliseApiUrl(url)).hostname);

function cliCredential(url: string): string | undefined {
  const host = new URL(normaliseApiUrl(url)).host;
  return env(`FLAGSMITH_API_KEY_${host.replace(/-/g, "--").replace(/[.:]/g, "_")}`);
}

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name) || name.startsWith(".") && name !== ".") continue;
    const path = join(dir, name);
    const st = statSync(path, { throwIfNoEntry: false });
    if (!st) continue;
    if (st.isDirectory()) yield* walk(path);
    else if (EXTENSIONS.has(extname(name)) && st.size < 1_000_000) yield path;
  }
}

async function liveSnapshot(trackedEvents: Set<string>): Promise<Snapshot> {
  const client = new FlagsmithClient(apiUrl, credential!);
  let projectId: number | undefined;
  for (const p of await client.projects()) {
    if ((await client.environments(p.id)).some((e) => e.api_key === envKey)) { projectId = p.id; break; }
  }
  if (projectId === undefined) throw new Error(`Environment ${envKey} not found with this credential at ${client.apiUrl}`);
  const [features, states, experiments, metrics, warehouse] = await Promise.all([
    client.features(projectId),
    client.featureStates(envKey!),
    client.experiments(envKey!).catch(() => []),
    client.metrics(envKey!).catch(() => []),
    client.warehouse(envKey!).catch(() => undefined),
  ]);
  const detailed = await Promise.all(experiments.map((e) => client.experiment(envKey!, e.id).catch(() => e)));
  const results = new Map<number, ResultsPayload | null>();
  await Promise.all(detailed.filter((e) => e.started_at).map(async (e) => results.set(e.id, (await client.results(envKey!, e.id).catch(() => null))?.payload ?? null)));
  return {
    features: features.filter((f) => !f.is_archived),
    states: new Map(states.filter((s) => s.identity === null && s.feature_segment === null).map((s) => [s.feature, s])),
    experiments: detailed,
    metrics,
    results,
    warehouseEnabled: warehouse === undefined ? null : !!warehouse,
    trackedEvents,
    selfHosted: !isCloud(client.apiUrl),
  };
}

const files = [...walk(root)].map((path) => ({ path, text: readFileSync(path, "utf8") }));
const trackedEvents = new Set(files.flatMap((f) => scan(f.text).filter((r) => r.kind === "event").map((r) => r.name)));
const online = Boolean(credential && envKey);
const snapshot: Snapshot = online
  ? await liveSnapshot(trackedEvents).catch((err: Error) => {
      const cause = (err as Error & { cause?: { code?: string } }).cause?.code;
      console.error(`petri-check: couldn't read Flagsmith at ${apiUrl} (${cause ?? err.message}). Check --api-url and the API key, or run without credentials for the code-only rules.`);
      process.exit(2);
    })
  : { features: [], states: new Map(), experiments: [], metrics: [], results: new Map(), warehouseEnabled: null, trackedEvents };

const findings: (Finding & { file: string })[] = [];
for (const f of files) {
  const refs = scan(f.text);
  const facts = fileFacts(f.text);
  if (!refs.length && facts.initLine === null) continue;
  // Offline, a file counts as self-hosted if told so, if flagsmith.json says so,
  // or if the SDK is initialised with a literal API URL that isn't Flagsmith Cloud.
  const selfHosted = online ? snapshot.selfHosted : Boolean(o["self-hosted"] || input("self_hosted") === "true" || (binding.apiUrl && !isCloud(binding.apiUrl)) || (facts.initApiUrl && /^https?:\/\//.test(facts.initApiUrl) && !isCloud(facts.initApiUrl)));
  for (const finding of analyse(refs, facts, { ...snapshot, selfHosted })) {
    if (!online && !OFFLINE_CODES.has(finding.code)) continue;
    findings.push({ ...finding, file: relative(process.cwd(), f.path) });
  }
}

findings.sort((a, b) => RANK[b.severity] - RANK[a.severity] || a.file.localeCompare(b.file) || a.line - b.line);
const counts = { error: 0, warning: 0, info: 0, hint: 0 };
for (const f of findings) counts[f.severity]++;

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
