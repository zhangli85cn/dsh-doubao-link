# Doubao link

`dsh-doubao-link` is a **Doubao LLM provider** for DeepSeek Harness: it registers the
`doubao` provider through `ctx.llm.registerAdapter()`, so Doubao's models can appear in
DSH's main model selector. This is a different route from `dsh-doubao-acp`, which wires
Doubao in as an ACP subagent.

## Current state (2026-12-08)

- **Model catalog: live.** `listModels()` and `resolveModel()` read
  `doubao model list --json` and fall back to a built-in list when the CLI is
  unavailable. Thinking efforts come from each model's `efforts` / `default_effort`.
- **Streaming: implemented.** `stream()` keeps a pool of `doubao acp serve` sessions and
  translates `session/update` into DSH `StreamChunk`s: `agent_message_chunk` →
  `text-delta`, `agent_thought_chunk` → `reasoning-delta`, `stopReason` →
  `stop` / `max-tokens` / `aborted`. An empty completion is reported as
  `EMPTY_RESPONSE`, never as a silent success.
- **Tool semantics: not AGY-equivalent by default; the reverse bridge closes most of the gap.**
  Probe A showed Doubao executes its own tools inside its runtime; ACP never hands a tool call
  back to the host. This adapter therefore never emits `tool-call` blocks (that would
  double-execute a Bash/Write the model already ran), and only answers
  `session/request_permission`. With `toolBridge: true` the main turn additionally gets a
  `dsh` stdio MCP server, so `read/grep/glob/bash/write/edit` run through
  `ctx.tools.execute` (approval, sandbox, tool cards). Bridge-origin calls render as cards
  only — no extra `【豆包工具】` text line (verified on a real host, LESSONS #51). The bridge
  is **off by default**; see `USAGE.zh.md` 4.5.

## Requirements

1. Doubao CLI installed and signed in (`doubao auth status`).
2. DSH 0.2.2-rc.5 with the `llm` service mounted.

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `command` | `doubao` | Doubao executable; PATH fallback is built in |
| `args` | `["acp","serve"]` | Startup arguments |
| `catalogTimeoutMs` | `45000` | Timeout for `doubao model list --json` (must outlast the ~25s cold-start stall) |
| `workspaceRoot` | `""` | Empty means: follow session cwd, then process cwd |
| `permissionPolicy` | `allow-all` | Permission policy for Doubao's own tools (`allow-all` bypasses the DSH approval layer, `auto-read` is the conservative mode) |
| `toolBridge` | `false` | Reverse MCP bridge: expose the allowlisted host tools to Doubao on the main turn |
| `toolBridgeAllowlist` | `['read','grep','glob','bash','write','edit']` | Host tools exposed by the bridge (exact names) |
| `warmStart` | `true` | Warm one ACP connection in the background when a model is resolved; must be `false` in tests |
| `contextWindow` | `0` | Declared context window in tokens; `0` = not declared |
| `showToolActivity` | `true` | Render tool activity as one-line text notes |
| `showUsagePill` | `true` | Composer-dock usage pill (client side) |
| `creditPerKToken` | `0` | Optional credits-per-1K-tokens estimate; `0` shows "not provided" |
| `idleTimeoutMs` / `maxSessions` | `600000` / `4` | Idle reaping and resident-session cap |
| `turnTimeoutMs` / `cancelGraceMs` | `600000` / `5000` | Per-turn cap and post-cancel grace |

## Known limitations

- **Images are not native.** `session/prompt` rejects `image` blocks (`-32602 Unsupported prompt
  content: image`). The adapter declares `inputModalities: ['text','image']` only to unlock the
  composer; attachments are copied to `<cwd>/.doubao-attachments/` and the model is told to `Read`
  them. One extra tool round-trip per image (LESSONS #52).
- **Without the bridge, DSH tools are not executed.** Doubao uses its own tools;
  `GenerateOptions.tools` is declaration-only. With `toolBridge` the allowlisted tools run
  through `ctx.tools.execute`. Doubao's built-in `Read` never asks for permission, so it can
  still bypass the bridge.
- **No usage.** Doubao's ACP never reports token counts, so no `usage` chunk is emitted; the
  composer pill is a heuristic estimate plus the host's context projection.
- **`contextWindow` is undeclared by default.** Set it explicitly if you need accurate
  compaction thresholds.
- **"Discover models" in settings does not work for Doubao**: `registerConfigurableProviders`
  is not implemented. The main model selector is unaffected.
- **One prompt per session.** A second concurrent prompt gets `-32901 session_busy`; the
  adapter serializes instead.
- **Plugin reload vs in-flight turns**: not verified.
- Only verified on Linux with Doubao 2.39.2; macOS / Windows untested.
