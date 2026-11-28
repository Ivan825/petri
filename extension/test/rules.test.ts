import { test } from "node:test";
import assert from "node:assert/strict";
import { analyse, recommend, summarise, describeDecision, variantKeys, activeExperimentFor, CODES, type Snapshot } from "../src/insights.ts";
import { scan, fileFacts, closest } from "../src/scanner.ts";
import type { Experiment, Feature, Metric } from "../src/api.ts";

const feature: Feature = { id: 1, name: "checkout_cta", type: "MULTIVARIATE", initial_value: "Buy now", default_enabled: true, description: null,
  multivariate_options: [{ id: 7, type: "unicode", string_value: "Free shipping", integer_value: null, boolean_value: null, default_percentage_allocation: 0, key: "free_shipping" }] };
const metric: Metric = { id: 1, name: "Checkout conversion", description: "", aggregation: "occurrence", direction: "up", definition: { version: 1, event: "checkout_completed" } };
const base: Experiment = { id: 5, feature: 1, name: "CTA", hypothesis: "h", status: "running", created_at: "", started_at: "2026-11-28", ended_at: null, rollout_decision: null, rollout_variant: null,
  metrics: [{ id: 1, metric: 1, metric_name: "Checkout conversion", aggregation: "occurrence", direction: "up", expected_direction: "increase" }] };
const snap = (over: Partial<Snapshot> = {}): Snapshot => ({ features: [feature], states: new Map(), experiments: [base], metrics: [metric], results: new Map(), warehouseEnabled: true, trackedEvents: new Set(["checkout_completed"]), ...over });
const run = (src: string, s = snap()) => analyse(scan(src), fileFacts(src), s);
const codes = (src: string, s = snap()) => run(src, s).map((f) => f.code);

test("PETRI002: an event no metric is close to is only informational", () => {
  const [f] = run("fs.trackEvent('newsletter_signup', { identifier: id })");
  assert.equal(f.code, CODES.eventMismatch);
  assert.equal(f.severity, "info");
  assert.equal(f.fix, undefined);
});

test("PETRI002: $-prefixed system events are ignored", () => {
  assert.deepEqual(codes("fs.trackEvent('$flag_exposure', {})"), []);
});

test("PETRI006: browser file never calls identify()", () => {
  const src = "flagsmith.init({ environmentID: k, enableEvents: true });\nconst f = flagsmith.getExperimentFlag('checkout_cta');";
  const f = run(src).find((x) => x.code === CODES.missingIdentity);
  assert.equal(f?.severity, "warning");
  assert.ok(!codes(src + "\nflagsmith.identify(user.id);").includes(CODES.missingIdentity));
});

test("PETRI006: useExperiment hooks are not asked for an identifier", () => {
  assert.ok(!codes("const fs = new Flagsmith({ enableEvents: true }); fs.close();\nuseExperiment('checkout_cta')").includes(CODES.missingIdentity));
});

test("PETRI008: server SDK that closes the client is fine", () => {
  const src = "const fs = new Flagsmith({ environmentKey: k, enableEvents: true });\nawait fs.getExperimentFlag('checkout_cta', id);";
  assert.ok(codes(src).includes(CODES.noFlush));
  assert.ok(!codes(src + "\nprocess.on('SIGTERM', () => fs.close());").includes(CODES.noFlush));
});

test("PETRI010: finished experiment marks the read as dead code with a cleanup fix", () => {
  const done: Experiment = { ...base, status: "completed", rollout_decision: "variant", rollout_variant: 7 };
  const [f] = run("if (fs.getValue('checkout_cta') === 'x') {}", snap({ experiments: [done] }));
  assert.equal(f.code, CODES.decidedFlag);
  assert.equal(f.severity, "hint");
  assert.match(f.message, /rolled out free_shipping/);
  assert.deepEqual(f.fix && f.fix.kind === "command" ? f.fix.command : null, "petri.cleanupFlag");
});

test("PETRI011: no warehouse connection on a running experiment", () => {
  const f = run("fs.getExperimentFlag('checkout_cta', id)", snap({ warehouseEnabled: false })).find((x) => x.code === CODES.noWarehouse);
  assert.equal(f?.severity, "error");
  assert.ok(!codes("fs.getExperimentFlag('checkout_cta', id)", snap({ warehouseEnabled: null })).includes(CODES.noWarehouse));
});

test("paused experiments still get live checks, created ones do not", () => {
  assert.ok(codes("fs.getValue('checkout_cta')", snap({ experiments: [{ ...base, status: "paused" }] })).includes(CODES.readBypassesExposure));
  assert.ok(!codes("fs.getValue('checkout_cta')", snap({ experiments: [{ ...base, status: "created" }] })).includes(CODES.readBypassesExposure));
});

test("activeExperimentFor prefers the unfinished experiment", () => {
  const old: Experiment = { ...base, id: 1, status: "completed" };
  assert.equal(activeExperimentFor(snap({ experiments: [old, base] }), "checkout_cta")?.id, 5);
  assert.equal(activeExperimentFor(snap({ experiments: [old] }), "checkout_cta")?.id, 1);
  assert.equal(activeExperimentFor(snap(), "nope"), undefined);
});

test("variant keys and decisions read the way users say them", () => {
  assert.deepEqual(variantKeys(feature), ["control", "free_shipping"]);
  assert.equal(describeDecision({ ...base, rollout_decision: "control" }), "kept control");
  assert.equal(describeDecision({ ...base, rollout_decision: "disable" }), "flag disabled");
  assert.equal(describeDecision(base), "no decision");
});

test("decision rule waits while Flagsmith is still collecting", () => {
  const payload = { srm_p_value: null, exposures_timeseries: null, metrics: [{ metric_id: 1, conversions_timeseries: null, variants: { control: { n: 20, sum: 1, sum_squares: 1 }, free_shipping: { n: 18, sum: 2, sum_squares: 2 } }, inference: {} }] };
  const s = summarise(payload, base, [metric]);
  assert.equal(s[0].collecting, true);
  assert.equal(recommend(s, null, []).verdict, "keep_running");
});

test("file facts: SDK API URL literal, events URL, local evaluation", () => {
  const f = fileFacts("const fs = new Flagsmith({ environmentKey: k, apiUrl: 'https://flags.acme.dev/api/v1/', enableLocalEvaluation: true, eventProcessorConfig: { eventsApiUrl: x } })");
  assert.equal(f.initApiUrl, "https://flags.acme.dev/api/v1/");
  assert.equal(f.initHasEventsApiUrl, true);
  assert.equal(f.initHasLocalEvaluation, true);
  assert.equal(f.isServerSide, true);
  assert.equal(fileFacts("flagsmith.init({ environmentID: k, api: process.env.API })").initApiUrl, null);
  assert.equal(fileFacts("const x = 1").initLine, null);
});

test("closest() only suggests near misses", () => {
  assert.equal(closest("Checkout_Completed", ["checkout_completed", "order_value"]), "checkout_completed");
  assert.equal(closest("totally_different", ["checkout_completed"]), null);
});

test("scanner: snake_case and PascalCase SDKs, exposure calls", () => {
  const kinds = scan("flags.get_experiment_flag('a', id)\nclient.GetFlag(\"b\")\nfs.trackExposureEvent('c')\nfs.track_event('d')").map((r) => `${r.kind}:${r.name}`);
  assert.deepEqual(kinds, ["experiment:a", "read:b", "exposure:c", "event:d"]);
});

test("flagsmith.env: parsed like dotenv, comments and quotes handled", async () => {
  const { parseEnvFile } = await import("../src/envfile.ts");
  assert.deepEqual(parseEnvFile("# secret\nFLAGSMITH_API_KEY_localhost_8000=ser.abc\nexport FLAGSMITH_ENVIRONMENT_KEY='xyz'\nnot a line\n"), { FLAGSMITH_API_KEY_localhost_8000: "ser.abc", FLAGSMITH_ENVIRONMENT_KEY: "xyz" });
});

test("PETRI014/015: identity mismatch and fresh random identities, without false alarms", () => {
  const codes = (src: string) => analyse(scan(src), fileFacts(src), { features: [], states: new Map(), experiments: [], metrics: [], results: new Map(), warehouseEnabled: null, trackedEvents: new Set() } as unknown as Snapshot).map((f) => f.code).filter((c) => c === "PETRI014" || c === "PETRI015");
  assert.deepEqual(codes(`await fs.getExperimentFlag("cta", user.id);\nfs.trackEvent("checkout_completed", { identifier: user.email });`), ["PETRI014"]);
  assert.deepEqual(codes(`await fs.getExperimentFlag("cta", req.user.id);\nfs.trackEvent("buy", { identifier: req.user.uuid });`), ["PETRI014"]);
  assert.deepEqual(codes(`fs.getExperimentFlag("cta", randomUUID());`), ["PETRI015"]);
  assert.deepEqual(codes(`flag = fs.get_experiment_flag("cta", str(uuid.uuid4()))`), ["PETRI015"]);
  // Different variable names for the same person are fine; so is a browser SDK with identify().
  assert.deepEqual(codes(`async function label(shopperId) { return fs.getExperimentFlag("cta", shopperId); }\nfs.trackEvent("checkout_completed", { identifier: id });`), []);
  assert.deepEqual(codes(`flagsmith.trackEvent("checkout_completed");`), []);
});

test("PETRI017–020: cached pages, lost-on-navigate, Python buffer, SDKs without events", async () => {
  const { noEventSdk } = await import("../src/insights.ts");
  const empty = { features: [], states: new Map(), experiments: [], metrics: [], results: new Map(), warehouseEnabled: null, trackedEvents: new Set() } as unknown as Snapshot;
  const only = (src: string, code: string) => analyse(scan(src), fileFacts(src), empty).filter((f) => f.code === code).length;
  // 017: per-user variant in a shared, cached response.
  assert.equal(only(`res.setHeader("Cache-Control", "public, max-age=600");\nconst f = await fs.getExperimentFlag("cta", id);`, "PETRI017"), 1);
  assert.equal(only(`export const revalidate = 60;\nconst f = await fs.getExperimentFlag("cta", id);`, "PETRI017"), 1);
  assert.equal(only(`res.setHeader("Cache-Control", "private, no-store");\nconst f = await fs.getExperimentFlag("cta", id);`, "PETRI017"), 0);
  // 018: browser event right before navigation, unless flushed.
  const nav = `flagsmith.init({ environmentID: k, enableEvents: true });\nbutton.onclick = () => {\n  flagsmith.trackEvent("checkout_completed");\n  window.location.href = "/thanks";\n};`;
  assert.equal(only(nav, "PETRI018"), 1);
  assert.equal(only(nav.replace('  window.location', '  await flagsmith.flush();\n  window.location'), "PETRI018"), 0);
  assert.equal(only(`const fs = new Flagsmith({ environmentKey: k, enableEvents: true });\nfs.trackEvent("x", { identifier: id });\nres.redirect("/thanks");`, "PETRI018"), 0);
  // 019: Python buffer of one.
  assert.equal(only(`config = EventProcessorConfig(max_buffer_items=1)`, "PETRI019"), 1);
  assert.equal(only(`config = EventProcessorConfig(max_buffer_items=100)`, "PETRI019"), 0);
  // 020: .NET / Ruby can't record exposures; Go and Python can.
  const cs = `var flag = await flagsmith.GetExperimentFlag("cta", userId);`;
  assert.equal(noEventSdk("Checkout.cs", scan(cs), empty)[0].code, "PETRI020");
  assert.match(noEventSdk("checkout.rb", scan(`flag = flagsmith.get_experiment_flag("cta", user.id)`), empty)[0].message, /Ruby SDK doesn't send experiment events/);
  assert.deepEqual(noEventSdk("main.go", scan(`flag, _ := client.GetExperimentFlag("cta", id)`), empty), []);
});
