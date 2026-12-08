/**
 * DoubaoAdapter 骨架的契约测试：用注入的假目录，不依赖真实 CLI。
 * 覆盖：providerInfo / listModels（含缓存）/ resolveModel / stream 的 NOT_IMPLEMENTED；
 * 目录兜底的短缓存、日志、超时默认值，以及「一次选择器只读一次 CLI」。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DoubaoAdapter, PROVIDER, PROVIDER_NAME } from '../src/adapter.js'

const FAKE_ROWS = [
  { id: '9', name: 'Auto', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
  { id: 'person-glm-5-4', name: 'GLM 5.4', efforts: ['low', 'high', 'max'], effortDefault: true, defaultEffort: 'high' },
]

function makeAdapter() {
  let calls = 0
  const adapter = new DoubaoAdapter({
    getConfig: () => ({ command: '/nonexistent/fake-doubao', catalogTimeoutMs: 1000, warmStart: false }),
    readCatalog: async () => { calls += 1; return { models: FAKE_ROWS, source: 'cli' } },
  })
  return { adapter, getCalls: () => calls }
}

/** 用可控的假时钟替换 Date.now，测缓存 TTL 时不真等 30 秒。 */
function withFakeClock(start) {
  const real = Date.now
  let now = start
  Date.now = () => now
  return {
    advance: (ms) => { now += ms },
    restore: () => { Date.now = real },
  }
}

test('providerInfo 返回注册的 provider 名', () => {
  const { adapter } = makeAdapter()
  assert.deepEqual(adapter.providerInfo(PROVIDER), { id: PROVIDER, name: PROVIDER_NAME })
  assert.throws(() => adapter.providerInfo('other'), /unknown provider/)
})

test('listModels 从目录解析 id/name 并带默认标记，且复用缓存', async () => {
  const { adapter, getCalls } = makeAdapter()
  const models = await adapter.listModels(PROVIDER)
  assert.equal(models.length, 2)
  assert.equal(models[0].id, '9')
  assert.equal(models[0].name, 'Auto')
  assert.equal(models[0].provider, PROVIDER)
  assert.match(models[1].description, /default/)
  await adapter.listModels(PROVIDER)
  assert.equal(getCalls(), 1, '5 分钟内的第二次 listModels 应命中缓存')
})

test('resolveModel 返回精确模型的 efforts 与 defaultEffort', async () => {
  const { adapter } = makeAdapter()
  const info = await adapter.resolveModel(PROVIDER, 'person-glm-5-4')
  assert.equal(info.id, 'person-glm-5-4')
  assert.equal(info.name, 'GLM 5.4')
  assert.deepEqual(info.reasoning.efforts.map(e => e.id), ['low', 'high', 'max'])
  assert.equal(info.reasoning.defaultEffort, 'high')
  assert.deepEqual(info.inputModalities, ['text', 'image'], '声明 image 才能让指令框允许附件；实际靠落盘 + Read 实现')
  assert.equal(info.context, undefined, '没配置 contextWindow 就不声明，避免编数字')
})

test('resolveModel 按配置声明 contextWindow', async () => {
  const adapter = new DoubaoAdapter({
    getConfig: () => ({ contextWindow: 200000, warmStart: false }),
    readCatalog: async () => ({ models: FAKE_ROWS, source: 'cli' }),
  })
  const info = await adapter.resolveModel(PROVIDER, '9')
  assert.deepEqual(info.context, { contextWindow: 200000 })
})

test('resolveModel 复用 listModels 的目录缓存，不再逐模型起 CLI', async () => {
  const { adapter, getCalls } = makeAdapter()
  await adapter.listModels(PROVIDER)
  await adapter.resolveModel(PROVIDER, '9')
  await adapter.resolveModel(PROVIDER, 'person-glm-5-4')
  assert.equal(getCalls(), 1, '一次选择器不该为每个模型各跑一次 doubao model list')
})

test('缓存里没有的模型会强制重读一次目录', async () => {
  const rows = [...FAKE_ROWS]
  let calls = 0
  const adapter = new DoubaoAdapter({
    getConfig: () => ({ warmStart: false }),
    readCatalog: async () => {
      calls += 1
      return { models: calls === 1 ? rows : [...rows, { id: 'person-kimi-k3-1-pro-261111', name: 'Kimi K3.1 Pro', efforts: ['low'] }], source: 'cli' }
    },
  })
  await adapter.listModels(PROVIDER)
  const info = await adapter.resolveModel(PROVIDER, 'person-kimi-k3-1-pro-261111')
  assert.equal(info.name, 'Kimi K3.1 Pro')
  assert.equal(calls, 2)
})

test('兜底清单只缓存 30 秒，过期后重新读 CLI', async () => {
  let calls = 0
  const adapter = new DoubaoAdapter({
    getConfig: () => ({ warmStart: false }),
    readCatalog: async () => {
      calls += 1
      return calls === 1
        ? { models: FAKE_ROWS, source: 'fallback', error: '执行 doubao model list 超时（45s）' }
        : { models: [...FAKE_ROWS, { id: 'person-mimo-v2-6-flash', name: 'MiMo V2.6 Flash', efforts: ['low'] }], source: 'cli' }
    },
    log: () => {},
  })
  const clock = withFakeClock(1_000_000)
  try {
    const first = await adapter.listModels(PROVIDER)
    assert.equal(first.length, 2)
    await adapter.listModels(PROVIDER)
    assert.equal(calls, 1, '30 秒内的连续打开应命中兜底短缓存')
    clock.advance(31_000)
    const later = await adapter.listModels(PROVIDER)
    assert.equal(calls, 2, '兜底缓存过期后必须重试 CLI，而不是钉住 5 分钟')
    assert.equal(later.length, 3)
  } finally {
    clock.restore()
  }
})

test('落兜底时打一行 [catalog] 日志，带上失败原因', async () => {
  const logs = []
  const adapter = new DoubaoAdapter({
    getConfig: () => ({ warmStart: false }),
    readCatalog: async () => ({ models: FAKE_ROWS, source: 'fallback', error: '执行 doubao model list 超时（45s）' }),
    log: line => logs.push(line),
  })
  await adapter.listModels(PROVIDER)
  assert.equal(logs.length, 1, '一次目录读取只记一次，不随每个模型重复刷屏')
  assert.match(logs[0], /^\[catalog\] 回落静态清单/)
  assert.match(logs[0], /超时/)
})

test('未显式配置时目录超时默认 45 秒（给崩溃监控注册的 25 秒留余量）', async () => {
  let seen
  const adapter = new DoubaoAdapter({
    getConfig: () => ({ warmStart: false }),
    readCatalog: async (cfg) => { seen = cfg; return { models: FAKE_ROWS, source: 'cli' } },
  })
  await adapter.listModels(PROVIDER)
  assert.equal(seen.catalogTimeoutMs, 45_000)
})

test('stream 遇到空 messages 立即报 EMPTY_REQUEST，不去起进程', async () => {
  const { adapter } = makeAdapter()
  const chunks = []
  for await (const chunk of adapter.stream({ provider: PROVIDER, model: '9', messages: [] })) chunks.push(chunk)
  assert.equal(chunks.length, 1)
  assert.equal(chunks[0].type, 'finish')
  assert.equal(chunks[0].reason.kind, 'error')
  assert.equal(chunks[0].reason.failure.code, 'EMPTY_REQUEST')
})

test('clientInfo 形状满足豆包握手（name/version 都是字符串）', () => {
  const info = DoubaoAdapter.clientInfo()
  assert.equal(typeof info.name, 'string')
  assert.ok(info.name.trim() !== '')
  assert.equal(typeof info.version, 'string')
})

test('registerAdapter 需要的整套方法都在（少一个就整条 provider 不挂载）', async () => {
  const { adapter } = makeAdapter()
  // 实测教训：宿主在 registerAdapter 里就调 providerRetryPolicy，
  // 缺了会 TypeError，且整条路由不激活（不是「可选」）。
  for (const name of ['providerInfo', 'providerRetryPolicy', 'imageRequestPricing', 'imageRequestTarget', 'listModels', 'resolveModel', 'prepareCall', 'stream']) {
    assert.equal(typeof adapter[name], 'function', `${name} 必须是函数`)
  }
  assert.equal(adapter.providerRetryPolicy(PROVIDER), undefined, '交回默认重试策略')
  assert.equal(adapter.imageRequestPricing(PROVIDER, '9'), undefined, '不编图片单价')
  assert.deepEqual(
    adapter.imageRequestTarget(PROVIDER, '9', { width: 10, height: 20, bytes: 30 }),
    { width: 10, height: 20, maxBytes: 30 },
  )
  const prepared = await adapter.prepareCall(PROVIDER, '9')
  assert.equal(prepared.model.id, '9')
  assert.equal(typeof prepared.stream, 'function')
})
