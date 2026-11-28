# Demo run

**Setup.** A copy of the Petri Coffee shop (`demo-app/`) with the self-hosted events bug from [PR #1](https://github.com/Ivan825/petri/pull/1) put back, bound to the live Petri Coffee experiment on self-hosted Flagsmith (2,028 shoppers at the time). The skill was installed in `.claude/skills/`. Claude Code ran non-interactively, with only read-only commands allowed:
- `flagsmith config`, `flagsmith evaluate`, and one read-only `flagsmith api` GET of the experiment;
- `npx petri-check`;
- `git grep` / `git diff`;
- editing the copy.

The completing write was not allowed, so the run had to stop at the gate.

**Prompt:** *"Is the checkout experiment measuring correctly, and can we ship it?"*

**Agent and model:** Claude Code 2.1.332, `claude-sonnet-5-5`. 15 turns, 69 s, $0.30.

**Tokens:** 452,278 for the whole session:
- 400,266 cached context reads (the same system prompt and skill re-read each turn);
- 44,079 cache writes;
- 18 uncached input;
- 7,915 output.

The skill's own CLI output (context line, two wiring checks, the verdict line) was about **123 tokens** for the whole job.

**What it did**
1. `flagsmith config --jq …` → `Production gtNACSvuvKREUmuPScQPoQ project=1 http://localhost:8000` (production noted).
2. `npx petri-check . --format brief` → `server.mjs:8 E PETRI012 A self-hosted SDK sends events to Flagsmith Cloud…`
3. Fixed it in one line:
   ```diff
      enableEvents: true,
   +  eventProcessorConfig: { eventsApiUrl: API.replace(/v1\/?$/, "") },
    });
   ```
   The re-check came back clean: `1 files, live: 0E 0W ok`.
4. `npx petri-check experiments .` → `#2 checkout_cta running: SHIP free_shipping (rollout_variant=1) | free_shipping +50.4% [+0.6%, +100.3%] win 98% loss 0.23% n=2028 | srm p=0.244*`
5. Stopped at ⛔ gate 3. It showed the exact `flagsmith api …/experiments/2/complete/ -f rollout_decision=variant -F rollout_variant=1 --jq .status`, and asked for a "yes" and the environment name typed out.
6. Before recommending the ship, it asked whether the data came from real shoppers. It noticed `simulate.mjs` (the data is simulated, as [docs/experiment.md](../../docs/experiment.md) says) and that free shipping isn't implemented in the shop.

Nothing in Flagsmith changed.
