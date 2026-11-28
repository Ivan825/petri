# petri-check

Catch Flagsmith experiments that silently lose or skew their data, before they waste a week of traffic. It's the headless version of the diagnostics in [Petri](https://github.com/Ivan825/petri), the VS Code extension for running Flagsmith experiments where the code lives.

```sh
npx petri-check .                       # code-only rules, no setup
FLAGSMITH_API_KEY=… npx petri-check . --environment <env key> --api-url https://flags.example.com/api/v1/
```

- **Offline** (no key) it checks what the code alone shows:
  - `PETRI007`: events disabled
  - `PETRI008`: events never flushed
  - `PETRI012`: a self-hosted SDK sending its events to Flagsmith Cloud
- **Connected** (an organisation API key plus an environment, from flags or the Flagsmith CLI's `flagsmith.json`) it runs all 13 rules against your live flags, experiments, metrics and results. That adds case-mismatched event names, reads that skip the exposure, variants without keys, phantom arms, metrics nothing tracks, and more. [All rules →](https://github.com/Ivan825/petri/blob/main/docs/diagnostics.md)

Options:

| Option | Meaning |
|---|---|
| `--format text\|github\|json` | `github` prints Actions annotations (the default when `GITHUB_ACTIONS` is set) |
| `--fail-on error\|warning\|never` | Exit 1 on findings at or above this severity (default `error`) |
| `--self-hosted` | Offline: treat the code as talking to self-hosted Flagsmith |

**From a coding agent:** `claude mcp add petri -- npx -y petri-check mcp` (read-only tools: `petri_check`, `petri_experiments`, `petri_rule`).

In GitHub Actions, use `uses: Ivan825/petri@v0.1.4` instead. See the [main README](https://github.com/Ivan825/petri#use-it-in-ci). MIT licensed.
