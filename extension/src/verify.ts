// After the copilot edits code (for example removing a losing branch), prove the
// project still works: run its own checks, and undo the edit if they fail.
import { spawnSync } from "node:child_process";

const NPM_PLACEHOLDER = /no test specified/i;

/** The command to verify with: the setting if given, else `npm test` when package.json defines a real test script. */
export function verifyCommand(packageJson: string | null, setting?: string): string | null {
  if (setting && setting.trim()) return setting.trim();
  if (!packageJson) return null;
  try {
    const test = JSON.parse(packageJson)?.scripts?.test;
    return typeof test === "string" && test.trim() && !NPM_PLACEHOLDER.test(test) ? "npm test --silent" : null;
  } catch { return null; }
}

/** Runs it with a time limit; returns the outcome and the last lines of output. */
export function runVerify(command: string, cwd: string, timeoutMs = 120_000): { ok: boolean; tail: string } {
  const r = spawnSync(command, { cwd, shell: true, encoding: "utf8", timeout: timeoutMs, env: { ...process.env, CI: "1" } });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n").slice(-8).join("\n");
  if (r.error) return { ok: false, tail: `${r.error.message}\n${out}`.trim() };
  return { ok: r.status === 0, tail: out };
}
