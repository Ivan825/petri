# flagsmith-experiment-check

An [Agent Skill](https://agentskills.io) that makes a Flagsmith experiment trustworthy, then finishes it, with a person approving every change.

1. **Check the wiring.** `npx petri-check . --format brief` runs Petri's 15 rules (events sent to Cloud from a self-hosted SDK, case-mismatched events, reads that skip the exposure, missing identities, keyless variants, phantom arms…) and the agent fixes the code.
2. **Read the result.** `npx petri-check experiments .` gives one line per experiment with Petri's fixed verdict: lift, interval, chance to win, expected loss, and a sample-ratio check that works even when Flagsmith reports none.
3. **Finish.** One gated `flagsmith api …/complete/`, then `flagsmith evaluate --identity` to confirm what the SDK serves.
4. **Clean up.** A gated diff that removes the losing branch, optionally as a pull request whose description carries the verdict, the numbers and a checklist. Then `flagsmith feature update --archive`.

Safety: read-only until a ⛔ gate; one write per approval; production writes also need the environment name typed; the agent never reads or prints keys.

## Install

```sh
# Claude Code (personal) — or copy into .claude/skills/ in a repo
mkdir -p ~/.claude/skills && cp -r skills/flagsmith-experiment-check ~/.claude/skills/
```

Needs the [Flagsmith CLI](https://github.com/Flagsmith/flagsmith-cli) v2 bound to the project (`flagsmith init` + `flagsmith login`; or, after `node selfhost/bootstrap.mjs`, `set -a; . ./flagsmith.env; set +a` in the shell that starts the agent) and Node.js 20+.

A recorded run, with its token count: [DEMO.md](DEMO.md).

Then ask: *"Is the checkout experiment measuring correctly, and can we ship it?"*
