/**
 * 最小的 ACP（ndjson JSON-RPC over stdio）客户端。
 *
 * 为什么自己写而不引 `@agentclientprotocol/sdk`：
 * - 插件是 `private` 的裸 bundle，不想为一条 stdio 通道多带一个依赖；
 * - 豆包只用 ACP 的一个子集（initialize / session/new / session/prompt /
 *   session/cancel），而宿主侧还要按自己的策略答 `session/request_permission`；
 * - 探针已经把这个形状逐字记下来（docs/LESSONS.md #34–#40），照抄比适配 SDK 省事。
 *
 * 报文形状（实测 doubao 2.39.2）：
 *   客户端 → initialize {protocolVersion:1, clientCapabilities, clientInfo:{name,version}}
 *   客户端 → session/new {cwd, mcpServers:[]}
 *   客户端 → session/prompt {sessionId, prompt:[{type:'text',text}]}
 *   服务端 ← session/update {sessionId, update:{sessionUpdate:...}}
 *   服务端 ← session/request_permission {sessionId, toolCall, options}
 *   客户端 → session/cancel {sessionId}（通知，不是请求）
 *
 * @module dsh-doubao-link/doubao/acp
 */

import { spawn } from 'node:child_process'
import process from 'node:process'

import { withExtraPath } from '../shared/bin-dirs.mjs'

/** 豆包 ACP 只接受 v1（initialize 里 protocolVersion 低于 1 会被 -32602 拒绝）。 */
export const PROTOCOL_VERSION = 1

/**
 * 宿主侧不继承的环境变量前缀。
 * LESSONS #30：子进程若带上这些，会试图接进调用方自己的豆包会话而不是起新会话。
 */
const STRIPPED_ENV_PREFIXES = ['MCP_', 'DOUBAO_OFFICE_', 'DOUBAO_SANDBOX_']

/**
 * 构造子进程环境：清掉会话类变量，再补 PATH 兜底。
 * @param {Record<string, string | undefined>} base
 * @param {string[]} [extraPathDirs]
 */
export function childEnv(base, extraPathDirs) {
  /** @type {Record<string, string | undefined>} */
  const env = {}
  for (const [key, value] of Object.entries(base ?? {})) {
    if (STRIPPED_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))) continue
    env[key] = value
  }
  return withExtraPath(env, extraPathDirs)
}

/** ACP 层面的失败；`code` 是 JSON-RPC 错误码，`data` 是服务端附带的诊断。 */
export class AcpError extends Error {
  /**
   * @param {string} message
   * @param {{ code?: number, data?: unknown, stage?: string }} [info]
   */
  constructor(message, info = {}) {
    super(message)
    this.name = 'AcpError'
    this.code = info.code
    this.data = info.data
    this.stage = info.stage
  }
}

/**
 * 一条持久 ACP 通道：一个 `doubao acp serve` 子进程。
 *
 * 单次只跑一个 `session/prompt`（实测同一会话并发会立刻得到 `-32901 session_busy`），
 * 由上层池负责串行与并发分流，这里只保证报文收发正确。
 */
export class AcpConnection {
  /**
   * @param {{
   *   command: string,
   *   args?: string[],
   *   cwd: string,
   *   env?: Record<string, string | undefined>,
   *   extraPathDirs?: string[],
   *   clientInfo?: { name: string, version: string },
   *   onRequest?: (method: string, params: any, id: any) => void,
   *   log?: (line: string) => void,
   * }} options
   */
  constructor(options) {
    this.command = options.command
    this.args = options.args ?? ['acp', 'serve']
    this.cwd = options.cwd
    this.env = childEnv(options.env ?? process.env, options.extraPathDirs)
    this.clientInfo = validateClientInfo(options.clientInfo)
    this.onRequest = options.onRequest
      ?? ((method, params, id) => this.replyError(id, -32601, `dsh-doubao-link 不实现客户端方法 ${method}`))
    this.log = options.log ?? (() => {})

    /** @type {Map<number, { resolve: (v: any) => void, reject: (e: Error) => void, timer?: NodeJS.Timeout }>} */
    this._pending = new Map()
    /** @type {((method: string, params: any) => void) | null} */
    this.onNotification = null
    this._nextId = 1
    this._closed = false
    this._buffer = ''
    /** @type {Error | null} */
    this.exitError = null

    this.child = spawn(this.command, this.args, {
      cwd: this.cwd,
      env: this.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk) => this._read(chunk))
    this.child.stderr.setEncoding('utf8')
    this.child.stderr.on('data', (chunk) => {
      for (const line of String(chunk).split('\n')) {
        if (line.trim() !== '') this.log(`[doubao] ${line.trimEnd()}`)
      }
    })
    this.child.on('error', (error) => this._fail(new AcpError(`无法启动 ${this.command}：${error.message}`, { stage: 'spawn' })))
    this.child.on('exit', (code, signal) => {
      const detail = `doubao acp serve 退出（code=${code}${signal ? `, signal=${signal}` : ''}）`
      this._fail(new AcpError(detail, { stage: 'exit', code: code ?? undefined }))
    })
  }

  /** 子进程是否还活着。 */
  get alive() {
    return !this._closed && this.child.exitCode === null && this.child.signalCode === null
  }

  /**
   * 发送一条 JSON-RPC 请求并等待结果。
   * @param {string} method
   * @param {any} params
   * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
   */
  request(method, params, options = {}) {
    if (!this.alive) return Promise.reject(this.exitError ?? new AcpError('ACP 通道已关闭', { stage: 'closed' }))
    const id = this._nextId++
    return new Promise((resolve, reject) => {
      const entry = {
        resolve: (value) => { this._clear(entry); resolve(value) },
        reject: (error) => { this._clear(entry); reject(error) },
        signal: options.signal,
      }
      this._pending.set(id, entry)

      const timeoutMs = options.timeoutMs
      if (typeof timeoutMs === 'number' && timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          entry.reject(new AcpError(`${method} 超时（${Math.round(timeoutMs / 1000)}s）`, { stage: 'timeout' }))
        }, timeoutMs)
        entry.timer.unref?.()
      }
      if (options.signal) {
        if (options.signal.aborted) {
          entry.reject(new AcpError('已取消', { stage: 'aborted' }))
          return
        }
        entry.abort = () => entry.reject(new AcpError('已取消', { stage: 'aborted' }))
        options.signal.addEventListener('abort', entry.abort, { once: true })
      }

      this._write({ jsonrpc: '2.0', id, method, params })
    })
  }

  /** 发送一条通知（无 id，不等回复）。 */
  notify(method, params) {
    if (!this.alive) return
    this._write({ jsonrpc: '2.0', method, params })
  }

  /** 回一条成功结果（服务端发来的请求，如 `session/request_permission`）。 */
  reply(id, result) {
    if (!this.alive) return
    this._write({ jsonrpc: '2.0', id, result })
  }

  /** 回一条错误（宿主不实现的客户端方法：`fs/*`、`terminal/*`、`elicitation/*`）。 */
  replyError(id, code, message, data) {
    if (!this.alive) return
    this._write({ jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } })
  }

  /**
   * 结束通道：先关 stdin 等它自己退，超时再升级信号。
   * 绝不直接 SIGKILL：豆包是单实例的，硬杀更容易留下占锁的孤儿（LESSONS #26 的同类问题）。
   * @param {number} [graceMs]
   */
  async close(graceMs = 3000) {
    if (this._closed) return
    this._closed = true
    this._fail(new AcpError('ACP 通道已关闭', { stage: 'closed' }))
    try { this.child.stdin.end() } catch { /* 已经关了 */ }

    const exited = await new Promise((resolve) => {
      if (this.child.exitCode !== null || this.child.signalCode !== null) { resolve(true); return }
      const timer = setTimeout(() => resolve(false), graceMs)
      timer.unref?.()
      this.child.once('exit', () => { clearTimeout(timer); resolve(true) })
    })
    if (!exited) {
      try { this.child.kill('SIGTERM') } catch { /* 已经没了 */ }
      const gone = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), graceMs)
        timer.unref?.()
        this.child.once('exit', () => { clearTimeout(timer); resolve(true) })
      })
      if (!gone) {
        try { this.child.kill('SIGKILL') } catch { /* 已经没了 */ }
      }
    }
  }

  /** @param {object} message */
  _write(message) {
    try {
      this.child.stdin.write(`${JSON.stringify(message)}\n`)
    } catch (error) {
      this._fail(new AcpError(`写入 ACP 通道失败：${error.message}`, { stage: 'write' }))
    }
  }

  /** @param {string} chunk */
  _read(chunk) {
    this._buffer += chunk
    let newline = this._buffer.indexOf('\n')
    while (newline >= 0) {
      const line = this._buffer.slice(0, newline).trim()
      this._buffer = this._buffer.slice(newline + 1)
      newline = this._buffer.indexOf('\n')
      if (line === '') continue
      let message
      try {
        message = JSON.parse(line)
      } catch {
        this.log(`[acp] 非 JSON 输出：${line.slice(0, 200)}`)
        continue
      }
      this._dispatch(message)
    }
  }

  /** @param {any} message */
  _dispatch(message) {
    if (typeof message?.id !== 'undefined' && typeof message?.method !== 'string') {
      const entry = this._pending.get(message.id)
      if (entry === undefined) return
      if (message.error) {
        entry.reject(new AcpError(message.error.message ?? 'ACP 请求失败', {
          code: message.error.code,
          data: message.error.data,
        }))
      } else {
        entry.resolve(message.result)
      }
      return
    }
    if (typeof message?.method === 'string' && typeof message?.id !== 'undefined') {
      // 服务端 → 客户端的请求（权限、文件系统、终端）。必须回，否则豆包会一直等。
      this.onRequest(message.method, message.params, message.id)
      return
    }
    if (typeof message?.method === 'string') {
      this.onNotification?.(message.method, message.params)
    }
  }

  /** @param {object} entry */
  _clear(entry) {
    if (entry.timer) clearTimeout(entry.timer)
    if (entry.signal && entry.abort) entry.signal.removeEventListener('abort', entry.abort)
  }

  /** @param {Error} error */
  _fail(error) {
    this.exitError ??= error
    for (const [, entry] of this._pending) entry.reject(error)
    this._pending.clear()
  }
}

/**
 * 握手字段必须是完整的 `Implementation`：name / version 都是字符串，name 不能全空白。
 * 缺一个豆包就回 -32602（LESSONS #1），所以这里在构造时就校验，别等运行时才发现。
 * @param {{ name?: unknown, version?: unknown } | undefined} info
 */
export function validateClientInfo(info) {
  const name = typeof info?.name === 'string' ? info.name : ''
  const version = typeof info?.version === 'string' ? info.version : ''
  if (name.trim() === '') {
    throw new Error('clientInfo.name 必须是非空白字符串（豆包握手会回 -32602）')
  }
  return { name, version }
}
