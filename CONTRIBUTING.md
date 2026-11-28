# Contributing to Petri

Thanks for helping. Petri tells people whether to ship a change to real
users, so two things come before features: it never changes Flagsmith or
your code without a person approving it, and it never reports more
certainty than the data supports.

## Start here

Issues labelled [good first
issue](https://github.com/Ivan825/petri/labels/good%20first%20issue) are
scoped for a first pull request. If none fits, these are always open:

- **Run the quick start on your machine.** Follow
  [docs/quickstart.md](docs/quickstart.md) exactly as written. Done when
  every step worked, or you have fixed the step that did not (or opened an
  issue with your OS, VS Code version, the step and what you saw).
- **Add a diagnostic rule.** Find a way an experiment silently produces
  wrong or empty results that Petri can see from the code and the Flagsmith
  data, and add it as described in [Adding a diagnostic
  rule](#adding-a-diagnostic-rule). The [diagnostic
  template](https://github.com/Ivan825/petri/issues/new?template=diagnostic.yml)
  is the place to propose one first.
- **Teach the scanner another SDK.** `src/scanner.ts` recognises flag reads
  and `trackEvent` calls by method name. Add a method an SDK uses that it
  misses, with a test in `test/scanner.test.ts`.

## Ground rules

- **No write without an approval.** Every request that changes Flagsmith is
  built in `FlagsmithClient.plan` (`src/api.ts`) and sent through
  `Operations.write` (`src/operations.ts`), which shows the exact request in
  a modal and records the decision in `.petri/audit.jsonl`. Every code edit
  goes through `Approvals.approveEdit` (`src/approval.ts`), which shows a
  diff first. This holds for buttons, commands and the copilot alike. The
  only exception is asking Flagsmith to recompute results, which changes
  nothing users see. A pull request that adds another path to a write will
  not be merged.
- **Statistical honesty.** Petri does not compute its own statistics; it
  reads Flagsmith's results and applies one conservative decision rule
  (`recommend` in `src/insights.ts`). Changes to the rule's thresholds need
  an issue and a reason first. Wording in the UI and docs must not call a
  winner the rule would not ship.
- **Honest docs.** The README and `docs/` describe only what works in the
  repository. Anything not built yet is labelled *planned*.
- **Small commits** using [Conventional Commits](https://www.conventionalcommits.org):
  `feat(insights): ...`, `fix(api): ...`, `docs: ...`, `test: ...`.

## Development

You need Node.js 22 and VS Code 1.90 or later.

```sh
cd extension
npm install
npm run build      # bundles src/ into dist/extension.js with esbuild
npm test           # node --test over test/*.test.ts
npx tsc --noEmit   # type check (also: npm run typecheck)
```

To try your change, open the `extension` folder in VS Code and press
**F5** (choose **VS Code Extension Development** if asked). A second VS Code
window, the Extension Development Host, opens with Petri loaded. Open a
project folder there, for example this repository's `demo-app`. From a
terminal, `code --extensionDevelopmentPath="$PWD"` in `extension/` does the
same. `npm run watch` rebuilds on every save; reload the host window
(**Developer: Reload Window**) to pick up the new build.

`scripts/fs.sh` is a small helper for calling the Flagsmith Admin API by
hand while developing: `FS_TOKEN=... scripts/fs.sh GET /projects/`.

The repository's `commit-msg` hook (`.githooks/commit-msg`) rejects
attribution trailers such as `Co-authored-by`, and with them the words
"claude" and "anthropic", so write copilot changes as
`feat(copilot): ...`. Enable it with `git config core.hooksPath .githooks`.

Layout:

| Path | What lives there |
|---|---|
| `extension/src/api.ts` | typed Flagsmith Admin and SDK API client, including the Experiments API; every write is a `PlannedRequest` |
| `extension/src/scanner.ts` | finds flag reads, exposures and `trackEvent` calls in source text; facts about SDK setup (no `vscode` import) |
| `extension/src/insights.ts` | the PETRI001 to PETRI020 diagnostics and the decision rule (no `vscode` import) |
| `extension/src/editor.ts` | sidebar tree, CodeLens, hover, Problems entries and quick fixes |
| `extension/src/panels/results.ts` | the results webview with the credible-interval plot |
| `extension/src/approval.ts` | approval modals, proposed-edit diffs, the audit log |
| `extension/src/operations.ts` | every action Petri can take; shared by commands and copilot |
| `extension/src/store.ts` | connection, selected environment, periodic refresh, workspace event scan |
| `extension/src/copilot/` | the Experiment Copilot: agent loop, tools, chat view |
| `extension/src/selfhost.ts` | the one-command Docker Compose for self-hosted Flagsmith |
| `extension/src/treatment.ts` | treatment lock (PETRI013), decision memory, pre-registered stop (pure) |
| `extension/src/watch.ts`, `health.ts` | Petri Watch, the health scorecard, novelty and the peek-safe sequential test (pure) |
| `extension/src/plan.ts`, `rehearse.ts` | experiments as pull requests and staged ramps; rehearse and recount |
| `extension/src/check.ts`, `cli.ts`, `mcp.ts` | the headless engine shared by `petri-check`, the GitHub Action and the MCP server |
| `extension/test/` | 82 unit tests: every rule, the decision rule and stats, Watch, health, the lock, plans, the approval policy, the CLI and MCP |
| `action/`, `packages/petri-check/` | the bundled CLI for the Action and npm (rebuilt by `node esbuild.mjs`) |
| `eval/` | the with/without-Petri agent eval and the A/A simulation |
| `demo-app/` | Petri Coffee, a demo shop, and its traffic simulator |

## Adding a diagnostic rule

Diagnostics are pure functions of the scanned references, a few facts about
the file and a snapshot of the Flagsmith data, so they are tested without
VS Code.

1. Add a code to `CODES` in `src/insights.ts` (the next is `PETRI013`).
2. Emit a `Finding` from `analyse()`. The message says what is wrong and
   what it does to the results, in one or two sentences. Choose the
   severity by consequence: `error` when results will be missing or wrong,
   `warning` when they may be, `info` or `hint` for everything else.
3. If there is a safe fix, attach it: `kind: "rename"` replaces the
   reference's text; `kind: "command"` runs a Petri command, which must go
   through the approvals.
4. If the rule needs something new from the file, add it to `FileFacts` in
   `src/scanner.ts` and test it in `test/scanner.test.ts`.
5. Add a test to `test/insights.test.ts` that shows the rule firing and a
   case where it must not fire. The `codes(source, snapshot)` helper
   returns the codes found in a snippet:

   ```ts
   test("my new rule", () => {
     assert.ok(codes("x.getExperimentFlag('checkout_cta', id)", snap({ /* the broken state */ })).includes(CODES.myRule));
     assert.ok(!codes("x.getExperimentFlag('checkout_cta', id)").includes(CODES.myRule));
   });
   ```

6. Add an entry to [docs/diagnostics.md](docs/diagnostics.md) in the same
   form as the others, and a line to the changelog.

## Pull requests

1. Open an issue first for anything larger than a bug fix.
2. Keep each pull request focused; include tests.
3. CI must be green: type check, tests and the esbuild bundle.

## Dependencies

Dependencies are updated by hand, not by a bot. The extension has one
runtime dependency, `@anthropic-ai/sdk`, which esbuild bundles into
`dist/extension.js`; keep it that way unless there is a strong reason.

By contributing you agree that your contributions are licensed under the
MIT License.
