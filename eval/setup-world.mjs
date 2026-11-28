// Loads the throwaway Flagsmith (from bootstrap.mjs) with the Petri Coffee setup:
// multivariate flag checkout_cta with keyed variants, two metrics, and a started experiment.
//   node setup-world.mjs world/
import { readFileSync } from "node:fs";
const dir = process.argv[2];
const env = Object.fromEntries(readFileSync(`${dir}/flagsmith.env`, "utf8").split("\n").filter((l) => /^\w+=/.test(l)).map((l) => l.split(/=(.*)/s).slice(0, 2)));
const cfg = JSON.parse(readFileSync(`${dir}/flagsmith.json`, "utf8"));
const key = Object.entries(env).find(([k]) => k.startsWith("FLAGSMITH_API_KEY_"))[1];
const API = `${cfg.apiUrl}/api/v1`, ENV = cfg.environment;
const call = async (method, path, body) => {
  const r = await fetch(API + path, { method, headers: { Authorization: `Api-Key ${key}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${t.slice(0, 300)}`);
  return t ? JSON.parse(t) : null;
};
const feature = await call("POST", `/projects/${cfg.project}/features/`, {
  name: "checkout_cta", type: "MULTIVARIATE", initial_value: "Buy now", default_enabled: true, description: "Label of the buy button",
  multivariate_options: [
    { type: "unicode", string_value: "Buy now · free shipping", default_percentage_allocation: 0, key: "free_shipping" },
    { type: "unicode", string_value: "Buy now · arrives tomorrow", default_percentage_allocation: 0, key: "arrives_tomorrow" },
  ],
});
const opts = (await call("GET", `/projects/${cfg.project}/features/${feature.id}/mv-options/`));
const options = opts.results ?? opts;
const m1 = await call("POST", `/environments/${ENV}/experiment-metrics/`, { name: "Checkout conversion", description: "", aggregation: "occurrence", direction: "up", definition: { version: 1, event: "checkout_completed" } });
const m2 = await call("POST", `/environments/${ENV}/experiment-metrics/`, { name: "Revenue per shopper", description: "", aggregation: "mean", direction: "up", definition: { version: 1, event: "order_value" } });
const exp = await call("POST", `/environments/${ENV}/experiments/`, {
  feature: feature.id, name: "Delivery promise on the buy button", hypothesis: "A delivery promise on the buy button raises checkout conversion.",
  metrics: [{ metric: m1.id, expected_direction: "increase" }, { metric: m2.id, expected_direction: "not_decrease" }],
  experiment_rollout: { enabled: true, rollout_percentage: 100, feature_state_value: { type: "string", value: "Buy now" },
    multivariate_feature_state_values: options.map((o) => ({ multivariate_feature_option: o.id, percentage_allocation: 33.33 })) },
});
await call("POST", `/environments/${ENV}/experiments/${exp.id}/start/`);
console.log(`flag ${feature.id} options ${options.map((o) => `${o.key}=${o.id}`).join(",")} metrics ${m1.id},${m2.id} experiment ${exp.id} started`);
