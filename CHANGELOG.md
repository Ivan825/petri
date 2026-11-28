# Changelog

Notable changes to Petri. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions
follow [Semantic Versioning](https://semver.org/).

## Unreleased (0.1.0)

The first version. Nothing has been published to the VS Code Marketplace
yet; build it from source as described in
[docs/quickstart.md](docs/quickstart.md).

### Added

- **Connection.** Connect to self-hosted Flagsmith or Flagsmith Cloud with
  an organisation API key or a user token, stored in VS Code's
  SecretStorage; pick a project and environment. Flag and experiment data
  refreshes every 60 seconds (`petri.autoRefreshSeconds`).
- **Experiments API client** for the Admin API and the native Experiments
  API: experiments, experiment metrics, start, pause and complete, results
  and exposures recompute, and warehouse connections.
- **Scanner** for flag reads, exposures and `trackEvent` calls in
  JavaScript, TypeScript, Python, Go and other languages, by SDK method
  name (`getExperimentFlag`, `getValue`, `hasFeature`, `isFeatureEnabled`,
  `trackEvent` and their snake_case and PascalCase forms).
- **Diagnostics PETRI001 to PETRI012** in the Problems panel, each aimed at
  a way an experiment silently loses or skews its data, with quick fixes
  where a safe one exists. See [docs/diagnostics.md](docs/diagnostics.md).
  They include PETRI012, for self-hosted users whose SDK still sends
  events to Flagsmith Cloud because `eventsApiUrl` is not set, and
  PETRI009, for "phantom arms" created by exposures sent with the served
  value instead of the variant key.
- **In-editor views.** A sidebar tree of experiments and flags, CodeLens
  above each flag read with the experiment's status, lift and chance to
  win, hovers with the split and per-arm results, and a results panel with
  a plot of each arm's 95% credible interval.
- **Decision rule.** One deterministic rule shared by the UI and the
  copilot: ship only at 95% or more chance to win on the primary metric,
  with no guardrail likely hurt (more than 80% chance), no sample ratio
  mismatch (p < 0.001) and no phantom arms.
- **Lifecycle.** Start, pause and complete an experiment (ship a variant,
  keep control or turn the flag off) from the tree, the results panel or
  the command palette. Completing against the decision rule shows a
  warning in the approval.
- **Approvals and audit log.** Every write to Flagsmith shows the exact
  HTTP request, and every code edit shows a diff, in a modal; nothing is
  sent or applied without approval. Each decision is appended to
  `.petri/audit.jsonl`.
- **Experiment Copilot**, an agent on the Anthropic API (official
  `@anthropic-ai/sdk`, model set by `petri.model`, default
  `claude-opus-5-5`) that can turn a selection into an experiment, judge
  results by the decision rule, complete the experiment and propose
  removing the losing code path, with every write going through the same
  approvals. See [docs/copilot.md](docs/copilot.md).
- **Self-hosting.** `Petri: Start Self-Hosted Flagsmith (Docker)` starts
  Flagsmith with experimentation enabled using Docker Compose.
- **Petri Coffee**, a one-page demo shop whose buy button is an experiment,
  and a simulator that sends shoppers through the real HTTP app.

### Known issues

- Setting a key on a multivariate option with
  `PATCH /api/v1/projects/{p}/features/{f}/mv-options/{id}/` without
  `feature` in the body returns 500 (`KeyError: 'feature'`) in Flagsmith.
  Petri sends `PUT` with the full option instead.
