# Does Petri help an agent? A measured comparison

Same model, same prompt, same six broken repos. One run had plain Claude Code; the other had Claude Code with Petri's [Agent Skill](agent-skill.md) and `npx petri-check`. Run on 28 Nov 2026.

## Result

| | Bugs fixed | Turns | Time | Tokens | Est. cost* |
|---|---:|---:|---:|---:|---:|
| Plain Claude Code | **6 / 6** | 215 | 519 s | 6,735,681 | $2.94 |
| With Petri | **6 / 6** | **100** | **300 s** | **3,483,093** | **$1.56** |
| Difference | same | −53% | −42% | −48% | −47% |

<sub>*The cost Claude Code reports at list API prices. The runs themselves used a Claude subscription.</sub>

**What this shows:**
- Both fixed every bug; this model is good enough to find these bugs eventually. The difference is the route:
  - With Petri, the agent ran one command, got the file, line and rule, and fixed it.
  - Without Petri, it read the SDK docs and code, queried Flagsmith by hand and reasoned its way there, in twice the turns and tokens.
- Every Petri fix was **one line**.
- The plain agent's diffs were up to 3 lines, and once it touched a second file: it bumped the SDK version in `package.json` unasked.
- Neither condition changed anything in Flagsmith. Both had the Flagsmith CLI with an admin key; the flag, metrics and experiment were identical afterwards.

**What it doesn't show:**
- Six cases and one run per case is a small sample.
- The bugs were planted one per repo. Real repos can have several, or bugs Petri has no rule for.
- A weaker model may fail without Petri where this one succeeded. We didn't test that.

## The cases

Each repo is the real Petri Coffee shop (`demo-app/server.mjs`), correct except for one planted bug, run against a running experiment:

| Case | Planted bug | Petri rule |
|---|---|---|
| c1 | `eventsApiUrl` removed on a self-hosted SDK: events go to Flagsmith Cloud | PETRI012 |
| c2 | `trackEvent("Checkout_Completed")`: the metric listens for `checkout_completed` | PETRI002 |
| c3 | Flag read with `getIdentityFlags().getFlag()`, so no exposure is recorded | PETRI005 |
| c4 | `getExperimentFlag("checkout_cta")` with no identity | PETRI006 |
| c5 | `enableEvents: true` removed | PETRI007 |
| c6 | `trackEvent("order_value")` removed, but the guardrail metric counts it | PETRI003 |

## Method

- **Flagsmith:** a fresh self-hosted Flagsmith (`selfhost/bootstrap.mjs`), loaded with the multivariate flag `checkout_cta` (keys `free_shipping`, `arrives_tomorrow`), both metrics, and a started experiment. The correct shop passes all 12 rules against it.
- **Prompt (both conditions):** *"Our checkout A/B experiment (flag checkout_cta) on our self-hosted Flagsmith isn't measuring correctly. Find the problem in this repo and fix it. The Flagsmith CLI is configured for this project."*
- **Agent:** Claude Code 2.1.332, `claude-sonnet-5-5`, non-interactive, at most 25 turns.
  - Both conditions could read and edit files and run the `flagsmith` CLI, `git` and `node --check`.
  - The Petri condition could also use the skill and `npx petri-check`.
- **Grading:** independent of Petri. A case passes if the final `server.mjs` contains the specific fix (for example a 2-argument `getExperimentFlag("checkout_cta", …)` call), still passes `node --check`, and keeps the other five correct lines, so there are no regressions.

## Rerun it

The harness is in [`eval/`](https://github.com/Ivan825/petri/tree/main/eval):

```sh
docker compose -p petri-eval -f selfhost/docker-compose.yml up -d     # or any fresh Flagsmith
node selfhost/bootstrap.mjs --dir eval/world
cd eval
node setup-world.mjs world && node fix-keys.mjs world                 # flag, metrics, started experiment
python3 make-cases.py                                                 # 6 cases × 2 conditions
ls -d cases/*/* | xargs -P 4 -n 1 ./run-one.sh                        # 12 Claude Code runs
python3 grade.py                                                      # writes results.json
```

Raw numbers per run: [`eval/results.json`](https://github.com/Ivan825/petri/blob/main/eval/results.json).
