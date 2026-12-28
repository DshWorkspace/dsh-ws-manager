import assert from 'node:assert/strict'

/** 同一 Host 上的两个同源窗口和一份独立浏览器存储，实际安装两侧插件。 */
export async function testSessionTabs(browser, page, url, errors) {
  const button = (name, owner = page) => owner.getByRole('button', { name, exact: true })
  const menu = name => page.getByRole('menuitem', { name, exact: true })
  const main = (owner = page) => owner.locator('[data-slot="main"] [data-conversation-session]:visible')
  const active = (id, owner = page) => main(owner).and(owner.locator(`[data-conversation-session="${id}"]`)).waitFor()
  const tab = (id, owner = page) => owner.locator(`[role=tab][data-session-id="${id}"]`)
  const recent = (id, owner = page) => owner.locator(`[data-row-key="session:recent:${id}"]`)
  const gone = locator => locator.waitFor({ state: 'detached' })
  const writes = []
  function watch(owner) {
    owner.on('request', request => {
      if (request.method() === 'POST' && request.url().endsWith('/api/workspace-groups')) {
        const { action } = request.postDataJSON()
        if (action.type.startsWith('dismiss')) writes.push(action)
      }
    })
  }
  async function option(name) {
    await button('View options').click()
    await menu(name).click()
  }
  async function layout(name) {
    await button('Sidebar layout').click()
    await menu(name).click()
    await button('Sidebar layout').getByText(name, { exact: true }).waitFor()
  }
  async function send(owner, text, turn = 0) {
    const editor = main(owner).locator('[data-composer-input][contenteditable="true"]:visible')
    await editor.pressSequentially(text)
    await button('Send message', main(owner)).click()
    await main(owner).getByText('Order verified.', { exact: true }).nth(turn).waitFor()
  }
  async function startDraft(name) {
    const row = page.locator('.wo-heading').filter({ has: page.getByText(name, { exact: true }) })
    const previous = await main().getAttribute('data-conversation-session')
    await row.hover()
    await button('New session in ' + name, row).click()
    await main().and(page.locator(`:not([data-conversation-session="${previous}"])`)).waitFor()
    return main().getAttribute('data-conversation-session')
  }
  async function create(name) {
    const id = await startDraft(name)
    await send(page, name)
    await recent(id).waitFor()
    await tab(id).waitFor()
    return id
  }
  watch(page)
  await option('By group')
  await option('Recent sessions')
  const empty = page.getByText('Sessions with new activity will appear here', { exact: true })
  await empty.waitFor()
  const a = await create('Other')
  const b = await create('Child')
  const c = await create('Sibling')
  const sibling = await page.context().newPage()
  const device = await browser.newPage({ locale: 'en-US', viewport: page.viewportSize() })
  for (const owner of [sibling, device]) {
    owner.setDefaultTimeout(8000)
    owner.on('pageerror', error => errors.push(error.stack ?? error.message))
    watch(owner)
    await owner.goto(url)
    const start = button('Continue', owner)
    await start.or(recent(c, owner)).first().waitFor()
    if (await start.isVisible()) await start.click()
    await recent(a, owner).click()
    await active(a, owner)
  }
  await recent(b, device).click()
  await active(b, device)
  await tab(a).click()
  await active(a)
  await layout('Sections')
  await recent(a).waitFor()
  await recent(a).click({ button: 'middle' })
  await active(b)
  // 隐藏独立分区不能关闭原布局的智能组和双向联动。
  await option('Recent sessions')
  await page.keyboard.press('Escape')
  await gone(recent(c))
  await recent(c, device).waitFor()
  await tab(b).click({ button: 'middle' })
  await active(c)
  await layout('Workspaces')
  for (const owner of [page, sibling, device]) {
    await gone(recent(a, owner))
    await gone(recent(b, owner))
    await recent(c, owner).waitFor()
    if (owner === device) {
      await tab(a, owner).waitFor()
      await tab(b, owner).waitFor()
    } else {
      await gone(tab(a, owner))
      await gone(tab(b, owner))
      await tab(c, owner).waitFor()
    }
  }
  await active(a, sibling)
  await active(b, device)
  assert.deepEqual(writes.map(action => action.type), ['dismiss', 'dismissSessions'])
  console.log('双向关闭 A 和 B、邻签切换、同浏览器保留阅读、其他设备保留标签通过')

  await send(device, 'update', 1)
  await recent(b).waitFor()
  assert.equal(await tab(b).count(), 0)
  await recent(b).click()
  await active(b)
  const d = await create('Other')
  await tab(c).click({ button: 'right' })
  await menu('Close other tabs').click()
  await gone(recent(b))
  await gone(recent(d))
  await recent(c).waitFor()
  await active(c)
  assert.equal(writes.length, 3)
  assert.deepEqual(writes[2].items.map(item => item.key).sort(), [b, d].sort())

  await option('Recent sessions')
  await gone(recent(c))
  await layout('Sections')
  await option('Recent sessions')
  await page.keyboard.press('Escape')
  await recent(c).waitFor()
  await tab(c).click({ button: 'middle' })
  await gone(tab(c))
  await recent(c).click()
  await tab(c).waitFor()
  assert.equal(writes.length, 3)
  await recent(c).click({ button: 'middle' })
  await gone(recent(c))
  await tab(c).waitFor()
  await active(c)
  assert.equal(writes.length, 4)
  await send(page, 'new activity', 1)
  await recent(c).waitFor()
  await layout('Workspaces')
  await gone(recent(c))
  await option('Recent sessions')
  await recent(c).click()
  await active(c)
  assert.equal(writes.length, 4)
  console.log('新活动只恢复最近记录、批量只写一次、分区显隐不改变原布局及双向联动通过')

  const draft = await startDraft('Other')
  await main().locator('[data-composer-input][contenteditable="true"]:visible').pressSequentially('Keep this draft')
  await tab(draft).waitFor()
  await tab(c).click()
  await recent(draft).getByText('Draft · Keep this draft', { exact: true }).waitFor()
  await recent(draft).click({ button: 'right' })
  await menu('Remove from recent sessions').click()
  await gone(tab(draft))
  await gone(recent(draft))
  await active(c)
  assert.equal(writes.length, 5)
  assert.equal(writes[4].key, draft)
  console.log('通过菜单移除后台草稿只关对应标签，保留当前会话通过')

  // 分别在两个入口使 Host 写入失败，验证发起页的状态和重连后的结果。
  const retry = button('Retry', page.locator('.wo-tree'))
  await page.route('**/api/workspace-groups', route => route.request().method() === 'POST'
    ? route.fulfill({ status: 503 }) : route.continue())
  await recent(c).hover()
  await button('Remove from recent sessions', recent(c)).click()
  await retry.waitFor()
  await tab(c).waitFor()
  await retry.click()
  await gone(retry)
  await tab(c).click({ button: 'middle' })
  await retry.waitFor()
  await gone(tab(c))
  await page.unroute('**/api/workspace-groups')
  await retry.click()
  await gone(retry)
  await recent(c).waitFor()
  assert.equal(await tab(c).count(), 0)
  console.log('保存失败时从最近列表移除保留标签，主动关签不回滚通过')

  // 收起项目后关掉最后一签，dsh-tab 默认会请求一个替补草稿，用户没有主动新建。
  const last = await create('Other')
  assert.equal(await page.locator('[role=tab][data-session-id]').count(), 1)
  const project = page.locator('[data-row-key^="workspace:"]').filter({ has: page.getByText('Other', { exact: true }) })
  await project.click({ button: 'right' })
  await menu('Archive workspace').click()
  await gone(project)
  await tab(last).waitFor()
  await active(last)
  const restores = []
  page.on('request', request => {
    if (request.method() !== 'POST' || !request.url().endsWith('/api/workspace-groups')) return
    const { action } = request.postDataJSON()
    if (action.type === 'archive' && !action.archived) restores.push(action)
  })
  await tab(last).click({ button: 'middle' })
  await gone(tab(last))
  const draftMain = main().and(page.locator(`:not([data-conversation-session="${last}"])`))
  await draftMain.waitFor()
  await option('Archived workspaces only')
  assert.deepEqual(restores, [])
  await project.getByRole('img', { name: 'Archived workspace' }).waitFor()
  await project.hover()
  await button('New session in Other', project).click()
  await gone(project)
  await page.getByText('No archived workspaces yet', { exact: true }).waitFor()
  assert.equal(restores.length, 1)
  console.log('归档保留当前标签，关闭最后一签自动打开草稿不恢复工作区')
}
