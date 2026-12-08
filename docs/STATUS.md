# 现状与待办（接手入口）

> 最后更新：2026-12-08 23:55。**新会话从这里开始读，不要从 HANDOFF §11–§13 开始**
> （那几节是历史快照）。代码事实以本文件为准；本文件与代码冲突时，先跑一次 `npm test`
> 再改本文件。

---

## 0. 30 秒结论

- 项目：`dsh-doubao-link`，把本机登录的豆包 CLI 接成 **DSH 主模型 provider**
  （`ctx.llm.registerAdapter(['doubao'])`），不是 ACP 子代理路线。
- 状态：**可用**。模型选择器有 `Doubao`，真机流式回答、读文件、写文件都跑过。
- 已装进 web profile（`link:` 安装）；`dsh web` 由 `~/share/launcher.sh 3` 启动，
  日志固定 `~/share/logs/dsh-web.log`，端口 `127.0.0.1:3080`。
- 测试：`npm test` **73 例全绿**，`npm run check` **11 个文件、退出码 0**。
- 反向 MCP 桥（DSH 工具交回宿主执行）已实现并通过真实 DSH 验证，但**默认关闭**。
- 唯一实质缺口：**浏览器端开桥后的人眼验收**（审批弹窗、工具卡交互）。
- 发图缺陷**已修并已真机验收**：`resolveImagePath` 走 `ctx.get('attachments')`（LESSONS #57），
  4 例回归覆盖真实注入语义；19:07 用户拖图后拿到真实宿主路径、图片内容核对一致。
- 配置漂移已修（22:41）：`cordis.patch.yml` 里残留的 `?? 20000` 会覆盖 schema 的 45000，
  已改回 45000，并新增 `test/config-drift.test.mjs` 两例守卫（patch 兜底值必须等于 schema 默认且 >25000）。
- 速度现状（实测，见 LESSONS #54）：单轮首字 4.2–7.5 秒、整轮 6.0–9.3 秒，全部来自豆包后端；
  进程 `initialize` 现在只要 0.27–0.33 秒，插件层没有可砍的等待。
- 发布准备（23:55，第 1、2 步完成，渠道已核验）：
  - 仓库已上线：`github.com/zhangli85cn/dsh-doubao-link`（public，topic `dsh-plugin`），
    远端 `main` 与本地同步（`git log -1` 为准），tag `v0.1.0` = `379da97`；仓库创建于 2026-12-08 23:24:39（CST）。
  - Release 资产实测可下：441,972 B、sha256 `2e641ef4…`、29 条 `package/` 前缀内容，含三张图与
    `screenshots.json`；`icon-180.png` 的 raw 链接 HTTP 200。
  - 市场材料齐：两张截图 + `docs/assets/icon-180.png` + `screenshots.json`；
    投稿文件 `market/zhangli85cn__dsh-doubao-link.yml`（`category: model`），投稿规则逐条对过（LESSONS #59）。
  - 发布闸门 `npm run check:publish`：19 项全过（含「公开文本不含本机路径」）。
  - **已知缺陷（上架前要处理）**：`tool-cards` 截图含本机路径 `/home/lee/share/doubao-acp/plugin`；
    `model-picker` 滚在列表中段，只显示 9 个模型（LESSONS #60）。
  - **必须补的一步**：市场索引只收 npm 已发布、有明确版本的包 → 只投 PR 会「列表里有、市场里搜不到」。
    本机 registry 是 npmmirror 且未登录，需 `npm adduser` + `npm publish --registry https://registry.npmjs.org`。
  - **待时间窗**：市场要求仓库满 1 天，`2026-12-09 23:24`（CST）之后才能提 PR。

---

## 1. 已完成并验证的（可以依赖）

| 能力 | 状态 | 证据 |
|---|---|---|
| 握手 / `clientInfo` | 完成 | 豆包校验整个 `Implementation`，`name`/`version` 必须字符串，`name` 不能全空白（LESSONS #1） |
| 模型目录 | 完成 | 读 `doubao model list --json` + 兜底清单；实测模型 `person-deepseek-v4-1-flash-261017`（LESSONS #4b）。超时 45 秒、兜底只缓存 30 秒、一次选择器只读一次 CLI（LESSONS #53） |
| 强度档位 | 完成 | 切模型整体换 `effort.options`（LESSONS #3）；非法模型名会让 `session/new` 直接 `-32602`（#2） |
| 流式 | 完成 | 自建 `doubao acp serve` 会话池；文本/思考增量、`stop`/`max-tokens`/`aborted`/`error`、空回复 `EMPTY_RESPONSE`、`session/cancel` 取消 |
| 传输选型 | 完成 | `doubao -p` 无 usage 且 stdin 不重定向会挂死 → 锁 `acp serve`（LESSONS #37/#39） |
| 反向 MCP 桥 | 完成，默认关 | `read/grep/glob/bash/write/edit` 经 `ctx.tools.execute` 回到宿主；`write` 落盘、`edit` 回读、审批 deny 实测（LESSONS #49/#50） |
| 工具卡 | 完成 | `appendPluginRecord` 写 `plugin:dsh-doubao-link/tool-call` / `tool-result`，浏览器 `doubao-tool` 节点渲染 |
| 发图 / 截图 | 已修，待真机复验（12-08 16:05） | 声明 `inputModalities: ['text','image']`，附件落盘 `.doubao-attachments/`，块换成「请先 Read 这张图」（LESSONS #52）；宿主路径改走 `ctx.get('attachments')`，4 例回归测试（LESSONS #57） |
| 侧栏终端 | 已修（12-08 15:50） | 移除把 `attach` 绑死 `this` 的 `dsh-remote-local-plugin`，原生 `terminal-controller` 恢复；验收见 LESSONS #56 |
| 目录预读 / 切换打点 | 完成（12-08 新增） | 启动即读一次目录（`prefetchModels`），`[catalog]`/`[model]`/`[pool]` 三处计时日志（LESSONS #55） |
| 启动预热 | 完成（12-08 新增） | `warmStart` 默认开：`resolveModel` 时后台预热一条 ACP 通道；首条消息同模型就等这条预热，不另起进程。测试里必须关掉（LESSONS #54） |
| 桥接调用不重复显示 | 完成（12-08 修） | 桥来源的 `tool_call` 只出卡片，不再多一行 `【豆包工具】`；真机验证见 LESSONS #51 |
| 用量行 | 完成 | 输入框下方 `豆包 ↓≈ · ↑≈ · 耗时 · 积分未提供`（估算，不是真 usage） |
| 权限档位 | 完成 | 默认 `allow-all`；`auto-read` / `reject` 可切，重启生效 |
| 安装 | 完成 | `dsh plugin --profile web add link:/home/lee/share/doubao-link`；`--dump-config` 能看到 `id: dsh-doubao-link` 及其配置项 |

---

## 2. 待办（按优先级，带验收标准）

### P0 —— 上架前两件外部动作（都卡在用户/凭据，不是代码）

1. **截图清理或重截**（LESSONS #60）
   - 现状：`docs/assets/dsh-doubao-link-tool-cards.png` 有两行 `/home/lee/share/doubao-acp/plugin`；
     `model-picker.png` 停在列表中段，只看得见 9 个模型。两图都会进 GitHub 首页与市场卡片。
   - 做法：重截（列表滚到顶部、第二张换成真正的工具卡 + 用量行），或按指定区域打码并保留原图。
   - 验收：图里没有任何可识别本机路径/用户名/其他项目名；陌生人能看出 Doubao 分组存在。
   - 改完重跑 `npm run check:publish`（它只扫文本，图仍要人眼过一遍）。
2. **npm 发布**（LESSONS #59：索引只收 npm 包）
   - 现状：`npm whoami` = `ENEEDAUTH`，`registry` = `registry.npmmirror.com`（镜像站不能发新包）。
   - 做法：`npm adduser --registry https://registry.npmjs.org` → `npm publish --registry https://registry.npmjs.org`。
   - 验收：`curl -s https://registry.npmjs.org/dsh-doubao-link | jq '.["dist-tags"].latest'` 为 `0.1.0`，
     tarball 可下载，干净 profile 能 `dsh plugin add dsh-doubao-link`。
   - 之后才提 PR：`2026-12-09 23:24`（CST）之后，见 `docs/PUBLISH.md` §3。

### P1 —— 浏览器端开桥验收（唯一挡在「与 AGY/WorkBuddy 等价」前面的东西）

现状：桥的 headless 侧已验（write/edit/审批 fail-closed），但**浏览器端审批弹窗与工具卡还没人眼点过**。

```bash
# 1) 开桥 + 收窄内置工具权限（否则豆包优先用内置 Read/Write，桥没机会出场）
#    环境变量会被 launcher 选项 3 的 dsh 子进程继承
DSH_DOUBAO_LINK_TOOL_BRIDGE=1 DSH_DOUBAO_LINK_PERMISSION_POLICY=auto-read \
DSH_DOUBAO_LINK_DEBUG=1 /home/lee/share/launcher.sh 3
#    或者写进 ~/.dsh/profiles/web/cordis.patch.yml 的 dsh-doubao-link 段，常开

# 2) ./launcher.sh 8 看日志确认 toolBridge 生效；浏览器 Ctrl+Shift+R 硬刷新，选 Doubao
```

验收标准（四条都要过）：

1. 让它「读 package.json 的 version」→ 聊天流里出现 `doubao-tool` 卡片（名字/路径/耗时/输出摘要），且回答是 `0.1.0`。
2. 让它写一个新文件 → 浏览器弹出 DSH 审批弹窗；点允许后文件真落盘，卡片状态为成功。
3. 点拒绝 → 文件**没**创建，卡片状态为失败/拒绝。
4. 会话刷新后卡片仍在（`ignorable` 记录能随会话恢复）。
5. 顺带验一次发图：拖一张截图进去，应看到 `read` 工具行读取 `.doubao-attachments/image-*.png`，
   回答内容与截图一致（这条不需要开桥，`allow-all` 就能用）。
   **#57 的注入缺口已修（16:05），重启 `dsh web` 后即可按此验收。**

不过的排查顺序：`DSH_DOUBAO_LINK_DEBUG=1` 看 `[cards]` 是否报错 → 看有没有 `mcpServers=[...]`
→ 看豆包是不是走了内置工具（答案里没有卡片、只有 `【豆包工具】`）。

### P2 —— `contextWindow` 填实际值

- 现状：配置项已支持（`contextWindow` / `DSH_DOUBAO_LINK_CONTEXT_WINDOW`），默认 `0` = 不声明。
- 要做：查豆包模型实际窗口（官方文档或实测），填进 profile patch；否则压缩阈值按宿主默认估。
- 验收：`resolveModel` 返回的 `contextWindow` 与填入值一致（日志或宿主 API 可见）。

### P3 —— `registerConfigurableProviders`

- 现状：没实现，所以「设置 → 模型」的一键发现对豆包不生效（主选择器不受影响）。
- 参考：`/home/lee/.dsh/profiles/web/node_modules/dsh-connect-workbuddy/lib/index.js` 尾部同时调了
  `registerAdapter` + `registerConfigurableProviders` + `registerModelDiscovery`。
- 验收：设置页能列出豆包模型，且与 `listModels` 结果一致。

### P4 —— 插件重载会不会杀在途回合

- 现状：未实测。风险点是宿主 `disposeAll()` 会把常驻 ACP 会话全关掉。
- 做法：跑一个慢回合（长输出），中途触发插件重载，看这一轮是否被打断、豆包进程是否被回收。
- 验收：在途回合要么正常完成，要么给出明确的 `aborted`，不能静默丢结果。

### P5 —— 平台覆盖

- 只在 Linux + 豆包 2.39.2 实测；macOS / Windows 未验证。
- 已知风险：MCP server 用的 node 绝对路径在别的平台可能不同（LESSONS #49 第 3 点）。

### P6 —— `usage` / 积分

- 豆包 ACP 不报 token，CLI 无积分接口；只能等 CLI 升级加字段。
- 不要为「看起来完整」编 usage 数字：会污染宿主的 token-meter 与压缩决策。

### P7 ——（可选）历史文档时间线收敛

- `docs/SESSION-2026-12-08.md` 第 8 节（10:20）写 39 例、`HANDOFF.md` §11 写 8 个文件，
  都是当时的真快照，已标「历史」。要彻底统一数字可以改，但会破坏时间线。

### P8 ——（另一个项目，别混）上游 PR

- `dsh-acp-resume` 的 `clientInfo` PR（Tureen/dsh-acp-resume#2）2026-12-07 时 OPEN/MERGEABLE，
  当前状态未复核。合并发版后，旧子代理项目的 `plugin/bin/bridge.mjs` 才能删。
- **这属于 `/home/lee/share/doubao-acp`，不是本项目**；本项目不受影响（自带 `clientInfo`）。

---

## 3. 接手必读的事实（别重新踩）

1. **豆包 ACP 不接受宿主工具**：`session/prompt` 的 `tools` 被静默忽略，豆包用自己的 Bash/Read/Write。
   所以本 adapter **不产出 `tool-call` 块**，否则 DSH 会二次执行（LESSONS #34）。
2. **`mcpServers` 非空可用**，但只支持 stdio、`command` 必须绝对路径、`env` 必须是 `[{name,value}]`（#34）。
3. **同会话不能并发**：第二路直接 `-32901 session_busy`，不排队；adapter 内部串行化（#35）。
4. **桥只接主回合**：标题/摘要辅助回合 `sessionId` 相同、`tools` 为空，接桥会把主回合工具清单清空（#49）。
5. **不要伪造标准 `tool/call`**：会报 `no advertised tool lifecycle` 让会话 corrupt；
   正确做法是 `appendPluginRecord` 写两条 ignorable 记录（#50）。
6. **`registerAdapter()` 里就会调 `providerRetryPolicy`**：少一个方法整条 provider 静默不激活，
   只留一句 `1 entry did not activate`；本地 mock 测不出来（#42）。
7. **`link:` 安装不解析 peer**：`@deepseek-ai/schemastery` 必须在 `dependencies` 里（#43）。
8. **不要嵌套跑 `doubao -p`**：会继承会话 env 挂死；外部跑或 `env -i`（#30）。
9. **内置 `Read` 不触发许可**：`auto-read`/`reject` 都拦不住，它会优先用内置 Read（#49 第 4 点）。
10. **改 client 代码要 `Ctrl+Shift+R`**；改 host 代码要重启 DSH（插件是启动时加载）。

---

## 4. 常用命令

```bash
# 校验
cd /home/lee/share/doubao-link && npm test && npm run check
cd /home/lee/share/doubao-acp/plugin && npm test      # 旧项目，应 60 例全绿（本项目不该改它）

# 装 / 卸
dsh plugin --profile web add link:/home/lee/share/doubao-link
dsh plugin --profile web remove dsh-doubao-link

# 配置是否进了合成树
dsh --profile web --dump-config | grep -A16 "id: dsh-doubao-link"

# 运行态（启动/停止/看日志都用 /home/lee/share/launcher.sh）
/home/lee/share/launcher.sh 3        # 停旧实例 + 在 restaurant-ai-studio 后台起 dsh web
/home/lee/share/launcher.sh 7        # 只停 dsh web
/home/lee/share/launcher.sh 8        # tail -F ~/share/logs/dsh-web.log
ps -eo pid,lstart,args | grep -E "dsh web|doubao acp serve" | grep -v grep
ss -ltnp | grep 3080

# 日志与 token（启动脚本不固定 token，每次启动都换）
LOG=~/share/logs/dsh-web.log
grep -iE "did not activate|failed to import" "$LOG"   # 应为空
grep -o 'token=[^ ]*' "$LOG" | head -1

# 回滚（安装前备份）
cp -a /home/lee/share/doubao-link/.backup/profile-web-20261208-082607/. /home/lee/.dsh/profiles/web/
```

---

## 5. 文件地图

```
src/index.js                host 入口：Config schema、桥装配、工具卡记录、dispose
src/adapter.js              DoubaoAdapter：8 个方法、目录缓存、池签名重建
src/doubao/acp.mjs          ndjson JSON-RPC 通道
src/doubao/pool.mjs         `doubao acp serve` 会话池（互斥 / LRU / idle 回收 / disposeAll）
src/doubao/render.mjs       Message[] → prompt（整体转录 / 增量 / lastKnownIndex）
src/doubao/stream.mjs       session/update → StreamChunk、许可、取消、去重、桥来源过滤
src/doubao/images.mjs       图片块 → `.doubao-attachments/` 落盘 + 文本说明（ACP 不收 image）
src/doubao/catalog.mjs      模型目录解析
src/doubao/bridge.mjs       宿主侧反向桥（token、步骤工具清单、tools/call → ctx.tools.execute）
src/doubao/mcp-server.mjs   豆包拉起的 stdio MCP server
src/shared/bin-dirs.mjs     PATH 兜底
client/client.js            用量行（composer.dock）+ doubao-tool 卡片节点
market/zhangli85cn__dsh-doubao-link.yml  市场投稿条目（`category: model`，投 PR 用）
scripts/publish-check.mjs     发布闸门（`npm run check:publish`，19 项只读检查）
docs/PUBLISH.md               npm 发布 / 市场投稿 / 时间窗 / 回滚
docs/assets/                  市场截图（1600 宽）+ icon-180.png（180×180 透明底）
test/*.test.mjs             73 例（目录 12 / adapter 12 / 流式 19 / 客户端 10 / 桥 3 / 卡片 3 / 图片 4 / 会话池 4 / 注入 4 / 配置 2）
test/fixtures/fake-acp.mjs  假 ACP server，跑测试不碰真豆包、不联网、不花钱
```

---

## 6. 文档口径

| 文件 | 是不是最新 |
|---|---|
| **本文件 STATUS.md** | ✅ 入口，现状与待办以它为准 |
| `USAGE.zh.md` | ✅ 怎么用（安装/档位/配置/运维/故障/回滚） |
| `DETAIL.zh.md` / `DETAIL.md` | ✅ 字段与限制 |
| `ROADMAP.md` | ✅ 缺口与设计（§六 已改为「已实现」） |
| `LESSONS.md` | ✅ 实测结论 #1–#50，只增不改 |
| `SESSION-2026-12-08.md` | ⚠️ 会话日志，按时间追加；§6 遗留已标注完成 |
| `HANDOFF.md` | ⚠️ §1–§13 是历史快照，§14 为准 |
| `START-HERE.md` | ⚠️ 07:30 的开工指令，起点已过时，仅留档 |
| `TROUBLESHOOTING.md` | ⚠️ 多数来自旧子代理项目，`bridge.mjs` 指旧插件 |

---

## 7. 新会话第一句（可直接复制）

> 工作目录 `/home/lee/share/doubao-link`，先读 `docs/STATUS.md` 和 `docs/LESSONS.md` 第九节
> （#31–#60）。先跑 `npm test`（应 73 例全绿）、`npm run check`（退出码 0）、
> `npm run check:publish`（19 项 READY）确认基线，然后从 STATUS.md 第 2 节的 P0 做起：
> ① 换掉/打码两张市场截图（LESSONS #60）；② 等用户给 npm 凭据后 `npm publish`（LESSONS #59）；
> ③ `2026-12-09 23:24`（CST）之后再把 `market/*.yml` 投进 awesome-dsh-plugin。
> 代码侧再做 P1（浏览器里验审批弹窗与工具卡）。
> 硬约束：不改 `/home/lee/share/doubao-acp/` 的任何文件；不覆盖 `subagent-acp-resume`；
> 不伪造 `tool/call`；只认实测证据，贴命令和原始输出。
