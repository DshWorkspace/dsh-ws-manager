import assert from 'node:assert/strict'

// 使用真实 Pulse 折叠计数测量标题。无菜单的分区也要给计数留出同一列。
async function checkSectionHeadings(page, area) {
  const headings = area.locator('.wo-section-heading')
  const layoutLeft = await page.locator('[data-sidebar-workspace-header] .wo-layout button > span')
    .evaluate(el => el.getBoundingClientRect().left)
  const [sidebarLeft, listLeft] = await area.evaluate(el => [
    el.closest('[data-sidebar-scrollport]').parentElement.parentElement.getBoundingClientRect().left,
    el.getBoundingClientRect().left,
  ])
  const metrics = (dual = false) => headings.evaluateAll((rows, dual) => rows.map(row => {
    const count = row.querySelector('[data-dsh-workspace-pulse=running]')
    // 在实际运行计数旁临时放入三位数未读徽标，检查窄列下的剩余空间。
    const unread = dual && count.cloneNode(false)
    if (dual) {
      unread.dataset.dshWorkspacePulse = 'unread'
      unread.textContent = '103'
      count.before(unread)
      row.style.maxInlineSize = '240px'
    }
    const rect = row.getBoundingClientRect()
    const grip = row.querySelector('.wo-section-grip')
    const toggle = row.querySelector(':scope > button[aria-expanded]')
    const action = [...row.querySelectorAll('button')].find(el => el !== toggle && el !== grip)
    const center = el => {
      const icon = el.querySelector('svg').getBoundingClientRect()
      return [icon.x + icon.width / 2 - rect.x, icon.y + icon.height / 2 - rect.y]
    }
    const handle = grip.getBoundingClientRect()
    const label = toggle.querySelector('span').getBoundingClientRect().left
    const hit = x => document.elementFromPoint(x, rect.top + rect.height / 2)
    const result = {
      id: row.closest('[data-wo-section]').dataset.woSection, label, grip: center(grip),
      gripLeft: handle.left, gripRight: handle.right, opacity: getComputedStyle(grip).opacity,
      gripCenter: [handle.left + handle.width / 2 - rect.left, rect.height / 2],
      canDrag: grip.contains(hit(label - 1)), canToggle: toggle.contains(hit(label + 1)),
      arrowEnd: toggle.querySelector('svg').getBoundingClientRect().right - rect.left,
      action: action && center(action), actionStart: action && action.getBoundingClientRect().left - rect.left,
      badge: [(unread || count).getBoundingClientRect().left - rect.left, count.getBoundingClientRect().right - rect.left],
    }
    if (dual) {
      unread.remove()
      row.style.removeProperty('max-inline-size')
    }
    return result
  }), dual)
  const idle = await metrics()
  const dualIdle = await metrics(true)
  assert.equal(idle.length, 5)
  for (const rows of [idle, dualIdle]) {
    const settings = rows.find(row => row.id === 'workspaces')
    for (const row of rows) {
      assert.equal(row.opacity, '0', row.id + ' 鼠标移出后手柄应隐藏')
      assert.equal(row.label, layoutLeft, row.id + ' 标题应与布局名称左对齐')
      assert.ok(row.gripLeft >= listLeft && row.gripRight <= row.label, row.id + ' 手柄必须完全落在文字左侧留白内')
      assert.ok(row.canDrag && row.canToggle, row.id + ' 标题前的留白可拖动，文字起点仍可折叠')
      assert.equal(row.gripLeft - sidebarLeft, row.label - row.gripRight, row.id + ' 手柄两侧留白应相等')
      assert.ok(row.grip.every((v, i) => Math.abs(v - row.gripCenter[i]) < 0.1), row.id + ' 手柄图标应在按钮和标题行内居中')
      assert.deepEqual(row.grip, idle[0].grip)
      assert.equal(row.label, idle[0].label)
      assert.deepEqual(row.badge, rows[0].badge)
      assert.ok(row.arrowEnd < row.badge[0] && row.badge[1] < settings.actionStart)
      if (row.action) assert.deepEqual(row.action, settings.action, row.id + ' 操作图标中心应与设置对齐')
    }
  }
  for (const [i, row] of idle.entries()) {
    const grip = headings.nth(i).locator('.wo-section-grip')
    await grip.hover()
    const hovered = (await metrics())[i]
    assert.equal(hovered.opacity, '1')
    assert.deepEqual(hovered.grip, row.grip)
    assert.equal(hovered.label, row.label)
    assert.deepEqual(hovered.badge, row.badge, row.id + ' 悬停时运行计数应保持原位')
    assert.deepEqual((await metrics(true))[i].badge, dualIdle[i].badge, row.id + ' 悬停时未读和运行计数应保持原位')
    await grip.click()
    await page.mouse.move(840, 400)
    assert.equal(await grip.evaluate(el => getComputedStyle(el).opacity), '0', '鼠标焦点不应留下手柄')
  }
  await area.getByRole('button', { name: 'All sessions options' }).click()
  await page.mouse.move(840, 400)
  await page.keyboard.press('Escape')
  assert.deepEqual(await metrics(), idle, '菜单关闭后返回按钮的焦点不应显示手柄')
  await headings.first().locator(':scope > button[aria-expanded]').focus()
  await page.keyboard.press('Shift+Tab')
  assert.ok(await headings.first().locator('.wo-section-grip').evaluate(el =>
    el === document.activeElement && getComputedStyle(el).opacity === '1'))
  await page.keyboard.press('Tab')
  assert.deepEqual(await metrics(), idle)
  console.log('五个分区的手柄、标题、双计数及菜单对齐，鼠标移出和键盘聚焦通过')
}

/** 选择器始终置顶优先，侧栏拖放跟随目录设置，Pulse 按实际成员计数。 */
export async function testSectionSync(page, button, finish) {
  const area = page.locator('[data-sidebar-list-area]')
  const section = id => area.locator('[data-wo-section="' + id + '"]')
  const directory = section('workspaces')
  const project = (name, owner = directory) => owner.locator('[data-row-key^="workspace:"]')
    .filter({ has: page.getByText(name, { exact: true }) })
  const menu = name => page.getByRole('menuitem', { name, exact: true })
  const gone = target => target.waitFor({ state: 'detached' })
  async function option(name, title = 'View options') {
    await button(title).click()
    await menu(name).click()
  }
  async function pin(row) {
    await row.hover()
    await button('Pin workspace', row).click()
    await button('Unpin workspace', row).waitFor()
    await page.mouse.move(840, 400)
  }
  async function priority(name) {
    await button('Workspaces options').click()
    await page.getByRole('menuitem', { name: /^Pinned first ·/ }).last().click()
    await menu(name).click()
  }
  async function settleRows() {
    await directory.evaluate(area => Promise.allSettled(area.getAnimations({ subtree: true })
      .filter(animation => animation.effect.getComputedTiming().endTime !== Infinity)
      .map(animation => animation.finished)))
  }
  const names = () => directory.locator('[data-row-key^="workspace:"]').evaluateAll(rows => rows.slice(0, 4).map(row => row.textContent.trim()))
  async function checkPicker(mixed) {
    const pinned = ['Other', ...mixed.filter(name => name !== 'Other')]
    for (const mode of ['Always', 'Never', 'Auto']) {
      await priority(mode)
      // 等 Profile 回执更新排序，再打开会在浏览期间保序的选择器。
      await directory.locator('[data-row-key^="workspace:"]').first()
        .getByText(mode === 'Always' ? pinned[0] : mixed[0], { exact: true }).waitFor()
      await button('Choose workspace').click()
      await menu('Add workspace…').waitFor()
      const choices = await page.getByRole('menuitem').allTextContents()
      assert.deepEqual(await names(), mode === 'Always' ? pinned : mixed, '侧栏 · ' + mode)
      assert.deepEqual(choices.slice(0, 4), pinned, '新会话选择器 · ' + mode)
      assert.ok(!choices.includes('Recent projects'))
      await page.keyboard.press('Escape')
      await gone(menu('Add workspace…'))
    }
  }
  await project('Other', area).waitFor()
  await option('By group')
  await option('Recent projects')
  await option('Recent sessions')
  await area.locator('.wo-group').filter({ hasText: 'Recent sessions' }).waitFor()
  await option('Sections', 'Sidebar layout')
  // 升级后首次进入要沿用原开关。先在时间列表制造置顶与活动顺序冲突。
  await section('projects').waitFor()
  await section('sessions').waitFor()
  await pin(project('Other'))
  await project('Sibling').hover()
  await button('New session in Sibling', project('Sibling')).click()
  await button('Choose workspace').filter({ hasText: 'Sibling' }).waitFor()
  await page.mouse.move(840, 400)
  await directory.locator('[data-row-key^="workspace:"]').first().getByText('Sibling', { exact: true }).waitFor()
  await checkPicker(['Sibling', 'Parent', 'Other', 'Child'])

  // 带图钉的原行当前参与混排，不能把“Child 后面”夹到置顶区末尾。
  const target = project('Child')
  const anchor = await target.evaluate(row => row.closest('.wo-heading').dataset.position)
  assert.ok(anchor)
  const manual = ['Parent', 'Child', 'Other', 'Sibling']
  async function moveAfterChild() {
    await settleRows()
    const [drop] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/workspace-groups') && r.request().method() === 'POST'
        && r.request().postDataJSON().action.drag),
      project('Other').dragTo(target, { sourcePosition: { x: 52, y: 16 }, targetPosition: { x: 56, y: 27 } }),
    ])
    assert.equal(drop.status(), 200)
    const action = drop.request().postDataJSON().action
    assert.equal(action.anchor, anchor)
    assert.equal(action.after, true)
    assert.equal((await drop.json()).tree.order, 'manual')
    await directory.locator('[data-row-key^="workspace:"]').first().getByText('Parent', { exact: true }).waitFor()
    assert.deepEqual(await names(), manual)
  }
  await moveAfterChild()
  await checkPicker(manual)
  // 让 Other 获得新活动后再拖到上次保存的位置，仍须转为手动。
  await button('Workspaces options').click()
  await menu('Last updated').last().click()
  await directory.locator('[data-row-key^="workspace:"]').first().getByText('Sibling', { exact: true }).waitFor()
  await settleRows()
  await project('Other').hover()
  await button('New session in Other', project('Other')).click()
  await page.mouse.move(840, 400)
  await directory.locator('[data-row-key^="workspace:"]').first().getByText('Other', { exact: true }).waitFor()
  await moveAfterChild()
  await settleRows()
  await project('Sibling').hover()
  await button('New session in Sibling', project('Sibling')).click()
  await button('Choose workspace').filter({ hasText: 'Sibling' }).waitFor()
  console.log('分组混排时可拖动置顶工作区，手动和时间排序下选择器均独立置顶优先')

  await pin(project('Sibling'))
  const main = page.locator('[data-slot="main"] [data-conversation-session]:visible')
  await main.locator('[data-composer-input][contenteditable=true]:visible').fill('Section activity')
  await button('Send message', main).click()
  await button('Stop generating', main).waitFor()
  const id = await main.getAttribute('data-conversation-session')
  const current = section('allSessions').locator('[data-row-key="session:all:' + id + '"]')
  await current.click({ button: 'right' })
  await menu('Pin session').click()
  await section('pinned').locator('[data-row-key="session:pinned:' + id + '"]').waitFor()
  const running = owner => owner.getByRole('img', { name: '1 session running', exact: true })
  await page.mouse.move(840, 400)
  for (const key of ['pinned', 'projects']) await running(project('Sibling', section(key))).waitFor()
  if (await project('Sibling').getAttribute('aria-expanded') === 'true') await project('Sibling').click()
  await page.mouse.move(840, 400)
  await running(project('Sibling')).waitFor()
  await project('Sibling').hover()
  assert.ok(await running(project('Sibling')).isHidden(), '普通工作区行悬停时仍为操作按钮让位')
  for (const [key, title] of [['pinned', 'Pinned'], ['workspaces', 'Workspaces'], ['allSessions', 'All sessions'],
    ['projects', 'Recent projects'], ['sessions', 'Recent sessions']]) {
    await button(title, section(key)).click()
    await page.mouse.move(840, 400)
    await running(section(key).locator('.wo-section-heading')).waitFor()
  }
  assert.equal(await running(area).count(), 5)
  await checkSectionHeadings(page, area)
  await button('Workspaces', directory).click()
  await option('Workspace Tree', 'Workspaces options')
  await project('Sibling').waitFor()
  if (await project('Sibling').getAttribute('aria-expanded') === 'true') await project('Sibling').click()
  await page.mouse.move(840, 400)
  await running(project('Sibling')).waitFor()
  await project('Parent').click()
  await page.mouse.move(840, 400)
  await gone(project('Sibling'))
  await running(project('Parent')).waitFor()
  assert.equal(await running(area).count(), 5)
  await option('Workspaces', 'Sidebar layout')
  await option('By group')
  await area.locator('.wo-group').filter({ hasText: 'Recent sessions' }).waitFor()
  for (const title of ['Recent projects', 'Recent sessions']) {
    const group = area.locator('.wo-group').filter({ hasText: title })
    if (await group.getAttribute('aria-expanded') === 'true') await group.click()
    await page.mouse.move(840, 400)
    await running(group).waitFor()
  }
  await option('Sections', 'Sidebar layout')
  await running(section('sessions')).waitFor()
  await project('Parent').hover()
  await button('New session in Parent', project('Parent')).click()
  await button('Choose workspace').filter({ hasText: 'Parent' }).waitFor()
  await page.mouse.move(840, 400)
  finish()
  await gone(running(area).first())
  const unread = owner => owner.getByRole('img', { name: '1 unread session', exact: true })
  for (const key of ['pinned', 'sessions', 'projects', 'allSessions']) await unread(section(key)).waitFor()
  await option('Archived only')
  await gone(section('sessions'))
  await gone(unread(area).first())
  await option('Hide archived')
  await unread(section('sessions')).waitFor()
  await button('Recent sessions', section('sessions')).hover()
  assert.ok(await unread(section('sessions')).isVisible(), '悬停分区标题时应保留未读计数')
  await button('Recent sessions', section('sessions')).click()
  await section('sessions').locator('[data-row-key="session:recent:' + id + '"]').click()
  await gone(unread(area).first())
  console.log('Pulse 五个分区、混合置顶去重、目录和快捷入口、后台完成、归档筛选及阅读后清除通过')
}
