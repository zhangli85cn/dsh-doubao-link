/**
 * 反向 MCP 桥的 stdio server（零依赖，单独进程）。
 *
 * 豆包 ACP 的 `session/new` 只接受 stdio MCP server，所以宿主侧必须有一个能被
 * `command + args` 拉起的脚本。这个脚本只做协议搬运：
 * - `tools/list` → 向宿主 HTTP `/tools` 要本届模型步骤的工具 schema；
 * - `tools/call` → POST 宿主 `/call`，由宿主用自己的 `ctx.tools` 执行（审批、沙箱、
 *   结果事件都在宿主侧）；
 * - 结果按 MCP `content` 原样回给豆包。
 *
 * 配置全部来自环境变量（由宿主在 session/new 时写入）：
 *   DSH_DOUBAO_MCP_URL / DSH_DOUBAO_MCP_TOKEN / DSH_DOUBAO_MCP_SESSION
 *
 * @module dsh-doubao-link/doubao/mcp-server
 */

import process from 'node:process'
import { request as httpRequest } from 'node:http'
import { createInterface } from 'node:readline'

const URL_BASE = process.env.DSH_DOUBAO_MCP_URL ?? ''
const TOKEN = process.env.DSH_DOUBAO_MCP_TOKEN ?? ''
const SESSION = process.env.DSH_DOUBAO_MCP_SESSION ?? ''
const MAX_BYTES = 32 * 1024 * 1024

/** 一次 HTTP JSON 调用。 */
function postJson(path, body) {
  return new Promise((resolve, reject) => {
    if (URL_BASE === '' || TOKEN === '') {
      reject(new Error('bridge not configured'))
      return
    }
    const url = new URL(URL_BASE)
    const data = JSON.stringify(body)
    const req = httpRequest({
      hostname: url.hostname,
      port: url.port === '' ? 80 : Number(url.port),
      method: 'POST',
      path,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data),
        Authorization: `Bearer ${TOKEN}`,
        ...(SESSION === '' ? {} : { 'X-DSH-Session': SESSION }),
      },
      timeout: 60_000,
    })
    req.on('response', (res) => {
      const chunks = []
      let received = 0
      res.on('data', (chunk) => {
        received += chunk.length
        if (received > MAX_BYTES) {
          reject(new Error('bridge response too large'))
          res.destroy()
          return
        }
        chunks.push(chunk)
      })
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        try {
          resolve({ status: res.statusCode, body: raw === '' ? null : JSON.parse(raw) })
        } catch {
          resolve({ status: res.statusCode, body: null, raw })
        }
      })
      res.on('error', reject)
    })
    req.on('timeout', () => req.destroy(new Error('bridge request timed out')))
    req.on('error', reject)
    req.end(data)
  })
}

/** 把宿主返回的 content 折成 MCP 的 content 数组。 */
function toMcpContent(content) {
  const blocks = Array.isArray(content) ? content : []
  const out = []
  for (const block of blocks) {
    if (block === null || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') {
      out.push({ type: 'text', text: block.text })
    } else if (block.type === 'image' && typeof block.data === 'string') {
      out.push({ type: 'image', data: block.data, mimeType: block.mimeType ?? 'image/png' })
    }
  }
  if (out.length === 0) out.push({ type: 'text', text: '' })
  return out
}

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)

const rl = createInterface({ input: process.stdin })

rl.on('line', (line) => {
  if (line.trim() === '') return
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (msg.id === undefined) return

  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'dsh-tools', version: '0.1.0' },
      },
    })
    return
  }

  if (msg.method === 'tools/list') {
    postJson('/tools', {})
      .then(({ status, body }) => {
        if (status !== 200 || body === null || !Array.isArray(body.tools)) {
          send({ jsonrpc: '2.0', id: msg.id, result: { tools: [] } })
          return
        }
        send({ jsonrpc: '2.0', id: msg.id, result: { tools: body.tools } })
      })
      .catch(() => send({ jsonrpc: '2.0', id: msg.id, result: { tools: [] } }))
    return
  }

  if (msg.method === 'tools/call') {
    const name = typeof msg.params?.name === 'string' ? msg.params.name : ''
    const args = msg.params?.arguments ?? {}
    postJson('/call', { name, arguments: args })
      .then(({ status, body }) => {
        if (status !== 200 || body === null || body.ok !== true) {
          const error = body && typeof body.error === 'string' ? body.error : `bridge status ${status}`
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: { content: [{ type: 'text', text: error }], isError: true },
          })
          return
        }
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: { content: toMcpContent(body.content), isError: body.isError === true },
        })
      })
      .catch((error) => {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: { content: [{ type: 'text', text: String(error?.message ?? error) }], isError: true },
        })
      })
    return
  }

  if (msg.method === 'ping') {
    send({ jsonrpc: '2.0', id: msg.id, result: {} })
    return
  }

  send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `unsupported ${msg.method}` } })
})
