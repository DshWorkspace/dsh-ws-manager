import assert from 'node:assert/strict'
import { testGroups } from './group-web.mjs'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { chromium } from 'playwright-core'
import pkg from '../package.json' with { type: 'json' }

const root = resolve(import.meta.dirname, '..')
const runtime = join(root, '.runtime')
const dsh = process.env.DSH_BIN ?? 'dsh'
const pulse = process.env.DSH_PULSE_PLUGIN
const codex = process.env.DSH_CODEX_PLUGIN
const reply = Promise.withResolvers()
const artifact = join(root, 'artifacts', `${pkg.name}-${pkg.version}.tgz`)

async function seed(home) {
  const entries = ['Parent', 'Other', 'Parent/Child', 'Parent/Sibling', ...Array.from({ length: 32 }, (_, i) => 'Folder ' + i), 'Twin', 'Alias', 'Twin/Descendant']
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
  if (pulse) await reply.promise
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
  if (pulse) plugins.push(resolve(pulse))
  if (codex) {
    if (process.argv.includes('--codex-first')) plugins.unshift(resolve(codex))
    else plugins.push(resolve(codex))
    env.CODEX_HOME = home
    env.DSH_CODEX_SOCKET = join(home, 'offline.sock')
  }
  await promisify(execFile)(dsh, ['plugin', '--profile', 'web', 'add', ...plugins, '--store-dir', join(home, 'pnpm-store')],
    { env, cwd: home, timeout: 45_000 })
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
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN, env, headless: true })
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
    const checks = await manual.evaluateAll(items => items.map(item => !!item.querySelector('[data-icon="dsw-icon-check-outline-regular"]')))
    assert.deepEqual(checks, [sessionManual, workspaceManual])
    await page.keyboard.press('Escape')
  }
  await button('Continue').click()
  if (process.argv.includes('--groups')) {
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
  await pin(other).click()
  await page.mouse.move(900, 600)
  await order('Other', 'Parent', 'Child')
  const pinnedRight = await checkPin(other, true)
  await other.hover()
  assert.equal(await checkPin(other, true), pinnedRight, '悬停时常驻图钉不应横移')
  assert.equal(unpinnedRight, pinnedRight, '空心与实心图钉应处于同一位置')
  assert.equal(await other.getAttribute('aria-expanded'), 'false')
  await page.reload()
  await order('Other', 'Parent')
  await pin(other, true).press('Enter')
  await order('Parent', 'Other')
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
    await settled()
  }
  await order('Other', 'Folder 4', 'Folder 5', 'Parent')
  await first.dragTo(second, { sourcePosition: { x: 60, y: 12 }, targetPosition: { x: 56, y: 28 } })
  await order('Other', 'Folder 5', 'Folder 4', 'Parent')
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

  await button('Plugins').click()
  const card = page.locator(`[data-plugin-package="${pkg.name}"]`)
  await card.getByRole('switch').click()
  await pin(other, true).waitFor({ state: 'detached' })
  await order('Parent', 'Other', 'Sibling', 'Child')
  await card.getByRole('switch').click()
  await pin(other, true).waitFor()
  await order('Other', 'Parent', 'Sibling', 'Child')
  await checkOrders(false, true)
  console.log('通过 DSH Web 排序、置顶、菜单、键盘、刷新、树形、单列表、活动更新与停用验收')
}
