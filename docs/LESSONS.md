# 已确认的事实与踩坑记录

本文件记录**已经实测确认、不要重复排查**的结论。每条都带后果或证据；新增条目前先
确认「别人按这条做会不会踩坑」。

对应版本：DSH `0.2.2-rc.5`、`@bytedance/doubao-cli` **2.39.2**、`dsh-acp-resume` 1.3.3（2026-12-07 21:11 起 profile 已升 1.4.0；握手桥相关结论在 1.4.0 上复核仍成立）、Linux x86_64。

**查证顺序（2026-12-07 定）**：官方文档 → 本文件 → TROUBLESHOOTING → 宿主/插件源码 → 实测。
豆包 CLI 官方文档：<https://www.doubao.com/work/docs/zh-cn/doubao-cli>
（命令参考 <https://www.doubao.com/work/docs/zh-cn/articles/376493082444>）。
官方文档**没有** ACP / MCP 章节 —— 涉及这两块时本文件才是第一手记录；
而 CLI 参数、权限模式、AGENTS.md 与本地 Skill 目录这类问题，以官方文档为准。

---

## 一、豆包 ACP 协议面

### 1. 豆包要的不是「name 非空」，而是完整 `Implementation` 形状

报错文案写的是 `Provide a non-empty clientInfo.name`，容易让人以为给个名字就行。**实测不够。**
2026-12-07 对 doubao 2.39.2 逐条只改 `clientInfo`，把 `initialize` 直接喂给 `doubao acp serve`：

| 发送的 `clientInfo` | 结果 |
|---|---|
| `{name}` | ❌ `-32602` |
| `{name, version: null}` | ❌ `-32602` |
| `{name, version: 1}` | ❌ `-32602`（非字符串） |
| `{name: " ", version: "1.0.0"}` | ❌ `-32602`（空白 name 不算） |
| `{title, version}` | ❌ `-32602`（缺 name） |
| `{name, version: ""}` | ✅ 通过 |
| `{name, version: "1.0.0"}` | ✅ 通过 |

**结论**：`name` 与 `version` 都必须是字符串，`name` 不能全空白，`version` 可为空串。
与 ACP schema 把两者标为 required 一致。

**后果**：按「只补 name」去写中间层会白试一轮。旧 Python shim 的注释就是错的
（它能工作只是因为恰好两个字段都写了）。

### 2. 无效模型名会让 `session/new` 直接失败

```
{"error":{"code":-32602,"message":"--model 参数非法：不支持此模型。…"}}
```

**不是静默回落**。所以模型选择器必须提供有效选项，不能让用户手填 id。

### 3. 模型的可选强度随模型整体替换

`configOptions` 里的 `model` 与 `effort` 都是 `select`。切模型后 `effort` 的 `options`
**整体换掉**（MiMo 只有 `low/medium/high`，DeepSeek V4.1 Flash 有 5 档）。
选完模型不重新取强度，会留下非法组合导致建会话失败。

### 4. 支持按显示名或 id 指定模型

```
--model "GLM 5.4"       → currentValue = person-glm-5-4   ✅
--model person-glm-5-4  → currentValue = person-glm-5-4   ✅
```

### 4b. 模型目录用 `doubao model list --json`，别解文本

`--json` 给结构化结果，字段齐全（实测 doubao 2.39.2，18 个模型）：

```json
{"type":"result","subtype":"success","result":{"type":"model_list","models":[
  {"id":"person-glm-5-4","name":"GLM 5.4",
   "is_default":false,"efforts":["low","high","max"],"default_effort":"high"}
]}}
```

| 字段 | 用途 |
|---|---|
| `id` | 传给 `--model` 的稳定标识 |
| `name` | 下拉框显示名（含中文） |
| `is_default` | 豆包侧的默认模型，UI 里标「（默认）」 |
| `efforts` | 该模型支持的强度档位 |
| `default_effort` | 该模型的默认档 —— 换模型时用它收敛，避免非法组合 |

注意：**stdout 里会混 `[cli-chat] {...}` 日志行**，要逐行找第一个带 `result.models` 的 JSON。
旧版 CLI 不支持 `--json`（报 `invalid_arguments`）时才退回文本解析 —— 文本里 id 与显示名
之间是**两个以上空格**，显示名后可能跟 `(default)` 与 `efforts: ...`。

**不要**用 `model list` 的文本输出反推能力：`model list` 列的是「豆包 agent 内部可选的后端
模型」，不是「豆包本身可作为模型被调用」，两者完全不同（见 [DESIGN](DESIGN.md)）。

### 5. `session/set_model` 与 `session/set_config_option` 都可用

两者豆包都接受；后者是文档化的切换路径，返回的 `currentValue` 可用于确认。
另有 `session/set_mode`，模式为 `default / auto / bypass_permissions / plan`。

### 6. 工具元数据很粗

豆包上报的 `title` 恒为「继续处理任务」、`toolKind` 恒为 `read`。
**不是插件问题**，是豆包 ACP 没给字段；执行本身完全正常，只是卡片显示笼统。

### 7. MCP 可注入但本机不可用

`session/new` 的 `mcpServers` 是通的（空数组正常），但非空时本机报：

```json
{"code":-32603,"message":"Internal error: MCP server startup failed.",
 "data":{"reason":"mcp_server_start_failed",
         "servers":[{"name":"dsh","state":"FAILED","errorCode":"HELPER_UNAVAILABLE"}]}}
```

`~/.local/share/doubao_cli/app/current/doubao_mcp_helper` 文件存在、`ldd` 无缺失，
但直接运行无输出即退出。**未解决**，见 [ROADMAP](ROADMAP.md)。

---

## 二、沙箱与进程

### 8. 豆包不需要 `danger-full-access`

受管沙箱下握手正常。插件派生的子进程走 `dsh-subprocess-local`，该包 `src/` 下
**没有任何 sandbox 逻辑**，不受 DSH 文件策略约束。

### 9. `RuntimeLock failed to open lock file, file_error=-5` 不是豆包故障

`-5` 是 `EACCES`，只在 `HOME` 只读的沙箱里出现。放开 `HOME` 可写即消失。

### 10. `service_unavailable: 检测到不兼容或无法验证的 Doubao CLI 后台服务`

残留实例占了单实例锁。`pgrep -af doubao | grep -v grep` 找到后 kill，或 `doubao --service-stop`。

### 11. 不要改 `XDG_DATA_HOME`，不要复制 `~/.local/share/doubao_cli`

那是约 1.6G 的目录；复制会造成登录态脱节的副本，且留下孤儿进程抢单实例锁。

### 12. `EADDRINUSE 127.0.0.1:3080`

旧 `dsh web` 没退出。`~/share/launcher.sh 3` 已内置启动前自动杀旧进程。

---

## 三、DSH 插件机制

### 13. 插件 host 半的 `@deepseek-ai/*` 依赖必须装在插件自己的目录里

DSH 的 loader 在「配置文件的包作用域」解析。插件目录若是 `link:` 出来的空目录，
host 里的 `import '@deepseek-ai/dsh-typert-protocol'` 会 `ERR_MODULE_NOT_FOUND`，
**host 静默不加载** —— 表现为「插件页里那截 UI 根本不出现」，没有任何报错。

**现在**：`plugin/package.json` 里已声明 `@deepseek-ai/cordis`、`dsh-typert-protocol`、
`schemastery` 三个依赖，并 `pnpm add` 装进 `plugin/node_modules`。

**排查办法**：在 `apply()` 里写个临时标记文件，重启后看文件是否出现 —— 比看页面快。

### 14. client 模块必须用 `exports.apply` / `exports.inject` 导出

不能 `return { apply }`。后者让 `apply` 拿不到 ctx，UI 静默不注册。

### 15. slot 注册要用 `ctx.inject([...], scope => ...)` 拿到的 scope

直接写 `ctx.slots` 不生效。`plugins.bundle.config` 还得带一个**等于包名**的 `key`，
否则插件管理器认为该 bundle「没有配置区」：

```js
// 插件管理器内部：configured 决定整块配置区渲不渲染
const configured = ledger.bundles.has(pkg.name)   // ledger.bundles = 各 slot 的 key 集合
```

### 16. 不要用 `remote.<namespace>` 调 host 方法

那需要在客户端 `$mount()` 完整的 descriptor（含 strict codec），很重。
宿主的 Typert 网关把服务方法挂在 `/api/<namespace>/<method>`，直接：

```js
const conn = scope.get('connection');
const reply = await conn.rpc.call('/api', 'doubaoModels/catalog', { args: {} });
// reply = { ok: true, value } 或 { ok: false, error }
```

### 17. `backendDefaults` 是唯一正确的写入目标

`dsh-acp-resume` 的 `model` / `effort` 字段**不是** volatile，写它们会触发插件重载，
`disposeAll()` 杀掉全部在途会话。`backendDefaults` 是 volatile，热生效、不重启、不杀会话。

### 17b. `modelSelect` 决定模型走旗标还是走会话

`dsh-acp-resume` 的 `modelSelect` 有两个值，影响模型怎么传给豆包：

| 值 | 行为 |
|---|---|
| `flag`（默认） | 把 `--model` / `--effort` **拼进 argv** |
| `session` | 不拼 argv，改用 `session/set_model`（失败回退 `set_config_option`） |

**本插件用的是 `flag`**，因为豆包的 `--model` 实测有效，且进程一启动就是目标模型
（没有「先用默认再切换」的中间态）。

**由此产生的关键约束**：`flag` 模式把 `--model` 拼到本插件的 `command` 上，
而 `command` 是 `node …/bridge.mjs` —— 所以 flag 实际落在 **bridge 自己的 argv** 上，
bridge 必须识别并转发（见第 20 条）。这是最容易漏的一环。

注意：`model` / `effort` 这两个字段**不是 volatile**，别直接写它们，见第 17 条。

### 18. Profile 的手写 patch 优先级高于 bundle 层

装好本插件后若 `--dump-config` 里还是旧 command，说明 `~/.dsh/profiles/web/cordis.patch.yml`
里还留着 `- id: subagent-acp-resume` 手写块 —— 删掉它，bundle 层才生效。

### 19. `!!js` 在每次 spawn / 加载时求值

改 `command`/`args` 后**不重启也能生效**（实测：改完直接建会话就用了新路径）。
但插件**显示元数据（图标/详情页）**是启动时读的，那部分要重启才刷新。

### 20. 插件追加的 `--model` / `--effort` 落在 bridge 自己的 argv 上

`dsh-acp-resume` 生成的是 `node bridge.mjs --model X --effort Y`。
bridge 必须显式识别并转发给上游，否则**静默丢弃** —— 填了模型也不生效，且毫无报错。
`bin/bridge.mjs` 的 `parseArgv` + `modelSelectionArgs` 负责这件事。

---

### 20b. 宿主 `ConfigForm` 只有 `getSnapshot()` / `subscribe()`，没有 `get()`

2026-12-07 实测（`dsh-client-ui-settings` 0.2.2-rc.5）：`configForms.get(entryId)` 返回的
`ConfigFormController` 公开接口只有 `getSnapshot / subscribe / mutate / set / unset`。

**踩坑**：模型选择器读当前值写的是 `form.get()`。`typeof form.get !== 'function'` 恒真 →
**静默 return**。后果：选择能保存（写盘成功、还显示"已保存"），但重开页面永远读回默认值，
看起来就是"存不住"，**没有任何报错**。

两个连带要点：
1. 快照在宿主 describe 镜像返回前是 `loading`，只读一次也读不到已保存值，必须 `subscribe`。
2. 保存时把 `snap.revision` 传给 `mutate()` 做 fencing；传 `undefined` 是无条件覆盖，
   会盖掉别处的并发修改。

回归测试：`plugin/client/picker.test.mjs`（5 例，最小 React 运行时真渲染）。

### 27. `package.json` 的 `main` / `exports` 是 DSH 的加载协议，不是打包元数据

2026-12-07 实测：一次「顺手整理清单」把 `main` 与 `exports` 删掉后重启 DSH，日志只有一行，
页面本身不报任何跟本包有关的错：

```
doubao-acp-models (dsh-doubao-acp): failed to import: Error: Cannot find package
'/home/lee/.dsh/profiles/web/node_modules/dsh-doubao-acp/index.js' imported from /home/lee/.dsh/profiles/web/
```

现象：插件页显示「**未运行**」、模型下拉框整块消失。三个字段各有各的用处：

| 字段 | 谁在用 | 缺了的后果 |
|---|---|---|
| `exports["."]`（或 `main`） | DSH loader 按裸包名 import | 回落 `index.js` → host 半不加载 |
| `exports["./client"]` | `dsh-client-modules` 定位浏览器 bundle | 直接抛 `declares dsh.client but exports no "./client" bundle` |
| `exports["./package.json"]` | `cordis.patch.yml` 里 `createRequire(...).resolve('dsh-doubao-acp/package.json')` | 桥的路径解析失败 |

**教训**：改 `package.json` 前先把整份内容备份/核对，别按「我知道有哪些字段」重建 ——
这份清单里 `dsh` / `exports` / `main` 都是运行时协议。**回归**：`plugin/host/manifest.test.mjs`
（2 例）把字段与对应文件是否真实存在都钉住了。

**定位入口（比看页面快）**：这类故障宿主一定会在 **stderr** 留一行 `failed to import`，
并附带 `dsh: warning: 1 entry did not activate`。日志去向见
[OPERATIONS 五、日志与诊断](OPERATIONS.md#五日志与诊断)；
`dsh --profile web --dump-config` 这时**仍然是好的**（它只证明配置层），别拿它当证据。

**错误示范**：先「顺手整理」清单 → 插件页消失 → 又凭记忆按部分字段重建 → 把 `main`/`exports`
一起丢掉。两次都是同一类操作。要动这个文件，先 `npm test` 跑 `manifest.test.mjs`。


### 29. 官方文档列了「本地 Skill 目录」，但 2.39.2 实测不加载

官方《在终端中使用豆包 CLI》写明会扫描 `~/.agents/skills`、`~/.claude/skills` 等，以及工作区级
`<cwd>/.agents/skills`（<https://www.doubao.com/work/docs/zh-cn/articles/870164132353>）。
2026-12-08 按文档建了 `.agents/skills/dsh-project/SKILL.md`（含唯一暗号 `GINGER-4827`），四种方式全都没加载：

| 试法 | 结果 |
|---|---|
| `doubao -p "…暗号是什么…"`（cwd = 仓库根） | 「不知道」；列出的 38 个 skill 里没有 `dsh-project` |
| `doubao -C <仓库根> -p …` | 同上 |
| 软链到 `~/.agents/skills/dsh-project` 再试 | 同上 |
| 通过 ACP 会话问「能看到 dsh-project 吗」 | 「没有 dsh-project」 |

服务日志（`~/.local/share/doubao_cli/logs/`）给的是：

```
[agent_skill] FinishLocalSkillsCollection: local skills collection completed dir_count=4 result_dir_count=1
[agent_skill] UpdateLocalSkillsCloudConfig: local skills cloud config updated, raw_additional_dirs=0
[local_skill] Skip watching missing local skill dir   ×3
```

**结论**：`dir_count=4` 说明只认得 4 个目录、且只采到 1 个；`raw_additional_dirs=0` 说明本地 Skill
目录由云端配置下发，**不是「放文件就加载」**。别把 Skill 当作 MCP 反向桥的替代方案，除非在交互式
TUI 的 `/skills` 里看到它。

**附带收益**：同一个文件 **DSH 会扫描**（本会话的 skill 目录立刻多出 `dsh-project`），
所以对「在 DSH 里干活的 agent」有效，对豆包 CLI 无效 —— 这是两套互不通用的加载器。

### 30. 不要在豆包 ACP 会话里再跑 `doubao -p`

2026-12-08 实测：让豆包 agent 在它自己的 bash 里执行 `doubao -p "…"` 验证 skill，
**进程挂住 13 分钟无输出**。看进程环境变量就能明白：嵌套进程继承了父会话的
`MCP_VM_CONVERSATION_ID`、`DOUBAO_OFFICE_*`、`DOUBAO_OFFICE_USER_ACCESS_TOKEN` 等，
于是新进程试图接进同一个会话而不是起新会话。

**做法**：要验证 CLI 行为，从**外部**跑（DSH 的 bash、独立终端），或至少 `env -i` 清掉
`MCP_*` / `DOUBAO_OFFICE_*` 再跑；别让 agent 在自己会话内部再起一个豆包。


## 四、上游 `dsh-acp-resume` 的约束

### 21. `src/run.ts` 自 v0.4.0 起逐字不变，且有机械门

`scripts/release.mjs:143` 在它被改动时直接 `fail`（上游决策 D11）。
所以握手修复 PR 只改了 `connection.ts`（池路径），**没碰 run.ts**。
给上游提 PR 时若动了 run.ts 会被打回。

### 22. 它固定传 `mcpServers: []`

`connection.ts` 的 `session.new` 写死空数组。要接 MCP 反向桥得先给它加配置项 —— 又一个上游 PR。

---

## 五、工具与环境

### 23. ImageMagick 不支持 SVG gradient

用它验图标会渲染成黑块（误判成图标做坏了）。用：

```bash
npx @resvg/resvg-js-cli --fit-width 288 icon.svg out.png
```

---

## 六、上游版本演进

### 24. `dsh-acp-resume` 1.4.0 已发布，但**仍不含** clientInfo 修复

2026-12-07 解包 `dsh-acp-resume@1.4.0` 核实：`lib/` 下只有 `connection-codex.js` 里有
`clientInfo`（那是 Codex 私有协议的旧路径），`connection.js` 与 `lib/client-info.js` **都没有**。

**后果**：升到 1.4.0 之后握手桥**仍然必需**，[PR #2](https://github.com/Tureen/dsh-acp-resume/pull/2)
仍然有价值。

**兼容性**：1.4.0 的 `Config` 字段与我们的补丁完全兼容（`command` / `args` / `agentEngine` /
`permission` / `discoverBackends` / `idleTimeoutMs` / `probeTimeoutMs` / `backendDefaults`
全在），升级不需要改补丁。

**教训**：不要因为「上游发新版了」就以为问题解决了 —— 要解包看实际代码。

### 25. 上游发版会让 PR 变 `DIRTY`，且决策编号会被抢先占用

2026-12-07 实测：本 PR 起初是 `action_required`（fork 首提待批准），上游发 1.4.0 后变成
**`DIRTY`**（有合并冲突）。

根因：本 PR 新增的是 `DECISIONS.md` 的 **D73**，而上游 1.4.0 已经用掉了 D73 与 D74。

**冲突范围**（用 `gh api repos/…/compare/v1.3.3...main` 比对得出，比盲试 rebase 快得多）：
上游自 v1.3.3 起改了 15 个文件，本 PR 改了 6 个，**只有 `DECISIONS.md` 重叠**。

**修法**：rebase 后把本 PR 的决策条目改名为下一个空号（D75），接在上游最新条目之后。

**两个坑**：
1. **别用 `--depth` 浅克隆做 rebase** —— merge base 找不准，会误报一堆无关文件冲突
   （实测报出 `tests/turn-log.spec.ts` 等从未改过的文件）。先 `git fetch --unshallow`。
2. **先用 compare API 定位重叠文件**，比在浅克隆里反复试 rebase 高效。

**已修好（2026-12-07 21:39）**：`/tmp/dsh-acp-resume-upstream` 当时是浅克隆（`.git/shallow`
59 个 graft 根）。`git fetch --unshallow origin` 后 merge base 落在 `a88c459`，冲突确实只有
`DECISIONS.md`；把条目改名 D75 接在 D74 之后（提交标题里的 `(D73)` 也一起改），
`--force-with-lease` 强推成 `5d5ca2c`，PR 从 `CONFLICTING` 翻成 `MERGEABLE`。
**量级提醒**：不 unshallow 时 `git rev-list origin/main..HEAD` 会报 54 个提交（实际只有 1 个），
光是这个数字就能判断「merge base 没找到」，别急着照它 rebase。

---

## 七、桥自身的进程行为

### 26. 桥收到终止信号时必须带走上游，否则留下孤儿进程

**实测（2026-12-07，修复前）**：桥只 `await` 上游的 `exit`，对进程信号没有任何处理。
宿主停桥发 `SIGTERM`，桥按默认动作退出，上游 `doubao acp serve` 不受影响：

```bash
node bin/bridge.mjs --upstream sleep --arg 33 & BR=$!
kill -TERM $BR; sleep 2; pgrep -af "sleep 33"   # → 子进程仍存活
```

**后果**：每次「停桥 / 重启 DSH」都可能多留一个上游进程。豆包是单实例的，
孤儿进程会一直占着实例锁，下一次建会话很可能表现为第 10 条的 `service_unavailable`
（检测到不兼容或无法验证的 Doubao CLI 后台服务）。
**这只是很可能的成因之一，没有逐案证实因果** —— 出现该报错时仍要按 #10 的
`pgrep -af doubao` 现场确认，别直接归因。

**修法**：`runBridge` 注册 `SIGTERM` / `SIGINT` / `SIGHUP`，收到就 `child.kill(同款信号)`
转发上游；另起 3 秒兜底定时器（`unref()`，不钉住事件循环），到时上游还活着就
`process.exit(143)` —— 绝不用 SIGKILL 直接杀，迁移不到就只能升级成超时兜底。
上游一退，桥按 `exit` 的原始映射返回（被信号杀掉时是 1）。

**实测（修复后）**：同样的 `sleep 33` 实验，`kill -TERM` 后 2 秒内 `pgrep` 无结果；
换一个 `trap "" TERM` 的上游，桥在 **3064ms** 后以 **143** 退出（日志：`上游在 3000ms 内未响应 SIGTERM，强制结束`）。

**回归**：`plugin/bin/bridge.test.mjs` 的「桥被 SIGTERM 时把上游子进程一起带走」真起进程
（临时 sleeper 写 pid 文件 → kill 桥 → 轮询 `kill(pid,0)` 抛 ESRCH），不做 mock。
同一轮还把 spawn 失败（ENOENT 只打日志、`exit` 的 Promise 最终给 0）改成 **127**，
免得宿主把「启动失败」当成「会话正常结束」。

---

## 八、插件页布局

### 28. 插件页布局顺序由宿主固定，插件只能用 CSS `order` 换位

**事实（2026-12-07 读宿主源码确认）**：`dsh-client-ui-plugin-manager` **0.2.2-rc.5** 的
`lib/client.js` 里，`PackageDetail` 的顺序是写死的，插件无法通过 slot 参与排序：

```js
jsxs('div', { className: css.detail, 'data-plugin-detail': pkg.name, children: [...] })
jsxs('div', { className: css.detailSections, children: [
  detail,                       // ← 说明（DETAIL.zh.md：已知限制等长文）
  configured ? jsx('section', { 'data-plugin-config': true,
    children: renderSlot('plugins.bundle.config', ...) }) : null,   // ← 配置槽
  RowsSection, VersionSection, SourceSection, renderSlot('plugins.detail.section')
]})
```

`.detailSections` 是 `flex-direction: column; gap: 32px; display: flex`，所以配置槽与
`data-plugin-rows` 那一节都只是它的普通 flex 子项 —— 改 `order` 就能换位。
`RowsSection` 同样带宿主属性（`section[data-plugin-rows]`，就是页面上「包含的组件 /
豆包 ACP 接入 / 运行中 + 开关」那一行）。

**做法**：`plugin/client/client.js` 在 `apply()` 里幂等插一条作用域 CSS，两个钩子一起用
（配置区排最前、组件/状态行紧随其后）：

```css
[data-plugin-detail="dsh-doubao-acp"] [data-plugin-config] { order: -2; }
[data-plugin-detail="dsh-doubao-acp"] [data-plugin-rows]   { order: -1; }
```

实测视觉顺序（2026-12-07，真实 Chrome 布局引擎探针）：

```
cfg(order=-2) → rows(order=-1) → detail(order=0) → version(order=0) → source(order=0)
```

即：模型/强度 → 组件+状态+开关 → 已知限制说明 → 版本 → 来源。

选择器里的两段都是**宿主属性**：`data-plugin-detail` 的值就是包名（`pkg.name`），
`data-plugin-config` 只出现在配置槽 section 上，`data-plugin-rows` 只出现在 `RowsSection` 上。

**风险**：宿主若改属性名或把这两节塞进外层容器，对应规则就不命中 ——
**失效方式只是那一节退回原位置（说明在前），不会崩，也不影响选择器功能**。
排查时先在插件详情页看 `[data-plugin-detail]` 里实际是什么值，再核对宿主 `lib/client.js`。

**回归**：`plugin/client/picker.test.mjs` 用最小 `document` 桩（不引 jsdom）断言
「恰好 1 个 `<style>`、文本同时含 `[data-plugin-config] { order: -2; }` 与
`[data-plugin-rows] { order: -1; }`、重复挂载仍只有 1 个」；
去掉 `ensureLayoutStyle()` 调用、或删掉去重分支，都会立刻转红。



---

## 九、2026-12-08 新项目实测：provider 路线（探针 A/B/C/D）

以下全部在 `/tmp/doubao-link-probes` 副本里跑，命令都是
`env -i HOME=… PATH=… doubao acp serve` + 手写 ndjson JSON-RPC 客户端，
原始报文见各条的「证据」。

### 31. 探针 A：豆包 ACP **不会**产出 host-executed tool-call（定论）

三组对照（同一会话、同一模型 DeepSeek V4.1 Flash）：

| 试法 | 结果 |
|---|---|
| `session/prompt` 带 `tools:[{name:'echo',inputSchema:…}]` | **不报错、也不生效**：模型说「我这里没有名为 `echo` 的工具（工具列表里不存在这一项，用工具检索也没有匹配到）」 |
| 同一要求，不带 `tools` | 行为同上，最后直接 `Tool "echo" was not found or is not available` |
| 让它读真实文件 | `tool_call`(read, in_progress) → `tool_call_update`(completed, `rawOutput` 是文件内容) → 正文 |

结论：**工具由豆包自己的运行时执行**，宿主只有「许可」与「旁观」两个角色：

```json
{"id":0,"method":"session/request_permission","params":{
  "toolCall":{"title":"Bash","kind":"execute","rawInput":{"command":"echo \"PROBE-A-ECHO\""}},
  "options":[{"optionId":"allow_once","kind":"allow_once"},{"optionId":"reject_once","kind":"reject_once"}]}}
```

**后果**：`GenerateOptions.tools` 在这条路线上只是声明，DSH 的工具循环不会被执行；
adapter **绝不能**把 `tool_call` 翻成 DSH 的 `tool-call` 块 —— 那会让宿主对已经执行过的
Bash/Write 再执行一次。要真喂工具，只有反向 MCP（见 #34）。

### 32. `session/prompt` 的 `tools` 字段既不校验也不生效

传了不会 `-32602`，也不会进模型的工具表。**别指望用它做工具注入**；要注入只有
`session/new` 的 `mcpServers`。

### 33. 工具元数据在 2.39.2 上已经不算「粗」——#6 的旧结论过期

实测拿到的 `title` 是真实文案（`正在读取 hello.txt`、`已读取 hello.txt`、`等待 12 秒`、
`Write`、`Edit`），`kind` 分得出 `read` / `execute` / `edit` / `other`。
**没有**再出现「title 恒为『继续处理任务』、kind 恒为 read」。旧记录保留作历史，
新代码不要按旧假设写死。

### 34. 探针 B：反向 MCP **可用**——推翻 #7 的 `HELPER_UNAVAILABLE`

`session/new` 传非空 `mcpServers`，本机成功拉起一个零依赖 stdio MCP server：

```json
{"name":"dsh-probe","type":"stdio","command":"/usr/local/bin/node",  // 必须是绝对可执行路径
 "args":["/tmp/…/mcp-echo-server.mjs"],"env":[{"name":"PROBE_TAG","value":"b2"}]}
```

服务端 marker 文件记录到的完整生命周期：

```
launch pid=2149552 at=…            ← 真的被拉起
request server/discover            ← 豆包扩展请求（未知方法回 -32601 也不影响）
request initialize  protocolVersion=2025-11-25 clientInfo={"name":"rmcp","version":"3.2.0"}
notify  notifications/initialized
request tools/list
request tools/call {"name":"echo","arguments":{"text":"MCP-PROBE-9002"}}   ← 模型真的调用了
```

模型侧看到的名字是 `mcp__acp_<hash>__echo`，但 `tools/call` 里回的是**原名** `echo`，
所以桥不需要剥前缀。豆包源码（`resources/js_app/entry-cli-router/main.js`）里
`tj()` 的校验也印证了三条硬约束：**只支持 stdio**、`command` 必须是绝对路径、
`env` 必须是 `[{name,value}]` 数组。

**后果**：AGY 那套「反向 MCP 桥 + 宿主执行工具」在豆包上是可行的，只是还没实现（见 ROADMAP）。

### 35. 探针 C1：`session/cancel` 可靠，会话还能继续用

在 `session/prompt` 在途时发通知 `session/cancel`：prompt 在 **3.0s 发出、4.05s 收到**
`{"stopReason":"cancelled"}`，且此前没有任何正文输出。取消后同一会话可继续发下一轮。

### 36. 探针 C2：同一会话不能并发 prompt，且**不排队**

第二条并发 `session/prompt` 立刻（506ms）回：

```json
{"code":-32901,"message":"The session is busy.","data":{"reason":"session_busy"}}
```

**后果**：adapter 必须自己串行（每个会话一把互斥锁）；辅助调用（标题/压缩）要么另起会话，
要么明确报 `SESSION_BUSY`。不能指望服务端排队。

### 37. 探针 C3：`session/load` 能跨进程恢复历史，但会**回放整段历史**

新进程 `session/load {sessionId, cwd, mcpServers:[]}` → 先把历史逐条以 `session/update`
回放（`user_message_chunk` / `tool_call` / `agent_message_chunk`），然后才返回
`{modes, configOptions, models, _meta}`。**返回里没有 `sessionId`**（要用入参那个）。
随后问「我上一轮让你执行了什么」答对（`sleep 12`）。

**后果**：续聊只要进程活着就不需要 `load`；若用 `load`，必须忽略回放出来的 update，
否则会把历史当成本轮输出再发一遍。

### 38. 探针 D：`doubao -p` 必须重定向 stdin，否则挂住；且**没有 usage**

- 直接 `doubao -p …`（stdin 继承）在 180s 内无输出，被 timeout 杀掉，只留
  `{"type":"result","subtype":"error_during_execution","errors":["操作已取消。"]}`。
  加 `</dev/null` 后**秒回**。要在自动化里跑 `-p`，必须显式重定向 stdin。
- `--output-format stream-json` 有结构化事件：`system` / `assistant`（含 `tool_use`，
  例如 `Bash` 的 `input.command`）/ `user`（`tool_result`，证明工具是豆包自己执行的）/
  `stream_event`（`text_delta`）/ `result`。
- 但 `json` 与 `stream-json` 的结果里**没有任何 token/usage 字段**
  （`tool_calls: []`、`tool_calls_truncated` 之外没有计量）。

**后果**：路线锁定 `acp serve`（有增量、有 stopReason、有许可回调），`usage` 只能省略。

### 39. ACP 不报 token 用量

服务端 schema 里声明了 `usage_update` 这个 sessionUpdate 类型，但实测整轮**从未发出**。
adapter 因此不发 `usage` 块（契约允许省略；不要造数字）。

### 40. `_ext/session/executing_session` 不是「外部执行工具」的扩展

`initialize` 的 `agentCapabilities._meta` 会宣告 `{"_ext/session/executing_session":{"v":1}}`，
容易误读成「宿主可执行会话」。源码里它只是一个查询方法：

```js
.onRequest("_ext/session/executing_session", es, () => { … return {hasExecutingSession, sessionId, title} })
```

即「当前有没有会话在跑」，给客户端做忙碌指示。**与工具执行无关**。

### 41. adapter 实现要点（可直接复用）

- 握手 `clientInfo` 用 `{name:'dsh-doubao-link', version:'0.1.0'}`，name/version 都是字符串（#1）。
- 模型/强度用 argv `--model <id> --effort <x>`（flag 模式），进程一起来就是目标模型（#17b）。
- 续聊按「已发送消息 id 集合」算增量：前缀对得上只发尾部；对不上（压缩/重放/换 provider）
  就重开 ACP 会话并重灌整段转录。
- 许可策略默认 `auto-read`：`kind` 属于 `read/search/fetch/think` 才放行，
  `edit/execute/…` 一律 `reject_once`；`allow-all` 才全放行。
- `finish` 只会是 `stop` / `max-tokens` / `aborted` / `error`；**永远不会是 `tool-calls`**。
- 空回复（无任何内容块 + `end_turn`）按 `EMPTY_RESPONSE` 报错。
- 取消：先 `session/cancel`，等 `cancelled` 收尾；`cancelGraceMs` 内不响应才关掉该会话。

### 42. 宿主在 `registerAdapter()` 当场就要整套 adapter 方法，缺一个整条 provider 不激活

第一次装进 web profile，启动日志只有一行：

```
dsh: warning: 1 entry did not activate
dsh-doubao-link (dsh-doubao-link): TypeError: adapter.providerRetryPolicy is not a function
    at Proxy.prepareRoutes (.../dsh-llm/lib/index.js:1982:33)
    at Proxy.registerAdapter (.../dsh-llm/lib/index.js:1951:29)
```

`prepareRoutes` 会立刻调 `adapter.providerInfo()` 和 `adapter.providerRetryPolicy()`；
运行期还会调 `imageRequestPricing` / `imageRequestTarget` / `prepareCall` /
`listModels` / `resolveModel`。裸类（不继承 `LlmAdapter`）必须把这 8 个都实现，
否则不是「少个可选功能」，而是**整条路由不挂载**，且只在启动日志里留一行 warning。

现在 `DoubaoAdapter` 已补齐这 8 个方法（`test/adapter.test.mjs` 里有专门的形状测试），
`providerRetryPolicy` 返回 `undefined` 交回 DSH 默认策略。

### 43. `link:` 安装的插件必须自带 `dependencies`，peer 不会从宿主解析

`dsh plugin --profile web add link:/home/lee/share/doubao-link` 能装上、能合成配置，
但 pnpm 明确警告：

```
The linked in dependency will not resolve the peer dependencies from the target node_modules.
```

实测后果：`src/index.js` 里 `import z from '@deepseek-ai/schemastery'` 直接
`ERR_MODULE_NOT_FOUND`（插件目录没有 node_modules，向上也找不到宿主那份）。
修法：把它放进 **dependencies**（不是 peer）并在插件目录里 `npm install`；
`react` / `@deepseek-ai/cordis` / `@deepseek-ai/dsh-llm` 这类只在运行时由宿主提供的，
留在 peerDependencies 即可（我们并不 import 它们）。

### 44. 真宿主验收可以不开 GUI：隔离 profile + `dsh headless`

本机没有浏览器自动化（BUA 未初始化、桌面 GUI 不支持），所以用
`DSH_HOME=/tmp/dsh-verify` + 一个从 `headless` 模板复制出来的 `verify` profile：

```
DSH_HOME=/tmp/dsh-verify dsh plugin --profile verify add link:/home/lee/share/doubao-link
DSH_HOME=/tmp/dsh-verify dsh --profile verify --patch model.patch.yml "用一句话回答：1+1等于几"
```

`--patch` 只需把 `agent-default-model` 的 `provider/model` 指到 doubao。
这条路径能真跑 agent loop（会话 cwd、resolveModel、stream、工具许可、取消），
比手点界面更能证明链路；GUI 只额外验证「选择器渲染」这一层。

### 45. 压缩后不要重开会话；工具说明要按文案去重

两个在真机上观察到、已修掉的行为：

1. **工具说明刷屏**：豆包会把同类动作拆成多个 `toolCallId`（`继续处理任务中` 连刷 5 行，
   见 `real-turns.mjs` 的 turn4）。现在按**文案**去重（`emittedToolLabels`），
   同一条说明只显示第一次；不同文件/不同命令的说明仍然各自显示。
2. **压缩就丢会话**：原先「前缀对不上 → 重开 ACP 会话 → 重灌整段」，压缩每发生一次就断一次。
   但 DSH 压缩的形态是「头部插入一条摘要（新 id）+ 尾部保留已发过的消息」，
   所以改成先找 `lastKnownIndex`：尾部还有我们发过的消息就**沿用会话、只发新增**，
   一条都对不上（换 provider / 会话换血）才重开。
   测试见 `test/stream.test.mjs` 的「压缩后不重开会话」。

### 46. `allow-all` 实测：豆包自己写文件成功，DSH 审批层不参与

用户 2026-12-08 决策把默认档切到 `allow-all`。真宿主（隔离 profile）验证：

```
$ cd /tmp/doubao-allowall && dsh --profile verify ... "新建 allow-all.txt 写 ALLOW-ALL-OK"
【豆包工具】Write（edit）
【豆包工具】正在读取 allow-all.txt（read）
已在 /tmp/doubao-allowall 目录下创建 allow-all.txt，其中只写入了一行“ALLOW-ALL-OK”
$ cat allow-all.txt  → ALLOW-ALL-OK
[perm] edit Write → allow_once
```

要点：写入是**豆包自己**的 Write 工具做的，DSH 那层只收到一条许可请求并被我们自动放行；
所以这个档位下 DSH 的审批、沙箱、工具日志**都不适用**。想恢复守卫用
`DSH_DOUBAO_LINK_PERMISSION_POLICY=auto-read`（写/执行会被拒），或 `reject`（纯对话）。

### 47. 2026-12-08 复测：ACP/CLI 仍不报 token，也**没有任何积分/额度接口**

用户实测「DSH 能用豆包模型新建会话发指令」后，要求把积分与用量显示在输入框下方，
所以先把「能不能拿到真数」重新打一遍（doubao 2.39.2，账号 3303381505411575）：

1. **ACP 一整轮**（`session/new` → `session/prompt`「只回答两个字：你好」）：
   `session/update` 只出现 `available_commands_update` 和 `agent_message_chunk`，
   `session/prompt` 的 result 只有 `{"stopReason":"end_turn"}`。
   `session/new` 的 `configOptions` 只有 `_permissions` 与 `model` —— 没有额度/用量字段。
2. **非交互调用** `doubao -p "..." --json`：result 只有
   `type/content/log_id/message_id/tool_calls/tool_calls_truncated`，没有 usage、没有耗时、没有积分。
3. **CLI 二进制**（`~/.local/share/doubao_cli/app/current/doubao`，85 MB）里检索
   `积分 / credit / Credits / 额度 / 余额 / quota / balance`：只命中无关的 Rust/ICU 符号；
   API 域名只有 `accounts.doubao.com`（登录）、`api-normal.doubao.com`（告警/设备注册）、
   `www.doubao.com/alice/...`（office/skills/resource），**没有额度或积分查询端点**。
   账号信息端点 `passport/account/info/v2` 要 CLI 加密保存的登录态，本插件不碰。

结论：输入框下方的用量行只能给**估算**（字符启发式 + 宿主 token-meter 的上下文估算），
积分位置显示「未提供」；不虚构数字，也不向宿主流 `usage`（那会污染上下文压力/压缩决策）。
想折算积分只能在插件配置里显式填 `creditPerKToken`，界面上标「估」。

### 49. 2026-12-08 反向 MCP 桥在真实 DSH 里跑通（含一个关键坑）

在隔离 profile（`DSH_HOME=/tmp/dsh-doubao-test`，`agent-default-model` 临时改成豆包）里用豆包模型跑：

> 「请调用名为 dsh 的 MCP 服务器里的 read 工具，读取 package.json 的 version，不要用内置 Read」

结果：

```
[pool] mcpServers=[{"name":"dsh","type":"stdio",command:<doubao 自带 node>,args:[mcp-server.mjs],env:[...]}]
[pool] mcpServers=[]
【豆包工具】搜索相关工具（other）
【豆包工具】dsh / read（other）
…version 是 0.1.0
```

结论：

1. **桥闭环成立**：豆包发 `dsh / read` → 插件回调 `ctx.tools.execute` → 宿主真读文件 → 结果回给豆包。
   这条调用发生在“模型步骤之外”，但 `ctx.get('tools').execute({calls,cwd,signal,agent})` 可用。
2. **关键坑：辅助回合会清空主回合的工具清单**。DSH 生成标题时也会调 `stream()`，`sessionId` 相同、
   `tools` 为空；原实现用 `sessionId` 当桥 key，于是 `setStepTools(sessionId, undefined)` 把主回合的
   `read` 清掉了，豆包随后报“本轮没有 MCP 工具”。
   修法：桥只接主回合（`purpose === '' || 'main'`），标题/摘要不接桥。
3. **另一个坑：MCP 的 node 绝对路径**。`process.execPath` 在 DSH 里可能指向沙箱内的 node；
   豆包在它自己的沙箱里拉 MCP server 时未必能执行。实测这条路径当前可用，但换环境要留意。
4. **内置 Read 挡不住**：它不触发 `session/request_permission`，`auto-read`/`reject` 都拦不住，
   豆包会优先用内置 Read。桥的价值在写/命令这类会触发许可的动作，以及让 DSH 拿到执行权。
5. 桥的 MCP server 由豆包拉起，不是 DSH 直接起；桥 HTTP 监听在宿主进程里，token 只通过 env 传给子进程。

### 50. 2026-12-08 工具卡：不要伪造 tool/call，改用 plugin 记录

试过给 `tools.execute` 传 `log: {turn, step}`，让管线写标准 `tool/call` / `tool/result`，
结果踩了两层坑：

1. `calls` 里必须用 `id`、`arguments` 必须是 JSON 字符串；写成 `callId` + 对象会报
   `session event "tool/call" carries non-JSON-serializable data`。
2. 就算写进去，会话也会被判 corrupt：
   `tool/call ... has no advertised tool lifecycle`。标准生命周期要求前一条 assistant
   message 的 `content` 里带同名同 id 的 `tool-call` 块；桥的执行发生在模型步骤之外，
   伪造 assistant 块又会让 agent loop 再执行一次，造成双写。

正确做法（已落地）：

- 宿主用 `appendPluginRecord(agent.session, 'plugin:dsh-doubao-link/tool-call', {...})`
  写 `ignorable` 记录，读回时旧版本直接保留并跳过，不会破坏 resume。
- 浏览器侧 `ctx.uiConversation.events.register()` 注册 `doubao-tool` 聊天节点，
  match 两条 plugin 记录，按 id 合并成卡片。
- `appendPluginRecord` 必须来自 DSH 自己那份 `@deepseek-ai/dsh-session`；外链插件解析
  不到时，用 `createRequire(realpathSync(process.argv[1]))` 从 dsh bin 的根解析。

实测：

- `write` 经 MCP 桥落盘 `/tmp/doubao-write-test/bridge.txt`，内容 `BRIDGE-WRITE-OK`；
- `edit` 改成 `BRIDGE-EDIT-OK`，回读一致；
- 会话日志里能看到 `plugin:dsh-doubao-link/tool-call` / `tool-result`，`--session-id` 续跑正常。
- 审批实测：`--permission-mode workspace-write --approval-policy ask` 下，桥接 `write` 返回
  `permission_denied`、Bash 返回 `client denied`，文件没有创建。说明桥没有绕过 DSH 审批；
  headless 没有审批应答者时 fail closed，浏览器端应由审批弹窗接住。

### 51. 2026-12-08 桥来源工具标题的真实形态（导致「卡片 + 文本行」重复）

开桥后同一次 MCP 调用会在聊天流里出现两遍：一张卡片，外加一行 `【豆包工具】…`。
原因不是卡片写错，而是过滤条件写窄了。

**真机报文（`dsh --profile t` 实测，桥开启、`auto-read`）：**

```
[dsh-doubao-link] [perm] other dsh / read → allow_once
【豆包工具】正在使用mcp__acp_8314b75621ac3973__read（read）
```

同一件事在三个地方有三个标题：

| 位置 | 标题形态 |
|---|---|
| `session/update` 的 `tool_call` | `正在使用mcp__acp_<hash>__read`（`mcp__` 在句中，前缀是中文动词） |
| `session/request_permission` | `dsh / read`（`服务器名 / 工具名`） |
| 模型自己复述时 | `mcp__acp_<hash>__read`（开头就是 `mcp__`） |

**修法**：`isBridgeToolCall(title, serverName)` 认两种特征 —— 标题里任意位置出现
`mcp__<server>__<tool>`，或标题以 `<serverName> / ` 开头。只判断「以 `mcp__` 开头」会漏掉第一种。

**修后真机输出**（同一条 prompt）：

```
【豆包工具】搜索相关工具（other）

已通过 DSH MCP 服务器的 `read` 工具读取（未使用内置 Read）。
version = 0.1.0
```

桥来源的那一行消失，卡片仍在；`搜索相关工具` 是豆包自己的工具检索步骤，保留是对的。

### 52. 2026-12-08 豆包能不能收图：ACP 不行，Read 行

用户反馈「指令框选 DeepSeek 能发图，选豆包不能」。先分清两层：

**协议层：`session/prompt` 明确拒收图片**（`doubao 2.39.2`，实测）

```
initialize → agentCapabilities.promptCapabilities = {}
session/prompt with [{type:'image', mimeType:'image/png', data:<1x1 png>}]
→ {"code":-32602,"message":"Invalid params: Unsupported prompt content: image"}
```

所以声明 `inputModalities: ['text']` 时界面禁掉附件是对的；放开而不处理，只会让请求报错。

**能力层：豆包的 `Read` 有真实视觉**（同一版 CLI，纯文本 prompt 让它读文件）

```
[tool] 正在读取 probe-text.png
KIWI-9182                                    ← 图上文字，读对

[tool] 正在读取 probe-visual.png
- 背景：深蓝色（接近 #1B3A8C）
- 中间：实心圆形，明黄色，占画面高度约三分之二
- 底部：白色斜体大写 "HELLO-DSH"
```

颜色、形状、相对位置、文字都对，不是 OCR 打补丁。

**落地方案：声明 image → 落盘 → 让模型自己 Read**

1. `resolveModel.inputModalities = ['text','image']`（界面才允许拖图/粘贴）；
2. `stream` 里把 `ImageBlock` 换成文本：`ctx.attachments.imageHostPath(ref)` 取宿主上的归一化文件，
   复制到会话工作目录 `.doubao-attachments/image-<hash>.<ext>`，
   文本写成「已保存到 <路径>，请先用文件读取工具查看这张图」；
3. 原文本块保留，绝不把 `image` 块发给 ACP。

**真机验证**（真 adapter + 真豆包 + 真 ACP，`/tmp/probe-visual.png`）：

```
[log] [image] 1 张图片落盘
[log] [perm] execute Bash → reject_once        ← auto-read 策略只放行只读工具
【豆包工具】正在读取 image-38b1f9c18f6b.png（read）
背景：深蓝色；中间：亮黄色正圆；底部：白色斜体大写 "HELLO-DSH"
FINISH {"kind":"stop"} 41.6s
```

落盘产物：`.doubao-attachments/image-38b1f9c18f6b.png`（11794 字节，与源一致）。

**注意**：

- 同一 attachmentId 复用同一个文件名，重复发同一张图不会堆文件。
- 附件取不到（`imageHostPath` 返回空）时降级成「没有本地副本，请重发」，不抛异常、不假装看过。
- 工作目录会多出 `.doubao-attachments/`，建议在该项目的 `.gitignore` 里加一行。
- 延迟比纯文本高（多一次读图工具往返），大图更明显。

### 53. 2026-12-08 「模型列表变少」：目录读超时后静默落兜底，还被缓存钉了 5 分钟

用户报「doubao-link 模型列表变少」，截图里 Doubao 组只剩 8 项。核对下来模型一个没丢，
是目录读取失败后退回了 `catalog.mjs` 里写死的 `FALLBACK_MODELS`（2026-12-07 快照）。

**怎么一眼认出是兜底而不是真的少**：兜底里 Kimi 叫「Kimi K3」，在线目录已经是
「Kimi K3.1 Pro / 高速」，且没有「豆包 2.1 Lite」「Doubao 2.1 Turbo」。

**根因链**：

1. `catalogTimeoutMs` 原默认 20 秒 —— `listModelsDetailed` 一次读不到就回落静态清单。
2. 同时段崩溃监控注册坏掉（见上一轮排查）：每个 `doubao` 进程启动先空转 25 秒
   （`registration end, connected=0 ... elapsed_ms=25023`），20 秒必超时。
3. `dsh web` 于 14:49:31 重启，第一次拉目录就落在这个窗口（14:50–15:08 全是 25 秒失败，
   `/tmp/dcli-1000/crash-handler-825672022.sock` 15:08 才恢复）。
4. `listModels` 把兜底结果按 5 分钟缓存，且 `modelCatalog` 的 `error` 被直接丢弃，日志里零线索。

**实测（改后，沙箱外以真实用户身份）**：

```text
models= 18 listMs= 585 resolveAllMs= 1
```

`resolveAllMs=1` 是关键：改前 `resolveModel` 每次都重跑 CLI，宿主构建选择器会对每个模型调用一次，
18 个模型 = 一次打开起 19 个 `doubao model list`，并发抢 RuntimeLock（报「请关闭其他 Doubao CLI 实例」）。

**改法（三条）**：

- 兜底清单只缓存 30 秒（`FALLBACK_CACHE_TTL_MS`），在线清单仍 5 分钟；
- 落兜底打一行 `[catalog] 回落静态清单（原因）`，不再静默；
- `catalogTimeoutMs` 默认 45 秒；`resolveModel` 复用 `listModels` 的目录缓存（只重读「缓存里没有的模型」）。

**教训**：把「读不到」和「真的少」分开表达。任何兜底路径都要有日志和短 TTL，
否则一次瞬时故障会被缓存伪装成产品变化。

**补记（22:41）：45 秒修了六小时，但真机上一直是 20 秒**

改完 schema、文档、测试都写着 45 秒，唯独 `cordis.patch.yml` 里还留着显式注入：

```yaml
catalogTimeoutMs: !!js "Number(process.env.DSH_DOUBAO_LINK_CATALOG_TIMEOUT_MS ?? 20000)"
```

patch 的值会**覆盖 schema 的 `default(45000)`**，而环境里没有设 `DSH_DOUBAO_LINK_CATALOG_TIMEOUT_MS`，
所以运行时生效的仍是 20 秒 —— 下次豆包再空转 25 秒，模型列表还是缩成 8 个，而且三条防线全都看不出来：

- schema 正确、文档正确、单测绿（单测直接构造 config，不读 patch）；
- 启动日志只在「读目录超过 300ms」时打一行，20 秒和 45 秒都超阈值，字面上分不出差别。

已改：patch 那行改成 `?? 45000`，并新增 `test/config-drift.test.mjs` 两例守卫 ——
从 patch 里解析出兜底值，断言它等于 `Config.dict.catalogTimeoutMs.meta.default`（45000）且 >25000。
这样以后再有人只改 schema 或只改 patch，`npm test` 会直接红。

**教训**：默认值有两处来源（schema default 与 patch 显式注入）时，必须有一条测试把两处钉在一起。
「文档写了」「单测过了」都不等于「运行时生效」，后者只能靠读取真实配置来源来验证。

另外一个同类残留（未改）：`src/doubao/catalog.mjs:127` 的 `options.timeoutMs ?? 20_000`。
生产路径上 `adapter.readCatalog` 总会传一个有限数值，所以碰不到；但任何直接调用
`modelCatalog()` 的新代码都会默默拿到 20 秒。要改就是一行，等确认后一起动。

### 54. 2026-12-08 「慢」的两层原因：25 秒是故障窗口，4–7 秒是后端首字

**结论先说**：插件层的等待只剩 0.3 秒，用户感到的慢是豆包后端出首字。

**实测一：`initialize`（7 次，干净子进程，`doubao acp serve`）**

```text
277 / 325 / 286 / 320 / 264 / 333 / 274 ms
```

之前记录的 25.3 秒（LESSONS #53）只出现在崩溃监控注册坏掉的窗口，不是每次都要付。
所以「每轮多 25 秒」这个前提当时就对不上体感；预热仍是廉价保险，但不是解药。

**实测二：原始 ACP 一轮（`--model person-deepseek-v4-1-flash-261017`，3 次）**

```text
initialize 274ms  session/new 686ms  首字 4222ms  整轮 5993ms
initialize 274ms  session/new 686ms  首字 5672ms  整轮 7401ms
initialize 274ms  session/new 686ms  首字 7505ms  整轮 9341ms
```

**实测三：经 adapter（预热后热通道，1 次）**

```text
warm 277ms  首字 8118ms  整轮 9864ms
```

落在原始 ACP 的区间内 → 插件层没有额外等待，慢在模型后端。

**图片的 4–7 秒**：是豆包自己 `Read` 一次落盘文件（一次工具往返），不是传输。
尺寸无关（400×200 14.8s vs 1600×1000 12.3s），所以不要做降采样。

**预热实现（`warmStart`，默认开）**

- `pool._start` = spawn + `initialize`（这才是冷启动），`_openSession` = `session/new`；
- `warm()` 只留 1 条备用通道（`_spares`），按 `model + effort` 精确匹配，`sweep` 与 `disposeAll` 一起回收；
- `acquire` 时若同模型正在预热，**等它**，不另起一条（否则第一条消息会变成两倍慢）；
- `adapter.resolveModel` 末尾触发预热，借宿主选模型必然调它的时机把冷启动藏到后台。

**踩坑（测试挂起 124）**：`resolveModel` 会真的 `spawn` 系统 `doubao`。`test/adapter.test.mjs` 里
两处 `getConfig` 漏了 `warmStart: false`，`npm test` 就卡住不退出（不是断言失败，是进程不退）。
凡是构造 adapter 的测试，`getConfig` 必须带 `warmStart: false`。

### 55. 2026-12-08 切模型慢不慢：实测 1 秒，日志位置无关

**问题**：界面在豆包组下切换模型「要很久」，怀疑豆包 CLI 启动变慢，怀疑跟把 dsh 日志挪到 `~/share/logs` 有关。

**实测（本地 adapter 直调，warmStart=true）**

```text
首次 listModels（真跑 doubao model list） 761ms  18 个模型
第二次 listModels（命中缓存）              0ms
resolveModel 逐个                         4 / 0 / 0 / 0 ms
新通道 spawn→initialize                   300ms（9 / medium）
```

CLI 自身的崩溃监控注册（`~/.local/share/doubao_cli/logs`）：

```text
registration end, connected=1 attempts=1 elapsed_ms=37 / 59 / 39 / 61 / 37 / 27
```

**日志位置无关的三个证据**

1. `~/share/logs/dsh-web.log` 只有 **4.0K**（`.prev` 也是 4.0K）—— 只是把 dsh 的 stdout 重定向过去，写日志的开销可以忽略。
2. 豆包 CLI 不写这个文件；它自己的日志在 `~/.local/share/doubao_cli/logs/{native,agent_infra,bdms}`（native 81M）。
3. 换日志位置只改了 `launcher.sh` 的重定向目标，不改变 spawn、环境变量或工作目录；`initialize` 仍是 0.27–0.33 秒。

**慢只可能出在这三处，且都能从日志认出来**

- `[catalog] 读目录用时 …ms` 接近 25 秒 → 崩溃监控注册故障窗口（#53），不是常态；
- `[pool] 新通道 spawn→initialize …ms` → 超过 1 秒才算异常；
- `[model] resolve … 用时 …ms` → 正常 0–4ms。

**这轮为此加的东西**

- `src/adapter.js`：`_catalog` 记缓存命中/读目录用时；`resolveModel` 记耗时（>300ms 走常开日志，其余只在 debug）。
- `src/doubao/pool.mjs`：`_start` 记 spawn→initialize 用时（唯一真正耗时的步骤）。
- `prefetchModels`（默认 `true`）：插件启动就读一次目录，首次打开选择器不再等那 761ms。

### 56. 2026-12-08 侧栏终端「一直重新连接」：包装层把 `attach` 的 invocation 绑死了

**症状**：点面板上的「重新连接」没反应；新开终端标签报红色 `终端错误：Terminal attachment requires a Remote invocation`。

**根因链**：

1. web profile 装了 `dsh-remote-local-plugin@0.8.23`，它停用 DSH 原生终端控制器、换成自己的 fork，并覆盖
   `terminalController` 的方法（`~/.dsh/profiles/web/node_modules/dsh-remote-local-plugin/lib/index.js` 第 3042 行起）。
2. 覆盖时写的是 `attach: controller.attach.bind(controller)` —— `this` 被钉死成注入的子上下文服务实例。
3. DSH 网关是**每次 Remote 调用才临时挂一个带 `invocation` 的 Context**；`bind` 之后 `this.ctx?.invocation`
   永远是 `undefined`，原生 `attach`（`dsh-api-terminal-controller/src/index.ts:331`）于是抛
   `Terminal attachment requires a Remote invocation`。
4. `list` / `create` / `watch` 都不读 `invocation.uplink`，所以只有「连上去」这一步失败 ——
   这正好解释「标签建得出来、但一直停在重新连接」。

**为什么只有本地会话中招**：本地分支走的正是被 bind 过的原生 `attach`；远程分支另走插件自己的通道。
而 `~/.dsh/remote/hosts.json` 根本不存在，等于没配任何远程主机，插件唯一的实际作用就是这条补丁。

**版本前提**：插件 README 写的是「只支持 0.2.2-rc.3」，本机是 **rc.5**。这类「换个 `this` 就换语义」的
包装补丁，在内核漂移下最先失效。

**处理（已做）**

1. 从 `~/.dsh/profiles/web/package.json` 的 `dsh.profile.bundles` 移除 `dsh-remote-local-plugin`，
   备份 `package.json.bak-20261208`；
2. 它的 `cordis.patch.yml` 随之不再生效：原生 `terminal-controller` 行自动恢复，fork 行
   （`terminal-controller-remote`）一并消失，不会出现两个控制器抢同一个服务名；
   其余 8 个插件的 patch 逐个查过，没有别处再禁用原生控制器；
3. `launcher.sh 7` 停 → `launcher.sh 3` 起（会换 token，页面要用新地址重开）。旧 shell 随进程结束，
   终端配额回到 0/8。

**验证**：启动日志（`~/share/logs/dsh-web.log`）里没有任何 `terminal` / `attach` 报错，新开标签直接出提示符。

**如果以后要 SSH 远程开发**：别直接移除插件，改成不绑定的调用
（`original.attach.call(this, agent, id, signal)`），或等上游按 rc.5 修 —— 插件升级会覆盖手改。

**一般教训**：凡是把服务方法 `bind` 死的包装层，都会切断「每次调用现挂的 Context」。DSH 的
`invocation` / `uplink` 正是这么传的，所以会出现「`list` 能过、`attach` 必炸」这种一半正常的假象。

### 57. 2026-12-08 图片「没有可读取的本地副本」：未 inject 的服务属性会抛错，被 catch 吞成 undefined（**已修 16:05，真机验收 19:07**）

**症状**：拖图/粘贴后助手回「这张图没有可读取的本地副本（附件存取不可用）」，但附件对象真实存在于
`~/.dsh/attachments/v1/objects/`（本轮那张 `sha256:adc47076…` 的 2609×1606 webp 能正常读出来）。

**根因**：`src/index.js:231` 的 `resolveImagePath` 直接读 `ctx.attachments?.imageHostPath(ref)`，
而插件 `inject = ['llm']`：

- cordis 对**未声明 inject 的服务属性读取会抛错**：`cannot get property "attachments" without inject`
  （`@deepseek-ai/cordis` 的 `src/reflect.ts:152`）。**可选链 `?.` 挡不住** —— 抛错发生在 getter 里，
  不是返回 undefined；
- 这个错被同函数的 `try/catch` 吞掉，`debug` 未开时也不写日志，于是每张图都静默降级成「请重发」。

**为什么 #52 的真机验证与 58 个测试都没抓到**：真机那次传的是现成文件 `/tmp/probe-visual.png`，
单元测试注入的是假 `resolveHostPath`，`ctx.attachments` 这条真实路径一次都没被走过。

**修法（已落地 16:05）**

`src/index.js` 抽出可测的 `imageHostPath(ctx, ref)`，只走 `ctx.get('attachments')`：

```js
export function imageHostPath(ctx, ref) {
  const attachments = typeof ctx?.get === 'function' ? ctx.get('attachments') : undefined
  return attachments?.imageHostPath(ref)
}
```

与本文件里 `sessions` / `tools` / `agents` 的取法一致；官方 `dsh-acp` 用的也是
`ctx.get('attachments')`（`dsh-acp/src/content.ts:94`）。另一条路是把 `inject` 改成
`['llm','attachments']`，但那是硬依赖，精简宿主里整条 provider 会不激活，所以没选。

**回归测试**（`test/image-inject.test.mjs`，4 例）：造一个 cordis 风格上下文 —— 属性读取直接抛
`without inject`、只有 `get('attachments')` 能用 —— 断言 `imageHostPath` 仍返回路径；另测
「无 `get`」「宿主没挂服务」两种情况都返回 `undefined` 而不是抛错。

```text
# node --test test/image-inject.test.mjs
tests 4 / pass 4 / fail 0
# npm test
tests 71 / pass 71 / fail 0      ← 67 + 新增 4
# npm run check                    exit 0
```

**验证边界（务必如实说）**：这一步是「代码路径 + 模拟 cordis 语义」的验证，真机发图要重启 `dsh web`
后由人拖一张图确认；别把单测通过写成「已真机验收」。

**真机验收（19:07 通过）**：用户重启后拖入一张 1594×1224 webp，插件落盘为
`.doubao-attachments/image-6f5476fa4a05.webp`（113002 字节、权限 0400），并把**真实宿主路径**写进消息文本；
前置 read 打开后内容与图上文字完全一致（`dsh-doubao-acp` 配置页、豆包模型 DeepSeek V4.1 Flash、
自检 ✓ 5 项 19:06）。`ctx.attachments.imageHostPath` 这段此前从未被真机走过的路径，至此闭环。

**教训**：`catch` 里静默降级会把「配置错误」伪装成「数据不存在」。任何兜底分支至少留一行日志，
否则它比故障本身更难查 —— 这次两张图都是这样丢的。测试要覆盖**真实注入点**，
不然像 #52 那样「传现成文件 + 假 resolveHostPath」会一路绿灯。

### 58. 2026-12-08 豆包冷启动 25 秒：崩溃监控注册耗尽预算的判定与恢复

**现象**：换模型、新开会话、页面第一次拉起豆包，都要先空白 **25 秒**才出东西。

**证据（`~/.local/share/doubao_cli/logs/native/doubao-20261208.log`，pid 40801）**

```text
 0.00s  registration begin, scope=crash-handler-825672022 startup_budget_ms=25000
 0.00s  stage=connect.absent errno=2 reason=No such file or directory
 5.04s  registration attempt, attempts=101 elapsed_ms=5037
15.11s  registration attempt, attempts=301 elapsed_ms=15113
25.04s  registration end, connected=0 attempts=497 elapsed_ms=25040
25.04s  entering command dispatch, role=frontend     ← 到这时才开始干正事
```

正常情况下这一步只要 57–100ms。同一天按小时统计 2192 次启动：`00:00–13:xx` 全成功，
`14:14:43` 起开始出现 `connected=0 / elapsed_ms=25023`，每次精确卡 25 秒。

**机制**：监控进程消失后，`/tmp/dcli-1000/crash-handler-825672022.sock` 没了，
但 `~/.local/share/doubao_cli/control/crash-handler-825672022.lock` 还留着 —— 新进程以为 monitor 还在，
每 5 秒一轮去连，连不上就在预算内一直重试，直到 25 秒耗尽才降级继续。

**连带影响**：`catalogTimeoutMs` 原默认 20 秒 < 25 秒 → 目录必超时 → 模型列表落兜底（#53），
所以「列表变少」和「启动慢」是同一个根因的两个面。

**恢复**

```bash
ls /tmp/dcli-1000/                                   # 没有 crash-handler-*.sock 就是它
pkill -f 'doubao_cli/app/current/doubao'             # 清掉所有残留实例（会结束正在跑的豆包会话）
doubao                                               # 只起一个，让它重新抢监控角色并绑 socket
grep "registration end, connected=" ~/.local/share/doubao_cli/logs/native/doubao-*.log | tail -3
```

判定：`connected=1 attempts=1` 且 `elapsed_ms` 个位到几十毫秒 = 正常；`connected=0 elapsed_ms≈25020` = 又空转了。
清理后仍不行，再删那个 0 字节的残留锁：`rm -f ~/.local/share/doubao_cli/control/crash-handler-825672022.lock`。

**本次闭环**：15:47 重启 `dsh web` 后 socket 重建，最近 6 次注册 1–35ms，`acp serve` 从 9 个降到 2 个；
插件侧也加了 45 秒超时兜住这个窗口（#53），所以即使再空转，也不会立刻缩水成 8 个模型。

### 59. 2026-12-08 上架市场的两条硬约束：索引只收 npm 包、仓库满 1 天

**现象（差点踩）**：README 列表条目已经写好，直觉是「开个 PR 就上架了」。实际上
`awesome-dsh-plugin` 有两套互不相干的数据源：

| 数据源 | 怎么进 | 收录条件 |
|---|---|---|
| README 列表（`README.md` / `README.zh.md`） | PR 加一个 `data/plugins/<owner>__<repo>.yml` | 仓库能装、描述属实、`dsh-plugin` topic、创建满 1 天 |
| 客户端「插件 → 发现 → 索引源」 | npm 包 `dsh-plugin-catalog` 里的 `index.json`（format 1） | **已在 npm 发布、有明确版本** |

也就是说：只投 PR 不发 npm，条目会出现在网页列表里，但市场里搜不到、装不上。官方原文是
「索引收录在 npm 上发布、有明确版本的插件；仅 GitHub 的条目仍可用每个插件旁边的命令安装」。

**CI 自动查的项（写死对照）**：`filename` = url 推出的 slug（`owner__repo.yml`）；`url` 必须是
`https://github.com/owner/repo`；`category` 必须是 22 个枚举之一（本项目用 `model`）；
`description.en` 必填、单行、以句号结尾；`icon` 出现时必须是 GitHub 图床上的位图（png/jpg/webp，
**不收矢量**）；`tarball` 出现时必须是 GitHub Release 的 `.tgz`；一个 PR 最多 3 条；README 不许手改。
人工只看两件事：描述是否属实、分类是否贴合。

**判定命令**

```bash
gh repo view zhangli85cn/dsh-doubao-link --json createdAt,repositoryTopics,visibility
npm config get registry          # 本机是 registry.npmmirror.com → 镜像站不能发新包
npm whoami                       # ENEEDAUTH = 没登录，别据此判断「包已存在」
```

**结论**：发布顺序固定为 **npm publish → 等仓库满 1 天 → 提 PR**。本项目的窗是
`2026-12-09 23:24`（CST）之后。仓库漏 topic 或只声明 `dsh.client`（没有 `dsh.bundle`）是最常见的两种被拒，
我们两项都满足。

### 60. 2026-12-08 公开截图也会泄密：发布闸门只扫文本，不扫图

**现象**：审核市场截图时发现 `docs/assets/dsh-doubao-link-tool-cards.png` 里有两行完整路径
`/home/lee/share/doubao-acp/plugin`，还带另一个项目的名字；另一张 `model-picker.png` 滚在列表中段，
18 个模型里只看得见 9 个，读者无法从图上确认「Doubao 分组有 18 个模型」。

**为什么闸门没拦住**：`scripts/publish-check.mjs` 的「公开文本不含本机绝对路径」只读**文本**文件与
打包清单，PNG 不在扫描范围；而截图的传播面比文本更广——它会进 GitHub 首页、市场卡片、npm 页面。

**截图审查清单（每次上架前逐张过）**

1. 有没有绝对路径、用户名、主机名、局域网 IP、端口、token；
2. 有没有出现**别的项目**的名字或配置页（这次就带了 `doubao-acp`）；
3. 有没有真实会话内容、报错栈、内部备注；
4. 画面能否支撑文案里的数字（写「18 个模型」就要让 18 个都在图里，或滚到顶部）；
5. 四角信息栏最容易漏：底部状态栏、右上角面板、输入框占位文案。

**教训**：把截图当成和 README 一样的公开产物来审。判据很简单——一个陌生人能否从这张图推出你的
机器结构或工作习惯。改图后闸门仍会绿，所以这一条永远需要人眼，不能只靠脚本。


