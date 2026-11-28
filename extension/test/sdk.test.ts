import { test } from "node:test";
import assert from "node:assert/strict";
import { sdkFindings, minVersion, older } from "../src/sdk.ts";

test("versions: lowest allowed by a range, and ordering", () => {
  assert.equal(minVersion("^9.0.2"), "9.0.2");
  assert.equal(minVersion("~12.1"), "12.1.0");
  assert.equal(minVersion(">=9.1.0 <10"), "9.1.0");
  assert.equal(older("9.0.3", "9.1.0"), true);
  assert.equal(older("9.1.0", "9.1.0"), false);
  assert.equal(older("10.0.0", "9.1.0"), false);
});

test("PETRI016: an SDK too old for experiments, preferring the installed version", () => {
  const pj = (deps: Record<string, string>) => JSON.stringify({ dependencies: deps }, null, 2);
  assert.deepEqual(sdkFindings(pj({ "@flagsmith/nodejs": "^9.1.0" }), {}, true), []);
  const old = sdkFindings(pj({ "@flagsmith/nodejs": "^9.0.2" }), {}, true);
  assert.equal(old[0].code, "PETRI016");
  assert.equal(old[0].line, 2);
  assert.match(old[0].message, /9\.0\.2 is allowed by the range, but experiments need 9\.1\.0/);
  // The range allows 9.0.2, but 9.5.0 is what's installed: fine.
  assert.deepEqual(sdkFindings(pj({ "@flagsmith/nodejs": "^9.0.2" }), { "@flagsmith/nodejs": "9.5.0" }, true), []);
  assert.match(sdkFindings(pj({ "@flagsmith/flagsmith": "12.0.1" }), {}, true)[0].message, /need 12\.1\.0/);
  assert.match(sdkFindings(pj({ flagsmith: "^10.0.0" }), {}, true)[0].message, /legacy Flagsmith SDK/);
  // No experiment code: nothing to say.
  assert.deepEqual(sdkFindings(pj({ "@flagsmith/nodejs": "^9.0.0" }), {}, false), []);
});
