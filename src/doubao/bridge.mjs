/**
 * 反向 MCP 桥的宿主端。
 *
 * 只做三件事：
 * 1. 在 127.0.0.1 上起一个带随机 token 的临时 HTTP 服务；
 * 2. 把「本届模型步骤」的 DSH 工具 schema（`GenerateOptions.tools`）按白名单暴露给桥进程；
 * 3. `/call` 时用宿主自己的 `ctx.tools.execute()` 执行，行为与普通模型调工具一致：
 *    审批、沙箱、结果事件都落在宿主侧，桥只负责搬运 MCP JSON。
 *
 * 为什么不用 DSH 的 web 端口：这里只需要本机回环 + token，不进任何对外监听，
 * 也不依赖 web profile；`dsh headless` 同样能用。
 *
 * @module dsh-doubao-link/doubao/bridge
 */

import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import process from 'node:process'

/** 桥进程脚本的绝对路径（session/new 的 command 必须是绝对路径）。 */
export const BRIDGE_SERVER_PATH = fileURLToPath(new URL('./mcp-server.mjs', import.meta.url))

/** 单次请求体上限，和桥进程侧保持一致。 */
const MAX_BODY_BYTES = 8 * 1024 * 1024

/**
 * 把一个 DSH `ToolSchema` 转成 MCP `tools/list` 条目。
 * 名字保持 DSH 原名，桥进程不做重命名；豆包自己会在调用时加 `mcp__<server>__` 前缀。
 * @param {{ name: string, description?: string, parameters?: Record<string, unknown> }} schema
 */
function toMcpTool(schema) {
  const parameters = schema?.parameters && typeof schema.parameters === 'object'
    ? schema.parameters
    : { type: 'object', properties: {} }
  return {
    name: String(schema?.name ?? ''),
    description: String(schema?.description ?? ''),
    inputSchema: { type: 'object', ...parameters },
  }
}

/** 从宿主工具结果里取 MCP 能吃的 content。 */
function resultContent(result) {
  if (result === null || typeof result !== 'object') return [{ type: 'text', text: String(result ?? '') }]
  const content = Array.isArray(result.content) ? result.content : []
  const blocks = content.filter(block => block !== null && typeof block === 'object'
    && (block.type === 'text' || block.type === 'image'))
  if (blocks.length > 0) return blocks
  if (typeof result.value === 'string') return [{ type: 'text', text: result.value }]
  if (result.value !== undefined) return [{ type: 'text', text: JSON.stringify(result.value) }]
  return [{ type: 'text', text: '' }]
}

/**
 * @typedef {Object} BridgeOptions
 * @property {(sessionId: string, name: string, args: unknown, signal: AbortSignal) => Promise<any>} executeTool
 * @property {(line: string) => void} [log]
 */

export class DoubaoMcpBridge {
  /** @param {BridgeOptions} options */
  constructor(options) {
    this.executeTool = options.executeTool
    this.log = options.log ?? (() => {})
    /** @type {Map<string, { tools: any[], at: number }>} */
    this.steps = new Map()
    /** @type {import('node:http').Server | null} */
    this.server = null
    /** @type {Promise<{ url: string, token: string, port: number }> | null} */
    this.starting = null
    this.url = ''
    this.token = ''
    this.port = 0
    /** 只暴露模型这一步真的声明过的工具，且限定在白名单里。 */
    this.allowlist = options.allowlist ?? ['read', 'grep', 'glob']
  }

  /** 记录本届步骤的工具 schema；`undefined` 视为空，防止误用上一届的清单。 */
  setStepTools(sessionId, tools) {
    const key = String(sessionId)
    this.steps.set(key, { tools: Array.isArray(tools) ? tools : [], at: Date.now() })
  }

  /** 取某会话当前可用（且在白名单内）的工具 schema。 */
  toolsFor(sessionId) {
    const entry = this.steps.get(String(sessionId))
    if (entry === undefined) return []
    const allow = new Set(this.allowlist.map(String))
    return entry.tools
      .filter(tool => tool !== null && typeof tool === 'object' && allow.has(String(tool.name)))
      .map(toMcpTool)
  }

  /** 起临时 HTTP 服务；重复调用复用同一个。 */
  async start() {
    if (this.server !== null) return { url: this.url, token: this.token, port: this.port }
    if (this.starting !== null) return this.starting
    this.starting = new Promise((resolve, reject) => {
      this.token = randomBytes(24).toString('hex')
      const server = createServer((req, res) => {
        const json = (status, body) => {
          const payload = JSON.stringify(body)
          res.writeHead(status, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': Buffer.byteLength(payload),
          })
          res.end(payload)
        }
        const auth = String(req.headers.authorization ?? '')
        if (auth !== `Bearer ${this.token}`) {
          json(401, { error: 'unauthorized' })
          return
        }
        const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
        const sessionId = String(req.headers['x-dsh-session'] ?? '')

        if (req.method === 'POST' && path === '/tools') {
          const allow = new Set(this.allowlist.map(String))
          const tools = this.toolsFor(sessionId).filter(tool => allow.has(tool.name))
          json(200, { tools })
          return
        }

        if (req.method === 'POST' && path === '/call') {
          const chunks = []
          let received = 0
          req.on('data', (chunk) => {
            received += chunk.length
            if (received > MAX_BODY_BYTES) {
              json(413, { ok: false, error: 'request body too large' })
              req.destroy()
              return
            }
            chunks.push(chunk)
          })
          req.on('end', () => {
            let body
            try {
              body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            } catch {
              json(400, { ok: false, error: 'invalid JSON' })
              return
            }
            const name = typeof body?.name === 'string' ? body.name : ''
            if (name === '' || !this.allowlist.includes(name)) {
              json(403, { ok: false, error: `tool not allowed: ${name}` })
              return
            }
            if (!this.toolsFor(sessionId).some(tool => tool.name === name)) {
              json(403, { ok: false, error: `tool unavailable in this step: ${name}` })
              return
            }
            const controller = new AbortController()
            req.once('aborted', () => controller.abort())
            res.once('close', () => controller.abort())
            this.executeTool(sessionId, name, body.arguments ?? {}, controller.signal)
              .then((result) => json(200, {
                ok: true,
                isError: result?.isError === true,
                content: resultContent(result),
              }))
              .catch((error) => {
                this.log(`[bridge] ${name} 失败：${error?.message ?? error}｜cause=${error?.cause?.message ?? ''}｜stack=${String(error?.stack ?? '').split('\n').slice(0,3).join(' / ')}`)
                json(200, { ok: false, error: String(error?.message ?? error) })
              })
          })
          return
        }

        json(404, { error: 'not found' })
      })
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.unref()
        this.server = server
        const address = server.address()
        this.port = typeof address === 'object' && address !== null ? address.port : 0
        this.url = `http://127.0.0.1:${this.port}`
        this.log(`[bridge] MCP 桥监听 ${this.url}`)
        resolve({ url: this.url, token: this.token, port: this.port })
      })
    })
    return this.starting
  }

  /**
   * 生成 `session/new` 用的 stdio MCP server 描述。
   * 豆包要求 `type:'stdio'`、绝对 command、env 为 {name,value} 数组。
   * @param {string} sessionId
   */
  async descriptor(sessionId) {
    const { url, token } = await this.start()
    return {
      name: 'dsh',
      type: 'stdio',
      command: process.execPath,
      args: [BRIDGE_SERVER_PATH],
      env: [
        { name: 'DSH_DOUBAO_MCP_URL', value: url },
        { name: 'DSH_DOUBAO_MCP_TOKEN', value: token },
        { name: 'DSH_DOUBAO_MCP_SESSION', value: String(sessionId) },
      ],
    }
  }

  async close() {
    const server = this.server
    this.server = null
    if (server !== null) {
      await new Promise(resolve => server.close(() => resolve()))
    }
  }
}
