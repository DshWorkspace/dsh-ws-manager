import assert from 'node:assert/strict'
import { checkWorkspaceActions, openPluginSwitch, testGroups } from './group-web.mjs'
import { testSubscriptions } from './subscriptions-web.mjs'
import { testArchive } from './archive-web.mjs'
import { testPicker } from './picker-web.mjs'
import { testSections } from './sections-web.mjs'
import { testSectionSync } from './section-sync-web.mjs'
import { testSessionTabs } from './tab-web.mjs'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { chromium, firefox } from 'playwright-core'
import pkg from '../package.json' with { type: 'json' }

const root = resolve(import.meta.dirname, '..')
const runtime = join(root, '.runtime')
const dsh = process.env.DSH_BIN ?? 'dsh'
const pulse = process.env.DSH_PULSE_PLUGIN
const codex = process.env.DSH_CODEX_PLUGIN
const reply = Promise.withResolvers()
let holdReplies = Boolean(pulse)
const artifact = join(root, 'artifacts', `${pkg.name}-${pkg.version}.tgz`)

async function seed(home) {
  const entries = ['Parent', 'Other', 'Parent/Child', 'Parent/Sibling', ...Array.from({ length: 32 }, (_, i) => 'Folder ' + i), 'Twin', 'Alias', 'Twin/Descendant']
  if (process.argv.includes('--picker')) entries.push('First/App', 'Second/App')
  if (process.argv.includes('--single')) entries.length = 1
  const workspaces = {}
  const time = new Date().toISOString()
  for (const name of entries) {
    // 原生登记拒绝完全相同的路径，两个拼写不同但分组时等价的目录也能覆盖父级选择。
    const path = name === 'Alias' ? join(home, 'Twin') + '/' : join(home, name)
    await mkdir(path, { recursive: true })
    workspaces[randomUUID()] = { path, title: name.split('/').at(-1), sessionIds: [], createdAt: time, updatedAt: time }
  }
  const workspaceIds = Object.keys(workspaces)
  await mkdir(join(home, 'storages'))
  await writeFile(join(home, 'storages', 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, workspaceIds, defaultWorkspaceId: workspaceIds[0], pinnedSessionIds: [], archivedSessionIds: [] },
    tables: { workspaces },
  }))
  return workspaceIds
}

// 所有回复来自回环地址。由 DSH 自己创建和更新会话，测试不需要用户凭据。
const model = createServer(async (request, response) => {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const { stream } = JSON.parse(Buffer.concat(chunks).toString() || '{}')
  const message = { id: randomUUID(), type: 'message', role: 'assistant', model: 'deepseek-v4-flash', usage: { input_tokens: 2, output_tokens: 1 } }
  if (!stream) {
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      ...message, content: [{ type: 'text', text: 'Order fixture' }], stop_reason: 'end_turn',
    }))
    return
  }
  if (holdReplies) await reply.promise
  response.writeHead(200, { 'content-type': 'text/event-stream' }).end([
    { type: 'message_start', message: { ...message, content: [] } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Order verified.' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''))
})

await mkdir(runtime, { recursive: true })
process.env.TMPDIR = runtime
const home = await mkdtemp(join(runtime, 'web-'))
model.listen(0, '127.0.0.1')
await once(model, 'listening')
const env = { ...process.env, DSH_HOME: home, HOME: home, XDG_CACHE_HOME: join(home, '.cache'),
  DEEPSEEK_API_KEY: 'test-local-model', DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + model.address().port }
let host, exited, browser, page
const errors = []

try {
  const workspaceIds = await seed(home)
  const plugins = [artifact]
  if (process.argv.includes('--tabs')) {
    const tab = resolve(process.env.DSH_TAB_PLUGIN)
    if (process.argv.includes('--tab-first')) plugins.unshift(tab)
    else plugins.push(tab)
  }
  if (pulse) plugins.push(resolve(pulse))
  if (codex) {
    if (process.argv.includes('--codex-first')) plugins.unshift(resolve(codex))
    else plugins.push(resolve(codex))
    env.CODEX_HOME = home
    env.DSH_CODEX_SOCKET = join(home, 'offline.sock')
  }
  await promisify(execFile)(dsh, ['plugin', '--profile', 'web', 'add', ...plugins, '--store-dir', join(home, 'pnpm-store')],
    { env: codex ? { ...env, pnpm_config_ignore_scripts: 'true' } : env, cwd: home, timeout: 45_000 })
  if (codex) {
    const folder = join(home, 'profiles', 'web', 'dsh-codex')
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'acp-settings.json'), JSON.stringify({
      revision: 1, agents: [{ id: 'sample', name: 'Sample', command: process.execPath, args: ['--version'] }],
    }))
  }
  host = spawn(dsh, ['web', '--no-open', '--host', '127.0.0.1', '--port', process.env.DSH_PORT ?? '0'],
    { env, cwd: home, stdio: ['ignore', 'pipe', 'inherit'] })
  exited = once(host, 'close')
  let url
  for await (const line of createInterface({ input: host.stdout, signal: AbortSignal.timeout(30000) })) {
    if (line.startsWith('dsh web: ')) { url = line.slice('dsh web: '.length); break }
  }
  assert.ok(url, 'DSH 未启动')
  browser = process.env.FIREFOX_BIN && (process.argv.includes('--subscriptions') || process.argv.includes('--section-sync'))
    ? await firefox.launch({ executablePath: process.env.FIREFOX_BIN, env, headless: true })
    : await chromium.launch({ executablePath: process.env.CHROMIUM_BIN, env, headless: true })
  const context = await browser.newContext({ viewport: { width: 1400, height: 960 }, locale: 'en-US' })
  page = await context.newPage()
  page.setDefaultTimeout(8000)
  page.on('pageerror', error => errors.push(error.stack ?? error.message))
  page.on('console', msg => {
    if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource:')) errors.push(msg.text())
  })
  await page.route('**/*', route => new URL(route.request().url()).origin === new URL(url).origin ? route.continue() : route.abort())
  await page.goto(url)
  const button = (name, parent = page) => parent.getByRole('button', { name, exact: true })
  async function checkOrders(sessionManual, workspaceManual) {
    await button('View options').click()
    const manual = page.getByRole('menuitem', { name: 'Manual', exact: true })
    await manual.first().waitFor()
    for (const [index, checked] of [sessionManual, workspaceManual].entries()) {
      await manual.nth(index).locator('[data-icon="dsw-icon-check-outline-regular"]').waitFor({ state: checked ? 'attached' : 'detached' })
    }
    const checks = await manual.evaluateAll(items => items.map(item => !!item.querySelector('[data-icon="dsw-icon-check-outline-regular"]')))
    assert.deepEqual(checks, [sessionManual, workspaceManual])
    await page.keyboard.press('Escape')
  }
  await button('Continue').click()
  if (process.argv.includes('--sections')) {
    await testSections(page, button, codex, errors)
  } else if (process.argv.includes('--section-sync')) {
    assert.ok(pulse, '请用 DSH_PULSE_PLUGIN 指定支持分组计数的 Pulse 安装包')
    await testSectionSync(page, button, reply.resolve)
  } else if (process.argv.includes('--subscriptions')) {
    await testSubscriptions(page, url, errors)
  } else if (process.argv.includes('--picker')) {
    await testPicker(browser, page, url, errors, codex, workspaceIds.length === 1)
  } else if (process.argv.includes('--tabs')) {
    await testSessionTabs(browser, page, url, errors)
  } else if (process.argv.includes('--archive')) {
    holdReplies = true
    await testArchive(browser, page, url, errors, reply.resolve)
  } else if (process.argv.includes('--stability') || process.argv.includes('--recency')) {
    holdReplies = false
    await testStability(url, button)
  } else if (process.argv.includes('--groups')) {
    await testGroups(browser, page, url, errors, codex && join(home, 'Parent/Child'), checkOrders)
  } else {
    await testNative(workspaceIds, button, checkOrders)
  }
  assert.deepEqual(errors, [])
} catch (error) {
  console.error(errors, await page?.locator('body').innerText({ timeout: 1000 }).catch(() => ''))
  throw error
} finally {
  reply.resolve()
  await browser?.close()
  if (host?.exitCode === null) host.kill()
  await exited
  model.closeAllConnections()
  await new Promise(resolve => model.close(resolve))
  await rm(home, { recursive: true, force: true })
}

/** 在另一页面真正发送消息，浏览页只通过 DSH 的订阅接收更新。 */
async function testStability(url, button) {
  const writer = await browser.newPage({ viewport: { width: 1200, height: 840 }, locale: 'en-US' })
  writer.setDefaultTimeout(10000)
  writer.on('pageerror', error => errors.push(error.stack ?? error.message))
  await writer.goto(url)
  const start = button('Continue', writer)
  await start.or(writer.locator('[data-row-key^="workspace:"]')).first().waitFor()
  if (await start.isVisible()) await start.click()
  const main = writer.locator('[data-slot="main"] [data-conversation-session]:visible')
  const editor = main.locator('[data-composer-input][contenteditable="true"]:visible')
  const ids = new Map()
  async function send(name, turn) {
    const previous = await main.getAttribute('data-conversation-session')
    const row = writer.locator('[data-row-key^="workspace:"]').filter({ hasText: name })
    if (!turn) {
      await row.hover()
      await button('New session in ' + name, row).click()
    } else {
      if (await row.getAttribute('aria-expanded') === 'false') await row.click()
      await writer.locator('[data-row-key="session:' + ids.get(name) + '"]').click()
    }
    // 首次在默认目录点击新建会复用初始空草稿。选择其他目录时也要等编辑器完成切换。
    if (ids.size) await main.and(writer.locator(':not([data-conversation-session="' + previous + '"])')).waitFor()
    else await button('Choose workspace', writer).filter({ hasText: name }).waitFor()
    await editor.pressSequentially(name + turn)
    // 正文早于已读回执出现。先等发送页确认已读，否则未读行也会让最近列表自动展开。
    const read = !holdReplies && process.argv.includes('--recency') && writer.waitForResponse('**/api/sessionStatus/mark')
    await button('Send message', main).click()
    if (holdReplies) await button('Stop generating', main).waitFor()
    else await main.getByText('Order verified.', { exact: true }).nth(turn).waitFor()
    if (read) assert.ok((await read).ok())
    ids.set(name, await main.getAttribute('data-conversation-session'))
  }
  // 两页默认共用 Parent 草稿。浏览页先切到独立目录，发送页首发后选择器仍应可见。
  const choose = button('Choose workspace')
  await choose.click()
  await page.getByRole('menuitem', { name: 'Sibling', exact: true }).click()
  await choose.filter({ hasText: 'Sibling' }).waitFor()
  for (const name of ['By group', 'Recent sessions']) {
    await button('View options').click()
    await page.getByRole('menuitem', { name, exact: true }).click()
  }
  const away = () => page.mouse.move(950, 520)
  const recent = page.locator('[data-row-key^="session:recent:"]')
  const pending = button('Updates')
  const first = name => recent.first().and(page.locator('[aria-description="' + name + '"]')).waitFor()
  const order = () => page.locator('.wo-tree [data-row-key]').evaluateAll(rows => rows.map(row => row.dataset.rowKey))
  async function checkNotice() {
    await pending.waitFor()
    assert.ok(await pending.evaluate(el => {
      const box = el.getBoundingClientRect()
      const title = el.parentElement.getBoundingClientRect()
      const icon = el.querySelector('svg')?.getBoundingClientRect()
      return icon?.width > 0 && getComputedStyle(el).borderTopWidth === '0px'
        && box.left >= title.left && box.right <= title.right + 1 && box.height >= 28
    }), '更新提示应无边框，图标和文字完整显示在标题内，保留工具栏按钮的点击高度')
  }
  await away()
  if (process.argv.includes('--recency')) {
    // 让草稿的创建时间落到首屏外，再编辑并切走。原生分页只额外显示当前草稿。
    await choose.click()
    await page.getByRole('menuitem', { name: 'Child', exact: true }).click()
    await choose.filter({ hasText: 'Child' }).waitFor()
    await away()
    await send('Other', 0)
    await send('Sibling', 0)
    for (let i = 0; i < 10; i++) await send('Parent', 0)
    await recent.nth(5).waitFor()
    const composer = page.locator('[data-slot="main"] [data-composer-input][contenteditable="true"]:visible')
    await composer.pressSequentially('Keep this draft')
    const draft = recent.filter({ hasText: 'Draft · Keep this draft' })
    await draft.waitFor()
    const pencil = draft.getByRole('img', { name: 'Draft', exact: true })
    await pencil.waitFor()
    assert.equal(await recent.first().getAttribute('aria-description'), 'Child', '当前草稿应在第一页首位')
    async function switchAway() {
      await recent.filter({ hasText: 'Order verified.' }).first().click()
      await choose.waitFor({ state: 'hidden' })
      await away()
      await page.waitForTimeout(360)
      await pending.waitFor({ state: 'detached' })
    }
    await switchAway()
    assert.equal(await draft.count(), 1, '刚编辑过的草稿切走后仍应在第一页')
    await pencil.waitFor()
    await first('Child')
    await send('Parent', 0)
    await first('Parent')
    await draft.click()
    await composer.filter({ hasText: 'Keep this draft' }).waitFor()
    await first('Child')
    await switchAway()
    await first('Parent')
    assert.equal(await recent.nth(1).getAttribute('aria-description'), 'Child', '仅打开草稿不能刷新编辑时间')
    // 在另一个页面续发首屏外的旧会话。保持模型不回复，避免结束时的时间更新掩盖错误。
    holdReplies = true
    await send('Other', 1)
    await first('Other')
    assert.equal(await recent.first().getAttribute('data-row-key'), 'session:recent:' + ids.get('Other'))
    const otherSession = page.locator(`[data-row-key="session:recent:${ids.get('Other')}"]`)
    const running = otherSession.getByText('Running', { exact: true })
    await running.waitFor({ state: 'attached' })
    assert.equal(await recent.count(), 5, '续发会话升到首位后应收回自动展开的旧行')
    await pencil.waitFor()
    const followUp = writer.locator(`[data-row-key="session:${ids.get('Other')}"]`)
    await editor.fill('Next question')
    await followUp.getByRole('img', { name: 'Draft', exact: true }).waitFor()
    assert.equal(await followUp.getByText('Running', { exact: true }).count(), 1, '编辑下一条消息保留运行状态')
    await editor.fill('')
    await followUp.getByRole('img', { name: 'Draft', exact: true }).waitFor({ state: 'detached' })
    const more = page.locator('[data-row-key="overflow:recent"]')
    await more.click()
    await away()
    await page.waitForTimeout(360)
    assert.equal(await recent.count(), 10)
    await send('Sibling', 1)
    await recent.nth(1).and(page.locator('[aria-description="Other"], [aria-description="Sibling"]')).waitFor()
    assert.deepEqual(await recent.evaluateAll(rows => rows.slice(0, 2).map(row => row.getAttribute('aria-description')).sort()),
      ['Other', 'Sibling'])
    assert.equal(await recent.count(), 10, '第二次自动展开收回后仍保留手动展开的一页')
    // 手动收起时第九行仍是当前会话，切回前五行后才可以恢复默认条数。
    const selected = page.locator('[aria-selected=true]')
    await recent.nth(8).click()
    await recent.nth(8).and(selected).waitFor()
    await more.click()
    await more.and(page.locator('[aria-expanded=true]')).click()
    await recent.nth(9).waitFor({ state: 'detached' })
    assert.equal(await recent.count(), 9)
    assert.ok(await recent.nth(8).and(selected).isVisible())
    await recent.nth(2).click()
    await away()
    await recent.nth(5).waitFor({ state: 'detached' })
    assert.equal(await recent.count(), 5)
    reply.resolve()
    await main.getByText('Order verified.', { exact: true }).nth(1).waitFor()
    // 另一会话的回复、分页和选择变化之后，原行仍要收到运行结束通知。
    await running.waitFor({ state: 'detached' })
    await otherSession.waitFor()
    await writer.close()
    console.log('旧草稿编辑后切走仍在首页，重新打开不改变编辑时间，续发旧会话提前并收回多余自动展开通过')
    return
  }
  await send('Parent', 0)
  const choices = page.getByRole('menuitem')
  await choose.click()
  await choices.first().waitFor()
  const initial = await choices.allTextContents()
  assert.equal(initial[0], 'Parent')
  await send('Other', 0)
  await first('Other')
  assert.deepEqual(await choices.allTextContents(), initial, '后台活动不能让选择器内的工作区跳位')
  await page.keyboard.press('Escape')
  await choose.click()
  assert.equal(await choices.first().innerText(), 'Other', '重开选择器应使用最新工作区顺序')
  await page.keyboard.press('Escape')
  console.log('工作区选择器打开期间保序、重开更新通过')
  await recent.nth(1).hover()
  const before = await order()
  await send('Parent', 1)
  await checkNotice()
  assert.deepEqual(await order(), before)
  await away()
  await recent.first().hover()
  await page.waitForTimeout(360)
  assert.deepEqual(await order(), before, '短暂移出后返回不能重排')
  await pending.hover()
  await page.getByText('Apply latest order', { exact: true }).waitFor()
  await pending.click()
  await first('Parent')
  assert.notDeepEqual(await order(), before)
  await pending.waitFor({ state: 'detached' })

  await recent.first().click({ button: 'right' })
  await page.getByRole('menu').waitFor()
  await away()
  await send('Other', 1)
  await pending.waitFor()
  await first('Parent')
  await page.keyboard.press('Escape')
  await page.locator('.wo-group').press('Tab')
  await page.waitForTimeout(360)
  await first('Parent')
  await page.locator('[data-slot="main"] [data-composer-input][contenteditable="true"]:visible').click()
  await first('Other')
  await pending.waitFor({ state: 'detached' })

  await page.setViewportSize({ width: 412, height: 844 })
  const open = page.locator('[data-sidebar-opener]')
  await open.click()
  const drawer = page.locator('[data-shortcut-modal=sidebar][aria-modal=true]')
  await drawer.waitFor()
  await send('Parent', 2)
  await checkNotice()
  await first('Other')
  await drawer.locator('[data-sidebar-toggle]').click()
  await open.click()
  await drawer.waitFor()
  await first('Parent')
  await pending.waitFor({ state: 'detached' })
  await drawer.locator('[data-sidebar-toggle]').click()
  await page.setViewportSize({ width: 1400, height: 960 })
  await away()
  // 同时运行三轮，Host 仍正常发布会话元数据，模型回复统一在断言之后发出。
  holdReplies = true
  await send('Parent', 0)
  await send('Other', 0)
  await send('Parent', 0)
  await recent.nth(4).waitFor()
  await pending.waitFor({ state: 'detached' })
  assert.deepEqual(await recent.evaluateAll(rows => rows.map(row => row.getAttribute('aria-description'))),
    ['Parent', 'Parent', 'Other', 'Parent', 'Other'])
  reply.resolve()
  await main.getByText('Order verified.', { exact: true }).waitFor()
  await writer.close()
  console.log('跨页面活动、两层保序、立即刷新、移出恢复、菜单、键盘、抽屉重开与运行中项目归拢通过')
}

async function testNative(workspaceIds, button, checkOrders) {
  const row = name => page.locator('[data-row-key^="workspace:"]').filter({ has: page.getByText(name, { exact: true }) })
  const other = row('Other')
  const parent = row('Parent')
  const child = row('Child')
  const pin = (row, active = false) => row.locator(`button[aria-pressed="${active}"]`)
  async function checkPin(workspace, active) {
    const action = pin(workspace, active)
    const icon = active ? 'fill' : 'outline'
    await action.locator(`[data-icon="dsw-icon-pin-${icon}-regular"]`).waitFor()
    await workspace.evaluate(node => Promise.allSettled(node.getAnimations().map(animation => animation.finished)))
    const { offset, right, reachable } = await action.evaluate(button => {
      const { x, y, width, height } = button.getBoundingClientRect()
      const row = button.closest('[data-row-key]').getBoundingClientRect()
      return {
        offset: y + height / 2 - row.y - row.height / 2,
        right: row.right - x - width / 2,
        reachable: button.contains(document.elementFromPoint(x + width / 2, y + height / 2)),
      }
    })
    assert.ok(Math.abs(offset) <= 1, `图钉与工作区行的垂直偏差为 ${offset}px`)
    assert.equal(reachable, true)
    return right
  }
  const options = button('View options')
  const order = async (...names) => {
    await page.waitForFunction(names => {
      const rows = [...document.querySelectorAll('[data-row-key^="workspace:"]')]
      return names.every((name, index) => rows[index]?.textContent.trim() === name)
    }, names)
  }
  async function settled() {
    // 等原生列表的行移动动画结束，再读取实际拖放坐标。
    await page.locator('[data-sidebar-list-area]').evaluate(area =>
      Promise.allSettled(area.getAnimations({ subtree: true }).filter(a => a.effect.getComputedTiming().endTime !== Infinity).map(a => a.finished)))
  }
  await order('Parent', 'Other', 'Child', 'Sibling')
  await options.click()
  await page.getByText('Workspace order', { exact: true }).waitFor()
  await page.getByText('Session order', { exact: true }).waitFor()
  assert.equal(await page.getByText('Manual', { exact: true }).count(), 2)
  await page.keyboard.press('Escape')

  await page.mouse.move(900, 600)
  assert.equal(await pin(other).isVisible(), false)
  await other.hover()
  const unpinnedRight = await checkPin(other, false)
  await checkWorkspaceActions(other)
  await pin(other).click()
  await page.mouse.move(900, 600)
  await order('Other', 'Parent', 'Child')
  const pinnedRight = await checkPin(other, true)
  await other.hover()
  assert.equal(await checkPin(other, true), pinnedRight, '悬停时常驻图钉不应横移')
  await checkWorkspaceActions(other)
  assert.equal(unpinnedRight, pinnedRight, '空心与实心图钉应处于同一位置')
  assert.equal(await other.getAttribute('aria-expanded'), 'false')
  await page.reload()
  await order('Other', 'Parent')
  await pin(other, true).press('Enter')
  await order('Parent', 'Other')
  // 刷新后鼠标可能仍悬停在移动中的工作区上，原生菜单和新建按钮也会进入 Tab 顺序。
  await page.mouse.move(900, 600)
  await settled()
  await other.focus()
  await page.keyboard.press('Tab')
  assert.equal(await pin(other).evaluate(el => el === document.activeElement), true)
  await page.keyboard.press('Space')
  await order('Other', 'Parent')
  await other.click({ button: 'right' })
  await page.getByText('Unpin workspace', { exact: true }).click()
  await order('Parent', 'Other')
  await other.hover()
  await button('Workspace actions for Other', other).click()
  await page.getByText('Pin workspace', { exact: true }).click()
  await order('Other', 'Parent')
  const saved = JSON.parse(await readFile(join(home, 'storages', 'workspace.json'), 'utf8'))
  assert.deepEqual(saved.global.workspaceIds, workspaceIds)
  assert.deepEqual(saved.global.pinnedSessionIds, [])

  await options.click()
  await page.getByText('Workspace Tree', { exact: true }).click()
  if (!await child.isVisible()) await parent.click()
  const alias = row('Alias')
  const descendant = row('Descendant')
  await alias.hover()
  await pin(alias).click()
  await order('Other', 'Alias', 'Parent')
  await settled()
  assert.equal(await row('Twin').getAttribute('aria-expanded'), 'true')
  assert.equal(await alias.getAttribute('aria-expanded'), 'false')
  await row('Twin').click()
  await descendant.waitFor({ state: 'detached' })
  await pin(alias, true).click()
  await order('Other', 'Parent')
  await row('Sibling').hover()
  await pin(row('Sibling')).click()
  await order('Other', 'Parent', 'Sibling', 'Child')
  await parent.click()
  await child.waitFor({ state: 'detached' })
  await parent.click()
  await order('Other', 'Parent', 'Sibling', 'Child')

  await options.click()
  await page.getByText('In one list', { exact: true }).click()
  await other.waitFor({ state: 'detached' })
  await options.click()
  await page.getByText('WorkSpace', { exact: true }).click()
  await order('Other', 'Sibling', 'Parent', 'Child')
  await pin(row('Sibling'), true).click()
  const first = row('Folder 4')
  const second = row('Folder 5')
  for (const item of [first, second]) {
    await item.hover()
    await pin(item).click()
    // 置顶要等 Host 确认后才开始行动画，点击完成时可能还没有动画可等待。
    await pin(item, true).waitFor()
    await settled()
  }
  await order('Other', 'Folder 4', 'Folder 5', 'Parent')
  await first.dragTo(second, { sourcePosition: { x: 60, y: 12 }, targetPosition: { x: 56, y: 28 } })
  await order('Other', 'Folder 5', 'Folder 4', 'Parent')
  await checkOrders(false, false)
  await pin(first, true).click()
  await pin(second, true).click()
  await order('Other', 'Parent', 'Child', 'Sibling', 'Folder 0', 'Folder 1', 'Folder 2', 'Folder 3', 'Folder 5', 'Folder 4')
  await options.click()
  await page.getByText('Last updated', { exact: true }).last().click()
  await order('Other', 'Parent', 'Child')
  await child.hover()
  await button('New session in Child', child).click()
  // 还没有输入或发送消息时，新草稿就应该提升工作区，置顶仍在前面。
  await order('Other', 'Child', 'Parent')
  const main = page.locator('[data-slot="main"] [data-conversation-session]:visible')
  const editor = main.locator('[data-composer-input][contenteditable="true"]:visible')
  await editor.pressSequentially('Local test')
  await button('Send message', main).click()
  if (pulse) {
    await child.click()
    const running = child.getByRole('img', { name: '1 session running' })
    // Workspace Pulse 悬停时隐藏计数，移开后检查计数和常驻图钉共存时的位置。
    async function checkRunning() {
      await main.hover()
      await running.waitFor()
    }
    await checkRunning()
    await child.hover()
    await pin(child).click()
    await checkRunning()
    assert.equal(await checkPin(child, true), pinnedRight, '运行计数不应挤动图钉')
    await pin(child, true).click()
    await checkRunning()
    reply.resolve()
    await running.waitFor({ state: 'detached' })
    await child.click()
  }
  await order('Other', 'Child', 'Parent')
  await options.click()
  await page.getByText('Manual', { exact: true }).last().click()
  await order('Other', 'Parent', 'Child')
  await options.click()
  await page.getByText('Last updated', { exact: true }).last().click()
  await order('Other', 'Child', 'Parent')

  const manual = page.getByRole('menuitem', { name: 'Manual', exact: true })
  await checkOrders(false, false)
  await options.click()
  await manual.first().click()
  await checkOrders(true, false)
  await order('Other', 'Child', 'Parent')
  await options.click()
  await manual.last().click()
  await checkOrders(true, true)
  await order('Other', 'Parent', 'Child')
  await options.click()
  await page.getByText('Last updated', { exact: true }).first().click()
  await checkOrders(false, true)
  await options.click()
  await page.getByText('Last updated', { exact: true }).last().click()
  await order('Other', 'Child', 'Parent', 'Sibling')
  await settled()
  // Child 在来源中本就紧挨 Sibling，拖回该位置应进入手动模式，即使无需重新写入。
  const before = { sourcePosition: { x: 60, y: 12 }, targetPosition: { x: 56, y: 4 } }
  await child.dragTo(row('Sibling'), before)
  await order('Other', 'Parent', 'Child', 'Sibling')
  await checkOrders(false, true)
  await options.click()
  await page.getByText('Last updated', { exact: true }).last().click()
  await order('Other', 'Child', 'Parent', 'Sibling')
  await settled()
  await row('Sibling').dragTo(child, before)
  await order('Other', 'Parent', 'Sibling', 'Child')
  await checkOrders(false, true)
  await page.reload()
  await order('Other', 'Parent', 'Sibling', 'Child')
  await checkOrders(false, true)

  const toggle = await openPluginSwitch(page)
  await toggle.click()
  await pin(other, true).waitFor({ state: 'detached' })
  await order('Parent', 'Other', 'Sibling', 'Child')
  await toggle.click()
  await pin(other, true).waitFor()
  await order('Other', 'Parent', 'Sibling', 'Child')
  await checkOrders(false, true)
  console.log('通过 DSH Web 排序、置顶、菜单、键盘、刷新、树形、单列表、活动更新与停用验收')
}
