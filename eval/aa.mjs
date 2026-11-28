#!/usr/bin/env node
// How often does each way of deciding ship a variant that is no better?
// Simulates experiments shaped like Petri Coffee (control + 2 variants, 9%
// conversion, 6 shoppers a minute for 24 hours) and compares:
//   peek   ship the first time any variant shows ≥ 95% chance to beat control
//          at an hourly look (what a "Winner Probability Confirmed" banner invites)
//   petri  Petri's rule: one look, at the pre-registered stop, ship at ≥ 95%
//          (the guardrail, SRM and phantom checks don't apply to clean simulated data)
// "Chance to beat control" is the Beta-Binomial posterior P(variant > control)
// with uniform priors, computed with a normal approximation, which is the
// kind of number Flagsmith reports. A/A: every arm converts at 9% (any ship
// is a false ship). A/B: the true rates from docs/experiment.md (power check).
//
//   node eval/aa.mjs [--runs 2000] [--seed 7]
import { parseArgs } from "node:util";

const { values: a } = parseArgs({ options: { runs: { type: "string", default: "2000" }, seed: { type: "string", default: "7" } } });
const RUNS = Number(a.runs), HOURS = 24, PER_HOUR = 360, BAR = 0.95;

// Small, fast, seeded PRNG (mulberry32) so the numbers are reproducible.
let s = Number(a.seed) >>> 0;
const rand = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const binomial = (n, p) => { let k = 0; for (let i = 0; i < n; i++) if (rand() < p) k++; return k; };
const cdf = (x) => { const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2); const e = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x / 2); return x >= 0 ? (1 + e) / 2 : (1 - e) / 2; };

/** P(rate_b > rate_a) for Beta(1+k, 1+n−k) posteriors, normal approximation. */
function chanceToBeat(ka, na, kb, nb) {
  const ma = (ka + 1) / (na + 2), mb = (kb + 1) / (nb + 2);
  const va = (ma * (1 - ma)) / (na + 3), vb = (mb * (1 - mb)) / (nb + 3);
  return cdf((mb - ma) / Math.sqrt(va + vb));
}

/** Mixture SPRT for a difference in proportions (normal approximation): always-valid p = min over looks of 1/Λ. */
const TAU_REL = Number(process.env.TAU_REL ?? 0.3);
function msprtLambda(ka, na, kb, nb) {
  const pa = ka / na, pb = kb / nb, V = (pa * (1 - pa)) / na + (pb * (1 - pb)) / nb;
  const tau2 = (TAU_REL * Math.max(pa, 1e-3)) ** 2;
  if (!(V > 0)) return 1;
  const d = pb - pa;
  return Math.sqrt(V / (V + tau2)) * Math.exp((tau2 * d * d) / (2 * V * (V + tau2)));
}

function simulate(rates) {
  let peekShips = 0, petriShips = 0, peekRight = 0, petriRight = 0, bonfShips = 0, bonfRight = 0, seqShips = 0, seqRight = 0;
  let peekWorse = 0, petriWorse = 0, bonfWorse = 0, seqWorse = 0;
  const worse = (arm) => rates[arm] < rates.control;
  const best = Object.entries(rates).filter(([k]) => k !== "control").sort((x, y) => y[1] - x[1])[0][0];
  for (let r = 0; r < RUNS; r++) {
    const n = { control: 0, b: 0, c: 0 }, k = { control: 0, b: 0, c: 0 };
    let peeked = null, seq = null;
    for (let h = 1; h <= HOURS; h++) {
      for (const arm of Object.keys(n)) { const add = PER_HOUR / 3; n[arm] += add; k[arm] += binomial(add, rates[arm]); }
      if (!peeked) for (const arm of ["b", "c"]) if (chanceToBeat(k.control, n.control, k[arm], n[arm]) >= BAR) { peeked = arm; break; }
      // Sequential: ship at the first hourly look where a variant is better and its always-valid p < 0.05 / 2 variants.
      if (!seq) for (const arm of ["b", "c"]) if (k[arm] / n[arm] > k.control / n.control && 1 / msprtLambda(k.control, n.control, k[arm], n[arm]) < 0.025) { seq = arm; break; }
    }
    const final = ["b", "c"].map((arm) => [arm, chanceToBeat(k.control, n.control, k[arm], n[arm])]).sort((x, y) => y[1] - x[1])[0];
    if (peeked) { peekShips++; if (peeked === best) peekRight++; if (worse(peeked)) peekWorse++; }
    if (seq) { seqShips++; if (seq === best) seqRight++; if (worse(seq)) seqWorse++; }
    if (final[1] >= BAR) { petriShips++; if (final[0] === best) petriRight++; if (worse(final[0])) petriWorse++; }
    if (final[1] >= 1 - (1 - BAR) / 2) { bonfShips++; if (final[0] === best) bonfRight++; if (worse(final[0])) bonfWorse++; }
  }
  return { peekShips, petriShips, peekRight, petriRight, bonfShips, bonfRight, seqShips, seqRight, peekWorse, petriWorse, bonfWorse, seqWorse };
}

const pct = (x) => `${((100 * x) / RUNS).toFixed(1)}%`;
const aa = simulate({ control: 0.09, b: 0.09, c: 0.09 });
const ab = simulate({ control: 0.09, b: 0.125, c: 0.098 });
// Harmful: one variant converts 20% worse, the other is no better. Any ship is wrong; shipping b loses sales.
const harm = simulate({ control: 0.09, b: 0.072, c: 0.09 });
console.log(`${RUNS} simulated experiments each · control + 2 variants · 9% baseline · ${PER_HOUR}/h for ${HOURS} h · seed ${a.seed}\n`);
console.log("| | Ships when nothing works (A/A, false ships) | Ships the real winner (A/B, +39%) | Ships a harmful variant (−20%) |");
console.log("|---|---:|---:|---:|");
console.log(`| Peek hourly, ship at first ≥ 95% | **${pct(aa.peekShips)}** | ${pct(ab.peekRight)} | ${pct(harm.peekWorse)} |`);
console.log(`| Peek hourly with a sequential test (mixture SPRT, always-valid p < 0.05 split across variants) | **${pct(aa.seqShips)}** | ${pct(ab.seqRight)} | ${pct(harm.seqWorse)} |`);
console.log(`| Petri: one look at the pre-registered stop | **${pct(aa.petriShips)}** | ${pct(ab.petriRight)} | ${pct(harm.petriWorse)} |`);
console.log(`| … and only ships when it also clears the Bonferroni bar (97.5%) | **${pct(aa.bonfShips)}** | ${pct(ab.bonfRight)} | ${pct(harm.bonfWorse)} |`);
