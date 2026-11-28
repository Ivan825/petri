import { test } from "node:test";
import assert from "node:assert/strict";
import { recountHints } from "../src/recount.ts";

test("recount hints point at the likely cause", () => {
  assert.deepEqual(recountHints(30, 30, 15, 15), []);
  assert.match(recountHints(30, 0, 15, 0)[0], /No enrolments arrived.*PETRI012/);
  assert.match(recountHints(30, 22, 15, 15)[0], /8 enrolments missing/);
  assert.match(recountHints(30, 45, 15, 15)[0], /More enrolments than visits.*PETRI015/);
  assert.match(recountHints(30, 30, 15, 10)[0], /5 of 15 conversions missing: .*route without trackEvent/);
});
