/**
 * 反向 MCP 桥的端到端协议测试：
 * 1. 宿主 HTTP 服务的鉴权、白名单、工具清单；
 * 2. 真起一个 stdio 桥进程，走 initialize → tools/list → tools/call，
 *    验证 MCP 报文能把调用送回宿主并拿回结果。
 * 不依赖豆包，也不依赖真实 DSH：执行器是注入的假函数。
 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import test from 'node:test'

import { DoubaoMcpBridge, BRIDGE_SERVER_PATH } from '../src/doubao/bridge.mjs'

/** 启动桥 + 一个假执行器，返回 url/token/调用记录。 */
async function startBridge(options = {}) {
  const calls = []
  const bridge = new DoubaoMcpBridge({
    allowlist: options.allowlist ?? ['read', 'grep', 'glob', 'bash'],
    executeTool: async (sessionId, name, args) => {
      calls.push({ sessionId, name, args })
      if (name === 'read') {
        return { isError: false, content: [{ type: 'text', text: `content-of-${args.path}` }] }
      }
      if (name === 'bash') {
        return { isError: false, content: [{ type: 'text', text: 'bash-ok' }] }
      }
      return { isError: true, content: [{ type: 'text', text: 'no such tool' }] }
    },
    log: () => {},
  })
  const { url, token } = await bridge.start()
  return { bridge, url, token, calls }
}

/** 一次带鉴权的 JSON 请求。 */
async function postJson(url, token, path, body, session = '') {
  const res = await fetch(url + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(session === '' ? {} : { 'X-DSH-Session': session }),
    },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json() }
}

test('HTTP：未带 token 拒绝，带了才返回本步骤白名单工具', async () => {
  const { bridge, url, token } = await startBridge()
  try {
    bridge.setStepTools('s1', [
      { name: 'read', description: '读文件', parameters: { type: 'object', properties: { path: { type: 'string' } } } },
      { name: 'write', description: '写文件', parameters: { type: 'object' } },
    ])
    const denied = await postJson(url, 'wrong', '/tools', {})
    assert.equal(denied.status, 401)

    const ok = await postJson(url, token, '/tools', {}, 's1')
    assert.equal(ok.status, 200)
    assert.deepEqual(ok.body.tools.map(tool => tool.name), ['read'])
    assert.equal(ok.body.tools[0].inputSchema.type, 'object')
  } finally {
    await bridge.close()
  }
})

test('HTTP /call：白名单外与步骤外都拒绝，正常调用把内容带回', async () => {
  const { bridge, url, token, calls } = await startBridge({ allowlist: ['read'] })
  try {
    bridge.setStepTools('s1', [{ name: 'read', parameters: {} }, { name: 'write', parameters: {} }])
    const notAllowed = await postJson(url, token, '/call', { name: 'write', arguments: {} }, 's1')
    assert.equal(notAllowed.status, 403)

    const notThisStep = await postJson(url, token, '/call', { name: 'read', arguments: {} }, 's2')
    assert.equal(notThisStep.status, 403)

    const ok = await postJson(url, token, '/call', { name: 'read', arguments: { path: 'a.txt' } }, 's1')
    assert.equal(ok.status, 200)
    assert.equal(ok.body.ok, true)
    assert.equal(ok.body.content[0].text, 'content-of-a.txt')
    assert.equal(calls[0].sessionId, 's1')
  } finally {
    await bridge.close()
  }
})

test('stdio 桥进程：initialize → tools/list → tools/call 全链路', async () => {
  const { bridge, url, token, calls } = await startBridge()
  bridge.setStepTools('s1', [
    { name: 'read', description: '读文件', parameters: { type: 'object', properties: { path: { type: 'string' } } } },
  ])
  const child = spawn(process.execPath, [BRIDGE_SERVER_PATH], {
    env: {
      ...process.env,
      DSH_DOUBAO_MCP_URL: url,
      DSH_DOUBAO_MCP_TOKEN: token,
      DSH_DOUBAO_MCP_SESSION: 's1',
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const rl = createInterface({ input: child.stdout })
  const waiters = new Map()
  rl.on('line', (line) => {
    const message = JSON.parse(line)
    const waiter = waiters.get(message.id)
    if (waiter !== undefined) {
      waiters.delete(message.id)
      waiter(message)
    }
  })
  const rpc = (id, method, params) => new Promise((resolve) => {
    waiters.set(id, resolve)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })

  try {
    const init = await rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {} })
    assert.equal(init.result.serverInfo.name, 'dsh-tools')

    const list = await rpc(2, 'tools/list', {})
    assert.deepEqual(list.result.tools.map(tool => tool.name), ['read'])

    const call = await rpc(3, 'tools/call', { name: 'read', arguments: { path: 'x.md' } })
    assert.equal(call.result.isError, false)
    assert.equal(call.result.content[0].text, 'content-of-x.md')
    assert.equal(calls.length, 1)
  } finally {
    child.kill('SIGTERM')
    await bridge.close()
  }
})
