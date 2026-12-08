# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-08

First public release.

### Added

- Main-model provider registration (`ctx.llm.registerAdapter(['doubao'])`) so
  locally signed-in Doubao CLI models appear in the DSH model picker.
- Live model catalog from `doubao model list --json`, with a 45 s read timeout
  and a built-in 8-model fallback snapshot cached for 30 s. A single catalog
  read serves `resolveModel` for every model, instead of one `doubao model list`
  process per model.
- Per-model reasoning effort options mapped from the CLI catalog, with model
  switching handled through a new ACP session.
- Streaming over a pooled `doubao acp serve` session: text and reasoning
  deltas, `stop` / `max-tokens` / `aborted` / `error` finish reasons,
  `EMPTY_RESPONSE` for empty replies, and cancellation via `session/cancel`.
- Optional warm start: selecting a model pre-spawns one ACP channel so the
  first message does not pay the cold-start cost.
- Image attachments: pasted or dropped images are materialized into
  `.doubao-attachments/` and handed to Doubao's own `Read` tool, because ACP
  prompts reject `image` blocks.
- Optional reverse MCP bridge (default off) that hands `read` / `grep` / `glob` /
  `bash` / `write` / `edit` back to the DSH host, so host approvals, sandboxing
  and tool cards apply. Tool-call activity from the bridge is rendered as
  `doubao-tool` cards instead of duplicated text lines.
- Composer usage pill under the input box: estimated output/context tokens,
  real wall-clock time, and an explicit "credits not provided" note.
- Cancellation-safe turn timeouts, per-model session pooling with idle
  reclamation, and structured stderr diagnostics for catalog / pool / stream /
  bridge paths.

### Known limitations

- Doubao does not report token usage or credit balances over the CLI, so the
  usage pill is a character-based estimate and credits are shown as
  "not provided".
- Verified on Linux. macOS and Windows are supported in code but not yet
  covered by the release test matrix.
- Doubao's CLI output and ACP behaviour are not a public contract; a CLI
  upgrade may require a plugin update.

[Unreleased]: https://github.com/zhangli85cn/dsh-doubao-link/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/zhangli85cn/dsh-doubao-link/releases/tag/v0.1.0
