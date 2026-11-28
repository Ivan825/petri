import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyCommand, runVerify } from "../src/verify.ts";

test("verify command: the setting wins, then a real npm test script, never npm's placeholder", () => {
  assert.equal(verifyCommand('{"scripts":{"test":"node --test"}}'), "npm test --silent");
  assert.equal(verifyCommand('{"scripts":{"test":"echo \\"Error: no test specified\\" && exit 1"}}'), null);
  assert.equal(verifyCommand('{"scripts":{}}'), null);
  assert.equal(verifyCommand(null), null);
  assert.equal(verifyCommand('{"scripts":{"test":"jest"}}', "make check"), "make check");
});

test("run verify: pass, fail with output, and a time limit", () => {
  const dir = mkdtempSync(join(tmpdir(), "petri-verify-"));
  assert.deepEqual(runVerify("node -e \"process.exit(0)\"", dir).ok, true);
  const bad = runVerify("node -e \"console.error('SyntaxError: boom'); process.exit(1)\"", dir);
  assert.equal(bad.ok, false);
  assert.match(bad.tail, /SyntaxError: boom/);
  assert.equal(runVerify("node -e \"setTimeout(() => {}, 5000)\"", dir, 300).ok, false);
});
