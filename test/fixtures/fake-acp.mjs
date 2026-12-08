#!/usr/bin/env node
/**
 * 假 ACP 服务端：按 prompt 文本回放豆包 2.39.2 实测过的报文形状。
 *
 * 只用于测试 stream() 的翻译逻辑与契约（不联网、不需登录）。
 * 用法：node fake-acp.mjs <prompt-log-path>
 *
 * 支持的剧本（prompt 里出现对应大写词即触发）：
 *   TEXT   → 两段 text delta（默认）
 *   THOUGHT→ 先 agent_thought_chunk 再 text
 *   TOOL   → tool_call(read) 完成 + request_permission(Bash/execute) + text
 *   WRITE  → tool_call(edit) + request_permission(edit) + text
 *   MCPREAD → tool_call 标题为 `dsh / read`（反向桥来源）+ request_permission 同名 + text
 *   EMPTY  → 不回任何内容，stopReason end_turn
 *   MAXTOK → stopReason max_tokens
 *   SLOW   → 挂住直到 session/cancel，然后 stopReason cancelled
 *   BOOM   → prompt 直接回 JSON-RPC error（-32603）
 */
import readline from 'node:readline'
import fs from 'node:fs'

const logPath = process.argv[2] ?? ''
const sessions = new Map()
const pendingPermission = new Map()
let nextSession = 1
let nextToolCall = 1

const send = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`)
const logPrompt = (record) => {
  if (logPath === '') return
  fs.appendFileSync(logPath, `${JSON.stringify(record)}\n`)
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function update(sessionId, payload) {
  send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: payload } })
}

async function askPermission(sessionId, toolCall) {
  const id = 9000 + pendingPermission.size
  send({
    jsonrpc: '2.0',
    id,
    method: 'session/request_permission',
    params: {
      sessionId,
      toolCall,
      options: [
        { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
      ],
    },
  })
  return new Promise((resolve) => { pendingPermission.set(id, resolve) })
}

async function runPrompt(msg) {
  const { sessionId, prompt } = msg.params
  const text = (Array.isArray(prompt) ? prompt : []).map((block) => block?.text ?? '').join('\n')
  const session = sessions.get(sessionId)
  logPrompt({ sessionId, text })

  if (text.includes('BOOM')) {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'Internal error: boom' } })
    return
  }
  if (text.includes('EMPTY')) {
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
    return
  }
  if (text.includes('MAXTOK')) {
    update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'truncated…' } })
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'max_tokens' } })
    return
  }
  if (text.includes('SLOW')) {
    for (let i = 0; i < 120; i++) {
      if (session?.cancelled === true) {
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'cancelled' } })
        return
      }
      await sleep(50)
    }
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
    return
  }

  if (text.includes('DUPTOOL')) {
    // 豆包真实行为：同一类动作被拆成多个 toolCallId，title 一模一样。
    for (const toolCallId of ['dup-1', 'dup-2', 'dup-3']) {
      update(sessionId, { sessionUpdate: 'tool_call', toolCallId, title: '继续处理任务中', kind: 'read', status: 'in_progress', locations: [] })
    }
    update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } })
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
    return
  }

  if (text.includes('MCPREAD')) {
    // 反向桥来源：真机 tool_call 标题是「正在使用mcp__acp_<hash>__read」，
    // 而 request_permission 里的标题是「dsh / read」——两个都要按桥处理。
    const toolCallId = `mcp-${nextToolCall++}`
    update(sessionId, { sessionUpdate: 'tool_call', toolCallId, title: '正在使用mcp__acp_8314b75621ac3973__read', kind: 'read', status: 'in_progress', locations: [] })
    const answer = await askPermission(sessionId, {
      toolCallId: `perm-${toolCallId}`,
      title: 'dsh / read',
      kind: 'other',
      rawInput: { file_path: 'package.json' },
      locations: [],
    })
    logPrompt({ permission: answer })
    update(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'bridge-read-done' },
    })
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
    return
  }

  if (text.includes('THOUGHT')) {
    update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '先想一想…' } })
  }

  if (text.includes('TOOL') || text.includes('WRITE')) {
    const toolCallId = `tc-${nextToolCall++}`
    const kind = text.includes('WRITE') ? 'edit' : 'read'
    const title = text.includes('WRITE') ? '写入 notes.txt' : '读取 hello.txt'
    update(sessionId, { sessionUpdate: 'tool_call', toolCallId, title, kind, status: 'in_progress', locations: [] })
    update(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId,
      title,
      kind,
      status: 'completed',
      rawOutput: 'hello',
    })
    const answer = await askPermission(sessionId, {
      toolCallId: `perm-${toolCallId}`,
      title: text.includes('WRITE') ? 'Write' : 'Bash',
      kind: text.includes('WRITE') ? 'edit' : 'execute',
      rawInput: text.includes('WRITE') ? { path: 'notes.txt' } : { command: 'echo hello' },
      locations: [],
    })
    logPrompt({ permission: answer })
    update(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'perm-' + toolCallId,
      title: text.includes('WRITE') ? '写入 notes.txt' : '运行 echo hello',
      kind: text.includes('WRITE') ? 'edit' : 'execute',
      status: answer?.outcome?.outcome === 'selected' && answer.outcome.optionId === 'allow_once' ? 'completed' : 'failed',
    })
  }

  if (text.includes('TEXT') || text.includes('THOUGHT') || text.includes('TOOL') || text.includes('WRITE') || text === '') {
    update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello ' } })
    update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'world' } })
  } else {
    update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `echo:${text}` } })
  }

  send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
}

function handle(msg) {
  if (msg.method === undefined && pendingPermission.has(msg.id)) {
    pendingPermission.get(msg.id)(msg.result)
    pendingPermission.delete(msg.id)
    return
  }
  switch (msg.method) {
    case 'initialize':
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'doubao', version: 'fake' },
          agentCapabilities: { loadSession: true, promptCapabilities: {}, mcpCapabilities: {} },
          authMethods: [],
        },
      })
      return
    case 'session/new': {
      const sessionId = `fake-session-${nextSession++}`
      sessions.set(sessionId, { cwd: msg.params?.cwd, cancelled: false })
      logPrompt({ sessionNew: sessionId, cwd: msg.params?.cwd });
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          sessionId,
          modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Always ask' }] },
          configOptions: [],
          models: { currentModelId: 'fake-model', availableModels: [] },
          _meta: { cwd: msg.params?.cwd },
        },
      })
      return
    }
    case 'session/prompt':
      void runPrompt(msg)
      return
    case 'session/cancel': {
      const session = sessions.get(msg.params?.sessionId)
      if (session) session.cancelled = true
      return
    }
    default:
      if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `no method ${msg.method}` } })
  }
}

const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  if (line.trim() === '') return
  let msg
  try { msg = JSON.parse(line) } catch { return }
  handle(msg)
})
rl.on('close', () => process.exit(0))
