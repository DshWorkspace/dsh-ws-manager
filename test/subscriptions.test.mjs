import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { TypertGatewayService } from '@deepseek-ai/dsh-api-gateway'
import { TypertRegistry } from '@deepseek-ai/dsh-typert-registry'
import * as host from '../src/host.js'

test('分组仅对 owner 开放，Gateway 只推送已提交的快照，取消和卸载唤醒等待读取', { timeout: 5000 }, async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const peer = kind => ({ id: kind, ctx, principal: { kind }, signal: t.signal })
  // 即使 Gateway 通用策略允许，目录身份仍只对 owner 开放。
  ctx.provide('remoteAccess', { decide: () => ({ kind: 'allow' }) })
  ctx.provide('loader', { import: specifier => import(specifier) })
  let handler, tree
  ctx.provide('webServer', { register(route) { handler = route.handler; return () => { handler = undefined } } })
  const writing = Promise.withResolvers()
  const commit = Promise.withResolvers()
  t.after(() => commit.resolve())
  ctx.provide('storageDomain', { async open(spec) {
    tree = spec.global.initial
    return { global: {
      get: () => tree,
      async set(value) { writing.resolve(); await commit.promise; tree = value },
    }, close() {} }
  } })
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(TypertGatewayService)
  const plugin = ctx.plugin(host)
  await plugin
  const server = createServer((req, res) => handler(req, res, peer(req.headers.role)))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const url = 'http://127.0.0.1:' + server.address().port + '/api/workspace-groups'
  async function watch(kind, signal = t.signal) {
    const stream = await ctx.typertGateway.stream({ namespace: 'workspaceGroups', method: 'watch', args: {}, peer: peer(kind), signal })
    return stream[Symbol.asyncIterator]()
  }
  for (const method of ['GET', 'POST']) {
    assert.equal((await fetch(url, { method, headers: { role: 'guest' } })).status, 403)
  }
  await assert.rejects(async () => (await watch('guest')).next(), { code: 'remote-access/denied' })
  assert.equal(tree, undefined)

  const cancel = new AbortController()
  const first = await watch('owner', cancel.signal)
  assert.deepEqual((await first.next()).value, tree)
  const second = await watch('owner')
  assert.deepEqual((await second.next()).value, tree)
  const stopped = first.next()
  cancel.abort()
  await assert.rejects(stopped, { code: 'gateway/cancelled' })
  let received = false
  const next = second.next().then(item => { received = true; return item.value })
  const headers = { role: 'owner', 'Content-Type': 'application/json' }
  const save = (revision, action) => fetch(url, { method: 'POST', headers, body: JSON.stringify({ revision, action }) })
  const write = save(0, { type: 'expand', id: '', expanded: false })
  await writing.promise
  const snapshot = await fetch(url, { headers: { ...headers, Accept: 'text/event-stream' } })
  assert.equal(snapshot.headers.get('content-type'), 'application/json')
  assert.equal((await snapshot.json()).revision, 0)
  assert.equal(received, false)
  commit.resolve()
  assert.equal((await write).status, 200)
  assert.deepEqual(await next, { ...tree, revision: 1, looseExpanded: false, change: 'expand' })
  // Gateway 暂停拉取时，后续折叠快照也必须包含中间的结构修改。
  assert.equal((await save(1, { type: 'create', title: 'Group', parent: null })).status, 200)
  assert.equal((await save(2, { type: 'expand', id: '', expanded: true })).status, 200)
  const latest = (await second.next()).value
  assert.equal(latest.revision, 3)
  assert.equal(latest.nodes.at(-1).title, 'Group')
  assert.equal(latest.looseExpanded, true)
  const end = second.next()
  await plugin.dispose()
  assert.equal((await end).done, true)
})
