# 交接：新项目「把豆包做成 DSH 主模型 provider 插件」

> 2026-12-08 交接。目标是在**新项目**里复刻 `dsh-agy-link` / `dsh-connect-workbuddy`
> 的工作方式，让豆包模型出现在 DSH 主模型选择器，而不是继续走
> `dsh-doubao-acp` 的 ACP 子代理路线。本文刻意写全上下文，接手人不需要读旧会话。

## 0. 一句话

AGY 和 WorkBuddy 不是"ACP 子代理"，而是 **`ctx.llm.registerAdapter()` 的 LLM provider 插件**：
它们自己实现 DSH 的 `LlmAdapter`，把上游 CLI/App 的输出翻译成 DSH 的 `StreamChunk`，
自己管凭据、账号池、模型目录、UI 和 HTTP 路由。豆包要做成同款，需要**另起一个 provider
插件**，只复用旧项目的协议事实与工具函数，不能把旧 patch 改几行了事。

---

## 1. 先读什么（按顺序）

| 顺序 | 文件 | 为什么 |
|---|---|---|
| 1 | 本文件 | 目标与边界 |
| 2 | `/home/lee/share/doubao-acp/docs/LESSONS.md` | 33 条豆包 ACP/协议/沙箱实测结论，尤其 #1/#2/#3/#4b/#6/#7/#29/#30 |
| 3 | `/home/lee/share/doubao-acp/docs/ROADMAP.md` | 反向 MCP 的阻塞点与 Skill 注入结论 |
| 4 | `dsh-doc` skill 的 `references/plugin-development.md` / `host-plugin.md` / `practices.md` / `ui-plugin.md` | 插件开发规范 |
| 5 | `/home/lee/.npm-global/lib/node_modules/@deepseek-ai/dsh/docs/subsystems/llm-streaming.md` | `StreamChunk` / `LlmAdapter` / 模型发现契约 |
| 6 | `/home/lee/.npm-global/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-llm/src/index.ts` 第 223–318 行 | `LlmAdapter` 抽象类的真实方法签名 |
| 7 | `dsh-agy-link` 与 `dsh-connect-workbuddy` 安装包（路径见第 2 节） | 两个可参照的成品 |

**只要用、不想读实现**：直接看 `docs/USAGE.zh.md`（安装 / UI / 权限档位 / 故障速查 / 回滚），
再看 `docs/SESSION-2026-12-08.md`（本次会话结论与证据）。

查证顺序：**官方文档 → LESSONS → TROUBLESHOOTING → 源码 → 实测**。只认实测证据，
贴命令与原始输出；实验在 `/tmp` 副本里做，别直接改工作区。

---

## 2. 已核实的参照物（2026-12-08，路径可直接打开）

| 项目 | 路径 | 版本 | 关键点 |
|---|---|---|---|
| AGY provider | `/home/lee/.dsh/profiles/web/node_modules/dsh-agy-link/` | 0.6.141 | `dist/index.js` 尾部 `e.llm.registerAdapter(['antigravity'], adapter)` |
| AGY 架构 | `.../dsh-agy-link/docs/ARCHITECTURE.md` | — | modular monolith，分层 + 体量门禁 |
| AGY 配置 | `.../dsh-agy-link/docs/CONFIGURATION.md` | — | `transport: acp` 默认，持久化 `agy acp` 会话池，`cli` 回退 |
| AGY 反向 MCP | `.../dsh-agy-link/dist/bridge.mjs` | — | 零依赖 stdio MCP server，把 `tools/list`/`tools/call` 转发给宿主 loopback（Bearer + 会话/步骤路由头） |
| WorkBuddy provider | `/home/lee/.dsh/profiles/web/node_modules/dsh-connect-workbuddy/` | 5.38.5 | `lib/index.js` 尾部 `registerAdapter` + `registerConfigurableProviders` + `registerModelDiscovery` |
| WorkBuddy 工作原理 | `.../dsh-connect-workbuddy/docs/ROUTE-B-SESSION-ID.md` | — | 本机 loopback HTTP shim + pi-ai `createClient`，`GenerateOptions.sessionId` 派生亲和键 |
| 旧豆包子代理插件 | `/home/lee/share/doubao-acp/plugin/` | 0.1.0 | 复用其 `host/models.mjs`、`shared/bin-dirs.mjs`、握手逻辑 |
| DSH 运行 | `/home/lee/.npm-global/lib/node_modules/@deepseek-ai/dsh/` | 0.2.2-rc.5 | web profile，GUI `http://127.0.0.1:3080` |
| `dsh-acp-resume` | `/home/lee/.dsh/profiles/web/node_modules/dsh-acp-resume/` | 1.4.0 | 仍不带 `clientInfo`，所以旧插件仍需 bridge |

两个 provider 的 `cordis.patch.yml` 都只有一条 `insert`，**不覆盖 `subagent-acp-resume`**：

```yaml
- insert:
    - id: agy-link
      name: 'dsh-agy-link'
      config: ...
```

```yaml
- insert:
    - id: dsh-connect-workbuddy
      name: dsh-connect-workbuddy
```

---

## 3. AGY / WorkBuddy 到底怎么工作

### AGY

- 模型出现在 DSH **主模型选择器**，provider 名 `antigravity`。
- 内部默认跑持久化 `agy acp` stdio JSON-RPC 会话池（每账号、每会话一个进程），
  失败自动回退一次性 `agy -p`；ACP 是**插件自选的传输**，与 `dsh-acp-resume` 无关。
- 插件自己管：多账号池与 5h/7d/Argon 配额、浏览器 OAuth 登录、模型目录、
  `agy_image` / `agy_tool` / ask tool、hook `/a*` 斜杠命令、后台唤醒。
- 反向 MCP 桥是它自己的：注册一个 stdio MCP server 到 agy 的 MCP registry，
  通过带 Bearer 的 loopback HTTP 把工具调用送到 DSH 活跃步骤（可用 `mcpConfigScope: acp`
  直接挂到每个 ACP 会话）。

### WorkBuddy

- 模型出现在 DSH **主模型选择器**，两个 provider：`workbuddy` 与 `workbuddy-global`。
- **完全不用 ACP**。宿主通过 `dsh-llm-pi-ai` 调本机 loopback HTTP shim；shim 拿 WorkBuddy
  桌面 App 的登录凭据转发到上游 HTTP API。
- 插件自己管：动态模型目录、积分倍率/活动徽标、账号池换号、签到、只读积分、
  生图/生视频工具、联网搜索、`codebuddy_ask` 工具 + `/codebuddy` 指令（CLI 当工具，不是 provider）。
- 依赖非官方接口，README 明示账号风险。

### 共同套路

1. 自己实现 `LlmAdapter`，用 `ctx.llm.registerAdapter([provider], adapter)` 注册；
2. 自己实现 `listModels` / `resolveModel` / `stream`，把上游输出翻成 DSH 的 `StreamChunk`；
3. 自己管凭据、连接、账号池、错误分类、usage、模型目录与设置页 UI；
4. patch 只 `insert` 自己那一行，不劫持别的插件；
5. 运行时资源走 Host HTTP 路由 + Client slot，显示元数据走 `locale/*.json` + `icon`。

---

## 4. DSH 的 provider 契约（照这个实现）

`LlmAdapter` 抽象类的真实签名（`/home/lee/.npm-global/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-llm/src/index.ts:223-318`）：

```ts
abstract class LlmAdapter {
  providerInfo(provider: string): LlmProviderInfo
  providerRetryPolicy(provider: string): ResolvedRetryPolicy | undefined
  imageRequestPricing(provider, model): LlmImageRequestPricing | undefined
  imageRequestTarget(provider, model, image): ImageRequestTarget
  listModels(provider): Promise<readonly LlmModelInfo[]>
  resolveModel(provider, model, signal?): Promise<LlmResolvedModelInfo>
  prepareCall(provider, model, signal?): Promise<PreparedAdapterCall>
  abstract stream(options: GenerateOptions): AsyncIterable<StreamChunk>
}
```

**必须遵守**（`docs/subsystems/llm-streaming.md` 第 294–307 行）：

- `usage` 必须在 `finish` 之前，`finish` 之后不得再有任何 chunk；
- 工具调用的 `arguments` 全程保持原始 JSON 字符串，增量走 `argumentsDelta`；
- 一次 adapter 调用 = 一次 provider 尝试，adapter 内部不许重试；
- 空回复按 `EMPTY_RESPONSE` 报错，不能静默成功；
- 超时、上下文溢出等按 provider-neutral 的 `LlmFailure.code` 分类，调用方按 code 路由；
- `stream()` 必须尊重 `options.signal`；
- 成功时 `finish` 可带 `replayState`（adapter 私有、lossless-JSON）。
- GUI 选择要求 `listModels` 非空（基础实现返回空，导致 GUI 没有模型可选）。
- `resolveModel` 负责精确模型的 contextWindow、reasoning efforts、默认 effort。

`GenerateOptions` 含 `provider` / `model` / `messages` / `system?` / `tools?` / `toolHistory?`
/ `temperature?` / `maxTokens?` / `stop?` / `signal?` / `sessionId?` / `reasoningEffort?` /
`purpose?`。模型可见的一切必须能从会话日志重建（loop 传入的请求是深冻结的）。

---

## 5. 豆包已知事实（从旧项目继承，别重新踩）

1. **握手**：豆包校验整个 `Implementation`，`name` 和 `version` 都必须是字符串，
   `name` 不能全空白，`version` 可为空串；缺字段直接 `-32602`（LESSONS #1）。
   provider adapter 在自己的 `initialize` 里直接带 `clientInfo` 即可，不再需要独立 bridge。
2. **模型目录**：`doubao model list --json` 给结构化结果（`id` / `name` / `is_default` /
   `efforts` / `default_effort`），stdout 会混 `[cli-chat]` 日志行；旧 CLI 不支持 `--json` 才
   回退文本。可用旧代码：`/home/lee/share/doubao-acp/plugin/host/models.mjs`。
3. **非法模型名**让 `session/new` 直接失败（`-32602`），模型选择器只能给有效选项。
4. **换模型必须换强度档位**：`configOptions` 的 `model` / `effort` 都是 `select`，
   切模型后 `effort.options` 整体换掉。豆包支持按显示名或 id 指定模型。
5. **工具元数据粗**：豆包 ACP 上报的 `title` 恒为「继续处理任务」、`toolKind` 恒为 `read`，
   执行正常，只是卡片文字笼统。
6. **反向 MCP 阻塞**：`session/new` 的 `mcpServers` 非空时报 `HELPER_UNAVAILABLE`
   （`~/.local/share/doubao_cli/app/current/doubao_mcp_helper` 存在但跑不起来），
   且 `dsh-acp-resume` 写死 `mcpServers: []`。
7. **本地 Skill 不加载**：官方文档列了扫描目录，2.39.2 实测本地目录不生效
   （`dir_count=4 result_dir_count=1`、`raw_additional_dirs=0`）。
8. **不要嵌套跑 `doubao -p`**：在豆包 ACP 会话内部跑会继承会话环境变量挂死；
   外部跑或 `env -i` 清掉 `MCP_*` / `DOUBAO_OFFICE_*`。
9. **环境**：本机 `doubao` 在 `~/.npm-global/bin/doubao`，宿主 PATH 被清洗过，
   启动子进程要补 PATH 兜底（旧代码 `plugin/shared/bin-dirs.mjs`）。
   HOME 只读时豆包报 `[RuntimeLock] file_error=-5`，不是豆包故障。
10. **工具卡显示**：豆包工具卡元数据粗是上游限制，不是插件问题。

---

## 6. 必须先做的探针（没通过之前不要写 adapter）

按顺序在 `/tmp` 副本里验证，**只认原始输出**：

### 探针 A — 工具语义（最关键）

起 `doubao acp serve`，手写 JSON-RPC 客户端：

1. `initialize` 带完整 `clientInfo`；
2. `session/new` 带一个简单工具声明（如 `{name:'echo', description:'...', inputSchema:{...}}`）；
3. `session/prompt` 要求模型调用这个工具；
4. 记录所有 `session/update` 事件。

要回答：**豆包会不会产出 host-executed.tool-call 让 DSH 执行，还是它自己在内部工具运行时里执行完只给文本？**
如果是后者，provider adapter 的 `tools` 声明就形同虚设，语义与 AGY/WorkBuddy 不等价。

### 探针 B — 反向 MCP

`session/new` 传一个 stdio MCP server 配置；已知报 `HELPER_UNAVAILABLE`。
确认无解则接受"豆包工具由自己执行"的现实，或把 provider 定位成"豆包自己干完整回合"。

### 探针 C — 会话与取消

`session/cancel` 是否可靠；一个 ACP 会话能否承接多个并发 stream
（主回合 + 标题生成/压缩这类辅助调用）；`loadSession` 的续聊边界与池化策略。

### 探针 D — 传输对比

`doubao -p` 一次性调用能否稳定输出结构化工具调用与 usage；若不能，路线锁定 `acp serve`。

---

## 7. 实现路线（探针 A 通过后）

**推荐：自建 ACP 池的 provider adapter（AGY 同款）**

- 新 bundle，patch 只 `insert` 自己一行，**不要覆盖 `subagent-acp-resume`**；
- host 入口 `ctx.llm.registerAdapter(['doubao'], adapter)` +
  `ctx.llm.registerConfigurableProviders(...)` + `ctx.llm.registerModelDiscovery(...)`；
- adapter 内部维护 `doubao acp serve` 进程池（每会话一个持久化进程），
  `initialize` 直接带 `clientInfo`，`session/new` 带模型 id 与 effort；
- `stream()` 把 `GenerateOptions.messages` 映射成 `session/prompt`，
  把 `session/update` 通知翻成 `text-delta` / `reasoning-delta` / `tool-call-delta` /
  `usage` / `finish`；
- `listModels()` 复用旧 `host/models.mjs` 的 `doubao model list --json` 解析 + 兜底清单；
- `resolveModel()` 用 `efforts` / `default_effort` 构造 `LlmResolvedModelInfo`；
- 模型与强度写 `backendDefaults`，**不要写 `dsh-acp-resume` 的 `model`/`effort`**
  （非 volatile，会导致插件重载 + `disposeAll()` 杀掉全部在途会话）；
- UI：模型卡片 + 设置页，照 DSH 文档用 slot + 主题 token，别在 Client 里
  `require('@deepseek-ai/dsh-client-ui-*')`；
- 显示元数据：`locale/en.json` / `locale/zh.json` 的 `meta.title` / `meta.description`，
  原创或可再分发的 `icon`，`exports` 含 `./locale/*.json` 与 `./icon`。

**不推荐**：
- 用 `doubao -p` 一次性调用：它是完整 agent 回合，输出难无损还原成 DSH 工具调用流；
- 仿 WorkBuddy 的 loopback HTTP shim：豆包没有对应 HTTP API，多一层翻译没收益。

---

## 8. 硬约束与禁忌

- 这是**新项目**：别改 `/home/lee/share/doubao-acp/plugin/` 的任何文件，它当前
  `npm test` 60 例全绿、无需操作；旧插件继续作为子代理路线存在。
- 新插件不要覆盖 `subagent-acp-resume` 行；两个 provider 与一个 ACP 后端可以并存。
- DSH 0.2.2-rc.5；web profile；不要重启 DSH，不要碰 `~/.dsh/profiles/` 的手写 patch，
  除非用户明确要求安装/启用新 bundle。
- 改完 client 代码要浏览器 `Ctrl+Shift+R` 硬刷新。
- 只认实测证据，别靠推理下结论。

---

## 9. 验收清单

1. 新 bundle 安装后 `plugin_manager` 报告 `application: applied`，
   插件页显示预期的标题、描述、图标、详情文档。
2. 主模型选择器出现 `doubao` provider 及模型列表。
3. 用该 provider 跑一轮真实对话：流式输出、思考、工具调用、usage、finish 都符合
   `llm-streaming.md` 的 adapter 契约，工具由 DSH 执行（或明确记录工具由豆包自执行）。
4. 切模型/强度后下一次请求生效，不残留非法组合。
5. 新项目自己的测试全绿，并贴出 `npm test`（或对应命令）与真实请求的原始输出。
6. DSH 页面与日志无 `did not activate` / `failed to import`。
7. 在 `docs/LESSONS.md`（新项目的）记录所有新实测结论，尤其是探针 A/B/C 的结果。

---

## 10. 当前状态与时间线

- 2026-12-08 07:00 旧项目复测：`cd /home/lee/share/doubao-acp/plugin && npm test`
  → `tests 60 / pass 60 / fail 0`（退出码 0）；
  握手桥独立测试（提权，因沙箱 HOME 只读报过 `RuntimeLock file_error=-5`）
  → `agentInfo.name == "doubao"`（退出码 0）。
- 未修改任何代码；旧项目保持可用。
- 本节交接文档写于 2026-12-08 07:24。

---

## 11. 2026-12-08 进展：探针跑完，stream() 已实现（工具语义有明确边界）

> 历史快照（当时桥还没做）。现状见 §14。

### 探针结论（原始报文见 `docs/LESSONS.md` 九、#31–#41）

| 探针 | 结论 |
|---|---|
| A 工具语义 | ❌ 不产出 host-executed tool-call。`session/prompt` 的 `tools` 被静默忽略；豆包用自己的 Bash/Read/Write 执行，宿主只收 `session/request_permission` 与 `tool_call(_update)` |
| B 反向 MCP | ✅ 非空 `mcpServers` 可用（推翻了旧 `HELPER_UNAVAILABLE`）：只支持 stdio、`command` 必须绝对路径、`env` 为 `[{name,value}]`；`tools/call` 回工具原名 |
| C 会话/取消 | `session/cancel` 约 1s 收尾 `cancelled` 且会话可续用；同会话并发 `-32901 session_busy` 不排队；`session/load` 能跨进程恢复但会回放整段历史 |
| D 传输对比 | `-p` 必须重定向 stdin 否则挂住；`stream-json` 有结构化 tool_use/tool_result，但**没有任何 usage** → 路线锁定 `acp serve` |

### 因此 `stream()` 的实际语义

- **流式可用**：文本 / 思考增量、`stop` / `max-tokens` / `aborted` / `error`、空回复 `EMPTY_RESPONSE`。
- **不产出 `tool-call`**：豆包工具已自执行，再交给 DSH 会二次执行。
  工具活动压成一行 `【豆包工具】标题（kind）：detail`（`showToolActivity` 可关）。
- **宿主的角色是许可**：`permissionPolicy` 现默认 `allow-all`（用户 2026-12-08 决策；`auto-read` 仍是保守档，可用 `DSH_DOUBAO_LINK_PERMISSION_POLICY=auto-read` 切回）。
- **与 AGY/WorkBuddy 不等价**，差的就是反向 MCP 桥（探针 B 已证明可行，未实现，见 ROADMAP 六）。

### 实现落点

```
src/doubao/acp.mjs       ndjson JSON-RPC 通道（握手/请求/通知/许可回复/优雅关闭）
src/doubao/pool.mjs      doubao acp serve 会话池（互斥、LRU、idle 回收、disposeAll）
src/doubao/render.mjs    Message[] → prompt 文本（转录 / 增量）
src/doubao/stream.mjs    GenerateOptions → session/prompt，update → StreamChunk，许可策略，取消
src/adapter.js           装配：目录 + 池 + stream，配置默认值与池重建
src/index.js             配置 schema、ctx.sessions 取 cwd、dispose
test/fixtures/fake-acp.mjs  假 ACP server（可回放文本/思考/工具/许可/空回复/max_tokens/取消/错误）
test/stream.test.mjs     12 例端到端（真起子进程，断言 chunk 序列与许可结果）
```

### 校验

```
cd /home/lee/share/doubao-link && npm test     → tests 29 / pass 29 / fail 0
cd /home/lee/share/doubao-link && npm run check→ 退出码 0（8 个文件 node --check）
cd /home/lee/share/doubao-acp/plugin && npm test→ tests 60 / pass 60 / fail 0（旧项目未改一行）
```

真机一轮（`/tmp/doubao-link-probes/real-stream.mjs`）原始 chunk：

```json
{"atMs":3192,"type":"block-start","index":0,"blockType":"text"}
{"atMs":3192,"type":"text-delta","index":0,"text":"1"}
{"atMs":3264,"type":"text-delta","index":0,"text":"+1等于2。"}
{"atMs":5339,"type":"block-end","index":0,"block":{"type":"text","text":"1+1等于2。"}}
{"atMs":5339,"type":"finish","reason":{"kind":"stop"}}
```

### 还没做的（如实）

- 反向 MCP 桥（ROADMAP 六）：库里的 `session/new` 仍是 `mcpServers: []`，只留了注释位。
- 未安装、未启用、未碰 `~/.dsh/profiles/`，未重启 DSH —— 按本轮约束，验收清单 1/2/6 尚未在真 GUI 上验证。
- `usage` 永久缺失（豆包不报），`contextWindow` 未声明。

---

## 12. 2026-12-08 第 1 步：已装进 web profile，真宿主跑通；GUI 选择器未目视验证

### 安装（可回滚）

```
备份：/home/lee/share/doubao-link/.backup/profile-web-20261208-082607
      （package.json / cordis.patch.yml / cordis.yml / pnpm-lock.yaml / pnpm-workspace.yaml）
安装：dsh plugin --profile web add link:/home/lee/share/doubao-link
       → dependencies + dsh.profile.bundles 各多一行 dsh-doubao-link
合成：dsh --profile web --dump-config | grep -n dsh-doubao-link → 命中，config 为 patch 里的四个 key
回滚：把备份文件覆盖回 /home/lee/.dsh/profiles/web/ 后重启 dsh web 即可
```

### 装的过程中真踩到的两个坑（已修，详见 LESSONS #42/#43）

1. **`adapter.providerRetryPolicy is not a function`** → 整条 provider 不激活。
   宿主在 `registerAdapter()` 里就调它，不是可选方法。已补 8 个方法 + 形状测试。
2. **`@deepseek-ai/schemastery` 解析不到**（link: 不解析 peer）。
   已放进 `dependencies` 并在插件目录 `npm install`。

### 真宿主验收（不开 GUI 的等价路径）

本机没有浏览器自动化（BUA 未初始化、桌面 GUI 不支持），改用隔离 profile：

```
DSH_HOME=/tmp/dsh-verify dsh plugin --profile verify add link:/home/lee/share/doubao-link
DSH_HOME=/tmp/dsh-verify dsh --profile verify --patch /tmp/dsh-verify/model.patch.yml "用一句话回答：1+1等于几"
  → stdout: 1+1等于2。

DSH_HOME=/tmp/dsh-verify dsh --profile verify --patch /tmp/dsh-verify/model.patch.yml "读取当前目录的 package.json，只回答 name 字段的值"
  → stdout:
    【豆包工具】正在读取 package.json（read）
    dsh-doubao-link
  → stderr:
    [pool] 新建 ACP 会话 fe061de9-…（doubao 2.39.2）   ← 主回合
    [pool] 新建 ACP 会话 e9ae0418-…（doubao 2.39.2）   ← 辅助调用（独立会话）
```

这说明会话 cwd、`resolveModel`、`stream`、工具许可、独立辅助会话、进程回收都在真宿主里工作；
跑完 `ps -eo args | grep "acp serve"` 无残留。

### 通过宿主 API 确认 provider 已注册

```
POST /api/llm/listProviders
→ {"ok":true,"value":[{"id":"antigravity"...},{"id":"doubao","name":"Doubao"},...]}
```

### 仍未验证 / 待人工看一眼

- ~~GUI 模型选择器~~ **已人工确认（2026-12-08）**：选择器里有 `Doubao`，且模型列表非空。
- **插件重载不杀在途回合**：未做（重载需要 GUI 或改 profile 触发重启，且会打断当前验证）。
- **`llm/discoverModels` 不可用**：需要 `registerConfigurableProviders`，本插件没实现，
  所以「设置 → 模型」里的自动发现对它不生效（不影响主选择器）。

### 运维备注

- 本项目的 `dsh web` 现在由 `/home/lee/share/launcher.sh` 管：选项 3 停旧实例并在
  `restaurant-ai-studio` 后台起新实例，日志固定 `~/share/logs/dsh-web.log`（上次轮转成 `.prev`），
  选项 7 停止、选项 8 跟随日志。旧说法「前台起一个」不准确，以脚本为准。

---

## 13. 2026-12-08 收官：默认 `allow-all`、两个打磨项、文档入口

> 历史快照（当时桥还没做）。现状见 §14。

本会话最终状态（详细证据见 `docs/SESSION-2026-12-08.md`）：

- **模型选择器已确认**：用户人工看到 `Doubao` 与模型列表；模型 `person-deepseek-v4-1-flash-261017` 三处（真机 / headless / web）都跑过。
- **默认权限档切到 `allow-all`**（用户决策）：豆包可以自己写文件、跑命令，不再经过 DSH 审批层；
  启动时 stderr 会打印一行警告。真机写文件证据见 `LESSONS.md` #46。
  想收窄：`DSH_DOUBAO_LINK_PERMISSION_POLICY=auto-read`（或 `reject`），重启生效。
- **两个打磨项已生效**（重启后加载）：
  1. 工具说明按文案去重（同类动作只显示一行；不同文件/命令仍各显示一行）；
  2. 上下文压缩后沿用会话，只发新增（`lastKnownIndex`），不再重灌整段。
- **校验**：`npm test` 32/32、`npm run check` 0、旧项目 60/60。
- **新增文档**：`docs/USAGE.zh.md`（使用说明）、`docs/SESSION-2026-12-08.md`（会话成果）。
- **仍未做**：反向 MCP 桥（估 1–2 天）、重载不杀在途回合的验证、`contextWindow` 声明。

---

## 14. 2026-12-08 11:40 之后：反向 MCP 桥落地（本文 §11–§13 的遗留已部分关闭）

> **新会话请直接读 `docs/STATUS.md`**（现状与待办唯一入口）。本节仅记录变化要点。

> 读到这里的人以本节为准；上面几节保留历史记录，不再更新。

- **反向 MCP 桥已实现并在真 DSH 跑通**：`src/doubao/bridge.mjs` + `src/doubao/mcp-server.mjs`，
  白名单 `read/grep/glob/bash/write/edit` 回到 `ctx.tools.execute`；`write` 落盘、`edit` 回读、
  审批 deny 都实测（LESSONS #49/#50）。**默认关闭**，开法见 `docs/USAGE.zh.md` 4.5。
- **工具卡已落地**：`appendPluginRecord` 写 `plugin:dsh-doubao-link/tool-call` / `tool-result`，
  浏览器 `doubao-tool` 节点渲染；不要伪造标准 `tool/call`（会让会话 corrupt，LESSONS #50）。
- **用量行**：输入框下方 `豆包 ↓≈ · ↑≈ · 耗时 · 积分未提供`（估算，非真 usage）。
- **测试数**：`npm test` 67 例（目录 12 + adapter 12 + 流式 19 + 客户端 10 + 桥 3 + 卡片 3 + 图片 4 + 会话池 4），
  `npm run check` 10 个文件。上面 §11/§13 写的 29/32/39 都是当时快照。
- **已装进 web profile 并运行**（`dsh plugin --profile web add link:/home/lee/share/doubao-link`），
  合并配置里能看到 10 个配置项。
- **仍未做**：浏览器端审批弹窗/工具卡的人工点验；重载是否杀在途回合；`contextWindow` 实际值；
  `registerConfigurableProviders`（设置页一键发现模型）；macOS/Windows 未测；`usage` 永久缺失。

## 15. 2026-12-08 15:50 之后：终端 attach、模型目录、发图缺口

> 同样以 `docs/STATUS.md` 为准；本节只记这一小时的新结论。

- **侧栏终端「一直重新连接」已修**：`dsh-remote-local-plugin@0.8.23` 覆盖 `terminalController.attach`
  时把 `this` 绑死，拿不到每次调用才挂的 `invocation` → `Terminal attachment requires a Remote invocation`。
  已从 profile bundles 移除，原生控制器恢复（LESSONS #56；备份 `package.json.bak-20261208`）。
- **模型目录回落兜底已治理**：45 秒超时、兜底只缓存 30 秒、回落必打 `[catalog]` 日志、
  `resolveModel` 复用目录缓存（LESSONS #53）。重启后实测 `count=18 / 599ms / resolveAll 5ms`。
- **冷启动 25 秒的判定与恢复已补齐**：崩溃监控 socket 缺失 → 注册空转 25 秒；
  判定与恢复命令见 LESSONS #58。
- **发图缺口已修（16:05）**：`resolveImagePath` 改走 `ctx.get('attachments')`，抽出可测的
  `imageHostPath(ctx, ref)`，新增 `test/image-inject.test.mjs` 4 例（LESSONS #57）。
  重启 `dsh web` 后需真机拖一张图复验。
- **测试数**：`npm test` 73 例、`npm run check` 11 文件全绿。
- **配置漂移已修（22:41）**：`cordis.patch.yml` 的 `?? 20000` 改成 `?? 45000`（原来会覆盖 schema 的 45000，
  等于 #53 的超时修复没生效）；新增 `test/config-drift.test.mjs` 2 例守卫。**需重启 `dsh web` 才生效。**
- **未做**：`git init`（用户要求等项目稳定后再做）。待确认项：`src/doubao/catalog.mjs:127` 的 `?? 20_000` 是否一并对齐。

### 16. 发布材料第 1 步（23:10）

- `package.json`：去 `private`、补 `repository`/`homepage`/`bugs`（github.com/zhangli85cn/dsh-doubao-link，
  仓库尚未创建）、`engines` 收口、`dsh.client.inject`、`files` 裁剪（开发笔记不进包）。
- 新增 `LICENSE`、`CHANGELOG.md`、`README.en.md`；`README.md` 安装命令与文档表通用化。
- `docs/USAGE.zh.md` 去掉全部本机路径与 launcher 选项；`docs/TROUBLESHOOTING.md` 同。
- `locale/{zh,en}.json` 删除过期的「流式待探针通过」文案。
- 未完成：市场截图（`docs/assets/` + `screenshots.json`）。本环境 BUA 未初始化、Chrome DevTools
  无可用工具，需另想办法抓 DSH 页面。
- 校验：`npm test` 73/73、`npm run check` exit 0、`npm pack` 内容符合预期、JSON 全部可解析。

### 17. 发布材料第 2 步 + 仓库上线（23:50）

- 截图：用户提供两张 DSH 页面截图，已清理 macOS 临时文件、统一命名为
  `docs/assets/dsh-doubao-link-{model-picker,tool-cards}.png`（1600 宽）；
  `screenshots.json` 列出两条，README 中英各自引用。
- 图标：`icon.svg` 用 Chrome headless 以 180×180 重绘成 `docs/assets/icon-180.png`（透明底，7.8 KB）。
- 新增 `scripts/publish-check.mjs`（`npm run check:publish`，19 项）：包身份、patch、main、
  LICENSE、市场材料、打包边界、公开文本本机路径。首跑抓到 TROUBLESHOOTING 三处 `launcher.sh`
  与 `~/share` 残留，已改通用措辞。
- 新增 `market/zhangli85cn__dsh-doubao-link.yml`（category `model`，icon 走 raw 位图，
  tarball 钉 `v0.1.0`）与 `docs/PUBLISH.md`（npm / 市场投稿 / 时间窗 / 回滚）。
- `git init -b main` → 提交 `379da97`（51 文件 / 8837 行）、`62aeaa6`；已推送 public 仓库；
  topic `dsh-plugin` / `deepseek-harness` / `doubao`；Release `v0.1.0` + 441,972 B tarball。
- 未做：npm 发布（`npm whoami` 为 `ENEEDAUTH`，且本机 registry 是 npmmirror）。
- 时间窗：市场要求仓库满 1 天，`2026-12-09 23:24`（CST）之后才能投稿。

### 18. 2026-12-08 23:55 交接（明天从这里开始）

**一句话**：代码与发布材料都已就绪，73 例全绿、发布闸门 19 项 `READY`；剩下三件事都需要你点头/给凭据，
没有任何一件是「代码还没写完」。

**今晚又核过一遍（都是真跑出来的）**

- 远端：`origin/main` 与本地同步（以 `git log -1` 为准），tag `v0.1.0` = `379da97`，仓库 PUBLIC，
  topic 三个齐；`gh repo view` 的 `createdAt` = 2026-12-08T15:24:39Z（= 23:24:39 CST）。
- Release：资产 441,972 B、sha256 `2e641ef4…`；下载后 `tar tzf` 是 29 条、`package/` 前缀，
  含 `docs/assets/*.png` 与 `screenshots.json` —— 拿这个包能装。
- 图标 raw 链接：HTTP 200、`image/png`、7,852 B（180×180）。
- 截图：1600×865 与 1600×925；中英 README 各引用两张，`screenshots.json` 同一组路径。
- 闸门：`npm test` 73/73、`npm run check:publish` 19 项 `READY`。

**明天三件事（按建议顺序）**

1. **先处理截图（10 分钟）**：`docs/assets/dsh-doubao-link-tool-cards.png` 里有两行
   `/home/lee/share/doubao-acp/plugin`，会公开在 GitHub 首页；`model-picker` 那张滚在列表中段，
   只看见 9 个、看不出「18 个」。见 LESSONS #60。要么重截（顶部 + 真正的工具卡/用量行），
   要么我按你指定区域打码（原图另存）。
2. **npm 发布（需要你）**：市场索引 `dsh-plugin-catalog` 只收 npm 上已发布、有明确版本的包，
   只投 PR 会「列表里有、市场里搜不到」（LESSONS #59）。本机 `registry` 是 npmmirror 且未登录，
   需要 `npm adduser`（或给 token）+ `npm publish --registry https://registry.npmjs.org`，
   然后按 `docs/PUBLISH.md` §2 的三步产物核验。
3. **提 PR（2026-12-09 23:24 CST 之后）**：把 `market/zhangli85cn__dsh-doubao-link.yml`
   复制成市场仓库的 `data/plugins/zhangli85cn__dsh-doubao-link.yml`，只提交这一个文件。
   规则已逐条对过（LESSONS #59），我们的条目全过。仓库满 1 天才会过 CI。

**可选，不急**：第 3 步（`doctor` 自检命令 + 设置卡片 + i18n 迁移）；`tarball` 字段是否保留
（CI 允许，但它是给「无法从源码安装」用的，我们能用源码装）；`src/doubao/catalog.mjs:127`
的 `?? 20_000` 是否一并对齐 45000。

**这台机器上的两个环境坑**

- 本会话里改文件（Edit/Write）是正常的；但 **Bash 里的 git 命令会因写 `.git/index.lock`、
  `.git/FETCH_HEAD` 报「权限不够」**（`git add/commit/push`、`git fetch --tags` 都中招），
  需要带 `sandbox_permissions: require_escalated` 重试一次，不是仓库坏了。
- 因此**本地暂时没有 `v0.1.0` 标签**（远端有，`git ls-remote` 能看到）；`git tag` 为空属正常。
- `npm whoami` 在本机永远 `ENEEDAUTH`，别把它当成「包已存在」的判断依据。
