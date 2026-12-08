/**
 * dsh-doubao-link —— host 入口。
 *
 * 只 insert 自己一行，不覆盖 subagent-acp-resume。
 * 注册豆包 provider：listModels / resolveModel 读真实 CLI 目录，stream() 走自建 ACP 池。
 *
 * @module dsh-doubao-link
 */

import process from 'node:process'
import { createRequire } from 'node:module'
import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import z from '@deepseek-ai/schemastery'
import { DoubaoAdapter, PROVIDER } from './adapter.js'
import { DoubaoMcpBridge } from './doubao/bridge.mjs'

/** 取 agent 当前模型步骤的 turn/step，工具卡记录按它归位。 */
function currentStep(agent) {
  const log = agent?.session?.log
  if (!Array.isArray(log)) return undefined
  for (let index = log.length - 1; index >= 0; index -= 1) {
    const event = log[index]
    if (event?.type === 'step/start' && typeof event.data?.turn === 'number' && typeof event.data?.step === 'number') {
      return { turn: event.data.turn, step: event.data.step }
    }
  }
  return undefined
}

/** 卡片只留定位信息，别把 write 的整段 content 写进会话日志。 */
export function toolCardArguments(name, raw) {
  const text = typeof raw === 'string' ? raw : ''
  try {
    const parsed = text === '' ? {} : JSON.parse(text)
    const keys = name === 'bash' ? ['command'] : ['file_path', 'path', 'pattern', 'query']
    const picked = {}
    for (const key of keys) if (parsed?.[key] !== undefined) picked[key] = parsed[key]
    if (Object.keys(picked).length > 0) return JSON.stringify(picked)
  } catch { /* 非 JSON 就截断原文。 */ }
  return text.slice(0, 400)
}

/** 工具结果压成卡片可显示的短文本。 */
export function previewToolResult(result) {
  if (result === null || typeof result !== 'object') return String(result ?? '').slice(0, 800)
  const blocks = Array.isArray(result.content) ? result.content : []
  const text = blocks
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
  if (text !== '') return text.slice(0, 800)
  if (typeof result.value === 'string') return result.value.slice(0, 800)
  if (result.value !== undefined) return JSON.stringify(result.value).slice(0, 800)
  return ''
}

let sessionModulePromise
/** 从 DSH 自己的安装目录取 session 模块，保证 appendPluginRecord 作用于同一份 Session 类。 */
async function loadSessionModule() {
  if (sessionModulePromise !== undefined) return sessionModulePromise
  sessionModulePromise = (async () => {
    try {
      return await import('@deepseek-ai/dsh-session')
    } catch { /* 插件是外链安装，通常解析不到，退回 DSH bin 的解析根。 */ }
    const bin = process.argv[1]
    if (typeof bin !== 'string' || bin === '') throw new Error('找不到 DSH 入口，无法写工具卡记录')
    const requireFromDsh = createRequire(realpathSync(bin))
    return await import(pathToFileURL(requireFromDsh.resolve('@deepseek-ai/dsh-session')).href)
  })()
  return sessionModulePromise
}

/**
 * 取图片附件在宿主上的归一化文件路径。
 *
 * 必须走 `ctx.get('attachments')`：本插件只 `inject = ['llm']`，直接读 `ctx.attachments` 会抛
 * `cannot get property "attachments" without inject`（可选链挡不住，抛错发生在 getter 里），
 * 再被外层 catch 吞成 undefined，于是每张图都降级成「没有本地副本」（LESSONS #57）。
 *
 * @param {any} ctx 插件上下文
 * @param {{ attachment?: any }} ref 图片附件引用
 * @returns {string | undefined}
 */
export function imageHostPath(ctx, ref) {
  const attachments = typeof ctx?.get === 'function' ? ctx.get('attachments') : undefined
  return attachments?.imageHostPath(ref)
}

/** 写一条 ignorable 插件记录；失败只丢卡片，不影响工具执行。 */
async function appendBridgeRecord(agent, type, data, log) {
  try {
    const { appendPluginRecord } = await loadSessionModule()
    appendPluginRecord(agent.session, type, data)
  } catch (error) {
    log(`[cards] 写 ${type} 失败：${error?.message ?? error}`)
  }
}

export const name = 'dsh-doubao-link'
export const inject = ['llm']

export const Config = z.object({
  command: z.string().default('doubao'),
  /** 传给豆包的启动参数；默认起 ACP 服务。 */
  args: z.array(z.string()).default(['acp', 'serve']),
  /** 读目录的超时；豆包冷启动可能先在崩溃监控注册上空转 25 秒，所以默认 45 秒。 */
  catalogTimeoutMs: z.number().min(1000).max(120000).default(45000),
  /** 空串表示「跟随会话 cwd」，再退回进程 cwd。 */
  workspaceRoot: z.string().default(''),
  /**
   * 豆包自己那套工具（Bash / Read / Write）的许可策略：
   * - `allow-all`：全部放行（等于把工作区交给豆包，DSH 的审批层不参与）—— 当前默认
   * - `auto-read`：只放行只读类（read / search / fetch / think），写与执行一律拒绝（保守档）
   * - `reject`：全部拒绝，豆包只能纯文本回答
   */
  permissionPolicy: z.string().default('allow-all'),
  /**
   * 反向 MCP 桥：把本届步骤的 DSH 工具通过 stdio MCP 提供给豆包，
   * 由宿主执行（审批 / 沙箱 / 结果事件都在宿主侧）。
   * 关闭时退回豆包内置工具 + 文本说明。
   */
  toolBridge: z.boolean().default(false),
  /** 桥暴露哪些 DSH 工具（按名字精确匹配）。默认只读三件套，外加 bash 用于验证审批。 */
  toolBridgeAllowlist: z.array(z.string()).default(['read', 'grep', 'glob', 'bash', 'write', 'edit']),
  /**
   * 声明给 DSH 的上下文窗口（tokens）。0 = 不声明，走宿主默认阈值。
   * 豆包目录不提供窗口字段，所以这里只认显式配置，不猜。
   */
  contextWindow: z.number().min(0).default(0),
  /** 是否把豆包的工具活动压成一行文本说明，方便用户看到它动了哪些文件。 */
  showToolActivity: z.boolean().default(true),
  /**
   * 输入框下方的豆包用量行（浏览器侧）。
   * 豆包 CLI 不上报 token / 积分，这一行是字符启发式估算 + 宿主上下文估算。
   */
  showUsagePill: z.boolean().default(true),
  /**
   * 估算折算率：每 1K tokens 记多少豆包积分。
   * 默认 0 = 不折算（显示「积分未提供」）。豆包没有公开的 token→积分换算，
   * 填一个数字就等于自定口径，界面上会明确标「估」。
   */
  creditPerKToken: z.number().min(0).default(0),
  /** 常驻会话空闲回收（毫秒）。 */
  idleTimeoutMs: z.number().min(10000).max(86_400_000).default(600_000),
  /** 常驻会话上限；只淘汰空闲的，绝不杀在途回合。 */
  maxSessions: z.number().min(1).max(32).default(4),
  /** 单回合上限（毫秒）。 */
  turnTimeoutMs: z.number().min(10000).max(3_600_000).default(600_000),
  /** 取消后等豆包收尾的宽限（毫秒），超时就关掉该会话。 */
  cancelGraceMs: z.number().min(500).max(60_000).default(5_000),
  /** 启动时先读一次模型目录，用户第一次打开选择器不用等 `doubao model list`。 */
  prefetchModels: z.boolean().default(true),
})

/**
 * 取会话的 cwd（`SessionHeader.cwd`）。
 * `sessions` 不是本插件的必需依赖，取不到就当没有，退回进程 cwd。
 * @param {any} ctx
 * @param {string} sessionId
 */
function sessionCwd(ctx, sessionId) {
  try {
    const store = ctx.sessions ?? (typeof ctx.get === 'function' ? ctx.get('sessions') : undefined)
    const session = store?.get?.(sessionId)
    const cwd = session?.header?.cwd
    return typeof cwd === 'string' && cwd !== '' ? cwd : undefined
  } catch {
    return undefined
  }
}

export function apply(ctx, config) {
  const getConfig = () => config
  const debug = process.env.DSH_DOUBAO_LINK_DEBUG === '1'
  if (config.permissionPolicy === 'allow-all') {
    // 说清楚：这个档位下豆包的写文件 / 跑命令不再经过 DSH 审批层。
    process.stderr.write('[dsh-doubao-link] permissionPolicy=allow-all：豆包内置工具不受 DSH 审批约束\n')
  }
  const bridge = config.toolBridge
    ? new DoubaoMcpBridge({
        allowlist: Array.isArray(config.toolBridgeAllowlist) ? config.toolBridgeAllowlist : undefined,
        log: debug ? (line) => process.stderr.write(`[dsh-doubao-link] ${line}\n`) : () => {},
        executeTool: async (sessionId, name, args, signal) => {
          const tools = typeof ctx.get === 'function' ? ctx.get('tools') : undefined
          const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
          const agent = agents?.get?.(sessionId)
          if (tools === undefined || agent === undefined) {
            throw new Error('宿主缺少 tools/agents 服务，无法执行桥接工具')
          }
          if (typeof tools.executable === 'function' && tools.executable(name, agent) === undefined) {
            throw new Error(`宿主工具不可用：${name}`)
          }
          const callId = `doubao-bridge-${Date.now()}-${Math.random().toString(16).slice(2)}`
          const argsText = typeof args === 'string' ? args : JSON.stringify(args ?? {})
          const step = currentStep(agent) ?? {}
          const cardLog = (line) => { if (debug) process.stderr.write(`[dsh-doubao-link] ${line}\n`) }
          await appendBridgeRecord(agent, 'plugin:dsh-doubao-link/tool-call', {
            id: callId,
            name,
            arguments: toolCardArguments(name, argsText),
            turn: step.turn,
            step: step.step,
            startedAt: Date.now(),
          }, cardLog)
          const startedAt = Date.now()
          try {
            const batch = await tools.execute({
              calls: [{ type: 'tool-call', id: callId, name, arguments: argsText }],
              signal,
              agent,
            })
            const first = batch?.results?.[0]?.result
            if (first === undefined) throw new Error(`工具没有返回结果：${name}`)
            await appendBridgeRecord(agent, 'plugin:dsh-doubao-link/tool-result', {
              id: callId,
              name,
              isError: first?.isError === true,
              output: previewToolResult(first),
              durationMs: Date.now() - startedAt,
            }, cardLog)
            return first
          } catch (error) {
            await appendBridgeRecord(agent, 'plugin:dsh-doubao-link/tool-result', {
              id: callId,
              name,
              isError: true,
              output: String(error?.message ?? error),
              durationMs: Date.now() - startedAt,
            }, cardLog)
            throw error
          }
        },
      })
    : null
  const adapter = new DoubaoAdapter({
    bridge,
    getConfig,
    resolveCwd: (sessionId) => {
      const root = typeof config.workspaceRoot === 'string' ? config.workspaceRoot.trim() : ''
      if (root !== '') return root
      if (sessionId === undefined) return undefined
      return sessionCwd(ctx, String(sessionId))
    },
    // 图片附件只在宿主里存了一份归一化文件；拿它的路径去复制（LESSONS #52/#57）。
    resolveImagePath: (ref) => {
      try {
        return imageHostPath(ctx, ref)
      } catch (error) {
        if (debug) process.stderr.write(`[dsh-doubao-link] [image] imageHostPath 失败：${error?.message ?? error}\n`)
        return undefined
      }
    },
    log: debug ? (line) => process.stderr.write(`[dsh-doubao-link] ${line}\n`) : () => {},
    // 目录回落必须常开打印：模型列表缩水时，日志里得能看到「为什么」而不是一片安静。
    catalogLog: (line) => process.stderr.write(`[dsh-doubao-link] ${line}\n`),
  })
  const release = ctx.llm.registerAdapter([PROVIDER], adapter)
  // 目录预读：失败无所谓（真正用到时会再读），只是把一次 CLI 耗时挪到启动后。
  if (config.prefetchModels !== false) {
    void adapter.listModels(PROVIDER).catch(() => {})
  }
  ctx.effect(() => () => {
    release()
    void adapter.dispose()
  })
}
