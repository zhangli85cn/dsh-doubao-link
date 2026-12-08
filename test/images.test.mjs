import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { IMAGE_DIR, materializeImages } from '../src/doubao/images.mjs'

/** 1x1 透明 PNG，够当字节用了。 */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'doubao-image-'))
  const hostPath = join(dir, 'normalized.png')
  writeFileSync(hostPath, PNG)
  const cwd = join(dir, 'work')
  return { dir, hostPath, cwd }
}

const imageBlock = {
  type: 'image',
  attachment: {
    attachmentId: 'sha256:' + 'a'.repeat(64),
    mediaType: 'image/png',
    bytes: PNG.length,
    width: 1,
    height: 1,
    name: 'shot.png',
  },
}

test('图片块落盘：复制到工作目录，块改写成「请先读这张图」', async () => {
  const { hostPath, cwd } = fixture()
  const messages = [{ id: 'm1', role: 'user', content: [{ type: 'text', text: '看看这个' }, imageBlock] }]
  const { messages: out, saved, missing } = await materializeImages(messages, {
    resolveHostPath: () => hostPath,
    cwd,
  })
  assert.equal(missing, 0)
  assert.equal(saved.length, 1)
  assert.ok(saved[0].path.startsWith(join(cwd, IMAGE_DIR)))
  assert.ok(saved[0].path.endsWith('.png'))
  assert.ok(existsSync(saved[0].path), '文件应真的落盘')
  assert.deepEqual(readFileSync(saved[0].path), PNG)

  const blocks = out[0].content
  assert.equal(blocks.length, 2)
  assert.equal(blocks[1].type, 'text', 'image 块必须被替换，ACP 不收 image')
  assert.match(blocks[1].text, /已保存到 .*image-[0-9a-f]{12}\.png/)
  assert.match(blocks[1].text, /请先用文件读取工具/)
  assert.equal(blocks[0].text, '看看这个', '原有文本不能被弄丢')
  assert.equal(messages[0].content[1].type, 'image', '不能就地改宿主深冻结的消息')
})

test('同一张图重复发：复用同一个落盘文件，不重复复制', async () => {
  const { hostPath, cwd } = fixture()
  const once = await materializeImages([{ id: 'a', role: 'user', content: [imageBlock] }], { resolveHostPath: () => hostPath, cwd })
  const twice = await materializeImages([{ id: 'b', role: 'user', content: [imageBlock] }], { resolveHostPath: () => hostPath, cwd })
  assert.equal(once.saved[0].path, twice.saved[0].path, '同一 attachmentId 落到同一个文件名')
})

test('附件取不到（无 imageHostPath）：降级成「让用户重发」，不抛异常', async () => {
  const { messages: out, saved, missing } = await materializeImages(
    [{ id: 'm1', role: 'user', content: [imageBlock] }],
    { resolveHostPath: () => undefined, cwd: '/tmp/doubao-image-nope' },
  )
  assert.equal(saved.length, 0)
  assert.equal(missing, 1)
  assert.equal(out[0].content[0].type, 'text')
  assert.match(out[0].content[0].text, /没有可读取的本地副本/)
})

test('没有图片的消息原样返回，不做无谓拷贝', async () => {
  const messages = [{ id: 'm1', role: 'user', content: [{ type: 'text', text: '纯文本' }] }]
  const { messages: out, saved } = await materializeImages(messages, { cwd: '/tmp' })
  assert.equal(saved.length, 0)
  assert.equal(out, messages, '无图片时应原样返回同一个数组')
})
