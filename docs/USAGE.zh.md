# 使用说明

`dsh-doubao-link` 把本机登录的豆包 CLI 接成 **DSH 的主模型 provider**：
选模型那一刻起，你的每一轮对话都由豆包回答，流式输出，工具由豆包自己执行。

> 这不是「ACP 子代理」路线。旧项目 `dsh-doubao-acp` 是把豆包当成被 DSH 调用的子代理；
> 本项目是让豆包**成为主模型本身**。两条路线可以同时装，互不覆盖。
>
> **现状与待办见 [`STATUS.md`](STATUS.md)**（新会话从那读起）。

---

## 1. 前置条件

| 项 | 要求 | 自查命令 |
|---|---|---|
| 豆包 CLI | 已安装并登录（实测 2.39.2） | `doubao auth status` |
| DSH | 0.2.2-rc.5（已实测） | `dsh --version` |
| 系统 | 目前只在 **Linux** 上核实过 | `uname -a` |

模型目录是从 `doubao model list --json` 实时读的，所以 CLI 能用 = 目录能用。
读不到时会退回内置的 8 条快照（只缓存 30 秒），并常开打印
`[dsh-doubao-link] [catalog] 回落静态清单（原因）`（不需要 debug 开关）；
看到模型变少先查这一行，而不是重装插件（LESSONS #53）。

---

## 2. 安装

```bash
# 1) 装进目标 profile（这里是 web）
dsh plugin --profile web add dsh-doubao-link
# 本地源码开发：dsh plugin --profile web add link:/path/to/dsh-doubao-link

# 2) 重启 DSH（插件是启动时加载的，不重启不生效）
#    前台启动：Ctrl+C 后重新执行 `dsh web`
#    后台启动：用你自己的停止 / 启动脚本

# 3) 浏览器 Ctrl+Shift+R 硬刷新
```

重启的注意点：

- **token 每次启动都变**：用启动输出里新打印的 `http://127.0.0.1:3080/?token=...` 打开页面，旧地址会失效。
- **不设任何 `DSH_DOUBAO_LINK_*` 时桥恒为关**；要开桥见 4.5 节，或在启动命令前加环境变量。
- 日志位置取决于你的启动方式；下文用 `$LOG` 指代 `dsh web` 的标准错误 / 日志输出。

装完会在 `~/.dsh/profiles/web/package.json` 里多两行：`dependencies` 和
`dsh.profile.bundles` 各一条 `dsh-doubao-link`。只 insert 自己一行，不会覆盖
`subagent-acp-resume`。

**启动日志应该看到这一行**（这是当前默认档位，见第 4 节）：

```
[dsh-doubao-link] permissionPolicy=allow-all：豆包内置工具不受 DSH 审批约束
```

公开或多用户环境建议改保守档：启动前设 `DSH_DOUBAO_LINK_PERMISSION_POLICY=auto-read`（只读放行）
或 `reject`（全部拒绝）。

---

## 3. 在界面里怎么用

1. 硬刷新后打开 DSH，模型选择器里应出现 **Doubao**（provider id `doubao`）。
2. 点开它，模型列表来自真实目录（2026-12-08 当前账号 18 个）；默认是
   `person-deepseek-v4-1-flash-261017`（DeepSeek V4.1 Flash），另有 `9` / Auto 自动路由。
3. 思考档位取自每个模型的 `efforts` / `default_effort`，选不上就留空，用豆包默认。
4. 选好后正常发消息即可。第一句话建议用一句能验证连通性的话，比如
   「1+1 等于几？」——正常应在一两秒内流式回来。

### 发图 / 截图

可以直接把截图拖进指令框，或者粘贴剪贴板图片，选 **Doubao** 发送。

链路是这样的：宿主把附件存成一份归一化文件 → 插件复制到会话工作目录的
`.doubao-attachments/image-<hash>.png` → 把图片块换成一句「已保存到 <路径>，请先用文件读取工具查看」
→ 豆包用 `Read` 打开这张图再回答。

几点要知道：

- 工作目录会多出 `.doubao-attachments/` 目录，**建议加进项目的 `.gitignore`**。
- 比纯文本慢一些，因为多了一次读图往返；大图更明显。
- 同一张图重复发不会重复占空间，文件名按附件 id 固定。
- 不需要开桥，也不需要 `auto-read`——`allow-all` 下豆包直接读。
- 宿主路径解析在 12-08 16:05 修好（改走 `ctx.get('attachments')`，LESSONS #57），**需重启 `dsh web` 生效**；
  修好前会回「这张图没有可读取的本地副本」，修复后若仍出现，把日志里 `[image]` 那行发我。

### 为什么还是觉得慢

数字都是原始 ACP + 真豆包实测（2026-12-08，LESSONS #54）：

- 进程冷启动（`initialize`）：**0.27–0.33 秒**（7 次）。曾经的 25 秒是崩溃监控注册坏掉的窗口，不是常态。
- 单轮纯文字：首字 **4.2–7.5 秒**，整轮 **6.0–9.3 秒**（3 次）。
- 带一张图：在纯文字基础上 **+4～7 秒**，因为多了一次 `Read` 往返（图片大小几乎不影响：400×200 14.8s vs 1600×1000 12.3s）。
- 结论：慢在豆包后端出首字，插件层只做转发，没有可再压的等待。`warmStart` 只是把冷启动挪到后台。

### 切换模型 / 第一次打开选择器

实测（本地 adapter 直调，2026-12-08）：

- 第一次 `listModels`（真跑 `doubao model list`）：**761ms**；之后命中缓存 **0ms**（TTL 5 分钟）。
- 切模型本身（`resolveModel`）：**0–4ms**。
- 为这个模型新起一条通道（spawn + `initialize`）：**300ms**；再 `session/new` 约 0.6s。

也就是说切一次模型约 1 秒。如果界面卡到十几秒，看日志里的三行：

```bash
grep -E "[catalog]|\[model\]|\[pool\]" ~/share/logs/dsh-web.log | tail -20
```

`[catalog] 读目录用时 …ms` 如果接近 25 秒，说明又落在崩溃监控注册故障的窗口（LESSONS #53）。

**模型选择器里没有 Doubao**，先看第 9 节故障速查。

---

## 4. 权限档位：这是本项目最需要理解的一件事

豆包有自己的 Bash / Read / Write 工具，ACP 协议里宿主只负责**批准或拒绝**，
不会替它执行。所以「豆包能不能动你的文件」由 `permissionPolicy` 决定：

| 档位 | 行为 | 适合 |
|---|---|---|
| **`allow-all`（当前默认）** | 读、写、跑命令全部自动放行。豆包直接操作**会话 cwd** 下的文件 | 日常开发、让它改代码/写文件 |
| `auto-read` | 只放行 `read` / `search` / `fetch` / `think`；写文件、跑命令一律拒绝 | 只想让它读代码、不想它有写权限 |
| `reject` | 全部拒绝，豆包只能纯文本回答 | 纯咨询、把豆包当纯聊天模型 |

切换方式（任选其一，改完**必须重启**）：

```bash
# 环境变量优先，覆盖配置文件
DSH_DOUBAO_LINK_PERMISSION_POLICY=auto-read dsh web ...
```

或改插件自己的 `cordis.patch.yml`：

```yaml
permissionPolicy: !!js "process.env.DSH_DOUBAO_LINK_PERMISSION_POLICY ?? 'allow-all'"
```

### `allow-all` 的边界（务必知道）

- 写文件、跑命令是**豆包自己做的**，**不经过** DSH 的审批、沙箱、工具日志。
- 作用范围是**会话 cwd**（DSH 会话的工作目录），不是整个磁盘；但在这个目录里它想写什么写什么。
- 你想看见它动了什么，只能靠正文里的这一行：

```
【豆包工具】Write（edit）
【豆包工具】正在读取 allow-all.txt（read）
```

- 觉得不安全就立刻切 `auto-read`，不用卸插件。

实测证据（`docs/LESSONS.md` #46）：

```
$ cd /tmp/doubao-allowall && dsh --profile verify ... "新建 allow-all.txt 写 ALLOW-ALL-OK"
【豆包工具】Write（edit）
已在 /tmp/doubao-allowall 目录下创建 allow-all.txt，其中只写入了一行“ALLOW-ALL-OK”
$ cat allow-all.txt → ALLOW-ALL-OK
[perm] edit Write → allow_once
```

---

## 4.5 反向 MCP 桥：让工具回到 DSH 执行（已实现，默认关闭）

默认情况下工具是豆包自己执行的，DSH 只看见一行 `【豆包工具】`，审批、沙箱、工具日志都不参与。
打开桥之后，主回合会额外给豆包挂一个名为 `dsh` 的 stdio MCP server（由插件在本机拉起），
豆包调用 `read/grep/glob/bash` 时，实际执行的是 **DSH 的 `ctx.tools.execute`**，于是审批和沙箱重新生效。

要点：

- 桥只接**主回合**。标题/摘要这类辅助回合同样带 `sessionId`，接桥会把主回合的工具清单覆盖成空，已在代码里排除。
- `permissionPolicy` 建议 `auto-read`：豆包内置的写/命令会被拒，它才会改走桥；桥来源的调用由 DSH 正常审批。
- 桥只放行白名单里的工具；默认已含 `read`/`grep`/`glob`/`bash`/`write`/`edit`。每次写/改仍走 DSH 的审批与沙箱。
- 豆包内置的 `Read` 不触发许可，**挡不住**；它经常优先用内置 Read。桥的收益主要在写/命令这类需要审批的动作上。
- 工具卡：桥经 `appendPluginRecord` 写 `plugin:dsh-doubao-link/tool-call` / `tool-result` 两条可忽略记录，浏览器侧注册 `doubao-tool` 聊天节点渲染成卡片（标题、路径/命令、状态、耗时、输出摘要）。不是宿主内置 `tool.call.toolview`，但同样在聊天流里、可随会话恢复。

实测（`docs/LESSONS.md` #49）：在隔离 profile 里用豆包模型跑
「调用 dsh MCP 的 read 读 package.json」，豆包发出 `dsh / read`，
桥回调 `ctx.tools.execute` 成功返回 `0.1.0`；`write`/`edit` 也实测落盘/改文件成功，说明“模型步骤之外”的宿主执行是通的。

**怎么开**（两种任选，改完必须重启 DSH，浏览器再硬刷新）：

```bash
# 环境变量
DSH_DOUBAO_LINK_TOOL_BRIDGE=1 DSH_DOUBAO_LINK_PERMISSION_POLICY=auto-read dsh web ...
```

```yaml
# 或写进 profile 的 cordis.patch.yml，覆盖插件条目下的同名键
toolBridge: true
toolBridgeAllowlist: ['read', 'grep', 'glob', 'bash', 'write', 'edit']
permissionPolicy: auto-read
```

**已验证 / 未验证**（如实）：

- 已验证（headless）：桥接 `write` 落盘、`edit` 回读一致；`--approval-policy ask` 无应答者时
  fail closed（`permission_denied`，文件未创建），说明桥没绕过 DSH 审批。
- 未验证：**浏览器端审批弹窗与工具卡的实际交互**还没在真 GUI 里点过一遍，
  开桥后请先跑一轮「读文件 + 写文件」确认弹窗、卡片、状态都正常。

---

## 5. 你会看到什么

| 豆包的行为 | 在 DSH 里的表现 |
|---|---|
| 正常回答 | 流式文本（`text-delta`） |
| 内部思考 | 流式思考块（`reasoning-delta`） |
| 发图 | 拖图/粘贴即可；豆包会先 `read` 一下 `.doubao-attachments/` 里的副本，再回答。不声称「原生看见」 |
| 用工具 | 不开桥：正文里一行 `【豆包工具】…`（同一条说明只显示一次，不同文件/命令各显示一次）；开桥：白名单工具渲染成 `doubao-tool` 卡片（名字、路径/命令、状态、耗时、输出摘要），**只出卡片、不再重复一行文本**，审批走 DSH 弹窗 |
| 回复为空 | `EMPTY_RESPONSE` 错误，不会假装成功 |
| 你点停止 | 适配器发 `session/cancel`，豆包约 1 秒内以 `cancelled` 收尾，会话可继续用 |
| 上下文被压缩 | 沿用同一个豆包会话，只发新增消息（不会重灌整段） |
| 输入框下方 | 一行 `豆包 ↓≈1.2k · ↑≈18k · 12.3s · 积分未提供`：本轮输出、上下文估算、真实耗时 |

---

## 6. 它做不到什么（诚实清单）

- **默认情况下 DSH 的工具不会被豆包调用**。不开桥时 `GenerateOptions.tools` 只是声明，
  豆包仍用自己那套。开 `toolBridge` 后主回合会挂反向 MCP server，白名单里的工具回到
  DSH 的 `ctx.tools.execute`，审批、沙箱、工具卡才真正参与（见 4.5）。
- **没有真实 token / 积分**。豆包 ACP 不报 usage，CLI 也没有积分接口（LESSONS #47）。
  输入框下方那行是估算：输出按字符密度（中文 1 字≈1 token、其他 4 字符≈1 token），
  上下文取宿主 `tokenMeter` 的 `projectedTokens`，耗时来自宿主的回合时间。
  不向宿主流 `usage` 块，避免估算污染 token-meter 的上下文压力与压缩决策。
- **同一会话不能并发**。第二路请求会被豆包以 `session_busy` 拒绝，适配器内部已串行化。
- **`contextWindow` 默认未声明**。配置项已支持（`DSH_DOUBAO_LINK_CONTEXT_WINDOW` / patch 里 `contextWindow`），
  填实际值后 `resolveModel` 才会告诉宿主；不填就按宿主默认阈值估算压缩点。
- **设置页「一键发现模型」对豆包无效**：没实现 `registerConfigurableProviders`，只有主选择器走 `listModels`。
- **只有 Linux + 豆包 2.39.2 的实测**，Windows/macOS 未验证。

---

## 7. 配置项全表

| 字段 | 默认 | 说明 |
|---|---|---|
| `command` | `doubao` | 豆包可执行文件（PATH 兜底） |
| `args` | `["acp","serve"]` | 启动参数 |
| `catalogTimeoutMs` | `45000` | 读模型目录的超时（要盖过冷启动可能空转的 25 秒） |
| `workspaceRoot` | `""` | 空串 = 跟随会话 cwd，再退回进程 cwd |
| `permissionPolicy` | `allow-all` | 见第 4 节 |
| `showToolActivity` | `true` | 关掉就不显示 `【豆包工具】` 那行 |
| `showUsagePill` | `true` | 输入框下方的豆包用量行（仅浏览器侧） |
| `creditPerKToken` | `0` | 估算折算率：每 1K tokens 记多少积分；0 = 不折算，显示「积分未提供」 |
| `idleTimeoutMs` | `600000` | 常驻会话空闲多久回收 |
| `maxSessions` | `4` | 常驻会话上限（只淘汰空闲的，不杀在途回合） |
| `turnTimeoutMs` | `600000` | 单回合上限 |
| `toolBridge` | `false` | 打开反向 MCP 桥（见 4.5） |
| `toolBridgeAllowlist` | `['read','grep','glob','bash','write','edit']` | 桥放行的工具名 |
| `contextWindow` | `0` | 声明给宿主的上下文窗口；0 = 不声明 |
| `cancelGraceMs` | `5000` | 取消后等豆包收尾的宽限，超时关会话 |

### 环境变量

| 变量 | 作用 |
|---|---|
| `DSH_DOUBAO_LINK_PERMISSION_POLICY` | 覆盖权限档位（`allow-all` / `auto-read` / `reject`） |
| `DSH_DOUBAO_LINK_SHOW_TOOLS=0` | 关掉工具活动那一行 |
| `DSH_DOUBAO_LINK_BIN` | 指定 doubao 可执行文件路径 |
| `DSH_DOUBAO_LINK_CATALOG_TIMEOUT_MS` | 覆盖目录超时 |
| `DSH_DOUBAO_LINK_DEBUG=1` | 打出 `[pool]` / `[perm]` / `[stream]` 调试行 |
| `DSH_DOUBAO_LINK_TOOL_BRIDGE=1` | 打开反向 MCP 桥 |
| `DSH_DOUBAO_LINK_TOOL_BRIDGE_TOOLS` | 逗号分隔的桥白名单 |
| `DSH_DOUBAO_LINK_CONTEXT_WINDOW` | 覆盖声明的上下文窗口 |

---

## 8. 日常运维

```bash
LOG=<你的 dsh web 日志路径 / stderr 输出>

# 是否加载成功（应为空输出）
grep -iE "did not activate|adapter.providerRetryPolicy|failed to import" "$LOG"

# 本次的 URL token（token 每次启动都会变）
grep -o 'token=[^ ]*' "$LOG" | head -1

# 看 provider 是否注册（信封是 client-request + client-request 的 payload 要带 args）
T=$(grep -oP 'token=\K[^\s]+' "$LOG" | head -1)
curl -s -c /tmp/dsh.jar "http://127.0.0.1:3080/?token=$T" -o /dev/null
curl -s -b /tmp/dsh.jar -X POST http://127.0.0.1:3080/api/llm/listProviders \
  -H 'content-type: application/json' \
  -d '{"type":"client-request","rpcId":"probe","method":"llm/listProviders","payload":{"args":{}}}'

# 有没有残留豆包进程
ps -eo pid,etime,args | grep -E "doubao (acp|serve)" | grep -v grep

# 重启 / 停止 / 跟随日志：按你的启动方式（前台 Ctrl+C 再启动；后台服务用你自己的脚本）。
# 重启后必须用新打印的 ?token=... 地址打开页面。
```

会话池是常驻的，正常情况下跑完一轮 `ps` 里可能还有 1–2 个 `doubao acp serve`（主回合 +
辅助调用各一个），空闲 10 分钟自动回收，属正常现象。

---

## 9. 故障速查

| 现象 | 先查什么 |
|---|---|
| 选择器里没有 Doubao | 日志有没有 `1 entry did not activate`；插件是否在 profile 的 `bundles` 里；有没有硬刷新 |
| 有 Doubao，模型列表空 | `doubao model list --json` 手跑是否通；`doubao auth status` 是否登录 |
| 选了模型但回复是空的 | 日志 `EMPTY_RESPONSE`；换一句话再试；`DSH_DOUBAO_LINK_DEBUG=1` 看 `[stream]` |
| 一直转圈不出字 | 看 `ps` 里豆包进程在不在；日志 `[pool]` 是否新建会话；`turnTimeoutMs` 是否被打满 |
| 报 `session_busy` | 同一会话不能并发，等一下；连续触发说明上层在并行调用 |
| 改了配置不生效 | 插件在启动时加载，必须重启；浏览器另需硬刷新 |
| 启动报 `ERR_MODULE_NOT_FOUND: @deepseek-ai/schemastery` | 插件目录跑 `npm install`（`link:` 安装不解析 peer） |
| 模型只剩 8 个（兜底） | 看日志 `[catalog] 回落静态清单（原因）`；崩溃监控注册空转 25 秒会拖垮目录读取（LESSONS #53） |
| 侧栏终端一直「重新连接」/ `Terminal attachment requires a Remote invocation` | 有插件覆盖 `terminalController.attach` 并绑死 `this`；检查 bundles 里是否还有 `dsh-remote-local-plugin`（LESSONS #56） |
| 发图回「没有可读取的本地副本」 | `resolveImagePath` 没拿到宿主路径（inject 缺口），见 LESSONS #57 |

更细的排错步骤见 `docs/TROUBLESHOOTING.md`，实测结论见 `docs/LESSONS.md`。

---

## 10. 卸载 / 回滚

```bash
# 卸载
dsh plugin --profile web remove dsh-doubao-link
# 重启 + 硬刷新

# 整份配置回滚（用安装前自己做的 profile 备份；没有备份就手工删掉对应两行）
cp -a /path/to/profile-backup/. ~/.dsh/profiles/web/
```

卸载不会删豆包 CLI，也不会动 `subagent-acp-resume`。

---

## 11. 自检

```bash
# 在项目目录下
npm test          # 73 例全绿（目录 12 + adapter 12 + 流式 19 + 客户端用量行 10 + 桥 3 + 工具卡 3 + 图片 4 + 会话池 4 + 注入 4 + 配置 2）
npm run check     # 11 个文件语法检查，退出码 0
```

测试用的是 `test/fixtures/fake-acp.mjs` 假 ACP 服务，不碰真豆包、不花钱、不联网。
