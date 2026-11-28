// Treatment lock: an experiment only means something if what each arm serves
// stays the same while it runs. petri.lock.json records, at the start, each
// running experiment's variants, split and metrics, and a fingerprint of every
// code path that reads its flag. Later, any drift is a finding (PETRI013):
// in the editor as you type, in CI on a pull request (offline, from the
// committed lockfile), and against live Flagsmith data.
// Pure functions, no vscode import.
import { scan, matchBrace } from "./scanner.ts";
import type { Experiment, Feature, Metric } from "./api.ts";
import { summarise, fmtLift, type Finding } from "./insights.ts";
import type { ResultsPayload } from "./api.ts";

export const TREATMENT_CODE = "PETRI013";

export interface TreatmentRegion {
  flag: string;
  fn: string;          // enclosing function name, or "(top level)"
  line: number;        // 0-based line of the flag read
  startLine: number;
  endLine: number;
  fingerprint: string; // hash of the region with whitespace and comments removed
}

export interface LockedExperiment {
  id: number;
  name: string;
  flag: string;
  startedAt: string | null;
  variants: Record<string, string>;   // key → served value (control included)
  split: Record<string, number>;      // key → percentage
  metrics: string[];                  // "event (aggregation, expected)"
  code: { file: string; fn: string; fingerprint: string }[];
  /** Pre-registered stop: decide only at this time and/or sample size. */
  plannedStop?: { at?: string; n?: number; mde?: number };
}

export interface TreatmentLock {
  version: 1;
  note: string;
  lockedAt: string;
  environment: string;
  experiments: LockedExperiment[];
  /** Finished experiments: what was decided and the evidence, kept with the code it decided. */
  decisions?: Decision[];
}

export interface Decision {
  id: number;
  name: string;
  flag: string;
  decision: "variant" | "control" | "disable";
  winner: string;        // variant key, "control", or "off"
  value: string;         // what the flag serves from now on
  decidedAt: string;
  metric: string;
  lift: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  chanceToWin: number | null;
  expectedLoss: number | null;
  n: number;
  /** Set when it was decided before its pre-registered stop. */
  early?: string;
}

// ---- code regions

const KEYWORDS = /^(if|for|while|switch|catch|with|return|else|do|try|finally)$/;

/** Every `{…}` block, skipping strings, template literals and comments. */
function blocks(text: string): [number, number][] {
  const pairs: [number, number][] = [];
  const stack: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i], n = text[i + 1];
    if (c === "/" && n === "/") { const e = text.indexOf("\n", i); if (e < 0) break; i = e; continue; }
    if (c === "/" && n === "*") { const e = text.indexOf("*/", i + 2); if (e < 0) break; i = e + 1; continue; }
    if (c === '"' || c === "'" || c === "`") {
      for (i++; i < text.length && text[i] !== c; i++) { if (text[i] === "\\") i++; else if (c !== "`" && text[i] === "\n") break; }
      continue;
    }
    if (c === "{") stack.push(i);
    else if (c === "}") { const o = stack.pop(); if (o !== undefined) pairs.push([o, i]); }
  }
  return pairs;
}

/** The function a block opens, if it is a function body: its name, or "" for anonymous. */
function functionHeader(text: string, open: number): string | null {
  let k = open - 1, depth = 0;
  for (; k >= 0; k--) {
    const c = text[k];
    if (c === ")") depth++;
    else if (c === "(") depth--;
    else if (depth === 0 && ";{}".includes(c)) break;
  }
  const header = text.slice(k + 1, open).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "").trim();
  let m = /(?:^|\s)function\s*\*?\s*([\w$]*)\s*\([^]*\)$/.exec(header);
  if (m) return m[1] || "";
  if (/=>\s*$/.test(header)) {
    m = /([\w$]+)\s*[:=]\s*(?:async\s*)?(?:\([^]*\)|[\w$]+)\s*=>\s*$/.exec(header);
    return m ? m[1] : "";
  }
  m = /^(?:(?:public|private|protected|static|async|get|set)\s+)*([\w$]+)\s*\([^]*\)\s*(?::\s*[^=]+)?$/.exec(header);
  if (m && !KEYWORDS.test(m[1])) return m[1];
  return null;
}

/** Python: the enclosing `def` and its indented body. */
function pythonRegion(lines: string[], line: number): { start: number; end: number; fn: string } | null {
  const indent = (s: string) => s.length - s.trimStart().length;
  for (let i = line; i >= 0; i--) {
    const m = /^(\s*)(?:async\s+)?def\s+(\w+)/.exec(lines[i]);
    if (!m) continue;
    const base = m[1].length;
    let end = i;
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j].trim() === "") continue;
      if (indent(lines[j]) <= base) break;
      end = j;
    }
    if (end >= line) return { start: i, end, fn: m[2] };
  }
  return null;
}

/** A small stable hash (cyrb53), hex. */
function hash(s: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

/** Whitespace and comments don't change what a code path does. */
function normalise(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1").replace(/(^|\n)\s*#[^\n]*/g, "$1").replace(/\s+/g, "");
}

/** The code paths that serve each flag read: the enclosing function, fingerprinted. */
export function treatmentRegions(text: string): TreatmentRegion[] {
  const refs = scan(text).filter((r) => r.kind !== "event");
  if (!refs.length) return [];
  const lines = text.split("\n");
  const lineStarts: number[] = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") lineStarts.push(i + 1);
  const pairs = blocks(text);
  const out: TreatmentRegion[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const offset = lineStarts[ref.line] + ref.start;
    let start = ref.line, end = ref.line, fn = "(top level)", body = lines[ref.line];
    const enclosing = pairs.filter(([o, c]) => o < offset && offset < c).sort((a, b) => b[0] - a[0]);
    const fnBlock = enclosing.find(([o]) => functionHeader(text, o) !== null);
    if (fnBlock) {
      const [o, c] = fnBlock;
      fn = functionHeader(text, o) || "(anonymous)";
      start = text.slice(0, o).split("\n").length - 1;
      end = text.slice(0, c).split("\n").length - 1;
      body = text.slice(o, matchBrace(text, o) + 1);
    } else {
      const py = pythonRegion(lines, ref.line);
      if (py) { start = py.start; end = py.end; fn = py.fn; body = lines.slice(py.start, py.end + 1).join("\n"); }
    }
    const key = `${ref.name}:${fn}:${start}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ flag: ref.name, fn, line: ref.line, startLine: start, endLine: end, fingerprint: hash(normalise(body)) });
  }
  return out;
}

// ---- lock

const variantMap = (e: Experiment, f: Feature): Record<string, string> => {
  const out: Record<string, string> = { control: String(e.experiment_rollout?.feature_state_value?.value ?? f.initial_value ?? "") };
  for (const o of f.multivariate_options) out[o.key ?? `#${o.id}`] = String(o.string_value ?? o.integer_value ?? o.boolean_value ?? "");
  return out;
};
const splitMap = (e: Experiment, f: Feature): Record<string, number> => {
  const vals = e.experiment_rollout?.multivariate_feature_state_values ?? [];
  const out: Record<string, number> = {};
  let sum = 0;
  for (const v of vals) { const o = f.multivariate_options.find((x) => x.id === v.multivariate_feature_option); out[o?.key ?? `#${v.multivariate_feature_option}`] = v.percentage_allocation; sum += v.percentage_allocation; }
  if (vals.length) out.control = Math.round((100 - sum) * 100) / 100;
  return out;
};
const metricList = (e: Experiment, metrics: Metric[]): string[] =>
  (e.metrics ?? []).map((m) => `${metrics.find((x) => x.id === m.metric)?.definition.event ?? m.metric_name} (${m.aggregation}, ${m.expected_direction})`).sort();

export function lockEntry(e: Experiment, f: Feature, metrics: Metric[], files: { path: string; text: string }[]): LockedExperiment {
  const code = files.flatMap((file) => treatmentRegions(file.text).filter((r) => r.flag === f.name).map((r) => ({ file: file.path, fn: r.fn, fingerprint: r.fingerprint })));
  return { id: e.id, name: e.name, flag: f.name, startedAt: e.started_at, variants: variantMap(e, f), split: splitMap(e, f), metrics: metricList(e, metrics), code };
}

export function newLock(environment: string, experiments: LockedExperiment[]): TreatmentLock {
  return {
    version: 1,
    note: "Written by Petri. Records what each running experiment serves so changes made while it runs are caught (PETRI013). Commit it; Petri removes an entry when the experiment is completed.",
    lockedAt: new Date().toISOString(),
    environment,
    experiments,
  };
}

/** Code drift in one file: a locked code path whose fingerprint changed, or a new code path reading a locked flag. */
export function codeDrift(lock: TreatmentLock, file: string, text: string, running?: Set<number>): Finding[] {
  const out: Finding[] = [];
  const regions = treatmentRegions(text);
  for (const e of lock.experiments) {
    if (running && !running.has(e.id)) continue;
    const mine = e.code.filter((c) => c.file === file);
    for (const r of regions.filter((x) => x.flag === e.flag)) {
      const locked = mine.find((c) => c.fn === r.fn);
      const at = { line: r.line, start: 0, end: 200 };
      if (!locked) {
        out.push({ ...at, code: TREATMENT_CODE, severity: "warning",
          message: `${r.fn === "(top level)" ? "This code" : `${r.fn}()`} reads "${e.flag}", which is in running experiment "${e.name}", but it wasn't serving that experiment when it started. Users reaching it now get a treatment the experiment didn't start with.` });
      } else if (locked.fingerprint !== r.fingerprint) {
        out.push({ ...at, code: TREATMENT_CODE, severity: "error",
          message: `${r.fn}() serves running experiment "${e.name}" and has changed since the experiment started (lock ${locked.fingerprint.slice(0, 7)} → ${r.fingerprint.slice(0, 7)}). Users before and after this change saw different treatments, so the results will mix them. Revert it, or finish the experiment and start a new one.` });
      }
    }
  }
  return out;
}

/** Flagsmith-side drift: variant values or keys, the split, or the metrics changed since the lock. */
export function definitionDrift(locked: LockedExperiment, e: Experiment, f: Feature, metrics: Metric[]): string[] {
  const out: string[] = [];
  const now = variantMap(e, f), was = locked.variants;
  for (const k of new Set([...Object.keys(was), ...Object.keys(now)])) {
    if (!(k in now)) out.push(`variant "${k}" is gone`);
    else if (!(k in was)) out.push(`variant "${k}" was added`);
    else if (now[k] !== was[k]) out.push(`variant "${k}" now serves ${JSON.stringify(now[k])} instead of ${JSON.stringify(was[k])}`);
  }
  const split = splitMap(e, f);
  if (JSON.stringify(split) !== JSON.stringify(locked.split) && Object.keys(locked.split).length) out.push(`the split changed from ${fmtSplit(locked.split)} to ${fmtSplit(split)}`);
  const m = metricList(e, metrics);
  if (JSON.stringify(m) !== JSON.stringify(locked.metrics)) out.push(`the metrics changed from [${locked.metrics.join("; ")}] to [${m.join("; ")}]`);
  return out;
}
const fmtSplit = (s: Record<string, number>) => Object.entries(s).map(([k, v]) => `${k} ${v}%`).join(" / ");

// ---- decision memory

/** The evidence behind completing an experiment, captured at the moment it is completed. */
export function decisionRecord(e: Experiment, f: Feature, metrics: Metric[], results: ResultsPayload | null, decision: Decision["decision"], variantKey?: string, at = new Date()): Decision {
  const values = variantMap(e, f);
  const winner = decision === "variant" ? variantKey ?? "?" : decision === "control" ? "control" : "off";
  const primary = results ? summarise(results, e, metrics)[0] : undefined;
  const arm = primary?.arms.find((a) => a.key === (decision === "variant" ? variantKey : primary.best?.key));
  return {
    id: e.id, name: e.name, flag: f.name, decision, winner,
    value: decision === "disable" ? "" : values[winner] ?? "",
    decidedAt: at.toISOString(),
    metric: primary?.name ?? "",
    lift: arm?.inference?.lift ?? null, ciLow: arm?.inference?.ci_low ?? null, ciHigh: arm?.inference?.ci_high ?? null,
    chanceToWin: arm?.inference?.chance_to_win ?? null, expectedLoss: arm?.expectedLoss ?? null,
    n: primary?.arms.reduce((s, a) => s + a.n, 0) ?? 0,
  };
}

/** One line of evidence, for a lens or a report. */
export function describeEvidence(d: Decision): string {
  const day = new Date(d.decidedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  const verb = d.decision === "variant" ? `${d.winner} won` : d.decision === "control" ? "control kept" : "flag turned off";
  const stats = d.lift !== null && d.decision === "variant"
    ? `: ${fmtLift(d.lift)} ${d.metric.toLowerCase()} [${fmtLift(d.ciLow ?? 0)} … ${fmtLift(d.ciHigh ?? 0)}], ${Math.round((d.chanceToWin ?? 0) * 100)}% to beat control, ${d.n.toLocaleString("en-US")} users`
    : d.n ? ` after ${d.n.toLocaleString("en-US")} users` : "";
  return `Decided by experiment “${d.name}” on ${day}, ${verb}${stats}${d.early ? " (decided before its pre-registered stop)" : ""}`;
}

/** Lines whose string literals are a decided value: the code that experiment decided. */
export function decisionAnchors(text: string, decisions: Decision[]): { line: number; decision: Decision }[] {
  const out: { line: number; decision: Decision }[] = [];
  const lines = text.split("\n");
  for (const d of decisions) {
    if (d.value.trim().length < 3) continue;   // too generic to anchor ("on", "1"…)
    const literals = [`"${d.value}"`, `'${d.value}'`, `\`${d.value}\``];
    lines.forEach((l, i) => { if (literals.some((q) => l.includes(q))) out.push({ line: i, decision: d }); });
  }
  return out;
}

// ---- pre-registered stop

/** Progress towards a locked experiment's planned stop. Display only: it never changes the verdict. */
export function stopProgress(locked: LockedExperiment | undefined, n: number, now = new Date(), usersPerHour?: number): { reached: boolean; text: string } | null {
  const stop = locked?.plannedStop;
  if (!stop || (!stop.at && !stop.n)) return null;
  const parts: string[] = [];
  let reached = true;
  if (stop.n) {
    parts.push(`${n.toLocaleString("en-US")} / ${stop.n.toLocaleString("en-US")} users${stop.mde ? ` (enough for ${stop.mde > 0 ? "+" : ""}${Math.round(stop.mde * 100)}%)` : ""}`);
    if (n < stop.n) {
      reached = false;
      if (usersPerHour && usersPerHour > 0) { const h = (stop.n - n) / usersPerHour; parts.push(`ETA ${h >= 48 ? `${Math.round(h / 24)} days` : `${Math.max(1, Math.round(h))} h`} at ${Math.round(usersPerHour)}/h`); }
    }
  }
  if (stop.at) {
    const at = new Date(stop.at);
    const hours = (at.getTime() - now.getTime()) / 3_600_000;
    const when = at.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    if (hours > 0) { reached = false; parts.push(`stops ${when} (${hours >= 48 ? `${Math.round(hours / 24)} days` : hours >= 1 ? `${Math.round(hours)} h` : `${Math.max(1, Math.round(hours * 60))} min`} left)`); }
    else parts.push(`planned stop ${when} passed`);
  }
  return { reached, text: reached ? `planned stop reached (${parts.join(", ")})` : `pre-registered: ${parts.join(", ")}` };
}

// ---- offline event checks from the lock

/** The event name of a locked metric entry ("checkout_completed (occurrence, increase)"). */
const lockedEvent = (m: string) => m.replace(/\s*\(.*\)\s*$/, "");

/**
 * PETRI002/PETRI003 without Flagsmith: the lock records each running
 * experiment's metric events, so a renamed event or a metric that nothing
 * sends any more is caught in CI with no secrets.
 */
export function lockEventChecks(lock: TreatmentLock, files: { path: string; text: string }[]): (Finding & { file: string })[] {
  const out: (Finding & { file: string })[] = [];
  const wanted = new Map<string, string>();   // event → experiment name
  for (const e of lock.experiments) for (const m of e.metrics) wanted.set(lockedEvent(m), e.name);
  if (!wanted.size) return out;
  const sent = new Set<string>();
  for (const f of files) for (const r of scan(f.text)) {
    if (r.kind !== "event") continue;
    sent.add(r.name);
    if (wanted.has(r.name) || r.name.startsWith("$")) continue;
    const near = [...wanted.keys()].find((w) => w.toLowerCase().replace(/[^a-z0-9]/g, "") === r.name.toLowerCase().replace(/[^a-z0-9]/g, ""));
    if (near) out.push({ file: f.path, code: "PETRI002", severity: "error", line: r.line, start: r.start, end: r.end,
      message: `Event "${r.name}" doesn't match the metric event "${near}" that running experiment "${wanted.get(near)}" counts (petri.lock.json). Event names are case-sensitive, so these events are stored but never counted.`,
      fix: { title: `Rename event to "${near}"`, kind: "rename", replacement: near } });
  }
  for (const [event, exp] of wanted) {
    if (sent.has(event)) continue;
    const e = lock.experiments.find((x) => x.name === exp);
    const where = e?.code[0];
    const file = where?.file ?? "petri.lock.json";
    const line = where ? Math.max(0, (files.find((f) => f.path === where.file)?.text.split("\n").findIndex((l) => l.includes(e!.flag)) ?? 0)) : 0;
    out.push({ file, code: "PETRI003", severity: "warning", line, start: 0, end: 200,
      message: `Running experiment "${exp}" counts event "${event}" (petri.lock.json), but nothing in this repository sends it any more. That metric reads 0 for every arm.` });
  }
  return out;
}
