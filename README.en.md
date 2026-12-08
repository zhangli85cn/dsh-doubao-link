# dsh-doubao-link

Use the locally signed-in Doubao CLI as a **main-model provider** for
[DeepSeek Harness](https://github.com/deepseek-ai/dsh). The plugin registers an
LLM adapter (`ctx.llm.registerAdapter(['doubao'])`), so Doubao models show up in
DSH's model picker next to every other provider.

This is a different route from `dsh-doubao-acp` (an ACP **subagent** backend).
The two can be installed side by side and do not overwrite each other.

## What it looks like

The **Doubao** group in the model picker, with the catalog read live from
`doubao model list --json`:

![Doubao group in the model picker](docs/assets/dsh-doubao-link-model-picker.png)

Tool cards, an image attachment, and the usage pill under the composer:

![Tool cards and usage pill](docs/assets/dsh-doubao-link-tool-cards.png)

## Requirements

- Node.js >= 22
- DeepSeek Harness `>= 0.2.2-rc.5 < 0.3.0`
- The Doubao CLI installed and signed in (`doubao auth status` should succeed)

The plugin does not implement its own login flow. It reuses the CLI session you
already have, so there is no browser sign-in, no cookie export, and no
platform-specific credential storage.

## Install

```bash
# published package
dsh plugin --profile web add dsh-doubao-link

# or from a local checkout
dsh plugin --profile web add link:$(pwd)
```

Restart DSH (plugins load at startup) and hard-refresh the browser tab
(`Ctrl+Shift+R`). The provider appears as **Doubao** with the model list read
from the CLI.

## What you get

- **Live model catalog**: `doubao model list --json` is read once per catalog
  refresh (45 s timeout) and serves every model lookup. If the CLI cannot be
  reached, the plugin falls back to an 8-model snapshot cached for 30 s and
  prints `[catalog] 回落静态清单（原因）` on stderr instead of silently shrinking
  the list.
- **Per-model reasoning effort**: effort options come from each model's
  `efforts` / `default_effort` fields.
- **Streaming over a pooled ACP session**: a persistent `doubao acp serve`
  process per (session, model, effort) channel; text and reasoning deltas,
  `stop` / `max-tokens` / `aborted` / `error` finish reasons, `EMPTY_RESPONSE`
  for empty replies, and cancellation through `session/cancel`.
- **Warm start**: selecting a model pre-spawns one channel in the background, so
  the first message does not pay the cold-start cost.
- **Image attachments**: drop or paste an image and the plugin materializes it
  under `.doubao-attachments/` in the session working directory, then asks
  Doubao to open it with its own file-reading tool. ACP prompts reject `image`
  blocks, so this indirection is required.
- **Reverse MCP bridge** (off by default): when enabled, `read` / `grep` /
  `glob` / `bash` / `write` / `edit` execute **on the DSH host**, so host
  approvals, the sandbox, and tool cards apply. Bridge activity renders as
  `doubao-tool` cards rather than duplicated text lines.
- **Composer usage pill**: estimated output and context tokens, real wall-clock
  turn time, and an explicit "credits not provided" note.

## Permissions — read this before enabling

The default `permissionPolicy` is `allow-all`: Doubao's own Bash / Read / Write
tools run **without passing through DSH's approval layer**. That is convenient
for a personal machine and risky for shared or production workspaces.

```bash
# conservative: read-only tools allowed, writes and commands rejected
DSH_DOUBAO_LINK_PERMISSION_POLICY=auto-read dsh web

# everything rejected: plain-text answers only
DSH_DOUBAO_LINK_PERMISSION_POLICY=reject dsh web
```

For a tighter setup, keep `auto-read` and turn on the reverse bridge, which
routes write/execute calls back to the host where you can approve or deny them.

## Configuration

Configuration is read from the plugin config (or the matching environment
variables at startup).

| Key | Env var | Default | Meaning |
|---|---|---|---|
| `command` | `DSH_DOUBAO_LINK_BIN` | `doubao` | CLI executable |
| `catalogTimeoutMs` | `DSH_DOUBAO_LINK_CATALOG_TIMEOUT_MS` | `45000` | Catalog read timeout; must exceed the 25 s cold-start registration window |
| `permissionPolicy` | `DSH_DOUBAO_LINK_PERMISSION_POLICY` | `allow-all` | `allow-all` / `auto-read` / `reject` |
| `toolBridge` | `DSH_DOUBAO_LINK_TOOL_BRIDGE=1` | `false` | Route listed tools back to the DSH host |
| `toolBridgeAllowlist` | `DSH_DOUBAO_LINK_TOOL_BRIDGE_TOOLS` | `read,grep,glob,bash,write,edit` | Tools exposed by the bridge |
| `contextWindow` | `DSH_DOUBAO_LINK_CONTEXT_WINDOW` | `0` | Declared context window; `0` = do not declare |
| `showToolActivity` | `DSH_DOUBAO_LINK_SHOW_TOOLS=0` | `true` | Collapse Doubao tool activity into one text line |
| `showUsagePill` | `DSH_DOUBAO_LINK_USAGE_PILL=0` | `true` | Composer usage pill |
| `creditPerKToken` | `DSH_DOUBAO_LINK_CREDIT_PER_KTOKEN` | `0` | Estimated credits per 1K tokens; `0` = "not provided" |

Advanced timing keys (`idleTimeoutMs`, `maxSessions`, `turnTimeoutMs`,
`cancelGraceMs`, `prefetchModels`) are documented in
[`docs/DETAIL.md`](docs/DETAIL.md).

`DSH_DOUBAO_LINK_DEBUG=1` turns on structured `[catalog]` / `[pool]` / `[stream]` /
`[bridge]` / `[cards]` stderr diagnostics.

## Known limitations

- Doubao's CLI does not report token usage or credit balances, so the usage pill
  is a character heuristic (CJK 1 char ~ 1 token, other text 4 chars ~ 1 token)
  and credits are always shown as "not provided".
- Verified on Linux. macOS and Windows paths are handled in code but are not yet
  part of the release test matrix.
- `doubao model list --json` and ACP behaviour are not a public contract; a CLI
  upgrade may require a plugin update. The failure mode is visible: the catalog
  falls back to 8 models and logs the reason.

## Development

```bash
npm test        # 73 tests: catalog, adapter, streaming, usage pill, bridge,
                # tool cards, images, session pool, attachment injection, config
npm run check   # syntax check for 11 source files
```

Tests use a fake ACP server (`test/fixtures/fake-acp.mjs`); they do not touch
the real Doubao CLI, spend credits, or use the network.

More documentation:

- [`docs/USAGE.zh.md`](docs/USAGE.zh.md) — usage, permissions, operations (Chinese)
- [`docs/DETAIL.md`](docs/DETAIL.md) — fields, limits, config (English)
- [`docs/DETAIL.zh.md`](docs/DETAIL.zh.md) — fields, limits, config (Chinese)
- [`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md) — symptom-first troubleshooting

Development notes (`docs/STATUS.md`, `docs/LESSONS.md`, `docs/SESSION-*.md`,
`HANDOFF.md`) live in the repository and are intentionally not shipped in the
npm package.

## License

MIT — see [LICENSE](LICENSE).
