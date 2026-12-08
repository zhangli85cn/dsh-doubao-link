/**
 * stream() 的端到端契约测试：真的起一个假 ACP 子进程（不联网、不需登录），
 * 断言 chunk 序列、许可策略、续聊增量、空回复与取消。
 *
 * 覆盖 docs/LESSONS.md #34–#42 的实测结论，防止把「豆包自执行工具」
 * 误翻成 DSH 的 tool-call（那会导致二次执行）。
 */

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { DoubaoAdapter, PROVIDER } from '../src/adapter.js'
import { isBridgeToolCall, permissionResponse } from '../src/doubao/stream.mjs'

const FIXTURE = fileURLToPath(new URL('./fixtures/fake-acp.mjs', import.meta.url))

/** 一次测试的装置：独立日志文件 + 独立 adapter（独立会话池）。 */
function setup(overrides = {}, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'doubao-link-'))
  const logPath = join(dir, 'prompts.jsonl')
  writeFileSync(logPath, '')
  const adapter = new DoubaoAdapter({
    bridge: extra.bridge,
    resolveImagePath: extra.resolveImagePath,
    getConfig: () => ({
      command: process.execPath,
      args: [FIXTURE, logPath],
      permissionPolicy: 'auto-read',
      warmStart: false,
      showToolActivity: true,
      turnTimeoutMs: 30_000,
      cancelGraceMs: 2_000,
      idleTimeoutMs: 10_000,
      maxSessions: 4,
      ...overrides,
    }),
    resolveCwd: () => dir,
  })
  return {
    adapter,
    dir,
    logPath,
    readLog: () => readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)),
    async dispose() {
      await adapter.dispose()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

/** 跑一次 stream，收集全部 chunk。 */
async function collect(adapter, options) {
  const chunks = []
  for await (const chunk of adapter.stream({ provider: PROVIDER, model: 'fake-model', ...options })) {
    chunks.push(chunk)
    if (chunk.type === 'finish') break
  }
  return chunks
}

const user = (id, text) => ({ id, role: 'user', content: [{ type: 'text', text }] })

test('text：块边界正确，finish 是最后一块且没有 usage（豆包 ACP 不报 token）', async () => {
  const env = setup()
  try {
    const chunks = await collect(env.adapter, { sessionId: 's-text', messages: [user('m1', 'TEXT please')] })
    assert.deepEqual(chunks.map((c) => c.type), ['block-start', 'text-delta', 'text-delta', 'block-end', 'finish'])
    assert.equal(chunks[0].blockType, 'text')
    assert.equal(chunks[1].text, 'hello ')
    assert.deepEqual(chunks[3].block, { type: 'text', text: 'hello world' })
    assert.deepEqual(chunks[4].reason, { kind: 'stop' })
    assert.ok(!chunks.some((c) => c.type === 'usage'), '不能凭空造 usage')
    assert.equal(chunks.at(-1).type, 'finish', 'finish 之后不得再有 chunk')
  } finally {
    await env.dispose()
  }
})

test('thought：先出 reasoning 块，再出正文块', async () => {
  const env = setup()
  try {
    const chunks = await collect(env.adapter, { sessionId: 's-thought', messages: [user('m1', 'THOUGHT')] })
    const types = chunks.map((c) => c.type)
    assert.equal(types[0], 'block-start')
    assert.equal(chunks[0].blockType, 'reasoning')
    assert.equal(types[1], 'reasoning-delta')
    assert.equal(chunks[2].type, 'block-end')
    assert.equal(chunks[2].block.type, 'reasoning')
    assert.equal(chunks[3].blockType, 'text')
  } finally {
    await env.dispose()
  }
})

test('tool：豆包自执行工具 → 只留一行说明，绝不产出 tool-call 块，默认策略拒绝 Bash', async () => {
  const env = setup()
  try {
    const chunks = await collect(env.adapter, { sessionId: 's-tool', messages: [user('m1', 'TOOL')] })
    assert.ok(!chunks.some((c) => c.type === 'tool-call-delta'), '不得产出 tool-call-delta')
    for (const chunk of chunks) {
      if (chunk.type === 'block-end') assert.notEqual(chunk.block.type, 'tool-call')
      if (chunk.type === 'block-start') assert.notEqual(chunk.blockType, 'tool-call')
    }
    const text = chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
    assert.match(text, /【豆包工具】读取 hello\.txt（read）/)
    assert.deepEqual(chunks.at(-1).reason, { kind: 'stop' })

    const permission = env.readLog().find((row) => row.permission !== undefined)
    assert.ok(permission !== undefined, '应该发生过一次权限申请')
    assert.deepEqual(permission.permission, { outcome: { outcome: 'selected', optionId: 'reject_once' } })
  } finally {
    await env.dispose()
  }
})

test('tool：allow-all 策略放行 Bash；write 在 auto-read 下仍被拒', async () => {
  const env = setup({ permissionPolicy: 'allow-all' })
  try {
    const chunks = await collect(env.adapter, { sessionId: 's-allow', messages: [user('m1', 'TOOL')] })
    assert.deepEqual(chunks.at(-1).reason, { kind: 'stop' })
    assert.deepEqual(env.readLog().find((row) => row.permission !== undefined).permission, {
      outcome: { outcome: 'selected', optionId: 'allow_once' },
    })
  } finally {
    await env.dispose()
  }

  const env2 = setup({ permissionPolicy: 'auto-read' })
  try {
    await collect(env2.adapter, { sessionId: 's-write', messages: [user('m1', 'WRITE')] })
    assert.deepEqual(env2.readLog().find((row) => row.permission !== undefined).permission, {
      outcome: { outcome: 'selected', optionId: 'reject_once' },
    })
  } finally {
    await env2.dispose()
  }
})

test('空回复：报 EMPTY_RESPONSE，不静默成功', async () => {
  const env = setup()
  try {
    const chunks = await collect(env.adapter, { sessionId: 's-empty', messages: [user('m1', 'EMPTY')] })
    assert.equal(chunks.at(-1).type, 'finish')
    assert.equal(chunks.at(-1).reason.kind, 'error')
    assert.equal(chunks.at(-1).reason.failure.code, 'EMPTY_RESPONSE')
  } finally {
    await env.dispose()
  }
})

test('max_tokens：finish 是 max-tokens，已到的文本块照常闭合', async () => {
  const env = setup()
  try {
    const chunks = await collect(env.adapter, { sessionId: 's-max', messages: [user('m1', 'MAXTOK')] })
    assert.deepEqual(chunks.at(-1).reason, { kind: 'max-tokens' })
    assert.equal(chunks.at(-2).type, 'block-end')
  } finally {
    await env.dispose()
  }
})

test('取消：signal abort 后发 session/cancel，以 aborted 收尾', async () => {
  const env = setup()
  try {
    const controller = new AbortController()
    const chunks = []
    const iterator = env.adapter.stream({
      provider: PROVIDER,
      model: 'fake-model',
      sessionId: 's-abort',
      messages: [user('m1', 'SLOW')],
      signal: controller.signal,
    })
    setTimeout(() => controller.abort(), 150)
    for await (const chunk of iterator) {
      chunks.push(chunk)
      if (chunk.type === 'finish') break
    }
    assert.equal(chunks.at(-1).type, 'finish')
    assert.equal(chunks.at(-1).reason.kind, 'aborted')
  } finally {
    await env.dispose()
  }
})

test('续聊：同一 sessionId 第二轮只发新增的用户消息，复用同一个 ACP 会话', async () => {
  const env = setup()
  try {
    await collect(env.adapter, { sessionId: 's-cont', messages: [user('m1', 'TEXT first')] })
    await collect(env.adapter, { sessionId: 's-cont', messages: [user('m1', 'TEXT first'), user('m2', 'TEXT second')] })
    const rows = env.readLog()
    const sessionNew = rows.filter((row) => row.sessionNew !== undefined)
    const prompts = rows.filter((row) => row.sessionId !== undefined)
    assert.equal(sessionNew.length, 1, '第二轮不该新建会话')
    assert.equal(prompts.length, 2)
    assert.equal(prompts[1].sessionId, prompts[0].sessionId)
    assert.equal(prompts[1].text, 'TEXT second', '只发增量，别把历史再灌一遍')
  } finally {
    await env.dispose()
  }
})

test('历史被改写：前缀对不上就重开会话并重灌整段转录', async () => {
  const env = setup()
  try {
    await collect(env.adapter, { sessionId: 's-rewrite', messages: [user('m1', 'TEXT first')] })
    await collect(env.adapter, {
      sessionId: 's-rewrite',
      messages: [
        { id: 'sys-2', role: 'system', content: [{ type: 'text', text: '新的系统提示' }] },
        user('m9', 'TEXT after compaction'),
      ],
    })
    const rows = env.readLog()
    const sessionNew = rows.filter((row) => row.sessionNew !== undefined)
    assert.equal(sessionNew.length, 2, '前缀不匹配时应重开 ACP 会话')
    const last = rows.filter((row) => row.sessionId !== undefined).at(-1)
    assert.match(last.text, /【系统指令】/)
    assert.match(last.text, /TEXT after compaction/)
  } finally {
    await env.dispose()
  }
})

test('ACP 层错误：归一成 error finish，不抛裸异常', async () => {
  const env = setup()
  try {
    const chunks = await collect(env.adapter, { sessionId: 's-boom', messages: [user('m1', 'BOOM')] })
    assert.equal(chunks.at(-1).type, 'finish')
    assert.equal(chunks.at(-1).reason.kind, 'error')
    assert.equal(chunks.at(-1).reason.failure.code, 'PROVIDER_ERROR')
  } finally {
    await env.dispose()
  }
})

test('permissionResponse：桥开启时 MCP 来源单独放行，不受 reject 策略影响', () => {
  const params = {
    toolCall: { title: 'dsh / read', kind: 'other' },
    options: [{ optionId: 'allow-once', kind: 'allow_once' }, { optionId: 'reject-once', kind: 'reject_once' }],
  }
  const answer = permissionResponse(params, 'reject', { bridge: true })
  assert.equal(answer.outcome.outcome, 'selected')
  assert.equal(answer.outcome.optionId, 'allow-once')
  // 不开桥时仍然按 reject 走
  assert.equal(permissionResponse(params, 'reject').outcome.outcome, 'selected')
})

test('permissionResponse：按 kind 匹配选项，没有合适选项时报 cancelled', () => {
  const allow = permissionResponse(
    { toolCall: { kind: 'read' }, options: [{ optionId: 'allow_once', kind: 'allow_once' }, { optionId: 'reject_once', kind: 'reject_once' }] },
    'auto-read',
  )
  assert.deepEqual(allow, { outcome: { outcome: 'selected', optionId: 'allow_once' } })

  const missing = permissionResponse({ toolCall: { kind: 'execute' }, options: [{ optionId: 'allow_once', kind: 'allow_once' }] }, 'auto-read')
  assert.deepEqual(missing, { outcome: { outcome: 'cancelled' } })
})

test('provider 不匹配：明确报错而不是装作成功', async () => {
  const env = setup()
  try {
    const chunks = []
    for await (const chunk of env.adapter.stream({ provider: 'other', model: 'x', messages: [user('m1', 'TEXT')] })) chunks.push(chunk)
    assert.equal(chunks.at(-1).reason.kind, 'error')
    assert.equal(chunks.at(-1).reason.failure.code, 'UNKNOWN_PROVIDER')
  } finally {
    await env.dispose()
  }
})

test('工具说明去重：同标题的多个 toolCallId 只显示一行', async () => {
  const env = setup()
  try {
    const chunks = await collect(env.adapter, { sessionId: 's-dup', messages: [user('m1', 'DUPTOOL')] })
    const text = chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
    const hits = text.split('【豆包工具】').length - 1
    assert.equal(hits, 1, `同一条说明只应出现一次，实际 ${hits} 次`)
    assert.match(text, /继续处理任务中（read）/)
  } finally {
    await env.dispose()
  }
})

test('压缩后不重开会话：头部是摘要，尾部已知时只发新增', async () => {
  const env = setup()
  try {
    await collect(env.adapter, { sessionId: 's-compact', messages: [user('m1', 'TEXT first')] })
    await collect(env.adapter, {
      sessionId: 's-compact',
      messages: [
        { id: 'summary-1', role: 'system', content: [{ type: 'text', text: '（压缩摘要）此前做过一些事' }] },
        user('m1', 'TEXT first'),
        user('m2', 'TEXT after compaction'),
      ],
    })
    const rows = env.readLog()
    assert.equal(rows.filter((row) => row.sessionNew !== undefined).length, 1, '压缩不该重开会话')
    const last = rows.filter((row) => row.sessionId !== undefined).at(-1)
    assert.equal(last.text, 'TEXT after compaction', '只发新增，别把摘要和旧消息重灌')
  } finally {
    await env.dispose()
  }
})

/** 反向桥的桩：只提供 stream() 需要的四个入口，不真的起 HTTP。 */
function bridgeStub(name = 'dsh') {
  const calls = []
  return {
    calls,
    setStepTools(sessionId, tools) { calls.push(['setStepTools', sessionId, (tools ?? []).length]) },
    toolsFor() { return [{ name: 'read' }, { name: 'write' }] },
    async descriptor() {
      return { name, type: 'stdio', command: process.execPath, args: [], env: [] }
    },
    async close() {},
  }
}

test('isBridgeToolCall：三种 MCP 标题都认，内置工具的粗标题不认', () => {
  assert.equal(isBridgeToolCall('dsh / read'), true)
  assert.equal(isBridgeToolCall('mcp__dsh__read'), true)
  assert.equal(isBridgeToolCall('正在使用mcp__acp_8314b75621ac3973__read'), true, '真机形态：mcp__ 在句中')
  assert.equal(isBridgeToolCall('正在使用mcp__acp_8314b75621ac3973__write'), true)
  assert.equal(isBridgeToolCall('dsh/read'), true)
  assert.equal(isBridgeToolCall('继续处理任务中'), false)
  assert.equal(isBridgeToolCall('读取 hello.txt（read）'), false)
  assert.equal(isBridgeToolCall('其他服务器 / read'), false)
  assert.equal(isBridgeToolCall('其他服务器 / read', '其他服务器'), true, '服务器名应按实际声明的名字匹配')
  assert.equal(isBridgeToolCall(''), false)
})

test('桥开：MCP 工具调用只走卡片，聊天流里不再重复一行【豆包工具】', async () => {
  const bridge = bridgeStub()
  const env = setup({ permissionPolicy: 'reject' }, { bridge })
  try {
    const chunks = await collect(env.adapter, { sessionId: 's-mcp', messages: [user('m1', 'MCPREAD package.json')] })
    const text = chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
    assert.ok(!text.includes('【豆包工具】'), `桥来源的调用不该再打印文本行，实际：${text}`)
    assert.match(text, /bridge-read-done/)
    assert.deepEqual(chunks.at(-1).reason, { kind: 'stop' })

    // 桥来源的许可不受内置工具策略影响：reject 下仍应放行
    const permission = env.readLog().find((row) => row.permission !== undefined)
    assert.deepEqual(permission.permission, { outcome: { outcome: 'selected', optionId: 'allow_once' } })
    // 主回合的工具清单确实交给了桥
    assert.deepEqual(bridge.calls[0]?.slice(0, 1), ['setStepTools'])
  } finally {
    await env.dispose()
  }
})

test('桥开：豆包内置工具仍然保留一行说明（别把过滤做过头）', async () => {
  const bridge = bridgeStub()
  const env = setup({ permissionPolicy: 'reject' }, { bridge })
  try {
    const chunks = await collect(env.adapter, { sessionId: 's-mcp-builtin', messages: [user('m1', 'TOOL hello.txt')] })
    const text = chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
    assert.match(text, /【豆包工具】读取 hello\.txt（read）/)
  } finally {
    await env.dispose()
  }
})

test('图片消息：落盘成文件后用文本路径发送，绝不发 image 块', async () => {
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )
  let envDir
  const env = setup({}, { resolveImagePath: () => join(envDir, 'normalized.png') })
  envDir = env.dir
  writeFileSync(join(envDir, 'normalized.png'), PNG)
  try {
    const messages = [{
      id: 'm-img',
      role: 'user',
      content: [
        { type: 'text', text: '这张图里是什么颜色？' },
        {
          type: 'image',
          attachment: {
            attachmentId: 'sha256:' + 'b'.repeat(64),
            mediaType: 'image/png',
            bytes: PNG.length,
            width: 1,
            height: 1,
            name: 'shot.png',
          },
        },
      ],
    }]
    await collect(env.adapter, { sessionId: 's-img', messages })
    const row = env.readLog().find((r) => r.sessionId !== undefined)
    assert.ok(row, '应该有 session/prompt 记录')
    assert.match(row.text, /【用户上传的图片：shot\.png/, '图片应被改写成文本说明')
    assert.match(row.text, /已保存到 .*\.doubao-attachments\/image-[0-9a-f]{12}\.png/)
    assert.match(row.text, /请先用文件读取工具/)
    assert.match(row.text, /这张图里是什么颜色？/, '原问题不能丢')
    assert.ok(!JSON.stringify(row).includes('"type":"image"'), 'prompt 里不能出现 image 块')
  } finally {
    await env.dispose()
  }
})
