#!/usr/bin/env node
// Prints the Petri Coffee experiment's current results as Markdown, straight
// from Flagsmith's Experiments API, so docs/experiment.md can be regenerated.
//
//   FLAGSMITH_API_KEY=<org API key> FLAGSMITH_ENVIRONMENT_KEY=<env key> node report.mjs [experimentId] [--recompute]
import { parseArgs } from "node:util";

const { values: a, positionals } = parseArgs({ allowPositionals: true, options: { recompute: { type: "boolean", default: false } } });
const API = (process.env.FLAGSMITH_API_URL ?? "http://localhost:8000/api/v1").replace(/\/$/, "");
const KEY = process.env.FLAGSMITH_API_KEY;
const ENV = process.env.FLAGSMITH_ENVIRONMENT_KEY;
if (!KEY || !ENV) { console.error("Set FLAGSMITH_API_KEY and FLAGSMITH_ENVIRONMENT_KEY"); process.exit(1); }

const auth = KEY.includes(".") ? `Api-Key ${KEY}` : `Token ${KEY}`;
const call = async (method, path) => {
  const res = await fetch(`${API}${path}`, { method, headers: { Authorization: auth } });
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${await res.text()}`);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
};

const list = await call("GET", `/environments/${ENV}/experiments/?page_size=100`);
const experiment = positionals[0] ? list.results.find((e) => e.id === Number(positionals[0])) : list.results[0];
if (!experiment) throw new Error("No experiment found");
const base = `/environments/${ENV}/experiments/${experiment.id}`;
if (a.recompute) {
  // Flagsmith allows one refresh every few minutes; on 429 use the latest results.
  try {
    await call("POST", `${base}/exposures/refresh/`);
    await call("POST", `${base}/results/refresh/`);
    await new Promise((r) => setTimeout(r, 3000));
  } catch (err) {
    if (!String(err.message).includes("→ 429")) throw err;
    console.error("Refresh rate-limited by Flagsmith; showing the latest computed results.");
  }
}
const { results } = await call("GET", `${base}/results/`);
if (!results?.payload) throw new Error("No results computed yet");
const p = results.payload;

const pct = (x, d = 1) => `${(x * 100).toFixed(d)}%`;
const signed = (x) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;
const keyOf = new Map(experiment.feature.multivariate_options.map((o) => [o.key, o.string_value]));
keyOf.set("control", experiment.feature.initial_value);

const out = [];
out.push(`_Computed by Flagsmith at ${results.as_of} (experiment #${experiment.id}, ${experiment.status})._`, "");
const exposed = Object.entries(p.metrics[0]?.variants ?? {});
out.push(`**Identities exposed:** ${exposed.reduce((s, [, v]) => s + v.n, 0)} (${exposed.map(([k, v]) => `${k} ${v.n}`).join(", ")}) · **Sample-ratio check:** ${p.srm_p_value == null ? "not reported" : `p = ${p.srm_p_value.toFixed(3)}`}`, "");
for (const m of p.metrics) {
  const link = experiment.metrics.find((x) => x.metric === m.metric_id);
  out.push(`#### ${link?.metric_name ?? `Metric ${m.metric_id}`} (${link?.aggregation}, expected: ${link?.expected_direction?.replace("_", " ")})`, "");
  const occurrence = link?.aggregation === "occurrence";
  out.push(`| arm | label | identities | ${occurrence ? "converted" : "mean"} | lift vs control | 95% credible interval | chance to beat control |`, "|---|---|---:|---:|---:|---|---:|");
  for (const [k, v] of Object.entries(m.variants)) {
    const inf = m.inference[k];
    const stat = occurrence ? `${v.sum} (${pct(v.sum / v.n)})` : `₹${(v.sum / v.n).toFixed(2)}`;
    out.push(`| ${k} | ${keyOf.get(k) ?? "?"} | ${v.n} | ${stat} | ${inf ? signed(inf.lift) : "—"} | ${inf ? `${signed(inf.ci_low)} … ${signed(inf.ci_high)}` : "—"} | ${inf ? pct(inf.chance_to_win) : "baseline"} |`);
  }
  out.push("");
}
console.log(out.join("\n"));
