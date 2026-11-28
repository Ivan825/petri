import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = new URL("../../action/petri-check.mjs", import.meta.url).pathname;
const env = { ...process.env, FLAGSMITH_API_KEY: "", GITHUB_ACTIONS: "" };
delete (env as Record<string, string | undefined>).FLAGSMITH_API_KEY;

function check(files: Record<string, string>, args: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "petri-cli-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  try {
    return { code: 0, out: execFileSync(process.execPath, [CLI, dir, "--format", "json", ...args], { env, encoding: "utf8" }) };
  } catch (err) {
    const e = err as { status: number; stdout: string };
    return { code: e.status, out: e.stdout };
  }
}

const selfHosted = "const fs = new Flagsmith({ environmentKey: k, apiUrl: 'http://flags.internal:8000/api/v1/', enableEvents: true });\nawait fs.getExperimentFlag('cta', id);\nfs.close();";

test("offline: self-hosted SDK without eventsApiUrl fails the check", () => {
  const { code, out } = check({ "server.mjs": selfHosted });
  assert.equal(code, 1);
  const report = JSON.parse(out);
  assert.equal(report.online, false);
  assert.deepEqual(report.findings.map((f: { code: string }) => f.code), ["PETRI012"]);
});

test("offline: fixed code passes, and Cloud URLs are not self-hosted", () => {
  assert.equal(check({ "server.mjs": selfHosted.replace("enableEvents: true", "enableEvents: true, eventProcessorConfig: { eventsApiUrl: 'http://flags.internal:8000/api/' }") }).code, 0);
  assert.equal(check({ "server.mjs": selfHosted.replace("http://flags.internal:8000", "https://edge.api.flagsmith.com") }).code, 0);
});

test("offline: rules that need Flagsmith data stay quiet", () => {
  const { code, out } = check({ "app.ts": "fs.getValue('anything'); fs.trackEvent('Whatever')" });
  assert.equal(code, 0);
  assert.equal(JSON.parse(out).findings.length, 0);
});

test("--fail-on warning turns a missing flush into a failure", () => {
  const src = "const fs = new Flagsmith({ environmentKey: k, enableEvents: true });\nawait fs.getExperimentFlag('cta', id);";
  assert.equal(check({ "job.mjs": src }).code, 0);
  assert.equal(check({ "job.mjs": src }, ["--fail-on", "warning"]).code, 1);
});

test("flagsmith.env supplies the credential; an unreachable Flagsmith exits 2 with a clear message", () => {
  const dir = mkdtempSync(join(tmpdir(), "petri-cli-"));
  writeFileSync(join(dir, "flagsmith.env"), "FLAGSMITH_API_KEY_127_0_0_1_9=ser.test\n");
  writeFileSync(join(dir, "flagsmith.json"), JSON.stringify({ apiUrl: "http://127.0.0.1:9", environment: "abc" }));
  writeFileSync(join(dir, "server.mjs"), selfHosted);
  try {
    execFileSync(process.execPath, [CLI, dir], { env, encoding: "utf8", stdio: "pipe" });
    assert.fail("expected exit 2");
  } catch (err) {
    const e = err as { status: number; stderr: string };
    assert.equal(e.status, 2);
    assert.match(e.stderr, /couldn't read Flagsmith at http:\/\/127\.0\.0\.1:9/);
    assert.doesNotMatch(e.stderr, /at .*undici/);
  }
});

test("petri-check mcp: initialize, list tools, run a check, answer every request before exiting", () => {
  const dir = mkdtempSync(join(tmpdir(), "petri-mcp-"));
  writeFileSync(join(dir, "server.mjs"), selfHosted);
  const req = (id: number, method: string, params: unknown = {}) => JSON.stringify({ jsonrpc: "2.0", id, method, params });
  const input = [
    req(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    req(2, "tools/list"),
    req(3, "tools/call", { name: "petri_check", arguments: { path: dir } }),
    req(4, "tools/call", { name: "petri_rule", arguments: { code: "PETRI999" } }),
    req(5, "tools/call", { name: "petri_plan_change", arguments: { path: dir, id: "ramp-10", action: "ramp", flag: "checkout_cta", variant: "free_shipping", percent: 10 } }),
    req(6, "tools/call", { name: "petri_rule", arguments: { code: "PETRI020" } }),
  ].join("\n") + "\n";
  const out = execFileSync(process.execPath, [CLI, "mcp"], { env, input, encoding: "utf8" });
  const byId = new Map(out.trim().split("\n").map((l) => JSON.parse(l)).map((m) => [m.id, m]));
  assert.equal(byId.get(1).result.serverInfo.name, "petri");
  assert.deepEqual(byId.get(2).result.tools.map((t: { name: string }) => t.name), ["petri_check", "petri_experiments", "petri_plan_change", "petri_rule"]);
  assert.match(byId.get(3).result.content[0].text, /PETRI012/);
  assert.equal(byId.get(4).result.isError, true);
  // An agent can propose a staged ramp; it gets the entry back and nothing is written.
  const plan = byId.get(5).result.content[0].text as string;
  assert.match(plan, /"action": "ramp"[\s\S]*"flag": "checkout_cta"[\s\S]*"percent": 10/);
  assert.doesNotMatch(plan, /"experiment"/);
  assert.equal(existsSync(join(dir, "petri.plan.json")), false);
  assert.match(byId.get(6).result.content[0].text, /^PETRI020:/);
});

test("--format brief: one short line per finding plus a summary", () => {
  const dir = mkdtempSync(join(tmpdir(), "petri-brief-"));
  writeFileSync(join(dir, "server.mjs"), selfHosted);
  const out = execFileSync(process.execPath, [CLI, dir, "--format", "brief", "--fail-on", "never"], { env, encoding: "utf8" }).trim().split("\n");
  assert.equal(out.length, 2);
  assert.match(out[0], /server\.mjs:1 E PETRI012 A self-hosted SDK sends events to Flagsmith Cloud/);
  assert.match(out[1], /^1 files, offline: 1E 0W$/);
});

test("experiments without credentials explains what it needs and exits 2", () => {
  const dir = mkdtempSync(join(tmpdir(), "petri-exp-"));
  try {
    execFileSync(process.execPath, [CLI, "experiments", dir], { env, encoding: "utf8", stdio: "pipe" });
    assert.fail("expected exit 2");
  } catch (err) {
    const e = err as { status: number; stderr: string };
    assert.equal(e.status, 2);
    assert.match(e.stderr, /Needs a Flagsmith API key/);
  }
});

test("report without credentials explains what it needs and exits 2", () => {
  const dir = mkdtempSync(join(tmpdir(), "petri-report-"));
  try {
    execFileSync(process.execPath, [CLI, "report", dir], { env, encoding: "utf8", stdio: "pipe" });
    assert.fail("expected exit 2");
  } catch (err) {
    const e = err as { status: number; stderr: string };
    assert.equal(e.status, 2);
    assert.match(e.stderr, /Needs a Flagsmith API key/);
  }
});

test("petri-check mcp: the wire_experiment prompt carries the checklist and points at petri_check", () => {
  const req = (id: number, method: string, params: unknown = {}) => JSON.stringify({ jsonrpc: "2.0", id, method, params });
  const input = [req(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } }), req(2, "prompts/list"), req(3, "prompts/get", { name: "wire_experiment", arguments: { flag: "checkout_cta", events: "checkout_completed, order_value" } })].join("\n") + "\n";
  const byId = new Map(execFileSync(process.execPath, [CLI, "mcp"], { env, input, encoding: "utf8" }).trim().split("\n").map((l) => JSON.parse(l)).map((m) => [m.id, m]));
  assert.ok(byId.get(1).result.capabilities.prompts);
  assert.equal(byId.get(2).result.prompts[0].name, "wire_experiment");
  const text = byId.get(3).result.messages[0].content.text;
  assert.match(text, /flag `checkout_cta` and metric events `checkout_completed`, `order_value`/);
  assert.match(text, /eventsApiUrl/);
  assert.match(text, /call the petri_check tool/);
});
