/**
 * 图片落盘：把宿主附件变成豆包能读的本地文件。
 *
 * 背景（LESSONS #52）：豆包 ACP 的 `session/prompt` 拒绝 `image` 内容块
 * （`-32602 Unsupported prompt content: image`，`promptCapabilities` 为空），
 * 但它的内置 `Read` 能正常打开图片并描述内容（颜色/形状/文字都实测过）。
 *
 * 所以策略不是「把字节塞进 prompt」，而是：
 * 1. 宿主给的 `ImageBlock` 只有附件引用，没有字节；
 * 2. 用 `ctx.attachments.imageHostPath(ref)` 拿到归一化后的宿主文件路径；
 * 3. 复制到会话工作目录下的 `.doubao-attachments/`（豆包 Read 可访问）；
 * 4. 把图片块替换成一句「已保存到 <路径>，请先读取再回答」的文本。
 *
 * 这样既不违反 ACP 的协议限制，也没有假装模型「原生看见了图片」——
 * 它确实是靠读文件看见的。
 *
 * @module dsh-doubao-link/doubao/images
 */

import { createHash } from 'node:crypto'
import { copyFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** 媒体类型 → 扩展名；豆包读文件按扩展名判断，别给错。 */
const EXTENSION = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
}

/** 落盘目录名（相对会话工作目录）。 */
export const IMAGE_DIR = '.doubao-attachments'

/**
 * 从附件引用里取一个稳定的短 id，作为文件名。
 * @param {any} ref
 */
function fileStem(ref) {
  const id = typeof ref?.attachmentId === 'string' ? ref.attachmentId : ''
  const digest = createHash('sha256').update(id === '' ? String(ref?.name ?? 'image') : id).digest('hex').slice(0, 12)
  const ext = EXTENSION[ref?.mediaType] ?? '.png'
  return `image-${digest}${ext}`
}

/**
 * 把一个图片块换成一句可执行说明。
 * @param {any} block
 * @param {string} targetPath
 */
function describe(block, targetPath) {
  const ref = block?.attachment ?? {}
  const name = typeof ref.name === 'string' && ref.name !== '' ? ref.name : '未命名'
  const size = Number.isFinite(ref.width) && Number.isFinite(ref.height) ? `，${ref.width}x${ref.height}px` : ''
  const media = typeof ref.mediaType === 'string' ? `，${ref.mediaType}` : ''
  return `【用户上传的图片：${name}${size}${media}】已保存到 ${targetPath}。`
    + '请先用文件读取工具（read）打开这张图片，看清内容后再回答用户；'
    + '不要声称自己没收到图片。'
}

/**
 * 把消息里的图片块全部落盘并改写成文本说明。
 *
 * 无副作用地返回新数组（原消息被宿主深冻结，不能就地改）。
 *
 * @param {readonly any[]} messages
 * @param {{
 *   resolveHostPath?: (ref: any) => string | undefined | Promise<string | undefined>,
 *   cwd?: string,
 *   log?: (line: string) => void,
 * }} [options]
 * @returns {Promise<{ messages: any[], saved: Array<{ path: string, bytesSource?: string }>, missing: number }>}
 */
export async function materializeImages(messages, options = {}) {
  const list = Array.isArray(messages) ? messages : []
  const resolveHostPath = options.resolveHostPath
  const cwd = typeof options.cwd === 'string' && options.cwd !== '' ? options.cwd : undefined
  const log = options.log ?? (() => {})

  let dirty = false
  let missing = 0
  const saved = []
  const out = []

  for (const message of list) {
    const content = Array.isArray(message?.content) ? message.content : []
    if (!content.some((block) => block?.type === 'image')) {
      out.push(message)
      continue
    }
    const rewritten = []
    for (const block of content) {
      if (block?.type !== 'image') {
        rewritten.push(block)
        continue
      }
      dirty = true
      const ref = block?.attachment
      let hostPath
      try {
        hostPath = await resolveHostPath?.(ref)
      } catch (error) {
        log(`[image] 解析附件失败：${error?.message ?? error}`)
        hostPath = undefined
      }
      if (typeof hostPath !== 'string' || hostPath === '' || !existsSync(hostPath)) {
        missing += 1
        const name = typeof ref?.name === 'string' && ref.name !== '' ? ref.name : '未命名'
        rewritten.push({
          type: 'text',
          text: `【用户上传的图片：${name}】这张图没有可读取的本地副本（附件存取不可用），`
            + '请让用户重新发送一次。',
        })
        continue
      }
      let target
      try {
        const dir = join(cwd ?? '', IMAGE_DIR)
        await mkdir(dir, { recursive: true })
        target = join(dir, fileStem(ref))
        if (!existsSync(target)) await copyFile(hostPath, target)
        saved.push({ path: target, bytesSource: hostPath })
      } catch (error) {
        log(`[image] 落盘失败：${error?.message ?? error}`)
        missing += 1
        rewritten.push({ type: 'text', text: '【用户上传的图片】无法复制到工作目录，请让用户重试。' })
        continue
      }
      rewritten.push({ type: 'text', text: describe(block, target) })
    }
    out.push({ ...message, content: rewritten })
  }

  if (dirty) log(`[image] ${saved.length} 张图片落盘${missing > 0 ? `，${missing} 张失败` : ''}`)
  return { messages: dirty ? out : list, saved, missing }
}
