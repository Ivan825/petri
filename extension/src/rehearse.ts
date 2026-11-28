// petri-check rehearse: before real users, send N visitors through the real
// app, convert some, and recount: did Flagsmith record exactly that many
// enrolments and conversions? Run it against a quiet, non-production
// environment (any other traffic would change the counts).
import { FlagsmithClient, type ResultsPayload } from "./api.ts";
import { resolveConnection, type CheckOptions } from "./check.ts";
import { recountHints } from "./recount.ts";
export { recountHints };

export interface RehearseOptions extends CheckOptions {
  url: string;          // the app's page that reads the flag
  convert: string;      // "POST /checkout", "/checkout", or "form" (follow the page's form like a browser)
  visits: number;
  rate: number;         // share of visitors who convert (0..1)
  body?: string;        // form body for the conversion request
  experimentId?: number;
  wait?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

export interface Recount { experiment: string; sentVisits: number; sentConversions: number; enrolled: number; converted: number; ok: boolean; hints: string[] }

const totals = (p: ResultsPayload | null) => {
  const m = p?.metrics[0];
  return { n: Object.values(m?.variants ?? {}).reduce((s, v) => s + v.n, 0), c: Object.values(m?.variants ?? {}).reduce((s, v) => s + v.sum, 0) };
};

/** Asks Flagsmith to recompute, then waits until it has (or the time is up). */
async function freshResults(client: FlagsmithClient, env: string, id: number, wait: (ms: number) => Promise<void>, log: (s: string) => void): Promise<ResultsPayload | null> {
  const asked = Date.now();
  await client.send(client.plan.refreshExposures(env, id)).catch(() => undefined);
  let refused = false;
  await client.send(client.plan.refreshResults(env, id)).catch((e: Error) => { refused = /429|recently/i.test(e.message); });
  if (refused) log("Flagsmith recomputed less than 5 minutes ago; waiting for the next allowed recompute…");
  for (let i = 0; i < 80; i++) {
    const r = await client.results(env, id);
    if (r?.as_of && new Date(r.as_of).getTime() >= asked - 2000 && !refused) return r.payload;
    if (refused && i % 6 === 5) { refused = false; await client.send(client.plan.refreshResults(env, id)).catch((e: Error) => { refused = /429|recently/i.test(e.message); }); }
    await wait(5000);
  }
  return (await client.results(env, id))?.payload ?? null;
}

export async function rehearse(o: RehearseOptions): Promise<Recount> {
  const wait = o.wait ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const log = o.log ?? (() => {});
  const c = resolveConnection(o);
  if (!c.credential || !c.envKey) throw new Error("Needs a Flagsmith API key and an environment (flagsmith.json / flagsmith.env).");
  const client = new FlagsmithClient(c.apiUrl, c.credential);
  const env = (await client.projects().then(async (ps) => { for (const p of ps) { const e = (await client.environments(p.id)).find((x) => x.api_key === c.envKey); if (e) return e; } return undefined; }));
  if (env && /prod/i.test(env.name)) throw new Error(`Refusing to rehearse against "${env.name}": it adds fake users to a production experiment. Use a development environment.`);
  const list = await client.experiments(c.envKey);
  const e = o.experimentId ? list.find((x) => x.id === o.experimentId) : list.find((x) => x.status === "running");
  if (!e) throw new Error("No running experiment in this environment to rehearse.");

  log(`Rehearsing “${e.name}” (#${e.id}) in ${env?.name ?? c.envKey}: baseline…`);
  const before = totals(await freshResults(client, c.envKey, e.id, wait, log));
  // "form": post wherever the page's form points, like a browser (catches per-variant checkout routes).
  const byForm = o.convert === "form";
  const [method, path] = byForm ? ["POST", ""] : o.convert.includes(" ") ? o.convert.split(/\s+/, 2) : ["POST", o.convert];
  let conversions = 0;
  const every = o.rate > 0 ? 1 / o.rate : Infinity;
  for (let i = 0; i < o.visits; i++) {
    const res = await fetch(o.url, { redirect: "manual" });
    const html = await res.text();
    const cookie = res.headers.get("set-cookie")?.split(";")[0];
    const target = new URL(byForm ? (/<form[^>]*method=["']?post["']?[^>]*action=["']([^"']+)["']/i.exec(html)?.[1] ?? /<form[^>]*action=["']([^"']+)["'][^>]*method=["']?post/i.exec(html)?.[1] ?? "/") : path, o.url).toString();
    if (Math.floor((i + 1) / every) > Math.floor(i / every)) {
      await fetch(target, { method, redirect: "manual", headers: { ...(cookie ? { cookie } : {}), "Content-Type": "application/x-www-form-urlencoded" }, body: method === "GET" ? undefined : o.body ?? "qty=1" }).then((r) => r.text());
      conversions++;
    }
  }
  log(`Sent ${o.visits} visitors and ${conversions} conversions; letting the SDK flush…`);
  await wait(10_000);
  const after = totals(await freshResults(client, c.envKey, e.id, wait, log));
  const enrolled = after.n - before.n, converted = after.c - before.c;
  const hints = recountHints(o.visits, enrolled, conversions, converted);
  return { experiment: e.name, sentVisits: o.visits, sentConversions: conversions, enrolled, converted, ok: enrolled === o.visits && converted === conversions, hints };
}
