import assert from 'node:assert/strict'
import test from 'node:test'
import { previewToolResult, toolCardArguments } from '../src/index.js'

test('toolCardArguments：write 只留 file_path，不把 content 写进会话', () => {
  const raw = JSON.stringify({ file_path: '/tmp/a.txt', content: 'A'.repeat(5000) })
  assert.equal(toolCardArguments('write', raw), '{"file_path":"/tmp/a.txt"}')
})

test('toolCardArguments：bash 留 command，read 留 file_path', () => {
  assert.equal(toolCardArguments('bash', '{"command":"ls -la","timeout":1}'), '{"command":"ls -la"}')
  assert.equal(toolCardArguments('read', '{"file_path":"/tmp/b.txt"}'), '{"file_path":"/tmp/b.txt"}')
})

test('previewToolResult：取 text 块并截到 800 字', () => {
  assert.equal(previewToolResult({ content: [{ type: 'text', text: 'hello' }] }), 'hello')
  assert.equal(previewToolResult({ value: { ok: true } }), '{"ok":true}')
  assert.equal(previewToolResult({ content: [{ type: 'text', text: 'x'.repeat(900) }] }).length, 800)
})
