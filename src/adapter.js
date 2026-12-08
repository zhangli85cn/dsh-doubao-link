/**
 * 豆包 LLM provider adapter。
 *
 * 现状（2026-12-08，探针 A/B/C/D 已完成）：
 * - `listModels` / `resolveModel` 接真实 `doubao model list --json`（含兜底清单）；
 * - `stream()` 走自建 ACP 池：`doubao acp serve` 常驻进程 + `session/prompt`，
 *   `session/update` 翻成 DSH 的 StreamChunk。
 *
 * 语义边界（务必先读 docs/LESSONS.md #34）：
 * 豆包的 ACP **不把工具调用交回宿主执行**。它用自己的 Bash/Read/Write 干活，
 * 只向宿主「申请许可」（`session/request_permission`）并汇报状态。所以：
 * - 这里不会产出 host-executed 的 `tool-call` 块；`GenerateOptions.tools` 目前只是声明；
 * - 工具活动压成一行文本说明（`showToolActivity`）；
 * - `<finish>` 只会是 stop / max-tokens / aborted / error。
 * 真要把 DSH 工具喂给豆包，需要反向 MCP 桥（探针 B 已证明 stdio MCP 可用，桥未落地）。
 *
 * @module dsh-doubao-link/adapter
 */

import { modelCatalog } from './doubao/catalog.mjs'
import { DoubaoSessionPool } from './doubao/pool.mjs'
import { classifyFailure, streamDoubao } from './doubao/stream.mjs'
import { commonBinDirs } from './shared/bin-dirs.mjs'

export const PROVIDER = 'doubao'
export const PROVIDER_NAME = 'Doubao'

/** 本 bundle 版本；写死 clientInfo.version 用，避免加载 package.json 的 I/O。 */
const CLIENT_VERSION = '0.1.0'

/** stream() 里可以被测试替换掉的依赖默认值。 */
const DEFAULT_CONFIG = Object.freeze({
  /** 后台预热 ACP 通道（首轮少等 ~25 秒）；测试里关掉，别真起豆包进程。 */
  warmStart: true,
  command: 'doubao',
  args: ['acp', 'serve'],
  // 豆包冷启动有可能先在崩溃监控注册上空转 25 秒（见 LESSONS #53），
  // 超时必须大于这段预算，否则目录一定会被判超时。
  catalogTimeoutMs: 45_000,
  workspaceRoot: '',
  permissionPolicy: 'allow-all',
  showToolActivity: true,
  idleTimeoutMs: 600_000,
  maxSessions: 4,
  turnTimeoutMs: 600_000,
  cancelGraceMs: 5_000,
})

/**
 * 把目录行转成 DSH 的 effort 描述。
 * DSH 的 reasoning effort 按强度递增排序；豆包给的是有序数组，直接用。
 */
function effortsOf(row) {
  const list = Array.isArray(row.efforts) ? row.efforts.filter(e => typeof e === 'string' && e !== '') : []
  return list.map(id => ({ id, name: id }))
}

/**
 * 真跑一次 CLI 取目录；失败时 modelCatalog 自带兜底清单，不会让 GUI 空白。
 * @param {{ command?: string, timeoutMs?: number }} config
 */
async function readCatalog(config = {}) {
  const command = typeof config.command === 'string' && config.command !== '' ? config.command : 'doubao'
  const timeout = Number.isFinite(config.catalogTimeoutMs) ? config.catalogTimeoutMs : DEFAULT_CONFIG.catalogTimeoutMs
  return modelCatalog(command, { timeoutMs: timeout, extraPathDirs: commonBinDirs() })
}

/** CLI 目录缓存：成功的在线清单变化很慢，5 分钟够用。 */
const CLI_CACHE_TTL_MS = 5 * 60_000
/**
 * 兜底清单缓存：只留 30 秒。
 * 一次超时不该把静态快照钉住 5 分钟（2026-12-08 就是这么少了一大半模型），
 * 但也不能完全不缓存 —— CLI 真坏掉时每次打开选择器都要白等一次超时。
 */
const FALLBACK_CACHE_TTL_MS = 30_000

/**
 * @typedef {Object} AdapterOptions
 * @property {() => object} [getConfig] 实时配置读取
 * @property {(config: object) => Promise<{ models: object[], source?: 'cli' | 'fallback', error?: string }>} [readCatalog] 可注入的目录读取（测试用）
 * @property {import('./doubao/pool.mjs').DoubaoSessionPool} [pool] 可注入的会话池（测试用）
 * @property {(sessionId?: string) => string | undefined} [resolveCwd] 会话工作目录解析
 * @property {(line: string) => void} [log]
 * @property {(line: string) => void} [catalogLog] 目录回落日志（不跟随 debug 开关）
 */

export class DoubaoAdapter {
  /** @param {AdapterOptions} [options] */
  constructor(options = {}) {
    this.getConfig = options.getConfig ?? (() => ({}))
    this.readCatalog = options.readCatalog ?? readCatalog
    this.resolveCwd = options.resolveCwd ?? (() => undefined)
    /** 图片附件 → 宿主上的归一化文件路径（`ctx.attachments.imageHostPath`）。 */
    this.resolveImagePath = options.resolveImagePath ?? (() => undefined)
    this.log = options.log ?? (() => {})
    /** 目录兜底日志单独一条通道：默认跟着 log，宿主里接成常开的 stderr。 */
    this.catalogLog = options.catalogLog ?? this.log
    /** 反向 MCP 桥；未启用时为 null。 */
    this.bridge = options.bridge ?? null
    /** 外部注入的池优先；否则按需自建（见 _pool()）。 */
    this._injectedPool = options.pool
    /** @type {DoubaoSessionPool | null} */
    this._ownedPool = null
    /** @type {string} */
    this._poolSignature = ''
    /** @type {Map<string, { at: number, rows: object[], models: object[], source: string, ttlMs: number }>} provider -> 目录缓存 */
    this._cache = new Map()
  }

  /**
   * 后台预热一条 ACP 通道（失败不影响请求）。
   * @param {string} model
   * @param {string} effort
   */
  _warm(model, effort) {
    if (this.getConfig().warmStart === false) return
    try {
      const cwd = this.resolveCwd() || this.getConfig().workspaceRoot || process.cwd()
      void this._pool().warm({ cwd: String(cwd), model, effort }).catch(() => {})
    } catch { /* 预热永远不该影响主流程 */ }
  }

  providerInfo(provider) {
    if (provider !== PROVIDER) throw new Error(`unknown provider: ${provider}`)
    return { id: PROVIDER, name: PROVIDER_NAME }
  }

  /**
   * 重试策略：返回 `undefined` 交回 DSH 的默认策略。
   * 豆包一轮可能跑很久，自己再叠一层激进重试只会放大等待，所以这里不接管。
   * @param {string} _provider
   */
  providerRetryPolicy(_provider) {
    return undefined
  }

  /**
   * 图片计费口径：豆包 CLI 不给单价，声明「本路由没有」比编一个数字诚实。
   * 基类签名要求同步返回，不能做 I/O。
   * @param {string} _provider
   * @param {string} _model
   */
  imageRequestPricing(_provider, _model) {
    return undefined
  }

  /**
   * 请求图片的投送尺寸：我们不裁不缩，原样交给豆包。
   * @param {string} _provider
   * @param {string} _model
   * @param {{ width: number, height: number, bytes: number }} image
   */
  imageRequestTarget(_provider, _model, image) {
    return { width: image.width, height: image.height, maxBytes: image.bytes }
  }

  /**
   * 绑定「本次模型元数据」与「本次请求入口」，保证配置切换不会把旧能力拼到新端点。
   * 形状与 `LlmAdapter` 基类一致：默认实现就是 resolveModel + 固定住的 stream 入口。
   * @param {string} provider
   * @param {string} model
   * @param {AbortSignal} [signal]
   */
  async prepareCall(provider, model, signal) {
    return {
      model: await this.resolveModel(provider, model, signal),
      stream: (options) => this.stream(options),
    }
  }

  /** 合并默认值后的配置快照。 */
  _config() {
    const raw = this.getConfig() ?? {}
    const args = Array.isArray(raw.args) && raw.args.length > 0 ? raw.args.map(String) : DEFAULT_CONFIG.args
    return {
      ...DEFAULT_CONFIG,
      ...raw,
      args,
      command: typeof raw.command === 'string' && raw.command !== '' ? raw.command : DEFAULT_CONFIG.command,
      permissionPolicy: ['allow-all', 'auto-read', 'reject'].includes(raw.permissionPolicy)
        ? raw.permissionPolicy
        : DEFAULT_CONFIG.permissionPolicy,
    }
  }

  /**
   * 取会话池：command/args/上限/idle 变了就重建（旧池的连接全部关掉）。
   * @returns {DoubaoSessionPool}
   */
  _pool() {
    if (this._injectedPool) return this._injectedPool
    const cfg = this._config()
    const signature = JSON.stringify([cfg.command, cfg.args, cfg.idleTimeoutMs, cfg.maxSessions])
    if (this._ownedPool !== null && signature === this._poolSignature) return this._ownedPool
    if (this._ownedPool !== null) void this._ownedPool.disposeAll()
    this._ownedPool = new DoubaoSessionPool({
      command: cfg.command,
      args: cfg.args,
      idleTimeoutMs: cfg.idleTimeoutMs,
      maxSessions: cfg.maxSessions,
      log: this.log,
    })
    this._poolSignature = signature
    return this._ownedPool
  }

  /**
   * 取（并缓存）一次目录：`listModels` 与 `resolveModel` 共用同一份结果。
   *
   * 早先 `resolveModel` 每次都用新鲜目录，而宿主构建模型选择器时会为每个模型
   * 调一次 `resolveModel`；18 个模型等于一次打开起 19 个 `doubao model list`，
   * 既慢又会互抢豆包的 RuntimeLock（报「请关闭其他 Doubao CLI 实例」）。
   *
   * @param {string} provider
   * @param {{ force?: boolean }} [options]
   */
  async _catalog(provider, options = {}) {
    const now = Date.now()
    const cached = this._cache.get(provider)
    if (options.force !== true && cached !== undefined && now - cached.at < cached.ttlMs) {
      this.log(`[catalog] 命中缓存（${cached.models.length} 个模型，还差 ${Math.round((cached.ttlMs - (now - cached.at)) / 1000)} 秒过期）`)
      return cached
    }

    const readStart = Date.now()
    const { models, source, error } = await this.readCatalog(this._config())
    const readMs = Date.now() - readStart
    if (readMs > 300) this.catalogLog(`[catalog] 读目录用时 ${readMs}ms（${source ?? 'cli'}）`)
    if (source === 'fallback') {
      // 兜底必须留痕：否则界面上只表现为「模型变少」，日志里什么都看不到。
      this.catalogLog(`[catalog] 回落静态清单（${error ?? '原因未知'}）；${Math.round(FALLBACK_CACHE_TTL_MS / 1000)} 秒后重试`)
    }
    const advertised = models.map(row => ({
      provider,
      id: row.id,
      name: row.name,
      description: row.effortDefault ? 'Doubao default model' : undefined,
      inputModalities: ['text', 'image'],
    }))
    const entry = {
      at: now,
      rows: models,
      models: advertised,
      source: source ?? 'cli',
      ttlMs: source === 'fallback' ? FALLBACK_CACHE_TTL_MS : CLI_CACHE_TTL_MS,
    }
    this._cache.set(provider, entry)
    return entry
  }

  async listModels(provider) {
    if (provider !== PROVIDER) return []
    const { models } = await this._catalog(provider)
    return models
  }

  async resolveModel(provider, model, signal) {
    const startedAt = Date.now()
    if (provider !== PROVIDER) throw new Error(`unknown provider: ${provider}`)
    signal?.throwIfAborted?.()
    // 复用 listModels 的目录；只有「缓存里没有这个模型」时才强制重读，
    // 覆盖「用户选了一个目录里新出现的模型」这种情况。
    let entry = await this._catalog(provider)
    let row = entry.rows.find(m => m.id === model)
    if (row === undefined) {
      entry = await this._catalog(provider, { force: true })
      row = entry.rows.find(m => m.id === model)
    }
    const reasoning = row && row.efforts.length > 0
      ? {
          efforts: effortsOf(row),
          ...(row.defaultEffort ? { defaultEffort: row.defaultEffort } : {}),
        }
      : undefined
    const contextWindow = Number.isFinite(this.getConfig().contextWindow) ? this.getConfig().contextWindow : 0
    // 顺手预热：宿主在选模型/发起请求前都会调 resolveModel，这 25 秒冷启动就可以藏在后台。
    this._warm(model, row?.defaultEffort ?? '')
    const info = {
      provider,
      id: model,
      name: row?.name ?? model,
      // ACP 的 prompt 只收 text（`-32602 Unsupported prompt content: image`），
      // 但豆包的 Read 能看图片（LESSONS #52）。所以对外声明支持 image，
      // 让指令框允许拖图；实际是 stream 里落盘成文件再让它自己读。
      inputModalities: ['text', 'image'],
      ...(contextWindow > 0 ? { context: { contextWindow } } : {}),
      ...(reasoning ? { reasoning } : {}),
    }
    const elapsed = Date.now() - startedAt
    if (elapsed > 300) this.catalogLog(`[model] resolve ${model} 用时 ${elapsed}ms`)
    else this.log(`[model] resolve ${model} 用时 ${elapsed}ms`)
    return info
  }

  /**
   * 一次 provider 尝试 = 一次 `session/prompt`；内部不重试（DSH 的重试在 agent 层）。
   * @param {any} options
   */
  async *stream(options) {
    if (options?.provider !== PROVIDER) {
      const failure = { code: 'UNKNOWN_PROVIDER', message: `dsh-doubao-link 只服务 provider=${PROVIDER}` }
      yield { type: 'finish', reason: { kind: 'error', failure } }
      return
    }
    const cfg = this._config()
    try {
      yield* streamDoubao(options, {
        pool: this._pool(),
        getConfig: () => cfg,
        resolveCwd: this.resolveCwd,
        resolveImagePath: this.resolveImagePath,
        log: this.log,
        bridge: this.bridge,
      })
    } catch (error) {
      // 生成器里抛出的意外（不是 ACP 的正常失败路径）：归一成 error finish，别让宿主看到裸异常。
      yield { type: 'finish', reason: { kind: 'error', failure: classifyFailure(error) } }
    }
  }

  /** 插件 dispose 时调用：关掉自建的池（注入的池由注入方负责）。 */
  async dispose() {
    if (this._ownedPool !== null) {
      await this._ownedPool.disposeAll()
      this._ownedPool = null
    }
    if (this.bridge !== null) {
      try { await this.bridge.close() } catch { /* 关桥失败不影响卸载 */ }
    }
  }

  /** 握手形状记录在这里，供探针/后续实现复用。 */
  static clientInfo() {
    return { name: 'dsh-doubao-link', version: CLIENT_VERSION }
  }
}
