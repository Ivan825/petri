#!/usr/bin/env node
// Simulated shoppers for the T1 experiment. Each shopper is a Flagsmith identity:
// we ask Flagsmith which variant they get, send the $flag_exposure event, then
// convert with a per-variant probability. Assignment is done by Flagsmith, not us.
//
//   FLAGSMITH_ENVIRONMENT_KEY=... node demo-app/simulate.mjs --users 400
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    users: { type: "string", default: "300" },
    offset: { type: "string", default: "0" },
    feature: { type: "string", default: "checkout_cta" },
    "control-rate": { type: "string", default: "0.11" },
    "variant-rate": { type: "string", default: "0.15" },
    concurrency: { type: "string", default: "16" },
  },
});

const API = process.env.FLAGSMITH_API_URL ?? "http://localhost:8000/api/v1";
const KEY = process.env.FLAGSMITH_ENVIRONMENT_KEY;
if (!KEY) throw new Error("Set FLAGSMITH_ENVIRONMENT_KEY");

const headers = { "X-Environment-Key": KEY, "Content-Type": "application/json" };
const rates = { control: Number(args["control-rate"]) };
const variantRate = Number(args["variant-rate"]);

async function variantFor(identifier) {
  const res = await fetch(`${API}/identities/?identifier=${encodeURIComponent(identifier)}`, { headers });
  if (!res.ok) throw new Error(`identities ${res.status}`);
  const { flags } = await res.json();
  return flags.find((f) => f.feature.name === args.feature);
}

async function main() {
  // Map served values back to variant keys via the environment's flag definition.
  const flagsRes = await fetch(`${API}/flags/`, { headers });
  const control = (await flagsRes.json()).find((f) => f.feature.name === args.feature);
  if (!control) throw new Error(`feature ${args.feature} not found`);
  const controlValue = String(control.feature_state_value);

  const n = Number(args.users);
  const offset = Number(args.offset);
  const counts = {};
  const events = [];
  let next = 0;

  async function worker() {
    while (next < n) {
      const i = offset + next++;
      const identifier = `shopper-${i}`;
      const flag = await variantFor(identifier);
      // Flagsmith tells us the variant key directly ("control" or the option key).
      const key = flag.variant ?? (String(flag.feature_state_value) === controlValue ? "control" : "unknown");
      counts[key] = (counts[key] ?? 0) + 1;
      const ts = Date.now();
      events.push({ event: "$flag_exposure", feature_name: args.feature, identifier, timestamp: ts, value: key });
      const p = key === "control" ? rates.control : variantRate;
      if (Math.random() < p) {
        const orderValue = Math.round((40 + Math.random() * 60) * 100) / 100;
        events.push({ event: "checkout_completed", identifier, timestamp: ts + 1500 });
        events.push({ event: "order_value", identifier, timestamp: ts + 1600, value: orderValue });
      }
    }
  }
  await Promise.all(Array.from({ length: Number(args.concurrency) }, worker));

  let accepted = 0;
  for (let i = 0; i < events.length; i += 500) {
    const res = await fetch(`${API}/events`, { method: "POST", headers, body: JSON.stringify({ events: events.slice(i, i + 500) }) });
    const body = await res.json();
    accepted += body.accepted ?? 0;
    if (body.rejected?.length) console.error("rejected", JSON.stringify(body.rejected.slice(0, 3)));
  }
  console.log(JSON.stringify({ shoppers: n, assignment: counts, events: events.length, accepted }));
}

main().catch((e) => { console.error(e); process.exit(1); });
