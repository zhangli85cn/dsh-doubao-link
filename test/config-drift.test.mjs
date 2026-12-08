/**
 * 配置对齐守卫：`cordis.patch.yml` 是显式注入的，会覆盖 `Config` 里的 schema 默认值。
 *
 * 2026-12-08 就踩过一次：schema 与文档都写了 45000，patch 里还留着 20000，
 * 于是「读目录超时必须 >25 秒冷启动空转」这条修复在真机上根本没生效，
 * 而文档、单元测试、日志全都看不出问题。
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { Config } from '../src/index.js'

const PATCH = new URL('../cordis.patch.yml', import.meta.url)

/** 从 patch 的 `!!js "Number(process.env.X ?? 20000)"` 这类表达式里取兜底值。 */
function patchFallback(envName) {
  const text = readFileSync(PATCH, 'utf8')
  const pattern = new RegExp(`process\\.env\\.${envName} \\?\\? (\\d+)`)
  const match = text.match(pattern)
  assert.ok(match, `cordis.patch.yml 里找不到 ${envName} 的兜底值`)
  return Number(match[1])
}

test('patch 注入的目录超时与 schema 默认一致（否则会静默覆盖掉 45 秒）', () => {
  const schemaDefault = Config.dict.catalogTimeoutMs.meta.default
  assert.equal(schemaDefault, 45_000)
  assert.equal(patchFallback('DSH_DOUBAO_LINK_CATALOG_TIMEOUT_MS'), schemaDefault)
})

test('patch 的目录超时足以盖过冷启动的 25 秒空转', () => {
  assert.ok(patchFallback('DSH_DOUBAO_LINK_CATALOG_TIMEOUT_MS') > 25_000)
})
