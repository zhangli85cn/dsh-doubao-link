import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { DoubaoSessionPool } from '../src/doubao/pool.mjs'

const FIXTURE = fileURLToPath(new URL('./fixtures/fake-acp.mjs', import.meta.url))

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'doubao-pool-'))
  const logPath = join(dir, 'prompts.jsonl')
  writeFileSync(logPath, '')
  const logs = []
  const pool = new DoubaoSessionPool({
    command: process.execPath,
    args: [FIXTURE, logPath],
    // 0 = 关掉清扫定时器，测试里不跑后台回收
    idleTimeoutMs: 0,
    maxSessions: 4,
    log: (line) => logs.push(line),
  })
  return {
    dir,
    logs,
    pool,
    readLog: () => readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)),
    async dispose() {
      await pool.disposeAll()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

test('预热：先 warm 再 acquire，复用同一条通道，只开一次会话', async () => {
  const env = setup()
  try {
    await env.pool.warm({ cwd: env.dir, model: 'm-1', effort: 'high' })
    assert.ok(env.logs.some((line) => line.includes('已预热通道')), `应打印预热日志：${env.logs.join(' | ')}`)

    const entry = await env.pool.acquire({ key: 'k1', cwd: env.dir, model: 'm-1', effort: 'high' })
    assert.ok(entry.acpSessionId !== '')
    const sessions = env.readLog().filter((row) => row.sessionNew !== undefined)
    assert.equal(sessions.length, 1, '预热后的 acquire 应复用通道，只调一次 session/new')
    assert.equal(env.pool.size, 1)
  } finally {
    await env.dispose()
  }
})

test('预热不匹配：模型或档位不同就走正常新建，不报错', async () => {
  const env = setup()
  try {
    await env.pool.warm({ cwd: env.dir, model: 'm-1', effort: 'high' })
    const entry = await env.pool.acquire({ key: 'k2', cwd: env.dir, model: 'm-2', effort: 'low' })
    assert.ok(entry.acpSessionId !== '')
    assert.equal(env.readLog().filter((row) => row.sessionNew !== undefined).length, 1)
  } finally {
    await env.dispose()
  }
})

test('重复 warm 同一模型不叠进程', async () => {
  const env = setup()
  try {
    await env.pool.warm({ cwd: env.dir, model: 'm-1', effort: '' })
    await env.pool.warm({ cwd: env.dir, model: 'm-1', effort: '' })
    assert.equal(env.logs.filter((line) => line.includes('已预热通道')).length, 1, '第二次应是空操作')
  } finally {
    await env.dispose()
  }
})

test('预热进行中就 acquire：等预热，不另起第二条', async () => {
  const env = setup()
  try {
    const warming = env.pool.warm({ cwd: env.dir, model: 'm-1', effort: 'high' })
    const entry = await env.pool.acquire({ key: 'k3', cwd: env.dir, model: 'm-1', effort: 'high' })
    await warming
    assert.ok(entry.acpSessionId !== '')
    assert.equal(env.readLog().filter((row) => row.sessionNew !== undefined).length, 1)
    assert.equal(env.logs.filter((line) => line.includes('已预热通道')).length, 1, '只应预热一次，没有重复进程')
  } finally {
    await env.dispose()
  }
})
