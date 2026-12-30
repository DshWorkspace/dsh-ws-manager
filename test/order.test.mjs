import test from 'node:test'
import assert from 'node:assert/strict'
import { orderWorkspaces, preferenceKey, reconcilePins, migratePreferences } from '../src/order.js'
import { workspaceOrderMenu } from '../src/menu.js'
import { runningSessions, sidebarOrder } from '../src/sidebar-order.js'
import { pickerRows } from '../src/picker-rows.js'
import { collapsedSections, collapsedWorkspaces, mergeVisibleOrder, pinsFirst, sectionIds, sectionSessions } from '../src/section-order.js'

function session(id, updatedAt, fields) {
  return { id, updatedAt, retainedBy: {}, ...fields }
}

function row(workspaceId, ...sessionIds) {
  return Object.freeze({ workspaceId, sessionIds: Object.freeze(sessionIds), title: 'app', path: '/' + workspaceId + '/app' })
}

function list(...sessions) {
  return { ids: sessions.map(item => item.id), byId: Object.fromEntries(sessions.map(item => [item.id, item])) }
}

function ids(rows) {
  return rows.map(row => row.workspaceId)
}

test('三处自动置顶优先按独立置顶区的内容分别决定，折叠和排序偏好不改变结果', () => {
  const layout = { enabled: true, pins: 'both', hidden: [], collapsed: [] }
  const priorities = () => ['workspaces', 'inside', 'allSessions'].map(key => pinsFirst(layout, key))
  assert.deepEqual(priorities(), [false, false, false])
  layout.collapsed.push('pinned')
  assert.deepEqual(priorities(), [false, false, false])
  layout.pins = 'workspaces'
  assert.deepEqual(priorities(), [false, true, true])
  layout.pins = 'chats'
  assert.deepEqual(priorities(), [true, false, false])
  layout.hidden.push('pinned')
  assert.deepEqual(priorities(), [true, true, true])
  layout.pinPriority = { workspaces: 'never', inside: 'always', allSessions: 'auto' }
  assert.deepEqual(priorities(), [false, true, true])
  layout.hidden = []
  assert.deepEqual(priorities(), [false, true, false])
  layout.pinPriority.allSessions = 'always'
  layout.pinPriority.inside = 'never'
  assert.deepEqual(priorities(), [false, false, true])
  layout.enabled = false
  assert.deepEqual(priorities(), [true, true, true])
})

test('分区布局下平铺、路径树和分组选择器始终优先列出同级置顶项，置顶项保持手动顺序', () => {
  const items = [row('a', 'older'), row('b', 'newer'), row('c', 'oldest'), row('d', 'latest')]
  const snapshot = { items, archivedSessionIds: [] }
  const sessions = list(session('older', 20), session('newer', 30), session('oldest', 10), session('latest', 40))
  const pinned = ['c', 'd']
  const nodes = items.map(({ workspaceId: key }) => ({ id: key, key, kind: 'workspace', parent: 'group', pinned: pinned.includes(key) }))
  nodes.push({ id: 'group', kind: 'group', parent: null, pinned: true })
  const original = key => nodes.find(item => item.key === key)
  nodes.push({ id: 'projects', kind: 'smart', parent: null, shown: true, since: 1, removed: {} })
  for (const view of ['workspace', 'workspace-tree', 'groups']) {
    for (const order of ['updated', 'manual']) {
      const pref = { archived: new Set(), orderBy: order, pinned }
      const state = { grouped: view === 'groups', tree: { nodes }, order, separate: true }
      const rows = pickerRows(snapshot, sessions, pref, original, state, {}, view, sidebarOrder())
      const regular = order === 'updated' ? ['b', 'a'] : ['a', 'b']
      const expected = [...pinned, ...regular].map(key => ['workspace:' + key, pinned.includes(key), state.grouped ? 1 : 0])
      if (state.grouped) expected.unshift(['group:group', true, 0])
      assert.deepEqual(rows.map(item => [item.rowKey, item.pinned, item.depth]), expected)
    }
  }
})

test('跨项目全部会话保留历史、未分组和当前草稿，切回时间排序不使用手动排列', () => {
  const data = list(session('old', 1), session('new', 7), session('loose', 4),
    session('draft', 2, { blank: true, retainedBy: { mainView: 1 } }), session('hidden', 20, { blank: true }),
    session('child', 55, { origin: 'subagent' }), session('side', 60, { origin: 'side' }))
  const saved = { order: 'manual', ids: ['old', 'loose', 'new'] }
  const rows = state => sectionSessions(data, 'draft', state, sidebarOrder())
  assert.deepEqual(rows(saved), ['draft', 'old', 'loose', 'new'])
  assert.deepEqual(rows({ ...saved, order: 'updated' }), ['draft', 'new', 'loose', 'old'])
  assert.deepEqual(saved.ids, ['old', 'loose', 'new'])
})

test('分区顺序保留已隐藏和仅归档筛选暂时隐藏的分区位置', () => {
  const layout = { sections: ['workspaces', 'pinned', 'projects', 'allSessions', 'sessions'], hidden: ['pinned'] }
  const state = { tree: { nodes: [{ id: 'projects', shown: true }, { id: 'sessions', shown: false }] } }
  const visible = sectionIds(layout, state, true)
  assert.deepEqual(visible, ['workspaces', 'allSessions'])
  layout.sections = mergeVisibleOrder(layout.sections, visible.reverse())
  assert.deepEqual(sectionIds(layout, state), ['allSessions', 'projects', 'workspaces'])
  layout.hidden = []
  state.tree.nodes[1].shown = true
  assert.deepEqual(sectionIds(layout, state), ['allSessions', 'pinned', 'projects', 'workspaces', 'sessions'])
})

test('本地最近分区不跟随 Host 的原布局开关，归档筛选不修改本地选择', () => {
  const layout = { sections: ['sessions', 'workspaces', 'projects'], hidden: ['projects'], localRecent: true }
  const state = { tree: { nodes: [{ id: 'projects', shown: true, since: 5 }, { id: 'sessions', shown: false, since: 3 }] } }
  assert.deepEqual(sectionIds(layout, state), ['sessions', 'workspaces'])
  assert.deepEqual(sectionIds(layout, state, true), ['workspaces'])
  assert.deepEqual(sectionIds(layout, state), ['sessions', 'workspaces'])
  assert.deepEqual(sectionIds(layout, {}), ['workspaces'])
})

test('折叠分区按成员去重，展开后为折叠的快捷工作区保留计数，隐藏分区不发布', () => {
  const keys = ['pinned', 'sessions', 'projects', 'allSessions', 'workspaces']
  const sessions = ['a', 'b', 'loose']
  const pinned = { ids: ['a', 'loose'], projects: [{ id: 'pin', row: row('w', 'a', 'b') }] }
  const recent = { recent: [{ id: 'loose' }], projects: [{ id: 'recent', row: row('w', 'a', 'b') }] }
  const all = collapsedSections(keys, keys, {}, sessions, pinned, recent)
  assert.equal(all.size, 5)
  assert.deepEqual(all.get('group:section:pinned').sort(), sessions)
  assert.deepEqual(all.get('group:section:sessions'), ['loose'])
  assert.deepEqual(all.get('group:section:projects'), ['a', 'b'])
  assert.deepEqual(all.get('group:section:workspaces'), sessions)
  assert.deepEqual(all.get('group:section:allSessions'), sessions)
  const partial = collapsedSections(['pinned', 'projects'], [], { pin: true }, sessions, pinned, recent)
  assert.deepEqual([...partial], [['workspace:recent', ['a', 'b']]])
})

test('原生目录树的折叠行汇总全部后代、去重并保留未分组会话', () => {
  const workspaces = [row('leaf', 'x'), row('child', 'y'), row('root', 'x', 'z'), row('other', 'o')]
  const parents = new Map([['leaf', 'child'], ['child', 'root']])
  const rows = collapsedWorkspaces(new Set(['root', '']), parents, workspaces, ['loose'])
  assert.deepEqual([...rows], [['workspace:root', ['x', 'y', 'z']], ['workspace:', ['loose']]])
})

test('分区手动拖动不重排不可见的来源，追加新成员后保留全部槽位', () => {
  const before = ['a', 'hidden', 'b', 'offline']
  const after = mergeVisibleOrder(before, ['b', 'new', 'a'])
  assert.deepEqual(after, ['b', 'hidden', 'new', 'offline', 'a'])
  assert.deepEqual(mergeVisibleOrder(after, ['b', 'new', 'a']), after)
})

test('选择器按同级活动排序，等价目录的归属由来源顺序决定，隐藏父级后子目录仍可选', () => {
  const items = ['/a', '/a/', '/a/b', '/a/b/c', '/d'].map((path, i) => ({ ...row(String(i), String(i)), path }))
  const sessions = list(...[1, 2, 3, 4, 5].map((time, i) => session(String(i), time)))
  const pref = { archived: new Set(), pinned: ['1'] }
  function tree(previous) {
    const order = sidebarOrder(previous)
    const rows = pickerRows({ items, archivedSessionIds: [] }, sessions, pref, undefined, {}, {}, 'workspace-tree', order)
    return { sections: order.sections, ids: rows.map(item => [item.row.workspaceId, item.depth]) }
  }
  const before = tree()
  assert.deepEqual(before.ids, [['1', 0], ['4', 0], ['0', 0], ['2', 1], ['3', 2]])
  sessions.byId['0'].updatedAt = 10
  assert.deepEqual(tree(before).ids, before.ids)
  assert.deepEqual(tree().ids, [['1', 0], ['0', 0], ['2', 1], ['3', 2], ['4', 0]])
  pref.archived = new Set(['0', '1'])
  assert.deepEqual(tree().ids, [['4', 0], ['2', 0], ['3', 1]])
})

test('分组选择器裁掉空分支，折叠不漏出原行，副本、最近项目和未同步目录仍可选', () => {
  const snapshot = { items: [row('a', 'chat'), row('b'), row('pending')], archivedSessionIds: [] }
  const sessions = list(session('chat', 20))
  const pref = { archived: new Set(['b']), pinned: [], orderBy: 'manual' }
  const nodes = [
    { id: 'outer', parent: null, kind: 'group' },
    { id: 'inner', parent: 'outer', kind: 'group' },
    { id: 'hidden', parent: null, kind: 'group' },
    { id: 'original', parent: 'inner', kind: 'workspace', key: 'a' },
    { id: 'archived', parent: 'hidden', kind: 'workspace', key: 'b' },
    { id: 'copy', parent: null, kind: 'copy', key: 'a', pinned: true },
    ...['projects', 'sessions'].map(id => ({ id, parent: null, kind: 'smart', shown: true, since: 10, removed: {} })),
  ]
  const original = key => nodes.find(item => item.kind === 'workspace' && item.key === key)
  const state = { grouped: true, order: 'manual' }
  const render = expansion => pickerRows(snapshot, sessions, pref, original, state, expansion, 'flat', sidebarOrder())
  assert.deepEqual(render({}).map(item => item.row.workspaceId), ['a', 'pending'])
  state.tree = { nodes }
  const visible = render({})
  assert.deepEqual(visible.map(item => [item.rowKey, item.depth]), [
    ['workspace:copy', 0], ['group:outer', 0], ['group:inner', 1], ['workspace:a', 2],
    ['group:projects', 0], ['workspace:recent-original', 1], ['workspace:pending', 0],
  ])
  assert.deepEqual(render({ inner: false }).map(item => item.row?.workspaceId), ['a', undefined, undefined, undefined, 'a', 'pending'])
  pref.archived.add('a')
  assert.deepEqual(render({}).map(item => item.row.workspaceId), ['pending'])
})

test('主会话及草稿按最新活动排序，忽略侧会话、子智能体和归档', () => {
  const sessions = list(session('old', 10), session('new', 20), session('fork', 40, { parentId: 'old', origin: 'fork' }),
    session('blank', 30, { blank: true, retainedBy: { mainView: 1 } }), session('side', 70, { origin: 'side' }),
    session('sub', 60, { origin: 'subagent' }), session('archive', 50), session('unknown', NaN))
  const rows = Object.freeze([row('empty', 'absent', 'unknown'), row('early', 'old', 'side', 'sub', 'archive', 'blank'),
    row('same', 'new'), row('last', 'new', 'fork'), row('another')])
  const ordered = orderWorkspaces(rows, sessions, ['archive'], {})
  assert.deepEqual(ids(ordered), ['last', 'early', 'same', 'empty', 'another'])
  assert.equal(ordered[0], rows[3])
  assert.deepEqual(rows[3].sessionIds, ['new', 'fork'])
})

test('运行中有新消息时，工作区与重新打开的工作区菜单都按最新活动排序', () => {
  const rows = [row('active', 'a'), row('done', 'b')]
  const data = list(session('a', 10, { running: true }), session('b', 15))
  const pref = { archived: new Set(), pinned: [] }
  const menu = () => pickerRows({ items: rows, archivedSessionIds: [] }, data, pref, undefined, {}, {}, 'workspace', sidebarOrder())
  assert.deepEqual(ids(menu().map(item => item.row)), ['done', 'active'])
  data.byId.a.updatedAt = 25
  assert.deepEqual(ids(orderWorkspaces(rows, data, [], {})), ['active', 'done'])
  assert.deepEqual(ids(menu().map(item => item.row)), ['active', 'done'])
  assert.equal(data.byId.a.updatedAt, 25)
})

test('工作区会话只在连续运行的区间内保序，保留新加入行和不再运行的行的最新位置', () => {
  const data = list(...['a', 'b', 'c', 'd'].map(id => session(id, 1, { running: id !== 'c' })))
  const statuses = new Map()
  let runs
  function render(rows) {
    const order = sidebarOrder({ runs }, runningSessions(data, statuses))
    runs = order.runs
    return order.sessions('sessions:project', rows)
  }
  assert.deepEqual(render(['a', 'b', 'c', 'd']), ['a', 'b', 'c', 'd'])
  assert.deepEqual(render(['b', 'd', 'a', 'c']), ['a', 'd', 'b', 'c'])
  statuses.set('d', { running: false })
  assert.deepEqual(render(['b', 'd', 'a', 'c']), ['b', 'd', 'a', 'c'])
})

test('分页外的会话更新时保留前五行，新成员按批追加，顺序一致后取消提示', () => {
  const initial = ['a', 'b', 'c', 'd', 'e', 'f']
  const first = sidebarOrder()
  first.keep('sessions', initial)
  const second = sidebarOrder(first)
  const display = second.keep('sessions', ['f', 'g', 'a', 'b', 'c', 'd', 'e'])
  assert.deepEqual(display.slice(0, 5), initial.slice(0, 5))
  assert.equal(second.pending, true)
  const third = sidebarOrder(second)
  assert.deepEqual(third.keep('sessions', ['h', 'g', 'a', 'b', 'd', 'e', 'f']), ['a', 'b', 'd', 'e', 'f', 'g', 'h'])
  const last = sidebarOrder(third)
  last.keep('sessions', ['a', 'b', 'd', 'e', 'f', 'g', 'h'])
  assert.equal(last.pending, false)
})

test('浏览时首发换 ID，正式会话在工作区和最近会话接替草稿，后台新增仍排在末尾', () => {
  const history = Array.from({ length: 60 }, (_, i) => 'old-' + i)
  const first = sidebarOrder()
  first.keep('sessions:project', ['draft', ...history])
  // 目录可能早于导航发布正式会话，交接时两种顺序都只留下一个正式行。
  first.keep('recent', ['draft', ...history, 'sent'])
  const previous = { sections: first.sections, blank: 'draft' }
  const next = sidebarOrder(previous, undefined, 'sent')
  const latest = ['background', 'sent', ...history.toReversed()]
  const expected = ['sent', ...history, 'background']
  assert.deepEqual(next.keep('sessions:project', latest), expected)
  const recent = next.keep('recent', latest.map(id => ({ id })), item => item.id)
  assert.deepEqual(recent.map(item => item.id), expected)
  assert.equal(next.pending, true)
  assert.equal(first.sections.get('recent').ids[0], 'draft')
})

test('只有首发换 ID 时不提示重排，切到历史会话仍按原顺序浏览', () => {
  const first = sidebarOrder()
  first.keep('recent', ['draft', 'a', 'b'])
  const previous = { sections: first.sections, blank: 'draft' }
  const sent = sidebarOrder(previous, undefined, 'sent')
  assert.deepEqual(sent.keep('recent', ['sent', 'a', 'b']), ['sent', 'a', 'b'])
  assert.equal(sent.pending, false)
  const switched = sidebarOrder(previous)
  assert.deepEqual(switched.keep('recent', ['b', 'a']), ['a', 'b'])
})

test('仅在没有活动时按工作区创建时间排，忽略改名时间和无效时间', () => {
  const at = ms => new Date(ms).toISOString()
  const rows = [{ ...row('unknown'), createdAt: 'invalid' }, { ...row('old'), createdAt: at(10), updatedAt: at(70) },
    { ...row('chat', 'chat'), createdAt: at(60) }, { ...row('new'), createdAt: at(30) },
    { ...row('cached'), createdAt: at(50), lastSessionActivityAt: 15 }]
  const sessions = list(session('chat', 20))
  assert.deepEqual(ids(orderWorkspaces(rows, sessions, [], {})), ['new', 'chat', 'cached', 'old', 'unknown'])
  assert.deepEqual(ids(orderWorkspaces(rows, sessions, [], { pinned: ['old'] })), ['old', 'new', 'chat', 'cached', 'unknown'])
  assert.equal(orderWorkspaces(rows, sessions, [], { orderBy: 'manual' }), rows)
})

test('切离草稿保留活动，筛掉该来源或归档草稿后只看其余会话', () => {
  const sessions = list(session('chat', 10), session('other', 20), session('draft', 30, { blank: true }))
  const rows = [row('other', 'other'), row('merged', 'chat', 'draft')]
  assert.deepEqual(ids(orderWorkspaces(rows, sessions, [], {})), ['merged', 'other'])
  assert.deepEqual(ids(orderWorkspaces(rows, sessions, ['draft'], {})), ['other', 'merged'])
  assert.deepEqual(ids(orderWorkspaces(rows, { ...sessions, ids: ['chat', 'other'] }, [], {})), ['other', 'merged'])
})

test('置顶区始终保留来源手动顺序，普通区独立排序', () => {
  const sessions = list(session('a', 20), session('b', 10), session('c', 30), session('d', 20), session('e', 20))
  const rows = ['a', 'b', 'c', 'd', 'e'].map(id => row(id, id))
  const pinned = ['d', 'offline', 'b']
  assert.deepEqual(ids(orderWorkspaces(rows, sessions, [], { pinned })), ['b', 'd', 'c', 'a', 'e'])
  assert.deepEqual(ids(orderWorkspaces(rows, sessions, [], { pinned, orderBy: 'manual' })), ['b', 'd', 'a', 'c', 'e'])
  assert.equal(orderWorkspaces(rows, sessions, [], { orderBy: 'manual' }), rows)
  assert.deepEqual(ids(orderWorkspaces(rows, sessions, [], {})), ['c', 'a', 'd', 'e', 'b'])
})

test('聚合目录仅计算筛选后来源的活动，收起、同名、改名均不影响置顶身份', () => {
  const sessions = list(session('A', 90), session('B', 10), session('C', 70))
  const rows = [row('merged', 'B', 'A'), row('other', 'C')]
  assert.deepEqual(ids(orderWorkspaces(rows, sessions, [], {})), ['merged', 'other'])
  const filtered = { ...sessions, ids: ['B', 'C'] }
  assert.deepEqual(ids(orderWorkspaces(rows, filtered, [], {})), ['other', 'merged'])
  const renamed = [{ ...rows[0], title: 'renamed' }, rows[1]]
  assert.deepEqual(ids(orderWorkspaces(renamed, filtered, [], { pinned: ['merged'] })), ['merged', 'other'])
})

test('新活动只移动普通工作区，读取状态变化不改变顺序', () => {
  const rows = ['p1', 'p2', 'o1', 'o2'].map(id => row(id, id))
  const sessions = list(session('p1', 2), session('p2', 3), session('o1', 4), session('o2', 5))
  const order = () => ids(orderWorkspaces(rows, sessions, [], { pinned: ['p1', 'p2'] }))
  assert.deepEqual(order(), ['p1', 'p2', 'o2', 'o1'])
  sessions.byId.o1.retainedBy.mainView = 1
  assert.deepEqual(order(), ['p1', 'p2', 'o2', 'o1'])
  sessions.byId.o1.updatedAt = 9
  assert.deepEqual(order(), ['p1', 'p2', 'o1', 'o2'])
  sessions.byId.p1.updatedAt = 8
  assert.deepEqual(order(), ['p1', 'p2', 'o1', 'o2'])
})

test('两组排序可任意搭配，原生操作和 Agents 的选择及回调保持独立', () => {
  const items = [{ id: 'workspace' }, { type: 'label', id: 'order-by', text: '排序方式' },
    { id: 'manual', icon: {}, label: '手动排序' }, { id: 'updated', icon: {}, label: '最近更新' },
    { id: 'show-archived' }, { id: 'aggregate/agents-all' }]
  for (const sessionOrder of ['updated', 'manual']) {
    for (const workspaceOrder of ['updated', 'manual']) {
      const selectedIds = ['workspace', sessionOrder, 'show-archived', 'aggregate/agents-all']
      const called = []
      const options = workspaceOrderMenu({ items, selectedIds, onSelect: id => called.push(id), onClose: () => called.push('closed') },
        workspaceOrder, next => called.push('workspaces:' + next), key => key)
      assert.deepEqual(options.selectedIds, [...selectedIds, 'workspace-order/' + workspaceOrder])
      const modes = options.items.filter(item => item.label === '手动排序')
      assert.equal(modes.length, 2)
      assert.equal(modes[0].icon, modes[1].icon)
      assert.deepEqual(options.items.filter(item => item.type === 'label').map(item => item.text), ['sessionOrder', 'workspaceOrder'])
      for (const id of selectedIds) options.onSelect(id)
      options.onSelect('workspace-order/manual')
      assert.deepEqual(called, [...selectedIds, 'workspaces:manual', 'closed'])
    }
  }
})

test('来源清单未到齐时临时沿用上次活动，撤掉预览后只统计真实主会话', () => {
  const sessions = list(session('live', 70), session('pending', 10))
  const rows = [row('live', 'live'), row('pending', 'pending'), row('cached')]
  const previews = rows.map((workspace, index) => ({ ...workspace, lastSessionActivityAt: [20, 60, 90][index] }))
  assert.deepEqual(ids(orderWorkspaces(previews, sessions, [], {})), ['cached', 'live', 'pending'])
  assert.deepEqual(ids(orderWorkspaces(previews, sessions, [], { orderBy: 'manual' })), ['live', 'pending', 'cached'])
  assert.deepEqual(ids(orderWorkspaces(rows, sessions, [], {})), ['live', 'pending', 'cached'])
})

test('聚合别名只迁移对应的旧置顶，去重后取消不会因别名重现而反弹', () => {
  const workspaces = [{ ...row('group'), workspaceAliases: ['old', 'original'] }, row('other')]
  const ids = Object.freeze(['old', 'group', 'original', 'offline'])
  const pins = reconcilePins(ids, workspaces)
  assert.deepEqual(pins, ['group', 'offline'])
  assert.deepEqual(reconcilePins(pins.filter(id => id !== 'group'), workspaces), ['offline'])
  assert.deepEqual(reconcilePins(['old'], workspaces), ['group'])
  assert.equal(reconcilePins(pins, workspaces), pins)
})

test('ACP 的零时间与缺少活动的目录同序，预览也不能提前', () => {
  const sessions = list(session('acp', 0), session('real', 1), session('unknown', undefined))
  const rows = [row('empty'), row('acp', 'acp'), row('unknown', 'unknown'),
    { ...row('preview'), lastSessionActivityAt: 0 }, row('active', 'acp', 'real')]
  assert.deepEqual(ids(orderWorkspaces(rows, sessions, [], {})), ['active', 'empty', 'acp', 'unknown', 'preview'])
})

test('共享偏好按挂载点和 Profile 隔离，旧记录合并置顶并优先使用聚合页排序', () => {
  const base = 'https://host/app/'
  const legacy = mode => 'dsh.workspace-order.v1.' + JSON.stringify([base, mode])
  const old = new Map([[legacy('dsh'), { orderBy: 'updated', pinned: ['a'] }],
    [legacy('aggregate'), { orderBy: 'manual', pinned: ['group'] }],
    [legacy('acp:test'), { orderBy: 'updated', pinned: ['group'] }]])
  assert.equal(preferenceKey(base, 'alpha'), preferenceKey(base + '?mode=codex', 'alpha'))
  assert.notEqual(preferenceKey(base, 'alpha'), preferenceKey(base, 'beta'))
  assert.notEqual(preferenceKey(base, 'alpha'), preferenceKey('https://host/other/', 'alpha'))
  const prefs = migratePreferences(base, [...old.keys()].reverse(), key => old.get(key))
  assert.equal(prefs.orderBy, undefined, '旧排序偏好不能回填 Profile')
  const keys = [{ workspaceId: 'group', workspaceAliases: [JSON.stringify(['dsh', 'a']), JSON.stringify(['aggregate', 'group']), JSON.stringify(['acp:test', 'group'])] }]
  assert.deepEqual(reconcilePins(prefs.pinned, keys), ['group'])
  assert.deepEqual(reconcilePins(prefs.pinned, keys, ['group']), [])
})
