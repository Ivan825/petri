#!/usr/bin/env node
// Simulated shoppers for the Petri Coffee experiment.
//
// Each shopper is a real HTTP visitor of server.mjs with its own cookie, so
// variant assignment, the $flag_exposure event and conversion events all go
// through the actual Flagsmith SDK path. Only the decision to buy is simulated:
// a shopper buys with a probability that depends on the button label they saw.
//
//   node simulate.mjs --shoppers 200            # one burst
//   node simulate.mjs --per-minute 12 --hours 30 # steady traffic
import { parseArgs } from "node:util";

const { values: a } = parseArgs({
  options: {
    url: { type: "string", default: "http://localhost:3000" },
    shoppers: { type: "string", default: "0" },
    "per-minute": { type: "string", default: "0" },
    hours: { type: "string", default: "24" },
  },
});

// Assumed true behaviour, unknown to the experiment. Conversion rates per label.
const BUY_RATE = [
  [/free shipping/i, 0.125],
  [/arrives tomorrow/i, 0.098],
  [/.*/, 0.09],
];
const rate = (label) => BUY_RATE.find(([re]) => re.test(label))[1];
const quantity = () => { const r = Math.random(); return r < 0.7 ? 1 : r < 0.92 ? 2 : 3; };

const tally = {};

async function shopper() {
  const res = await fetch(`${a.url}/`);
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  const html = await res.text();
  const label = /data-testid="cta">([^<]*)</.exec(html)?.[1] ?? "?";
  const t = (tally[label] ??= { visits: 0, orders: 0 });
  t.visits++;
  if (Math.random() < rate(label)) {
    await fetch(`${a.url}/checkout`, { method: "POST", headers: { cookie, "Content-Type": "application/x-www-form-urlencoded" }, body: `qty=${quantity()}` });
    t.orders++;
  }
}

async function burst(n) {
  const workers = Array.from({ length: 8 }, async () => { while (n-- > 0) await shopper().catch((e) => console.error(e.message)); });
  await Promise.all(workers);
}

if (Number(a.shoppers) > 0) {
  await burst(Number(a.shoppers));
  console.log(JSON.stringify(tally));
} else {
  const perMinute = Number(a["per-minute"]);
  const end = Date.now() + Number(a.hours) * 3600_000;
  let last = Date.now();
  while (Date.now() < end) {
    // Poisson arrivals at the requested rate.
    await new Promise((r) => setTimeout(r, -Math.log(1 - Math.random()) * (60_000 / perMinute)));
    await shopper().catch((e) => console.error(new Date().toISOString(), e.message));
    if (Date.now() - last > 10 * 60_000) { console.log(new Date().toISOString(), JSON.stringify(tally)); last = Date.now(); }
  }
}
