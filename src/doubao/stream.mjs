/**
 * `GenerateOptions` → 豆包 ACP `session/prompt`，`session/update` → 适配器 `StreamChunk`。
 *
 * 语义边界（探针 A 实测，docs/LESSONS.md #34）：
 * 豆包**不会**把工具调用交回宿主执行。它的内置工具（Bash / Read / Write …）
 * 在豆包自己的运行时里跑完，只通过 `session/update` 的 `tool_call` /
 * `tool_call_update` 汇报状态，中间用 `session/request_permission` 向宿主**申请许可**。
 * 因此这里：
 * - 绝不把豆包的工具事件翻译成 `tool-call` 块（DSH 会去执行、等于二次执行）；
 * - 把它压成一行工具活动说明（可关，`showToolActivity`）；开了反向桥的调用改由卡片呈现；
 * - `<finish>` 永远是 `stop` / `max-tokens` / `aborted` / `error`，不会是 `tool-calls`。
 * 宿主工具要真正进豆包，只有反向 MCP 一条路（已落地，默认关闭，见 USAGE 4.5）。
 * 图片：ACP 拒收 image 块，改为落盘成文件、让豆包自己 Read（见 images.mjs）。
 *
 * @module dsh-doubao-link/doubao/stream
 */

import process from 'node:process'

import { materializeImages } from './images.mjs'
import { commonPrefixLength, lastKnownIndex, renderTail } from './render.mjs'

/** 被宿主当成「文件读」类的工具 kind —— 默认策略下允许自动放行。 */
const READ_ONLY_KINDS = new Set(['read', 'search', 'fetch', 'think'])

/** 工具说明里保留的最大字符数，避免 rawInput 把整段脚本贴进聊天记录。 */
const TOOL_DETAIL_MAX = 140

/**
 * 一个「通知 → 文本」的缓冲队列：通知在 RPC 回调里 push，生成器按需 drain。
 * 之所以要它：ACP 的流是**通知**，而 `session/prompt` 是一个 await 的 RPC，
 * 两者不在同一条调用栈上。
 */
class ChunkQueue {
  constructor() {
    /** @type {any[]} */
    this._items = []
    /** @type {(() => void) | null} */
    this._wake = null
    this._closed = false
  }

  /** @param {any | any[]} chunks 单个 chunk 或一批 chunk */
  push(chunks) {
    const list = Array.isArray(chunks) ? chunks : [chunks]
    for (const chunk of list) this._items.push(chunk)
    this._wake?.()
    this._wake = null
  }

  close() {
    this._closed = true
    this._wake?.()
    this._wake = null
  }

  /** @returns {AsyncGenerator<any>} */
  async *drain() {
    for (;;) {
      while (this._items.length > 0) {
        const next = this._items.shift()
        if (next !== undefined) yield next
      }
      if (this._closed) return
      await new Promise((resolve) => { this._wake = resolve })
    }
  }
}

/**
 * 判断一条 `tool_call` 是否来自反向 MCP 桥（而不是豆包内置工具）。
 *
 * 豆包对 MCP 工具的标题实测有三种形态（2026-12-08 真机报文）：
 * - `正在使用mcp__acp_8314b75621ac3973__read`（tool_call，前缀是中文动词）
 * - `mcp__dsh__read`
 * - `dsh / read`（`session/request_permission` 里的标题）
 *
 * 所以不能只判断「以 mcp__ 开头」：`mcp__` 可能出现在句中。
 * 认不出来就会让同一次调用既出卡片、又打印一行【豆包工具】，重复展示。
 *
 * @param {unknown} title 工具标题
 * @param {string} [serverName] MCP server 名（`session/new` 里声明的那个）
 */
export function isBridgeToolCall(title, serverName = 'dsh') {
  const text = typeof title === 'string' ? title.trim() : ''
  if (text === '') return false
  if (/mcp__[A-Za-z0-9_]+__/i.test(text)) return true
  const escaped = String(serverName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${escaped}\\s*/\\s*`, 'i').test(text)
}

/**
 * 把 ACP 的 `tool_call` / `tool_call_update` 压成一行说明。
 * @param {any} update
 */
function toolActivityText(update) {
  const kind = typeof update?.kind === 'string' ? update.kind : 'other'
  const title = typeof update?.title === 'string' ? update.title.trim() : ''
  const rawInput = update?.rawInput
  let detail = ''
  if (rawInput !== null && typeof rawInput === 'object') {
    for (const key of ['command', 'commandLine', 'path', 'filePath', 'query']) {
      const value = rawInput[key]
      if (typeof value === 'string' && value.trim() !== '') { detail = value.trim(); break }
    }
  }
  if (detail.length > TOOL_DETAIL_MAX) detail = `${detail.slice(0, TOOL_DETAIL_MAX)}…`
  const label = title === '' ? kind : `${title}（${kind}）`
  return `【豆包工具】${label}${detail === '' ? '' : `：${detail}`}`
}

/**
 * 按策略回答 `session/request_permission`。
 *
 * 豆包给的选项实测为 `allow_once` / `reject_once`（探针 A），但协议允许 allow_always /
 * reject_always，所以按 `kind` 匹配而不是写死 optionId。
 *
 * 桥接的 MCP 工具在 ACP 里也会走同一条许可请求；它是宿主自己执行的工具，
 * 不应该被「拒绝内置工具」的策略一起拒掉，所以桥开启时对 MCP 来源单独放行。
 *
 * @param {any} params
 * @param {'allow-all' | 'auto-read' | 'reject'} policy
 * @param {{ bridge?: boolean }} [context]
 */
export function permissionResponse(params, policy, context = {}) {
  const title = typeof params?.toolCall?.title === 'string' ? params.toolCall.title : ''
  if (context.bridge === true && /mcp__|^dsh \/ /i.test(title)) {
    const options = Array.isArray(params?.options) ? params.options : []
    const picked = options.find(option => String(option?.kind).startsWith('allow'))
      ?? options.find(option => String(option?.optionId).startsWith('allow'))
    return picked === undefined || typeof picked.optionId !== 'string'
      ? { outcome: { outcome: 'cancelled' } }
      : { outcome: { outcome: 'selected', optionId: picked.optionId } }
  }
  const requested = typeof params?.toolCall?.kind === 'string' ? params.toolCall.kind : 'other'
  const allow = policy === 'allow-all'
    ? true
    : policy === 'reject'
      ? false
      : READ_ONLY_KINDS.has(requested)
  const options = Array.isArray(params?.options) ? params.options : []
  const wanted = allow
    ? ['allow_once', 'allow_always', 'allow']
    : ['reject_once', 'reject_always', 'reject']
  const picked = options.find((option) => wanted.includes(option?.kind))
    ?? options.find((option) => wanted.includes(option?.optionId))
  if (picked === undefined || typeof picked.optionId !== 'string') {
    // 没得选就报「取消」：让豆包停下来，而不是假装通过。
    return { outcome: { outcome: 'cancelled' } }
  }
  return { outcome: { outcome: 'selected', optionId: picked.optionId } }
}

/**
 * 把豆包的错误翻成 provider-neutral 的 `LlmFailure.code`。
 * @param {any} error
 * @returns {{ code: string, message: string }}
 */
export function classifyFailure(error) {
  const message = typeof error?.message === 'string' && error.message !== '' ? error.message : String(error)
  const rpcCode = typeof error?.code === 'number' ? error.code : undefined
  const dataReason = typeof error?.data?.reason === 'string' ? error.data.reason : ''
  if (dataReason === 'session_busy' || rpcCode === -32901) {
    return { code: 'SESSION_BUSY', message }
  }
  if (/(not\s*logged\s*in|unauthoriz|unauthenticat|login\s*required|auth\s*failed|未登录|请先登录|登录已过期)/i.test(message)) {
    return { code: 'AUTH_REQUIRED', message }
  }
  if (error?.stage === 'timeout') return { code: 'TIMEOUT', message }
  if (error?.stage === 'aborted') return { code: 'ABORTED', message }
  if (error?.stage === 'spawn') return { code: 'PROCESS_SPAWN_FAILED', message }
  if (error?.stage === 'exit') return { code: 'PROCESS_EXIT', message }
  if (rpcCode === -32602) return { code: 'INVALID_REQUEST', message }
  return { code: 'PROVIDER_ERROR', message }
}

/**
 * 一次流式调用。
 *
 * @param {any} options GenerateOptions（被宿主深冻结，只读）
 * @param {{
 *   pool: import('./pool.mjs').DoubaoSessionPool,
 *   getConfig: () => any,
 *   resolveCwd: (sessionId?: string) => string | undefined,
 *   log?: (line: string) => void,
 * }} deps
 */
export async function* streamDoubao(options, deps) {
  const cfg = deps.getConfig() ?? {}
  const signal = options?.signal
  const log = deps.log ?? (() => {})

  const failFinish = (code, message) => ({
    type: 'finish',
    reason: { kind: 'error', failure: { code, message } },
  })
  const abortFinish = (message) => ({
    type: 'finish',
    reason: { kind: 'aborted', failure: { code: 'ABORTED', message } },
  })

  if (signal?.aborted) { yield abortFinish('aborted by caller'); return }

  const messages = Array.isArray(options?.messages) ? options.messages : []
  if (messages.length === 0) {
    yield failFinish('EMPTY_REQUEST', 'GenerateOptions.messages 为空，没有可发送的内容')
    return
  }

  const sessionKey = options?.sessionId === undefined ? '' : String(options.sessionId)
  const purpose = typeof options?.purpose === 'string' ? options.purpose : ''
  const model = typeof options?.model === 'string' ? options.model : ''
  const effort = typeof options?.reasoningEffort === 'string' ? options.reasoningEffort : ''
  const cwd = deps.resolveCwd(options?.sessionId) || cfg.workspaceRoot || process.cwd()
  // 图片：ACP 的 prompt 拒收 image 块（LESSONS #52），改为落盘 + 让豆包用 Read 打开。
  const { messages: promptMessages } = await materializeImages(messages, {
    resolveHostPath: deps.resolveImagePath,
    cwd,
    log,
  })
  const transient = purpose !== ''
  const bridge = deps.bridge ?? null
  // 只有主回合接桥：标题/摘要等辅助回合同样用 sessionId，会覆盖主回合的工具清单。
  const bridgeOn = bridge !== null && sessionKey !== '' && (purpose === '' || purpose === 'main')
  const key = [sessionKey === '' ? 'anon' : sessionKey, purpose === '' ? 'main' : purpose, model, effort, cwd, bridgeOn ? 'mcp' : 'no-mcp'].join('｜')

  /** 本届步骤的工具清单进桥；取 MCP server 描述失败就降级为无桥，不要整轮失败。 */
  let mcpServers = []
  /** 桥的 MCP server 名；工具标题形如 `<name> / <tool>`，用来识别桥来源的调用。 */
  let mcpServerName = 'dsh'
  if (bridgeOn) {
    bridge.setStepTools(sessionKey, options?.tools)
    try {
      mcpServers = [await bridge.descriptor(sessionKey)]
      if (typeof mcpServers[0]?.name === 'string' && mcpServers[0].name !== '') mcpServerName = mcpServers[0].name
    } catch (error) {
      log(`[bridge] 启动失败，本轮退回内置工具：${error?.message ?? error}`)
      mcpServers = []
    }
  }

  const permissionPolicy = cfg.permissionPolicy ?? 'auto-read'
  const showToolActivity = cfg.showToolActivity !== false
  const turnTimeoutMs = Number.isFinite(cfg.turnTimeoutMs) ? cfg.turnTimeoutMs : 600_000
  const cancelGraceMs = Number.isFinite(cfg.cancelGraceMs) ? cfg.cancelGraceMs : 5_000

  /** 只有 permission 会用到；其它宿主请求一律明确拒绝，免得豆包干等。 */
  const handleRequest = (method, params, id) => {
    const connection = entry.connection
    if (method === 'session/request_permission') {
      const answer = permissionResponse(params, permissionPolicy, { bridge: bridgeOn })
      log(`[perm] ${params?.toolCall?.kind ?? '?'} ${params?.toolCall?.title ?? ''} → ${answer.outcome.outcome === 'selected' ? answer.outcome.optionId : 'cancelled'}`)
      connection.reply(id, answer)
      return
    }
    connection.replyError(id, -32601, `dsh-doubao-link 不实现客户端方法 ${method}`)
  }

  /** @type {import('./pool.mjs').PoolEntry | undefined} */
  let entry
  let released = false

  try {
    entry = await deps.pool.acquire({
      key,
      cwd,
      model,
      effort,
      signal,
      transient,
      mcpServers,
    })
    entry.connection.onRequest = handleRequest
    entry.active += 1
  } catch (error) {
    const failure = classifyFailure(error)
    yield { type: 'finish', reason: { kind: 'error', failure } }
    return
  }

  const queue = new ChunkQueue()
  /** 当前打开的块：'text' | 'reasoning' | null */
  let openType = null
  let openText = ''
  let blockIndex = 0
  let emittedBlocks = 0
  let aborted = false
  let finished = false
  const seenToolCalls = new Set()
  /** 已经显示过的说明文案；同一条不重复刷（豆包常连发多个同名 read 步骤）。 */
  const emittedToolLabels = new Set()

  const closeOpen = () => {
    if (openType === null) return []
    const block = openType === 'text' ? { type: 'text', text: openText } : { type: 'reasoning', text: openText }
    const chunk = { type: 'block-end', index: blockIndex, block }
    openType = null
    openText = ''
    blockIndex += 1
    return [chunk]
  }

  const ensureBlock = (type) => {
    if (openType === type) return []
    const close = closeOpen()
    openType = type
    openText = ''
    return [...close, { type: 'block-start', index: blockIndex, blockType: type }]
  }

  const appendDelta = (type, text) => {
    if (typeof text !== 'string' || text === '') return []
    const open = ensureBlock(type)
    openText += text
    emittedBlocks = Math.max(emittedBlocks, blockIndex + 1)
    const delta = type === 'text'
      ? { type: 'text-delta', index: blockIndex, text }
      : { type: 'reasoning-delta', index: blockIndex, text }
    return [...open, delta]
  }

  const handleNotification = (method, params) => {
    if (finished) return
    if (method !== 'session/update') return
    const update = params?.update
    if (update === null || typeof update !== 'object') return
    switch (update.sessionUpdate) {
      case 'agent_message_chunk': {
        const content = update.content
        const texts = Array.isArray(content) ? content : [content]
        for (const item of texts) {
          if (item?.type === 'text' && typeof item.text === 'string' && item.text !== '') {
            queue.push(appendDelta('text', item.text))
          }
        }
        break
      }
      case 'agent_thought_chunk': {
        const content = update.content
        const texts = Array.isArray(content) ? content : [content]
        for (const item of texts) {
          if (item?.type === 'text' && typeof item.text === 'string' && item.text !== '') {
            queue.push(appendDelta('reasoning', item.text))
          }
        }
        break
      }
      case 'tool_call': {
        // 只报第一次；后续 tool_call_update 是同一张卡的状态变化。
        const id = typeof update.toolCallId === 'string' ? update.toolCallId : ''
        if (id !== '' && seenToolCalls.has(id)) break
        if (id !== '') seenToolCalls.add(id)
        // 桥来源的调用由卡片呈现（appendPluginRecord + doubao-tool 节点）；
        // 这里再打印一行就成了重复展示。
        if (bridgeOn && isBridgeToolCall(update.title, mcpServerName)) break
        if (!showToolActivity) break
        const annotationText = toolActivityText(update)
        // 豆包会把同一类动作拆成多个 toolCallId（`继续处理任务中（read）` 刷好几行），
        // 按文案去重，只保留第一次，避免把对话淹掉。
        if (emittedToolLabels.has(annotationText)) break
        emittedToolLabels.add(annotationText)
        const close = closeOpen()
        const open = appendDelta('text', `\n\n${annotationText}\n\n`)
        queue.push([...close, ...open, ...closeOpen()])
        break
      }
      case 'tool_call_update':
        // 状态回调（含 rawOutput）不进对话：它是豆包自执行的证据，不是模型输出。
        break
      default:
        break
    }
  }

  entry.connection.onNotification = handleNotification

  // ---- 组装这一轮要发的内容 ----
  let prefix = commonPrefixLength(promptMessages, entry.sentIds)
  if (entry.sentIds.size > 0 && prefix === 0) {
    const lastKnown = lastKnownIndex(promptMessages, entry.sentIds)
    if (lastKnown >= 0) {
      // 压缩：头部插入了摘要（新 id），尾部仍是我们发过的。沿用会话，只发新增，
      // 别为了对齐前缀把整段历史重灌一遍（那是每压缩一次就丢一次会话连续性的来源）。
      prefix = lastKnown + 1
      log(`[stream] 历史头部被改写，沿用会话，只发第 ${prefix} 条之后的增量`)
    } else {
      // 一条都对不上（换 provider / 会话换血）：豆包那边记的已经没用了，重开。
      log('[stream] 历史完全对不上，重开 ACP 会话')
      entry.active -= 1
      await deps.pool.release(entry)
      released = true
      try {
        entry = await deps.pool.acquire({ key, cwd, model, effort, signal, transient, mcpServers })
        entry.connection.onRequest = handleRequest
        entry.connection.onNotification = handleNotification
        entry.active += 1
        released = false
        prefix = 0
      } catch (error) {
        yield { type: 'finish', reason: { kind: 'error', failure: classifyFailure(error) } }
        return
      }
    }
  }

  let tailMessages = promptMessages.slice(prefix)
  let promptText = renderTail(tailMessages)
  if (promptText === '') {
    // 这一轮没有任何新增内容（重试或纯工具结果）：把最后一条用户消息重发一次。
    const lastUser = [...promptMessages].reverse().find((message) => message?.role === 'user')
    promptText = renderTail(lastUser === undefined ? [] : [lastUser])
    tailMessages = lastUser === undefined ? [] : [lastUser]
  }
  if (promptText === '') {
    yield failFinish('EMPTY_REQUEST', '没有可发送的用户内容')
    return
  }
  if (mcpServers.length > 0) {
    const names = bridge ? bridge.toolsFor(sessionKey).map(tool => tool.name) : []
    promptText += `\n\n[宿主工具] 本轮通过 MCP 提供了 DSH 工具：${names.join(', ') || '（无）'}。`
      + '请优先使用这些工具读取/检索文件；它们由 DSH 宿主执行，受审批与沙箱保护。'
      + '豆包内置的 Read/Bash 仅在没有对应宿主工具时使用。'
  }

  const cancelTimer = { id: null }

  /**
   * 收尾：关闭打开的块，必要时补 usage（豆包 ACP 不提供 token 计数），最后 finish。
   * @param {{ kind: string, failure?: any, stopReason?: string }} outcome
   */
  const settle = (outcome) => {
    if (finished) return
    finished = true
    if (cancelTimer.id !== null) { clearTimeout(cancelTimer.id); cancelTimer.id = null }
    if (aborted) {
      queue.push(closeOpen())
      queue.push(abortFinish(outcome.failure?.message ?? 'aborted by caller'))
    } else if (outcome.kind === 'error') {
      queue.push(closeOpen())
      queue.push({ type: 'finish', reason: { kind: 'error', failure: outcome.failure } })
    } else {
      const emittedSomething = emittedBlocks > 0
      queue.push(closeOpen())
      if (outcome.kind === 'stop' && !emittedSomething) {
        queue.push({
          type: 'finish',
          reason: { kind: 'error', failure: { code: 'EMPTY_RESPONSE', message: '豆包回了空回复' } },
        })
      } else {
        queue.push({ type: 'finish', reason: { kind: outcome.kind } })
      }
    }
    queue.close()
  }

  const onAbort = () => {
    if (finished || aborted) return
    aborted = true
    log('[stream] 收到 abort，发送 session/cancel')
    entry.connection.notify('session/cancel', { sessionId: entry.acpSessionId })
    cancelTimer.id = setTimeout(() => {
      // 豆包没在宽限期内收尾：会话状态不可信，关掉它。
      settle({ kind: 'aborted', failure: { code: 'ABORTED', message: 'aborted by caller' } })
      void deps.pool.release(entry)
      released = true
    }, cancelGraceMs)
    cancelTimer.id?.unref?.()
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  if (signal?.aborted) onAbort()

  const promptPromise = entry.connection.request('session/prompt', {
    sessionId: entry.acpSessionId,
    prompt: [{ type: 'text', text: promptText }],
  }, { timeoutMs: turnTimeoutMs }).then(
    (result) => {
      if (aborted) { settle({ kind: 'aborted' }); return }
      const stopReason = typeof result?.stopReason === 'string' ? result.stopReason : ''
      if (stopReason === 'cancelled') { settle({ kind: 'aborted' }); return }
      if (stopReason === 'max_tokens') { settle({ kind: 'max-tokens' }); return }
      if (stopReason === 'refusal') {
        settle({ kind: 'error', failure: { code: 'PROVIDER_REFUSAL', message: '豆包拒绝了这次请求（stopReason=refusal）' } })
        return
      }
      if (stopReason === 'end_turn' || stopReason === 'max_turn_requests' || stopReason === '') {
        // 成功：把发出去的消息记下来，下一轮只发增量。
        for (const message of tailMessages) {
          if (typeof message?.id === 'string') entry.sentIds.add(message.id)
        }
        entry.touch()
        settle({ kind: 'stop' })
        return
      }
      settle({ kind: 'error', failure: { code: 'UNKNOWN_STOP_REASON', message: `未知 stopReason：${stopReason}` } })
    },
    (error) => {
      const failure = classifyFailure(error)
      if (aborted) { settle({ kind: 'aborted', failure }); return }
      // 超时 / 进程退出：这个会话已经不可靠了，直接从池里摘掉。
      if (failure.code === 'TIMEOUT' || failure.code === 'PROCESS_EXIT' || failure.code === 'ABORTED') {
        void deps.pool.release(entry)
        released = true
      }
      settle({ kind: 'error', failure })
    },
  )
  void promptPromise

  try {
    yield* queue.drain()
  } finally {
    signal?.removeEventListener('abort', onAbort)
    if (cancelTimer.id !== null) clearTimeout(cancelTimer.id)
    entry.connection.onNotification = null
    entry.connection.onRequest = () => {}
    entry.active = Math.max(0, entry.active - 1)
    if (entry.transient && !released) {
      released = true
      await deps.pool.release(entry)
    }
  }
}
