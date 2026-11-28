// PETRI016: the code calls the experiment API, but the installed Flagsmith SDK
// predates it, so no exposure or event is ever sent. Minimum versions were read
// from the published packages: @flagsmith/nodejs added getExperimentFlag and
// trackEvent in 9.1.0, @flagsmith/flagsmith (browser/React) in 12.1.0; the
// legacy `flagsmith` and `flagsmith-nodejs` packages never had them.
import type { Finding } from "./insights.ts";

export const SDK_MINIMUM: Record<string, string | null> = {
  "@flagsmith/nodejs": "9.1.0",
  "@flagsmith/flagsmith": "12.1.0",
  "flagsmith": null,          // legacy browser package: no experiment API
  "flagsmith-nodejs": null,   // legacy server package: no experiment API
};
const REPLACEMENT: Record<string, string> = { "flagsmith": "@flagsmith/flagsmith ≥ 12.1.0", "flagsmith-nodejs": "@flagsmith/nodejs ≥ 9.1.0" };

/** The lowest version a semver range allows ("^9.0.2" → 9.0.2), or the exact version. */
export function minVersion(range: string): string | null {
  return /(\d+)\.(\d+)\.(\d+)/.exec(range)?.slice(0, 1)[0] ?? (/(\d+)\.(\d+)/.exec(range) ? `${/(\d+)\.(\d+)/.exec(range)![0]}.0` : null);
}
export function older(a: string, b: string): boolean {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
}

/**
 * Checks a package.json. `installed` maps package → version actually in
 * node_modules (preferred over the declared range). Only relevant when the
 * code uses the experiment API, so pass `usesExperiments`.
 */
export function sdkFindings(packageJson: string, installed: Record<string, string | undefined>, usesExperiments: boolean): Finding[] {
  if (!usesExperiments) return [];
  let deps: Record<string, string> = {};
  try { const j = JSON.parse(packageJson); deps = { ...j.dependencies, ...j.devDependencies }; } catch { return []; }
  const lines = packageJson.split("\n");
  const out: Finding[] = [];
  for (const [pkg, min] of Object.entries(SDK_MINIMUM)) {
    if (!(pkg in deps)) continue;
    const line = Math.max(0, lines.findIndex((l) => l.includes(`"${pkg}"`)));
    if (min === null) {
      out.push({ code: "PETRI016", severity: "error", line, start: 0, end: 200,
        message: `"${pkg}" is the legacy Flagsmith SDK and has no experiment API (getExperimentFlag, trackEvent), so no exposure or event is sent. Switch to ${REPLACEMENT[pkg]}.` });
      continue;
    }
    const have = installed[pkg] ?? minVersion(deps[pkg]);
    if (have && older(have, min)) out.push({ code: "PETRI016", severity: "error", line, start: 0, end: 200,
      message: `${pkg} ${have}${installed[pkg] ? " is installed" : " is allowed by the range"}, but experiments need ${min} or later: older versions have no getExperimentFlag or trackEvent, so nothing is recorded. Upgrade to ^${min}.` });
  }
  return out;
}
