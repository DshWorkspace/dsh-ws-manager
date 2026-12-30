import assert from 'node:assert/strict'

/** 六页共用一个浏览器连接池。除故意断开的页面外，直接观察浏览器实际发出的请求和 Gateway 帧。 */
export async function testSubscriptions(page, url, errors) {
  const context = page.context()
  const subscriptions = []
  context.on('request', request => {
    if (request.url().endsWith('/api/workspace-groups') && request.headers().accept === 'text/event-stream') {
      subscriptions.push(request.url())
    }
  })
  await page.getByRole('button', { name: 'View options' }).click()
  const [view] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/api/workspace-groups') && r.request().method() === 'POST'
      && r.request().postDataJSON().action.type === 'view'),
    page.getByRole('menuitem', { name: 'By group', exact: true }).click(),
  ])
  assert.equal(view.status(), 200)
  const tabs = [page]
  let reconnect = Promise.withResolvers()
  let disconnect
  for (let i = 1; i < 6; i++) {
    const tab = await context.newPage()
    tabs.push(tab)
    tab.setDefaultTimeout(10000)
    tab.on('pageerror', error => errors.push(error.stack ?? error.message))
    const sockets = []
    const methods = []
    if (i === 5) {
      await tab.routeWebSocket('**/api/remote.mux', async socket => {
        if (disconnect) await reconnect.promise
        const server = socket.connectToServer()
        disconnect = () => Promise.all([socket.close(), server.close()])
      })
    } else {
      tab.on('websocket', socket => {
        sockets.push(new URL(socket.url()).pathname)
        socket.on('framesent', ({ payload }) => {
          const frame = JSON.parse(payload)
          if (frame.type === 'open') methods.push(frame.endpoint)
        })
      })
    }
    await tab.goto(url)
    await tab.locator('.wo-heading').first().waitFor()
    assert.deepEqual(subscriptions, [], '分组不能占用长期 HTTP 连接')
    if (i !== 5) {
      assert.deepEqual(sockets, ['/api/remote.mux'])
      assert.equal(methods.filter(method => method === 'workspaceGroups/watch').length, 1)
    }
  }

  // 在六个分组订阅仍在运行时实际读取并保存，取最新修订号，不依赖首次目录同步次数。
  async function edit(action) {
    return page.evaluate(async action => {
      const url = new URL('api/workspace-groups', document.baseURI)
      const signal = AbortSignal.timeout(5000)
      const { revision } = await (await fetch(url, { signal })).json()
      const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision, action }), signal })
      if (!response.ok) throw new Error(String(response.status))
      return response.json()
    }, action)
  }
  const group = (tab, title) => tab.locator('.wo-group').filter({ hasText: title })
  const { reveal: id } = await edit({ type: 'create', parent: null, title: 'Shared' })
  await Promise.all(tabs.map(tab => group(tab, 'Shared').waitFor()))
  console.log('六个同源标签页共用各自的 Gateway，普通 HTTP 读写和多页同步通过')

  const reader = tabs.at(-1)
  const retry = reader.locator('.wo-tree').getByRole('button', { name: 'Retry' })
  // 折叠写入在断线前已提交，但在断线后才收到 HTTP 回执。只有订阅恢复才能重新开放编辑。
  await reader.route('**/api/workspace-groups', async route => {
    const response = await route.fetch()
    await disconnect()
    await retry.waitFor()
    await route.fulfill({ response })
  }, { times: 1 })
  const [response] = await Promise.all([
    reader.waitForResponse(r => r.url().endsWith('/api/workspace-groups') && r.request().method() === 'POST'
      && r.request().postDataJSON().action.type === 'expand'),
    group(reader, 'Shared').click(),
  ])
  assert.equal(response.status(), 200)
  await response.finished()
  await edit({ type: 'rename', id, title: 'Offline edit' })
  await edit({ type: 'expand', id, expanded: true })
  await edit({ type: 'view', grouped: false, order: 'updated' })
  await group(page, 'Offline edit').waitFor()
  assert.ok(await retry.isVisible(), '迟到的 HTTP 回执不能恢复订阅的在线状态')
  assert.equal(await group(reader, 'Shared').count(), 1)
  reconnect.resolve()
  await retry.waitFor({ state: 'detached' })
  await group(reader, 'Offline edit').waitFor()
  assert.equal(await group(reader, 'Offline edit').getAttribute('aria-expanded'), 'false')
  await edit({ type: 'rename', id, title: 'Reconnected' })
  await Promise.all(tabs.map(tab => group(tab, 'Reconnected').waitFor()))
  assert.deepEqual(subscriptions, [])
  console.log('断线保留当前树、自动补齐离线变更、保留页面视图和展开状态、继续同步通过')

  // 分区共用同一条订阅，收起工作区时也必须能重试，重新展开不能叠加两份提示。
  await reader.getByRole('button', { name: 'Sidebar layout' }).click()
  await reader.getByRole('menuitem', { name: 'Sections', exact: true }).click()
  const toggle = reader.locator('[data-wo-section="workspaces"] .wo-section-toggle')
  await toggle.click()
  await group(reader, 'Reconnected').waitFor({ state: 'detached' })
  reconnect = Promise.withResolvers()
  try {
    await disconnect()
    await retry.waitFor()
    await toggle.click()
    await group(reader, 'Reconnected').waitFor()
    assert.equal(await retry.count(), 1)
    await toggle.click()
    await retry.click()
  } finally {
    reconnect.resolve()
  }
  await retry.waitFor({ state: 'detached' })
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  await edit({ type: 'rename', id, title: 'Sections online' })
  await toggle.click()
  await group(reader, 'Sections online').waitFor()
  console.log('工作区折叠时分区布局仍能重试，展开时仅显示一份提示，重连后继续同步')
}
