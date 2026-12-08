/**
 * 豆包 ACP 的会话池。
 *
 * 三个实测约束决定了这个形状（docs/LESSONS.md #36–#39）：
 * 1. 同一 ACP 会话同时只能跑一条 `session/prompt`，第二条立刻回
 *    `-32901 The session is busy` —— 所以每个会话一把互斥锁；
 * 2. `session/cancel` 能让在途 prompt 以 `stopReason: "cancelled"` 收尾，
 *    所以取消不需要杀进程，会话还能接着用；
 * 3. `session/load` 会回放整段历史，续聊只要进程活着就不需要它。
 *
 * 池只管「进程 + ACP 会话 + 已发送的消息 id」，流式翻译在 stream.mjs。
 *
 * @module dsh-doubao-link/doubao/pool
 */

import process from 'node:process'

import { AcpConnection, PROTOCOL_VERSION, validateClientInfo } from './acp.mjs'
import { commonBinDirs } from '../shared/bin-dirs.mjs'

/** 握手用的 client 身份；name/version 都必须是非空白的字符串（LESSONS #1）。 */
export const CLIENT_INFO = Object.freeze({ name: 'dsh-doubao-link', version: '0.1.0' })

/** 简单 FIFO 互斥：一次只放一个持有者进去。 */
class Mutex {
  constructor() {
    this._tail = Promise.resolve()
  }

  /**
   * @template T
   * @param {() => Promise<T> | T} fn
   * @returns {Promise<T>}
   */
  async run(fn) {
    const previous = this._tail
    let release
    this._tail = new Promise((resolve) => { release = resolve })
    await previous
    try {
      return await fn()
    } finally {
      release()
    }
  }
}

/**
 * 一个池条目 = 一条 ACP 通道 + 一个 ACP 会话 + 已喂过的消息 id。
 */
export class PoolEntry {
  /**
   * @param {{
   *   key: string,
   *   connection: AcpConnection,
   *   acpSessionId: string,
   *   sentIds?: Set<string>,
   *   transient?: boolean,
   * }} options
   */
  constructor(options) {
    this.key = options.key
    this.connection = options.connection
    this.acpSessionId = options.acpSessionId
    this.sentIds = options.sentIds ?? new Set()
    this.transient = options.transient === true
    this.mutex = new Mutex()
    /** 正在被 stream() 持有的数量；只有 0 才允许淘汰。 */
    this.active = 0
    /** @type {number} */
    this.lastUsed = Date.now()
    this.disposed = false
  }

  touch() {
    this.lastUsed = Date.now()
  }

  /** 关掉这条通道（幂等）。 */
  async dispose() {
    if (this.disposed) return
    this.disposed = true
    await this.connection.close()
  }
}

/**
 * @typedef {Object} PoolOptions
 * @property {string} command 豆包的 argv[0]（默认 `doubao`）
 * @property {string[]} args   启动参数（默认 `['acp', 'serve']`）
 * @property {number} idleTimeoutMs 空闲回收（默认 10 分钟）
 * @property {number} maxSessions   常驻会话上限（默认 4）
 * @property {(line: string) => void} [log]
 */

export class DoubaoSessionPool {
  /** @param {PoolOptions} options */
  constructor(options) {
    this.command = options.command
    this.args = options.args
    this.idleTimeoutMs = options.idleTimeoutMs
    this.maxSessions = options.maxSessions
    this.log = options.log ?? (() => {})
    /** @type {Map<string, PoolEntry>} */
    this._entries = new Map()
    /** @type {Array<{ connection: AcpConnection, model: string, effort: string, lastUsed: number }>} */
    this._spares = []
    this._warming = null
    /** @type {{ model: string, effort: string } | null} */
    this._warmingFor = null
    /** @type {ReturnType<typeof setInterval> | null} */
    this._sweeper = null
    this._disposed = false

    if (this.idleTimeoutMs > 0) {
      this._sweeper = setInterval(() => { void this.sweep() }, Math.min(this.idleTimeoutMs, 60_000))
      this._sweeper.unref?.()
    }
  }

  /** 当前常驻条目数（测试与诊断用）。 */
  get size() {
    return this._entries.size
  }

  /**
   * 起一条通道并完成 initialize。**这一步要 25 秒**（`doubao acp serve` 冷启动实测，
   * LESSONS #53），所以单独拆出来，方便在后台预热。
   * @param {{ cwd: string, model?: string, effort?: string, signal?: AbortSignal }} spec
   */
  async _start(spec) {
    const args = [...this.args]
    // flag 模式：进程一起来就是目标模型，没有「先默认再切换」的中间态（LESSONS #17b）。
    if (typeof spec.model === 'string' && spec.model !== '') args.push('--model', spec.model)
    if (typeof spec.effort === 'string' && spec.effort !== '') args.push('--effort', spec.effort)

    const startedAt = Date.now()
    const connection = new AcpConnection({
      command: this.command,
      args,
      cwd: spec.cwd,
      env: process.env,
      extraPathDirs: commonBinDirs(),
      clientInfo: validateClientInfo(CLIENT_INFO),
      log: this.log,
    })
    const init = await connection.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {},
      clientInfo: validateClientInfo(CLIENT_INFO),
    }, { timeoutMs: 30_000, signal: spec.signal })
    // 这是「选模型/切模型」时唯一真正花时间的一步，必须留痕，否则界面卡住时日志一片安静。
    this.log(`[pool] 新通道 spawn→initialize ${Date.now() - startedAt}ms（${spec.model || '默认模型'}${spec.effort === '' || spec.effort === undefined ? '' : ` / ${spec.effort}`}）`)
    return { connection, init }
  }

  /**
   * 在一条已 initialize 的通道上开 ACP 会话（0.6 秒）。
   * @param {AcpConnection} connection
   * @param {{ cwd: string, signal?: AbortSignal, mcpServers?: any[], init?: any }} spec
   */
  async _openSession(connection, spec) {
    if (process.env.DSH_DOUBAO_LINK_DEBUG === '1') {
      process.stderr.write(`[dsh-doubao-link] [pool] mcpServers=${JSON.stringify(spec.mcpServers ?? [])}\n`)
    }
    const session = await connection.request('session/new', {
      cwd: spec.cwd,
      // 反向 MCP 的入口：非空数组会由豆包拉起 stdio server（探针 B / #41）。
      // 桥开启时这里带着宿主 MCP server；关闭时保持空数组。
      mcpServers: Array.isArray(spec.mcpServers) ? spec.mcpServers : [],
    }, { timeoutMs: 60_000, signal: spec.signal })

    const acpSessionId = typeof session?.sessionId === 'string' ? session.sessionId : ''
    if (acpSessionId === '') {
      await connection.close()
      throw new Error('豆包回了没有 sessionId 的 session/new 结果')
    }
    this.log(`[pool] 新建 ACP 会话 ${acpSessionId}（${spec.init?.agentInfo?.name ?? 'doubao'} ${spec.init?.agentInfo?.version ?? ''}）`)
    return acpSessionId
  }

  /**
   * 后台预热一条通道：提前付掉 25 秒冷启动，让第一条消息不必等。
   *
   * 只在「同一个模型 + 档位」还没有备用通道时开工；重复调用是空操作。
   * 预热失败不影响正式路径（acquire 会自己再起一条）。
   * @param {{ cwd: string, model?: string, effort?: string }} spec
   */
  async warm(spec) {
    if (this._disposed) return
    const model = typeof spec.model === 'string' ? spec.model : ''
    const effort = typeof spec.effort === 'string' ? spec.effort : ''
    if (this._warming !== null) return this._warming
    if (this._spares.some((spare) => spare.model === model && spare.effort === effort)) return
    if (this._spares.length > 0) {
      // 只留一条备用；用户换模型时以最新一次为准。
      const stale = this._spares.shift()
      void stale.connection.close()
    }
    this._warmingFor = { model, effort }
    this._warming = (async () => {
      try {
        const { connection } = await this._start({ cwd: spec.cwd, model, effort })
        if (this._disposed || connection.alive === false) { await connection.close(); return }
        this._spares.push({ connection, model, effort, lastUsed: Date.now() })
        this.log(`[pool] 已预热通道（${model || '默认模型'}${effort === '' ? '' : ` / ${effort}`}），首轮少等一次冷启动`)
      } catch (error) {
        this.log(`[pool] 预热失败（不影响正常请求）：${error?.message ?? error}`)
      } finally {
        this._warming = null
        this._warmingFor = null
      }
    })()
    return this._warming
  }

  /** 取一条与模型/档位匹配的备用通道（没有就 undefined）。 */
  _takeSpare(model, effort) {
    const index = this._spares.findIndex((spare) => spare.model === model && spare.effort === effort && spare.connection.alive)
    if (index < 0) return undefined
    const [spare] = this._spares.splice(index, 1)
    return spare.connection
  }

  /**
   * 建一条新通道并完成 initialize + session/new。
   * @param {{ cwd: string, model?: string, effort?: string, signal?: AbortSignal, onRequest: (method: string, params: any, id: any) => void }} spec
   */
  async _connect(spec) {
    const model = typeof spec.model === 'string' ? spec.model : ''
    const effort = typeof spec.effort === 'string' ? spec.effort : ''
    const spare = this._takeSpare(model, effort)
    if (spare !== undefined) {
      const acpSessionId = await this._openSession(spare, spec)
      return { connection: spare, acpSessionId }
    }
    const { connection, init } = await this._start(spec)
    const acpSessionId = await this._openSession(connection, { ...spec, init })
    return { connection, acpSessionId }
  }

  /**
   * 取一个条目（没有就建），并按 LRU 上限回收空闲条目。
   *
   * @param {{
   *   key: string,
   *   cwd: string,
   *   model?: string,
   *   effort?: string,
   *   signal?: AbortSignal,
   *   onRequest: (method: string, params: any, id: any) => void,
   *   transient?: boolean,
   * }} spec
   * @returns {Promise<PoolEntry>}
   */
  async acquire(spec) {
    if (this._disposed) throw new Error('会话池已关闭')
    // 同一模型正在预热就等它，别另起一条（否则第一条消息会是两倍慢）。
    const model = typeof spec.model === 'string' ? spec.model : ''
    const effort = typeof spec.effort === 'string' ? spec.effort : ''
    if (this._warming !== null && this._warmingFor?.model === model && this._warmingFor?.effort === effort) {
      await this._warming
    }
    const existing = this._entries.get(spec.key)
    if (existing !== undefined && !existing.disposed && existing.connection.alive) {
      existing.touch()
      return existing
    }
    if (existing !== undefined) {
      this._entries.delete(spec.key)
      await existing.dispose()
    }

    await this._evictForLimit()
    const { connection, acpSessionId } = await this._connect(spec)
    const entry = new PoolEntry({ key: spec.key, connection, acpSessionId, transient: spec.transient === true })
    if (!entry.transient) this._entries.set(spec.key, entry)
    return entry
  }

  /** 把条目从池里摘掉并关闭（临时条目用完就走这条）。 */
  async release(entry) {
    if (entry === undefined) return
    if (this._entries.get(entry.key) === entry) this._entries.delete(entry.key)
    await entry.dispose()
  }

  /** 回收超时的空闲条目。 */
  async sweep(now = Date.now()) {
    for (const [key, entry] of Array.from(this._entries.entries())) {
      if (entry.disposed) { this._entries.delete(key); continue }
      if (entry.active > 0) continue
      if (now - entry.lastUsed < this.idleTimeoutMs) continue
      this._entries.delete(key)
      this.log(`[pool] 空闲回收 ${key}`)
      await entry.dispose()
    }
    for (const spare of this._spares.slice()) {
      if (now - spare.lastUsed < this.idleTimeoutMs) continue
      this._spares = this._spares.filter((item) => item !== spare)
      this.log('[pool] 空闲回收预热的通道')
      await spare.connection.close()
    }
  }

  /**
   * 超过上限时按最久未用淘汰一个空闲条目。
   * 全都在跑就放过这一次 —— 宁可多一个进程，也不要杀掉在途会话。
   */
  async _evictForLimit() {
    if (this.maxSessions <= 0) return
    while (this._entries.size >= this.maxSessions) {
      const victim = Array.from(this._entries.values())
        .filter((entry) => !entry.disposed && entry.active === 0)
        .sort((a, b) => a.lastUsed - b.lastUsed)[0]
      if (victim === undefined) return
      this._entries.delete(victim.key)
      this.log(`[pool] 超过上限，淘汰 ${victim.key}`)
      await victim.dispose()
    }
  }

  /** 关闭全部条目（插件 dispose 时调用）。 */
  async disposeAll() {
    this._disposed = true
    if (this._sweeper) { clearInterval(this._sweeper); this._sweeper = null }
    const entries = Array.from(this._entries.values())
    this._entries.clear()
    const spares = this._spares.slice()
    this._spares = []
    await Promise.allSettled([
      ...entries.map((entry) => entry.dispose()),
      ...spares.map((spare) => spare.connection.close()),
    ])
  }
}
