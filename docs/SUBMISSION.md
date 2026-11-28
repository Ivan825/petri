# Toggle Wars submission

Prepared answers for the WeMakeDevs × Flagsmith submission form, kept in the repo so they match what's built.

**Project title:** Petri: run Flagsmith experiments where the code lives

**Tracks:** Track 3 (Build on Open Source Flagsmith) · Track 2 (AI Agents and Feature Flags) · Track 1 (Test Something Real) · Track 4 (Flagsmith Agent Skills)

**Demo video:** https://youtu.be/cok3yUfnNRI

**Repository:** https://github.com/Ivan825/petri

**Live demo or deployment:** https://ivan825.github.io/petri/ (the playground runs 17 of the 20 checks and the decision rule in the browser; nothing to install)

**Flagsmith parts used:** Feature flags · Experimentation (A/B tests) · Flagsmith API · Self-hosted Flagsmith · Flagsmith CLI (Petri and `petri-check` read the CLI's `flagsmith.json` binding and credential variables; the Agent Skill drives `flagsmith api`, `evaluate`, `config` and `feature`)

---

## What did you build, and what problem does it solve?

Petri is an open-source VS Code extension (plus a CLI and GitHub Action) that runs Flagsmith experiments from the place they actually break: the code.

An experiment is only as good as the code that feeds it, and the failures are silent. A self-hosted SDK sends its events to Flagsmith Cloud unless `eventsApiUrl` is set. `trackEvent("Checkout_Completed")` never counts for a metric on `checkout_completed`. `getValue()` serves the variant but records no exposure. A variant without a key creates a phantom arm. Nothing errors; a week later the results are empty or wrong. And when an experiment does finish, the losing branch stays in the code forever.

Petri connects to your (self-hosted) Flagsmith and:
- **catches** 13 of these failures as you type, as diagnostics with quick fixes, next to the line that causes them;
- **locks the treatment**: `petri.lock.json` records what each running experiment serves, so changing it mid-run is flagged in the editor, in CI (offline) and against Flagsmith. No other tool checks that an experiment still tests what it started testing;
- **watches production**: Petri Watch reads Flagsmith's hourly per-arm timelines and alerts when an arm stops converting or enrolling or the split breaks, naming the commit that caused it, in the editor, as a CLI exit code, or hourly in a scheduled Action. [Proven on a staged incident](watch.md#a-real-run): a checkout route that forgot `trackEvent` passed all 20 static rules, the shop took 37 orders Flagsmith never counted, and Watch flagged it and named the right commit;
- **remembers the decision**: completing records the winner and its evidence, and a lens keeps it above the shipped code;
- **shows** live experiment state where the flag is read: CodeLens with lift and chance to win, hovers with the split and per-arm results, and a results panel with credible intervals;
- **decides** with one conservative rule, shared by the UI and the AI: ship only at ≥95% chance to win, with no guardrail likely hurt, no sample-ratio mismatch and no phantom arms;
- **acts**: start, pause and complete experiments, then remove the losing code path;
- **delegates** to an Experiment Copilot (Claude) that goes from idea → flag, metrics and code → start → judge → ship → delete the losing branch. Every Flagsmith write shows the exact HTTP request, and every code change shows a diff, before you approve.

Who it's for: developers who own the code behind an experiment, especially teams running Flagsmith themselves. The same rules run in CI (`petri check` / the GitHub Action), so a broken experiment fails a pull request instead of wasting a week of traffic.

## Track 1: walk through the experiment

See [docs/experiment.md](experiment.md) for the full write-up and screenshots.

- **Hypothesis:** shoppers hesitate at checkout because they don't know what delivery costs or how long it takes; a delivery promise on the buy button raises checkout conversion without lowering order value.
- **Variants:** `control` "Buy now" · `free_shipping` "Buy now · free shipping" · `arrives_tomorrow` "Buy now · arrives tomorrow"; 33/33/33, 100% enrolled; unit = shopper (cookie identity).
- **Metrics and events:** primary *Checkout conversion* (occurrence of `checkout_completed`); guardrail *Revenue per shopper* (mean of `order_value`), must not decrease. Exposure via `getExperimentFlag`.
- **If you must peek:** Petri's sequential test (mixture SPRT) is valid at any look. In the same simulation it ships a do-nothing variant 0.3% of the time under hourly peeking. On our experiment at 2,028 shoppers it says p = 0.110, *not yet*, while Flagsmith's banner says 98% confirmed.
- **Why we don't peek, measured:** in 2,000 simulated A/A experiments shaped like ours, shipping at the first hourly ≥ 95% ships a do-nothing variant 36.5% of the time. Petri's single look at the planned stop ships 8.0% (4.1% with the Bonferroni bar), and finds a real +39% winner 99.7% of the time. With a variant that's 20% worse, peeking ships it 1.9% of the time; Petri's rule, 0 of 2,000 (`eval/aa.mjs`).
- **Pre-registered stop, enforced by the tool:** `demo-app/petri.lock.json` records the 13:00 IST stop. Until then, Petri reports `SHIP free_shipping … wait: the planned stop isn't reached, so this SHIP is provisional`, while Flagsmith's dashboard already says "Winner Probability Confirmed".
- **Pre-registered rule:** ship at ≥95% chance to beat control on the primary metric, with no guardrail >80% likely hurt, no SRM (p < 0.001) and no phantom arms. One look at the freeze, no peeking decisions. Power calculation: ~1,200 per arm for 9% → 12.5%.
- **Traffic:** simulated shoppers that are real HTTP visitors through the real SDK path on self-hosted Flagsmith (assignment, exposure, events). Only the buy decision is random, with known true rates, so we can check whether the pipeline recovered the truth.
- **Results (interim, submitted before the pre-registered 13:00 stop):** 2,028 shoppers. `free_shipping` +50.4% on checkout conversion (95% interval +0.6% to +100.3%, 98% to beat control, expected loss 0.23%), revenue per shopper +61%; `arrives_tomorrow` +16.0% (−24.3% to +56.3%, 78%). Split healthy (p = 0.244). Both true lifts (+38.9%, +8.9%) lie inside their intervals, and the leader is the truly best arm.
- **Decision:** not taken yet, on purpose. Petri's verdict is SHIP `free_shipping`, marked provisional until the pre-registered stop, and the sequential test says not yet (p = 0.110). Completing it early would be the peeking we measured above. [Full write-up](experiment.md#interim-results-at-submission-before-the-pre-registered-stop).

## Track 2: CLI, API or MCP? What job, how much time saved, where does a human approve?

- **Uses:** the Flagsmith **Admin API and Experiments API**, and Petri is itself an **MCP server** (`npx petri-check mcp`, read-only) so Claude Code, Cursor or Codex can run its checks and read verdicts. We chose the API over the MCP server because the agent has to start, pause and complete experiments, and Flagsmith's MCP server can't start experiments. That's the full set: flags, multivariate options, experiment metrics, experiments, start/pause/complete, results and exposure recompute, and the warehouse connection. The agent runs on Claude through the official Anthropic SDK, inside the editor, with 12 tools.
- **Job:** take an experiment end to end: turn a code selection into an experiment (flag, metrics, code wiring, start), watch it for broken measurement, judge it by a deterministic rule, complete it, and remove the losing code path.
- **Time saved:** measured in the demo, the copilot went from a one-line idea to a running experiment in **56 seconds, with 4 approvals**. On the way it found and fixed the self-hosted `eventsApiUrl` bug, which otherwise costs a day of zero data before anyone notices. A [measured comparison](eval.md): on 6 repos, each with one planted experiment bug, Claude Code with Petri fixed all 6 using **48% fewer tokens, 53% fewer turns and 42% less time** than plain Claude Code, which also fixed all 6. Every Petri fix was one line. Doing the same by hand means 4 dashboard forms plus reading SDK docs for exposure, event and self-hosting details. Cleanup after the experiment (finding every read of the flag and deleting the dead branch) becomes one approved diff.
- **Clear output:** every run ends with one named verdict from the shared rule (`ship <variant>`, `keep running`, `keep control` or `investigate`) and the reasons, as tool cards in the chat. A complete record of each proposed and approved write is in `.petri/audit.jsonl`.
- **Approval as a code review:** for teams, experiment changes go in `petri.plan.json`. A pull request shows a dry run of the exact requests, and merging applies them (`petri-check apply`; production needs an explicit opt-in). Agents can propose entries through MCP but never write to Flagsmith.
- **Human approval:** every write is a modal. Flagsmith changes show the method, path and JSON body. Code changes open a side-by-side diff, applied as a normal undoable edit. Declining stops the step, and the agent is told not to retry. Completing against the decision rule shows a warning. Every decision is appended to `.petri/audit.jsonl`. The only unapproved call is "recompute results", which changes nothing users see.

## Track 3: how do you run Flagsmith, what did you build around it, how would someone reuse it?

- **Tested on real self-hosted Flagsmith in CI:** every push boots Flagsmith from our Compose file, sets it up with `bootstrap.mjs`, creates the experiment, runs `petri-check` live (clean), then plants a case-mismatched event and checks it is caught, and runs lock, report and watch.
- **Rehearse before launch:** `petri-check rehearse` sends real visitors through the app on a dev environment and recounts what Flagsmith stored. It caught an untracked checkout route (15 conversions sent, 7 counted) that every static rule passes.
- **Running Flagsmith:** Docker Compose, Flagsmith's own file trimmed to what experiments need (Postgres, API/UI, task processor, `EXPERIMENTATION_ENABLED`). One command from the editor (**Petri: Start Self-Hosted Flagsmith**) or `docker compose -f selfhost/docker-compose.yml up -d`, then `node selfhost/bootstrap.mjs` creates the admin, project, API key and event storage with no dashboard clicks, and Petri connects by itself. GitHub Codespaces does all of it in one click. Events are stored in the same Postgres.
- **Built around it:** a VS Code extension (tree view, CodeLens, hovers, 20 diagnostics with quick fixes, results panel, lifecycle commands, approval-gated AI copilot), plus a headless CLI and a GitHub Action running the same rules in CI. Self-hosted-specific checks include events sent to Cloud (`PETRI012`) and missing event storage (`PETRI011`).
- **Try it first:** [online playground](https://ivan825.github.io/petri/) runs 17 of the 20 diagnostics and the decision rule in the browser, no install.
- **Reuse:** install from [Open VSX](https://open-vsx.org/extension/ivan825/petri) (verified publisher) (Cursor, VSCodium, Windsurf) or the one-line `.vsix` from [Releases](https://github.com/Ivan825/petri/releases/latest) (VS Code), or build from source; it connects to any Flagsmith (self-hosted or Cloud), and reads the Flagsmith CLI's `flagsmith.json` and credential variables, so a CLI-bound repo needs no setup. The same diagnostics run headless with `npx petri-check .` ([npm](https://www.npmjs.com/package/petri-check)) or `uses: Ivan825/petri@v0.1.5` in a workflow. MIT licensed, with CI, 82 tests, docs for every rule and a contribution guide for adding rules.

## Track 4: what does your skill do?

- **Skill:** [`skills/flagsmith-experiment-check`](../skills/flagsmith-experiment-check/SKILL.md). It makes an experiment trustworthy, then finishes it.
- **Workflow:**
  1. `flagsmith config --jq …` prints one line of context (it warns if the environment is production).
  2. `npx petri-check . --format brief` runs the 12 wiring rules, and the agent fixes the code.
  3. `npx petri-check experiments .` prints one line per experiment with the fixed verdict, interval, chance to win, expected loss and a sample-ratio check.
  4. ⛔ `flagsmith api …/experiments/<id>/complete/ -f rollout_decision=variant -F rollout_variant=<id> --jq .status`.
  5. `flagsmith evaluate <flag> --identity … --jq .value` checks what the SDK serves.
  6. ⛔ a diff removing the losing branch, then ⛔ `flagsmith feature update <flag> --archive`.
- **CLI commands:** `flagsmith config`, `flagsmith api` (with `-f`/`-F`, `--input -`, `--jq`), `flagsmith evaluate --identity`, `flagsmith feature update --archive`, all chained with `npx petri-check` and `git grep`.
- **Safety:** read-only until a ⛔ gate, and one write per approval. A production environment is flagged in step 0, and its writes also need the environment name typed. The agent never reads or prints keys. It reports the verdict instead of overruling it, and never ships on `INVESTIGATE` (a broken split or mislabelled exposures).
- **Tested with:** Claude Code 2.1.332, `claude-sonnet-5-5` (non-interactive, read-only allowlist). The run is recorded in [DEMO.md](../skills/flagsmith-experiment-check/DEMO.md): it found and fixed PETRI012, read `SHIP free_shipping … win 98% loss 0.23%`, and stopped at the Production gate.
- **Token count for the demo run:** **452,278** for the whole Claude Code session. Of that, 400,266 were cached context re-reads, 44,079 cache writes, 18 uncached input and 7,915 output. The skill's own CLI output for the whole job was about 123 tokens.

## What did you like about Flagsmith, and what would you improve?

**Liked:** experiments are first-class objects with an API (metrics, start/complete, results with credible intervals and chance to win), not a dashboard-only feature, so a tool like this could be built in three days. Self-hosting with experimentation was one Compose file, and putting events in the same Postgres is a great default for trying it out. The Bayesian output (lift, interval, chance to win) is the right thing to show developers.

**Would improve:**
1. **Self-hosted event URL default** ([flagsmith-nodejs-client#332](https://github.com/Flagsmith/flagsmith-nodejs-client/issues/332), which we hit independently). Server SDKs send events to Flagsmith Cloud unless `eventProcessorConfig.eventsApiUrl` is set, even when `apiUrl` points at your own server. Flags work, so nobody notices the experiment has no data. Defaulting `eventsApiUrl` from `apiUrl` (or warning on mismatch) would prevent this.
2. A partial `PATCH …/mv-options/{id}/` returns **500** `KeyError: 'feature'` ([Flagsmith#9119](https://github.com/Flagsmith/flagsmith/issues/9119)) instead of a 400 or a partial update.
3. Results recompute is rate-limited to once every ~5 minutes with a 429. That's reasonable, but the response could carry the last `as_of` so clients can show it without another call.
4. **The sample-ratio-mismatch p-value is `null` for a running experiment** ([Flagsmith#9128](https://github.com/Flagsmith/flagsmith/issues/9128)): starting it sets the flag's default weights to 0. Ours had 2,028 shoppers and still no SRM value. Since the guard is half of what makes a result trustworthy, Petri now runs its own chi-square against the configured split when Flagsmith reports none (p = 0.25 on ours: the split is fair). We posted the three-arm reproduction and the workaround [on the issue](https://github.com/Flagsmith/flagsmith/issues/9128#issuecomment-7239612446).
5. **The results banner invites peeking.** Three hours into our 24-hour test (894 shoppers, under the ~1,200 per arm the power calculation needs), the dashboard said "94% Winner Probability Confirmed … Consider rolling out free_shipping". The interval was still −19% … +155%. Showing progress towards a planned sample size or end date, and saying "leading" rather than "confirmed" before then, would keep teams from shipping on noise. Petri's rule waits for both the 95% bar and the planned stop.
