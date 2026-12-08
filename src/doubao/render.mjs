/**
 * 把 DSH 的 `Message[]` 渲染成可以塞进 `session/prompt` 的纯文本。
 *
 * 为什么要渲染而不是逐条发送：ACP 的 prompt 只有「用户这一轮说的话」的概念，
 * 没有「历史消息数组」。所以：
 * - 新建 ACP 会话时，把整段历史渲染成一段带角色标记的转录；
 * - 续聊时只发新增的尾部（豆包自己的会话已经记住了前面）。
 *
 * 只负责纯文本：图片/文件在这里降级成占位说明，没有撒谎说豆包看过图。
 *
 * @module dsh-doubao-link/doubao/render
 */

/** 角色标签（中文，与豆包对话语言一致）。 */
const ROLE_LABEL = {
  system: '系统指令',
  user: '用户',
  assistant: '助手',
  tool: '工具结果',
  developer: '开发者备注',
}

/**
 * 取一条消息里模型可见的文本。
 * @param {any} message
 * @returns {string}
 */
function messageText(message) {
  const blocks = Array.isArray(message?.content) ? message.content : []
  const parts = []
  for (const block of blocks) {
    if (block === null || typeof block !== 'object') continue
    switch (block.type) {
      case 'text':
        if (typeof block.text === 'string' && block.text !== '') parts.push(block.text)
        break
      case 'reasoning':
        // 思考不进入转录：豆包自己的会话里已经有，重复喂会把上下文撑爆。
        break
      case 'image':
        parts.push('[图片附件（未随文本转发）]')
        break
      case 'file':
        parts.push(`[文件附件：${block.name ?? block.path ?? '未命名'}]`)
        break
      case 'tool-call':
        parts.push(`[调用工具 ${block.name ?? '?'} 参数 ${block.arguments ?? '{}'}]`)
        break
      default:
        break
    }
  }
  if (parts.length === 0 && typeof message?.text === 'string') parts.push(message.text)
  return parts.join('\n').trim()
}

/**
 * 渲染一条消息，带角色标签。
 * @param {any} message
 * @returns {string}
 */
export function renderMessage(message) {
  const label = ROLE_LABEL[message?.role] ?? String(message?.role ?? '消息')
  const body = messageText(message)
  if (body === '') return ''
  return `【${label}】\n${body}`
}

/**
 * 渲染整段历史（用于新建会话时的一次性喂料）。
 * @param {any[]} messages
 * @returns {string}
 */
export function renderTranscript(messages) {
  const parts = []
  for (const message of Array.isArray(messages) ? messages : []) {
    const rendered = renderMessage(message)
    if (rendered !== '') parts.push(rendered)
  }
  return parts.join('\n\n')
}

/**
 * 渲染续聊时的新增尾部。
 *
 * 只有一条用户消息时直接用它原文（不加标签），让豆包把它当成正常的一轮提问；
 * 有多条（例如工具结果补齐 + 追问）时才加角色标签。
 *
 * @param {any[]} messages
 * @returns {string}
 */
export function renderTail(messages) {
  const list = Array.isArray(messages) ? messages.filter((m) => messageText(m) !== '') : []
  if (list.length === 0) return ''
  if (list.length === 1 && list[0].role === 'user') return messageText(list[0])
  return renderTranscript(list)
}

/**
 * 找出「最后一个我们确实发出去过的消息」下标。
 *
 * 用于压缩后的续聊：DSH 压缩会在头部插入一条摘要（新 id），尾部保留已发过的消息。
 * 这时整段的「前缀」对不上（第 0 条就是新 id），但尾部还是同一条线，
 * 没必要重开会话、把整段再灌一遍 —— 只发最后一条已知消息之后的新增即可。
 *
 * @param {any[]} messages
 * @param {Set<string>} sentIds
 * @returns {number} 下标；-1 表示一条都对不上（换 provider / 会话换血）
 */
export function lastKnownIndex(messages, sentIds) {
  if (sentIds.size === 0) return -1
  const list = Array.isArray(messages) ? messages : []
  for (let i = list.length - 1; i >= 0; i--) {
    const id = typeof list[i]?.id === 'string' ? list[i].id : ''
    if (id !== '' && sentIds.has(id)) return i
  }
  return -1
}

/**
 * 判断 `messages` 是否以 `sent` 为前缀（用于决定「续聊还是重开会话」）。
 *
 * 只比 id：DSH 的消息 id 稳定，内容改写（压缩、重放）通常伴随新 id 或新前缀。
 * 空 `sent` 视为任何数组的前缀。
 *
 * @param {any[]} messages
 * @param {Set<string>} sentIds
 * @returns {number} 前缀长度；-1 表示不是前缀
 */
export function commonPrefixLength(messages, sentIds) {
  if (sentIds.size === 0) return 0
  const list = Array.isArray(messages) ? messages : []
  for (let i = 0; i < list.length; i++) {
    const id = typeof list[i]?.id === 'string' ? list[i].id : ''
    if (id === '' || !sentIds.has(id)) return i
  }
  return list.length
}
