#!/usr/bin/env node
// Generated from extension/src/cli.ts by `npm run build`. Do not edit.

// src/cli.ts
import { resolve as resolve3 } from "node:path";
import { parseArgs } from "node:util";

// src/check.ts
import { readFileSync, readdirSync, statSync, existsSync, writeFileSync } from "node:fs";
import { join, relative, resolve, extname, dirname } from "node:path";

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
    const open = m.index + m[0].indexOf("(");
    const kind = FLAG_METHODS[method];
    const args = topLevelArgs(text, open);
    let identity;
    if (kind === "experiment" || kind === "exposure") identity = args[1];
    else if (kind === "event") identity = /\bidentifier\s*[:=]\s*([^,}\n)]+)/.exec(args.slice(1).join(","))?.[1]?.trim() ?? (args[1] && !/[{:=]/.test(args[1]) ? args[1] : void 0);
    refs.push({ kind, name, method, line, start: col, end: col + name.length, argCount: countArgs(text, open), ...identity ? { identity: identity.trim() } : {} });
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
    initApiUrl: /\b(?:apiUrl|api|api_url)\s*[:=]\s*(["'`])([^"'`\n]+)\1/.exec(initBody)?.[2] ?? null,
    text
  };
}
function topLevelArgs(text, openParen) {
  const out = [];
  let depth = 0, start = openParen + 1, quote = null;
  for (let i = openParen; i < Math.min(text.length, openParen + 2e3); i++) {
    const c = text[i];
    if (quote) {
      if (c === quote && text[i - 1] !== "\\") quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") {
      depth++;
      continue;
    }
    if (c === ")" || c === "]" || c === "}") {
      depth--;
      if (depth === 0) {
        out.push(text.slice(start, i).trim());
        return out.filter((a, j) => a || j < out.length - 1);
      }
      continue;
    }
    if (c === "," && depth === 1) {
      out.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  return out;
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
  eventsToCloud: "PETRI012",
  treatmentChanged: "PETRI013",
  identityMismatch: "PETRI014",
  freshIdentity: "PETRI015",
  sdkTooOld: "PETRI016",
  cachedPage: "PETRI017",
  lostOnNavigate: "PETRI018",
  pythonBuffer: "PETRI019",
  noEventSdk: "PETRI020"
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
  const RANDOM_ID = /\b(randomUUID|uuidv4|uuid\.v4|v4|nanoid|cuid|Math\.random|Date\.now|uuid4|uuid\.uuid4|secrets\.token_hex)\s*\(/;
  const enrolled = refs.filter((r) => (r.kind === "experiment" || r.kind === "exposure") && r.identity);
  for (const r of refs.filter((x) => x.identity && RANDOM_ID.test(x.identity))) {
    out.push({
      code: CODES.freshIdentity,
      severity: "error",
      line: r.line,
      start: r.start,
      end: r.end,
      message: `"${r.name}" is ${r.kind === "event" ? "tracked" : "read"} with a new random identity (${r.identity}) on every call, so each visit counts as a new user: the same person is enrolled again and again, and conversions can't be joined to their exposure. Use a stable id (a user id, or a visitor id kept in a cookie).`
    });
  }
  const differ = (a, b) => {
    const x = a.replace(/\s+/g, ""), y = b.replace(/\s+/g, "");
    if (x === y) return false;
    const dot = (s) => s.lastIndexOf(".");
    if (dot(x) > 0 && dot(y) > 0 && x.slice(0, dot(x)) === y.slice(0, dot(y))) return true;
    return /email/i.test(x) !== /email/i.test(y);
  };
  for (const ev of refs.filter((r) => r.kind === "event" && r.identity && !RANDOM_ID.test(r.identity))) {
    const exp = enrolled.find((r) => !RANDOM_ID.test(r.identity) && differ(r.identity, ev.identity));
    if (exp) out.push({
      code: CODES.identityMismatch,
      severity: "warning",
      line: ev.line,
      start: ev.start,
      end: ev.end,
      message: `"${ev.name}" is tracked under ${ev.identity}, but "${exp.name}" enrolls users under ${exp.identity} (line ${exp.line + 1}). Flagsmith joins conversions to exposures per identity, so these conversions are never attributed to an arm. Use the same identity for both.`
    });
  }
  const CACHED = /Cache-Control[^\n]{0,80}(public|s-maxage)|cacheControl\s*\(\s*["'`][^"'`]*(public|s-maxage)|export\s+const\s+revalidate\s*=\s*[1-9]|export\s+const\s+dynamic\s*=\s*["'`]force-static|export\s+(async\s+)?function\s+getStaticProps|generateStaticParams\s*\(/;
  const cache = CACHED.exec(textOf(facts));
  if (cache) for (const r of refs.filter((x) => x.kind === "experiment" || x.kind === "read")) {
    if (!snap.features.length || activeExperimentFor(snap, r.name) || r.kind === "experiment") {
      out.push({
        code: CODES.cachedPage,
        severity: "warning",
        line: r.line,
        start: r.start,
        end: r.end,
        message: `"${r.name}" picks a variant per user, but this response is cached or statically generated (${cache[0].slice(0, 40)}\u2026). Many users then get one cached variant while exposures are recorded for the arm each was assigned, so the arms are mislabelled. Read the flag where the response isn't shared (no public caching, render per request), or on the client.`
      });
      break;
    }
  }
  if (!facts.isServerSide) for (const r of refs.filter((x) => x.kind === "event")) {
    const after = textOf(facts).split("\n").slice(r.line, r.line + 6).join("\n");
    if (/(window\.)?location(\.href)?\s*=|location\.(assign|replace)\s*\(|router\.(push|replace)\s*\(|\.submit\s*\(\s*\)|window\.open\s*\(/.test(after) && !/await\s+[\w.]*flush\s*\(/.test(after)) {
      out.push({
        code: CODES.lostOnNavigate,
        severity: "warning",
        line: r.line,
        start: r.start,
        end: r.end,
        message: `"${r.name}" is tracked right before the page navigates away. The browser SDK sends events in batches, so this one is usually lost with the page. Call \`await flagsmith.flush()\` before navigating.`
      });
    }
  }
  const buf = /max_buffer_items\s*=\s*1\b/.exec(textOf(facts));
  if (buf) {
    const line = textOf(facts).slice(0, buf.index).split("\n").length - 1;
    out.push({
      code: CODES.pythonBuffer,
      severity: "warning",
      line,
      start: 0,
      end: 200,
      message: "max_buffer_items=1 makes the Python SDK drop events tracked back to back (an exposure followed by a conversion, for example). Leave the default and call flagsmith.close() before the process exits."
    });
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
  return { verdict: "keep_running", variantKey: null, reasons: [...reasons, "Not conclusive yet: the bar is 95% chance to win.", ...usersToDecide(primary, best, winProb)] };
}
var pct = (x) => `${Math.round(x * 100)}%`;
var fmtLift = (x) => `${x >= 0 ? "+" : "\u2212"}${Math.abs(x * 100).toFixed(1)}%`;
function normalQuantile(p) {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  if (p < lo) {
    const q2 = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q2 + c[1]) * q2 + c[2]) * q2 + c[3]) * q2 + c[4]) * q2 + c[5]) / ((((d[0] * q2 + d[1]) * q2 + d[2]) * q2 + d[3]) * q2 + 1);
  }
  if (p > 1 - lo) return -normalQuantile(1 - p);
  const q = p - 0.5, r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}
function requiredPerArm(baseline, mde, variants = 1, alpha = 0.05, power = 0.8) {
  const p1 = baseline, p2 = Math.min(0.999, baseline * (1 + mde));
  const z = normalQuantile(1 - alpha / variants / 2) + normalQuantile(power);
  return Math.ceil(z * z * (p1 * (1 - p1) + p2 * (1 - p2)) / (p2 - p1) ** 2);
}
function usersToDecide(primary, best, winProb) {
  const inf = best.inference;
  const se = (inf.ci_high - inf.ci_low) / (2 * 1.959964);
  const lift = primary.expected === "decrease" ? -inf.lift : inf.lift;
  if (!(se > 0) || lift <= 0 || winProb >= 0.95) return [];
  const z = lift / se;
  const perArm = Math.min(best.n, primary.arms.find((a) => a.key === "control")?.n ?? best.n);
  const more = Math.ceil(perArm * ((1.644854 / z) ** 2 - 1));
  if (!(more > 0) || !Number.isFinite(more)) return [];
  if (more > 50 * perArm) return [`At the current ${fmtLift(inf.lift)} lift, more than ${(50 * perArm).toLocaleString("en-US")} more users per arm would be needed: an effect this small can't be detected at this traffic. Size the experiment for the smallest effect worth shipping (petri-check lock --mde).`];
  return [`If the current ${fmtLift(inf.lift)} lift holds, about ${more.toLocaleString("en-US")} more users per arm would decide it (${(perArm + more).toLocaleString("en-US")} in all). A smaller true effect needs more.`];
}
var textOf = (facts) => facts.text ?? "";
var NO_EVENT_SDK = { ".cs": ".NET", ".rb": "Ruby", ".php": "PHP", ".rs": "Rust", ".swift": "iOS", ".ex": "Elixir", ".exs": "Elixir" };
function noEventSdk(path, refs, snap) {
  const ext = /\.[a-z]+$/i.exec(path)?.[0]?.toLowerCase() ?? "";
  const lang = NO_EVENT_SDK[ext];
  if (!lang) return [];
  return refs.filter((r) => r.kind !== "event" && (r.kind === "experiment" || snap.features.length && activeExperimentFor(snap, r.name)?.status === "running")).slice(0, 1).map((r) => ({
    code: CODES.noEventSdk,
    severity: "error",
    line: r.line,
    start: r.start,
    end: r.end,
    message: `"${r.name}" is in an experiment, but Flagsmith's ${lang} SDK doesn't send experiment events (only the JS, React, Python, Java, Node, Go and Flutter SDKs do), so users served here are never counted. Read this flag from a supported SDK, or send the exposure from one.`
  }));
}

// src/treatment.ts
var TREATMENT_CODE = "PETRI013";
var KEYWORDS = /^(if|for|while|switch|catch|with|return|else|do|try|finally)$/;
function blocks(text) {
  const pairs = [];
  const stack = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i], n = text[i + 1];
    if (c === "/" && n === "/") {
      const e = text.indexOf("\n", i);
      if (e < 0) break;
      i = e;
      continue;
    }
    if (c === "/" && n === "*") {
      const e = text.indexOf("*/", i + 2);
      if (e < 0) break;
      i = e + 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      for (i++; i < text.length && text[i] !== c; i++) {
        if (text[i] === "\\") i++;
        else if (c !== "`" && text[i] === "\n") break;
      }
      continue;
    }
    if (c === "{") stack.push(i);
    else if (c === "}") {
      const o2 = stack.pop();
      if (o2 !== void 0) pairs.push([o2, i]);
    }
  }
  return pairs;
}
function functionHeader(text, open) {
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
function pythonRegion(lines, line) {
  const indent = (s) => s.length - s.trimStart().length;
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
function hash(s) {
  let h1 = 3735928559, h2 = 1103547991;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ h1 >>> 16, 2246822507) ^ Math.imul(h2 ^ h2 >>> 13, 3266489909);
  h2 = Math.imul(h2 ^ h2 >>> 16, 2246822507) ^ Math.imul(h1 ^ h1 >>> 13, 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}
function normalise(code) {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1").replace(/(^|\n)\s*#[^\n]*/g, "$1").replace(/\s+/g, "");
}
function treatmentRegions(text) {
  const refs = scan(text).filter((r) => r.kind !== "event");
  if (!refs.length) return [];
  const lines = text.split("\n");
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") lineStarts.push(i + 1);
  const pairs = blocks(text);
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const ref of refs) {
    const offset = lineStarts[ref.line] + ref.start;
    let start = ref.line, end = ref.line, fn = "(top level)", body = lines[ref.line];
    const enclosing = pairs.filter(([o2, c]) => o2 < offset && offset < c).sort((a, b) => b[0] - a[0]);
    const fnBlock = enclosing.find(([o2]) => functionHeader(text, o2) !== null);
    if (fnBlock) {
      const [o2, c] = fnBlock;
      fn = functionHeader(text, o2) || "(anonymous)";
      start = text.slice(0, o2).split("\n").length - 1;
      end = text.slice(0, c).split("\n").length - 1;
      body = text.slice(o2, matchBrace(text, o2) + 1);
    } else {
      const py = pythonRegion(lines, ref.line);
      if (py) {
        start = py.start;
        end = py.end;
        fn = py.fn;
        body = lines.slice(py.start, py.end + 1).join("\n");
      }
    }
    const key = `${ref.name}:${fn}:${start}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ flag: ref.name, fn, line: ref.line, startLine: start, endLine: end, fingerprint: hash(normalise(body)) });
  }
  return out;
}
var variantMap = (e, f) => {
  const out = { control: String(e.experiment_rollout?.feature_state_value?.value ?? f.initial_value ?? "") };
  for (const o2 of f.multivariate_options) out[o2.key ?? `#${o2.id}`] = String(o2.string_value ?? o2.integer_value ?? o2.boolean_value ?? "");
  return out;
};
var splitMap = (e, f) => {
  const vals = e.experiment_rollout?.multivariate_feature_state_values ?? [];
  const out = {};
  let sum = 0;
  for (const v of vals) {
    const o2 = f.multivariate_options.find((x) => x.id === v.multivariate_feature_option);
    out[o2?.key ?? `#${v.multivariate_feature_option}`] = v.percentage_allocation;
    sum += v.percentage_allocation;
  }
  if (vals.length) out.control = Math.round((100 - sum) * 100) / 100;
  return out;
};
var metricList = (e, metrics) => (e.metrics ?? []).map((m) => `${metrics.find((x) => x.id === m.metric)?.definition.event ?? m.metric_name} (${m.aggregation}, ${m.expected_direction})`).sort();
function lockEntry(e, f, metrics, files2) {
  const code = files2.flatMap((file) => treatmentRegions(file.text).filter((r) => r.flag === f.name).map((r) => ({ file: file.path, fn: r.fn, fingerprint: r.fingerprint })));
  return { id: e.id, name: e.name, flag: f.name, startedAt: e.started_at, variants: variantMap(e, f), split: splitMap(e, f), metrics: metricList(e, metrics), code };
}
function newLock(environment, experiments) {
  return {
    version: 1,
    note: "Written by Petri. Records what each running experiment serves so changes made while it runs are caught (PETRI013). Commit it; Petri removes an entry when the experiment is completed.",
    lockedAt: (/* @__PURE__ */ new Date()).toISOString(),
    environment,
    experiments
  };
}
function codeDrift(lock, file, text, running) {
  const out = [];
  const regions = treatmentRegions(text);
  for (const e of lock.experiments) {
    if (running && !running.has(e.id)) continue;
    const mine = e.code.filter((c) => c.file === file);
    for (const r of regions.filter((x) => x.flag === e.flag)) {
      const locked = mine.find((c) => c.fn === r.fn);
      const at = { line: r.line, start: 0, end: 200 };
      if (!locked) {
        out.push({
          ...at,
          code: TREATMENT_CODE,
          severity: "warning",
          message: `${r.fn === "(top level)" ? "This code" : `${r.fn}()`} reads "${e.flag}", which is in running experiment "${e.name}", but it wasn't serving that experiment when it started. Users reaching it now get a treatment the experiment didn't start with.`
        });
      } else if (locked.fingerprint !== r.fingerprint) {
        out.push({
          ...at,
          code: TREATMENT_CODE,
          severity: "error",
          message: `${r.fn}() serves running experiment "${e.name}" and has changed since the experiment started (lock ${locked.fingerprint.slice(0, 7)} \u2192 ${r.fingerprint.slice(0, 7)}). Users before and after this change saw different treatments, so the results will mix them. Revert it, or finish the experiment and start a new one.`
        });
      }
    }
  }
  return out;
}
function definitionDrift(locked, e, f, metrics) {
  const out = [];
  const now = variantMap(e, f), was = locked.variants;
  for (const k of /* @__PURE__ */ new Set([...Object.keys(was), ...Object.keys(now)])) {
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
var fmtSplit = (s) => Object.entries(s).map(([k, v]) => `${k} ${v}%`).join(" / ");
function stopProgress(locked, n, now = /* @__PURE__ */ new Date(), usersPerHour) {
  const stop = locked?.plannedStop;
  if (!stop || !stop.at && !stop.n) return null;
  const parts = [];
  let reached = true;
  if (stop.n) {
    parts.push(`${n.toLocaleString("en-US")} / ${stop.n.toLocaleString("en-US")} users${stop.mde ? ` (enough for ${stop.mde > 0 ? "+" : ""}${Math.round(stop.mde * 100)}%)` : ""}`);
    if (n < stop.n) {
      reached = false;
      if (usersPerHour && usersPerHour > 0) {
        const h = (stop.n - n) / usersPerHour;
        parts.push(`ETA ${h >= 48 ? `${Math.round(h / 24)} days` : `${Math.max(1, Math.round(h))} h`} at ${Math.round(usersPerHour)}/h`);
      }
    }
  }
  if (stop.at) {
    const at = new Date(stop.at);
    const hours2 = (at.getTime() - now.getTime()) / 36e5;
    const when = at.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    if (hours2 > 0) {
      reached = false;
      parts.push(`stops ${when} (${hours2 >= 48 ? `${Math.round(hours2 / 24)} days` : hours2 >= 1 ? `${Math.round(hours2)} h` : `${Math.max(1, Math.round(hours2 * 60))} min`} left)`);
    } else parts.push(`planned stop ${when} passed`);
  }
  return { reached, text: reached ? `planned stop reached (${parts.join(", ")})` : `pre-registered: ${parts.join(", ")}` };
}
var lockedEvent = (m) => m.replace(/\s*\(.*\)\s*$/, "");
function lockEventChecks(lock, files2) {
  const out = [];
  const wanted = /* @__PURE__ */ new Map();
  for (const e of lock.experiments) for (const m of e.metrics) wanted.set(lockedEvent(m), e.name);
  if (!wanted.size) return out;
  const sent = /* @__PURE__ */ new Set();
  for (const f of files2) for (const r of scan(f.text)) {
    if (r.kind !== "event") continue;
    sent.add(r.name);
    if (wanted.has(r.name) || r.name.startsWith("$")) continue;
    const near = [...wanted.keys()].find((w) => w.toLowerCase().replace(/[^a-z0-9]/g, "") === r.name.toLowerCase().replace(/[^a-z0-9]/g, ""));
    if (near) out.push({
      file: f.path,
      code: "PETRI002",
      severity: "error",
      line: r.line,
      start: r.start,
      end: r.end,
      message: `Event "${r.name}" doesn't match the metric event "${near}" that running experiment "${wanted.get(near)}" counts (petri.lock.json). Event names are case-sensitive, so these events are stored but never counted.`,
      fix: { title: `Rename event to "${near}"`, kind: "rename", replacement: near }
    });
  }
  for (const [event, exp] of wanted) {
    if (sent.has(event)) continue;
    const e = lock.experiments.find((x) => x.name === exp);
    const where = e?.code[0];
    const file = where?.file ?? "petri.lock.json";
    const line = where ? Math.max(0, files2.find((f) => f.path === where.file)?.text.split("\n").findIndex((l) => l.includes(e.flag)) ?? 0) : 0;
    out.push({
      file,
      code: "PETRI003",
      severity: "warning",
      line,
      start: 0,
      end: 200,
      message: `Running experiment "${exp}" counts event "${event}" (petri.lock.json), but nothing in this repository sends it any more. That metric reads 0 for every arm.`
    });
  }
  return out;
}

// src/watch.ts
var hours = (points, field) => (points ?? []).map((p) => ({ at: p.bucket, values: p[field] ?? {} })).sort((a, b) => a.at.localeCompare(b.at));
var fmtHour = (iso) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
function completed(series, asOf) {
  if (!asOf || !series.length) return series.slice(0, -1);
  const cutoff = new Date(asOf).getTime() - 36e5;
  return series.filter((h) => new Date(h.at).getTime() <= cutoff);
}
function trailingRun(series, quiet) {
  let i = series.length;
  while (i > 0 && quiet(series[i - 1])) i--;
  return { start: i, length: series.length - i };
}
function watch(results, arms, split, opts = { asOf: null }) {
  const minHours = opts.minHours ?? 2;
  const out = [];
  const exp = completed(hours(results.exposures_timeseries?.points, "new_identities"), opts.asOf);
  if (exp.length < minHours + 2) return out;
  const total = (h) => arms.reduce((s, a) => s + (h.values[a] ?? 0), 0);
  const all = trailingRun(exp, (h) => total(h) === 0);
  const before = exp.slice(0, all.start);
  const rate = before.length ? before.reduce((s, h) => s + total(h), 0) / before.length : 0;
  if (all.length >= minHours && rate >= 3) {
    out.push({
      kind: "enrolment_stopped",
      arm: null,
      since: exp[all.start].at,
      message: `No new users enrolled since ${fmtHour(exp[all.start].at)} (0 in ${all.length} h; it was ~${Math.round(rate)}/h). The flag read or its exposure stopped running, or traffic stopped.`
    });
    return out;
  }
  for (const arm of arms) {
    const run = trailingRun(exp, (h) => (h.values[arm] ?? 0) === 0 && total(h) > 0);
    const prior = exp.slice(0, run.start);
    const share = prior.reduce((s, h) => s + (h.values[arm] ?? 0), 0) / Math.max(1, prior.reduce((s, h) => s + total(h), 0));
    const expected = exp.slice(run.start).reduce((s, h) => s + total(h), 0) * share;
    if (run.length >= minHours && Math.exp(-expected) < 0.01) {
      out.push({
        kind: "arm_enrolment_stopped",
        arm,
        since: exp[run.start].at,
        message: `${arm} stopped enrolling users at ${fmtHour(exp[run.start].at)}: 0 in ${run.length} h while the other arms kept going (expected ~${Math.round(expected)}). Its exposures are no longer recorded.`
      });
    }
  }
  const enrolledAt = (arm, from) => exp.slice(from).reduce((s, h) => s + (h.values[arm] ?? 0), 0);
  for (const m of results.metrics) {
    const conv = completed(hours(m.conversions_timeseries?.points, "converted_identities"), opts.asOf);
    if (conv.length < minHours + 2) continue;
    for (const arm of arms) {
      if (out.some((a) => a.arm === arm)) continue;
      const run = trailingRun(conv, (h) => (h.values[arm] ?? 0) === 0);
      if (run.length < minHours || run.start === 0) continue;
      const since = conv[run.start].at;
      const fromExp = exp.findIndex((h) => h.at >= since);
      if (fromExp < 0) continue;
      const priorConv = conv.slice(0, run.start).reduce((s, h) => s + (h.values[arm] ?? 0), 0);
      const priorUsers = exp.slice(0, fromExp).reduce((s, h) => s + (h.values[arm] ?? 0), 0);
      const users = enrolledAt(arm, fromExp);
      const expected = priorUsers ? priorConv / priorUsers * users : 0;
      if (Math.exp(-expected) < 0.01) {
        out.push({
          kind: "arm_conversions_stopped",
          arm,
          since,
          message: `${arm} stopped converting on ${opts.metricNames?.[m.metric_id] ?? `metric ${m.metric_id}`} at ${fmtHour(since)}: 0 conversions from ${users} new users in ${run.length} h (expected ~${Math.round(expected)}). Its events are no longer sent or counted.`
        });
      }
    }
  }
  const weights = arms.map((a) => split[a] ?? 0);
  const wSum = weights.reduce((s, w) => s + w, 0);
  if (wSum > 0 && exp.length >= 6) {
    const chiOf = (slice) => {
      const n = arms.map((a) => slice.reduce((s, h) => s + (h.values[a] ?? 0), 0));
      const N = n.reduce((s, x) => s + x, 0);
      if (N < 100) return null;
      return n.reduce((s, x, i) => {
        const e = N * weights[i] / wSum;
        return e ? s + (x - e) ** 2 / e : s;
      }, 0);
    };
    let best = null;
    for (let cut = 3; cut <= exp.length - 3; cut++) {
      const ce = chiOf(exp.slice(0, cut)), cl = chiOf(exp.slice(cut));
      if (ce === null || cl === null) continue;
      const early = chiSquareSurvival(ce, arms.length - 1), late = chiSquareSurvival(cl, arms.length - 1);
      if (early <= 0.05 || late >= 1e-3) continue;
      const perHour = cl / (exp.length - cut);
      if (!best || perHour > best.perHour * 1.05) best = { cut, perHour, early, late };
    }
    if (best) out.push({
      kind: "split_drift",
      arm: null,
      since: exp[best.cut].at,
      message: `The traffic split broke at ${fmtHour(exp[best.cut].at)}: fair before (p = ${best.early.toFixed(2)}), mismatched since (p = ${best.late.toExponential(1)}). Something after that point assigns or records arms unevenly.`
    });
  }
  return out;
}
function blame(alert, commits, files2, lookbackHours = 12) {
  const t = new Date(alert.since).getTime() + 36e5;
  return commits.filter((c) => {
    const at = new Date(c.at).getTime();
    return at <= t && at >= t - lookbackHours * 36e5 && (!files2.length || c.files.some((f) => files2.includes(f)));
  }).sort((a, b) => b.at.localeCompare(a.at))[0];
}
function armsAndSplit(e, feature) {
  const arms = ["control", ...feature.multivariate_options.map((o2) => o2.key).filter((k) => !!k)];
  const split = {};
  const vals = e.experiment_rollout?.multivariate_feature_state_values ?? [];
  for (const v of vals) {
    const k = feature.multivariate_options.find((o2) => o2.id === v.multivariate_feature_option)?.key;
    if (k) split[k] = v.percentage_allocation;
  }
  if (vals.length) split.control = 100 - Object.values(split).reduce((s, x) => s + x, 0);
  else for (const a of arms) split[a] = 1;
  return { arms, split };
}
function afterCompletion(results, endedAt, kept, arms, asOf) {
  const end = new Date(endedAt).getTime();
  const after = completed(hours(results.exposures_timeseries?.points, "new_identities"), asOf).filter((h) => new Date(h.at).getTime() >= end + 36e5);
  if (!after.length) return [];
  const out = [];
  for (const arm of arms.filter((a) => a !== kept)) {
    const n = after.reduce((s, h) => s + (h.values[arm] ?? 0), 0);
    if (n > 0) out.push({
      kind: "loser_still_served",
      arm,
      since: after.find((h) => (h.values[arm] ?? 0) > 0).at,
      message: `The experiment was completed${kept ? ` keeping ${kept}` : ""}, but ${n} new user${n === 1 ? " was" : "s were"} still enrolled in ${arm} afterwards (from ${fmtHour(after.find((h) => (h.values[arm] ?? 0) > 0).at)}). Something still serves the experiment: a cached or locally evaluated SDK, or another environment.`
    });
  }
  return out;
}

// src/health.ts
function novelty(results, arms) {
  const exp = results?.exposures_timeseries?.points ?? [];
  const conv = results?.metrics[0]?.conversions_timeseries?.points ?? [];
  if (exp.length < 8 || conv.length < 8) return null;
  const half = Math.floor(exp.length / 2);
  const cut = exp[half].bucket;
  const sum = (pts, field, arm, early) => pts.filter((p) => early ? p.bucket < cut : p.bucket >= cut).reduce((s, p) => s + ((p[field] ?? {})[arm] ?? 0), 0);
  let best = null;
  for (const arm of arms.filter((a) => a !== "control")) {
    const rate = (a, early) => ({ c: sum(conv, "converted_identities", a, early), n: sum(exp, "new_identities", a, early) });
    const [ce, cl, te, tl] = [rate("control", true), rate("control", false), rate(arm, true), rate(arm, false)];
    if ([ce, cl, te, tl].some((r) => r.c < 5 || r.n < 50)) continue;
    const logLift = (t, c) => Math.log(t.c / t.n / (c.c / c.n));
    const v = (t, c) => 1 / t.c - 1 / t.n + 1 / c.c - 1 / c.n;
    const e = logLift(te, ce), l = logLift(tl, cl);
    const z = (e - l) / Math.sqrt(v(te, ce) + v(tl, cl));
    if (!best || Math.exp(e) - 1 > best.early) best = { arm, early: Math.exp(e) - 1, late: Math.exp(l) - 1, z };
  }
  return best;
}
var pct2 = (x) => `${x >= 0 ? "+" : "\u2212"}${Math.abs(x * 100).toFixed(0)}%`;
function healthChecks(h) {
  const out = [];
  const now = h.now ?? /* @__PURE__ */ new Date();
  const primary = h.results?.metrics[0];
  out.push(h.srm.p === null ? { id: "split", label: "Traffic split", status: "n/a", detail: "fewer than 100 matched exposures" } : h.srm.p < 1e-3 ? { id: "split", label: "Traffic split", status: "fail", detail: `mismatch, p = ${h.srm.p.toExponential(1)} (\u03B1 = 0.001)` } : { id: "split", label: "Traffic split", status: "pass", detail: `p = ${h.srm.p.toFixed(3)}${h.srm.source === "petri" ? " (Petri's \u03C7\xB2)" : ""}` });
  out.push(h.phantoms.length || h.keysMissing ? { id: "arms", label: "Arms match the variants", status: "fail", detail: h.phantoms.length ? `phantom arm(s): ${h.phantoms.join(", ")}` : `${h.keysMissing} variant(s) without a key` } : { id: "arms", label: "Arms match the variants", status: "pass", detail: `${h.arms.length} arms, all keyed` });
  if (primary) {
    const conv = Object.fromEntries(h.arms.map((a) => [a, primary.variants[a]?.sum ?? 0]));
    const empty = h.arms.filter((a) => (primary.variants[a]?.n ?? 0) > 50 && conv[a] === 0);
    const others = h.arms.filter((a) => conv[a] >= 5);
    out.push(empty.length && others.length ? { id: "data", label: "Every arm records conversions", status: "fail", detail: `${empty.join(", ")}: 0 conversions while other arms have them (events not sent or not joined)` } : { id: "data", label: "Every arm records conversions", status: "pass", detail: h.arms.map((a) => `${a} ${conv[a]}`).join(" \xB7 ") });
  }
  out.push(h.warehouse === false ? { id: "storage", label: "Event storage", status: "fail", detail: "no warehouse connection: events are rejected" } : { id: "storage", label: "Event storage", status: h.warehouse === null ? "n/a" : "pass", detail: h.warehouse === null ? "unknown" : "connected" });
  out.push(h.alerts.length ? { id: "continuity", label: "Measurement continuity (Watch)", status: "fail", detail: h.alerts.map((a) => a.message.split(": ")[0]).join("; ") } : { id: "continuity", label: "Measurement continuity (Watch)", status: h.results?.exposures_timeseries ? "pass" : "n/a", detail: h.results?.exposures_timeseries ? "no breaks in the hourly timelines" : "no timeline yet" });
  out.push(!h.locked ? { id: "treatment", label: "Treatment unchanged", status: "n/a", detail: "not locked (petri-check lock)" } : h.treatmentChanges.length ? { id: "treatment", label: "Treatment unchanged", status: "fail", detail: h.treatmentChanges.join("; ") } : { id: "treatment", label: "Treatment unchanged", status: "pass", detail: "matches petri.lock.json" });
  if (h.asOf) {
    const hours2 = (now.getTime() - new Date(h.asOf).getTime()) / 36e5;
    out.push({ id: "fresh", label: "Results are fresh", status: hours2 <= 2 ? "pass" : hours2 <= 6 ? "warn" : "fail", detail: `computed ${hours2 < 1 ? `${Math.round(hours2 * 60)} min` : `${hours2.toFixed(1)} h`} ago${hours2 > 2 ? " (recompute: petri-check watch --refresh)" : ""}` });
  }
  const nov = novelty(h.results, h.arms);
  if (nov) out.push(nov.z > 2.5 && nov.early > 0 && nov.late < nov.early / 2 ? { id: "novelty", label: "Stable effect (novelty)", status: "warn", detail: `${nov.arm}: ${pct2(nov.early)} in the first half, ${pct2(nov.late)} since (z = ${nov.z.toFixed(1)}). The early lift may be novelty that fades.` } : { id: "novelty", label: "Stable effect (novelty)", status: "pass", detail: `${nov.arm}: ${pct2(nov.early)} first half, ${pct2(nov.late)} second half` });
  return out;
}
var healthSummary = (checks) => {
  const n = (s) => checks.filter((c) => c.status === s).length;
  return `${n("pass")} pass${n("warn") ? ` \xB7 ${n("warn")} warn` : ""}${n("fail") ? ` \xB7 ${n("fail")} fail` : ""}`;
};
function msprtLambda(ka, na, kb, nb, tauRel = 0.3) {
  if (!na || !nb) return 1;
  const pa = ka / na, pb = kb / nb, V = pa * (1 - pa) / na + pb * (1 - pb) / nb;
  const tau2 = (tauRel * Math.max(pa, 1e-3)) ** 2;
  if (!(V > 0)) return 1;
  const d = pb - pa;
  return Math.sqrt(V / (V + tau2)) * Math.exp(tau2 * d * d / (2 * V * (V + tau2)));
}
function sequentialTest(results, arms, alpha = 0.05) {
  const exp = results?.exposures_timeseries?.points ?? [];
  const conv = results?.metrics[0]?.conversions_timeseries?.points ?? [];
  if (!exp.length || !conv.length) return [];
  const variants = arms.filter((a) => a !== "control");
  const n = {}, k = {};
  const p = Object.fromEntries(variants.map((a) => [a, 1]));
  const hours2 = [...exp].sort((x, y) => x.bucket.localeCompare(y.bucket));
  const convs = [...conv].sort((x, y) => x.bucket.localeCompare(y.bucket));
  let j = 0;
  for (const h of hours2) {
    for (const a of arms) n[a] = (n[a] ?? 0) + (h.new_identities[a] ?? 0);
    for (; j < convs.length && convs[j].bucket <= h.bucket; j++) for (const a of arms) k[a] = (k[a] ?? 0) + (convs[j].converted_identities[a] ?? 0);
    for (const a of variants) p[a] = Math.min(p[a], 1 / msprtLambda(k.control ?? 0, n.control ?? 0, k[a] ?? 0, n[a] ?? 0));
  }
  return variants.map((a) => {
    const better = (k[a] ?? 0) / (n[a] || 1) > (k.control ?? 0) / (n.control || 1);
    return { arm: a, p: p[a], better, significant: p[a] < alpha / variants.length };
  });
}

// src/sdk.ts
var SDK_MINIMUM = {
  "@flagsmith/nodejs": "9.1.0",
  "@flagsmith/flagsmith": "12.1.0",
  "flagsmith": null,
  // legacy browser package: no experiment API
  "flagsmith-nodejs": null
  // legacy server package: no experiment API
};
var REPLACEMENT = { "flagsmith": "@flagsmith/flagsmith \u2265 12.1.0", "flagsmith-nodejs": "@flagsmith/nodejs \u2265 9.1.0" };
function minVersion(range) {
  return /(\d+)\.(\d+)\.(\d+)/.exec(range)?.slice(0, 1)[0] ?? (/(\d+)\.(\d+)/.exec(range) ? `${/(\d+)\.(\d+)/.exec(range)[0]}.0` : null);
}
function older(a, b) {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
}
function sdkFindings(packageJson, installed, usesExperiments) {
  if (!usesExperiments) return [];
  let deps = {};
  try {
    const j = JSON.parse(packageJson);
    deps = { ...j.dependencies, ...j.devDependencies };
  } catch {
    return [];
  }
  const lines = packageJson.split("\n");
  const out = [];
  for (const [pkg, min] of Object.entries(SDK_MINIMUM)) {
    if (!(pkg in deps)) continue;
    const line = Math.max(0, lines.findIndex((l) => l.includes(`"${pkg}"`)));
    if (min === null) {
      out.push({
        code: "PETRI016",
        severity: "error",
        line,
        start: 0,
        end: 200,
        message: `"${pkg}" is the legacy Flagsmith SDK and has no experiment API (getExperimentFlag, trackEvent), so no exposure or event is sent. Switch to ${REPLACEMENT[pkg]}.`
      });
      continue;
    }
    const have = installed[pkg] ?? minVersion(deps[pkg]);
    if (have && older(have, min)) out.push({
      code: "PETRI016",
      severity: "error",
      line,
      start: 0,
      end: 200,
      message: `${pkg} ${have}${installed[pkg] ? " is installed" : " is allowed by the range"}, but experiments need ${min} or later: older versions have no getExperimentFlag or trackEvent, so nothing is recorded. Upgrade to ^${min}.`
    });
  }
  return out;
}

// src/plan.ts
function planSteps(plan, envKey, envName, experiments, features, states = /* @__PURE__ */ new Map()) {
  const prod = /prod/i.test(envName);
  return plan.changes.map((change) => {
    if (prod && change.production !== true) return { change, status: "refuse", reason: `${envName} is production: set "production": true on this change to apply it there` };
    if (change.action === "ramp") return rampStep(change, envKey, experiments, features, states);
    const e = experiments.find((x) => x.id === change.experiment);
    if (!e) return { change, status: "refuse", reason: `no experiment #${change.experiment} in ${envName}` };
    const base = `/environments/${envKey}/experiments/${e.id}`;
    if (change.action === "start") {
      if (e.status === "running") return { change, status: "skip", reason: "already running" };
      if (e.status === "completed") return { change, status: "refuse", reason: "already completed" };
      return { change, status: "apply", reason: `start \u201C${e.name}\u201D`, request: { method: "POST", path: `${base}/start/` } };
    }
    if (change.action === "pause") {
      if (e.status !== "running") return { change, status: "skip", reason: `not running (${e.status})` };
      return { change, status: "apply", reason: `pause \u201C${e.name}\u201D`, request: { method: "POST", path: `${base}/pause/` } };
    }
    if (e.status === "completed") return { change, status: "skip", reason: "already completed" };
    const decision = change.decision ?? "control";
    let body = { rollout_decision: decision };
    if (decision === "variant") {
      const f = features.find((x) => x.id === (typeof e.feature === "number" ? e.feature : e.feature.id));
      const opt = f?.multivariate_options.find((o2) => o2.key === change.variant);
      if (!opt) return { change, status: "refuse", reason: `"${change.variant}" isn't a variant key of this experiment's flag` };
      body = { rollout_decision: "variant", rollout_variant: opt.id };
    }
    return { change, status: "apply", reason: `complete \u201C${e.name}\u201D \u2192 ${decision === "variant" ? change.variant : decision}`, request: { method: "POST", path: `${base}/complete/`, body } };
  });
}
function proposeChange(plan, change) {
  const base = plan ?? { changes: [] };
  return { ...base, changes: [...base.changes.filter((c) => c.id !== change.id), change] };
}
function rampStep(change, envKey, experiments, features, states) {
  const f = features.find((x) => x.name === change.flag);
  if (!f) return { change, status: "refuse", reason: `no flag "${change.flag}"` };
  const pct3 = Number(change.percent);
  if (!(pct3 >= 0 && pct3 <= 100)) return { change, status: "refuse", reason: "percent must be 0\u2013100" };
  if (experiments.some((e) => (typeof e.feature === "number" ? e.feature : e.feature.id) === f.id && (e.status === "running" || e.status === "paused"))) return { change, status: "refuse", reason: `an experiment is still running on "${f.name}": complete it first (keep control, then ramp the winner)` };
  const opt = f.multivariate_options.find((o2) => o2.key === change.variant);
  if (!opt) return { change, status: "refuse", reason: `"${change.variant}" isn't a variant key of "${f.name}"` };
  const state = states.get(f.id);
  if (!state) return { change, status: "refuse", reason: `no environment default for "${f.name}"` };
  const current = state.multivariate_feature_state_values.find((v) => v.multivariate_feature_option === opt.id)?.percentage_allocation ?? 0;
  const others = state.multivariate_feature_state_values.filter((v) => v.multivariate_feature_option !== opt.id).some((v) => v.percentage_allocation > 0);
  if (current === pct3 && !others && state.enabled) return { change, status: "skip", reason: `${change.variant} already at ${pct3}%` };
  const body = { ...state, enabled: true, multivariate_feature_state_values: state.multivariate_feature_state_values.map((v) => ({ ...v, percentage_allocation: v.multivariate_feature_option === opt.id ? pct3 : 0 })) };
  return { change, status: "apply", reason: `ramp "${f.name}": ${change.variant} ${current}% \u2192 ${pct3}% (control ${100 - pct3}%)`, request: { method: "PUT", path: `/environments/${envKey}/featurestates/${state.id}/`, body } };
}

// src/check.ts
import { execFileSync } from "node:child_process";
var EXTENSIONS = /* @__PURE__ */ new Set([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".py", ".go", ".rb", ".java", ".kt", ".swift", ".dart", ".php", ".cs", ".rs", ".vue", ".svelte"]);
var SKIP_DIRS = /* @__PURE__ */ new Set(["node_modules", "dist", "build", "out", ".git", "vendor", "coverage", ".next", "__pycache__", "venv", ".venv"]);
var OFFLINE_CODES = /* @__PURE__ */ new Set(["PETRI007", "PETRI008", "PETRI012", "PETRI013", "PETRI014", "PETRI015", "PETRI016", "PETRI017", "PETRI018", "PETRI019", "PETRI020"]);
var LOCK_FILE = "petri.lock.json";
function readLock(root2) {
  const p = join(root2, LOCK_FILE);
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
}
var rel = (root2, path) => relative(root2, path).split("\\").join("/");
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
  const asOf = /* @__PURE__ */ new Map();
  await Promise.all(detailed.filter((e) => e.started_at).map(async (e) => {
    const r = await client.results(envKey, e.id).catch(() => null);
    results.set(e.id, r?.payload ?? null);
    asOf.set(e.id, r?.as_of ?? null);
  }));
  return {
    features: features.filter((f) => !f.is_archived),
    states: new Map(states.filter((s) => s.identity === null && s.feature_segment === null).map((s) => [s.feature, s])),
    experiments: detailed,
    metrics,
    results,
    warehouseEnabled: warehouse === void 0 ? null : !!warehouse,
    trackedEvents,
    selfHosted: !isCloud(client.apiUrl),
    asOf
  };
}
function recentCommits(root2, hours2 = 72) {
  try {
    const prefix = execFileSync("git", ["-C", root2, "rev-parse", "--show-prefix"], { encoding: "utf8" }).trim();
    const log = execFileSync("git", ["-C", root2, "log", `--since=${hours2} hours ago`, "--format=%x1e%H%x09%cI%x09%s", "--name-only"], { encoding: "utf8" });
    return log.split("").filter((b) => b.trim()).map((b) => {
      const [head, ...files2] = b.trim().split("\n");
      const [sha, at, subject] = head.split("	");
      return { sha: sha.slice(0, 7), at, subject, files: files2.filter(Boolean).map((f) => prefix && f.startsWith(prefix) ? f.slice(prefix.length) : f) };
    });
  } catch {
    return [];
  }
}
async function runCheck(o2) {
  const c = resolveConnection(o2);
  const files2 = [...walk(c.root)].map((path) => ({ path, text: readFileSync(path, "utf8") }));
  const trackedEvents = new Set(files2.flatMap((f) => scan(f.text).filter((r) => r.kind === "event").map((r) => r.name)));
  const online2 = Boolean(c.credential && c.envKey);
  const snapshot = online2 ? await liveSnapshot(c, trackedEvents) : { features: [], states: /* @__PURE__ */ new Map(), experiments: [], metrics: [], results: /* @__PURE__ */ new Map(), warehouseEnabled: null, trackedEvents };
  const findings2 = [];
  const lock = readLock(c.root);
  const running = online2 ? new Set(snapshot.experiments.filter((e) => e.status === "running" || e.status === "paused").map((e) => e.id)) : void 0;
  if (lock) {
    for (const f of files2) for (const d of codeDrift(lock, rel(c.root, f.path), f.text, running)) findings2.push({ ...d, file: relative(process.cwd(), f.path) });
    if (!online2) for (const d of lockEventChecks(lock, files2.map((f) => ({ path: rel(c.root, f.path), text: f.text })))) findings2.push({ ...d, file: relative(process.cwd(), join(c.root, d.file)) });
    if (online2) for (const l of lock.experiments) {
      const e = snapshot.experiments.find((x) => x.id === l.id);
      const feature = e && snapshot.features.find((x) => x.id === (typeof e.feature === "number" ? e.feature : e.feature.id));
      if (!e || !feature || !running.has(e.id)) continue;
      const changes = definitionDrift(l, e, feature, snapshot.metrics);
      if (changes.length) findings2.push({
        code: TREATMENT_CODE,
        severity: "error",
        line: 0,
        start: 0,
        end: 0,
        file: relative(process.cwd(), join(c.root, LOCK_FILE)),
        message: `Running experiment "${l.name}" changed in Flagsmith since it was locked: ${changes.join("; ")}. Users before and after saw different treatments, so the results mix them.`
      });
    }
  }
  for (const f of files2) {
    const refs = scan(f.text);
    const facts = fileFacts(f.text);
    if (!refs.length && facts.initLine === null) continue;
    const selfHosted = online2 ? snapshot.selfHosted : Boolean(o2.selfHosted || c.binding.apiUrl && !isCloud(c.binding.apiUrl) || facts.initApiUrl && /^https?:\/\//.test(facts.initApiUrl) && !isCloud(facts.initApiUrl));
    for (const finding of [...analyse(refs, facts, { ...snapshot, selfHosted }), ...noEventSdk(f.path, refs, snapshot)]) {
      if (!online2 && !OFFLINE_CODES.has(finding.code)) continue;
      findings2.push({ ...finding, file: relative(process.cwd(), f.path) });
    }
  }
  const usesExperiments = files2.some((f) => scan(f.text).some((r) => r.kind === "experiment" || r.kind === "event" || r.kind === "exposure"));
  for (const dir of /* @__PURE__ */ new Set([c.root, ...files2.map((f) => dirname(f.path))])) {
    const pj = join(dir, "package.json");
    if (!existsSync(pj)) continue;
    const installed = {};
    for (const pkg of ["@flagsmith/nodejs", "@flagsmith/flagsmith", "flagsmith", "flagsmith-nodejs"]) {
      const ip = join(dir, "node_modules", ...pkg.split("/"), "package.json");
      if (existsSync(ip)) {
        try {
          installed[pkg] = JSON.parse(readFileSync(ip, "utf8")).version;
        } catch {
        }
      }
    }
    for (const d of sdkFindings(readFileSync(pj, "utf8"), installed, usesExperiments)) findings2.push({ ...d, file: relative(process.cwd(), pj) });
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
  const lock = readLock(c.root);
  const files2 = [...walk(c.root)].map((path) => ({ path: rel(c.root, path), text: readFileSync(path, "utf8") }));
  const commits = recentCommits(c.root);
  return snap.experiments.map((e) => statusOf(e)).map((st) => {
    const e = snap.experiments.find((x) => x.id === st.id);
    const feature = snap.features.find((f) => f.id === (typeof e.feature === "number" ? e.feature : e.feature.id));
    const results = snap.results.get(e.id) ?? null;
    st.sequential = feature && results ? sequentialTest(results, armsAndSplit(e, feature).arms) : [];
    st.health = !feature || !results || e.status === "completed" ? [] : healthChecks({
      results,
      arms: armsAndSplit(e, feature).arms,
      srm: st.srm,
      phantoms: phantomVariants(results, feature),
      keysMissing: feature.multivariate_options.filter((o3) => !o3.key).length,
      warehouse: snap.warehouseEnabled,
      alerts: st.alerts,
      treatmentChanges: st.treatmentChanges,
      locked: !!lock?.experiments.some((x) => x.id === e.id),
      asOf: snap.asOf?.get(e.id) ?? null
    });
    return st;
  });
  function statusOf(e) {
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
      health: [],
      sequential: [],
      alerts: (() => {
        if (!results || !feature) return [];
        if (e.status === "completed") {
          if (!e.ended_at) return [];
          const kept = e.rollout_decision === "variant" ? feature.multivariate_options.find((o3) => o3.id === e.rollout_variant)?.key ?? null : e.rollout_decision === "control" ? "control" : null;
          return afterCompletion(results, e.ended_at, kept, armsAndSplit(e, feature).arms, snap.asOf?.get(e.id) ?? null);
        }
        const { arms, split } = armsAndSplit(e, feature);
        const names = Object.fromEntries(snap.metrics.map((m) => [m.id, m.name]));
        const relevant = files2.filter((f) => scan(f.text).some((r) => r.name === feature.name || r.kind === "event") || fileFacts(f.text).initLine !== null).map((f) => f.path);
        return watch(results, arms, split, { asOf: snap.asOf?.get(e.id) ?? null, metricNames: names }).map((a) => ({ ...a, commit: blame(a, commits, relevant) }));
      })(),
      stop: stopProgress(lock?.experiments.find((x) => x.id === e.id), summaries[0]?.arms.reduce((n, a) => n + a.n, 0) ?? 0, /* @__PURE__ */ new Date(), recentRate(results)),
      treatmentChanges: (() => {
        const l = lock?.experiments.find((x) => x.id === e.id);
        if (!l || !feature || e.status === "completed") return [];
        const code = files2.flatMap((f) => codeDrift({ ...lock, experiments: [l] }, f.path, f.text).filter((d) => d.severity === "error").map(() => `code in ${f.path} changed`));
        return [...definitionDrift(l, e, feature, snap.metrics), ...code];
      })(),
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
  }
}
async function writeLockFor(o2) {
  const c = resolveConnection(o2);
  if (!c.credential || !c.envKey) throw new Error("Needs a Flagsmith API key and an environment to read the running experiments.");
  const snap = await liveSnapshot(c, /* @__PURE__ */ new Set());
  const files2 = [...walk(c.root)].map((path) => ({ path: rel(c.root, path), text: readFileSync(path, "utf8") }));
  const entries = snap.experiments.filter((e) => e.status === "running" || e.status === "paused").flatMap((e) => {
    const f = snap.features.find((x) => x.id === (typeof e.feature === "number" ? e.feature : e.feature.id));
    if (!f) return [];
    const previous = readLock(c.root)?.experiments.find((x) => x.id === e.id)?.plannedStop;
    let stop = o2.stop && (o2.stop.at || o2.stop.n) ? { ...o2.stop } : previous;
    if (o2.mde) {
      const res = snap.results.get(e.id);
      const control = res ? summarise(res, e, snap.metrics)[0]?.arms.find((a) => a.key === "control") : void 0;
      if (!control || control.n < 50 || control.mean <= 0) throw new Error(`Experiment #${e.id} has no control baseline yet; pass --stop-n instead of --mde.`);
      const variants = f.multivariate_options.length;
      stop = { ...stop ?? {}, n: requiredPerArm(control.mean, o2.mde, variants) * (variants + 1), mde: o2.mde };
    }
    return [{ ...lockEntry(e, f, snap.metrics, files2), ...stop ? { plannedStop: stop } : {} }];
  });
  const lock = { ...newLock(c.envKey, entries), decisions: readLock(c.root)?.decisions ?? [] };
  writeFileSync(join(c.root, LOCK_FILE), JSON.stringify(lock, null, 2) + "\n");
  return lock;
}
async function refreshRunning(o2) {
  const c = resolveConnection(o2);
  if (!c.credential || !c.envKey) return;
  const client = new FlagsmithClient(c.apiUrl, c.credential);
  const list = await client.experiments(c.envKey);
  for (const e of list.filter((x) => x.status === "running" || x.status === "paused")) {
    await client.send(client.plan.refreshExposures(c.envKey, e.id)).catch(() => void 0);
    await client.send(client.plan.refreshResults(c.envKey, e.id)).catch(() => void 0);
  }
  await new Promise((r) => setTimeout(r, 15e3));
}
function recentRate(results) {
  const pts = results?.exposures_timeseries?.points ?? [];
  const last = pts.slice(-4, -1);
  if (!last.length) return void 0;
  return last.reduce((s, p) => s + Object.values(p.new_identities).reduce((a, b) => a + b, 0), 0) / last.length;
}
var pc = (x, d = 1) => x === null ? "\u2014" : `${(x * 100).toFixed(d)}%`;
var sg = (x) => x === null ? "\u2014" : `${x >= 0 ? "+" : "\u2212"}${Math.abs(x * 100).toFixed(1)}%`;
async function experimentReport(o2, id) {
  const list = await experimentStatus(o2);
  const e = id ? list.find((x) => x.id === id) : list.find((x) => x.status === "running") ?? list[0];
  if (!e) throw new Error(id ? `No experiment #${id} in this environment.` : "No experiments in this environment.");
  const lock = readLock(resolveConnection(o2).root);
  const locked = lock?.experiments.find((x) => x.id === e.id);
  const decided = lock?.decisions?.find((x) => x.id === e.id);
  const md = [];
  md.push(`## ${e.name}`, "", `\`${e.flag}\` \xB7 experiment #${e.id} \xB7 **${e.status}**`, "", `> ${e.hypothesis || "(no hypothesis)"}`, "");
  if (locked) {
    md.push("### Pre-registered (petri.lock.json)", "");
    md.push(`- Variants: ${Object.entries(locked.variants).map(([k, v]) => `\`${k}\` ${JSON.stringify(v)}`).join(" \xB7 ")}`);
    md.push(`- Split: ${Object.entries(locked.split).map(([k, v]) => `${k} ${v}%`).join(" / ") || "\u2014"}`);
    md.push(`- Metrics: ${locked.metrics.join("; ")}`);
    if (locked.plannedStop) md.push(`- Planned stop: ${[locked.plannedStop.at && new Date(locked.plannedStop.at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }), locked.plannedStop.n && `${locked.plannedStop.n.toLocaleString("en-US")} users${locked.plannedStop.mde ? ` (sized for ${sg(locked.plannedStop.mde)})` : ""}`].filter(Boolean).join(", ")}`);
    md.push(`- Code serving it: ${locked.code.map((c) => `\`${c.file}:${c.fn}()\``).join(", ") || "\u2014"}`, "");
  }
  for (const m of e.metrics) {
    md.push(`### ${m.name} (${m.expected.replace("_", " ")})`, "", "| arm | users | rate / mean | lift | 95% interval | chance to beat control | expected loss |", "|---|---:|---:|---:|---|---:|---:|");
    for (const a of m.arms) md.push(`| ${a.key} | ${a.n.toLocaleString("en-US")} | ${a.mean < 1 ? pc(a.mean) : a.mean.toFixed(2)} | ${sg(a.lift)} | ${a.ciLow === null ? "\u2014" : `${sg(a.ciLow)} \u2026 ${sg(a.ciHigh)}`} | ${a.chanceToWin === null ? "baseline" : pc(a.chanceToWin, 0)} | ${pc(a.expectedLoss, 2)} |`);
    md.push("");
  }
  md.push("### Health", "", "| | check | detail |", "|:---:|---|---|");
  const icon = { pass: "\u2713", warn: "\u26A0", fail: "\u2716", "n/a": "\xB7" };
  for (const c of e.health) md.push(`| ${icon[c.status]} | ${c.label} | ${c.detail} |`);
  for (const a of e.alerts) if (a.commit) md.push(`| | \u21B3 likely cause | \`${a.commit.sha}\` "${a.commit.subject}" |`);
  if (e.stop) md.push(`| ${e.stop.reached ? "\u2713" : "\u23F1"} | Planned stop | ${e.stop.text} |`);
  if (e.sequential.length) md.push("", `Peek-safe sequential test (mixture SPRT, valid at any look): ${e.sequential.map((s) => `${s.arm} ${s.better ? "better" : "not better"}, always-valid p = ${s.p < 1e-3 ? s.p.toExponential(1) : s.p.toFixed(3)}${s.significant ? " \u2713 significant" : ""}`).join("; ")}.`);
  md.push("", "### Verdict", "", `**${e.verdict === "ship" ? `Ship \`${e.variantKey}\`` : e.verdict.replace("_", " ")}**${e.verdict === "ship" && e.stop && !e.stop.reached ? " (provisional: the planned stop isn't reached)" : ""}`, "");
  for (const r of e.reasons) md.push(`- ${r}`);
  if (decided) md.push("", "### Decision", "", `${decided.decision === "variant" ? `Shipped \`${decided.winner}\`` : decided.decision === "control" ? "Kept control" : "Turned the flag off"} on ${new Date(decided.decidedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}${decided.early ? ", **before its planned stop**" : ""}.`);
  md.push("", `<sub>Generated by [Petri](https://github.com/Ivan825/petri) \`petri-check report\`.</sub>`);
  return md.join("\n") + "\n";
}
var PLAN_FILE = "petri.plan.json";
async function applyPlan(o2, dryRun, planOverride) {
  const c = resolveConnection(o2);
  if (!c.credential || !c.envKey) throw new Error("Needs a Flagsmith API key and an environment to apply a plan.");
  const plan = planOverride ?? (existsSync(join(c.root, PLAN_FILE)) ? JSON.parse(readFileSync(join(c.root, PLAN_FILE), "utf8")) : { changes: [] });
  const client = new FlagsmithClient(c.apiUrl, c.credential);
  let envName = c.envKey;
  for (const p of await client.projects()) {
    const e = (await client.environments(p.id)).find((x) => x.api_key === c.envKey);
    if (e) {
      envName = e.name;
      break;
    }
  }
  const snap = await liveSnapshot(c, /* @__PURE__ */ new Set());
  const steps = planSteps(plan, c.envKey, envName, snap.experiments, snap.features, snap.states);
  let applied = 0;
  if (!dryRun) {
    for (const s of steps) if (s.status === "apply" && s.request) {
      await client.send(s.request);
      applied++;
    }
  }
  return { steps, applied };
}

// src/cli.ts
import { appendFileSync } from "node:fs";

// src/recount.ts
function recountHints(visits, enrolled, conversions, converted) {
  const hints = [];
  if (enrolled === 0) hints.push("No enrolments arrived: exposures aren't sent or don't reach this Flagsmith (PETRI012 events to Cloud, PETRI007 events off, PETRI005/006 no exposure or identity, PETRI011 no event storage). Run `petri-check .`.");
  else if (enrolled < visits) hints.push(`${visits - enrolled} enrolments missing: some visits weren't exposed (a cached page, PETRI017; or reads that skip the exposure, PETRI005).`);
  else if (enrolled > visits) hints.push("More enrolments than visits: other traffic in this environment, or a new identity per request (PETRI015).");
  if (enrolled > 0 && converted < conversions) hints.push(`${conversions - converted} of ${conversions} conversions missing: events aren't sent or counted on some path (a route without trackEvent; a name mismatch, PETRI002; a different identity, PETRI014; lost before flush, PETRI008/PETRI018).`);
  return hints;
}

// src/rehearse.ts
var totals = (p) => {
  const m = p?.metrics[0];
  return { n: Object.values(m?.variants ?? {}).reduce((s, v) => s + v.n, 0), c: Object.values(m?.variants ?? {}).reduce((s, v) => s + v.sum, 0) };
};
async function freshResults(client, env, id, wait, log) {
  const asked = Date.now();
  await client.send(client.plan.refreshExposures(env, id)).catch(() => void 0);
  let refused = false;
  await client.send(client.plan.refreshResults(env, id)).catch((e) => {
    refused = /429|recently/i.test(e.message);
  });
  if (refused) log("Flagsmith recomputed less than 5 minutes ago; waiting for the next allowed recompute\u2026");
  for (let i = 0; i < 80; i++) {
    const r = await client.results(env, id);
    if (r?.as_of && new Date(r.as_of).getTime() >= asked - 2e3 && !refused) return r.payload;
    if (refused && i % 6 === 5) {
      refused = false;
      await client.send(client.plan.refreshResults(env, id)).catch((e) => {
        refused = /429|recently/i.test(e.message);
      });
    }
    await wait(5e3);
  }
  return (await client.results(env, id))?.payload ?? null;
}
async function rehearse(o2) {
  const wait = o2.wait ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const log = o2.log ?? (() => {
  });
  const c = resolveConnection(o2);
  if (!c.credential || !c.envKey) throw new Error("Needs a Flagsmith API key and an environment (flagsmith.json / flagsmith.env).");
  const client = new FlagsmithClient(c.apiUrl, c.credential);
  const env = await client.projects().then(async (ps) => {
    for (const p of ps) {
      const e2 = (await client.environments(p.id)).find((x) => x.api_key === c.envKey);
      if (e2) return e2;
    }
    return void 0;
  });
  if (env && /prod/i.test(env.name)) throw new Error(`Refusing to rehearse against "${env.name}": it adds fake users to a production experiment. Use a development environment.`);
  const list = await client.experiments(c.envKey);
  const e = o2.experimentId ? list.find((x) => x.id === o2.experimentId) : list.find((x) => x.status === "running");
  if (!e) throw new Error("No running experiment in this environment to rehearse.");
  log(`Rehearsing \u201C${e.name}\u201D (#${e.id}) in ${env?.name ?? c.envKey}: baseline\u2026`);
  const before = totals(await freshResults(client, c.envKey, e.id, wait, log));
  const byForm = o2.convert === "form";
  const [method, path] = byForm ? ["POST", ""] : o2.convert.includes(" ") ? o2.convert.split(/\s+/, 2) : ["POST", o2.convert];
  let conversions = 0;
  const every = o2.rate > 0 ? 1 / o2.rate : Infinity;
  for (let i = 0; i < o2.visits; i++) {
    const res = await fetch(o2.url, { redirect: "manual" });
    const html = await res.text();
    const cookie = res.headers.get("set-cookie")?.split(";")[0];
    const target = new URL(byForm ? /<form[^>]*method=["']?post["']?[^>]*action=["']([^"']+)["']/i.exec(html)?.[1] ?? /<form[^>]*action=["']([^"']+)["'][^>]*method=["']?post/i.exec(html)?.[1] ?? "/" : path, o2.url).toString();
    if (Math.floor((i + 1) / every) > Math.floor(i / every)) {
      await fetch(target, { method, redirect: "manual", headers: { ...cookie ? { cookie } : {}, "Content-Type": "application/x-www-form-urlencoded" }, body: method === "GET" ? void 0 : o2.body ?? "qty=1" }).then((r) => r.text());
      conversions++;
    }
  }
  log(`Sent ${o2.visits} visitors and ${conversions} conversions; letting the SDK flush\u2026`);
  await wait(1e4);
  const after = totals(await freshResults(client, c.envKey, e.id, wait, log));
  const enrolled = after.n - before.n, converted = after.c - before.c;
  const hints = recountHints(o2.visits, enrolled, conversions, converted);
  return { experiment: e.name, sentVisits: o2.visits, sentConversions: conversions, enrolled, converted, ok: enrolled === o2.visits && converted === conversions, hints };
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
  PETRI012: "A self-hosted SDK sends events to Flagsmith Cloud because eventsApiUrl isn't set; the experiment gets no data and nothing errors.",
  PETRI013: "Treatment changed while the experiment runs: a code path serving it, or its variants, split or metrics in Flagsmith, differ from petri.lock.json. The results mix two treatments.",
  PETRI014: "A conversion is tracked under a different identity than the exposure (user.email vs user.id), so it is never joined to an arm.",
  PETRI015: "A new random identity on every call (randomUUID(), Math.random()\u2026): each visit is a new user, enrolment repeats and conversions don't join.",
  PETRI016: "The installed Flagsmith SDK predates the experiment API (@flagsmith/nodejs < 9.1, @flagsmith/flagsmith < 12.1, or a legacy package): nothing is recorded.",
  PETRI017: "An experiment flag read in a cached or statically generated response: many users get one cached variant, so the arms are mislabelled.",
  PETRI018: "A browser trackEvent right before navigating away, without `await flagsmith.flush()`: the batched event is lost with the page.",
  PETRI019: "Python `max_buffer_items=1`: events tracked back to back (exposure, then conversion) can be dropped.",
  PETRI020: "An experiment flag read from an SDK that sends no experiment events (.NET, Ruby, PHP, Rust, iOS, Elixir): those users are never counted."
};

// src/mcp.ts
import { resolve as resolve2 } from "node:path";
import { createInterface } from "node:readline";
import { readFileSync as readFileSync2, existsSync as existsSync2 } from "node:fs";
import { join as join2 } from "node:path";
var TOOLS = [
  {
    name: "petri_check",
    description: "Run Petri's experiment diagnostics on a repository: broken Flagsmith experiment wiring such as events sent to Flagsmith Cloud from a self-hosted SDK, case-mismatched event names, reads that skip the exposure, missing identities. Without Flagsmith credentials only the code-only rules run (PETRI007, 008, 012, 014, 015\u2013020, and 013 against a committed petri.lock.json); with them (flagsmith.env, FLAGSMITH_API_KEY_<host>, or flagsmith.json + key) all 20 run against live flags, metrics and results.",
    inputSchema: { type: "object", properties: {
      path: { type: "string", description: "Repository or folder to check (default: the server's working directory)." },
      self_hosted: { type: "boolean", description: "Offline only: treat the code as talking to self-hosted Flagsmith." },
      environment: { type: "string", description: "Flagsmith environment key (default: flagsmith.json)." },
      api_url: { type: "string", description: "Flagsmith API URL (default: flagsmith.json, then Flagsmith Cloud)." }
    } }
  },
  {
    name: "petri_experiments",
    description: "List the Flagsmith environment's experiments with Petri Watch alerts (an arm that stopped enrolling or converting, a split that broke, each with the commit that likely caused it), per-arm results (lift, 95% credible interval, chance to win, expected loss), a sample-ratio check (Petri's own chi-square when Flagsmith reports none), and Petri's verdict from its fixed decision rule: ship <variant>, keep running, keep control, or investigate. Read-only. Needs Flagsmith credentials and an environment.",
    inputSchema: { type: "object", properties: {
      path: { type: "string", description: "Folder holding flagsmith.json / flagsmith.env (default: the working directory)." },
      environment: { type: "string", description: "Flagsmith environment key (default: flagsmith.json)." },
      api_url: { type: "string", description: "Flagsmith API URL (default: flagsmith.json, then Flagsmith Cloud)." }
    } }
  },
  {
    name: "petri_plan_change",
    description: "Propose a change to an experiment (start, pause, complete with a decision, or ramp a decided winner to a share of users) as an entry for petri.plan.json, and preview what applying it would do against live Flagsmith (a dry run). Changes nothing: write the returned entry into petri.plan.json yourself and open a pull request; the review is the approval, and `petri-check apply` (or the Action with command: apply) applies it on merge.",
    inputSchema: { type: "object", properties: {
      path: { type: "string", description: "Folder holding flagsmith.json / petri.plan.json (default: the working directory)." },
      id: { type: "string", description: "A stable name for the change, e.g. start-checkout-cta." },
      experiment: { type: "number", description: "Experiment id (start, pause, complete)." },
      action: { type: "string", enum: ["start", "pause", "complete", "ramp"] },
      decision: { type: "string", enum: ["variant", "control", "disable"] },
      variant: { type: "string", description: "complete with decision variant, or ramp: the variant key." },
      why: { type: "string" },
      flag: { type: "string", description: "ramp: the flag name." },
      percent: { type: "number", description: "ramp: share of users (0-100) who get the variant; ramp in steps, e.g. 10, 50, 100." },
      production: { type: "boolean", description: "Must be true for the change to apply in an environment named like production." }
    }, required: ["id", "action"] }
  },
  {
    name: "petri_rule",
    description: "Explain one of Petri's diagnostics (PETRI001 to PETRI020): what goes wrong and why it silently breaks an experiment.",
    inputSchema: { type: "object", properties: { code: { type: "string", enum: Object.values(CODES) } }, required: ["code"] }
  }
];
var CHECKLIST = [
  "Use a Flagsmith SDK with the experiment API: `@flagsmith/nodejs` \u2265 9.1.0 on the server, `@flagsmith/flagsmith` \u2265 12.1.0 in the browser; the legacy `flagsmith` / `flagsmith-nodejs` packages have none (PETRI016).",
  "Initialise the server SDK with `enableEvents: true` and close it (or flushEvents()) on shutdown (PETRI007, PETRI008).",
  "On self-hosted Flagsmith, also set `eventProcessorConfig.eventsApiUrl` to your server's `/api/` URL, or every event goes to Flagsmith Cloud (PETRI012).",
  "Read the flag with `getExperimentFlag(flag, identity)` exactly where the variant is rendered, never `getValue`/`hasFeature`, which record no exposure (PETRI005).",
  "Pass a stable identity: a user id, or a visitor id kept in a cookie. Never a fresh `randomUUID()` per request (PETRI006, PETRI015).",
  "Track conversions with `trackEvent(name, { identifier })` using the same identity as the flag read, not `user.email` vs `user.id` (PETRI014).",
  "Use each metric's event name exactly, since names are case-sensitive (PETRI002), and send every event a metric counts, guardrails included (PETRI003).",
  "Give every variant a key, and expose under that key, never the served value (PETRI004, PETRI009).",
  "Make sure the environment stores events (a warehouse connection) before starting (PETRI011).",
  "Don't read the flag in a cached or statically generated response (PETRI017); in the browser, `await flagsmith.flush()` before navigating after trackEvent (PETRI018); in Python, don't set `max_buffer_items=1` (PETRI019); and don't read an experiment flag from .NET, Ruby, PHP, Rust, iOS or Elixir, whose SDKs send no experiment events (PETRI020).",
  "Don't change the code serving a running experiment; lock it with `npx petri-check lock` and let CI enforce it (PETRI013)."
];
var PROMPTS = [{
  name: "wire_experiment",
  description: "How to wire a Flagsmith experiment so it actually measures: Petri's checklist, then verify with petri_check.",
  arguments: [{ name: "flag", description: "The experiment's flag name", required: false }, { name: "events", description: "The metric event names, comma-separated", required: false }]
}];
var str = (v) => typeof v === "string" && v ? v : void 0;
async function call(name, args) {
  const root2 = resolve2(str(args.path) ?? process.cwd());
  if (name === "petri_check") {
    const r = await runCheck({ root: root2, environment: str(args.environment), apiUrl: str(args.api_url), selfHosted: args.self_hosted === true });
    const lines = r.findings.map((f) => `${f.file}:${f.line + 1}  ${f.severity.toUpperCase()} ${f.code}  ${f.message}`);
    return [
      `${r.files} files checked ${r.online ? "against live Flagsmith (all 20 rules)" : "offline (code-only rules)"}: ${r.counts.error} errors, ${r.counts.warning} warnings, ${r.counts.info + r.counts.hint} notes.`,
      ...lines,
      r.findings.length ? "Details: https://github.com/Ivan825/petri/blob/main/docs/diagnostics.md" : "No problems found."
    ].join("\n");
  }
  if (name === "petri_experiments") {
    const list = await experimentStatus({ root: root2, environment: str(args.environment), apiUrl: str(args.api_url) });
    return list.length ? JSON.stringify(list, null, 2) : "No experiments in this environment.";
  }
  if (name === "petri_plan_change") {
    const change = { id: String(args.id), action: args.action, ...args.experiment !== void 0 ? { experiment: Number(args.experiment) } : {}, ...args.flag ? { flag: String(args.flag) } : {}, ...args.percent !== void 0 ? { percent: Number(args.percent) } : {}, ...args.production === true ? { production: true } : {}, ...args.decision ? { decision: args.decision } : {}, ...args.variant ? { variant: String(args.variant) } : {}, ...args.why ? { why: String(args.why) } : {} };
    const file = join2(root2, "petri.plan.json");
    const plan = proposeChange(existsSync2(file) ? JSON.parse(readFileSync2(file, "utf8")) : null, change);
    const preview = await applyPlan({ root: root2 }, true, { ...plan, changes: [change] }).catch((e) => ({ steps: [], error: e.message }));
    return [`Add this to petri.plan.json (changes array), then open a pull request:`, JSON.stringify(change, null, 2), "", "Dry run against Flagsmith:", ..."error" in preview ? [`(couldn't preview: ${preview.error})`] : preview.steps.map((s) => `${s.status}: ${s.reason}${s.request ? ` (${s.request.method} ${s.request.path})` : ""}`)].join("\n");
  }
  if (name === "petri_rule") {
    const code = String(args.code ?? "").toUpperCase();
    if (!RULES[code]) throw new Error(`Unknown rule ${code}. Rules are PETRI001 to PETRI020.`);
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
          capabilities: { tools: {}, prompts: {} },
          serverInfo: { name: "petri", version },
          instructions: "Petri checks Flagsmith experiment wiring and reads experiments with a fixed decision rule. It is read-only: to change flags or experiments, use the Petri VS Code extension, which asks for approval."
        });
      } else if (method === "ping") reply({});
      else if (method === "tools/list") reply({ tools: TOOLS });
      else if (method === "prompts/list") reply({ prompts: PROMPTS });
      else if (method === "prompts/get") {
        const a = params?.arguments ?? {};
        if (params?.name !== "wire_experiment") {
          send({ jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown prompt ${params?.name}` } });
          return;
        }
        const target = [a.flag && `flag \`${a.flag}\``, a.events && `metric events ${a.events.split(",").map((e) => `\`${e.trim()}\``).join(", ")}`].filter(Boolean).join(" and ");
        reply({ description: PROMPTS[0].description, messages: [{ role: "user", content: { type: "text", text: `Wire this Flagsmith experiment${target ? ` (${target})` : ""} so it records real data. Follow every item:

${CHECKLIST.map((c, i) => `${i + 1}. ${c}`).join("\n")}

Then call the petri_check tool on the repository and fix every error it reports before saying you're done. An app that runs isn't proof; a clean petri_check is.` } }] });
      } else if (method === "tools/call") {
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
    "stop-at": { type: "string" },
    refresh: { type: "boolean" },
    mde: { type: "string" },
    url: { type: "string" },
    convert: { type: "string" },
    visits: { type: "string" },
    rate: { type: "string" },
    body: { type: "string" },
    "dry-run": { type: "boolean" },
    "stop-n": { type: "string" },
    format: { type: "string" },
    "fail-on": { type: "string" },
    help: { type: "boolean", short: "h" }
  }
});
if (o.help) {
  console.log(`petri-check: catch Flagsmith experiments that silently lose or skew their data.

Usage: petri-check [dir] [options]
       petri-check experiments [dir]   every experiment with Petri's verdict, one line each
       petri-check lock [dir] [--stop-at ISO-TIME] [--stop-n USERS | --mde 20%]   record running experiments in petri.lock.json (PETRI013), optionally with a pre-registered stop
       petri-check report [id] [dir]   a Markdown decision record (also the GitHub job summary)
       petri-check rehearse [dir] --url URL --convert "POST /checkout" [--visits 40 --rate 0.5]   recount a synthetic run end to end (dev only)
       petri-check apply [dir] [--dry-run]   apply petri.plan.json (experiments as pull requests; the review is the approval)
       petri-check watch [dir] [--refresh]   alert (exit 1) if a running experiment's measurement broke, and blame the commit
       petri-check mcp        MCP server (stdio) for coding agents: claude mcp add petri -- npx -y petri-check mcp

  --api-url URL          Flagsmith API (default: flagsmith.json, then Flagsmith Cloud)
                         Credentials: FLAGSMITH_API_KEY, FLAGSMITH_API_KEY_<host>, or flagsmith.env in [dir]
  --environment KEY      Environment to check against (default: flagsmith.json)
  --self-hosted          Offline: treat the code as talking to self-hosted Flagsmith
  --format FORMAT        text | github | json | brief (default: text, github in Actions)
  --fail-on LEVEL        error | warning | never (default: error)

Without FLAGSMITH_API_KEY and an environment, only the code-only rules run
(PETRI007, PETRI008, PETRI012, PETRI014, PETRI015\u2013PETRI020, and PETRI013 against petri.lock.json). With them, all 20 run against live Flagsmith data.
Rules: https://github.com/Ivan825/petri/blob/main/docs/diagnostics.md`);
  process.exit(0);
}
if (positionals[0] === "mcp") {
  serveMcp("0.1.4");
  await new Promise(() => {
  });
}
if (!positionals.length || !["experiments", "lock", "watch", "mcp", "report", "rehearse", "apply"].includes(positionals[0])) {
  const cmd = input("command");
  if (cmd && cmd !== "check") positionals.unshift(cmd);
}
var experimentsMode = positionals[0] === "experiments";
var lockMode = positionals[0] === "lock";
var watchMode = positionals[0] === "watch";
var reportMode = positionals[0] === "report";
var rehearseMode = positionals[0] === "rehearse";
var applyMode = positionals[0] === "apply";
var reportId;
if (experimentsMode || lockMode || watchMode || reportMode || rehearseMode || applyMode) positionals.shift();
if (reportMode && /^\d+$/.test(positionals[0] ?? "")) reportId = Number(positionals.shift());
var root = resolve3(positionals[0] ?? input("path") ?? ".");
var format = o.format ?? input("format") ?? (process.env.GITHUB_ACTIONS ? "github" : "text");
var failOn = o["fail-on"] ?? input("fail_on") ?? "error";
var apiUrl = o["api-url"] ?? input("api_url");
var options = {
  root,
  apiUrl,
  environment: o.environment ?? input("environment"),
  selfHosted: Boolean(o["self-hosted"] || input("self_hosted") === "true"),
  mde: o.mde ? Number(String(o.mde).replace("%", "")) / (String(o.mde).includes("%") || Number(o.mde) > 1 ? 100 : 1) : void 0,
  stop: o["stop-at"] || o["stop-n"] ? { at: o["stop-at"] ? new Date(o["stop-at"]).toISOString() : void 0, n: o["stop-n"] ? Number(o["stop-n"]) : void 0 } : void 0
};
var pctx = (x, d = 1) => x === null ? "?" : `${(x * 100).toFixed(d)}%`;
var signed = (x) => x === null ? "?" : `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;
if (lockMode) {
  const lock = await writeLockFor(options).catch((err) => {
    console.error(`petri-check: ${err.cause?.code ?? err.message}`);
    process.exit(2);
  });
  for (const e of lock.experiments) console.log(`locked #${e.id} ${e.flag}: ${Object.keys(e.variants).length} variants, ${e.metrics.length} metrics, ${e.code.length} code path${e.code.length === 1 ? "" : "s"} (${e.code.map((c) => `${c.file}:${c.fn}`).join(", ") || "none found"})`);
  console.log(lock.experiments.length ? "Wrote petri.lock.json. Commit it: CI and the editor flag any change to these experiments while they run (PETRI013)." : "No running experiments; wrote an empty petri.lock.json.");
  process.exit(0);
}
if (applyMode) {
  const dry = Boolean(o["dry-run"]) || input("dry_run") === "true";
  const r = await applyPlan(options, dry).catch((err) => {
    console.error(`petri-check: ${err.cause?.code ?? err.message}`);
    process.exit(2);
  });
  for (const s of r.steps) console.log(`${s.status === "apply" ? dry ? "would apply" : "applied" : s.status === "skip" ? "skip" : "REFUSED"}  ${s.change.id}: ${s.reason}${s.request ? `  (${s.request.method} ${s.request.path}${s.request.body && JSON.stringify(s.request.body).length < 120 ? ` ${JSON.stringify(s.request.body)}` : ""})` : ""}`);
  console.log(dry ? `Dry run: ${r.steps.filter((s) => s.status === "apply").length} change(s) would be applied.` : `${r.applied} change(s) applied.`);
  process.exit(r.steps.some((s) => s.status === "refuse") ? 1 : 0);
}
if (rehearseMode) {
  if (!o.url || !o.convert) {
    console.error('petri-check rehearse needs --url <page that reads the flag> and --convert "POST /checkout"');
    process.exit(2);
  }
  const r = await rehearse({ ...options, url: o.url, convert: o.convert, visits: Number(o.visits ?? 40), rate: Number(o.rate ?? 0.5), body: o.body, log: (s) => console.log(s) }).catch((err) => {
    console.error(`petri-check: ${err.cause?.code ?? err.message}`);
    process.exit(2);
  });
  console.log(`
Recount for \u201C${r.experiment}\u201D: sent ${r.sentVisits} visitors \u2192 Flagsmith enrolled ${r.enrolled} ${r.enrolled === r.sentVisits ? "\u2713" : "\u2716"} \xB7 sent ${r.sentConversions} conversions \u2192 Flagsmith counted ${r.converted} ${r.converted === r.sentConversions ? "\u2713" : "\u2716"}`);
  for (const h of r.hints) console.log(`  ${h}`);
  console.log(r.ok ? "Measurement proven end to end. Safe to launch." : "Measurement is broken: fix it before real users arrive.");
  process.exit(r.ok ? 0 : 1);
}
if (reportMode) {
  const md = await experimentReport(options, reportId).catch((err) => {
    console.error(`petri-check: ${err.cause?.code ?? err.message}`);
    process.exit(2);
  });
  console.log(md);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  process.exit(0);
}
if (watchMode) {
  if (o.refresh) await refreshRunning(options).catch(() => void 0);
  const list = await experimentStatus(options).catch((err) => {
    console.error(`petri-check: ${err.cause?.code ?? err.message}`);
    process.exit(2);
  });
  const running = list.filter((e) => e.status === "running" || e.status === "paused");
  let alerts = 0;
  for (const e of running) {
    for (const a of e.alerts) {
      alerts++;
      const cause = a.commit ? ` Likely cause: ${a.commit.sha} "${a.commit.subject}" (${new Date(a.commit.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}), touching ${a.commit.files.join(", ")}.` : "";
      if (format === "github") console.log(`::error title=Petri Watch: ${e.name}::${a.message}${cause}`);
      else console.log(`\u2716 #${e.id} ${e.flag}: ${a.message}${cause}`);
    }
    for (const t of e.treatmentChanges) {
      alerts++;
      console.log(`${format === "github" ? `::error title=Petri Watch: ${e.name}::` : `\u2716 #${e.id} ${e.flag}: `}treatment changed while running (PETRI013): ${t}`);
    }
  }
  console.log(alerts ? `${alerts} problem${alerts === 1 ? "" : "s"} in ${running.length} running experiment${running.length === 1 ? "" : "s"}.` : `${running.length} running experiment${running.length === 1 ? "" : "s"} measuring normally.`);
  process.exit(alerts ? 1 : 0);
}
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
    const stopText = e.stop ? ` | ${e.stop.text}` : "";
    const srm = e.srm.p === null ? "srm n/a" : `srm p=${e.srm.p.toFixed(3)}${e.srm.source === "petri" ? "*" : ""}`;
    const verdict = e.verdict === "ship" ? `SHIP ${e.variantKey} (rollout_variant=${e.variantId})` : e.verdict.toUpperCase().replace("_", " ");
    const seq = e.sequential.filter((s) => s.better).sort((a, b) => a.p - b.p)[0];
    console.log(`#${e.id} ${e.flag} ${e.status}: ${verdict} | ${stats} | ${srm}${stopText}${e.health.length ? ` | health ${healthSummary(e.health)}` : ""}${seq ? ` | peek-safe p=${seq.p < 1e-3 ? seq.p.toExponential(1) : seq.p.toFixed(3)}${seq.significant ? "\u2713" : ""}` : ""}`);
    for (const c of e.health.filter((x) => x.status === "fail" || x.status === "warn")) console.log(`  ${c.status === "fail" ? "\u2716" : "\u26A0"} ${c.label}: ${c.detail}`);
    if (e.verdict === "ship" && e.stop && !e.stop.reached) console.log("  wait: the planned stop isn't reached, so this SHIP is provisional; don't complete yet.");
    if (e.verdict !== "ship" && e.verdict !== "completed" && e.reasons.length) console.log(`  why: ${e.reasons[e.reasons.length - 1]}`);
    for (const al of e.alerts) console.log(`  \u2716 watch: ${al.message}${al.commit ? ` Likely cause: ${al.commit.sha} "${al.commit.subject}".` : ""}`);
    if (e.treatmentChanges.length) console.log(`  \u26A0 treatment changed while running (PETRI013): ${e.treatmentChanges.join("; ")}. The results mix two treatments.`);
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
${files.length} files checked ${online ? "against Flagsmith" : "offline (code-only rules; set FLAGSMITH_API_KEY and an environment for all 20)"} \xB7 ${counts.error} errors \xB7 ${counts.warning} warnings \xB7 ${counts.info + counts.hint} notes`);
}
var threshold = failOn === "never" ? Infinity : RANK[failOn];
process.exit(findings.some((f) => RANK[f.severity] >= threshold) ? 1 : 0);
