import assert from 'node:assert/strict'
import test from 'node:test'

import { imageHostPath } from '../src/index.js'

const ref = {
  attachment: { attachmentId: 'sha256:' + 'b'.repeat(64), mediaType: 'image/png', name: 'shot.png' },
}

const pathFor = (r) => `/tmp/${r.attachment.attachmentId}.png`

/**
 * 造一个 cordis 风格的上下文：服务只能通过 `get(name)` 取，
 * 直接读属性会抛 `cannot get property "..." without inject`（LESSONS #57 的真实行为）。
 */
function cordisLikeCtx(service) {
  const ctx = { get: (name) => (name === 'attachments' ? service : undefined) }
  Object.defineProperty(ctx, 'attachments', {
    get() {
      throw new Error('cannot get property "attachments" without inject')
    },
  })
  return ctx
}

test('走 ctx.get 取 attachments：拿到宿主路径', () => {
  const ctx = cordisLikeCtx({ imageHostPath: pathFor })
  assert.equal(imageHostPath(ctx, ref), pathFor(ref))
})

test('回归：直接读 ctx.attachments 会抛错，但不影响走 get 的那条路', () => {
  const ctx = cordisLikeCtx({ imageHostPath: pathFor })
  assert.throws(() => ctx.attachments, /without inject/)
  assert.equal(imageHostPath(ctx, ref), pathFor(ref))
})

test('没有 get 的上下文返回 undefined，不抛错', () => {
  assert.equal(imageHostPath({}, ref), undefined)
  assert.equal(imageHostPath(undefined, ref), undefined)
})

test('宿主没挂 attachments 服务时返回 undefined', () => {
  assert.equal(imageHostPath({ get: () => undefined }, ref), undefined)
  assert.equal(imageHostPath(cordisLikeCtx(undefined), ref), undefined)
})
