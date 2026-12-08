# 排错手册

> **适用范围提醒**：本文多数步骤来自旧项目 `dsh-doubao-acp`（ACP 子代理路线），
> 里面提到的 `bridge.mjs` 是旧插件的握手桥，**不是** `dsh-doubao-link` 的反向 MCP 桥。
> 本项目的排错先看 `USAGE.zh.md` 第 9 节「故障速查」与 `LESSONS.md` 第九节。

按症状查。每条先给**判断依据**，再给处理方式 —— 不要凭猜换方案。

> **先查官方文档**：<https://www.doubao.com/work/docs/zh-cn/doubao-cli>
> （命令参考 <https://www.doubao.com/work/docs/zh-cn/articles/376493082444>）。
> 官方**没有** ACP / MCP 章节，那部分只能靠本手册与 `docs/LESSONS.md`；
> 而 CLI 参数、权限模式、AGENTS.md / Skill 目录这类问题，官方文档比本手册权威。

---

## 建不了会话

先定位是哪一层断了，按顺序排除：

### 1. 握手桥本身通不通（不需要 DSH）

```bash
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{}}}' \
  | timeout 40 node ~/share/doubao-acp/plugin/bin/bridge.mjs
```

- **期望**：`{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentInfo":{"name":"doubao",...}}}`
- **失败** → 问题不在 DSH，去看下面的「豆包自身故障」。

### 2. 进程链对不对

```bash
ps -eo pid,ppid,cmd | grep -E "bridge\.mjs|doubao acp serve" | grep -v grep
```

- **期望**：`bridge.mjs` → `doubao acp serve` 三级父子链。
- **出现 `.py`** → 还在用已退役的 Python shim，检查 `cordis.patch.yml` 是否残留手写块。
- **完全没有 `bridge.mjs`** → 插件配置没生效，看第 3 步。

### 3. 插件配置有没有层叠上来

```bash
dsh --profile web --dump-config | grep -B 2 -A 14 'id: subagent-acp-resume'
```

- **期望**：上方有注释 `# == dsh-acp-resume, patched by dsh-doubao-acp`。
- **没有这行** → profile 里的手写 `- id: subagent-acp-resume` 块优先级更高。
  删掉 `~/.dsh/profiles/web/cordis.patch.yml` 里那一段，然后重启。

---

## 豆包自身故障

### `RuntimeLock failed to open lock file, file_error=-5`

`-5` 是 `EACCES`。检查 `~/.local/share/doubao_cli/` 是否可写。
在只读 `HOME` 的沙箱里必然失败，**这不是豆包故障，也不需要 `danger-full-access`**。

### 冷启动固定卡 25 秒（`registration end, connected=0 elapsed_ms≈25020`）

崩溃监控的共享 handler 不在了，但锁文件还留着：每个新进程以为 monitor 在，5 秒一轮重连，
直到 **25 秒预算**耗完才继续。判定与恢复见 LESSONS #58，最快的两条：

```bash
ls /tmp/dcli-1000/ | grep crash        # 没有 crash-handler-*.sock 就是它
grep "registration end, connected=" ~/.local/share/doubao_cli/logs/native/doubao-*.log | tail -3
```

恢复：`pkill -f 'doubao_cli/app/current/doubao'` → 起一个 `doubao` 让它重新绑 socket。
25 秒会顺带把模型目录拖成兜底（LESSONS #53），所以「列表变少」也先查这里。

### `service_unavailable: 检测到不兼容或无法验证的 Doubao CLI 后台服务`

残留实例占着单实例锁。

```bash
pgrep -af "doubao" | grep -v grep     # 先查
doubao --service-stop                  # 再清
```

### 未登录

```bash
doubao auth status
```

未登录时 stderr 输出 `login_required: …`。在**单独终端**里 `doubao login` 完成登录。

---

## 插件 UI 不出现

这是本项目踩得最久的一类，按这顺序查。

### 0. 先看宿主日志（2026-12-07 新增，最快的一条路）

「插件页整块变成**未运行**、模型下拉框消失」这类症状，宿主一定会往 **stderr** 打一行，
不要先猜 host / client / 缓存。日志去哪了：

```bash
PID=$(pgrep -f "bin/dsh web" | head -1)
ls -l /proc/$PID/fd/1 /proc/$PID/fd/2      # 手动 launcher 启动时指向终端 pts
grep -n "did not activate\|failed to import" /tmp/dsh-market-restart-*.err.log | tail -5
```

命中的典型行（**实测原文**）：

```
doubao-acp-models (dsh-doubao-acp): failed to import: Error: Cannot find package
'~/.dsh/profiles/web/node_modules/dsh-doubao-acp/index.js'
    at legacyMainResolve (node:internal/modules/esm/resolve:202:26)
dsh: warning: 1 entry did not activate
```

**含义**：DSH 的 loader 按裸包名 import 失败，回落到 legacy `index.js`。
根因在 `plugin/package.json` 的入口字段，检查：

```bash
node -e "const p=require('./plugin/package.json');console.log(p.main, JSON.stringify(p.exports))"
```

必须是 `main: ./host/index.mjs` + `exports` 里的 `.` / `./client` / `./package.json` 三项
（`./client` 由 `dsh-client-modules` 用，`./package.json` 由 `cordis.patch.yml` 解析桥路径时用）。
缺哪个补哪个，然后重启 DSH。`plugin/host/manifest.test.mjs` 会先拦住这类改动 ——
**改 `package.json` 前先跑 `npm test`，别凭记忆重建整份清单**（这次就是按部分字段重建把它们删了）。

### 1. host 半有没有加载

在 `plugin/host/index.mjs` 的 `apply()` 里临时加一行写标记文件，重启后看文件是否出现：

```js
import { writeFileSync } from 'node:fs'
writeFileSync('/tmp/doubao-acp-host-loaded.txt', new Date().toISOString())
```

- **文件不出现** → host 没加载。最常见原因是插件目录缺 `@deepseek-ai/*` 依赖
  （`ERR_MODULE_NOT_FOUND`，且**不会报错**，静默跳过）。检查：

  ```bash
  ls ~/share/doubao-acp/plugin/node_modules/@deepseek-ai/
  # 应有：cordis  dsh-typert-protocol  schemastery
  ```

  缺了就 `cd plugin && pnpm add @deepseek-ai/cordis @deepseek-ai/dsh-typert-protocol @deepseek-ai/schemastery`。

### 2. 浏览器有没有加载新客户端代码

**重启 DSH 不会让已打开的标签页重新加载 client bundle。** 必须 `Ctrl + Shift + R` 硬刷新。

### 3. 插件管理器认不认这个 bundle「有配置区」

详情页配置区只在 `configured = ledger.bundles.has(pkg.name)` 时渲染。
检查 client 注册时的 `key` 是否**等于包名** `dsh-doubao-acp`。

### 4. 看浏览器控制台

F12 → Console，找红字。常见：

| 报错 | 含义 |
|---|---|
| `slot entry crashed in '…'` | 组件渲染抛错 |
| `Cannot read properties of undefined` | 注入的 props 没给到 |
| 无报错但没 UI | slot 没注册成功 |

---

## UI 出来了，但下拉框报「模型目录不可用」

说明 client 调不到 host 的 Remote 方法。

- 现在用的是直连 RPC：`connection.rpc.call('/api', 'doubaoModels/catalog', { args: {} })`。
- 若报「宿主未提供 connection 服务」→ client 的 `ctx.inject` 没拿到 `slots`/`remote`。
- 若报方法不存在 → host 的 `markRemote` 没跑到。检查 `DoubaoModels._remoteInits` 是否
  两个方法都在（`catalog` 与 `refresh`），且构造函数里逐个执行了。

---

## 模型列表只剩 8 个（落兜底静态清单）

`catalog.mjs` 内置的 `FALLBACK_MODELS`（2026-12-07 快照）一共 8 项。认这三处就能区分「真少」和「没读到」：

- 兜底里 Kimi 叫「Kimi K3」，在线目录是「Kimi K3.1 Pro / 高速」；
- 兜底没有「豆包 2.1 Lite」「Doubao 2.1 Turbo」。

```bash
# 在启动 dsh web 的那个终端里看 stderr，或查你重定向出的日志文件
grep catalog <日志文件> | tail -3
```

- `[catalog] 读目录用时 …ms（cli）` → 在线目录正常；
- `[catalog] 回落静态清单（原因）；30 秒后重试` → 按括号里的原因查，常见是崩溃监控注册空转 25 秒（LESSONS #53）。

兜底结果只缓存 30 秒，等一会儿重开选择器即可；仍不恢复就重启 `dsh web`（停掉再启动，插件配置在启动时读取）。

**注意**：手工探测目录必须在**沙箱外**跑。沙箱里没有写 `~/.local/share/doubao_cli/doubao-cli-instance.lock` 的权限，
CLI 会以 `RuntimeLock failed to open lock file, file_error=-5`、退出码 1 结束 —— 那是探测环境的限制，不是豆包故障。

---

## 侧栏终端连不上（一直「重新连接」）

先分清两句提示：

| 提示 | 含义 |
|---|---|
| 一直「正在连接…」 | 终端要等「窗口持有」确认；右栏折叠、标签不可见会一直卡住 → 展开右栏、让标签真正显示 |
| 红色 `Terminal attachment requires a Remote invocation` | 有插件覆盖了 `terminalController.attach` 并绑死了 `this`，拿不到 `invocation`（LESSONS #56） |
| `terminal/limit-reached` | 每会话上限 8 个终端（含已退出的），关掉不用的标签 |
| `definition-unavailable` | 有两个插件抢 `remote.terminal` 命名空间，逐个停掉排查 |

排查顺序：

```bash
# 1) dsh web 活着吗
ps -eo pid,lstart,cmd | grep 'bin/dsh web' | grep -v grep

# 2) 终端进程是不是真起来了（父进程应是 dsh web）
ps -eo pid,ppid,cmd | grep -E 'pts/|bash' | grep -v grep | head

# 3) 覆盖终端控制器的插件还在不在
node -e "console.log(require(process.env.HOME+'/.dsh/profiles/web/package.json').dsh.profile.bundles)"
grep -n 'terminal-controller' ~/.dsh/profiles/web/cordis.patch.yml
```

`dsh-remote-local-plugin` 必须在第 3 步的 bundles 列表里**不存在**；存在就是它把 `attach` 绑死了。
移除后重启 `dsh web`（会换 token，页面用新地址重开）。

---

## 发布相关：市场里搜不到，或 PR 被 CI 打回

**症状一：网页列表里有条目，但客户端「插件 → 发现」搜不到。**

不是写错，是两套数据源：PR 只负责 README 列表，客户端索引读 npm 上的 `dsh-plugin-catalog`，
只收**已发布到 npm、有明确版本**的包。先 `npm publish`，再看索引（LESSONS #59）。

**症状二：PR 的 CI 打红叉。**

按顺序自查：文件名是否为 `owner__repo.yml`；`url` 是不是 `https://github.com/owner/repo`；
`category` 在 22 个枚举里（本项目 `model`）；`description.en` 是否单行且以句号结尾；
`icon` 是否是 GitHub 上的 png/jpg/webp（**矢量不收**）；仓库是否满 1 天、有没有 `dsh-plugin` topic。

**症状三：README 里的截图带了本机路径 / 别的项目名。**

闸门只扫文本，图要人眼过（LESSONS #60）：绝对路径、用户名、端口、其他项目名、真实会话内容、
四角的状态栏都看一遍，改完不要只信 `check:publish` 的绿灯。



按这三处查，缺一不可：

```bash
# 1) 配置落盘了没
grep -A 3 backendDefaults ~/.dsh/profiles/web/cordis.patch.yml

# 2) 新建会话后进程 argv 带 flag 了没
ps -eo cmd | grep "doubao acp serve" | grep -v grep

# 3) 桥有没有把 flag 转发给上游
#    桥自己的 argv 是 `node bridge.mjs --model X`，
#    必须由 parseArgv 识别、modelSelectionArgs 追加到上游 argv
```

**常见坑**：桥没识别 `--model` 时是**静默丢弃**，没有任何报错，看起来像「选了没用」。

---

## 改完配置不生效

| 字段 | 生效方式 |
|---|---|
| `command` / `args` / `env` | **静态**，必须重启 |
| `backendDefaults` / `permission` / `idleTimeoutMs` / `probeTimeoutMs` | volatile，热生效 |
| 插件显示元数据（图标 / 详情页） | 启动时读，必须重启 |
| client bundle | 浏览器硬刷新 |

`!!js` 表达式在每次 spawn / 加载时求值，所以改 `command` 理论上不重启也行 ——
但为稳妥起见，改静态字段后仍建议重启。

---

## 端口与进程

### `EADDRINUSE 127.0.0.1:3080`

旧 `dsh web` 没退出。先停掉旧的再启动，或手动：

```bash
pkill -f "bin/dsh web"
ss -lptn 'sport = :3080'      # 确认无输出后再启动
```

### 残留子进程

```bash
pgrep -af "bridge.mjs|acp serve" | grep -v grep
```

正常情况下没有 ACP 会话时不应有 `bridge.mjs` 进程；空闲会话会在 `idleTimeoutMs` 后回收。
