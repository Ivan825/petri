# petri-check

Catch Flagsmith experiments that silently lose or skew their data, before they waste a week of traffic. It's the headless version of the diagnostics in [Petri](https://github.com/Ivan825/petri), the VS Code extension for running Flagsmith experiments where the code lives.

```sh
npx petri-check .                       # code-only rules, no setup
FLAGSMITH_API_KEY=… npx petri-check . --environment <env key> --api-url https://flags.example.com/api/v1/
```

- **Offline** (no key) it checks what the code alone shows: events disabled or never flushed (`PETRI007`, `PETRI008`), a self-hosted SDK sending events to Flagsmith Cloud (`PETRI012`), mismatched or random identities (`PETRI014`, `PETRI015`), SDK versions and languages without experiment events (`PETRI016`, `PETRI020`), cached pages and events lost on navigation (`PETRI017`–`PETRI019`), and a running experiment's code changed (`PETRI013`, with a committed `petri.lock.json`).
- **Connected** (an organisation API key plus an environment, from flags or the Flagsmith CLI's `flagsmith.json`) it runs all 20 rules against your live flags, experiments, metrics and results. That adds case-mismatched event names, reads that skip the exposure, variants without keys, phantom arms, metrics nothing tracks, and more. [All rules →](https://github.com/Ivan825/petri/blob/main/docs/diagnostics.md)

Commands:

| Command | What it does |
|---|---|
| `petri-check experiments` | Every experiment, one line each, with Petri's verdict, expected loss and health |
| `petri-check lock [--stop-at T \| --mde 20%]` | Locks running experiments' treatment in `petri.lock.json`, with a pre-registered stop |
| `petri-check watch [--refresh]` | Exit 1 when an arm stops converting or enrolling, or the split breaks; blames the commit |
| `petri-check report [id]` | A Markdown decision record |
| `petri-check rehearse --url URL --convert form` | Real visitors through your app, then a recount of what Flagsmith stored (development only) |
| `petri-check apply [--dry-run]` | Applies `petri.plan.json`: experiment changes and staged rollouts as reviewed pull requests |
| `petri-check mcp` | MCP server for coding agents |

Options:

| Option | Meaning |
|---|---|
| `--format text\|github\|json\|brief` | `github` prints Actions annotations (the default when `GITHUB_ACTIONS` is set) |
| `--fail-on error\|warning\|never` | Exit 1 on findings at or above this severity (default `error`) |
| `--self-hosted` | Offline: treat the code as talking to self-hosted Flagsmith |

**From a coding agent:** `claude mcp add petri -- npx -y petri-check mcp` (tools: `petri_check`, `petri_experiments`, `petri_plan_change`, `petri_rule`, and the `wire_experiment` prompt; none of them writes to Flagsmith).

In GitHub Actions, use `uses: Ivan825/petri@v0.1.5` instead. See the [main README](https://github.com/Ivan825/petri#use-it-in-ci). MIT licensed.
