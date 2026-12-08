/**
 * 客户端用量行的纯函数单测。
 *
 * 直接把 `client/client.js` 塞进 vm，用假的 `window.__ModuleLoader__.load` 接住
 * factory，再拿 `exports.__test`。这样不用真起浏览器，也不用给 client 加构建链。
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'client', 'client.js'), 'utf8')

/** 执行 client.js，返回它导出的模块对象。 */
function loadClient() {
  let captured
  const window = {
    __ModuleLoader__: {
      load({ id, factory }) {
        assert.equal(id, 'dsh-doubao-link')
        captured = factory((name) => {
          if (name !== 'react') throw new Error(`unexpected require: ${name}`)
          return {
            createElement: () => null,
            useMemo: (fn) => fn(),
          }
        })
      },
    },
  }
  vm.runInNewContext(source, { window, console, Symbol, Number, Math, Date })
  assert.ok(captured, 'client.js 必须调用 window.__ModuleLoader__.load')
  return captured
}

const client = loadClient()
const { estimateTokens, summarize, formatTokens, formatDuration, readConfig, toolCardModel, toolCardDefinition } = client.__test

test('模块形状：导出 apply / inject，不再是空实现', () => {
  assert.equal(typeof client.apply, 'function')
  assert.deepEqual([...client.inject], ['slots', 'uiConversation'])
})

test('estimateTokens：中文按 1 字≈1 token，英文按 4 字符≈1 token', () => {
  assert.equal(estimateTokens('你好世界'), 4)
  assert.equal(estimateTokens('abcd'), 1)
  assert.equal(estimateTokens('abcde'), 1)
  assert.equal(estimateTokens('abcdefgh'), 2)
  assert.equal(estimateTokens('你好abcd'), 3)
  assert.equal(estimateTokens(''), 0)
  assert.equal(estimateTokens(null), 0)
})

test('summarize：只统计最后一条 assistant 轮次的 text / reasoning / tool-call', () => {
  const nodes = [
    { kind: 'user', seq: 1, content: [] },
    { kind: 'assistant', turn: 1, blocks: [{ kind: 'text', text: '很早的一轮' }] },
    {
      kind: 'assistant',
      turn: 2,
      blocks: [
        { kind: 'reasoning', text: '想想' },
        { kind: 'text', text: '你好世界' },
        { kind: 'tool-call', callId: 'c1', name: 'bash', argsRaw: 'echo hi' },
        { kind: 'image', attachment: { id: 'a' } },
      ],
    },
  ]
  const pressure = { projectedTokens: 1234 }
  const timings = new Map([[2, { startTime: 1000, endTime: 13_400 }]])
  const stat = summarize(nodes, pressure, timings, 20_000)
  assert.equal(stat.turn, 2)
  assert.equal(stat.outputChars, 2 + 4 + 7)
  // 中文 6 字 = 6，英文 7 字符 ≈ 2 → 8
  assert.equal(stat.outputTokens, 8)
  assert.equal(stat.contextTokens, 1234)
  assert.equal(stat.elapsedMs, 12_400)
  assert.equal(stat.totalTokens, 1242)
})

test('summarize：运行中的回合用 now 算耗时；没有 assistant 时返回 null', () => {
  const nodes = [{ kind: 'assistant', turn: 5, blocks: [] }]
  const running = summarize(nodes, undefined, new Map([[5, { startTime: 1000 }]]), 5000)
  assert.equal(running.elapsedMs, 4000)
  assert.equal(running.contextTokens, null)
  assert.equal(summarize([{ kind: 'user', seq: 1 }], undefined, undefined, 0), null)
})

test('formatTokens / formatDuration', () => {
  assert.equal(formatTokens(999), '999')
  assert.equal(formatTokens(1200), '1.2k')
  assert.equal(formatTokens(12_400), '12k')
  assert.equal(formatTokens(-1), '—')
  assert.equal(formatDuration(1234), '1.2s')
  assert.equal(formatDuration(130_000), '2m10s')
  assert.equal(formatDuration(null), '—')
})

test('readConfig：缺服务时回落默认值，有快照时读 showUsagePill / creditPerKToken', () => {
  const fallback = readConfig(undefined)
  assert.equal(fallback.showUsagePill, true)
  assert.equal(fallback.creditPerKToken, 0)
  const scope = {
    get(name) {
      if (name !== 'configForms') return undefined
      return {
        get(id) {
          if (id !== 'dsh-doubao-link') return undefined
          return { getSnapshot: () => ({ status: 'ready', value: { showUsagePill: false, creditPerKToken: 1.5 } }) }
        },
      }
    },
  }
  const live = readConfig(scope)
  assert.equal(live.showUsagePill, false)
  assert.equal(live.creditPerKToken, 1.5)
})

test('apply：向 conversation.composer.dock 注册 doubao-usage，id/order 固定', () => {
  const registrations = []
  const injections = []
  const cardDefinitions = []
  const scope = {
    uiConversation: { events: { register(definition) { cardDefinitions.push(definition); return () => {} } } },
    effect(fn) { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
    slots: {
      inject(key, cb) { injections.push(key); return cb() },
      register(options, component) { registrations.push({ options, component }); return () => {} },
    },
    get() { return undefined },
  }
  const ctx = {
    inject(services, cb) {
      assert.ok([...services].includes('slots') || [...services].includes('uiConversation'))
      return cb(scope)
    },
  }
  client.apply(ctx)
  assert.deepEqual(injections, ['conversation.composer.dock'])
  assert.equal(registrations.length, 1)
  const { options, component } = registrations[0]
  assert.equal(options.name, 'conversation.composer.dock')
  assert.equal(options.id, 'doubao-usage')
  assert.equal(options.order, 2)
  assert.equal(typeof component, 'function')
  assert.equal(typeof options.inject, 'function')
  assert.equal(options.inject().__scope, scope)
  assert.equal(cardDefinitions.length, 1)
  assert.equal(cardDefinitions[0].kind, 'doubao-tool')
  assert.equal(cardDefinitions[0].target, 'chat')
})

test('toolCardModel：read 卡片标题、路径与完成态', () => {
  const model = toolCardModel({
    name: 'read',
    arguments: JSON.stringify({ file_path: '/tmp/a.txt' }),
    status: 'done',
    output: 'hello',
    durationMs: 12,
  })
  assert.equal(model.title, '读取文件')
  assert.equal(model.detail, '/tmp/a.txt')
  assert.equal(model.statusText, '完成')
  assert.equal(model.output, 'hello')
})

test('toolCardModel：write/edit/bash 的标题与命令摘要', () => {
  assert.equal(toolCardModel({ name: 'write', arguments: '{"file_path":"/tmp/b.txt"}' }).title, '写入文件')
  assert.equal(toolCardModel({ name: 'edit', arguments: '{"file_path":"/tmp/c.txt"}' }).title, '编辑文件')
  const bash = toolCardModel({ name: 'bash', arguments: '{"command":"ls -la"}', status: 'error' })
  assert.equal(bash.title, '执行命令')
  assert.equal(bash.detail, 'ls -la')
  assert.equal(bash.statusText, '失败')
})

test('toolCardDefinition：两条 plugin 记录按 id 合并成一个节点', () => {
  const call = { type: 'plugin:dsh-doubao-link/tool-call', seq: 10, data: { id: 'c1', name: 'write', arguments: '{"file_path":"/tmp/a.txt"}', turn: 1, step: 1 } }
  const result = { type: 'plugin:dsh-doubao-link/tool-result', seq: 11, data: { id: 'c1', name: 'write', isError: false, output: 'ok', durationMs: 7 } }
  const startMatch = toolCardDefinition.match(call)
  assert.equal(startMatch.id, 'c1')
  assert.equal(startMatch.role, 'start')
  const updateMatch = toolCardDefinition.match(result)
  assert.equal(updateMatch.id, 'c1')
  assert.equal(updateMatch.role, 'update')
  const state = toolCardDefinition.start({}, { event: call })
  const updated = toolCardDefinition.update({ state }, { event: result })
  assert.equal(updated.status, 'done')
  assert.equal(updated.output, 'ok')
  const node = toolCardDefinition.buildViewNode({ key: 'c1', id: 'c1', state: updated })
  assert.equal(node.kind, 'doubao-tool')
  assert.equal(node.target, 'chat')
  assert.equal(node.location.kind, 'step')
  assert.equal(node.location.turn, 1)
  assert.equal(node.location.step, 1)
  assert.equal(node.data.durationMs, 7)
})
