// petri check: Petri's diagnostics without an editor, for CI and for auditing a repo.
//
//   petri-check [dir] [--api-url URL] [--environment KEY] [--self-hosted] [--format text|github|json] [--fail-on error|warning|never]
//
// Offline (no Flagsmith credential) it runs the rules that need only the code:
// events disabled (PETRI007), events never flushed (PETRI008) and self-hosted
// SDKs sending events to Flagsmith Cloud (PETRI012). With FLAGSMITH_API_KEY and
// an environment (flag or flagsmith.json) it loads the live flags, experiments,
// metrics and results and runs all twenty rules, exactly as the extension does.

import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { runCheck, resolveConnection, experimentStatus, writeLockFor, refreshRunning, experimentReport, applyPlan, RANK } from "./check.ts";
import { appendFileSync } from "node:fs";
import { healthSummary } from "./health.ts";
import { rehearse } from "./rehearse.ts";
import { RULES } from "./rules.ts";
import { serveMcp } from "./mcp.ts";

// GitHub Actions passes inputs as INPUT_<NAME>; flags win over inputs.
const input = (name: string) => process.env[`INPUT_${name.toUpperCase()}`] || undefined;

const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "api-url": { type: "string" },
    environment: { type: "string" },
    "self-hosted": { type: "boolean" },
    "stop-at": { type: "string" },
    refresh: { type: "boolean" },
    mde: { type: "string" },
    url: { type: "string" },
    convert: { type: "string" },
    visits: { type: "string" },
    rate: { type: "string" },
    body: { type: "string" },
    "dry-run": { type: "boolean" },
    "stop-n": { type: "string" },
    format: { type: "string" },
    "fail-on": { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

if (o.help) {
  console.log(`petri-check: catch Flagsmith experiments that silently lose or skew their data.

Usage: petri-check [dir] [options]
       petri-check experiments [dir]   every experiment with Petri's verdict, one line each
       petri-check lock [dir] [--stop-at ISO-TIME] [--stop-n USERS | --mde 20%]   record running experiments in petri.lock.json (PETRI013), optionally with a pre-registered stop
       petri-check report [id] [dir]   a Markdown decision record (also the GitHub job summary)
       petri-check rehearse [dir] --url URL --convert "POST /checkout" [--visits 40 --rate 0.5]   recount a synthetic run end to end (dev only)
       petri-check apply [dir] [--dry-run]   apply petri.plan.json (experiments as pull requests; the review is the approval)
       petri-check watch [dir] [--refresh]   alert (exit 1) if a running experiment's measurement broke, and blame the commit
       petri-check mcp        MCP server (stdio) for coding agents: claude mcp add petri -- npx -y petri-check mcp

  --api-url URL          Flagsmith API (default: flagsmith.json, then Flagsmith Cloud)
                         Credentials: FLAGSMITH_API_KEY, FLAGSMITH_API_KEY_<host>, or flagsmith.env in [dir]
  --environment KEY      Environment to check against (default: flagsmith.json)
  --self-hosted          Offline: treat the code as talking to self-hosted Flagsmith
  --format FORMAT        text | github | json | brief (default: text, github in Actions)
  --fail-on LEVEL        error | warning | never (default: error)

Without FLAGSMITH_API_KEY and an environment, only the code-only rules run
(PETRI007, PETRI008, PETRI012, PETRI014, PETRI015–PETRI020, and PETRI013 against petri.lock.json). With them, all 20 run against live Flagsmith data.
Rules: https://github.com/Ivan825/petri/blob/main/docs/diagnostics.md`);
  process.exit(0);
}

// `petri-check mcp`: serve the same checks to coding agents over MCP (stdio).
if (positionals[0] === "mcp") {
  serveMcp("0.1.4");
  await new Promise(() => {}); // runs until stdin closes
}

// `petri-check experiments [dir]`: every experiment with Petri's verdict, one line each.
// The GitHub Action passes the subcommand as the `command` input.
if (!positionals.length || !["experiments", "lock", "watch", "mcp", "report", "rehearse", "apply"].includes(positionals[0])) { const cmd = input("command"); if (cmd && cmd !== "check") positionals.unshift(cmd); }
const experimentsMode = positionals[0] === "experiments";
const lockMode = positionals[0] === "lock";
const watchMode = positionals[0] === "watch";
const reportMode = positionals[0] === "report";
const rehearseMode = positionals[0] === "rehearse";
const applyMode = positionals[0] === "apply";
let reportId: number | undefined;
if (experimentsMode || lockMode || watchMode || reportMode || rehearseMode || applyMode) positionals.shift();
if (reportMode && /^\d+$/.test(positionals[0] ?? "")) reportId = Number(positionals.shift());

const root = resolve(positionals[0] ?? input("path") ?? ".");
const format = o.format ?? input("format") ?? (process.env.GITHUB_ACTIONS ? "github" : "text");
const failOn = (o["fail-on"] ?? input("fail_on") ?? "error") as "error" | "warning" | "never";
const apiUrl = o["api-url"] ?? input("api_url");

const options = { root, apiUrl, environment: o.environment ?? input("environment"), selfHosted: Boolean(o["self-hosted"] || input("self_hosted") === "true"),
  mde: o.mde ? Number(String(o.mde).replace("%", "")) / (String(o.mde).includes("%") || Number(o.mde) > 1 ? 100 : 1) : undefined,
  stop: o["stop-at"] || o["stop-n"] ? { at: o["stop-at"] ? new Date(o["stop-at"]).toISOString() : undefined, n: o["stop-n"] ? Number(o["stop-n"]) : undefined } : undefined };
const pctx = (x: number | null, d = 1) => x === null ? "?" : `${(x * 100).toFixed(d)}%`;
const signed = (x: number | null) => x === null ? "?" : `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;

if (lockMode) {
  const lock = await writeLockFor(options).catch((err: Error) => {
    console.error(`petri-check: ${(err as Error & { cause?: { code?: string } }).cause?.code ?? err.message}`);
    process.exit(2);
  });
  for (const e of lock.experiments) console.log(`locked #${e.id} ${e.flag}: ${Object.keys(e.variants).length} variants, ${e.metrics.length} metrics, ${e.code.length} code path${e.code.length === 1 ? "" : "s"} (${e.code.map((c) => `${c.file}:${c.fn}`).join(", ") || "none found"})`);
  console.log(lock.experiments.length ? "Wrote petri.lock.json. Commit it: CI and the editor flag any change to these experiments while they run (PETRI013)." : "No running experiments; wrote an empty petri.lock.json.");
  process.exit(0);
}

if (applyMode) {
  const dry = Boolean(o["dry-run"]) || input("dry_run") === "true";
  const r = await applyPlan(options, dry).catch((err: Error) => {
    console.error(`petri-check: ${(err as Error & { cause?: { code?: string } }).cause?.code ?? err.message}`);
    process.exit(2);
  });
  for (const s of r.steps) console.log(`${s.status === "apply" ? (dry ? "would apply" : "applied") : s.status === "skip" ? "skip" : "REFUSED"}  ${s.change.id}: ${s.reason}${s.request ? `  (${s.request.method} ${s.request.path}${s.request.body && JSON.stringify(s.request.body).length < 120 ? ` ${JSON.stringify(s.request.body)}` : ""})` : ""}`);
  console.log(dry ? `Dry run: ${r.steps.filter((s) => s.status === "apply").length} change(s) would be applied.` : `${r.applied} change(s) applied.`);
  process.exit(r.steps.some((s) => s.status === "refuse") ? 1 : 0);
}

if (rehearseMode) {
  if (!o.url || !o.convert) { console.error('petri-check rehearse needs --url <page that reads the flag> and --convert "POST /checkout"'); process.exit(2); }
  const r = await rehearse({ ...options, url: o.url, convert: o.convert, visits: Number(o.visits ?? 40), rate: Number(o.rate ?? 0.5), body: o.body, log: (s) => console.log(s) }).catch((err: Error) => {
    console.error(`petri-check: ${(err as Error & { cause?: { code?: string } }).cause?.code ?? err.message}`);
    process.exit(2);
  });
  console.log(`\nRecount for “${r.experiment}”: sent ${r.sentVisits} visitors → Flagsmith enrolled ${r.enrolled} ${r.enrolled === r.sentVisits ? "✓" : "✖"} · sent ${r.sentConversions} conversions → Flagsmith counted ${r.converted} ${r.converted === r.sentConversions ? "✓" : "✖"}`);
  for (const h of r.hints) console.log(`  ${h}`);
  console.log(r.ok ? "Measurement proven end to end. Safe to launch." : "Measurement is broken: fix it before real users arrive.");
  process.exit(r.ok ? 0 : 1);
}

if (reportMode) {
  const md = await experimentReport(options, reportId).catch((err: Error) => {
    console.error(`petri-check: ${(err as Error & { cause?: { code?: string } }).cause?.code ?? err.message}`);
    process.exit(2);
  });
  console.log(md);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  process.exit(0);
}

if (watchMode) {
  if (o.refresh) await refreshRunning(options).catch(() => undefined);
  const list = await experimentStatus(options).catch((err: Error) => {
    console.error(`petri-check: ${(err as Error & { cause?: { code?: string } }).cause?.code ?? err.message}`);
    process.exit(2);
  });
  const running = list.filter((e) => e.status === "running" || e.status === "paused");
  let alerts = 0;
  for (const e of running) {
    for (const a of e.alerts) {
      alerts++;
      const cause = a.commit ? ` Likely cause: ${a.commit.sha} "${a.commit.subject}" (${new Date(a.commit.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}), touching ${a.commit.files.join(", ")}.` : "";
      if (format === "github") console.log(`::error title=Petri Watch: ${e.name}::${a.message}${cause}`);
      else console.log(`✖ #${e.id} ${e.flag}: ${a.message}${cause}`);
    }
    for (const t of e.treatmentChanges) { alerts++; console.log(`${format === "github" ? `::error title=Petri Watch: ${e.name}::` : `✖ #${e.id} ${e.flag}: `}treatment changed while running (PETRI013): ${t}`); }
  }
  console.log(alerts ? `${alerts} problem${alerts === 1 ? "" : "s"} in ${running.length} running experiment${running.length === 1 ? "" : "s"}.` : `${running.length} running experiment${running.length === 1 ? "" : "s"} measuring normally.`);
  process.exit(alerts ? 1 : 0);
}

if (experimentsMode) {
  const list = await experimentStatus(options).catch((err: Error) => {
    console.error(`petri-check: ${(err as Error & { cause?: { code?: string } }).cause?.code ?? err.message}`);
    process.exit(2);
  });
  if (format === "json") console.log(JSON.stringify(list, null, 2));
  else if (!list.length) console.log("no experiments");
  else for (const e of list) {
    const primary = e.metrics[0];
    const arm = primary?.arms.find((a) => a.key === (e.variantKey ?? "")) ?? primary?.arms.filter((a) => a.key !== "control").sort((a, b) => (b.chanceToWin ?? 0) - (a.chanceToWin ?? 0))[0];
    const stats = arm ? `${arm.key} ${signed(arm.lift)} [${signed(arm.ciLow)}, ${signed(arm.ciHigh)}] win ${pctx(arm.chanceToWin, 0)} loss ${pctx(arm.expectedLoss, 2)} n=${primary.arms.reduce((n, a) => n + a.n, 0)}` : "no results";
    const stopText = e.stop ? ` | ${e.stop.text}` : "";
    const srm = e.srm.p === null ? "srm n/a" : `srm p=${e.srm.p.toFixed(3)}${e.srm.source === "petri" ? "*" : ""}`;
    const verdict = e.verdict === "ship" ? `SHIP ${e.variantKey} (rollout_variant=${e.variantId})` : e.verdict.toUpperCase().replace("_", " ");
    const seq = e.sequential.filter((s) => s.better).sort((a, b) => a.p - b.p)[0];
    console.log(`#${e.id} ${e.flag} ${e.status}: ${verdict} | ${stats} | ${srm}${stopText}${e.health.length ? ` | health ${healthSummary(e.health)}` : ""}${seq ? ` | peek-safe p=${seq.p < 0.001 ? seq.p.toExponential(1) : seq.p.toFixed(3)}${seq.significant ? "✓" : ""}` : ""}`);
    for (const c of e.health.filter((x) => x.status === "fail" || x.status === "warn")) console.log(`  ${c.status === "fail" ? "✖" : "⚠"} ${c.label}: ${c.detail}`);
    if (e.verdict === "ship" && e.stop && !e.stop.reached) console.log("  wait: the planned stop isn't reached, so this SHIP is provisional; don't complete yet.");
    if (e.verdict !== "ship" && e.verdict !== "completed" && e.reasons.length) console.log(`  why: ${e.reasons[e.reasons.length - 1]}`);
    for (const al of e.alerts) console.log(`  ✖ watch: ${al.message}${al.commit ? ` Likely cause: ${al.commit.sha} "${al.commit.subject}".` : ""}`);
    if (e.treatmentChanges.length) console.log(`  ⚠ treatment changed while running (PETRI013): ${e.treatmentChanges.join("; ")}. The results mix two treatments.`);
  }
  process.exit(0);
}
const report = await runCheck(options).catch((err: Error) => {
  const cause = (err as Error & { cause?: { code?: string } }).cause?.code;
  console.error(`petri-check: couldn't read Flagsmith at ${resolveConnection(options).apiUrl} (${cause ?? err.message}). Check --api-url and the API key, or run without credentials for the code-only rules.`);
  process.exit(2);
});
const { online, findings, counts } = report;
const files = { length: report.files };

if (format === "json") {
  console.log(JSON.stringify({ root, online, files: files.length, counts, findings }, null, 2));
} else if (format === "brief") {
  // For agents: one short line per finding, so a whole repo costs a few dozen tokens.
  for (const f of findings) console.log(`${f.file}:${f.line + 1} ${f.severity[0].toUpperCase()} ${f.code} ${RULES[f.code] ?? f.message}`);
  console.log(`${files.length} files, ${online ? "live" : "offline"}: ${counts.error}E ${counts.warning}W${findings.length ? "" : " ok"}`);
} else if (format === "github") {
  const level = { error: "error", warning: "warning", info: "notice", hint: "notice" } as const;
  for (const f of findings) console.log(`::${level[f.severity]} file=${f.file},line=${f.line + 1},col=${f.start + 1},title=Petri ${f.code}::${f.message.replace(/\n/g, " ")}`);
  console.log(`Petri checked ${files.length} files (${online ? "connected to Flagsmith" : "offline: code-only rules"}): ${counts.error} errors, ${counts.warning} warnings.`);
} else {
  const icon = { error: "✖", warning: "⚠", info: "ℹ", hint: "·" };
  for (const f of findings) console.log(`${f.file}:${f.line + 1}:${f.start + 1}  ${icon[f.severity]} ${f.code}  ${f.message}`);
  console.log(`\n${files.length} files checked ${online ? "against Flagsmith" : "offline (code-only rules; set FLAGSMITH_API_KEY and an environment for all 20)"} · ${counts.error} errors · ${counts.warning} warnings · ${counts.info + counts.hint} notes`);
}

const threshold = failOn === "never" ? Infinity : RANK[failOn];
process.exit(findings.some((f) => RANK[f.severity] >= threshold) ? 1 : 0);
