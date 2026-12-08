# 发布清单（PUBLISH）

这份文档只解决一件事：把当前代码变成一个**别人能安装、市场能收录**的插件。
涉及三个外部动作：推 GitHub、发 npm、向 `awesome-dsh-plugin` 投稿。前两个需要账号权限，第三个有仓库年龄门槛。

## 0. 每次发版前先跑闸门

```bash
npm test              # 73 例
npm run check         # 语法检查
npm run check:publish # 包元数据 / 市场材料 / 发布物边界 / 本机路径
```

`check:publish` 是只读脚本（`scripts/publish-check.mjs`），逐项核对：

- `private` 已去掉、`repository`/`homepage`/`bugs` 指向同一仓库、`keywords` 含 `dsh-plugin`；
- `dsh.bundle.patch` 存在且 patch 里真有 `insert`，`main` 指向的文件存在；
- `LICENSE`、`README.en.md`、`CHANGELOG.md`、`screenshots.json`、`docs/assets/icon-180.png` 齐全；
- `npm pack` 产物里没有 `HANDOFF.md` / `docs/SESSION-*` / `docs/LESSONS.md` / `.backup` / `test`；
- 打包文本里没有 `/home/<user>`、`launcher.sh`、局域网 IP 之类本机信息。

任何一项失败都会打印 `✗ 具体项 —— 原因` 并以 1 退出。全通过才是 `READY`。

**闸门看不到图**：它只扫文本与打包清单，PNG 里可能带着本机路径、用户名、别的项目名、真实会话内容。
每次上架前按 LESSONS #60 的五条清单逐张人眼过一遍 —— 仓库首页和市场卡片展示的就是这几张图，
传播面比 README 更大。

## 1. GitHub

仓库：`https://github.com/zhangli85cn/dsh-doubao-link`

- 分支 `main`，首个提交是 `0.1.0`；
- 仓库需要 **`dsh-plugin` topic**（市场 CI 会查）；
- Release `v0.1.0` 附带 `dsh-doubao-link-0.1.0.tgz`，给不能从源码安装的环境用；
- README 首屏的截图引用的是 `docs/assets/` 下的 PNG，`screenshots.json` 是同一组路径，市场爬虫按它取图。

## 2. npm

**为什么必须先发 npm**：`awesome-dsh-plugin` 的 README 列表与市场索引用的是两套数据。README 条目靠 PR 合并，一看 GitHub 仓库即可；而 `dsh` 客户端「插件 → 发现 → 索引源」读的是 npm 上的 `dsh-plugin-catalog`（format 1 的 `index.json`），**只收录已在 npm 发布、有明确版本的插件**。因此只投 PR 不发 npm，插件会出现在列表页，却搜不到、也装不到市场里。

本机默认 registry 是 `registry.npmmirror.com`，**镜像站不能发布新包**。

```bash
npm login --registry https://registry.npmjs.org
npm publish --registry https://registry.npmjs.org
```

发布后不要以命令输出为准，按产物核验：

```bash
curl -s https://registry.npmjs.org/dsh-doubao-link | jq '. ["dist-tags"].latest, .versions[."dist-tags".latest].dist.tarball'
```

`latest` 必须等于刚发的版本，`tarball` 必须能下载。新包名第一次发布可能只留下 `0.0.0-stage` 占位，等几分钟或重发同一版本；国内用户走镜像，必要时让它重新抓取：

```bash
curl -X PUT https://registry.npmmirror.com/dsh-doubao-link/sync
```

确认安装可用（干净 profile）：

```bash
dsh plugin --profile verify add dsh-doubao-link
```

## 3. awesome-dsh-plugin 投稿

投稿只需要**一个文件**，内容已经准备好：`market/zhangli85cn__dsh-doubao-link.yml`。

1. Fork `https://github.com/awesome-dsh-plugin/awesome-dsh-plugin`；
2. 把 `market/zhangli85cn__dsh-doubao-link.yml` 复制成 `data/plugins/zhangli85cn__dsh-doubao-link.yml`（文件名必须与 `url` 推出的 slug 一致）；
3. 在该仓库里跑 `npm ci && node scripts/generate-readme.mjs` 做本地预检（它会跑 CI 那套校验）；
4. 只提交这一个文件，开 PR。**不要手改 README**，README 由脚本生成。

会自动检查：`dsh.bundle` 能从仓库 `package.json` 读到、仓库创建满 **1 天**、`dsh-plugin` topic、描述单行、分类合法、图标是 GitHub 上的位图；**一个 PR 最多 3 条**（我们只投 1 条）。人工会核对描述是否与代码一致——所以条目里不写模型数量、不写"最强"这类词。

条目里的 `tarball` 是可选项，本意是给「无法从源码安装」的插件用；本项目能直接用仓库源码安装，保留它是为了照顾不方便 clone 的环境，CI 允许。若评审觉得冗余，删掉这一行即可，不影响安装。

**顺序不能颠倒**：PR 只进 README 列表；客户端市场读的是 npm 上的 `dsh-plugin-catalog/index.json`，只收 npm 已发布、有明确版本的包（见 §2 与 LESSONS #59）。所以先发 npm，再提 PR。

仓库创建于 `2026-12-08 23:24`（CST），满一天是 `2026-12-09 23:24` 之后，早于这个时间提交会被 CI 直接拒。

## 4. 投稿时不要在描述里夸大的三件事

- **平台**：只在 Linux 上完整验证过；macOS / Windows 的路径处理在代码里，但没有进发布测试矩阵。条目里不写"跨平台"，只在 README 的 Known limitations 里说明。
- **CLI 契约**：`doubao model list --json` 与 ACP 行为都不是公开接口，CLI 升级可能需要跟进；失败时表现为目录回落到 8 个模型并打日志。
- **权限默认**：`permissionPolicy` 默认 `allow-all`，豆包自带工具不经过 DSH 审批。公开版这一点在 README 里单独成节警告；如果后续改成 `auto-read` 默认，记得同步 `cordis.patch.yml`、README 和 `docs/USAGE.zh.md` 三处。

## 5. 版本与回滚

- 版本号只改 `package.json` 与 `CHANGELOG.md`，tag 用 `v<version>`；
- 插件通过 `link:` 装载时，代码改动重启即生效；通过 npm 装载时，升级后同样需要重启 `dsh web`；
- 回滚：`npm dist-tag add dsh-doubao-link@<旧版本> latest`，或本地 `dsh plugin --profile web add link:<checkout>`。
