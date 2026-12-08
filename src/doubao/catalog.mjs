/**
 * 豆包模型目录：向 `doubao model list` 取当前账号可用的模型。
 *
 * 为什么不写死：豆包的模型清单随账号套餐和版本变化（本机 2026-12-07 有 17 个），
 * 写死就得跟着上游升级改代码。这里每次读一次 CLI 输出，失败时回落到一份静态清单，
 * 保证「CLI 暂时不可用」时下拉框仍有可选项而不是空白。
 *
 * 输出格式（`doubao model list`，注意 id 与显示名之间是两空格以上）：
 *
 *   9  Auto  efforts: low, medium, high
 *   person-glm-5-4  GLM 5.4  efforts: low, high, max
 *   person-deepseek-v4-1-flash-261017  DeepSeek V4.1 Flash  (default)  efforts: ...
 *
 * @module dsh-doubao-link/doubao/catalog
 */

import { execFile } from 'node:child_process'
import process from 'node:process'

import { withExtraPath } from '../shared/bin-dirs.mjs'

/** 豆包默认配置下 id 为 `9` 的自动路由模型；保留作为兜底清单的第一项。 */
export const AUTO_MODEL_ID = '9'

/**
 * CLI 不可用时使用的兜底清单（2026-12-07 实机快照）。
 * 只保证下拉框非空，不假装是最新目录。
 */
export const FALLBACK_MODELS = Object.freeze([
  { id: AUTO_MODEL_ID, name: 'Auto', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
  { id: 'person-deepseek-v4-1-flash-261017', name: 'DeepSeek V4.1 Flash', effortDefault: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'high' },
  { id: 'person-glm-5-4', name: 'GLM 5.4', efforts: ['low', 'high', 'max'], defaultEffort: 'high' },
  { id: 'person-kimi-k3-261111', name: 'Kimi K3', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'high' },
  { id: 'person-qwen4-max', name: 'Qwen 4 Max', efforts: ['low', 'high', 'xhigh'], defaultEffort: 'high' },
  { id: 'person-minimax-m4', name: 'MiniMax M4', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'high' },
  { id: 'person-step-5', name: 'Step 5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'high' },
  { id: 'person-mimo-v2-6-pro', name: 'MiMo V2.6 Pro', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
])

/** 兜底表里的默认强度索引，供纯文本输出缺 default_effort 时补齐。 */
const FALLBACK_DEFAULT_EFFORT = new Map(
  FALLBACK_MODELS.filter(m => typeof m.defaultEffort === 'string').map(m => [m.id, m.defaultEffort]),
)

/**
 * 解析一行 `doubao model list` 输出。
 *
 * id 与显示名之间至少两个空格；显示名后面可能跟 `(default)` 与 `efforts: ...`。
 * 解析不出来就返回 null，由调用方跳过 —— 宁可少一个模型，也不要塞进垃圾项。
 *
 * @param {string} line
 * @returns {{ id: string, name: string, efforts: string[], effortDefault?: boolean } | null}
 */
export function parseModelLine(line) {
  const trimmed = String(line ?? '').trim()
  if (trimmed === '') return null

  // 拆出 efforts 段（可能不存在）
  const effortsMatch = /\befforts:\s*(.+)$/i.exec(trimmed)
  const efforts = effortsMatch === null
    ? []
    : effortsMatch[1].split(',').map(s => s.trim()).filter(Boolean)
  const head = effortsMatch === null ? trimmed : trimmed.slice(0, effortsMatch.index).trim()

  // id 与显示名：id 是第一个「不包含空格」的连续段，其后是显示名。
  const split = /^(\S+)(?:\s{2,}|\t+)(.+)$/.exec(head) ?? /^(\S+)$/.exec(head)
  if (split === null) return null

  const id = split[1]
  let name = (split[2] ?? id).trim()
  const isDefault = /\(default\)/i.test(name)
  name = name.replace(/\(default\)/i, '').trim()

  return {
    id,
    name: name === '' ? id : name,
    efforts,
    ...(isDefault ? { effortDefault: true } : {}),
  }
}

/**
 * 把 `doubao model list` 的完整输出解析成模型数组。
 * 空结果视为失败（调用方回落）。
 *
 * @param {string} stdout
 * @returns {Array<{ id: string, name: string, efforts: string[], effortDefault?: boolean }>}
 */
export function parseModelList(stdout) {
  const seen = new Set()
  const out = []
  for (const line of String(stdout ?? '').split('\n')) {
    const row = parseModelLine(line)
    if (row === null || seen.has(row.id)) continue
    seen.add(row.id)
    out.push(row)
  }
  return out
}

/**
 * 为纯文本解析出的模型行补齐 `defaultEffort`（纯文本输出本身不带 default_effort）。
 * 优先复用兜底表里同 id 的已知默认档，否则优先取 `medium`，再退回第一档。
 *
 * @param {Array<{ id: string, name: string, efforts: string[], effortDefault?: boolean, defaultEffort?: string }>} rows
 */
function fillTextDefaultEfforts(rows) {
  return rows.map((row) => {
    if (typeof row.defaultEffort === 'string' && row.defaultEffort !== '') return row
    if (!Array.isArray(row.efforts) || row.efforts.length === 0) return row
    const known = FALLBACK_DEFAULT_EFFORT.get(row.id)
    const inferred = known && row.efforts.includes(known)
      ? known
      : (row.efforts.includes('medium') ? 'medium' : row.efforts[0])
    return { ...row, defaultEffort: inferred }
  })
}

/**
 * 内部实现：运行 `doubao model list` 并返回模型数组或结构化失败原因。
 *
 * @param {string} [command]
 * @param {{ timeoutMs?: number, extraPathDirs?: string[] }} [options]
 * @returns {Promise<{ models: Array<object> | null, error?: string }>}
 */
async function listModelsDetailed(command = 'doubao', options = {}) {
  const timeout = options.timeoutMs ?? 20_000
  // 清洗过的宿主环境里 PATH 可能没有 npm 全局 bin；extraPathDirs 负责补上。
  const env = withExtraPath(process.env, options.extraPathDirs)

  // 优先 `--json`：结构化输出带 is_default / default_effort，比解文本稳得多。
  // 仅当旧版 CLI 不支持 `--json` 旗标或返回非 JSON 文本时才退回纯文本解析；
  // 超时、未安装、未登录等确定性失败不再重跑第二遍（避免最坏 20s + 20s = 40s）。
  const json = await runList(command, ['model', 'list', '--json'], timeout, env)
  if (json.ok) {
    const rows = parseModelListJson(json.stdout)
    if (rows.length > 0) return { models: rows }
    const textFromJson = parseModelList(json.stdout)
    if (textFromJson.length > 0) return { models: fillTextDefaultEfforts(textFromJson) }
  } else if (json.reason !== 'unsupported_flag') {
    return { models: null, error: json.message }
  }

  const text = await runList(command, ['model', 'list'], timeout, env)
  if (!text.ok) return { models: null, error: text.message }
  const rows = parseModelList(text.stdout)
  if (rows.length > 0) return { models: fillTextDefaultEfforts(rows) }
  return { models: null, error: 'CLI 未返回可解析的模型列表' }
}

/**
 * 运行 `doubao model list` 并解析。
 *
 * @param {string} [command] 豆包可执行文件；默认取 PATH 上的 `doubao`
 * @param {{ timeoutMs?: number, extraPathDirs?: string[] }} [options]
 * @returns {Promise<Array<{ id: string, name: string, efforts: string[], effortDefault?: boolean, defaultEffort?: string }> | null>}
 */
export async function listModels(command = 'doubao', options = {}) {
  const { models } = await listModelsDetailed(command, options)
  return models
}

/**
 * 归类 CLI 失败原因，给出面向界面的可读短句（保留 stderr 关键线索）。
 *
 * @param {string} command
 * @param {any} error
 * @param {string} stderr
 * @param {string} stdout
 * @param {number} timeout
 * @returns {{ reason: 'not_found' | 'timeout' | 'auth' | 'unsupported_flag' | 'cli_error', message: string }}
 */
function classifyRunError(command, error, stderr, stdout, timeout) {
  const detailText = `${stderr ?? ''}\n${stdout ?? ''}`.trim()
  const firstLine = detailText.split('\n').map(s => s.trim()).find(Boolean) ?? ''

  if (error?.code === 'ENOENT') {
    return { reason: 'not_found', message: `未找到命令 ${command}（请确认已安装 doubao CLI）` }
  }
  if (error?.killed || error?.code === 'ETIMEDOUT' || error?.signal === 'SIGTERM') {
    return { reason: 'timeout', message: `执行 ${command} model list 超时（${Math.max(1, Math.round(timeout / 1000))}s）` }
  }
  if (/(invalid_arguments|unknown\s+(option|flag)|unrecognized\s+(option|argument)|unexpected\s+argument|--json)/i.test(detailText)) {
    return { reason: 'unsupported_flag', message: firstLine || '不支持 --json 旗标' }
  }
  if (/(not\s+logged\s+in|unauthoriz|unauthenticat|login\s+required|auth\s+failed|未登录|请先登录|登录已过期)/i.test(detailText)) {
    return { reason: 'auth', message: '未登录或登录已失效（请运行 doubao auth status）' }
  }
  const code = typeof error?.code === 'number' ? `退出码 ${error.code}` : String(error?.code ?? '执行失败')
  const suffix = firstLine ? `：${firstLine.slice(0, 120)}` : ''
  return { reason: 'cli_error', message: `${command} model list 失败（${code}）${suffix}` }
}

/**
 * 跑一条 CLI 命令，返回结构化结果（保留 stderr 与失败分类）。
 * @returns {Promise<{ ok: true, stdout: string } | { ok: false, reason: string, message: string }>}
 */
function runList(command, args, timeout, env) {
  return new Promise((resolve) => {
    execFile(command, args, { timeout, env, maxBuffer: 1 << 20 }, (error, stdout, stderr) => {
      if (error !== null && error !== undefined) {
        const { reason, message } = classifyRunError(command, error, stderr, stdout, timeout)
        resolve({ ok: false, reason, message })
        return
      }
      resolve({ ok: true, stdout: String(stdout ?? '') })
    })
  })
}

/**
 * 解析 `doubao model list --json` 的输出。
 *
 * 形状（实测 doubao 2.39.2）：
 *   {"type":"result","subtype":"success","result":{"type":"model_list","models":[
 *     {"id":"9","name":"Auto","is_default":false,"efforts":["low","medium","high"],
 *      "default_effort":"medium"}, ...]}}
 *
 * stdout 里可能混有 `[cli-chat] {...}` 日志行，所以逐行找第一个合法 JSON 结果。
 *
 * @param {string} stdout
 * @returns {Array<{ id: string, name: string, efforts: string[], effortDefault?: boolean, defaultEffort?: string }>}
 */
export function parseModelListJson(stdout) {
  for (const line of String(stdout ?? '').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) continue
    let parsed
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      continue
    }
    const models = parsed?.result?.models
    if (!Array.isArray(models)) continue

    const out = []
    const seen = new Set()
    for (const raw of models) {
      if (typeof raw !== 'object' || raw === null) continue
      const id = typeof raw.id === 'string' ? raw.id : ''
      if (id === '' || seen.has(id)) continue
      seen.add(id)
      out.push({
        id,
        name: typeof raw.name === 'string' && raw.name !== '' ? raw.name : id,
        efforts: Array.isArray(raw.efforts) ? raw.efforts.filter(e => typeof e === 'string') : [],
        ...(raw.is_default === true ? { effortDefault: true } : {}),
        ...(typeof raw.default_effort === 'string' && raw.default_effort !== '' ? { defaultEffort: raw.default_effort } : {}),
      })
    }
    if (out.length > 0) return out
  }
  return []
}

/**
 * 取模型目录，CLI 失败时回落到静态清单，并附带可读失败原因。
 *
 * @param {string} [command]
 * @param {{ timeoutMs?: number, extraPathDirs?: string[] }} [options]
 * @returns {Promise<{ models: Array<object>, source: 'cli' | 'fallback', error?: string }>}
 */
export async function modelCatalog(command = 'doubao', options = {}) {
  const { models, error } = await listModelsDetailed(command, options)
  if (models === null) {
    return {
      models: [...FALLBACK_MODELS],
      source: 'fallback',
      ...(error ? { error } : {}),
    }
  }
  return { models, source: 'cli' }
}
