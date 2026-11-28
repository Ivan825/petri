import { test } from "node:test";
import assert from "node:assert/strict";
import { scan, fileFacts, closest } from "../src/scanner.ts";

test("finds experiment reads, plain reads, events and useFlags", () => {
  const src = [
    "const f = flagsmith.getExperimentFlag('checkout_cta');",
    "if (flagsmith.hasFeature(\"dark_mode\")) {}",
    "flagsmith.trackEvent('checkout_completed', { value: 42 });",
    "const { a, b } = useFlags(['alpha', 'beta']);",
    "flags.is_feature_enabled('py_flag')",
  ].join("\n");
  const refs = scan(src).map((r) => [r.kind, r.name, r.line]);
  assert.deepEqual(refs, [
    ["experiment", "checkout_cta", 0],
    ["read", "dark_mode", 1],
    ["event", "checkout_completed", 2],
    ["read", "alpha", 3],
    ["read", "beta", 3],
    ["read", "py_flag", 4],
  ]);
});

test("reports name columns and argument counts", () => {
  const [r] = scan("  await fs.getExperimentFlag('cta', user.id)");
  assert.equal(r.start, 30);
  assert.equal(r.end, 33);
  assert.equal(r.argCount, 2);
  assert.equal(scan("fs.getExperimentFlag('cta')")[0].argCount, 1);
});

test("file facts: init options, identify, flush", () => {
  const browser = fileFacts("flagsmith.init({ environmentID: 'x', api: 'y' });\nflagsmith.identify('u1')");
  assert.equal(browser.initLine, 0);
  assert.equal(browser.initHasEnableEvents, false);
  assert.equal(browser.hasIdentify, true);
  assert.equal(browser.isServerSide, false);
  const node = fileFacts("const fs = new Flagsmith({\n environmentKey: k,\n enableEvents: true,\n});\nawait fs.close();");
  assert.equal(node.initHasEnableEvents, true);
  assert.equal(node.isServerSide, true);
  assert.equal(node.hasFlush, true);
});

test("closest() catches case and typo mismatches only", () => {
  assert.equal(closest("Checkout_Completed", ["checkout_completed", "signup"]), "checkout_completed");
  assert.equal(closest("chekout_cta", ["checkout_cta"]), "checkout_cta");
  assert.equal(closest("totally_else", ["checkout_cta"]), null);
});
