# dsh-doubao-link

把本机登录的豆包 CLI 接成 DeepSeek Harness 的**主模型 provider**
（`ctx.llm.registerAdapter(['doubao'])`），让豆包模型直接出现在 DSH 主模型选择器里。

这是与 `dsh-doubao-acp`（ACP 子代理）不同的路线；两者可以并存，互不覆盖。

> English: [`README.en.md`](README.en.md)

## 界面

模型选择器里的 **Doubao** 分组，目录实时来自 `doubao model list --json`：

![模型选择器中的 Doubao 分组](docs/assets/dsh-doubao-link-model-picker.png)

会话里的工具卡、发图，以及输入框下方的用量行：

![工具卡与用量行](docs/assets/dsh-doubao-link-tool-cards.png)

## 当前状态：可用

- 模型目录（`listModels` / `resolveModel`）读真实 `doubao model list --json`，超时 45 秒；
  读不到时退回 8 条内置快照（只缓存 30 秒），并在 stderr 打印回落原因，不会静默缩水。
  一次选择器只读一次目录，返回值对全部模型复用。
- `stream()` 走自建 ACP 池（`doubao acp serve` 常驻会话）：文本 / 思考增量、
  `stop` / `max-tokens` / `aborted` / `error` 收尾、空回复报 `EMPTY_RESPONSE`、取消走 `session/cancel`。
- **工具语义**：默认豆包的工具由它自己执行，ACP 不会把工具调用交回宿主。所以 provider
  不产出 `tool-call`；工具活动压成一行 `【豆包工具】…`。开 `toolBridge` 后白名单工具改为回到宿主执行。
- **输入框下方一行用量**（浏览器侧 `conversation.composer.dock`）：本轮输出估算、上下文估算、
  真实耗时；`usage` 仍是估算（豆包不上报），积分显示「未提供」。
- **默认权限档 `allow-all`**：豆包可读写会话 cwd、可跑命令，**不经过 DSH 审批层**。
  想收窄用 `DSH_DOUBAO_LINK_PERMISSION_POLICY=auto-read|reject`，重启生效。
  公开使用建议 `auto-read`，并配合反向桥把写操作交回宿主审批。
- **支持发图/截图**：指令框拖图或粘贴后，插件把附件落成 `.doubao-attachments/` 下的文件，让豆包用自己
  的 `Read` 看（ACP 的 prompt 本身拒收 `image` 块）。
- **启动预热**：`warmStart` 默认开，选模型时后台起一条 ACP 通道，第一条消息不用等冷启动。
- 反向 MCP 桥（让 DSH 工具真正参与）已实现并通过真实 DSH 验证：`read/grep/glob/bash/write/edit`
  回到宿主执行，支持审批、沙箱和聊天流工具卡；**默认关闭**，见 `docs/USAGE.zh.md` 4.5 节。

## 安装

```bash
# 已发布包
dsh plugin --profile web add dsh-doubao-link

# 或从本地源码
git clone https://github.com/zhangli85cn/dsh-doubao-link.git
dsh plugin --profile web add link:$(pwd)
```

重启 DSH（插件在启动时加载），浏览器 `Ctrl+Shift+R` 硬刷新。模型选择器里出现 **Doubao**。

前置：Node.js >= 22、DSH `>= 0.2.2-rc.5 < 0.3.0`、豆包 CLI 已登录（`doubao auth status` 通过）。
插件不实现自己的登录流程，直接复用 CLI 的登录态。

## 开发

```bash
npm test          # 73 例全绿（目录 12 + adapter 12 + 流式 19 + 客户端用量行 10 + 桥 3
                  # + 工具卡 3 + 图片 4 + 会话池 4 + 注入 4 + 配置 2）
npm run check     # 11 个文件语法检查，退出码 0
```

测试用 `test/fixtures/fake-acp.mjs` 假 ACP 服务，不碰真豆包、不花钱、不联网。

## 文档

**随包发布**

| 想看什么 | 去哪 |
|---|---|
| 怎么用（安装 / UI / 权限档位 / 配置 / 运维 / 故障 / 回滚） | [`docs/USAGE.zh.md`](docs/USAGE.zh.md) |
| 排错步骤（按症状查） | [`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md) |
| 字段与限制（中英） | [`docs/DETAIL.zh.md`](docs/DETAIL.zh.md) / [`docs/DETAIL.md`](docs/DETAIL.md) |

**仓库内开发笔记**（不随 npm 包发布）

| 想看什么 | 去哪 |
|---|---|
| 现在做到哪、下一步做什么 | [`docs/STATUS.md`](https://github.com/zhangli85cn/dsh-doubao-link/blob/main/docs/STATUS.md) |
| 已实测的结论（踩坑记录） | [`docs/LESSONS.md`](https://github.com/zhangli85cn/dsh-doubao-link/blob/main/docs/LESSONS.md) |
| 能力缺口与反向桥设计 | [`docs/ROADMAP.md`](https://github.com/zhangli85cn/dsh-doubao-link/blob/main/docs/ROADMAP.md) |
| 接手开发（目标、契约、探针、验收清单） | [`HANDOFF.md`](https://github.com/zhangli85cn/dsh-doubao-link/blob/main/HANDOFF.md) |

## 许可

MIT，见 [LICENSE](LICENSE)。
