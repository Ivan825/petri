#!/usr/bin/env node
// Generated from extension/src/cli.ts by `npm run build`. Do not edit.

// src/cli.ts
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, resolve, extname } from "node:path";
import { parseArgs } from "node:util";

// src/api.ts
var FlagsmithError = class _FlagsmithError extends Error {
  constructor(status, body, method, path) {
    super(`${method} ${path} \u2192 ${status}: ${_FlagsmithError.summarise(body)}`);
    this.status = status;
    this.body = body;
    this.method = method;
    this.path = path;
  }
  static summarise(body) {
    try {
      const json = JSON.parse(body);
      if (typeof json.detail === "string") return json.detail;
      return JSON.stringify(json).slice(0, 300);
    } catch {
      return body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
    }
  }
};
var FlagsmithClient = class {
  apiUrl;
  authHeader;
  constructor(apiUrl2, credential2) {
    this.apiUrl = normaliseApiUrl(apiUrl2);
    this.authHeader = /^(Api-Key|Token|Bearer) /.test(credential2) ? credential2 : credential2.includes(".") ? `Api-Key ${credential2}` : `Token ${credential2}`;
  }
  /** The dashboard URL that matches this API (self-hosted serves both on one origin). */
  get dashboardUrl() {
    const u = new URL(this.apiUrl);
    if (u.hostname === "api.flagsmith.com") return "https://app.flagsmith.com";
    return `${u.protocol}//${u.host}`;
  }
  async request(method, path, body) {
    const res = await fetch(this.apiUrl + path, {
      method,
      headers: {
        Authorization: this.authHeader,
        Accept: "application/json",
        ...body !== void 0 ? { "Content-Type": "application/json" } : {}
      },
      body: body !== void 0 ? JSON.stringify(body) : void 0
    });
    const text = await res.text();
    if (!res.ok) throw new FlagsmithError(res.status, text, method, path);
    return text ? JSON.parse(text) : void 0;
  }
  send(req) {
    return this.request(req.method, req.path, req.body);
  }
  async list(path) {
    const out = [];
    let next = path;
    while (next) {
      const page = await this.request("GET", next);
      if (Array.isArray(page)) return page;
      out.push(...page.results);
      next = page.next ? page.next.replace(this.apiUrl, "") : null;
      if (next && /^https?:/.test(next)) next = new URL(next).pathname.replace(/^\/api\/v1/, "") + new URL(next).search;
    }
    return out;
  }
  // ---- discovery
  organisations() {
    return this.list("/organisations/");
  }
  projects(organisation) {
    return this.list(`/projects/${organisation ? `?organisation=${organisation}` : ""}`);
  }
  environments(project) {
    return this.list(`/environments/?project=${project}`);
  }
  features(project) {
    return this.list(`/projects/${project}/features/?page_size=999`);
  }
  featureStates(envKey2) {
    return this.list(`/environments/${envKey2}/featurestates/?page_size=999`);
  }
  // ---- experiments
  experiments(envKey2) {
    return this.list(`/environments/${envKey2}/experiments/?page_size=100`);
  }
  experiment(envKey2, id) {
    return this.request("GET", `/environments/${envKey2}/experiments/${id}/`);
  }
  metrics(envKey2) {
    return this.list(`/environments/${envKey2}/experiment-metrics/?page_size=999`);
  }
  async results(envKey2, id) {
    const r = await this.request("GET", `/environments/${envKey2}/experiments/${id}/results/`);
    return r.results;
  }
  warehouse(envKey2) {
    return this.request("GET", `/environments/${envKey2}/warehouse-connections/`).then((w) => w[0] ?? null);
  }
  // ---- planned mutations (built here, sent by whoever obtained approval)
  plan = {
    createFeature: (project, f) => ({
      method: "POST",
      path: `/projects/${project}/features/`,
      body: {
        name: f.name,
        type: "MULTIVARIATE",
        description: f.description ?? "",
        initial_value: f.control,
        default_enabled: true,
        multivariate_options: f.variants.map((v) => ({ type: "unicode", string_value: v.value, key: v.key, default_percentage_allocation: 0 }))
      }
    }),
    createMetric: (envKey2, m) => ({
      method: "POST",
      path: `/environments/${envKey2}/experiment-metrics/`,
      body: { name: m.name, description: m.description, aggregation: m.aggregation, direction: m.direction, definition: { version: 1, event: m.event } }
    }),
    createExperiment: (envKey2, e) => ({
      method: "POST",
      path: `/environments/${envKey2}/experiments/`,
      body: { feature: e.feature, name: e.name, hypothesis: e.hypothesis, metrics: e.metrics, experiment_rollout: e.rollout }
    }),
    start: (envKey2, id) => ({ method: "POST", path: `/environments/${envKey2}/experiments/${id}/start/` }),
    pause: (envKey2, id) => ({ method: "POST", path: `/environments/${envKey2}/experiments/${id}/pause/` }),
    complete: (envKey2, id, decision, variant) => ({
      method: "POST",
      path: `/environments/${envKey2}/experiments/${id}/complete/`,
      body: decision === "variant" ? { rollout_decision: decision, rollout_variant: variant } : { rollout_decision: decision }
    }),
    refreshResults: (envKey2, id) => ({ method: "POST", path: `/environments/${envKey2}/experiments/${id}/results/refresh/` }),
    refreshExposures: (envKey2, id) => ({ method: "POST", path: `/environments/${envKey2}/experiments/${id}/exposures/refresh/` }),
    enableWarehouse: (envKey2) => ({
      method: "POST",
      path: `/environments/${envKey2}/warehouse-connections/`,
      body: { warehouse_type: "postgres", name: "Flagsmith database", config: { source: "flagsmith_database" } }
    }),
    /** Works around PATCH mv-options returning 500 without `feature` (upstream bug). */
    setVariantKey: (project, feature, opt, key) => ({
      method: "PUT",
      path: `/projects/${project}/features/${feature}/mv-options/${opt.id}/`,
      body: { feature, type: opt.type, string_value: opt.string_value, integer_value: opt.integer_value, boolean_value: opt.boolean_value, default_percentage_allocation: opt.default_percentage_allocation, key }
    })
  };
  // ---- SDK API (environment key auth)
  async identityFlags(envKey2, identifier) {
    const res = await fetch(`${this.apiUrl}/identities/?identifier=${encodeURIComponent(identifier)}`, { headers: { "X-Environment-Key": envKey2 } });
    if (!res.ok) throw new FlagsmithError(res.status, await res.text(), "GET", "/identities/");
    return (await res.json()).flags;
  }
};
function normaliseApiUrl(url) {
  let u = url.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(u)) u = `http://${u}`;
  if (!/\/api\/v1$/.test(u)) u = u.replace(/\/api$/, "") + "/api/v1";
  return u;
}

// src/scanner.ts
var FLAG_METHODS = {
  getExperimentFlag: "experiment",
  get_experiment_flag: "experiment",
  GetExperimentFlag: "experiment",
  useExperiment: "experiment",
  trackExposureEvent: "exposure",
  track_exposure_event: "exposure",
  getValue: "read",
  hasFeature: "read",
  isFeatureEnabled: "read",
  getFeatureValue: "read",
  getFlag: "read",
  is_feature_enabled: "read",
  get_feature_value: "read",
  get_flag: "read",
  IsFeatureEnabled: "read",
  GetFeatureValue: "read",
  GetFlag: "read",
  useFlag: "read",
  trackEvent: "event",
  track_event: "event",
  TrackEvent: "event"
};
var CALL = new RegExp(
  String.raw`\b(${Object.keys(FLAG_METHODS).join("|")})\s*\(\s*(["'\`])([^"'\`\n]{1,256})\2`,
  "g"
);
var USE_FLAGS = /\buseFlags\s*\(\s*\[([^\]]*)\]/g;
var STRING = /(["'`])([^"'`\n]{1,256})\1/g;
function scan(text) {
  const refs = [];
  const lineStarts = computeLineStarts(text);
  for (const m of text.matchAll(CALL)) {
    const [, method, , name] = m;
    const nameOffset = m.index + m[0].lastIndexOf(name);
    const { line, col } = position(lineStarts, nameOffset);
    refs.push({ kind: FLAG_METHODS[method], name, method, line, start: col, end: col + name.length, argCount: countArgs(text, m.index + m[0].indexOf("(")) });
  }
  for (const m of text.matchAll(USE_FLAGS)) {
    const listStart = m.index + m[0].indexOf("[") + 1;
    for (const s of m[1].matchAll(STRING)) {
      const off = listStart + s.index + 1;
      const { line, col } = position(lineStarts, off);
      refs.push({ kind: "read", name: s[2], method: "useFlags", line, start: col, end: col + s[2].length, argCount: 1 });
    }
  }
  return refs.sort((a, b) => a.line - b.line || a.start - b.start);
}
function fileFacts(text) {
  const lineStarts = computeLineStarts(text);
  const init = /(?:\bflagsmith\.init|\bnew\s+Flagsmith|\bFlagsmith\s*\()\s*\(?\s*\{/.exec(text);
  let initBody = "";
  if (init) {
    const open = init.index + init[0].lastIndexOf("{");
    initBody = text.slice(open, matchBrace(text, open) + 1);
  }
  return {
    initLine: init ? position(lineStarts, init.index).line : null,
    initHasEnableEvents: /enableEvents\s*:\s*true|enable_events\s*=\s*True/.test(initBody),
    initHasLocalEvaluation: /enableLocalEvaluation\s*:\s*true/.test(initBody),
    initHasEventsApiUrl: /eventsApiUrl|events_api_url/.test(initBody),
    hasIdentify: /\.identify\s*\(|getIdentityFlags|get_identity_flags/.test(text),
    hasFlush: /\.(flushEvents|close|flush)\s*\(/.test(text),
    isServerSide: /\bnew\s+Flagsmith\b/.test(text),
    initApiUrl: /\b(?:apiUrl|api|api_url)\s*[:=]\s*(["'`])([^"'`\n]+)\1/.exec(initBody)?.[2] ?? null
  };
}
function countArgs(text, openParen) {
  let depth = 0, args = 0, sawToken = false;
  let quote = null;
  for (let i = openParen; i < Math.min(text.length, openParen + 2e3); i++) {
    const c = text[i];
    if (quote) {
      if (c === quote && text[i - 1] !== "\\") quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      sawToken = true;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") {
      depth++;
      if (depth > 1) sawToken = true;
      continue;
    }
    if (c === ")" || c === "]" || c === "}") {
      depth--;
      if (depth === 0) return sawToken ? args + 1 : args;
      continue;
    }
    if (c === "," && depth === 1) {
      args++;
      sawToken = false;
      continue;
    }
    if (!/\s/.test(c)) sawToken = true;
  }
  return args + 1;
}
function matchBrace(text, open) {
  const pair = { "{": "}", "(": ")", "[": "]" };
  const want = pair[text[open]];
  let depth = 0;
  let quote = null;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote && text[i - 1] !== "\\") quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      continue;
    }
    if (c === text[open]) depth++;
    else if (c === want && --depth === 0) return i;
  }
  return text.length - 1;
}
function computeLineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return starts;
}
function position(lineStarts, offset) {
  let lo = 0, hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = lo + hi + 1 >> 1;
    if (lineStarts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo, col: offset - lineStarts[lo] };
}
function closest(name, candidates) {
  let best = null;
  let bestScore = Infinity;
  for (const c of candidates) {
    if (c === name) return c;
    const d = c.toLowerCase() === name.toLowerCase() ? 0.5 : levenshtein(name.toLowerCase(), c.toLowerCase());
    if (d < bestScore) {
      bestScore = d;
      best = c;
    }
  }
  return best && bestScore <= Math.max(2, Math.floor(name.length / 4)) ? best : null;
}
function levenshtein(a, b) {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

// src/envfile.ts
function parseEnvFile(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(raw);
    if (!m || raw.trimStart().startsWith("#")) continue;
    out[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

// src/insights.ts
var CODES = {
  unknownFlag: "PETRI001",
  eventMismatch: "PETRI002",
  metricNeverTracked: "PETRI003",
  variantWithoutKey: "PETRI004",
  readBypassesExposure: "PETRI005",
  missingIdentity: "PETRI006",
  eventsDisabled: "PETRI007",
  noFlush: "PETRI008",
  phantomVariant: "PETRI009",
  decidedFlag: "PETRI010",
  noWarehouse: "PETRI011",
  eventsToCloud: "PETRI012"
};
function activeExperimentFor(snap, featureName) {
  const feature = snap.features.find((f) => f.name === featureName);
  if (!feature) return void 0;
  const forFeature = snap.experiments.filter((e) => (typeof e.feature === "number" ? e.feature : e.feature.id) === feature.id);
  return forFeature.find((e) => e.status !== "completed") ?? forFeature[0];
}
function variantKeys(feature) {
  return ["control", ...feature.multivariate_options.map((o2) => o2.key).filter((k) => !!k)];
}
function analyse(refs, facts, snap) {
  const out = [];
  const featureNames = snap.features.map((f) => f.name);
  const metricEvents = new Map(snap.metrics.map((m) => [m.definition.event, m]));
  const experimentRefs = refs.filter((r) => r.kind === "experiment");
  for (const ref of refs) {
    const at = { line: ref.line, start: ref.start, end: ref.end };
    if (ref.kind === "event") {
      if (ref.name.startsWith("$")) continue;
      if (!metricEvents.has(ref.name)) {
        const near = closest(ref.name, [...metricEvents.keys()]);
        if (near) {
          out.push({
            ...at,
            code: CODES.eventMismatch,
            severity: "error",
            message: `Event "${ref.name}" doesn't match any metric. Metric "${metricEvents.get(near).name}" listens for "${near}". Event names are case-sensitive, so these events are stored but never counted.`,
            fix: { title: `Rename event to "${near}"`, kind: "rename", replacement: near }
          });
        } else if (snap.metrics.length) {
          out.push({
            ...at,
            code: CODES.eventMismatch,
            severity: "info",
            message: `No experiment metric uses event "${ref.name}" yet. It's stored, but no experiment will read it.`
          });
        }
      }
      continue;
    }
    const feature = snap.features.find((f) => f.name === ref.name);
    if (!feature) {
      const near = closest(ref.name, featureNames);
      out.push({
        ...at,
        code: CODES.unknownFlag,
        severity: "warning",
        message: near ? `No flag named "${ref.name}" in this project. Did you mean "${near}"? Right now this always returns the SDK default.` : `No flag named "${ref.name}" in this project, so this always returns the SDK default.`,
        fix: near ? { title: `Change to "${near}"`, kind: "rename", replacement: near } : void 0
      });
      continue;
    }
    const experiment = activeExperimentFor(snap, feature.name);
    if (!experiment) continue;
    const live = experiment.status === "running" || experiment.status === "paused";
    if (experiment.status === "completed" && ref.kind !== "exposure") {
      out.push({
        ...at,
        code: CODES.decidedFlag,
        severity: "hint",
        message: `Experiment "${experiment.name}" is finished (${describeDecision(experiment, feature)}). The other code path is now dead code.`,
        fix: { title: "Remove the losing code path\u2026", kind: "command", command: "petri.cleanupFlag", args: [{ feature: feature.name }] }
      });
      continue;
    }
    if (ref.kind === "experiment" || ref.kind === "exposure") {
      const missingKeys = feature.multivariate_options.filter((o2) => !o2.key);
      if (missingKeys.length && live) {
        out.push({
          ...at,
          code: CODES.variantWithoutKey,
          severity: "error",
          message: `${missingKeys.length} variant(s) of "${feature.name}" have no key (${missingKeys.map((o2) => JSON.stringify(o2.string_value)).join(", ")}). Exposures can't be matched to a variant reliably.`,
          fix: { title: "Set variant keys\u2026", kind: "command", command: "petri.fixVariantKeys", args: [{ feature: feature.name }] }
        });
      }
      const results = snap.results.get(experiment.id);
      const phantoms = results ? phantomVariants(results, feature) : [];
      if (phantoms.length) {
        out.push({
          ...at,
          code: CODES.phantomVariant,
          severity: "error",
          message: `Results contain ${phantoms.length === 1 ? "an arm" : "arms"} that isn't a variant of "${feature.name}": ${phantoms.map((p) => `"${p}"`).join(", ")}. Something sent $flag_exposure with the served value instead of the variant key, so those identities are split off and the comparison is skewed.`
        });
      }
      if (ref.kind === "experiment" && facts.isServerSide && ref.argCount < 2 && ref.method !== "useExperiment") {
        out.push({
          ...at,
          code: CODES.missingIdentity,
          severity: "error",
          message: `getExperimentFlag("${ref.name}") needs an identifier on the server SDK. Without one, nobody is enrolled and no exposure is recorded.`
        });
      } else if (ref.kind === "experiment" && !facts.isServerSide && !facts.hasIdentify && facts.initLine !== null) {
        out.push({
          ...at,
          code: CODES.missingIdentity,
          severity: "warning",
          message: `"${ref.name}" is an experiment flag, but this file never calls identify(). Anonymous visitors aren't bucketed into variants or counted.`
        });
      }
    }
    if (ref.kind === "read" && live && !experimentRefs.some((r) => r.name === ref.name) && !refs.some((r) => r.kind === "exposure" && r.name === ref.name)) {
      out.push({
        ...at,
        code: CODES.readBypassesExposure,
        severity: "warning",
        message: `"${ref.name}" is in running experiment "${experiment.name}", but ${ref.method}() doesn't send an exposure event. Users who see this code path won't be counted. Use getExperimentFlag().`,
        fix: ref.method === "getValue" || ref.method === "getFeatureValue" || ref.method === "hasFeature" ? { title: "Switch to getExperimentFlag()", kind: "command", command: "petri.useExperimentFlag", args: [{ line: ref.line, method: ref.method }] } : void 0
      });
    }
    if (live && snap.warehouseEnabled === false && ref.kind === "experiment") {
      out.push({
        ...at,
        code: CODES.noWarehouse,
        severity: "error",
        message: `This environment has no warehouse connection, so exposures and events are rejected (404) and "${experiment.name}" will never get results.`,
        fix: { title: "Store events in the Flagsmith database\u2026", kind: "command", command: "petri.enableWarehouse", args: [] }
      });
    }
    if (live && ref.kind === "experiment") {
      for (const m of experiment.metrics ?? []) {
        const metric = snap.metrics.find((x) => x.id === m.metric);
        if (metric && !snap.trackedEvents.has(metric.definition.event)) {
          out.push({
            ...at,
            code: CODES.metricNeverTracked,
            severity: "warning",
            message: `Metric "${metric.name}" counts event "${metric.definition.event}", but nothing in this workspace calls trackEvent("${metric.definition.event}"). It will read 0 for every variant.`
          });
        }
      }
    }
  }
  const needsEvents = refs.some((r) => r.kind === "experiment" || r.kind === "event" || r.kind === "exposure");
  if (needsEvents && facts.initLine !== null && !facts.initHasEnableEvents) {
    out.push({
      code: CODES.eventsDisabled,
      severity: "error",
      line: facts.initLine,
      start: 0,
      end: 200,
      message: "This SDK is initialised without enableEvents: true, so exposures and trackEvent calls are silently dropped."
    });
  }
  if (needsEvents && snap.selfHosted && facts.initLine !== null && facts.initHasEnableEvents && !facts.initHasEventsApiUrl) {
    out.push({
      code: CODES.eventsToCloud,
      severity: "error",
      line: facts.initLine,
      start: 0,
      end: 200,
      message: "You're on self-hosted Flagsmith, but eventProcessorConfig.eventsApiUrl isn't set, so the SDK sends exposures and events to Flagsmith Cloud (events.api.flagsmith.com). Your experiments will never see them. Set eventsApiUrl to your Flagsmith's /api/ URL."
    });
  }
  if (needsEvents && facts.isServerSide && facts.initLine !== null && !facts.hasFlush) {
    out.push({
      code: CODES.noFlush,
      severity: "warning",
      line: facts.initLine,
      start: 0,
      end: 200,
      message: "Events are batched in memory. Call flagsmith.close() (or flushEvents()) before the process exits, or the last batch is lost."
    });
  }
  return out;
}
function phantomVariants(results, feature) {
  const known = new Set(variantKeys(feature));
  const seen = /* @__PURE__ */ new Set();
  for (const m of results.metrics) for (const k of Object.keys(m.variants)) if (!known.has(k)) seen.add(k);
  return [...seen];
}
function describeDecision(e, feature) {
  if (e.rollout_decision === "control") return "kept control";
  if (e.rollout_decision === "disable") return "flag disabled";
  if (e.rollout_decision === "variant") {
    const opt = feature?.multivariate_options.find((o2) => o2.id === e.rollout_variant);
    return `rolled out ${opt?.key ?? "variant"}`;
  }
  return "no decision";
}

// src/cli.ts
var EXTENSIONS = /* @__PURE__ */ new Set([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".py", ".go", ".rb", ".java", ".kt", ".swift", ".dart", ".php", ".cs", ".rs", ".vue", ".svelte"]);
var SKIP_DIRS = /* @__PURE__ */ new Set(["node_modules", "dist", "build", "out", ".git", ".next", "vendor", "venv", ".venv", "coverage", "__pycache__"]);
var OFFLINE_CODES = /* @__PURE__ */ new Set(["PETRI007", "PETRI008", "PETRI012"]);
var RANK = { error: 3, warning: 2, info: 1, hint: 0 };
var input = (name) => process.env[`INPUT_${name.toUpperCase()}`] || void 0;
var { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "api-url": { type: "string" },
    environment: { type: "string" },
    "self-hosted": { type: "boolean" },
    format: { type: "string" },
    "fail-on": { type: "string" },
    help: { type: "boolean", short: "h" }
  }
});
if (o.help) {
  console.log(`petri-check: catch Flagsmith experiments that silently lose or skew their data.

Usage: petri-check [dir] [options]

  --api-url URL          Flagsmith API (default: flagsmith.json, then Flagsmith Cloud)
                         Credentials: FLAGSMITH_API_KEY, FLAGSMITH_API_KEY_<host>, or flagsmith.env in [dir]
  --environment KEY      Environment to check against (default: flagsmith.json)
  --self-hosted          Offline: treat the code as talking to self-hosted Flagsmith
  --format FORMAT        text | github | json (default: text, github in Actions)
  --fail-on LEVEL        error | warning | never (default: error)

Without FLAGSMITH_API_KEY and an environment, only the code-only rules run
(PETRI007, PETRI008, PETRI012). With them, all 12 run against live Flagsmith data.
Rules: https://github.com/Ivan825/petri/blob/main/docs/diagnostics.md`);
  process.exit(0);
}
var root = resolve(positionals[0] ?? input("path") ?? ".");
var format = o.format ?? input("format") ?? (process.env.GITHUB_ACTIONS ? "github" : "text");
var failOn = o["fail-on"] ?? input("fail_on") ?? "error";
var binding = existsSync(join(root, "flagsmith.json")) ? JSON.parse(readFileSync(join(root, "flagsmith.json"), "utf8")) : {};
var envFile = existsSync(join(root, "flagsmith.env")) ? parseEnvFile(readFileSync(join(root, "flagsmith.env"), "utf8")) : {};
var env = (name) => process.env[name] ?? envFile[name];
var apiUrl = o["api-url"] ?? input("api_url") ?? env("FLAGSMITH_API_URL") ?? binding.apiUrl ?? "https://api.flagsmith.com";
var envKey = o.environment ?? input("environment") ?? env("FLAGSMITH_ENVIRONMENT") ?? binding.environment;
var credential = env("FLAGSMITH_API_KEY") ?? cliCredential(apiUrl);
var isCloud = (url) => /(^|\.)flagsmith\.com$/.test(new URL(normaliseApiUrl(url)).hostname);
function cliCredential(url) {
  const host = new URL(normaliseApiUrl(url)).host;
  return env(`FLAGSMITH_API_KEY_${host.replace(/-/g, "--").replace(/[.:]/g, "_")}`);
}
function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name) || name.startsWith(".") && name !== ".") continue;
    const path = join(dir, name);
    const st = statSync(path, { throwIfNoEntry: false });
    if (!st) continue;
    if (st.isDirectory()) yield* walk(path);
    else if (EXTENSIONS.has(extname(name)) && st.size < 1e6) yield path;
  }
}
async function liveSnapshot(trackedEvents2) {
  const client = new FlagsmithClient(apiUrl, credential);
  let projectId;
  for (const p of await client.projects()) {
    if ((await client.environments(p.id)).some((e) => e.api_key === envKey)) {
      projectId = p.id;
      break;
    }
  }
  if (projectId === void 0) throw new Error(`Environment ${envKey} not found with this credential at ${client.apiUrl}`);
  const [features, states, experiments, metrics, warehouse] = await Promise.all([
    client.features(projectId),
    client.featureStates(envKey),
    client.experiments(envKey).catch(() => []),
    client.metrics(envKey).catch(() => []),
    client.warehouse(envKey).catch(() => void 0)
  ]);
  const detailed = await Promise.all(experiments.map((e) => client.experiment(envKey, e.id).catch(() => e)));
  const results = /* @__PURE__ */ new Map();
  await Promise.all(detailed.filter((e) => e.started_at).map(async (e) => results.set(e.id, (await client.results(envKey, e.id).catch(() => null))?.payload ?? null)));
  return {
    features: features.filter((f) => !f.is_archived),
    states: new Map(states.filter((s) => s.identity === null && s.feature_segment === null).map((s) => [s.feature, s])),
    experiments: detailed,
    metrics,
    results,
    warehouseEnabled: warehouse === void 0 ? null : !!warehouse,
    trackedEvents: trackedEvents2,
    selfHosted: !isCloud(client.apiUrl)
  };
}
var files = [...walk(root)].map((path) => ({ path, text: readFileSync(path, "utf8") }));
var trackedEvents = new Set(files.flatMap((f) => scan(f.text).filter((r) => r.kind === "event").map((r) => r.name)));
var online = Boolean(credential && envKey);
var snapshot = online ? await liveSnapshot(trackedEvents).catch((err) => {
  const cause = err.cause?.code;
  console.error(`petri-check: couldn't read Flagsmith at ${apiUrl} (${cause ?? err.message}). Check --api-url and the API key, or run without credentials for the code-only rules.`);
  process.exit(2);
}) : { features: [], states: /* @__PURE__ */ new Map(), experiments: [], metrics: [], results: /* @__PURE__ */ new Map(), warehouseEnabled: null, trackedEvents };
var findings = [];
for (const f of files) {
  const refs = scan(f.text);
  const facts = fileFacts(f.text);
  if (!refs.length && facts.initLine === null) continue;
  const selfHosted = online ? snapshot.selfHosted : Boolean(o["self-hosted"] || input("self_hosted") === "true" || binding.apiUrl && !isCloud(binding.apiUrl) || facts.initApiUrl && /^https?:\/\//.test(facts.initApiUrl) && !isCloud(facts.initApiUrl));
  for (const finding of analyse(refs, facts, { ...snapshot, selfHosted })) {
    if (!online && !OFFLINE_CODES.has(finding.code)) continue;
    findings.push({ ...finding, file: relative(process.cwd(), f.path) });
  }
}
findings.sort((a, b) => RANK[b.severity] - RANK[a.severity] || a.file.localeCompare(b.file) || a.line - b.line);
var counts = { error: 0, warning: 0, info: 0, hint: 0 };
for (const f of findings) counts[f.severity]++;
if (format === "json") {
  console.log(JSON.stringify({ root, online, files: files.length, counts, findings }, null, 2));
} else if (format === "github") {
  const level = { error: "error", warning: "warning", info: "notice", hint: "notice" };
  for (const f of findings) console.log(`::${level[f.severity]} file=${f.file},line=${f.line + 1},col=${f.start + 1},title=Petri ${f.code}::${f.message.replace(/\n/g, " ")}`);
  console.log(`Petri checked ${files.length} files (${online ? "connected to Flagsmith" : "offline: code-only rules"}): ${counts.error} errors, ${counts.warning} warnings.`);
} else {
  const icon = { error: "\u2716", warning: "\u26A0", info: "\u2139", hint: "\xB7" };
  for (const f of findings) console.log(`${f.file}:${f.line + 1}:${f.start + 1}  ${icon[f.severity]} ${f.code}  ${f.message}`);
  console.log(`
${files.length} files checked ${online ? "against Flagsmith" : "offline (code-only rules; set FLAGSMITH_API_KEY and an environment for all 12)"} \xB7 ${counts.error} errors \xB7 ${counts.warning} warnings \xB7 ${counts.info + counts.hint} notes`);
}
var threshold = failOn === "never" ? Infinity : RANK[failOn];
process.exit(findings.some((f) => RANK[f.severity] >= threshold) ? 1 : 0);
