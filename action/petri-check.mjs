#!/usr/bin/env node
// Generated from extension/src/cli.ts by `npm run build`. Do not edit.

// src/cli.ts
import { resolve as resolve3 } from "node:path";
import { parseArgs } from "node:util";

// src/check.ts
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, resolve, extname } from "node:path";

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
  constructor(apiUrl2, credential) {
    this.apiUrl = normaliseApiUrl(apiUrl2);
    this.authHeader = /^(Api-Key|Token|Bearer) /.test(credential) ? credential : credential.includes(".") ? `Api-Key ${credential}` : `Token ${credential}`;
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
  featureStates(envKey) {
    return this.list(`/environments/${envKey}/featurestates/?page_size=999`);
  }
  // ---- experiments
  experiments(envKey) {
    return this.list(`/environments/${envKey}/experiments/?page_size=100`);
  }
  experiment(envKey, id) {
    return this.request("GET", `/environments/${envKey}/experiments/${id}/`);
  }
  metrics(envKey) {
    return this.list(`/environments/${envKey}/experiment-metrics/?page_size=999`);
  }
  async results(envKey, id) {
    const r = await this.request("GET", `/environments/${envKey}/experiments/${id}/results/`);
    return r.results;
  }
  warehouse(envKey) {
    return this.request("GET", `/environments/${envKey}/warehouse-connections/`).then((w) => w[0] ?? null);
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
    createMetric: (envKey, m) => ({
      method: "POST",
      path: `/environments/${envKey}/experiment-metrics/`,
      body: { name: m.name, description: m.description, aggregation: m.aggregation, direction: m.direction, definition: { version: 1, event: m.event } }
    }),
    createExperiment: (envKey, e) => ({
      method: "POST",
      path: `/environments/${envKey}/experiments/`,
      body: { feature: e.feature, name: e.name, hypothesis: e.hypothesis, metrics: e.metrics, experiment_rollout: e.rollout }
    }),
    start: (envKey, id) => ({ method: "POST", path: `/environments/${envKey}/experiments/${id}/start/` }),
    pause: (envKey, id) => ({ method: "POST", path: `/environments/${envKey}/experiments/${id}/pause/` }),
    complete: (envKey, id, decision, variant) => ({
      method: "POST",
      path: `/environments/${envKey}/experiments/${id}/complete/`,
      body: decision === "variant" ? { rollout_decision: decision, rollout_variant: variant } : { rollout_decision: decision }
    }),
    refreshResults: (envKey, id) => ({ method: "POST", path: `/environments/${envKey}/experiments/${id}/results/refresh/` }),
    refreshExposures: (envKey, id) => ({ method: "POST", path: `/environments/${envKey}/experiments/${id}/exposures/refresh/` }),
    enableWarehouse: (envKey) => ({
      method: "POST",
      path: `/environments/${envKey}/warehouse-connections/`,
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
  async identityFlags(envKey, identifier) {
    const res = await fetch(`${this.apiUrl}/identities/?identifier=${encodeURIComponent(identifier)}`, { headers: { "X-Environment-Key": envKey } });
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
function srmCheck(results, experiment, feature) {
  if (results.srm_p_value !== null && results.srm_p_value !== void 0) return { p: results.srm_p_value, source: "flagsmith" };
  const counts2 = results.metrics[0]?.variants ?? {};
  const keyOf = new Map(feature.multivariate_options.map((o2) => [o2.id, o2.key ?? ""]));
  const split = experiment.experiment_rollout?.multivariate_feature_state_values ?? [];
  const weights = new Map(split.map((v) => [keyOf.get(v.multivariate_feature_option) ?? "", v.percentage_allocation]));
  weights.delete("");
  const variantTotal = [...weights.values()].reduce((s, w) => s + w, 0);
  weights.set("control", Math.max(0, 100 - variantTotal));
  if (!split.length) for (const k of ["control", ...variantKeys(feature)]) weights.set(k, 1);
  const arms = [...weights.entries()].filter(([, w]) => w > 0);
  const n = arms.reduce((s, [k]) => s + (counts2[k]?.n ?? 0), 0);
  if (arms.length < 2 || n < 100) return { p: null, source: null };
  const wSum = arms.reduce((s, [, w]) => s + w, 0);
  const chi = arms.reduce((s, [k, w]) => {
    const expected = n * w / wSum;
    return s + ((counts2[k]?.n ?? 0) - expected) ** 2 / expected;
  }, 0);
  return { p: chiSquareSurvival(chi, arms.length - 1), source: "petri" };
}
function chiSquareSurvival(x, k) {
  const a = k / 2, z = x / 2;
  if (z <= 0) return 1;
  const lnGamma = (v) => {
    const c2 = [76.18009172947146, -86.50532032941678, 24.01409824083091, -1.231739572450155, 0.001208650973866179, -5395239384953e-18];
    let y = v, t = v + 5.5, ser = 1.000000000190015;
    t -= (v + 0.5) * Math.log(t);
    for (const ci of c2) ser += ci / ++y;
    return -t + Math.log(2.5066282746310007 * ser / v);
  };
  const front = Math.exp(-z + a * Math.log(z) - lnGamma(a));
  if (z < a + 1) {
    let sum = 1 / a, term = sum;
    for (let i = 1; i < 500 && Math.abs(term) > Math.abs(sum) * 1e-15; i++) {
      term *= z / (a + i);
      sum += term;
    }
    return Math.min(1, Math.max(0, 1 - front * sum));
  }
  let b = z + 1 - a, c = 1e300, d = 1 / b, h = d;
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c;
    if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < 1e-15) break;
  }
  return Math.min(1, Math.max(0, front * h));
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
function expectedLoss(inf, expected = "increase") {
  const down = expected === "decrease" || expected === "not_increase";
  const mu = down ? -inf.lift : inf.lift;
  const sigma = (inf.ci_high - inf.ci_low) / (2 * 1.959964);
  if (!(sigma > 0)) return Math.max(-mu, 0);
  const z = mu / sigma;
  const pdf = Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);
  return Math.max(0, sigma * pdf - mu * normalCdf(-z));
}
function normalCdf(x) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}
function summarise(results, experiment, metrics) {
  return results.metrics.map((m) => {
    const link = experiment.metrics?.find((x) => x.metric === m.metric_id);
    const metric = metrics.find((x) => x.id === m.metric_id);
    const arms = Object.entries(m.variants).map(([key, v]) => ({
      key,
      n: v.n,
      mean: v.n ? v.sum / v.n : 0,
      inference: m.inference[key] ?? null,
      expectedLoss: m.inference[key] ? expectedLoss(m.inference[key], link?.expected_direction ?? "increase") : null
    }));
    arms.sort((a, b) => a.key === "control" ? -1 : b.key === "control" ? 1 : b.n - a.n);
    const treatments = arms.filter((a) => a.key !== "control" && a.inference);
    const best = treatments.sort((a, b) => b.inference.chance_to_win - a.inference.chance_to_win)[0] ?? null;
    return {
      metricId: m.metric_id,
      name: link?.metric_name ?? metric?.name ?? `Metric ${m.metric_id}`,
      event: metric?.definition.event ?? "?",
      aggregation: link?.aggregation ?? metric?.aggregation ?? "?",
      expected: link?.expected_direction ?? "increase",
      arms,
      best,
      collecting: !best
    };
  });
}
function recommend(summaries, srm, phantoms) {
  const reasons = [];
  if (phantoms.length) return { verdict: "investigate", variantKey: null, reasons: [`Phantom arm(s) ${phantoms.join(", ")} mean exposures are being sent with the wrong value. Fix the tracking before trusting this result.`] };
  if (srm !== null && srm < 1e-3) return { verdict: "investigate", variantKey: null, reasons: [`Sample ratio mismatch (p = ${srm.toExponential(1)}): traffic isn't split the way it was configured, so the comparison isn't fair.`] };
  const [primary, ...guardrails] = summaries;
  if (!primary || primary.collecting || !primary.best?.inference) {
    return { verdict: "keep_running", variantKey: null, reasons: ["Not enough data yet. Flagsmith needs at least 50 identities and 5 conversions per variant before it reports a result."] };
  }
  const best = primary.best;
  const p = best.inference.chance_to_win;
  const wantDown = primary.expected === "decrease";
  const winProb = wantDown ? 1 - p : p;
  reasons.push(`${primary.name}: ${best.key} ${fmtLift(best.inference.lift)} vs control, ${pct(winProb)} chance to be better (95% CI ${fmtLift(best.inference.ci_low)} to ${fmtLift(best.inference.ci_high)}).`);
  for (const g of guardrails) {
    const arm = g.arms.find((a) => a.key === best.key);
    if (!arm?.inference) continue;
    const hurt = g.expected === "not_decrease" ? 1 - arm.inference.chance_to_win : g.expected === "not_increase" ? arm.inference.chance_to_win : 0;
    if (hurt > 0.8) {
      return { verdict: "keep_control", variantKey: null, reasons: [...reasons, `Guardrail ${g.name} is probably hurt (${pct(hurt)} chance it moved the wrong way).`] };
    }
    reasons.push(`Guardrail ${g.name}: ${fmtLift(arm.inference.lift)}, ok.`);
  }
  if (winProb >= 0.95) {
    if (best.expectedLoss !== null) reasons.push(`Expected loss if it's actually worse: ${(best.expectedLoss * 100).toFixed(2)}% of ${primary.name.toLowerCase()} relative to control.`);
    const k = primary.arms.filter((a) => a.key !== "control" && a.inference).length;
    if (k >= 2) {
      const bar = 1 - 0.05 / k;
      reasons.push(`${k} variants were compared with control. With a Bonferroni correction the bar would be ${(bar * 100).toFixed(1)}%: this result ${winProb >= bar ? "clears it too" : "doesn't, so treat it as weaker evidence"}.`);
    }
    return { verdict: "ship", variantKey: best.key, reasons };
  }
  if (winProb <= 0.05) return { verdict: "keep_control", variantKey: null, reasons };
  return { verdict: "keep_running", variantKey: null, reasons: [...reasons, "Not conclusive yet: the bar is 95% chance to win."] };
}
var pct = (x) => `${Math.round(x * 100)}%`;
var fmtLift = (x) => `${x >= 0 ? "+" : "\u2212"}${Math.abs(x * 100).toFixed(1)}%`;

// src/check.ts
var EXTENSIONS = /* @__PURE__ */ new Set([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".py", ".go", ".rb", ".java", ".kt", ".swift", ".dart", ".php", ".cs", ".rs", ".vue", ".svelte"]);
var SKIP_DIRS = /* @__PURE__ */ new Set(["node_modules", "dist", "build", "out", ".git", "vendor", "coverage", ".next", "__pycache__", "venv", ".venv"]);
var OFFLINE_CODES = /* @__PURE__ */ new Set(["PETRI007", "PETRI008", "PETRI012"]);
var RANK = { error: 3, warning: 2, info: 1, hint: 0 };
var isCloud = (url) => /(^|\.)flagsmith\.com$/.test(new URL(normaliseApiUrl(url)).hostname);
function resolveConnection(o2) {
  const root2 = resolve(o2.root);
  const binding = existsSync(join(root2, "flagsmith.json")) ? JSON.parse(readFileSync(join(root2, "flagsmith.json"), "utf8")) : {};
  const file = existsSync(join(root2, "flagsmith.env")) ? parseEnvFile(readFileSync(join(root2, "flagsmith.env"), "utf8")) : {};
  const env = (name) => o2.env?.[name] ?? process.env[name] ?? file[name];
  const apiUrl2 = o2.apiUrl ?? env("FLAGSMITH_API_URL") ?? binding.apiUrl ?? "https://api.flagsmith.com";
  const envKey = o2.environment ?? env("FLAGSMITH_ENVIRONMENT") ?? binding.environment;
  const host = new URL(normaliseApiUrl(apiUrl2)).host;
  const credential = env("FLAGSMITH_API_KEY") || env(`FLAGSMITH_API_KEY_${host.replace(/-/g, "--").replace(/[.:]/g, "_")}`) || void 0;
  return { root: root2, apiUrl: apiUrl2, envKey, credential, binding };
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
async function liveSnapshot(c, trackedEvents) {
  const client = new FlagsmithClient(c.apiUrl, c.credential);
  let projectId;
  for (const p of await client.projects()) {
    if ((await client.environments(p.id)).some((e) => e.api_key === c.envKey)) {
      projectId = p.id;
      break;
    }
  }
  if (projectId === void 0) throw new Error(`Environment ${c.envKey} not found with this credential at ${client.apiUrl}`);
  const envKey = c.envKey;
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
    trackedEvents,
    selfHosted: !isCloud(client.apiUrl)
  };
}
async function runCheck(o2) {
  const c = resolveConnection(o2);
  const files2 = [...walk(c.root)].map((path) => ({ path, text: readFileSync(path, "utf8") }));
  const trackedEvents = new Set(files2.flatMap((f) => scan(f.text).filter((r) => r.kind === "event").map((r) => r.name)));
  const online2 = Boolean(c.credential && c.envKey);
  const snapshot = online2 ? await liveSnapshot(c, trackedEvents) : { features: [], states: /* @__PURE__ */ new Map(), experiments: [], metrics: [], results: /* @__PURE__ */ new Map(), warehouseEnabled: null, trackedEvents };
  const findings2 = [];
  for (const f of files2) {
    const refs = scan(f.text);
    const facts = fileFacts(f.text);
    if (!refs.length && facts.initLine === null) continue;
    const selfHosted = online2 ? snapshot.selfHosted : Boolean(o2.selfHosted || c.binding.apiUrl && !isCloud(c.binding.apiUrl) || facts.initApiUrl && /^https?:\/\//.test(facts.initApiUrl) && !isCloud(facts.initApiUrl));
    for (const finding of analyse(refs, facts, { ...snapshot, selfHosted })) {
      if (!online2 && !OFFLINE_CODES.has(finding.code)) continue;
      findings2.push({ ...finding, file: relative(process.cwd(), f.path) });
    }
  }
  findings2.sort((a, b) => RANK[b.severity] - RANK[a.severity] || a.file.localeCompare(b.file) || a.line - b.line);
  const counts2 = { error: 0, warning: 0, info: 0, hint: 0 };
  for (const f of findings2) counts2[f.severity]++;
  return { root: c.root, online: online2, files: files2.length, counts: counts2, findings: findings2, snapshot };
}
async function experimentStatus(o2) {
  const c = resolveConnection(o2);
  if (!c.credential || !c.envKey) throw new Error("Needs a Flagsmith API key (FLAGSMITH_API_KEY, FLAGSMITH_API_KEY_<host> or flagsmith.env) and an environment (flagsmith.json or the environment argument).");
  const snap = await liveSnapshot(c, /* @__PURE__ */ new Set());
  return snap.experiments.map((e) => {
    const feature = snap.features.find((f) => f.id === (typeof e.feature === "number" ? e.feature : e.feature.id));
    const results = snap.results.get(e.id) ?? null;
    const summaries = results ? summarise(results, e, snap.metrics) : [];
    const srm = results && feature ? srmCheck(results, e, feature) : { p: null, source: null };
    const rec = results && feature ? recommend(summaries, srm.p, phantomVariants(results, feature)) : { verdict: e.started_at ? "keep_running" : "not_started", variantKey: null, reasons: [results ? "" : "No results computed yet."].filter(Boolean) };
    return {
      id: e.id,
      name: e.name,
      flag: feature?.name ?? "?",
      status: e.status,
      hypothesis: e.hypothesis,
      verdict: e.status === "completed" ? "completed" : rec.verdict,
      variantKey: rec.variantKey,
      variantId: feature?.multivariate_options.find((m) => m.key === rec.variantKey)?.id ?? null,
      reasons: rec.reasons,
      srm,
      metrics: summaries.map((s) => ({ name: s.name, expected: s.expected, arms: s.arms.map((a) => ({
        key: a.key,
        n: a.n,
        mean: a.mean,
        lift: a.inference?.lift ?? null,
        ciLow: a.inference?.ci_low ?? null,
        ciHigh: a.inference?.ci_high ?? null,
        chanceToWin: a.inference?.chance_to_win ?? null,
        expectedLoss: a.expectedLoss
      })) }))
    };
  });
}

// src/rules.ts
var RULES = {
  PETRI001: "A flag read uses a name that doesn't exist in the project, so it always returns the SDK default.",
  PETRI002: "trackEvent sends a name that no metric listens for (often a case mismatch), so it is never counted.",
  PETRI003: "A running experiment's metric counts an event that nothing in the code sends, so it reads 0 for every arm.",
  PETRI004: "A multivariate variant has no key, so exposures can't be matched to a variant.",
  PETRI005: "Code reads a flag that is in a running experiment without sending an exposure, so those users aren't counted.",
  PETRI006: "getExperimentFlag is called without an identity (server) or without identify() (client), so nobody is enrolled.",
  PETRI007: "The SDK is initialised without enableEvents: true, so exposures and events are dropped.",
  PETRI008: "A server SDK never flushes or closes, so the last batch of events is lost on exit.",
  PETRI009: "Results contain an arm that isn't a variant key: exposures were sent with the served value. The comparison is skewed.",
  PETRI010: "The experiment is finished; the losing code path is dead code.",
  PETRI011: "The environment has no event storage, so events are rejected (404) and the experiment never gets results.",
  PETRI012: "A self-hosted SDK sends events to Flagsmith Cloud because eventsApiUrl isn't set; the experiment gets no data and nothing errors."
};

// src/mcp.ts
import { resolve as resolve2 } from "node:path";
import { createInterface } from "node:readline";
var TOOLS = [
  {
    name: "petri_check",
    description: "Run Petri's experiment diagnostics on a repository: broken Flagsmith experiment wiring such as events sent to Flagsmith Cloud from a self-hosted SDK, case-mismatched event names, reads that skip the exposure, missing identities. Without Flagsmith credentials only the code-only rules run (PETRI007, 008, 012); with them (flagsmith.env, FLAGSMITH_API_KEY_<host>, or flagsmith.json + key) all 12 run against live flags, metrics and results.",
    inputSchema: { type: "object", properties: {
      path: { type: "string", description: "Repository or folder to check (default: the server's working directory)." },
      self_hosted: { type: "boolean", description: "Offline only: treat the code as talking to self-hosted Flagsmith." },
      environment: { type: "string", description: "Flagsmith environment key (default: flagsmith.json)." },
      api_url: { type: "string", description: "Flagsmith API URL (default: flagsmith.json, then Flagsmith Cloud)." }
    } }
  },
  {
    name: "petri_experiments",
    description: "List the Flagsmith environment's experiments with per-arm results (lift, 95% credible interval, chance to win, expected loss), a sample-ratio check (Petri's own chi-square when Flagsmith reports none), and Petri's verdict from its fixed decision rule: ship <variant>, keep running, keep control, or investigate. Read-only. Needs Flagsmith credentials and an environment.",
    inputSchema: { type: "object", properties: {
      path: { type: "string", description: "Folder holding flagsmith.json / flagsmith.env (default: the working directory)." },
      environment: { type: "string", description: "Flagsmith environment key (default: flagsmith.json)." },
      api_url: { type: "string", description: "Flagsmith API URL (default: flagsmith.json, then Flagsmith Cloud)." }
    } }
  },
  {
    name: "petri_rule",
    description: "Explain one of Petri's diagnostics (PETRI001 to PETRI012): what goes wrong and why it silently breaks an experiment.",
    inputSchema: { type: "object", properties: { code: { type: "string", enum: Object.values(CODES) } }, required: ["code"] }
  }
];
var str = (v) => typeof v === "string" && v ? v : void 0;
async function call(name, args) {
  const root2 = resolve2(str(args.path) ?? process.cwd());
  if (name === "petri_check") {
    const r = await runCheck({ root: root2, environment: str(args.environment), apiUrl: str(args.api_url), selfHosted: args.self_hosted === true });
    const lines = r.findings.map((f) => `${f.file}:${f.line + 1}  ${f.severity.toUpperCase()} ${f.code}  ${f.message}`);
    return [
      `${r.files} files checked ${r.online ? "against live Flagsmith (all 12 rules)" : "offline (code-only rules)"}: ${r.counts.error} errors, ${r.counts.warning} warnings, ${r.counts.info + r.counts.hint} notes.`,
      ...lines,
      r.findings.length ? "Details: https://github.com/Ivan825/petri/blob/main/docs/diagnostics.md" : "No problems found."
    ].join("\n");
  }
  if (name === "petri_experiments") {
    const list = await experimentStatus({ root: root2, environment: str(args.environment), apiUrl: str(args.api_url) });
    return list.length ? JSON.stringify(list, null, 2) : "No experiments in this environment.";
  }
  if (name === "petri_rule") {
    const code = String(args.code ?? "").toUpperCase();
    if (!RULES[code]) throw new Error(`Unknown rule ${code}. Rules are PETRI001 to PETRI012.`);
    return `${code}: ${RULES[code]}
More, with the fix: https://github.com/Ivan825/petri/blob/main/docs/diagnostics.md`;
  }
  throw new Error(`Unknown tool ${name}`);
}
function serveMcp(version) {
  const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
  const rl = createInterface({ input: process.stdin });
  const pending = /* @__PURE__ */ new Set();
  rl.on("close", () => void Promise.allSettled([...pending]).then(() => process.exit(0)));
  rl.on("line", (line) => {
    const task = handle(line).finally(() => pending.delete(task));
    pending.add(task);
  });
  async function handle(line) {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    const { id, method, params } = msg;
    if (id === void 0) return;
    const reply = (result) => send({ jsonrpc: "2.0", id, result });
    try {
      if (method === "initialize") {
        reply({
          protocolVersion: params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "petri", version },
          instructions: "Petri checks Flagsmith experiment wiring and reads experiments with a fixed decision rule. It is read-only: to change flags or experiments, use the Petri VS Code extension, which asks for approval."
        });
      } else if (method === "ping") reply({});
      else if (method === "tools/list") reply({ tools: TOOLS });
      else if (method === "tools/call") {
        const p = params;
        try {
          reply({ content: [{ type: "text", text: await call(p.name, p.arguments ?? {}) }] });
        } catch (err) {
          reply({ content: [{ type: "text", text: err.message }], isError: true });
        }
      } else send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
    } catch (err) {
      send({ jsonrpc: "2.0", id, error: { code: -32603, message: err.message } });
    }
  }
}

// src/cli.ts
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
       petri-check experiments [dir]   every experiment with Petri's verdict, one line each
       petri-check mcp        MCP server (stdio) for coding agents: claude mcp add petri -- npx -y petri-check mcp

  --api-url URL          Flagsmith API (default: flagsmith.json, then Flagsmith Cloud)
                         Credentials: FLAGSMITH_API_KEY, FLAGSMITH_API_KEY_<host>, or flagsmith.env in [dir]
  --environment KEY      Environment to check against (default: flagsmith.json)
  --self-hosted          Offline: treat the code as talking to self-hosted Flagsmith
  --format FORMAT        text | github | json | brief (default: text, github in Actions)
  --fail-on LEVEL        error | warning | never (default: error)

Without FLAGSMITH_API_KEY and an environment, only the code-only rules run
(PETRI007, PETRI008, PETRI012). With them, all 12 run against live Flagsmith data.
Rules: https://github.com/Ivan825/petri/blob/main/docs/diagnostics.md`);
  process.exit(0);
}
if (positionals[0] === "mcp") {
  serveMcp("0.1.2");
  await new Promise(() => {
  });
}
var experimentsMode = positionals[0] === "experiments";
if (experimentsMode) positionals.shift();
var root = resolve3(positionals[0] ?? input("path") ?? ".");
var format = o.format ?? input("format") ?? (process.env.GITHUB_ACTIONS ? "github" : "text");
var failOn = o["fail-on"] ?? input("fail_on") ?? "error";
var apiUrl = o["api-url"] ?? input("api_url");
var options = { root, apiUrl, environment: o.environment ?? input("environment"), selfHosted: Boolean(o["self-hosted"] || input("self_hosted") === "true") };
var pctx = (x, d = 1) => x === null ? "?" : `${(x * 100).toFixed(d)}%`;
var signed = (x) => x === null ? "?" : `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;
if (experimentsMode) {
  const list = await experimentStatus(options).catch((err) => {
    console.error(`petri-check: ${err.cause?.code ?? err.message}`);
    process.exit(2);
  });
  if (format === "json") console.log(JSON.stringify(list, null, 2));
  else if (!list.length) console.log("no experiments");
  else for (const e of list) {
    const primary = e.metrics[0];
    const arm = primary?.arms.find((a) => a.key === (e.variantKey ?? "")) ?? primary?.arms.filter((a) => a.key !== "control").sort((a, b) => (b.chanceToWin ?? 0) - (a.chanceToWin ?? 0))[0];
    const stats = arm ? `${arm.key} ${signed(arm.lift)} [${signed(arm.ciLow)}, ${signed(arm.ciHigh)}] win ${pctx(arm.chanceToWin, 0)} loss ${pctx(arm.expectedLoss, 2)} n=${primary.arms.reduce((n, a) => n + a.n, 0)}` : "no results";
    const srm = e.srm.p === null ? "srm n/a" : `srm p=${e.srm.p.toFixed(3)}${e.srm.source === "petri" ? "*" : ""}`;
    const verdict = e.verdict === "ship" ? `SHIP ${e.variantKey} (rollout_variant=${e.variantId})` : e.verdict.toUpperCase().replace("_", " ");
    console.log(`#${e.id} ${e.flag} ${e.status}: ${verdict} | ${stats} | ${srm}`);
    if (e.verdict !== "ship" && e.verdict !== "completed" && e.reasons.length) console.log(`  why: ${e.reasons[e.reasons.length - 1]}`);
  }
  process.exit(0);
}
var report = await runCheck(options).catch((err) => {
  const cause = err.cause?.code;
  console.error(`petri-check: couldn't read Flagsmith at ${resolveConnection(options).apiUrl} (${cause ?? err.message}). Check --api-url and the API key, or run without credentials for the code-only rules.`);
  process.exit(2);
});
var { online, findings, counts } = report;
var files = { length: report.files };
if (format === "json") {
  console.log(JSON.stringify({ root, online, files: files.length, counts, findings }, null, 2));
} else if (format === "brief") {
  for (const f of findings) console.log(`${f.file}:${f.line + 1} ${f.severity[0].toUpperCase()} ${f.code} ${RULES[f.code] ?? f.message}`);
  console.log(`${files.length} files, ${online ? "live" : "offline"}: ${counts.error}E ${counts.warning}W${findings.length ? "" : " ok"}`);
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
