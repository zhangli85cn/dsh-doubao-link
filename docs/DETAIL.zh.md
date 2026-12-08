# 豆包接入（provider）

`dsh-doubao-link` 是豆包的 **DSH LLM provider**：通过 `ctx.llm.registerAdapter()` 注册
`doubao` provider，让豆包模型出现在 DSH 主模型选择器。这与把豆包接成 ACP 子代理的
`dsh-doubao-acp` 是两条不同路线。

## 当前状态（2026-12-08）

- **模型目录：已可用。** `listModels()` / `resolveModel()` 读取
  `doubao model list --json`，CLI 不可用时回落内置清单；思考档位取自每个模型的
  `efforts` / `default_effort`。
- **流式：已实现。** `stream()` 维护一个 `doubao acp serve` 会话池，把
  `session/update` 翻成 DSH 的 `StreamChunk`：`agent_message_chunk` → `text-delta`，
  `agent_thought_chunk` → `reasoning-delta`，`stopReason` → `stop` / `max-tokens` /
  `aborted`；空回复报 `EMPTY_RESPONSE`。
- **工具语义：默认不等于 AGY/WorkBuddy，开桥后向普通模型靠拢。** 不开桥时豆包的工具
  由它自己执行，ACP 不产出 host-executed tool-call，工具活动只压成一行
  `【豆包工具】…`。开 `toolBridge` 后，主回合挂一个名为 `dsh` 的 stdio MCP server，
  `read/grep/glob/bash/write/edit` 回到 `ctx.tools.execute`，审批、沙箱重新生效；
  执行过程用 `appendPluginRecord` 写两条 ignorable 记录，浏览器渲染成 `doubao-tool` 卡片；
  桥来源的 `tool_call` 不再额外打印 `【豆包工具】` 文本行（真机验证见 LESSONS #51）。
  详见 `USAGE.zh.md` 4.5。

## 前置条件

1. 已安装并登录豆包 CLI（`doubao auth status`）。
2. DSH 0.2.2-rc.5，且 `llm` 服务已挂载。

## 配置

| 字段 | 默认 | 说明 |
|---|---|---|
| `command` | `doubao` | 豆包可执行文件；内置 PATH 兜底 |
| `args` | `["acp","serve"]` | 启动参数 |
| `catalogTimeoutMs` | `45000` | `doubao model list --json` 超时（要盖过冷启动可能空转的 25 秒） |
| `workspaceRoot` | `""` | 空串跟随会话 cwd，再退回进程 cwd |
| `permissionPolicy` | `allow-all` | 豆包内置工具的许可：`allow-all`（默认，写文件/跑命令不经 DSH 审批）/ `auto-read` / `reject` |
| `toolBridge` | `false` | 反向 MCP 桥：主回合挂 `dsh` stdio MCP server，把白名单工具交回宿主执行 |
| `toolBridgeAllowlist` | `['read','grep','glob','bash','write','edit']` | 桥放行的宿主工具名（精确匹配） |
| `prefetchModels` | `true` | 启动时预读一次模型目录，用户第一次打开选择器不用等 `doubao model list` |
| `warmStart` | `true` | 选模型（`resolveModel`）时后台预热一条 ACP 通道；单测里必须置 `false`，否则会真起豆包进程 |
| `contextWindow` | `0` | 声明给宿主的上下文窗口（tokens）；0 = 不声明，走宿主默认阈值 |
| `showToolActivity` | `true` | 是否把工具活动压成一行文本说明 |
| `showUsagePill` | `true` | 输入框下方的豆包用量行（浏览器侧） |
| `creditPerKToken` | `0` | 每 1K tokens 折算多少积分；0 = 不折算（显示「积分未提供」） |
| `idleTimeoutMs` | `600000` | 常驻会话空闲回收 |
| `maxSessions` | `4` | 常驻会话上限（只淘汰空闲的） |
| `turnTimeoutMs` | `600000` | 单回合上限 |
| `cancelGraceMs` | `5000` | 取消后等豆包收尾的宽限 |

## 已知限制

- **图片不是原生收图**：ACP 的 `session/prompt` 拒收 `image` 块（`-32602 Unsupported prompt content: image`）。
  插件声明 `inputModalities: ['text','image']` 只为让指令框放行附件，随后把附件复制到
  `<cwd>/.doubao-attachments/` 并提示模型用 `Read` 打开。多一次工具往返，延迟比纯文本高（LESSONS #52）。
- **默认不开桥时 DSH 工具不会被执行**：豆包用自己的内置工具；`GenerateOptions.tools` 只是声明。
  开 `toolBridge` 后白名单工具回到 `ctx.tools.execute`（详见 `USAGE.zh.md` 4.5）；内置 `Read` 仍不触发许可，挡不住。
- **没有 usage / 积分**：豆包 ACP 不报 token，CLI 也没有积分或余额接口（LESSONS #38/#39/#47）。
  适配器不发 `usage` 块；浏览器侧的用量行只给字符启发式估算 + 宿主上下文估算 + 真实耗时，
  积分显示「未提供」，除非配置 `creditPerKToken` 显式折算（界面标「估」）。
- **速度**：首字 4–7 秒来自豆包后端（原始 ACP 实测），本插件不做缓冲或二次请求；图片再叠加一次 `Read` 往返（LESSONS #54）。
- **`contextWindow` 默认未声明**：豆包目录不给窗口字段，只认显式配置（`0` = 不声明）。
- **设置页「一键发现模型」不生效**：未实现 `registerConfigurableProviders`；主选择器不受影响。
- **同一会话不能并发**：第二路请求会得到 `-32901 session_busy`，由适配器串行化。
- **插件重载会否杀掉在途回合**：未实测。
- 仅在 Linux + 豆包 2.39.2 上核实过；macOS / Windows 未验证。
