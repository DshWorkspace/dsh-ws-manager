import assert from 'node:assert/strict'
import test from 'node:test'
import { changeGroups, groupDomain, InvalidChange } from '../src/groups.js'
import { closedRecentSessions, collapsedRows, dropPosition, groupView, recentWorkspaceLabels, visibleNodes } from '../src/group-view.js'
import { runningSessions, sidebarOrder } from '../src/sidebar-order.js'
import { filterWorkspaces, restoreOnUse } from '../src/workspace-archive.js'

const items = (...keys) => keys.map(key => ({ key, aliases: [], pinned: false }))
const sync = rows => ({ type: 'sync', rows })
function setup(...keys) {
  let tree = groupDomain().global.initial
  function run(action, at = 10) {
    const result = changeGroups(tree, action, at)
    tree = result.tree
    return result.reveal
  }
  run(sync(items(...keys)))
  run({ type: 'view', grouped: true, order: 'manual' })
  return { run, get tree() { return tree }, get nodes() { return tree.nodes },
    original: key => tree.nodes.find(item => item.kind === 'workspace' && item.key === key),
    sessionKey: id => 'source:' + id }
}

test('批量归组、嵌套、移动、提升子节点和无效操作的原子性', () => {
  const model = setup('a', 'b', 'c')
  const { run } = model
  const [a, b, c] = model.nodes.map(item => item.id)
  const group = run({ type: 'create', title: 'outer', parent: null })
  run({ type: 'move', ids: [b, a], parent: group, title: ' inner ' })
  const inner = model.original('b').parent
  const before = structuredClone(model.tree)
  for (const edit of [
    { type: 'move', ids: [group], parent: inner },
    { type: 'move', ids: [b, c], parent: 'projects' },
    { type: 'move', ids: [a, 'missing'], title: 'bad', parent: null },
    { type: 'move', ids: [a, a], parent: group },
    { type: 'create', title: '  ', parent: null },
    { type: 'copy', id: group, parent: null },
    { type: 'delete', id: c },
    { type: 'delete', id: 'sessions' },
  ]) assert.throws(() => run(edit), InvalidChange)
  assert.deepEqual(model.tree, before)
  run({ type: 'delete', id: inner })
  assert.deepEqual(model.nodes.filter(item => item.parent === group).map(item => item.key), ['b', 'a'])
  run({ type: 'delete', id: group })
  assert.deepEqual(model.nodes.filter(item => item.key).map(item => item.key), ['c', 'b', 'a'])
  assert.deepEqual(groupDomain().global.schema.parse(model.tree), model.tree)
})

test('归档只修改工作区身份，保留原位和副本，批量写入必须完整成功', () => {
  const model = setup('a', 'b')
  const { run, original } = model
  const ids = ['a', 'b'].map(key => original(key).id)
  const copy = run({ type: 'copy', id: ids[0], parent: null, title: 'Reference' })
  run({ type: 'pin', id: copy, pinned: true })
  const before = model.nodes
  const archive = { type: 'archive', ids, archived: true }
  for (const id of [copy, 'projects', 'missing']) {
    assert.throws(() => run({ ...archive, ids: [...ids, id] }), InvalidChange)
  }
  assert.equal(model.nodes, before)
  run(archive)
  assert.deepEqual(model.nodes.filter(item => item.archived).map(item => item.id), ids)
  assert.deepEqual(groupDomain().global.schema.parse(model.tree), model.tree)
  const archived = model.tree
  run(archive)
  assert.equal(model.tree, archived)
  run({ ...archive, archived: false })
  assert.deepEqual(model.nodes, before)
})

test('工作区筛选保留无归属会话、单列表的隐藏位置及两个最近列表的移除记录', () => {
  const model = setup('a', 'b')
  const { run, original } = model
  for (const id of ['projects', 'sessions']) run({ type: 'smart', id, shown: true })
  run({ type: 'dismiss', id: 'sessions', key: 'source:hidden', activity: 100 })
  run({ type: 'archive', ids: [original('a').id], archived: true })
  const ids = ['b1', 'a1', 'loose', 'hidden']
  const list = { ids, byId: Object.fromEntries(ids.map(id => [id, { updatedAt: 50 }])) }
  const workspaces = [{ workspaceId: 'a', sessionIds: ['a1', 'hidden'] }, { workspaceId: 'b', sessionIds: ['b1'] }]
  const props = { workspaces, list, rowState: { archivedSessionIds: [] }, ungroupedSessionIds: ['loose'],
    animationResetKey: 'workspace/updated/default', revealSessionId: 'a1' }
  const pref = { archived: new Set(['a']), archivedSessions: new Set(['a1', 'hidden']) }
  const active = filterWorkspaces(props, pref, 'default')
  assert.deepEqual(active.list.ids, ['b1', 'loose'])
  assert.deepEqual(active.workspaces, [workspaces[1]])
  assert.equal(active.revealSessionId, undefined)
  const archived = filterWorkspaces(props, pref, 'only')
  assert.deepEqual(archived.list.ids, ['a1', 'hidden'])
  assert.deepEqual(archived.ungroupedSessionIds, [])
  assert.deepEqual(archived.workspaces, [workspaces[0]])
  let saved
  const flat = filterWorkspaces({ ...props, sessionIds: ids, setSessionOrder: (_, order) => { saved = order } }, pref, 'default')
  flat.setSessionOrder('', flat.sessionIds.toReversed())
  assert.deepEqual(saved, ['loose', 'a1', 'b1', 'hidden'])
  function groupViewFor(data) {
    return groupView(data, model, { tree: model.tree, order: 'manual', expansion: {} })
  }
  const all = groupViewFor(filterWorkspaces(props, pref, 'show'))
  assert.deepEqual(all.index.get('projects').children.map(item => item.row.workspaceId), ['b'])
  assert.deepEqual(all.recent.map(item => item.id), ['b1', 'loose'])
  run({ type: 'archive', ids: [original('a').id], archived: false })
  assert.deepEqual(groupViewFor(props).recent.map(item => item.id), ['b1', 'a1', 'loose'])
})

test('发送失败、草稿准备失败和取消导航不恢复，成功时按提交时的工作区恢复', async () => {
  const actions = []
  const disposers = []
  const ctx = {
    inject: (_, apply) => apply(ctx), effect: apply => disposers.push(apply()),
    workspaces: { list: { getSnapshot: () => ({ items: [{ workspaceId: 'a', sessionIds: ['s'] }] }) } },
    conversation: { async sendSession(session, kind) { session.sessionId = 'changed'; return { kind } } },
    uiWorkspace: { async openWorkspace(id, prepare, cancelled) { if (!cancelled) prepare?.('draft') } },
  }
  const prefs = { original: id => ({ id, archived: true }), groups: { submit: op => actions.push(op) },
    getSnapshot: () => ({ archivedSessions: new Set(['s']) }) }
  restoreOnUse(ctx, prefs)
  await ctx.conversation.sendSession({ sessionId: 's' }, 'error')
  await ctx.uiWorkspace.openWorkspace('a', undefined, true)
  await assert.rejects(ctx.uiWorkspace.openWorkspace('a', () => { throw new Error('draft') }))
  assert.deepEqual(actions, [])
  await ctx.conversation.sendSession({ sessionId: 's' }, 'success')
  await ctx.uiWorkspace.openWorkspace('a')
  for (const dispose of disposers) dispose()
  await ctx.uiWorkspace.openWorkspace('a')
  assert.deepEqual(actions, Array(2).fill({ type: 'archive', ids: ['a'], archived: false }))
})

test('已有整理位置在别名归并时就地转为副本，旧身份再次上报不重复建行', () => {
  const model = setup('alias', 'canonical')
  const { run, original } = model
  const a = original('alias').id
  const b = original('canonical').id
  run({ type: 'pin', id: a, pinned: true })
  run({ type: 'archive', ids: [a], archived: true })
  run({ type: 'move', ids: [b], parent: null, title: 'DSH' })
  const copy = run({ type: 'copy', id: a, parent: null })
  run({ type: 'smart', id: 'projects', shown: true })
  run({ type: 'dismiss', id: 'projects', key: 'alias', activity: 50 })
  const merged = sync([{ key: 'canonical', aliases: ['alias'], pinned: false }])
  run(merged)
  assert.equal(original('canonical').id, b)
  assert.deepEqual(model.nodes.filter(item => item.archived).map(item => item.id), [b])
  assert.deepEqual(model.nodes.filter(item => item.kind === 'copy').map(item => [item.id, item.key, item.pinned]),
    [[a, 'canonical', true], [copy, 'canonical', false]])
  assert.deepEqual(model.nodes.find(item => item.id === 'projects').removed, { canonical: 50 })
  const same = model.tree
  run(merged)
  run(sync(items('alias')))
  assert.equal(model.tree, same)
  run({ type: 'delete', id: copy })
  assert.equal(original('canonical').id, b)
})

test('拖进分组、跨组插入和混选拖回根层保留最近更新，落点仍记入手动顺序', () => {
  const model = setup('a', 'b', 'c')
  const { run } = model
  const [a, b, c] = model.nodes.map(item => item.id)
  const group = run({ type: 'create', title: 'DSH', parent: null })
  run({ type: 'order', order: 'updated' })
  const children = parent => model.nodes.filter(item => item.parent === parent && item.key).map(item => item.key)
  run({ type: 'move', drag: true, ids: [a], parent: group })
  assert.deepEqual(children(group), ['a'])
  assert.equal(model.tree.order, 'updated')
  run({ type: 'move', drag: true, ids: [b], parent: group, anchor: a })
  assert.deepEqual(children(group), ['b', 'a'])
  assert.equal(model.tree.order, 'updated')
  run({ type: 'move', drag: true, ids: [c, b], parent: null })
  assert.deepEqual(children(null), ['c', 'b'])
  assert.deepEqual(children(group), ['a'])
  assert.equal(model.tree.order, 'updated')
})

test('拖动置顶分组和工作区只改变置顶区顺序，普通区继续响应活动', () => {
  const model = setup('a', 'b', 'c')
  const { run, original } = model
  const a = original('a').id
  const group = run({ type: 'create', parent: null, title: 'Pinned' }, 80)
  for (const id of [a, group]) run({ type: 'pin', id, pinned: true })
  run({ type: 'order', order: 'updated' })
  const byId = { a: { updatedAt: 20 }, b: { updatedAt: 10 }, c: { updatedAt: 30 } }
  const data = { workspaces: Object.keys(byId).map(workspaceId => ({ workspaceId, sessionIds: [workspaceId] })),
    list: { ids: Object.keys(byId), byId }, rowState: { archivedSessionIds: [] } }
  const rows = () => groupView(data, model, { tree: model.tree, order: model.tree.order, expansion: {} })
    .roots.map(item => item.key ?? item.title)
  assert.deepEqual(rows(), ['a', 'Pinned', 'c', 'b'])
  run({ type: 'move', drag: true, ids: [group], parent: null, anchor: a })
  assert.equal(model.tree.order, 'updated')
  assert.deepEqual(rows(), ['Pinned', 'a', 'c', 'b'])
  byId.a.updatedAt = 100
  byId.b.updatedAt = 110
  assert.deepEqual(rows(), ['Pinned', 'a', 'b', 'c'])
})

test('同级拖动仅在顺序实际改变后切到手动，之后跨组移动保持手动', () => {
  const model = setup('a', 'b')
  const { run } = model
  const [a, b] = model.nodes.map(item => item.id)
  const group = run({ type: 'create', title: 'DSH', parent: null })
  run({ type: 'order', order: 'updated' })
  const before = model.tree
  run({ type: 'move', drag: true, ids: [a], parent: null, anchor: b })
  assert.equal(model.tree, before)
  run({ type: 'move', drag: true, ids: [a], parent: null, anchor: b, after: true })
  assert.deepEqual(model.nodes.slice(0, 2).map(item => item.id), [b, a])
  assert.equal(model.tree.order, 'manual')
  run({ type: 'move', drag: true, ids: [a, b], parent: group })
  assert.equal(model.tree.order, 'manual')
})

test('拖放保持置顶分区，隐藏的兄弟与离线目录保留，迟到的旧记录不能重新置顶', () => {
  const model = setup('a', 'offline', 'b', 'c')
  const { run, original } = model
  const [a, , b, c] = model.nodes
  run({ type: 'pin', id: a.id, pinned: true })
  run({ type: 'pin', id: b.id, pinned: true })
  const rows = ['a', 'b', 'c'].map(original)
  const drop = dropPosition(rows, [a.id], original('c'), .9)
  assert.equal(drop.anchor, c.id)
  assert.equal(drop.after, false)
  run({ type: 'move', ids: [a.id], drag: true, ...drop })
  assert.deepEqual(model.nodes.filter(item => item.key).map(item => item.key), ['offline', 'b', 'a', 'c'])
  run({ type: 'pin', id: a.id, pinned: false })
  run(sync([{ key: 'a', aliases: [], pinned: true }]))
  assert.equal(original('a').pinned, false)
  assert.ok(original('offline'))
})

test('混排时拖动带图钉的工作区按真实落点调序，分组和副本仍有局部置顶区', () => {
  const model = setup('a', 'b', 'c')
  const { run, original } = model
  const b = original('b').id
  const folder = run({ type: 'create', parent: null, title: 'Folder' })
  const copy = run({ type: 'copy', id: b, parent: null })
  for (const id of [b, folder, copy]) run({ type: 'pin', id, pinned: true })
  run({ type: 'order', order: 'updated' })
  const byId = { a: { updatedAt: 30 }, b: { updatedAt: 20 }, c: { updatedAt: 10 } }
  const data = { workspaces: Object.keys(byId).map(workspaceId => ({ workspaceId, sessionIds: [workspaceId] })),
    list: { ids: Object.keys(byId), byId }, rowState: { archivedSessionIds: [] } }
  const render = () => groupView(data, model, { tree: model.tree, order: model.tree.order, expansion: {},
    separate: true, workspacePinsFirst: false }).roots
  const visible = render()
  assert.deepEqual(visible.map(item => item.id), [folder, copy, original('a').id, b, original('c').id])
  const drop = dropPosition(visible, [b], visible.at(-1), .85, false)
  assert.equal(drop.anchor, original('c').id)
  assert.equal(drop.after, true)
  run({ type: 'move', ids: [b], drag: true, ...drop, workspacePinsFirst: false })
  assert.equal(model.tree.order, 'manual')
  assert.equal(original('b').pinned, true)
  assert.deepEqual(render().slice(2).map(item => item.key), ['a', 'c', 'b'])
  run({ type: 'order', order: 'updated' })
  run({ type: 'move', ids: [folder], drag: true, parent: null, anchor: copy, after: true, workspacePinsFirst: false })
  assert.equal(model.tree.order, 'updated')
  run({ type: 'move', ids: [b], drag: true, parent: folder, workspacePinsFirst: false })
  assert.equal(model.tree.order, 'updated')
})

test('按活动混排时，落点恰好等于保存位置仍须切到手动，落回屏幕原位则保持活动排序', () => {
  const model = setup('a', 'b', 'c')
  const { run, original } = model
  const b = original('b').id
  run({ type: 'pin', id: b, pinned: true })
  run({ type: 'order', order: 'updated' })
  const visible = ['b', 'a', 'c'].map(original)
  const drop = fraction => dropPosition(visible, [b], visible[1], fraction, false)
  const move = fraction => run({ type: 'move', ids: [b], drag: true, workspacePinsFirst: false, ...drop(fraction) })
  const before = model.tree
  move(.1)
  assert.equal(model.tree, before)
  move(.9)
  assert.equal(model.tree.order, 'manual')
  assert.deepEqual(model.nodes.map(item => item.key), before.nodes.map(item => item.key))
})

test('拆分最近列表不改变嵌套位置，按时间的工作区不被旧置顶挤到后面', () => {
  const model = setup('old', 'current')
  const group = model.run({ type: 'create', parent: null, title: 'Folder' })
  model.run({ type: 'pin', id: model.original('old').id, pinned: true })
  for (const id of ['projects', 'sessions']) {
    model.run({ type: 'smart', id, shown: true })
    model.run({ type: 'move', ids: [id], parent: group })
  }
  const data = { workspaces: [{ workspaceId: 'old', sessionIds: ['a'] }, { workspaceId: 'current', sessionIds: ['b'] }],
    list: { ids: ['a', 'b'], byId: { a: { updatedAt: 15 }, b: { updatedAt: 30 } } }, rowState: { archivedSessionIds: [] } }
  const state = { tree: model.tree, order: 'updated', expansion: { [group]: false } }
  const split = groupView(data, model, { ...state, separate: true, workspacePinsFirst: false })
  assert.equal(split.index.get(group).children.length, 0)
  assert.deepEqual(split.roots.filter(item => item.row).map(item => item.key), ['current', 'old'])
  const shortcuts = groupView(data, model, { ...state, shortcuts: ['projects', 'sessions'] })
  assert.deepEqual(shortcuts.projects.map(item => item.row.workspaceId), ['current', 'old'])
  assert.deepEqual(shortcuts.recent.map(item => item.id), ['b', 'a'])
  const original = groupView(data, model, state)
  assert.equal(original.roots[0].key, 'old')
  assert.equal(original.index.get(group).children.length, 2)
})

test('独立最近分区只建立共享起点，移除不依赖原布局开关，标签批量移除仍须启用联动', () => {
  const model = setup('w')
  const { run, sessionKey } = model
  const data = { workspaces: [{ workspaceId: 'w', sessionIds: ['old', 'new'] }],
    list: { ids: ['old', 'new'], byId: { old: { updatedAt: 18 }, new: { updatedAt: 25 } } },
    rowState: { archivedSessionIds: [] } }
  const render = shortcuts => groupView(data, model, { tree: model.tree, order: 'manual', expansion: {}, shortcuts })
  const dismiss = { type: 'dismiss', id: 'sessions', key: sessionKey('new'), activity: 25 }
  assert.throws(() => run(dismiss), InvalidChange)
  for (const id of ['sessions', 'projects']) {
    run({ type: 'startRecent', id }, 20)
    const started = model.tree
    run({ type: 'startRecent', id }, 30)
    assert.equal(model.tree, started)
    assert.equal(model.nodes.find(node => node.id === id).shown, false)
  }
  assert.deepEqual(render().roots.map(item => item.key), ['w'])
  assert.deepEqual(render(['sessions']).recent.map(item => item.id), ['new'])
  assert.deepEqual(render(['projects']).projects.map(item => item.row.workspaceId), ['w'])
  assert.throws(() => run({ type: 'dismissSessions', items: [dismiss] }), InvalidChange)
  run(dismiss, 33)
  assert.deepEqual(render(['sessions']).recent, [])
  run({ type: 'smart', id: 'sessions', shown: true }, 40)
  assert.equal(render().index.get('sessions').since, 20)
  assert.deepEqual(render().recent, [])
  data.list.byId.new.updatedAt = 42
  assert.deepEqual(render().recent.map(item => item.id), ['new'])
  assert.deepEqual(render(['projects']).recent, [])
})

test('智能组起点、关闭后更新、移除与恢复、归档和来源筛选独立于副本和工作区创建时间', () => {
  const model = setup('w', 'other')
  const { run, original } = model
  run({ type: 'copy', id: original('w').id, parent: null })
  const byId = { chat: { updatedAt: 10 }, side: { origin: 'side', updatedAt: 70 },
    draft: { blank: true, updatedAt: 8 }, archive: { updatedAt: 80 }, loose: { updatedAt: 11 } }
  const data = { workspaces: [{ workspaceId: 'w', createdAt: new Date(200).toISOString(), sessionIds: ['chat', 'side', 'draft', 'archive'] },
    { workspaceId: 'other', sessionIds: [], lastSessionActivityAt: 100 }],
    list: { ids: Object.keys(byId), byId }, rowState: { archivedSessionIds: ['archive'] } }
  const drafts = new Map([['draft', {}]])
  const render = () => groupView(data, model, { tree: model.tree, order: 'updated', expansion: {} }, drafts)
  function check(projects, sessions) {
    const view = render()
    assert.deepEqual(view.index.get('projects')?.children.map(child => child.row.workspaceId) ?? [], projects)
    assert.deepEqual(view.recent.map(item => item.id), sessions)
  }
  run({ type: 'smart', id: 'projects', shown: true })
  run({ type: 'smart', id: 'sessions', shown: true }, 12)
  check([], [])
  byId.chat.updatedAt = 14
  byId.loose.updatedAt = 13
  check(['w'], ['chat', 'loose'])
  run({ type: 'dismiss', id: 'sessions', key: 'source:chat', activity: 14 }, 15)
  check(['w'], ['loose'])
  run({ type: 'dismiss', id: 'projects', key: 'w', activity: 14 }, 16)
  byId.chat.updatedAt = 16
  check([], ['chat', 'loose'])
  run({ type: 'smart', id: 'projects', shown: false })
  byId.draft.updatedAt = 30
  run({ type: 'smart', id: 'projects', shown: true }, 40)
  check(['w'], ['draft', 'chat', 'loose'])
  drafts.clear()
  check(['w'], ['chat', 'loose'])
  drafts.set('draft', { rank: 80 })
  run({ type: 'dismiss', id: 'sessions', key: 'source:draft', activity: 30 }, 45)
  check(['w'], ['chat', 'loose'])
  byId.draft = { updatedAt: 50 }
  check(['w'], ['draft', 'chat', 'loose'])
  data.list.ids = ['side', 'archive']
  check([], [])
  data.rowState.archivedFilter = 'only'
  assert.equal(render().index.has('sessions'), false)
})

test('关闭一批标签只提交一次，按来源身份和实际活动移除，历史或无关会话不受影响', () => {
  const model = setup()
  const { run, sessionKey } = model
  const sessions = () => model.nodes.find(node => node.id === 'sessions')
  const byId = { old: { updatedAt: 9 }, chat: { updatedAt: 50 }, draft: { updatedAt: 20, blank: true },
    archived: { updatedAt: 20 }, side: { updatedAt: 20, origin: 'side' }, sub: { updatedAt: 20, origin: 'subagent' },
    keep: { updatedAt: 20 }, hidden: { updatedAt: 20 } }
  const closed = () => closedRecentSessions(sessions(),
    ['old', 'chat', 'draft', 'missing', 'archived', 'side', 'sub', 'hidden'], byId, ['archived'], sessionKey)
  const batch = items => ({ type: 'dismissSessions', items })
  assert.throws(() => run(batch([{ key: 'source:chat', activity: 50 }])), InvalidChange)
  run({ type: 'smart', id: 'sessions', shown: true })
  run({ type: 'dismiss', id: 'sessions', key: 'source:hidden', activity: 24 }, 21)
  const before = model.tree.revision
  assert.throws(() => run(batch([...closed(), { key: '', activity: 0 }])), InvalidChange)
  run(batch(closed()), 30)
  assert.equal(model.tree.revision, before + 1)
  assert.deepEqual(sessions().removed, { 'source:hidden': 24, 'source:chat': 50, 'source:draft': 30, 'source:missing': 30 })
  byId.missing = { updatedAt: 29 }
  assert.deepEqual(closed(), [])
  byId.chat.updatedAt++
  assert.deepEqual(closed(), [{ key: 'source:chat', activity: 51 }])
})

test('浏览期间保持项目和最近会话的位置，追加新成员，移除仍立即生效', () => {
  const model = setup('a', 'c')
  model.run({ type: 'smart', id: 'sessions', shown: true }, 1)
  model.run({ type: 'move', drag: true, ids: ['sessions'], parent: null, anchor: model.original('c').id })
  const byId = { b: { updatedAt: 10 }, d: { updatedAt: 20 } }
  const data = { workspaces: [{ workspaceId: 'a', sessionIds: ['b'] }, { workspaceId: 'c', sessionIds: ['d'] }],
    list: { ids: ['b', 'd'], byId }, rowState: { archivedSessionIds: [] } }
  const render = previous => {
    const order = sidebarOrder(previous)
    const view = groupView(data, model, { tree: model.tree, order: 'updated', expansion: {} }, new Map(), order)
    return { order, roots: view.roots.map(item => item.key ?? item.id), recent: view.recent.map(item => item.id) }
  }
  const start = render()
  assert.deepEqual(start.roots, ['sessions', 'c', 'a'])
  byId.b.updatedAt = 30
  const held = render(start.order)
  assert.deepEqual(held.roots, start.roots)
  assert.deepEqual(held.recent, ['d', 'b'])
  assert.equal(held.order.pending, true)
  const refreshed = render()
  assert.deepEqual(refreshed.roots, ['a', 'sessions', 'c'])
  assert.deepEqual(refreshed.recent, ['b', 'd'])
  data.list.ids.push('e')
  byId.e = { updatedAt: 40 }
  const added = render(held.order)
  assert.deepEqual(added.recent, ['d', 'b', 'e'])
  byId.b.updatedAt = 50
  model.run({ type: 'dismiss', id: 'sessions', key: 'source:d', activity: 20 }, 55)
  const removed = render(added.order)
  assert.deepEqual(removed.recent, ['b', 'e'])
  assert.equal(removed.order.pending, true)
  assert.equal(render().order.pending, false)
})

test('运行状态先到也能按后续消息越过已结束会话，只有连续运行的会话内部保序', () => {
  const model = setup()
  model.run({ type: 'smart', id: 'sessions', shown: true }, 1)
  const byId = { a: { running: true, updatedAt: 60 }, done: { updatedAt: 50 }, b: { updatedAt: 40 } }
  const data = { workspaces: [], list: { ids: Object.keys(byId), byId }, rowState: { archivedSessionIds: [] } }
  const statuses = new Map()
  let previous
  function render() {
    const running = runningSessions(data.list, statuses)
    previous = sidebarOrder({ runs: previous?.runs }, running)
    const view = groupView(data, model, { tree: model.tree, order: 'updated', expansion: {} }, new Map(), previous)
    return view.recent.map(row => row.id)
  }
  assert.deepEqual(render(), ['a', 'done', 'b'])
  statuses.set('b', { running: true })
  assert.deepEqual(render(), ['a', 'done', 'b'])
  byId.b.updatedAt = 70
  assert.deepEqual(render(), ['b', 'a', 'done'])
  byId.a.updatedAt = 80
  assert.deepEqual(render(), ['b', 'a', 'done'])
  byId.done.updatedAt = 75
  assert.deepEqual(render(), ['a', 'done', 'b'])
  byId.b.updatedAt = 90
  assert.deepEqual(render(), ['b', 'a', 'done'])
  byId.a.updatedAt = 100
  statuses.set('a', { running: false })
  assert.deepEqual(render(), ['a', 'b', 'done'])
})

test('连续运行的会话按项目归拢，分组、副本、最近项目和移除都用最新活动', () => {
  const model = setup('a', 'b')
  for (const id of ['sessions', 'projects']) model.run({ type: 'smart', id, shown: true }, 1)
  const group = model.run({ type: 'create', parent: null, title: 'Group' })
  model.run({ type: 'copy', id: model.original('b').id, parent: group })
  const byId = { a1: { running: true, updatedAt: 60 }, b: { updatedAt: 50 },
    a2: { running: true, updatedAt: 40 }, done: { updatedAt: 30 }, a3: { running: true, updatedAt: 20 } }
  const data = { workspaces: [{ workspaceId: 'a', title: 'App', sessionIds: ['a1', 'a2', 'a3'] },
    { workspaceId: 'b', title: 'App', sessionIds: ['b'] }],
    list: { ids: Object.keys(byId), byId }, rowState: { archivedSessionIds: [] } }
  const statuses = new Map([['b', { running: true }]])
  let previous
  function render() {
    const running = runningSessions(data.list, statuses)
    previous = sidebarOrder({ runs: previous?.runs }, running)
    const view = groupView(data, model, { tree: model.tree, order: 'updated', expansion: {} }, new Map(), previous)
    return { ids: view.recent.map(row => row.id), groupTime: view.index.get(group).time,
      projects: view.index.get('projects').children.map(item => item.recent.key),
      b: view.recent.find(item => item.id === 'b')?.recent.activity }
  }
  const start = render()
  assert.deepEqual(start.ids, ['a1', 'a2', 'b', 'done', 'a3'])
  byId.b.updatedAt = 100
  byId.a2.updatedAt = 90
  assert.deepEqual(render(), { ...start, b: 100, groupTime: 100, projects: ['b', 'a'] })
  assert.deepEqual(start.projects, ['a', 'b'])
  assert.equal(start.groupTime, 50)
  model.run({ type: 'dismiss', id: 'sessions', key: 'source:b', activity: 100 }, 101)
  assert.equal(render().b, undefined)
  byId.b.updatedAt = 110
  assert.deepEqual(render(), { ids: ['b', 'a1', 'a2', 'done', 'a3'], b: 110, groupTime: 110, projects: ['b', 'a'] })
  statuses.set('b', { running: false })
  const end = render()
  assert.equal(end.groupTime, 110)
  assert.deepEqual(end.projects, ['b', 'a'])
  assert.equal(end.ids[0], 'b')
  statuses.set('b', { running: true })
  byId.b.updatedAt = 130
  assert.equal(render().groupTime, 130)
})

test('最近会话只合并可见的连续工作区，同名目录、未分组和显示更多按当前顺序重新判断', () => {
  const a = { workspaceId: 'a', path: '/one/App', title: 'App', sessionIds: ['a1', 'a2', 'a3', 'a4', 'a5'] }
  const b = { workspaceId: 'b', path: '/two/App', title: 'App', sessionIds: ['b1', 'a2'] }
  const labels = (...ids) => recentWorkspaceLabels([a, b], ids)
  const positions = (...ids) => labels(...ids).map(label => label?.position)
  assert.deepEqual(positions('a1', 'a2', 'b1', 'a3'), ['start', 'continuation', 'single', 'single'])
  assert.deepEqual(positions('a1', 'a2', 'a3', 'loose', 'a4'), ['start', 'continuation', 'continuation', undefined, 'single'])
  assert.deepEqual(positions('a1', 'a2', 'a3', 'loose', 'a4', 'a5'),
    ['start', 'continuation', 'continuation', undefined, 'start', 'continuation'])
  b.title = 'Other'
  assert.deepEqual(labels('b1', 'a2'), [
    { workspaceId: 'b', path: '/two/App', title: 'Other', position: 'single' },
    { workspaceId: 'a', path: '/one/App', title: 'App', position: 'single' },
  ])
})

test('嵌套分组活动可穿透折叠，筛掉来源或仅看归档时不留下空分支', () => {
  const model = setup('a', 'b')
  const id = model.run({ type: 'create', parent: null, title: 'outer' })
  model.run({ type: 'move', parent: id, ids: [model.original('a').id], title: 'inner' })
  const data = { workspaces: ['a', 'b'].map(workspaceId => ({ workspaceId, sessionIds: [workspaceId] })),
    list: { ids: ['a', 'b'], byId: { a: { updatedAt: 60 }, b: { updatedAt: 20 } } }, rowState: { archivedSessionIds: [] } }
  const view = groupView(data, model, { tree: model.tree, order: 'updated', expansion: { [id]: false } })
  assert.equal(view.roots[0].time, 60)
  const b = model.original('b').id
  assert.deepEqual(visibleNodes(view.roots, new Set([b]), true).map(item => item.id), [b])
  assert.deepEqual(visibleNodes(view.roots, new Set([b]), false).map(item => item.id), [id, b])
})

test('折叠行按实际位置提供成员，父组跨副本和智能组去重，移动与来源筛选后重新归属', () => {
  const model = setup('w', 'other')
  const { run, original } = model
  const outer = run({ type: 'create', parent: null, title: 'outer' })
  const inner = run({ type: 'create', parent: outer, title: 'inner' })
  const id = original('w').id
  run({ type: 'move', ids: [id], parent: inner })
  const copy = run({ type: 'copy', id, parent: outer })
  for (const smart of ['projects', 'sessions']) {
    run({ type: 'smart', id: smart, shown: true })
    run({ type: 'move', ids: [smart], parent: outer })
  }
  const byId = { old: { updatedAt: 5 }, chat: { updatedAt: 20 }, loose: { updatedAt: 15 } }
  const data = { workspaces: [{ workspaceId: 'w', sessionIds: ['old', 'chat'] }],
    list: { ids: Object.keys(byId), byId }, rowState: { archivedSessionIds: [] } }
  function rows(expansion) {
    const view = groupView(data, model, { tree: model.tree, order: 'manual', expansion })
    return collapsedRows(visibleNodes(view.roots, view.accounts, false), view.recent)
  }
  assert.deepEqual(rows({ [outer]: false }), new Map([['group:' + outer, ['old', 'chat', 'loose']]]))
  assert.deepEqual(rows({ projects: false, sessions: false }), new Map([
    ['workspace:w', ['old', 'chat']], ['workspace:' + copy, ['old', 'chat']],
    ['group:projects', ['old', 'chat']], ['group:sessions', ['chat', 'loose']],
  ]))
  assert.deepEqual(rows({ [id]: true, [copy]: true }), new Map([['workspace:recent-' + id, ['old', 'chat']]]))
  run({ type: 'dismiss', id: 'sessions', key: 'source:chat', activity: 20 })
  assert.deepEqual(rows({ sessions: false }).get('group:sessions'), ['loose'])
  byId.chat.updatedAt++
  assert.deepEqual(rows({ sessions: false }).get('group:sessions'), ['chat', 'loose'])
  run({ type: 'move', ids: [id], parent: null })
  assert.deepEqual(rows({ [inner]: false }).get('group:' + inner), [])
  data.workspaces = []
  data.list.ids = ['loose']
  assert.deepEqual(rows({ [outer]: false }), new Map([['group:' + outer, ['loose']]]))
})

test('首次采用当前页面手动顺序，此后新来源追加到根层，不覆盖另一端的调整', () => {
  let tree = groupDomain().global.initial
  for (const action of [
    sync(items('a', 'b')), sync(items('late')),
    { type: 'view', order: 'manual', grouped: true, keys: ['b', 'late', 'a'] },
    sync(items('c', 'a', 'b')),
    { type: 'view', order: 'updated', grouped: true, keys: ['c', 'b', 'a'] },
  ]) tree = changeGroups(tree, action).tree
  assert.equal(tree.order, 'manual')
  assert.deepEqual(tree.nodes.filter(item => item.key).map(item => item.key), ['b', 'late', 'a', 'c'])
})
