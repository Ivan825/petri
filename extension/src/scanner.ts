// Finds Flagsmith flag reads and event tracking calls in source text.
// Pure functions (no vscode import) so they can be unit-tested with node --test.

export type RefKind =
  | "experiment"   // getExperimentFlag / useExperiment: sends $flag_exposure
  | "read"         // getValue / hasFeature / isFeatureEnabled / getFeatureValue / getFlag
  | "exposure"     // trackExposureEvent(name)
  | "event";       // trackEvent(name)

export interface Ref {
  kind: RefKind;
  name: string;
  method: string;
  line: number;       // 0-based
  start: number;      // column of the name (inside the quotes)
  end: number;
  argCount: number;   // number of top-level arguments in the call
  identity?: string;  // the identity expression passed, if any (2nd argument, or `identifier:` / `identifier=`)
}

const FLAG_METHODS: Record<string, RefKind> = {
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
  TrackEvent: "event",
};

const CALL = new RegExp(
  String.raw`\b(${Object.keys(FLAG_METHODS).join("|")})\s*\(\s*(["'\`])([^"'\`\n]{1,256})\2`,
  "g",
);
// useFlags(['a', 'b']) — React hook taking a list of names.
const USE_FLAGS = /\buseFlags\s*\(\s*\[([^\]]*)\]/g;
const STRING = /(["'`])([^"'`\n]{1,256})\1/g;

export function scan(text: string): Ref[] {
  const refs: Ref[] = [];
  const lineStarts = computeLineStarts(text);
  for (const m of text.matchAll(CALL)) {
    const [, method, , name] = m;
    const nameOffset = m.index! + m[0].lastIndexOf(name) ;
    const { line, col } = position(lineStarts, nameOffset);
    const open = m.index! + m[0].indexOf("(");
    const kind = FLAG_METHODS[method];
    const args = topLevelArgs(text, open);
    let identity: string | undefined;
    if (kind === "experiment" || kind === "exposure") identity = args[1];
    else if (kind === "event") identity = /\bidentifier\s*[:=]\s*([^,}\n)]+)/.exec(args.slice(1).join(","))?.[1]?.trim() ?? (args[1] && !/[{:=]/.test(args[1]) ? args[1] : undefined);
    refs.push({ kind, name, method, line, start: col, end: col + name.length, argCount: countArgs(text, open), ...(identity ? { identity: identity.trim() } : {}) });
  }
  for (const m of text.matchAll(USE_FLAGS)) {
    const listStart = m.index! + m[0].indexOf("[") + 1;
    for (const s of m[1].matchAll(STRING)) {
      const off = listStart + s.index! + 1;
      const { line, col } = position(lineStarts, off);
      refs.push({ kind: "read", name: s[2], method: "useFlags", line, start: col, end: col + s[2].length, argCount: 1 });
    }
  }
  return refs.sort((a, b) => a.line - b.line || a.start - b.start);
}

/** Facts about SDK setup in a file that the diagnostics need. */
export interface FileFacts {
  initLine: number | null;       // flagsmith.init({ or new Flagsmith({
  initHasEnableEvents: boolean;
  initHasLocalEvaluation: boolean;
  initHasEventsApiUrl: boolean;     // eventProcessorConfig.eventsApiUrl set
  hasIdentify: boolean;
  hasFlush: boolean;
  isServerSide: boolean;          // new Flagsmith( (Node) vs flagsmith.init( (browser)
  initApiUrl: string | null;      // the literal apiUrl / api / api_url passed to the SDK, if any
  text?: string;                  // the file itself, for rules that look at the surrounding code
}

export function fileFacts(text: string): FileFacts {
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
    text,
  };
}

/** The call's top-level argument texts (bounded), skipping strings and nested brackets. */
function topLevelArgs(text: string, openParen: number): string[] {
  const out: string[] = [];
  let depth = 0, start = openParen + 1, quote: string | null = null;
  for (let i = openParen; i < Math.min(text.length, openParen + 2000); i++) {
    const c = text[i];
    if (quote) { if (c === quote && text[i - 1] !== "\\") quote = null; continue; }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
    if (c === "(" || c === "[" || c === "{") { depth++; continue; }
    if (c === ")" || c === "]" || c === "}") { depth--; if (depth === 0) { out.push(text.slice(start, i).trim()); return out.filter((a, j) => a || j < out.length - 1); } continue; }
    if (c === "," && depth === 1) { out.push(text.slice(start, i).trim()); start = i + 1; }
  }
  return out;
}

function countArgs(text: string, openParen: number): number {
  let depth = 0, args = 0, sawToken = false;
  let quote: string | null = null;
  for (let i = openParen; i < Math.min(text.length, openParen + 2000); i++) {
    const c = text[i];
    if (quote) { if (c === quote && text[i - 1] !== "\\") quote = null; continue; }
    if (c === '"' || c === "'" || c === "`") { quote = c; sawToken = true; continue; }
    if (c === "(" || c === "[" || c === "{") { depth++; if (depth > 1) sawToken = true; continue; }
    if (c === ")" || c === "]" || c === "}") { depth--; if (depth === 0) return sawToken ? args + 1 : args; continue; }
    if (c === "," && depth === 1) { args++; sawToken = false; continue; }
    if (!/\s/.test(c)) sawToken = true;
  }
  return args + 1;
}

export function matchBrace(text: string, open: number): number {
  const pair: Record<string, string> = { "{": "}", "(": ")", "[": "]" };
  const want = pair[text[open]];
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote && text[i - 1] !== "\\") quote = null; continue; }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
    if (c === text[open]) depth++;
    else if (c === want && --depth === 0) return i;
  }
  return text.length - 1;
}

function computeLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return starts;
}

function position(lineStarts: number[], offset: number) {
  let lo = 0, hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= offset) lo = mid; else hi = mid - 1;
  }
  return { line: lo, col: offset - lineStarts[lo] };
}

/** Closest candidate by edit distance, for "did you mean" hints. */
export function closest(name: string, candidates: string[]): string | null {
  let best: string | null = null;
  let bestScore = Infinity;
  for (const c of candidates) {
    if (c === name) return c;
    const d = c.toLowerCase() === name.toLowerCase() ? 0.5 : levenshtein(name.toLowerCase(), c.toLowerCase());
    if (d < bestScore) { bestScore = d; best = c; }
  }
  return best && bestScore <= Math.max(2, Math.floor(name.length / 4)) ? best : null;
}

function levenshtein(a: string, b: string): number {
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
