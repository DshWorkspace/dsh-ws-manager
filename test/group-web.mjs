import assert from 'node:assert/strict'
import pkg from '../package.json' with { type: 'json' }

/** 插件列表在新版只负责导航，两版都能在详情页操作开关。 */
export async function openPluginSwitch(page) {
  await page.getByRole('button', { name: 'Plugins', exact: true }).click()
  const plugin = page.locator(`[data-plugin-package="${pkg.name}"]`)
  await plugin.getByText('Workspace Manager', { exact: true }).click()
  return page.locator(`[data-plugin-detail="${pkg.name}"]`).getByRole('switch', { name: 'Enable Workspace Manager', exact: true })
}

// 以真实工作区为准，比较可点击区域和可用标题宽度，透明但仍占位的按钮也会被发现。
async function headerLayout(row) {
  return row.evaluate(async el => {
    await Promise.allSettled(el.getAnimations().map(a => a.finished))
    const rect = el.getBoundingClientRect()
    const title = el.querySelector('.wo-title') ?? el.children[2].firstElementChild
    const box = title.getBoundingClientRect()
    const style = getComputedStyle(el)
    const buttons = [...el.querySelectorAll('button')].filter(button => button.getClientRects().length)
    return {
      height: rect.height, background: style.backgroundColor, inset: style.borderInlineEndWidth,
      title: [box.left - rect.left, rect.right - box.right, box.height, getComputedStyle(title).fontWeight],
      sharedActions: buttons.every(button => buttons.at(-1).parentElement.contains(button)),
      buttons: buttons.map(button => {
        const { x, y, width, height } = button.getBoundingClientRect()
        return [rect.right - x - width / 2, y + height / 2 - rect.top, width, height,
          getComputedStyle(button).color, button.hasAttribute('aria-pressed')]
      }),
    }
  })
}

/** 以原生省略号和新建按钮的间距为准，图钉也应留出相同的点击空隙。 */
export async function checkWorkspaceActions(row) {
  const layout = await headerLayout(row)
  const [more, create, pin] = layout.buttons
  assert.equal(layout.buttons.length, 3)
  assert.ok(layout.sharedActions, '图钉应与省略号和新建按钮共用操作区')
  assert.equal(pin[5], true, '图钉在操作区末尾')
  assert.equal(create[0] - pin[0], more[0] - create[0], '省略号、新建、图钉应等距')
  assert.ok(create[0] - pin[0] > (create[2] + pin[2]) / 2, '新建和图钉的点击区域应分开')
  return layout
}

// 比较会话相对各自标题的偏移，分区本身可处于不同层级。
async function sessionLayout(heading, rows) {
  const { x, y, height } = await heading.boundingBox()
  const { title } = await headerLayout(heading)
  return rows.evaluateAll((items, { left, bottom }) => items.map(row => {
    const rect = row.getBoundingClientRect()
    const gap = rect.top - bottom
    bottom = rect.bottom
    const [slot, label] = row.children
    return { gap, height: rect.height, slot: slot.getBoundingClientRect().left - left,
      label: label.getBoundingClientRect().left - left }
  }), { left: x + title[0], bottom: y + height })
}

// 对比标签实际位置，覆盖移除、分页导致的角标和组头互换。
function isCornerLabel(label) {
  return label.evaluate(el => el.getBoundingClientRect().bottom > el.parentElement.getBoundingClientRect().bottom)
}

// 零宽的行内块底边与文字基线重合，用 1cap 高的探针测量大写字母区域。
async function checkWorkspaceLabel(label, height, ellipsis = false) {
  const metrics = await label.evaluate(el => {
    const title = el.firstElementChild
    const box = el.getBoundingClientRect()
    const probe = document.createElement('span')
    probe.style.cssText = 'display: inline-block; width: 0; height: 1cap; vertical-align: baseline'
    title.prepend(probe)
    const cap = probe.getBoundingClientRect()
    probe.remove()
    return {
      height: box.height, offset: cap.y - box.y + (cap.height - box.height) / 2,
      ellipsis: title.scrollWidth > title.clientWidth && getComputedStyle(title).textOverflow === 'ellipsis',
    }
  })
  assert.equal(metrics.height, height)
  assert.ok(Math.abs(metrics.offset) < 0.05, `工作区标签大写字母中心偏移 ${metrics.offset}px`)
  assert.equal(metrics.ellipsis, ellipsis)
}

async function checkRecentGroup(heading, rows, nativeLayout) {
  const page = heading.page()
  const label = rows.locator('.wo-workspace-label')
  assert.deepEqual(await label.allTextContents(), ['Child'])
  await checkWorkspaceLabel(label, 16)
  const box = await label.boundingBox()
  const header = await heading.boundingBox()
  assert.ok(box.y >= header.y + header.height)
  const layout = await sessionLayout(heading, rows)
  const firstGap = box.y + box.height - (header.y + header.height)
  assert.deepEqual(layout, [{ ...nativeLayout[0], gap: firstGap }, ...nativeLayout.slice(1)],
    '组头与首行相接，原生会话行高、间距与对齐不变')
  const lines = await rows.evaluateAll(items => items.map(row => {
    const line = getComputedStyle(row, '::before')
    return [parseFloat(line.width), parseFloat(line.height), row.getAttribute('aria-description')]
  }))
  for (const [i, [width, height, description]] of lines.entries()) {
    assert.ok(width > 0 && width < 4)
    assert.equal(height, nativeLayout[i].height + nativeLayout[i].gap)
    assert.equal(description, 'Child')
  }
  const colors = () => label.evaluate(el => [getComputedStyle(el).backgroundColor, getComputedStyle(el).color])
  const light = await colors()
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.locator('body[data-ds-dark-theme]').waitFor()
  const dark = await colors()
  assert.equal(dark[1], light[0])
  assert.notEqual(dark[0], light[0])
  assert.notEqual(light[0], light[1])
  await page.emulateMedia({ colorScheme: 'light' })
  await page.locator('body[data-ds-dark-theme]').waitFor({ state: 'detached' })
}

// 用同行「…」作参照，检查图标是否居中、点击范围和悬停样式是否一致。
async function checkDismiss(row, action) {
  await row.hover()
  const menu = row.locator('[data-context-menu-trigger]')
  assert.ok(await action.locator('[data-icon="dsw-icon-close-outline-regular"]').isVisible())
  const layout = button => button.evaluate(el => {
    const box = el.getBoundingClientRect()
    const icon = el.querySelector('svg')?.getBoundingClientRect()
    const style = getComputedStyle(el)
    return {
      width: box.width, height: box.height, color: style.color, background: style.backgroundColor,
      icon: icon && [icon.width, icon.height, icon.x - box.x, icon.y - box.y],
    }
  })
  assert.deepEqual(await layout(action), await layout(menu))
  await action.hover()
  const hovered = await layout(action)
  await menu.hover()
  assert.deepEqual(hovered, await layout(menu))
}

// 通过浏览器输入触摸序列，让原生滚动和松手后的合成点击也参与验收。
async function checkTouchSelection(page, original, copy) {
  const desktop = page.viewportSize()
  await page.setViewportSize({ width: 412, height: 844 })
  await page.locator('[data-sidebar-opener]').tap()
  await page.locator('[data-sidebar-drawer] [aria-modal=true]').waitFor()
  const cdp = await page.context().newCDPSession(page)
  const touch = (type, ...touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
  const bar = page.locator('.wo-selection')
  const cancel = bar.getByRole('button', { name: 'Cancel' })
  const title = original.getByRole('treeitem')
  const expanded = () => page.locator('.wo-heading [role=treeitem][aria-expanded=true]').evaluateAll(rows => rows.map(row => row.dataset.rowKey))
  async function press(target) {
    await target.scrollIntoViewIfNeeded()
    const box = await target.boundingBox()
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await touch('touchStart', point)
    return point
  }

  const start = await press(title)
  await touch('touchMove', { ...start, y: start.y - 36 })
  await touch('touchMove', { ...start, y: start.y - 96 })
  await page.waitForTimeout(550)
  await touch('touchEnd')
  assert.ok((await title.boundingBox()).y < start.y - 32, '长按等待期间应能直接滚动')
  assert.equal(await bar.count(), 0)
  await press(title)
  await touch('touchCancel')
  await page.waitForTimeout(550)
  assert.equal(await bar.count(), 0, '触摸中断后不能延迟进入多选')
  const first = await press(title)
  await touch('touchStart', first, { ...first, x: first.x + 60 })
  await page.waitForTimeout(550)
  await touch('touchCancel')
  assert.equal(await bar.count(), 0, '第二指落下应取消长按')
  await press(copy.locator('button[aria-pressed=true]'))
  await page.waitForTimeout(550)
  await touch('touchCancel')
  assert.equal(await bar.count(), 0, '长按行内按钮不能进入多选')

  for (const row of [original, copy]) {
    const before = await expanded()
    const point = await press(row)
    await touch('touchMove', { ...point, x: point.x + 2 })
    await page.waitForTimeout(250)
    assert.equal(await bar.count(), 0)
    await row.getByRole('treeitem').dispatchEvent('contextmenu', { button: 2, clientX: point.x, clientY: point.y })
    await bar.getByText('1 selected').waitFor()
    await touch('touchEnd')
    assert.equal(await page.getByRole('menu').count(), 0)
    assert.ok(await row.getByRole('checkbox').isChecked())
    assert.deepEqual(await expanded(), before, '长按松手不应触发展开或折叠')
    if (row === original) {
      const checkbox = copy.getByRole('checkbox')
      await checkbox.tap()
      await bar.getByText('2 selected').waitFor()
      await checkbox.tap()
      await bar.getByText('1 selected').waitFor()
      await title.tap()
      assert.notDeepEqual(await expanded(), before)
      assert.ok(await original.getByRole('checkbox').isChecked())
      await title.tap()
      assert.deepEqual(await expanded(), before)
    }
    await cancel.tap()
    await bar.waitFor({ state: 'detached' })
  }
  await cdp.detach()
  await page.setViewportSize(desktop)
  await page.locator('[data-sidebar-drawer]').waitFor({ state: 'detached' })
  console.log('触屏抽屉长按原行与副本、滑动与双指取消、复选框与标题点按通过')
}

// 点标签本身，验证触摸命中区域和会话行的点击行为互不干扰。
async function checkTouchWorkspaceLabel(browser, url, errors, aggregate) {
  const mobile = await browser.newPage({ viewport: { width: 412, height: 844 }, locale: 'en-US',
    hasTouch: true, isMobile: true, deviceScaleFactor: 3 })
  mobile.setDefaultTimeout(8000)
  mobile.on('pageerror', error => errors.push(error.stack ?? error.message))
  await mobile.goto(url)
  const start = mobile.getByRole('button', { name: 'Continue', exact: true })
  const open = mobile.locator('[data-sidebar-opener]')
  await start.or(open).first().waitFor()
  if (await start.isVisible()) await start.tap()
  if (aggregate) {
    // 首次连接会重定向到默认模式，从已完成连接的页面切换到聚合页。
    await open.waitFor()
    await mobile.goto(new URL('?mode=aggregate', mobile.url()).href)
  }
  const recent = mobile.locator('[data-wo-recent]')
  const choose = mobile.getByRole('button', { name: 'Choose workspace' }).filter({ hasText: 'Child' })
  const editor = mobile.locator('[data-slot="main"] [data-composer-input][contenteditable="true"]:visible')
  // 新页面默认打开最近项目的空草稿。切到历史后空草稿隐藏，填入内容后则保留。
  async function tapLabel(position) {
    await open.tap()
    await recent.getByText('Order verified.', { exact: true }).tap()
    await choose.waitFor({ state: 'hidden' })
    await open.tap()
    const label = recent.locator(`[data-wo-workspace=${position}] .wo-workspace-label`)
    if (position === 'start') await recent.getByRole('img', { name: 'Draft', exact: true }).waitFor()
    await checkWorkspaceLabel(label, position === 'single' ? 12 : 16)
    await label.tap()
    if (aggregate) await mobile.getByRole('menuitem', { name: 'DSH', exact: true }).tap()
    await choose.waitFor()
  }
  await tapLabel('single')
  await editor.pressSequentially('Mobile draft')
  await tapLabel('start')
  await editor.filter({ hasText: 'Mobile draft' }).waitFor()
  await mobile.close()
  console.log('手机抽屉点击最近会话角标新建、点击组头恢复工作区草稿通过')
}

/** 使用两份独立的浏览器存储，验证真实 Host 的共享状态，不通过 localStorage 传递操作。 */
export async function testGroups(browser, page, url, errors, codexPath, checkOrders) {
  const button = (name, parent = page) => parent.getByRole('button', { name, exact: true })
  const menu = name => page.getByRole('menuitem', { name, exact: true })
  const text = (name, owner = page) => owner.getByText(name, { exact: true })
  const row = (name, owner = page) => owner.locator('.wo-heading').filter({ has: text(name, owner) })
  const group = (name, owner = page) => owner.locator('.wo-group').filter({ has: text(name, owner) })
  const session = owner => owner.locator('[data-row-key^="session:"]')
  const selectedIds = () => page.locator('.wo-heading[data-selected]').evaluateAll(rows => rows.map(row => row.dataset.position))
  const snapshot = async () => page.evaluate(async () => (await fetch(new URL('api/workspace-groups', document.baseURI))).json())
  async function option(name) {
    await button('View options').click()
    await menu(name).click()
  }
  async function enterName(name) {
    const input = page.getByRole('textbox', { name: 'Group name' })
    await input.fill(name)
    await input.press('Enter')
    await group(name).waitFor()
  }
  async function submenu(owner, name, entry) {
    await owner.locator('[role=treeitem]').click({ button: 'right' })
    await menu(name).hover()
    await menu(entry).click()
  }
  await text('Parent').first().waitFor()
  await option('In one list')
  await button('View options').click()
  await menu('By group').waitFor()
  assert.equal(await text('Group options').count(), 0)
  await menu('By group').click()
  await row('Child').waitFor()
  await button('View options').click()
  const caption = text('Group options')
  await caption.waitFor()
  const captionStyle = el => {
    const style = getComputedStyle(el)
    return [el.getAttribute('role'), style.fontSize, style.fontWeight, style.color]
  }
  assert.deepEqual(await caption.evaluate(captionStyle), await text('Session order').evaluate(captionStyle))
  assert.equal(await menu('New group…').count(), 0)
  assert.equal(await menu('Select workspaces').count(), 0)
  const section = await page.getByRole('menu').filter({ has: caption }).innerText()
  assert.match(section, /Group options\s+Recent projects\s+Recent sessions\s+Session order/)
  await page.keyboard.press('Escape')
  await row('Parent').locator('[role=treeitem]').click({ modifiers: ['Control'] })
  await row('Child').locator('[role=treeitem]').click({ modifiers: ['Shift'] })
  await text('3 selected').waitFor()
  await page.keyboard.press('Escape')
  await button('Move to group').waitFor({ state: 'detached' })
  await row('Other').locator('[role=treeitem]').click({ modifiers: ['Control'] })
  await row('Child').getByRole('checkbox').check()
  await text('2 selected').waitFor()
  await button('Move to group').click()
  await menu('New group…').click()
  await enterName('DSH开发')
  // 卡住第一次保存。第二次点按必须在 Host 回复前生效，旧回执也不能让分组闪回。
  const resume = Promise.withResolvers()
  const expansion = request => request.url().endsWith('/api/workspace-groups') && request.method() === 'POST'
    && request.postDataJSON().action.type === 'expand'
  const waitForSave = async route => {
    if (expansion(route.request())) await resume.promise
    await route.continue()
  }
  await page.route('**/api/workspace-groups', waitForSave)
  const development = group('DSH开发')
  const [collapse] = await Promise.all([page.waitForRequest(expansion), development.click()])
  assert.equal(collapse.postDataJSON().action.expanded, false)
  let changes
  try {
    await row('Child').waitFor({ state: 'detached' })
    assert.equal(await row('Other').count(), 0)
    await development.click()
    await row('Child').waitFor()
    changes = await development.evaluateHandle(el => {
      let count = 0
      const observer = new MutationObserver(records => { count += records.length })
      observer.observe(el, { attributes: true, attributeFilter: ['aria-expanded'] })
      return () => { observer.disconnect(); return count }
    })
  } finally {
    resume.resolve()
  }
  const savedOpen = await page.waitForResponse(r => expansion(r.request()) && r.request().postDataJSON().action.expanded)
  assert.equal(savedOpen.status(), 200)
  await page.unroute('**/api/workspace-groups', waitForSave)
  assert.equal((await snapshot()).nodes.find(node => node.title === 'DSH开发').expanded, true)
  assert.equal(await changes.evaluate(stop => stop()), 0)
  await changes.dispose()
  await submenu(row('Folder 3'), 'Move to group', 'New group…')
  await enterName('浏览器插件')
  // 移动回执会退出多选，等它完成再开始下一次选择。
  await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/api/workspace-groups') && r.request().method() === 'POST'
      && r.request().postDataJSON().action.type === 'move'),
    submenu(row('Folder 3'), 'Move to group', 'Top level'),
  ])
  await row('Folder 1').locator('[role=treeitem]').click({ modifiers: ['Control'] })
  await row('Folder 0').getByRole('checkbox').check()
  await text('2 selected').waitFor()
  const selected = await selectedIds()
  await submenu(row('Folder 0'), 'Move to group', '浏览器插件')
  await button('Move to group').waitFor({ state: 'detached' })
  const batched = await snapshot()
  const pluginGroup = batched.nodes.find(node => node.title === '浏览器插件')
  assert.deepEqual(batched.nodes.filter(node => node.parent === pluginGroup.id).map(node => node.id), selected)

  // 右键未选中行只移动该行。跨父级新建分组时，省略号菜单与右键共用选区。
  await row('Folder 0').locator('[role=treeitem]').click({ modifiers: ['Control'] })
  await row('Folder 1').getByRole('checkbox').check()
  await submenu(row('Folder 2'), 'Move to group', 'DSH开发')
  await button('Move to group').waitFor({ state: 'detached' })
  const single = await snapshot()
  assert.deepEqual(single.nodes.filter(node => node.parent === pluginGroup.id).map(node => node.id), selected)
  const folder2 = await row('Folder 2').getAttribute('data-position')
  assert.equal(single.nodes.find(node => node.id === folder2).parent, single.nodes.find(node => node.title === 'DSH开发').id)
  await row('Folder 2').locator('[role=treeitem]').click({ modifiers: ['Control'] })
  await row('Folder 1').getByRole('checkbox').check()
  await text('2 selected').waitFor()
  const acrossGroups = await selectedIds()
  await row('Folder 1').hover()
  await button('Workspace actions for Folder 1').click()
  await menu('Move to group').hover()
  await menu('New group…').click()
  await enterName('Mixed')
  const mixed = await snapshot()
  const created = mixed.nodes.find(node => node.title === 'Mixed')
  assert.equal(created.parent, null)
  assert.deepEqual(mixed.nodes.filter(node => node.parent === created.id).map(node => node.id), acrossGroups)
  console.log('右键批量移动、未选中行独立移动、跨分组新建并移入通过')
  await submenu(row('Child'), 'Create copy in', '浏览器插件')
  const copyBadge = page.getByRole('img', { name: 'Copy' })
  const copy = row('Child').filter({ has: copyBadge })
  await copy.waitFor()
  await copy.hover()
  const badge = copy.locator(copyBadge).locator('svg')
  await copy.locator('[data-icon="dsw-icon-triangle-right-fill-regular"]').waitFor()
  assert.equal(await badge.isVisible(), false, '副本角标不能覆盖折叠箭头')
  await button('Pin workspace', copy).click()
  await button('Unpin workspace', copy).waitFor()
  const original = row('Child').filter({ hasNot: copyBadge, has: page.locator('button[aria-pressed]') })
  await original.hover()
  await badge.waitFor()
  await button('Pin workspace', original).waitFor()
  await option('Recent projects')
  await option('Recent sessions')
  await text('Projects with new activity will appear here').waitFor()
  await text('Sessions with new activity will appear here').waitFor()
  // 展开的分区还可能包含会话或空列表提示，按整个分区的边界测量。
  await settleRows()
  const gaps = await page.locator('.wo-tree [data-position]').evaluateAll(headings => {
    const sections = headings.map(el => el.parentElement.getBoundingClientRect())
    return sections.slice(1).map((rect, i) => rect.top - sections[i].bottom)
  })
  assert.deepEqual([...new Set(gaps)], [4], '普通分组、智能组和工作区之间应保留原生 4px 间距')
  console.log('批量移动、副本、独立置顶、智能组首次开启通过')

  const project = row('Sibling').getByRole('treeitem')
  const away = () => page.mouse.move(900, 600)
  await away()
  const idle = await headerLayout(project)
  const pinned = await headerLayout(copy.getByRole('treeitem'))
  assert.equal(pinned.buttons.length, 1)
  await project.hover()
  const hover = await checkWorkspaceActions(project)
  // 分组没有新建会话，「…」占用工作区「＋」的位置，图钉始终在最右侧。
  const [more, create, pin] = hover.buttons
  assert.deepEqual(pin, pinned.buttons[0])
  await copy.hover()
  assert.deepEqual((await checkWorkspaceActions(copy.getByRole('treeitem'))).buttons, hover.buttons)
  await project.click({ button: 'right' })
  await menu('Pin workspace').waitFor()
  await away()
  assert.deepEqual((await headerLayout(project)).buttons, hover.buttons)
  await page.keyboard.press('Escape')
  const expected = [create, pin]
  for (const heading of [development, group('Recent projects')]) {
    await away()
    assert.deepEqual(await headerLayout(heading), idle)
    await heading.hover()
    await heading.locator('[data-icon="dsw-icon-triangle-right-fill-regular"]').waitFor()
    const hovered = await headerLayout(heading)
    assert.ok(hovered.sharedActions, '分组图钉应与省略号共用操作区')
    assert.deepEqual(hovered.buttons, expected)
    await button('Pin group', heading).click()
    await button('Unpin group', heading).waitFor()
    await away()
    const resting = await headerLayout(heading)
    assert.deepEqual(resting.buttons, pinned.buttons)
    await heading.hover()
    assert.deepEqual((await headerLayout(heading)).buttons, expected)
    assert.equal(resting.background, idle.background)
    assert.equal(await heading.getAttribute('aria-expanded'), 'true')
    await heading.click({ button: 'right' })
    await menu('Unpin group').waitFor()
    await away()
    assert.deepEqual(await headerLayout(heading), hovered)
    await page.keyboard.press('Escape')
    await heading.focus()
    await page.keyboard.press('Tab')
    assert.ok(await button('Unpin group', heading).evaluate(el => el === document.activeElement))
    await page.keyboard.press('Space')
    assert.ok(await button('Pin group', heading).evaluate(el => el === document.activeElement), '取消置顶重排后应保留键盘焦点')
    await heading.click()
    await away()
    assert.deepEqual(await headerLayout(heading), idle)
    await heading.press('Tab')
    assert.ok(await button('Pin group', heading).evaluate(el => el === document.activeElement))
    await heading.click()
  }
  console.log('分组、智能组与工作区的常驻图钉、悬停、菜单与键盘操作一致')

  const other = await browser.newPage({ viewport: { width: 1300, height: 840 }, locale: 'en-US', hasTouch: true })
  other.setDefaultTimeout(8000)
  other.on('pageerror', error => errors.push(error.stack ?? error.message))
  await other.goto(url)
  await button('Continue', other).or(group('浏览器插件', other)).first().waitFor()
  if (await button('Continue', other).isVisible()) await button('Continue', other).click()
  await group('浏览器插件', other).waitFor()
  assert.equal(await row('Child', other).count(), 2)
  const touchGroup = group('浏览器插件', other)
  await touchGroup.tap()
  await row('Child', other).nth(1).waitFor({ state: 'detached' })
  assert.deepEqual((await headerLayout(touchGroup)).buttons, [])
  await copy.waitFor()
  await touchGroup.press('Space')
  await row('Child', other).nth(1).waitFor()
  assert.deepEqual((await headerLayout(touchGroup)).buttons, expected)
  const otherBadge = other.getByRole('img', { name: 'Copy' })
  const otherCopy = row('Child', other).filter({ has: otherBadge })
  const touchCopy = otherCopy.getByRole('treeitem')
  assert.deepEqual((await headerLayout(touchCopy)).buttons, pinned.buttons)
  await touchCopy.tap()
  assert.deepEqual((await checkWorkspaceActions(touchCopy)).buttons, hover.buttons)
  await touchCopy.tap()
  assert.deepEqual((await headerLayout(touchCopy)).buttons, pinned.buttons)
  await checkTouchSelection(other, row('Child', other).filter({ hasNot: otherBadge }), otherCopy)
  await copy.hover()
  await button('New session in Child', copy).click()
  await row('Child', other).nth(2).waitFor()
  const keys = await page.locator('.wo-tree [data-row-key]').evaluateAll(rows => rows.map(row => row.dataset.rowKey))
  assert.equal(new Set(keys).size, keys.length)
  const main = page.locator('[data-slot="main"] [data-conversation-session]:visible')
  const editor = main.locator('[data-composer-input][contenteditable="true"]:visible')
  // 草稿只提供一次移除操作。移除后仍能在原位置发送，新活动让它回到最近列表。
  const draft = page.locator('[data-row-key^="session:recent:"]').first()
  const dismiss = button('Remove from recent sessions', draft)
  await draft.waitFor()
  const workspaceLabel = draft.locator('.wo-workspace-label')
  assert.equal(await workspaceLabel.innerText(), 'Child')
  await checkWorkspaceLabel(workspaceLabel, 12)
  await away()
  assert.equal(await dismiss.isVisible(), false)
  await draft.hover()
  await dismiss.locator('[data-icon="dsw-icon-close-outline-regular"]').waitFor()
  assert.deepEqual(await dismiss.evaluate(el => [el.offsetWidth, el.offsetHeight]), more.slice(2, 4))
  await draft.click({ button: 'right' })
  await menu('Remove from recent sessions').waitFor()
  await away()
  assert.ok(await dismiss.isVisible())
  await page.keyboard.press('Escape')
  await draft.click({ button: 'middle' })
  await draft.waitFor({ state: 'detached' })
  await text('New Session', page.locator('.wo-tree')).first().waitFor()
  await editor.pressSequentially('Group test')
  await button('Send message', main).click()
  await main.getByText('Order verified.', { exact: true }).first().waitFor()
  const recent = page.locator('[data-row-key^="session:recent:"]')
  await recent.first().waitFor()
  const spacing = await recent.last().evaluate(async row => {
    await Promise.allSettled(row.getAnimations().map(a => a.finished))
    const tree = row.closest('[role=tree]')
    const rect = row.getBoundingClientRect()
    const label = row.querySelector('.wo-workspace-label').getBoundingClientRect()
    return {
      corner: label.left > rect.x + rect.width / 2 && label.right <= rect.right && label.bottom > rect.bottom,
      afterRow: row.closest('[data-wo-recent]').getBoundingClientRect().bottom - rect.bottom,
      sidebarBottom: getComputedStyle(tree).paddingBottom,
    }
  })
  assert.ok(spacing.corner && spacing.afterRow === 0, '右下角标不增加分区末尾的留白')
  assert.equal(spacing.sidebarBottom, '16px', '仅侧栏末尾为渐隐留白')
  await checkDismiss(recent.first(), button('Remove from recent sessions', recent.first()))
  assert.equal(await button('Pin session', recent.first()).count(), 0)
  await recent.first().click({ button: 'right' })
  await menu('Remove from recent sessions').waitFor()
  assert.equal(await menu('Pin session').count(), 0)
  await menu('Remove from recent sessions').click()
  await text('Sessions with new activity will appear here', other).waitFor()
  assert.ok(await session(page).count() >= 1)
  const recentProject = row('Child').filter({ has: page.locator('[aria-label="Remove from recent projects"]') })
  await checkDismiss(recentProject, button('Remove from recent projects'))
  await button('Remove from recent projects').click()
  await text('Projects with new activity will appear here', other).waitFor()

  // 同一会话再次活跃。中键只作用于各自的智能组成员，不处理展开后的子会话。
  await editor.pressSequentially('Show again')
  await button('Send message', main).click()
  await main.getByText('Order verified.', { exact: true }).nth(1).waitFor()
  await recentProject.getByRole('treeitem').click()
  await checkTouchWorkspaceLabel(browser, url, errors, !!codexPath)
  const childSession = page.locator('[data-row-key^="session:recent-"]')
  // 同一条会话和草稿分别出现在普通工作区、最近项目和最近会话中。
  const newInChild = button('New session in Child', workspaceLabel)
  const plus = () => newInChild.evaluate(el => [getComputedStyle(el).opacity, getComputedStyle(el).pointerEvents])
  await away()
  assert.deepEqual(await plus(), ['0', 'none'])
  await workspaceLabel.hover()
  assert.deepEqual(await plus(), ['1', 'auto'])
  await newInChild.click({ button: 'middle' })
  assert.equal(await recent.count(), 1)
  await newInChild.click()
  const local = session(original.locator('..'))
  await local.nth(1).waitFor()
  await childSession.nth(1).waitFor()
  await recent.nth(1).waitFor()
  await away()
  await settleRows()
  const nativeLayout = await sessionLayout(original.getByRole('treeitem'), local)
  assert.deepEqual(await sessionLayout(recentProject.getByRole('treeitem'), childSession), nativeLayout)
  const recentHeading = group('Recent sessions')
  assert.equal(await local.locator('.wo-workspace-label').count(), 0)
  assert.equal(await childSession.locator('.wo-workspace-label').count(), 0)
  await checkRecentGroup(recentHeading, recent, nativeLayout)
  const blankId = await main.getAttribute('data-conversation-session')
  const unsent = page.locator(`[data-row-key="session:recent:${blankId}"]`)
  const pencil = unsent.getByRole('img', { name: 'Draft', exact: true })
  const preview = text('Draft · First line', unsent)
  await editor.pressSequentially('First line')
  await editor.press('Shift+Enter')
  await editor.pressSequentially('Second line')
  await preview.waitFor()
  await recent.nth(1).click()
  await childSession.nth(1).waitFor({ state: 'detached' })
  await preview.waitFor()
  assert.equal(await unsent.getAttribute('aria-selected'), 'false')
  await pencil.waitFor()
  assert.equal(await button('Pin session', unsent).count(), 0)
  assert.equal(await other.locator(`[data-row-key="session:recent:${blankId}"]`).count(), 0)
  await unsent.click()
  await editor.filter({ hasText: 'Second line' }).waitFor()
  assert.equal(await main.getAttribute('data-conversation-session'), blankId)
  await recent.nth(1).click()
  await childSession.nth(1).waitFor({ state: 'detached' })
  await newInChild.focus()
  assert.deepEqual(await plus(), ['1', 'auto'])
  await newInChild.press('Enter')
  await editor.filter({ hasText: 'Second line' }).waitFor()
  assert.equal(await main.getAttribute('data-conversation-session'), blankId)
  await editor.press('Control+a')
  await editor.press('Backspace')
  await editor.press('Space')
  await text('New Session', unsent).waitFor()
  assert.equal(await pencil.count(), 0, '纯空白不标记草稿')
  await recent.nth(1).click()
  await unsent.waitFor({ state: 'detached' })
  await workspaceLabel.hover()
  await newInChild.click()
  await unsent.waitFor()
  await editor.evaluate(el => {
    const clipboardData = new DataTransfer()
    clipboardData.items.add(new File(['sample'], 'note.txt', { type: 'text/plain' }))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  })
  const attachment = text('Draft · Attachment', unsent)
  await attachment.waitFor()
  await recent.nth(1).click()
  await childSession.nth(1).waitFor({ state: 'detached' })
  await away()
  await pencil.waitFor()
  await attachment.click()
  await button('Remove file note.txt', main).waitFor()
  await button('Remove file note.txt', main).click()
  await text('New Session', unsent).waitFor()
  await pencil.waitFor({ state: 'detached' })
  console.log('草稿首行预览、切换保留、空白隐藏、附件恢复和组头新建复用通过')
  await away()
  assert.equal(await recent.count(), 2)
  await settleRows()
  // 切换草稿会移动上方的行，先让键盘聚焦完成滚动，再比较折叠前后的坐标。
  await recentHeading.focus()
  const expandedBox = await recentHeading.boundingBox()
  await recentHeading.press('Space')
  await recent.first().waitFor({ state: 'detached' })
  await settleRows()
  assert.deepEqual(await recentHeading.boundingBox(), expandedBox, '收起最近会话时标题不能跳动')
  await recentHeading.press('Space')
  await recent.nth(1).waitFor()
  await recent.first().hover()
  await dismiss.click()
  await recent.nth(1).waitFor({ state: 'detached' })
  assert.equal(await workspaceLabel.innerText(), 'Child')
  assert.ok(await isCornerLabel(workspaceLabel))
  console.log('最近会话工作区角标、连续组头与竖线、主题切换和移除后恢复角标通过')
  await recent.first().click()
  await childSession.nth(1).waitFor({ state: 'detached' })
  await childSession.click({ button: 'middle' })
  await copy.getByRole('treeitem').click({ button: 'middle' })
  const remoteSession = other.locator('[data-row-key^="session:recent:"]')
  await checkWorkspaceLabel(remoteSession.locator('.wo-workspace-label'), 12)
  const remoteMain = other.locator('[data-slot="main"] [data-conversation-session]:visible')
  const activeSessions = () => remoteMain.evaluateAll(rows => rows.map(row => row.dataset.conversationSession))
  const beforeDismiss = await activeSessions()
  assert.equal(await remoteSession.getAttribute('aria-selected'), 'false')
  await remoteSession.click({ button: 'middle' })
  await text('Sessions with new activity will appear here').waitFor()
  assert.deepEqual(await activeSessions(), beforeDismiss)
  assert.equal(await childSession.getAttribute('aria-selected'), 'true')
  await recentProject.getByRole('treeitem').click({ button: 'middle' })
  await text('Projects with new activity will appear here', other).waitFor()
  assert.equal(await row('Child', other).count(), 2)
  await recentProject.waitFor({ state: 'detached' })
  assert.ok(await session(page).count() >= 1)
  console.log('中键移除最近项目、会话和草稿，原行保留且两端同步通过')

  // 菜单打开后另一设备删除了选中的副本，失效的批量移动不能影响其余单行动作。
  await row('Folder 0').locator('[role=treeitem]').click({ modifiers: ['Control'] })
  await copy.getByRole('checkbox').check()
  await row('Folder 0').locator('[role=treeitem]').click({ button: 'right' })
  await menu('Move to group').waitFor()
  await otherCopy.locator('[role=treeitem]').click({ button: 'right' })
  await other.getByRole('menuitem', { name: 'Delete copy' }).click()
  await copy.waitFor({ state: 'detached' })
  await text('1 selected').waitFor()
  await menu('Move to group').waitFor({ state: 'detached' })
  assert.ok(await menu('Pin workspace').isVisible())
  await button('Cancel', page.locator('.wo-selection')).click()
  await row('Child', other).nth(1).waitFor({ state: 'detached' })
  console.log('跨浏览器共享、从副本创建、最近列表独立移除及删除副本通过')

  // 动画移动的是带 data-row-key 的原生行，测量和拖动前都要等行稳定。
  async function settleRows() {
    await page.locator('.wo-tree').evaluate(area => Promise.allSettled(area.getAnimations({ subtree: true })
      .filter(a => a.effect.getComputedTiming().endTime !== Infinity).map(a => a.finished)))
  }
  async function dragWorkspace(name, target, targetPosition) {
    await settleRows()
    await group('DSH开发').evaluate(el => el.scrollIntoView({ block: 'start' }))
    const [drop] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/workspace-groups') && r.request().method() === 'POST'
        && r.request().postDataJSON().action.drag),
      row(name).locator('[role=treeitem]').dragTo(target, { sourcePosition: { x: 52, y: 16 }, targetPosition }),
    ])
    assert.equal(drop.status(), 200)
    return snapshot()
  }
  const parent = await row('Parent').getAttribute('data-position')
  const saved = await dragWorkspace('Parent', development)
  const target = saved.nodes.find(node => node.title === 'DSH开发')
  assert.equal(saved.nodes.find(node => node.id === parent).parent, target.id)
  assert.equal(saved.nodes.filter(node => node.parent === target.id).length, 3)
  assert.equal(saved.order, 'updated')
  await checkOrders(false, false)

  // 另一端已改用手动排序。本页跨组拖动不能套用对端偏好，同级调序仍须切换。
  await button('View options', other).click()
  const [orderChange] = await Promise.all([
    other.waitForResponse(r => r.url().endsWith('/api/workspace-groups') && r.request().method() === 'POST'
      && r.request().postDataJSON().action.type === 'order'),
    other.getByRole('menuitem', { name: 'Manual', exact: true }).last().click(),
  ])
  assert.equal(orderChange.status(), 200)
  await other.close()
  const moved = await dragWorkspace('Sibling', development)
  assert.equal(moved.nodes.filter(node => node.parent === target.id).length, 4)
  assert.equal(moved.order, 'manual')
  await checkOrders(false, false)
  const reordered = await dragWorkspace('Parent', row('Child'), { x: 56, y: 4 })
  const children = reordered.nodes.filter(node => node.parent === target.id).map(node => node.id)
  assert.equal(children[children.indexOf(parent) + 1], await row('Child').getAttribute('data-position'))
  await checkOrders(false, true)
  console.log('跨组拖动保留本页和另一端各自的排序，同级调序切到手动通过')
  await group('DSH开发').click()
  await row('Child').waitFor({ state: 'detached' })
  await button('Search sessions').click()
  await page.locator('[data-sidebar-workspace-header] input').fill('Order verified')
  await page.locator('[data-sidebar-list-area]').getByRole('treeitem').filter({ hasText: 'Order verified.' }).first().click()
  await row('Child').waitFor()
  const chat = session(page).filter({ hasText: 'Order verified.' }).first()
  await chat.click({ button: 'right' })
  await menu('Archive session').click()
  await chat.waitFor({ state: 'detached' })
  await option('Archived only')
  await chat.waitFor()
  assert.equal(await group('Recent projects').count(), 0)
  assert.equal(await group('浏览器插件').count(), 0)
  await chat.click({ button: 'right' })
  await menu('Unarchive session').click()
  await chat.waitFor({ state: 'detached' })
  await option('Hide archived')
  await group('浏览器插件').waitFor()
  console.log('搜索定位、折叠祖先展开、归档筛选和恢复通过')
  await group('DSH开发').click({ button: 'right' })
  await menu('Delete group').click()
  await button('Confirm').click()
  await group('DSH开发').waitFor({ state: 'detached' })
  await row('Child').waitFor()
  await row('Other').waitFor()
  const stale = await page.evaluate(async revision => (await fetch(new URL('api/workspace-groups', document.baseURI), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision, action: { type: 'create', parent: null, title: 'stale' } }),
  })).status, saved.revision)
  assert.equal(stale, 409)
  await page.reload()
  await group('浏览器插件').waitFor()
  assert.equal(await group('stale').count(), 0)
  await group('浏览器插件').press('Shift+F10')
  await menu('New subgroup…').click()
  await enterName('Nested')
  await group('Nested').click({ button: 'right' })
  await menu('Rename group').click()
  await enterName('Subgroup')
  await group('浏览器插件').click()
  await group('Subgroup').waitFor({ state: 'detached' })
  await group('浏览器插件').click()
  await group('Subgroup').waitFor()
  // 模拟写入失败。折叠仅在当前页生效，重连不能把它当成 Host 已保存的偏好。
  const failWrite = async route => {
    if (route.request().method() === 'POST') await route.fulfill({ status: 503 })
    else await route.continue()
  }
  const retry = button('Retry', page.locator('.wo-tree'))
  await page.route('**/api/workspace-groups', failWrite)
  await group('浏览器插件').click()
  await retry.waitFor()
  await group('Subgroup').waitFor({ state: 'detached' })
  await retry.click()
  await page.locator('.wo-tree [role=status]').waitFor({ state: 'detached' })
  assert.equal((await snapshot()).nodes.find(item => item.title === '浏览器插件').expanded, true)
  assert.equal(await group('浏览器插件').getAttribute('aria-expanded'), 'false')
  // 断线前未保存的置顶在恢复连接后仍不得出现。
  await group('浏览器插件').hover()
  await button('Pin group', group('浏览器插件')).click()
  await retry.waitFor()
  await page.unroute('**/api/workspace-groups', failWrite)
  await retry.click()
  await page.locator('.wo-tree [role=status]').waitFor({ state: 'detached' })
  assert.equal((await snapshot()).nodes.find(item => item.title === '浏览器插件').pinned, false)
  await group('浏览器插件').click()
  await group('Subgroup').waitFor()
  console.log('写入失败与重连恢复通过')
  if (codexPath) {
    // 使用真实来源插件的归组与菜单，用隔离的目录响应代替个人 Codex 服务。
    const longName = 'A workspace with a long name that does not fit in the sidebar'
    const projects = [{ id: 'sample', name: 'CodexChild', roots: [{ path: codexPath }] },
      { id: 'other', name: longName, roots: [{ path: codexPath + '/second' }] }]
    const now = Math.floor(Date.now() / 1000)
    const threads = [1, 0, 1, 1, 0, 0].map((project, i) => ({
      id: 'chat-' + i, name: 'Chat ' + i, updatedAt: now - i, projectId: projects[project].id, cwd: projects[project].roots[0].path,
    }))
    await page.context().route('**/api/codex/catalog*', route => route.fulfill({ json: {
      projects, threads, workspacePaths: {}, complete: true,
    } }))
    await page.context().route('**/api/codex/archived*', route => route.fulfill({ json: { threads: [], workspacePaths: {} } }))
    await page.context().route('**/api/acp/sessions*', route => route.fulfill({ json: {
      sessions: [{ sessionId: 'acp-id', cwd: codexPath, title: 'ACP session', updatedAt: new Date(1000).toISOString() }],
    } }))
    async function openMode(mode) {
      const address = new URL(page.url())
      address.searchParams.set('mode', mode)
      const tab = await page.context().newPage()
      tab.setDefaultTimeout(10000)
      tab.on('pageerror', error => errors.push(error.stack ?? error.message))
      await tab.goto(address.href)
      await group('浏览器插件', tab).waitFor()
      return tab
    }
    const codex = await openMode('codex')
    const section = codex.locator('[data-wo-recent]')
    const chats = session(section)
    const names = section.locator('.wo-workspace-label')
    await chats.nth(4).waitFor()
    assert.ok(await isCornerLabel(names.last()))
    assert.deepEqual(await names.allTextContents(), [longName, 'CodexChild', longName, 'CodexChild'])
    await checkWorkspaceLabel(names.first(), 12, true)
    await checkWorkspaceLabel(names.nth(2), 16, true)
    // 两条单独会话后紧跟长组头，角标应落在原生标题之间，悬停时也不遮挡操作图标。
    await chats.first().hover()
    const layout = await sessionLayout(group('Recent sessions', codex), chats)
    assert.deepEqual(layout.slice(0, 2), nativeLayout, '角标不改变原生会话行距')
    const clear = await chats.evaluateAll(([first, second, third]) => {
      const label = row => row.querySelector('.wo-workspace-label').getBoundingClientRect()
      const title = row => row.children[1].getBoundingClientRect()
      const icons = [...first.querySelectorAll('button svg')].filter(icon => !icon.closest('.wo-workspace-label') && icon.getClientRects().length)
      return icons.length > 0 && icons.every(icon => icon.getBoundingClientRect().bottom <= label(first).top)
        && title(first).bottom <= label(first).top && label(first).bottom <= title(second).top
        && title(second).bottom <= label(second).top && label(second).bottom < label(third).top
    })
    assert.ok(clear, '角标与标题、悬停操作及下一组组头不能重叠')
    const more = section.locator('[data-row-key="overflow:recent"]')
    await more.click()
    await chats.nth(5).waitFor()
    assert.deepEqual(await chats.evaluateAll(rows => rows.map(row => row.dataset.rowKey)),
      threads.map(thread => 'session:recent:' + thread.id))
    assert.deepEqual(await names.allTextContents(), [longName, 'CodexChild', longName, 'CodexChild'])
    assert.equal(await isCornerLabel(names.last()), false)
    await chats.nth(1).click({ button: 'middle' })
    await chats.nth(5).waitFor({ state: 'detached' })
    assert.deepEqual(await names.allTextContents(), [longName, 'CodexChild'])
    console.log('最近会话按活动时间排列，长名省略、显示更多和移除后合并相邻标签通过')
    // 从同一份最近列表进入两个真实项目，第二次新建不能覆盖第一个项目的未发送内容。
    const composer = codex.locator('[data-slot="main"] [data-composer-input][contenteditable="true"]:visible')
    const newDraft = async name => {
      const label = names.filter({ hasText: name }).first()
      await label.hover()
      await button('New session in ' + name, label).click()
      await text('New Session', chats).waitFor()
      assert.equal(await chats.filter({ has: text('New Session', codex) }).getAttribute('aria-description'), name)
    }
    await newDraft(longName)
    await composer.pressSequentially('Codex draft')
    const codexDraft = text('Draft · Codex draft', section)
    await codexDraft.waitFor()
    await newDraft('CodexChild')
    await codexDraft.waitFor()
    await codex.reload()
    await section.getByRole('img', { name: 'Draft', exact: true }).waitFor()
    await codexDraft.click()
    await composer.filter({ hasText: 'Codex draft' }).waitFor()
    await text('New Session', chats).waitFor({ state: 'detached' })
    console.log('Codex 跨项目新建、切走空草稿和继续编辑通过')
    const project = row('CodexChild', codex).filter({ has: codex.locator('button[aria-pressed]') })
    await project.hover()
    await button('Pin workspace', project).click()
    await row('Child').locator('button[aria-pressed=true]').waitFor()
    const aggregate = await openMode('aggregate')
    await row('Child', aggregate).locator('button[aria-pressed=true]').waitFor()
    await button('View options', aggregate).click()
    await text('Agents', aggregate).waitFor()
    assert.equal(await aggregate.getByRole('menuitem', { name: 'By group', exact: true }).count(), 1)
    await aggregate.keyboard.press('Escape')
    // 聚合页的角标和组头都应先选来源。取消时不切换会话，选定后只复用该来源的草稿。
    const recentRows = aggregate.locator('[data-wo-recent]')
    const target = recentRows.locator('.wo-workspace-label').filter({ hasText: longName }).first()
    const create = button('New session in ' + longName, target)
    const source = name => aggregate.getByRole('menuitem', { name, exact: true })
    const active = aggregate.locator('[data-slot="main"] [data-conversation-session]:visible')
    const before = await active.getAttribute('data-conversation-session')
    await target.hover()
    await create.click()
    await source('Codex').waitFor()
    await source('DSH').hover()
    await source('Sample').waitFor()
    assert.equal(await create.evaluate(el => getComputedStyle(el).opacity), '1', '移入来源菜单时保留新建按钮')
    await aggregate.keyboard.press('Escape')
    await source('Codex').waitFor({ state: 'detached' })
    assert.equal(await active.getAttribute('data-conversation-session'), before)
    await create.press('Enter')
    await source('Codex').click()
    const selected = recentRows.locator('[aria-selected=true]').filter({ has: text('New Session', aggregate) })
    await selected.waitFor()
    assert.equal(await selected.getAttribute('aria-description'), longName)
    const codexKey = await selected.getAttribute('data-row-key')
    assert.match(codexKey, /^session:recent:codex:/)
    await target.hover()
    await create.click()
    await source('DSH').click()
    await selected.and(aggregate.locator('[data-row-key^="session:recent:session-"]')).waitFor()
    assert.equal(await selected.getAttribute('aria-description'), longName)
    await target.hover()
    await create.click()
    await source('Codex').click()
    await selected.and(aggregate.locator(`[data-row-key="${codexKey}"]`)).waitFor()
    console.log('聚合页最近会话标签选择来源、取消和切换草稿通过')
    const acp = await openMode('acp:sample')
    await row('Child', acp).locator('button[aria-pressed=true]').waitFor()
    await project.getByRole('treeitem').click({ button: 'right' })
    await codex.getByRole('menuitem', { name: 'Archive workspace', exact: true }).click()
    await project.waitFor({ state: 'detached' })
    for (const owner of [page, aggregate, acp]) await row('Child', owner).first().waitFor({ state: 'detached' })
    assert.equal(await names.filter({ hasText: 'CodexChild' }).count(), 0)
    await button('View options', codex).click()
    await codex.getByRole('menuitem', { name: 'Archived workspaces only' }).click()
    await project.getByRole('img', { name: 'Archived workspace', exact: true }).waitFor()
    await project.hover()
    await button('New session in CodexChild', project).click()
    await project.waitFor({ state: 'detached' })
    for (const owner of [page, aggregate, acp]) await row('Child', owner).locator('button[aria-pressed=true]').waitFor()
    await acp.close()
    await codex.close()
    await aggregate.close()
    console.log('Codex、ACP、聚合和原生页面共享分组、置顶和归档，保留 Agents 菜单，Codex 新建后恢复')
  }
  if (!codexPath) {
    // 翻译函数的引用在切换语言后仍相同，复用标题时也应更新原生菜单和插件按钮。
    await button('Account menu').click()
    await menu('Settings').click()
    const settings = page.locator('[data-shortcut-modal=settings]')
    await button('General', settings).click()
    await button('English', settings).click()
    await menu('中文').click()
    await row('Other').locator('button[aria-label="置顶工作区"]').waitFor({ state: 'attached' })
    await row('Other').locator('button[aria-label="在“Other”中新建会话"]').waitFor({ state: 'attached' })
    await button('中文', settings).click()
    await menu('English').click()
    await page.keyboard.press('Escape')
    await row('Other').locator('button[aria-label="Pin workspace"]').waitFor({ state: 'attached' })
    const toggle = await openPluginSwitch(page)
    await toggle.click()
    await page.locator('.wo-tree').waitFor({ state: 'detached' })
    await toggle.click()
    await group('Subgroup').waitFor()
    console.log('停用并重新启用后恢复分组与嵌套位置')
    await page.reload()
    await group('Subgroup').waitFor()
  }
  await option('WorkSpace')
  await text('Other').first().waitFor()
  assert.equal(await page.locator('.wo-tree').count(), 0)
  console.log('跨分组拖动、删除提升、冲突拒绝、刷新和退出逻辑视图通过')
}
