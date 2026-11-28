# Petri Watch: catch a running experiment's measurement breaking

The worst experiment failures happen in production, after a deploy. One variant's checkout stops sending its event, or one arm stops recording exposures. Flags keep working, the dashboard keeps showing a chance to win, and the experiment quietly measures one arm with half its data.

Flagsmith's results include **hourly timelines per arm**: new users enrolled, and users converted on each metric. Petri Watch reads them for every running experiment and looks for breaks:

| Alert | What it means | How it's decided |
|---|---|---|
| **An arm stopped converting** | That arm's users still arrive, but its events stopped being sent or counted | 0 conversions over ≥ 2 complete hours, when that arm's own earlier rate predicts enough that zero has < 1% probability (Poisson) |
| **An arm stopped enrolling** | Its exposures are no longer recorded | 0 new users over ≥ 2 hours while the other arms continue, with < 1% probability of that by chance |
| **Enrolment stopped** | Nobody is enrolled any more: the flag read or exposure stopped running, or traffic stopped | 0 new users across all arms for ≥ 2 hours after a steady rate |
| **The split broke** | The arms were balanced, then from some hour on they aren't | The change point where the split is fair before (p > 0.05) and mismatched after (p < 0.001) |

Only complete hours count: the newest bucket is still filling. A single quiet hour isn't an outage.

**Blame.** For each alert, Petri finds the last commit before the break that touched the experiment's code: files that read its flag, send events or initialise the SDK. The alert names it:

```text
✖ #1 checkout_cta: free_shipping stopped converting on Checkout conversion at 28 Nov, 23:30:
  0 conversions from 412 new users in 3 h (expected ~52). Its events are no longer sent or counted.
  Likely cause: 7c1e0a2 "Free-shipping orders get their own checkout route" (28 Nov, 22:00), touching server.mjs.
```

## Where it runs

- **Editor:** each refresh checks every running experiment. A new break raises one notification and a red "Measurement broke" line in the experiment's tree, with the commit in the tooltip. The notification offers **Pause experiment**, through the usual approval, so no more broken data is mixed in while you fix it. The copilot's report includes it too.
- **Terminal:** `npx petri-check watch . [--refresh]` exits 1 when something broke, so it can gate a deploy. `--refresh` asks Flagsmith to recompute results first. `petri-check experiments` shows the same alerts per experiment.
- **On a schedule:** no new infrastructure, since a failed run emails you.

```yaml
# .github/workflows/petri-watch.yml
on:
  schedule: [{ cron: "17 * * * *" }]   # hourly
jobs:
  watch:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with: { fetch-depth: 50 }        # history, for blame
      - uses: Ivan825/petri@v0.1.5
        with:
          command: watch
          environment: ${{ vars.FLAGSMITH_ENVIRONMENT }}
          api_url: https://flags.example.com/api/v1/
        env:
          FLAGSMITH_API_KEY: ${{ secrets.FLAGSMITH_API_KEY }}
```

- **Agents:** the MCP tool `petri_experiments` returns the alerts, so Claude Code or Cursor can report them.

## What it doesn't do

It sees what Flagsmith recorded, hour by hour. It can't tell a real drop in buying from a tracking bug when the drop isn't to zero: that's what the results and guardrails are for. It needs a few hours of history before it calls anything.
