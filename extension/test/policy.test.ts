// The copilot's safety rule is code, not a prompt: no tool can change Flagsmith
// or a file without a human approving that exact change first. This runs every
// copilot tool against a recording Flagsmith client and a fake approver.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const out = join(mkdtempSync(join(tmpdir(), "petri-policy-")), "bundle.mjs");
buildSync({
  stdin: { contents: `export { ToolBox, TOOLS } from "./src/copilot/tools.ts"; export { Operations } from "./src/operations.ts"; export { FlagsmithClient } from "./src/api.ts";`, resolveDir: new URL("..", import.meta.url).pathname, loader: "ts" },
  bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "silent",
  alias: { vscode: new URL("./fixtures/vscode-stub.ts", import.meta.url).pathname },
});
const { ToolBox, TOOLS, Operations, FlagsmithClient } = await import(out);

const READ_ONLY = new Set(["workspace_context", "read_file", "find_references", "experiment_report"]);
const WRITES: Record<string, Record<string, unknown>> = {
  create_flag: { name: "new_flag", control_value: "a", variants: [{ key: "b", value: "B" }], reason: "r" },
  create_metric: { name: "Signups", event: "signup_done", aggregation: "occurrence", direction: "up", reason: "r" },
  create_experiment: { flag: "checkout_cta", name: "x", hypothesis: "h", metrics: [{ event: "checkout_completed", expected_direction: "increase" }], reason: "r" },
  start_experiment: { experiment_id: 5, reason: "r" },
  pause_experiment: { experiment_id: 5, reason: "r" },
  complete_experiment: { experiment_id: 5, decision: "variant", variant_key: "free_shipping", reason: "r" },
  enable_event_storage: {},
  propose_code_edit: { path: "server.mjs", new_content: "// edited", summary: "s" },
};

function world(approve: boolean, files: { path: string; text: string }[] = [], opts: { envName?: string; lock?: unknown } = {}) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const approved: string[] = [];
  const asked: string[] = [];
  const shown: { warning?: string; approveLabel?: string; title?: string }[] = [];
  const client = new FlagsmithClient("http://flags.test/api/v1", "org.key");
  client.request = async (method: string, path: string, body?: unknown) => {
    calls.push({ method, path, body });
    if (path.includes("/results/")) return { results: { as_of: "2", refresh_requested_at: "1", payload: null } };
    return method === "GET" ? [] : { id: 9, name: "created", status: "running", definition: { event: "e" }, rollout_decision: "variant" };
  };
  const feature = { id: 1, name: "checkout_cta", type: "MULTIVARIATE", initial_value: "Buy now", multivariate_options: [{ id: 7, key: "free_shipping", string_value: "Free" }] };
  const store = {
    snapshot: { features: [feature], states: new Map(), metrics: [{ id: 3, name: "Checkout", aggregation: "occurrence", direction: "up", definition: { event: "checkout_completed" } }],
      experiments: [{ id: 5, feature: 1, name: "CTA", hypothesis: "h", status: "running", metrics: [], started_at: "x", experiment_rollout: null }], results: new Map(), warehouseEnabled: true, trackedEvents: new Set() },
    requireSelection: () => ({ project: { id: 1, name: "P" }, environment: { api_key: "ENV", name: opts.envName ?? "Development" } }),
    lock: opts.lock ?? null,
    requireClient: () => client, refresh: async () => {}, scanWorkspaceEvents: async () => {}, workspaceFiles: async () => files,
  };
  const key = (m: string, p: string, b?: unknown) => `${m} ${p} ${JSON.stringify(b ?? null)}`;
  const approvals = {
    approveRequest: async (o: { request: { method: string; path: string; body?: unknown }; warning?: string; approveLabel?: string; title: string }) => { shown.push({ warning: o.warning, approveLabel: o.approveLabel, title: o.title }); const k = key(o.request.method, o.request.path, o.request.body); asked.push(k); if (approve) approved.push(k); return approve; },
    approveEdit: async () => { asked.push("edit"); return approve; },
  };
  const ops = new Operations(store, approvals);
  return { tools: new ToolBox(store, ops, approvals), calls, approved, asked, key, shown };
}

const writes = (calls: { method: string; path: string; body?: unknown }[]) => calls.filter((c) => c.method !== "GET" && !/\/(results|exposures)\/refresh\/$/.test(c.path));

test("every copilot tool is classified: read-only, or a write covered by this test", () => {
  for (const t of TOOLS as { name: string }[]) assert.ok(READ_ONLY.has(t.name) || t.name in WRITES, `new tool "${t.name}" needs a policy decision in policy.test.ts`);
});

test("declined: no write tool sends anything that changes Flagsmith", async () => {
  for (const [name, input] of Object.entries(WRITES)) {
    const w = world(false);
    await w.tools.run(name, input).catch(() => undefined);
    assert.ok(w.asked.length > 0, `${name} never asked for approval`);
    assert.deepEqual(writes(w.calls), [], `${name} wrote without approval`);
  }
});

test("approved: every write sent is exactly a request the person approved", async () => {
  for (const [name, input] of Object.entries(WRITES)) {
    const w = world(true);
    await w.tools.run(name, input);
    for (const c of writes(w.calls)) assert.ok(w.approved.includes(w.key(c.method, c.path, c.body)), `${name} sent ${c.method} ${c.path}, which wasn't the approved request`);
  }
});

test("read-only tools never write; recompute only asks Flagsmith to refresh results", async () => {
  const w = world(false);
  await w.tools.run("experiment_report", { experiment_id: 5, recompute: true }).catch(() => undefined);
  await w.tools.run("experiment_report", { experiment_id: 5 }).catch(() => undefined);
  assert.deepEqual(writes(w.calls), []);
  assert.deepEqual(w.asked, []);
});

test("launch gate: starting an experiment whose code would measure nothing says so in the approval", async () => {
  const broken = `const flagsmith = new Flagsmith({ environmentKey: k, apiUrl: "http://flags.internal/api/v1/" });\nconst f = await flagsmith.getExperimentFlag("checkout_cta", id);\nflagsmith.trackEvent("checkout_completed", { identifier: id });\nflagsmith.close();`;
  const w = world(false, [{ path: "server.mjs", text: broken }]);
  await w.tools.run("start_experiment", { experiment_id: 5, reason: "r" }).catch(() => undefined);
  assert.match(w.shown[0].warning ?? "", /Starting now would measure this experiment wrongly: server\.mjs:1 PETRI007/);
  assert.equal(w.shown[0].approveLabel, "Start anyway");
  const ok = world(false, [{ path: "server.mjs", text: broken.replace("apiUrl", "enableEvents: true, eventProcessorConfig: { eventsApiUrl: 'http://flags.internal/api/' }, apiUrl") }]);
  await ok.tools.run("start_experiment", { experiment_id: 5, reason: "r" }).catch(() => undefined);
  assert.equal(ok.shown[0].warning, undefined);
  assert.equal(ok.shown[0].approveLabel, "Start experiment");
});

test("production guard: every write to a production environment says so", async () => {
  const w = world(false, [], { envName: "Production" });
  await w.tools.run("pause_experiment", { experiment_id: 5, reason: "r" }).catch(() => undefined);
  assert.match(w.shown[0].title ?? "", /^\[PRODUCTION\] Pause experiment/);
  assert.match(w.shown[0].warning ?? "", /changes the Production environment: real users are affected/);
});

test("completing before the pre-registered stop is labelled early, never silent", async () => {
  const lock = { version: 1, experiments: [{ id: 5, name: "CTA", flag: "checkout_cta", code: [], variants: {}, split: {}, metrics: [], plannedStop: { at: new Date(Date.now() + 6 * 3_600_000).toISOString() } }] };
  const w = world(false, [], { lock });
  await w.tools.run("complete_experiment", { experiment_id: 5, decision: "variant", variant_key: "free_shipping", reason: "r" }).catch(() => undefined);
  assert.equal(w.shown[0].approveLabel, "Complete early");
  assert.match(w.shown[0].warning ?? "", /Deciding before the pre-registered stop \(pre-registered: stops .*left\)/);
});
