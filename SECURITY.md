# Security policy

## Reporting a vulnerability

Please do not open a public issue. Report it privately through GitHub:
**Security → Report a vulnerability** on
[github.com/Ivan825/petri](https://github.com/Ivan825/petri/security/advisories/new).

Include what you found, how to reproduce it, and the impact you expect. You
will get an acknowledgement within 3 working days and a status update at
least every 7 days until it is resolved. Fixed issues are credited in the
changelog unless you ask otherwise.

## Supported versions

Petri has not had a release yet. Until v1.0, only the latest commit on
`main` receives fixes.

## Scope

Of particular interest:

- **Credential storage.** The Flagsmith credential and the Anthropic API key
  are kept in VS Code's SecretStorage (`petri.credential`,
  `petri.anthropicKey`); the Anthropic key can also come from the
  `ANTHROPIC_API_KEY` environment variable. Any way either reaches
  settings, the Petri output channel, `.petri/audit.jsonl`, a webview, the
  language model, or a host other than the one it was entered for is in
  scope.
- **The copilot's tool permissions.** The copilot may read workspace files,
  search for references, read Flagsmith data and ask Flagsmith to recompute
  results without asking. Everything else it does (creating flags, metrics
  and experiments, starting, pausing and completing experiments, enabling
  event storage, editing files) must open an approval that shows the exact
  request or a diff, and must do nothing if it is declined. Any way to make
  a write happen without that approval, or to make the approval show
  something other than what is sent, is in scope. This includes text in a
  workspace file or in Flagsmith data that steers the model (prompt
  injection) into doing so.
- **Path confinement in `propose_code_edit` and `read_file`.** Paths are
  resolved against the first workspace folder; leading slashes are removed
  and any `..` segment is refused. A path that still reads or writes
  outside the workspace (for example through a symbolic link or a
  platform-specific separator) is in scope.
- **Webviews.** Script injection into the results panel or the copilot view
  through flag names, variant values, experiment text or model output.

Out of scope: vulnerabilities in Flagsmith itself (report those to
[Flagsmith](https://github.com/Flagsmith/flagsmith/security)), and the
fixed passwords and secrets in the self-host Compose file, which is meant
for local evaluation only and says so in
[docs/self-hosting.md](docs/self-hosting.md).
