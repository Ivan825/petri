import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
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
