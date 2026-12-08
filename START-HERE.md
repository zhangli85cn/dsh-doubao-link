# 新项目开工指令（复制到新会话）

> **注意：本文件是 2026-12-08 07:30 的历史开工指令，文中的“当前起点”（17 例、stream 未实现）
> 早已过时。** 新会话请读 `docs/STATUS.md`（现状与待办入口）与 `HANDOFF.md` 第 14 节；
> 这里保留原文只为复现当年的任务边界。

> 把下面「=== 开工指令开始 ===」到「=== 开工指令结束 ===」之间的全文复制到新会话（DSH / CodeBuddy / 豆包 ACP 均可）。
> 派给豆包 CLI 时要把约束写全：它 2.39.2 不自动加载本仓库的 skill（LESSONS #29）。

=== 开工指令开始 ===

工作目录：/home/lee/share/doubao-link（就是当前工作区，不要换目录）。

先按顺序读：
1. HANDOFF.md —— 交接全文：目标、AGY/WorkBuddy 参照物、LlmAdapter 契约、4 个探针、验收清单
2. docs/LESSONS.md —— 33 条豆包实测结论（尤其 #1 握手形状 / #2 非法模型 / #3 强度 / #4b 模型目录 / #6 工具元数据 / #7 MCP 阻塞 / #30 不要嵌套 doubao -p）
3. docs/ROADMAP.md —— 反向 MCP 阻塞与 Skill 注入结论
如果是 DSH 会话，再加载 dsh-doc skill 读它的 references/plugin-development.md / host-plugin.md / practices.md / llm-streaming.md。
注意：dsh-project skill 只在旧项目 /home/lee/share/doubao-acp 生效，本新项目里不要依赖它自动加载。

目标：
把 DoubaoAdapter.stream() 从 NOT_IMPLEMENTED 做成真正的 DSH provider 流式实现，
让豆包模型出现在 DSH 主模型选择器。先做 HANDOFF.md 第 6 节的探针 A/B/C/D，
用原始输出回答：豆包 ACP 能否产出 host-executed tool-call 让 DSH 执行。
探针 A 没过之前，不要宣称 provider 语义与 AGY/WorkBuddy 等价，不要伪造 stream 成功。

当前起点（已核实）：
- 模型目录 listModels/resolveModel 已接真实 doubao model list --json，含兜底清单
- npm test → 17 例全绿（12 例移植目录测试 + 5 例 adapter 骨架测试）
- stream() 故意以 NOT_IMPLEMENTED 终止失败
- cordis.patch.yml 只有一条 insert，不覆盖 subagent-acp-resume

硬约束：
- 改完必须跑：cd /home/lee/share/doubao-link && npm test（当前 17 例，应全绿）+ npm run check
  - 旧项目复测（可选但推荐）：cd /home/lee/share/doubao-acp/plugin && npm test（应 60 例全绿）
- 不要改旧项目 /home/lee/share/doubao-acp/ 的任何文件（它正在 web profile 里用）
- 不要覆盖 subagent-acp-resume（新插件只 insert 自己一行，provider 与 ACP 子代理并存）
- 不要写 dsh-acp-resume 的 model / effort 字段（非 volatile，会触发重载 + disposeAll 杀在途会话），不要动它的 src/run.ts
- 不要删任何 node_modules/@deepseek-ai/*
- 不要重启 DSH，不要执行 plugin_manager 安装/启用/改 profile，不要碰 ~/.dsh/profiles/（除非我明确要求）
- 不要在豆包 ACP 会话里再跑 doubao -p（继承会话 env 会挂死；要验证就从外部跑或 env -i）
- 握手 clientInfo 必须 name 和 version 都是字符串、name 不能全空白（LESSONS #1）
- 只认实测证据：贴命令、贴原始输出、贴行号；实验在 /tmp 副本做，别直接改工作区
- 改 client 代码后需要浏览器 Ctrl+Shift+R 硬刷新（但本轮先别装/别刷）

完成后汇报（按这个结构，别只说「已完成」）：
1. 改了哪些文件（绝对路径 + 每文件一句话说明）
2. 跑了哪些校验（完整命令）
3. 每项校验的原始输出（npm test 汇总行、探针的 JSON 事件、必要的 diff/ls）
4. 没做到的部分如实说明，不粉饰

=== 开工指令结束 ===
