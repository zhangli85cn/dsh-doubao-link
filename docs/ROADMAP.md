# 后续工作

按价值排序。每项写清**已探明的事实**与**下一步**，避免接手的人重新踩一遍。

---

## 一、上游 PR：`initialize` 带上 `clientInfo`（已提交，待合并）

**PR**：<https://github.com/Tureen/dsh-acp-resume/pull/2>
分支 `zhangli85cn:feat/client-info-in-initialize`

这是本项目的**根治方案**：合并发版后，`plugin/bin/bridge.mjs` 可以整个删掉。

### 改了什么

6 个文件（+169/−1）：

| 文件 | 改动 |
|---|---|
| `src/client-info.ts` | **新增**。导出 `ACP_CLIENT_INFO`（`Implementation` 类型，version 读本包 package.json，失败回落 `0.0.0`） |
| `src/connection.ts` | 会话 / probe / admin **三处** `initialize` 都带上 `clientInfo` |
| `src/connection-codex.ts` | 原本手写 `{name, version: '0.1.0'}` → 改用同一常量 |
| `tests/mock-acp-server.ts` | 加 `MOCK_CLIENT_INFO_FILE` / `MOCK_REQUIRE_CLIENT_INFO` |
| `tests/connection.spec.ts` | +3 例（含红/绿对照） |
| `DECISIONS.md` | 新增 D75（含完整探针表与「为什么 run.ts 不动」；原编号 D73，rebase 时让位给上游 1.3.4） |

### 验证结果

- 全量 `999 passed | 24 skipped`（跳过的是官方 checkout 缺席的 D8 用例，属预期）
- `tsc --noEmit`、`pnpm check:compatibility` 干净
- 变异验证：去掉 `connection.ts` 的 `clientInfo` → 前两例 RED
- 真机：doubao 直连跑通一轮；`agy` 1.5.25 通过

### 当前状态（2026-12-07 21:40 实测：冲突已解，等维护者合并）

**OPEN / `mergeable: MERGEABLE`。** 2026-12-07 21:39 已按下面「怎么修的」完成 rebase 并
强推：分支 `feat/client-info-in-initialize` 现指向 `5d5ca2c`，父提交是上游 `b616830`
（含 1.3.4 的 D73 与 1.4.0 的 D74），本 PR 的决策条目改名 **D75**，PR 标题同步改为 `(D75)`。

`mergeStateStatus` 仍是 `UNSTABLE`：唯一 check 是 `ci`，结论 `action_required`
—— fork 首次提交需维护者点批准，**不是失败**。

rebase 前的情况（留档）：**OPEN 但 `DIRTY`**，因为上游在 1.4.0 里推进了 main，且
**已经占用了 D73 与 D74**，而本 PR 也新增了 D73。**冲突范围已精确定位 —— 只有
`DECISIONS.md` 一个文件。**

- 上游自 `v1.3.3` 起改了 15 个文件（`CHANGELOG.md` / `DECISIONS.md` / `AGENTS.md` /
  `package.json` / `scripts/release.mjs` / `.github/workflows/release.yml` / `docs/index.json`
  以及 5 个 `src/client/*` 与 3 个 `tests/*.spec.tsx`）
- 本 PR 改的是 `src/client-info.ts` / `src/connection.ts` / `src/connection-codex.ts` /
  `tests/connection.spec.ts` / `tests/mock-acp-server.ts` / `DECISIONS.md`
- **两边只有 `DECISIONS.md` 重叠**，其余文件上游一字未动

### 怎么修的（已完成，留档 2026-12-07 21:39）

```bash
cd /tmp/dsh-acp-resume-upstream        # 没了就按 OPERATIONS.md 重建
git fetch --unshallow origin           # ← 必须先做，见下面「浅克隆陷阱」
git fetch origin main
git rebase origin/main                 # 只会在 DECISIONS.md 冲突
```

冲突处理：保留上游 D73（1.3.4）/ D74（1.4.0）原文，把本 PR 的决策条目接在 D74 之后、
**从 D73 改成 D75**；提交标题里的 `(D73)` 也是同一类自引用，一并改成 `(D75)`。

```bash
git add DECISIONS.md && git rebase --continue
git push fork feat/client-info-in-initialize --force-with-lease
```

**浅克隆陷阱（实测确认）**：`/tmp/dsh-acp-resume-upstream` 是浅克隆（`.git/shallow`
有 59 个 graft 根）。不 unshallow 时 merge base 找不到，`git rebase origin/main` 会把
**54 个早已在上游的提交**当成自己的去重放，必然误报一堆无关冲突。`git fetch --unshallow`
之后 merge base 正常落在 `a88c459`（本 PR 的父提交），冲突只剩 `DECISIONS.md`。

**复核证据**（rebase 后、推送前）：

```
git diff --stat origin/main HEAD
 DECISIONS.md 28 / src/client-info.ts 64 / src/connection-codex.ts 3 /
 src/connection.ts 3 / tests/connection.spec.ts 49 / tests/mock-acp-server.ts 23
 6 files changed, 169 insertions(+), 1 deletion(-)   ← src/run.ts 零改动
git merge-tree --write-tree origin/main HEAD        ← 干净
npx tsc --noEmit                                    ← 退出码 0，无输出
npx vitest run   → 39 passed (39) files / 1014 passed | 24 skipped / 退出码 0
```

1014 = 交接简报里的 999（1.3.3 基线）+ 上游 1.3.4/1.4.0 新增用例 + 本 PR 的 3 例。

### CI 的 `action_required` 说明

fork 首次提交需维护者点一下批准。**不是失败，不用重试。**

**注意**：上游已在 2026-12-07 发布 **1.4.0**，但解包核实后确认**不含** `clientInfo` 修复
（`lib/connection.js` 与 `lib/client-info.js` 都没有，只有 `connection-codex.js` 有那条老路径）。
所以**升级到 1.4.0 也不能删桥**，本 PR 依然有价值。

1.4.0 的 `Config` 字段与我们的补丁完全兼容，升级本身不需要改补丁。

### 合并发版后要做的

```bash
# 1) 升级
cd ~/.dsh/profiles/web && pnpm add dsh-acp-resume@latest

# 2) 改 plugin/cordis.patch.yml：
#    command 指向 doubao 本身，args 加 acp serve，去掉 bridge 那一层
#      command: doubao
#      args: ["acp", "serve"]

# 3) 重启并验证能建会话
~/share/launcher.sh 3

# 4) 确认后删除桥及其测试
rm plugin/bin/bridge.mjs plugin/bin/bridge.test.mjs
```

注意：`model` / `effort` 的转发也依赖 bridge 的 `parseArgv`。删桥前要确认
上游新版本的 `initialize` 已带 `clientInfo`，且模型 flag 仍由 `dsh-acp-resume` 直接
拼进 `doubao` 的 argv（而不是拼到 bridge 上）。

---

## 二、MCP 反向桥（旧子代理路线的同一课题，**provider 路线已在六落地**）

> 本节是旧项目 `dsh-doubao-acp` 的分析留档；本项目的桥已实现，状态与实现落点见
> 第六节。真正开工时以第六节为准。

### 已探明

豆包 ACP 的 `session/new` **接受 `mcpServers` 数组** —— 理论上能把宿主能力反向暴露给豆包，
让它不只能用自带工具，还能调用 DSH 的工具。

空数组完全正常，说明协议面是通的：

```json
{"jsonrpc":"2.0","id":2,"result":{"sessionId":"…"}}
```

非空时本机失败：

```json
{"id":2,"error":{"code":-32603,
  "message":"Internal error: MCP server startup failed.",
  "data":{"reason":"mcp_server_start_failed",
          "servers":[{"name":"dsh","state":"FAILED","errorCode":"HELPER_UNAVAILABLE"}]}}}
```

`~/.local/share/doubao_cli/app/current/doubao_mcp_helper`：文件存在、`ldd` 无缺失、
但直接运行无输出即退出。

### 下一步（按顺序）

1. 确认 helper 是否要求特定 argv / 环境
   （`strings ~/.local/share/doubao_cli/app/current/doubao | grep -i mcp` 有线索）
2. 试 stdio 之外的传输类型 —— 豆包可能只认内置 connector，而非任意 stdio server
3. 查豆包日志 `~/.local/share/doubao_cli/logs/`

### 阻塞点

`dsh-acp-resume` 现在**固定传 `mcpServers: []`**（`connection.ts` 的 `session.new`）。
要接这个能力，得先给它加一个「允许传 mcpServers」的配置项 —— 那是又一个上游 PR。

### 更轻的替代：本地 Skill 注入（官方文档有写，但 2.39.2 实测未生效）

官方文档《在终端中使用豆包 CLI》写明：豆包 CLI 会读取**当前工作目录的 `AGENTS.md`**，
并自动扫描这些目录下的本地 Skill：

```
用户级：~/Doubao/skills  ~/.agents/skills  ~/.codex/skills  ~/.workbuddy/skills
        ~/.claude/skills  ~/.trae/skills   ~/.gemini/skills
工作区级：<cwd>/.doubao/skills  <cwd>/.agents/skills  <cwd>/.codex/skills  …（同上）
```

（来源：<https://www.doubao.com/work/docs/zh-cn/articles/870164132353>）

**这意味着不必等 MCP 桥，也能给豆包「喂能力」**：把一段 `SKILL.md`（约定、流程、可执行脚本说明）
放进 `<cwd>/.agents/skills/<name>/`，豆包下一次会话就会自动加载。适用面：

| 能解决 | 不能解决 |
|---|---|
| 项目约定、派工模板、验收标准、常用命令 | 把 DSH 的工具**动态注册**成豆包可调用的函数 |
| 「先跑 npm test 再改」这类流程约束 | 双向、带鉴权的实时工具通道 |

**实测结果（2026-12-08 00:40–00:57）：文件建了，但豆包 2.39.2 没有加载它。**

`.agents/skills/dsh-project/SKILL.md` 已建好（74 行，含项目结构、硬校验、禁止事项、暗号
`GINGER-4827`）。但按下面的顺序逐条证伪：

| 试法 | 结果 |
|---|---|
| `doubao -p "…暗号是什么…"`（cwd=仓库根） | 答「不知道」，并列出的 38 个 skill 里没有 `dsh-project` |
| `doubao -C /home/lee/share/doubao-acp -p …` | 同上 |
| 把 skill 软链到 `~/.agents/skills/` 再试 | 同上（试完已删除该软链） |
| 通过 ACP 会话问「能看到 dsh-project 吗」 | 答「没有 dsh-project」 |
| 服务日志 `~/.local/share/doubao_cli/logs/` | `FinishLocalSkillsCollection: dir_count=4 result_dir_count=1`、3 次 `Skip watching missing local skill dir`、`UpdateLocalSkillsCloudConfig: raw_additional_dirs=0` |

**结论**：官方文档列出的这些目录在 2.39.2 上**没有对本地 Skill 生效**（至少不是「放进去就自动加载」）。
可能的原因：本地 Skill 目录由云端配置下发（`raw_additional_dirs=0`），或只对交互式 TUI 生效。
**在拿到反证之前，不要把 Skill 当作 MCP 反向桥的替代方案。**

**文件仍然有价值**：DSH 自己扫描到了它（本会话的 skill 目录里已出现 `dsh-project`），
对在 DSH 里干活的 agent 有效。所以保留 `.agents/skills/dsh-project/SKILL.md`，但别指望豆包读它。

**下一步（如果还要追）**：在交互式 TUI 里 `/skills` 看有没有 `dsh-project`；若有，说明是 `-p`/ACP
模式不加载；若没有，说明本地目录根本没被采集（与日志 `result_dir_count=1` 一致）。

### 官方文档的边界（2026-12-07 核对）

官方文档**没有 ACP 章节**，也没有 MCP 章节：`doubao acp serve` 及其 `--model/--effort/
--permission-mode` 之外的 ACP 行为都属于未文档化约定。遇到分叉时以
[docs/LESSONS.md](LESSONS.md) 的实测记录为准，并把新结论回写进去。

---

## 三、工具卡信息量低（建议不做）

豆包 ACP 上报的 `title` 恒为「继续处理任务」、`toolKind` 恒为 `read`。

| 可选方向 | 成本 | 判断 |
|---|---|---|
| 向豆包侧反馈 | 高 | 豆包不开源，不可行 |
| 插件侧按 `rawOutput` 推断 kind | 中 | **容易误判**，把 `read` 猜成 `write` 反而更糟 |

**执行本身完全正常，只是卡片文字笼统。** 除非用户明确抱怨，否则不动。

---

## 四、多后端并存（可选）

`dsh-acp-resume` 支持 `backends` 命名表，可以把豆包和 agy / codex 并列，
派工时按名字选后端。本插件目前只覆盖了默认后端（`default`）。

如果以后要加，在 `plugin/cordis.patch.yml` 里给
`subagent-acp-resume` 的 `config.backends` 增加条目即可，
每条各自带 `command` / `args` / `env` / `modelSelect`。

---

## 五、只在 Linux + 豆包 2.39.2 实测过

- `kiro-cli` / `codex app-server` 本机未安装，未做真机回归。
  `clientInfo` 是 ACP 规范常规字段，Codex 传输层本来就在发，风险低但**未实测**。
- 其他平台（macOS / Windows）未验证；桥用的是纯 Node 标准库，理论上可移植。

---

## 六、反向 MCP 桥：把 DSH 工具喂给豆包（**已实现，2026-12-08 11:40 真 DSH 验证通过**）

原判断是「provider 路线剩下的唯一实质缺口」，现已补齐：桥落地后，`session/new` 会带
非空 `mcpServers`，白名单工具经 `ctx.tools.execute` 回到宿主，审批与沙箱重新参与。

### 实测证据

- 隔离 profile（`DSH_HOME=/tmp/dsh-doubao-test`，默认模型指向豆包）里，豆包发 `dsh / read`
  → 插件回调 `ctx.tools.execute` → 返回 `0.1.0`（LESSONS #49）。
- 桥接 `write` 落盘 `/tmp/doubao-write-test/bridge.txt`，`edit` 改成 `BRIDGE-EDIT-OK` 且回读一致（LESSONS #50）。
- `--permission-mode workspace-write --approval-policy ask` 下桥接 `write` 返回
  `permission_denied`、Bash `client denied`，文件未创建 —— 桥没有绕过审批。
- 工具卡：`appendPluginRecord` + 浏览器 `doubao-tool` 节点，随会话恢复（LESSONS #50）。
- headless 侧验证通过；**浏览器端审批弹窗与卡片的实际交互尚未人工点验**。

### 实现落点

```
src/doubao/bridge.mjs       宿主侧桥：token 鉴权、按 sessionId 挂步骤工具清单、tools/call → ctx.tools.execute
src/doubao/mcp-server.mjs   豆包拉起的 stdio MCP server（零依赖，转发到宿主 loopback/进程内通道）
src/index.js                toolBridge 配置、白名单、连接池注入；只接主回合（purpose 空或 main）
client/client.js            doubao-tool 聊天节点，合并 tool-call / tool-result 两条记录
test/bridge.test.mjs        3 例；test/cards.test.mjs 3 例
```

### 剩下的收尾

- 在真 GUI 里点验一次：审批弹窗、工具卡标题/状态/耗时、拒绝后的文案。
- 装进 web profile 时复核一次 `HELPER_UNAVAILABLE` 是否在宿主真实启动环境下重现
  （探针是在 `env -i` 下跑的，隔离 profile 已验证通过）。
- 工具名带 `mcp__acp_<hash>__` 前缀时的卡片展示（`tools/call` 回原名，暂未遇到问题）。

### 设计原文（留档）

- `session/new` 的 `mcpServers` **非空可用**：豆包真的会拉起 stdio server、握手、
  `tools/list`、`tools/call`，并把结果喂回模型。
- 硬约束：**只支持 stdio**；`command` 必须是**绝对可执行路径**；`env` 必须是
  `[{name, value}]` 数组（不是对象）；模型侧工具名会被改成
  `mcp__acp_<hash>__<name>`，但 `tools/call` 回的是**原名**，桥不用剥前缀。
- 豆包还会发一个扩展请求 `server/discover`；桥回 `-32601` 也不会中断。

### 要做的事（照 `dsh-agy-link/dist/bridge.mjs`）

1. **stdio 桥进程**：实现 `initialize` / `tools/list` / `tools/call`，把 `tools/list`
   转发成 DSH 当前步骤的工具清单，把 `tools/call` 转发成「宿主执行该工具」。
2. **宿主侧路由**：AGY 走带 Bearer 的 loopback HTTP（`/api/...`）+ 会话/步骤路由头，
   把调用送到当前活跃步骤的工具执行器。这层是工作量所在：
   需要拿到 `ctx.tools` 的执行入口、当前 step 的权限/信号、以及 workspace 投影。
3. **adapter 侧只改一处**：`src/doubao/pool.mjs` 的 `session/new` 里
   `mcpServers: []` → `[{name:'dsh-tools', type:'stdio', command: <node 绝对路径>,
   args:[<bridge.mjs>], env:[{name:'DSH_…', value:'…'}]}]`。
4. **工具名映射**：DSH 工具名 → MCP 工具名（避免 `/`、空格等非法字符），
   桥里维护双向表；`tools/call` 回原名意味着只用单向表。
5. **权限**：MCP 工具调用应走 DSH 自己的许可层，而不是 `permissionPolicy`
   （后者只管豆包内置工具）。

### 风险

- LESSONS #7 的 `HELPER_UNAVAILABLE` 在某些启动形态下可能重现（`globalThis.neotix.mcp`
  缺失时报这个码）。探针是在 `env -i + HOME + PATH` 下跑的；装进 DSH 后要在
  **宿主真实启动环境**里再复核一次。
- 工具命名带 `mcp__acp_<hash>__` 前缀，卡片文案要按前缀做展示处理。

---

## 七、还缺的 provider 能力（按优先级）

| 项 | 现状 | 说明 |
|---|---|---|
| `usage` | 省略 | 豆包 ACP 不报 token（LESSONS #39）；`TokenUsage` 是可选字段，不要编数字 |
| `reasoning` | 已映射 | `agent_thought_chunk` → `reasoning-delta`（实测会有 diff 预览之类的内容） |
| 工具卡 | 开桥后是卡片，否则一行文本 | 桥接调用渲染 `doubao-tool` 卡片；豆包内置工具仍只有 `【豆包工具】` 一行 |
| 辅助调用 | 独立会话 | 标题/压缩等 `purpose` 非空的调用走独立 ACP 会话，用完即关 |
| 上下文窗口 | 可配置，默认未声明 | 配置 `contextWindow` / `DSH_DOUBAO_LINK_CONTEXT_WINDOW` 后由 `resolveModel` 声明；豆包目录本身不给窗口字段 |
| 模型发现 | 未实现 | `registerConfigurableProviders` 缺失，设置页「一键发现模型」对豆包不生效；主选择器不受影响 |
