/**
 * 模型目录解析的回归用例：纯逻辑，`node --test`，无外部依赖。
 * 从旧项目 dsh-doubao-acp 移植，路径改为 dsh-doubao-link。
 *
 * @module dsh-doubao-link/test/catalog.test
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { parseModelLine, parseModelList, parseModelListJson, modelCatalog, AUTO_MODEL_ID, FALLBACK_MODELS } from '../src/doubao/catalog.mjs'

test('--json 输出：解析出 id / 名称 / 强度 / 默认标记', () => {
  const stdout = [
    '[cli-chat] {"level":"info","eventName":"cli_task_started"}',
    JSON.stringify({
      type: 'result',
      subtype: 'success',
      result: {
        type: 'model_list',
        models: [
          { id: '9', name: 'Auto', is_default: false, efforts: ['low', 'medium', 'high'], default_effort: 'medium' },
          { id: 'person-glm-5-4', name: 'GLM 5.4', is_default: true, efforts: ['low', 'high', 'max'], default_effort: 'high' },
        ],
      },
    }),
  ].join('\n')

  const rows = parseModelListJson(stdout)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].id, AUTO_MODEL_ID)
  assert.deepEqual(rows[0].efforts, ['low', 'medium', 'high'])
  assert.equal(rows[0].defaultEffort, 'medium')
  assert.equal(rows[0].effortDefault, undefined)
  assert.equal(rows[1].effortDefault, true, 'is_default 映射到 effortDefault')
  assert.equal(rows[1].defaultEffort, 'high')
})

test('--json：跳过日志行、容忍坏 JSON，只认带 result.models 的那行', () => {
  const stdout = [
    '[cli-chat] {"level":"info"}',
    '{ this is not json',
    '{"other":1}',
    JSON.stringify({ result: { models: [{ id: 'a', name: 'A', efforts: ['low'] }] } }),
  ].join('\n')
  const rows = parseModelListJson(stdout)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].id, 'a')
})

test('--json：空/无 models 时返回空数组（让调用方回落文本解析）', () => {
  assert.deepEqual(parseModelListJson(''), [])
  assert.deepEqual(parseModelListJson('{"result":{}}'), [])
  assert.deepEqual(parseModelListJson('{"result":{"models":[]}}'), [])
})

test('--json：重复 id 只保留第一个', () => {
  const stdout = JSON.stringify({
    result: { models: [
      { id: 'x', name: 'X1', efforts: [] },
      { id: 'x', name: 'X2', efforts: [] },
    ] },
  })
  const rows = parseModelListJson(stdout)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].name, 'X1')
})

test('文本格式：解析 id / 名称 / 强度 / (default)', () => {
  assert.deepEqual(parseModelLine('9  Auto  efforts: low, medium, high'), {
    id: '9', name: 'Auto', efforts: ['low', 'medium', 'high'],
  })
  assert.deepEqual(parseModelLine('person-x  Some Model  (default)  efforts: max'), {
    id: 'person-x', name: 'Some Model', efforts: ['max'], effortDefault: true,
  })
})

test('文本格式：没有 efforts 段、只有 id 的情况都不算错', () => {
  assert.deepEqual(parseModelLine('noeffort  Model Without'), {
    id: 'noeffort', name: 'Model Without', efforts: [],
  })
  assert.deepEqual(parseModelLine('bare-id'), { id: 'bare-id', name: 'bare-id', efforts: [] })
})

test('文本格式：空行返回 null（跳过，不塞垃圾项）', () => {
  for (const raw of ['', '   ', '\t']) assert.equal(parseModelLine(raw), null)
})

test('parseModelList：空输出得到空数组', () => {
  assert.deepEqual(parseModelList(''), [])
  assert.deepEqual(parseModelList('\n\n'), [])
})

test('兜底清单非空且第一项是 Auto —— CLI 挂了下拉框也不能空白', () => {
  assert.ok(FALLBACK_MODELS.length > 0)
  assert.equal(FALLBACK_MODELS[0].id, AUTO_MODEL_ID)
  for (const row of FALLBACK_MODELS) {
    assert.equal(typeof row.id, 'string')
    assert.ok(row.id !== '')
    assert.equal(typeof row.name, 'string')
    assert.ok(Array.isArray(row.efforts))
    if (row.efforts.length > 0) {
      assert.ok(row.efforts.includes(row.defaultEffort), `兜底项 ${row.id} 应带合法 defaultEffort`)
    }
  }
})

/**
 * 假 CLI：`model list --json` 输出带独有 id 的合法结果，其余子命令给文本格式。
 * 用独有 id 是为了证明「真跑了这个假 CLI」，而不是碰巧命中了机器上真的豆包。
 */
const FAKE_CLI = `#!/bin/sh
if [ "$1" = "model" ] && [ "$2" = "list" ] && [ "$3" = "--json" ]; then
  printf '%s\\n' '{"type":"result","subtype":"success","result":{"type":"model_list","models":[{"id":"fake-model-xyz","name":"Fake Model","is_default":false,"efforts":["low","high"],"default_effort":"high"}]}}'
  exit 0
fi
printf '%s\\n' 'fake-model-xyz  Fake Model  efforts: low, high'
exit 0
`

test('modelCatalog 带 extraPathDirs 时，在清洗过的 PATH 下也能读到 CLI', () => {
  // 实测背景：宿主环境里 PATH 只剩 /usr/bin:/bin 时 modelCatalog('doubao') 一律
  // source=fallback；假 CLI 只存在于临时目录，因此 source=cli 就等于证明了
  // extraPathDirs 真的被拼进了 PATH。
  const dir = mkdtempSync(join(tmpdir(), 'doubao-models-path-'))
  try {
    const cli = join(dir, 'doubao')
    writeFileSync(cli, FAKE_CLI, 'utf8')
    chmodSync(cli, 0o755)

    const modelsUrl = new URL('../src/doubao/catalog.mjs', import.meta.url).pathname
    const runner = join(dir, 'run.mjs')
    writeFileSync(
      runner,
      [
        `import { modelCatalog } from ${JSON.stringify(modelsUrl)}`,
        "const { source, models } = await modelCatalog('doubao', { extraPathDirs: [process.env.FAKE_BIN_DIR] })",
        "process.stdout.write(JSON.stringify({ source, ids: models.map(m => m.id) }))",
        '',
      ].join('\n'),
      'utf8',
    )

    const result = spawnSync(process.execPath, [runner], {
      encoding: 'utf8',
      timeout: 20_000,
      // 子进程只给系统 PATH，模拟宿主清洗过的环境。
      env: { ...process.env, PATH: '/usr/bin:/bin', FAKE_BIN_DIR: dir },
    })

    assert.equal(result.status, 0, `子进程失败：${result.stderr}`)
    const parsed = JSON.parse(result.stdout)
    assert.equal(parsed.source, 'cli', `仍是兜底清单：${result.stdout}`)
    assert.deepEqual(parsed.ids, ['fake-model-xyz'], `没跑假 CLI：${result.stdout}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('modelCatalog：命令不存在/未登录/超时只跑一次并返回可读原因（不再二次 20s 超时）', async () => {
  // 1) ENOENT
  const missing = await modelCatalog('/nonexistent/doubao-not-here')
  assert.equal(missing.source, 'fallback')
  assert.match(String(missing.error), /未找到命令/)

  const dir = mkdtempSync(join(tmpdir(), 'doubao-models-err-'))
  try {
    // 2) 未登录：应直接返回 auth 提示，不再重试纯文本
    const authCountFile = join(dir, 'auth.count')
    const authCli = join(dir, 'doubao-auth')
    writeFileSync(
      authCli,
      `#!/bin/sh\necho x >> ${JSON.stringify(authCountFile)}\necho "Error: not logged in" >&2\nexit 1\n`,
      'utf8',
    )
    chmodSync(authCli, 0o755)
    const authRes = await modelCatalog(authCli)
    assert.equal(authRes.source, 'fallback')
    assert.match(String(authRes.error), /未登录/)
    assert.equal(readFileSync(authCountFile, 'utf8').trim().split('\n').length, 1, '未登录不应重试纯文本')

    // 3) 超时：只跑一次，不再白等第二轮超时
    const slowCountFile = join(dir, 'slow.count')
    const slowCli = join(dir, 'doubao-slow')
    writeFileSync(
      slowCli,
      `#!/bin/sh\necho x >> ${JSON.stringify(slowCountFile)}\nsleep 5\n`,
      'utf8',
    )
    chmodSync(slowCli, 0o755)
    const slowRes = await modelCatalog(slowCli, { timeoutMs: 150 })
    assert.equal(slowRes.source, 'fallback')
    assert.match(String(slowRes.error), /超时/)
    assert.equal(readFileSync(slowCountFile, 'utf8').trim().split('\n').length, 1, '超时不应重试纯文本')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('modelCatalog：旧版 CLI 不支持 --json 时退回纯文本并补齐 defaultEffort', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'doubao-models-legacy-'))
  try {
    const legacyCli = join(dir, 'doubao-legacy')
    writeFileSync(
      legacyCli,
      [
        '#!/bin/sh',
        'if [ "$3" = "--json" ]; then',
        '  echo "invalid_arguments: unknown option --json" >&2',
        '  exit 2',
        'fi',
        'printf "%s\\n" "9  Auto  efforts: low, medium, high"',
        'printf "%s\\n" "person-glm-5-4  GLM 5.4  efforts: low, high, max"',
        'exit 0',
        '',
      ].join('\n'),
      'utf8',
    )
    chmodSync(legacyCli, 0o755)

    const res = await modelCatalog(legacyCli)
    assert.equal(res.source, 'cli')
    assert.equal(res.models.length, 2)
    assert.equal(res.models[0].defaultEffort, 'medium')
    assert.equal(res.models[1].defaultEffort, 'high')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
