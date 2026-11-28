import { readFileSync } from "node:fs";
const dir = process.argv[2];
const env = Object.fromEntries(readFileSync(`${dir}/flagsmith.env`, "utf8").split("\n").filter((l) => /^\w+=/.test(l)).map((l) => l.split(/=(.*)/s).slice(0, 2)));
const cfg = JSON.parse(readFileSync(`${dir}/flagsmith.json`, "utf8"));
const key = Object.entries(env).find(([k]) => k.startsWith("FLAGSMITH_API_KEY_"))[1];
const API = `${cfg.apiUrl}/api/v1`;
const h = { Authorization: `Api-Key ${key}`, "Content-Type": "application/json" };
const opts = await (await fetch(`${API}/projects/${cfg.project}/features/1/mv-options/`, { headers: h })).json();
for (const o of opts.results ?? opts) {
  const k = /free/.test(o.string_value) ? "free_shipping" : "arrives_tomorrow";
  const r = await fetch(`${API}/projects/${cfg.project}/features/1/mv-options/${o.id}/`, { method: "PUT", headers: h, body: JSON.stringify({ ...o, key: k, feature: 1 }) });
  console.log(o.id, k, r.status);
}
