import { latestActivity, sessionActivity, workspaceTime } from './order.js'

function qualifies(group, key, time) {
  return time > Math.max(group.since, group.removed[key] ?? 0)
}

/** 按实际关掉的标签核对主会话，不受当前侧栏的筛选、分页和草稿可见性影响。 */
export function closedRecentSessions(group, ids, byId, archived, sessionKey) {
  const activity = sessionActivity({ ids, byId }, archived)
  const items = []
  for (const id of ids) {
    const key = sessionKey(id)
    const time = activity.get(id)
    // 按项目关闭可能包含暂缺目录的标签，此时用 Host 确认时间作为移除界限。
    if (!byId[id] || qualifies(group, key, time)) items.push({ key, activity: time ?? 0 })
  }
  return items
}

/** 先把共享位置映射到当前来源，再做同级排序。筛选和折叠不会改变手动顺序或会话归属。 */
export function groupView({ workspaces, list, rowState, archivedSessions }, preferences, state, drafts, browsing) {
  const { tree, order, expansion } = state
  const running = browsing?.running
  const activity = sessionActivity(list, rowState.archivedSessionIds, running)
  // 排序使用本轮起点。加入、移除及重新出现一律依据最新活动。
  const live = running?.size ? sessionActivity(list, rowState.archivedSessionIds) : activity
  const archived = rowState.archivedFilter === 'only'
  const catalog = new Map()
  for (const row of workspaces) {
    const item = preferences.original(row.workspaceId)
    if (item) catalog.set(item.key, { row, item, time: workspaceTime(row, activity) })
  }
  const index = new Map()
  const siblings = new Map()
  const accounts = new Map()
  let recent = []
  const add = item => {
    index.set(item.id, item)
    if (!siblings.has(item.parent)) siblings.set(item.parent, [])
    siblings.get(item.parent).push(item)
    if (item.row) accounts.set(item.id, item.row)
  }
  for (const node of tree.nodes) {
    const entry = catalog.get(node.key)
    if (node.kind === 'smart') {
      if (!node.shown || archived || state.workspaceFilter === 'only') continue
      if (node.id === 'sessions' && state.workspacesOnly) continue
      if (node.id === 'projects') {
        for (const [key, { row, item }] of catalog) {
          if (item.archived) continue
          const time = latestActivity(row, live, false)
          if (qualifies(node, key, time)) add({ id: 'recent-' + item.id, parent: node.id, kind: 'project', row,
            time: live === activity ? time : latestActivity(row, activity, false), recent: { id: node.id, key, activity: time } })
        }
      } else {
        for (const [id, time] of live) {
          if (archivedSessions?.has(id)) continue
          const key = preferences.sessionKey(id)
          if (list.byId[id].blank && !drafts.has(id)) continue
          if (qualifies(node, key, time)) recent.push({ id, time: activity.get(id),
            recent: { id: node.id, key, activity: time, sessionId: id } })
        }
        recent.sort((a, b) => b.time - a.time)
        if (running?.size > 1) recent = groupRunning(recent, running, workspaces)
        if (browsing) recent = browsing.keep('recent', recent, item => item.id)
      }
    } else if (node.kind !== 'group' && !entry) continue
    add({ ...node, archived: entry?.item.archived, row: entry?.row, time: entry?.time })
  }
  function arrange(parent) {
    const rows = []
    for (const item of siblings.get(parent) ?? []) {
      if (!item.row) {
        item.children = arrange(item.id)
        const descendants = item.id === 'sessions' ? recent : item.children
        item.time = descendants.length ? descendants.reduce((time, child) => Math.max(time, child.time), 0) : item.created
      }
      item.open = expansion[item.id] ?? !item.row
      rows.push(item)
    }
    const updated = order === 'updated' || parent === 'projects'
    rows.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned)
      || (updated && !a.pinned ? b.time - a.time : 0))
    if (!updated || !browsing) return rows
    const fixed = rows.filter(item => item.pinned).length
    return browsing.keep('group:' + parent, rows, item => item.id, fixed)
  }
  const roots = arrange(null)
  if (state.workspacesOnly) return { roots, accounts }
  // 原行优先，确保原生搜索定位不落到副本。尚待补齐的目录仍须参与原生会话归属核算。
  const projected = []
  for (const row of workspaces) {
    const id = preferences.original(row.workspaceId)?.id
    projected.push({ ...row, workspaceId: id ?? 'pending-' + row.workspaceId })
  }
  for (const [id, row] of accounts) {
    if (index.get(id).kind !== 'workspace') projected.push({ ...row, workspaceId: id })
  }
  return { roots, index, accounts, projected, recent }
}

// 项目归拢与标签使用同一归属。和 DSH 的 owningGroupKey 一样取首个所属工作区。
function workspaceOwners(workspaces, ids) {
  const owners = new Map(Array.from(ids, id => [id, undefined]))
  for (const row of workspaces) {
    for (const id of row.sessionIds) {
      if (owners.has(id) && !owners.get(id)) owners.set(id, row)
    }
  }
  return owners
}

/** 非运行会话是分界。每段中按工作区第一次出现的顺序归拢，未分组会话各自独立。 */
function groupRunning(recent, running, workspaces) {
  const owners = workspaceOwners(workspaces, running.keys())
  const groups = new Map()
  const result = []
  function flush() {
    for (const items of groups.values()) result.push(...items)
    groups.clear()
  }
  for (const item of recent) {
    if (!running.has(item.id)) {
      flush()
      result.push(item)
      continue
    }
    const key = owners.get(item.id) ?? item.id
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item)
  }
  flush()
  return result
}

/** 只标注原生分区实际显示的会话。 */
export function recentWorkspaceLabels(workspaces, ids) {
  if (!ids.length) return []
  const owners = workspaceOwners(workspaces, ids)
  return ids.map((id, i) => {
    const row = owners.get(id)
    if (!row) return
    // 使用同一份原生工作区记录判断相邻关系，同名目录仍然分开。
    const position = owners.get(ids[i - 1]) === row ? 'continuation'
      : owners.get(ids[i + 1]) === row ? 'start' : 'single'
    return { workspaceId: row.workspaceId, path: row.path, title: row.title, position }
  })
}

/** 归档视图和工作区选择器都只保留有匹配工作区的分支。 */
export function visibleNodes(roots, sections, hideEmpty) {
  const result = []
  function visit(items, depth) {
    let any = false
    for (const item of items) {
      const start = result.length
      if (item.row && !sections.has(item.id)) continue
      // 原行沿用 DSH 工作区 ID。副本和最近项目用位置 ID，与标题、行动画和订阅者一致。
      const key = item.kind === 'workspace' ? item.row.workspaceId : item.id
      const rowKey = (item.row ? 'workspace:' : 'group:') + key
      result.push({ ...item, depth, rowKey })
      if (!item.row) {
        const hasChildren = visit(item.children, depth + 1)
        if (!hasChildren && hideEmpty) { result.pop(); continue }
        if (!item.open) result.length = start + 1
      }
      any = true
    }
    return any
  }
  visit(roots, 0)
  return result
}

/** 只汇总可见的折叠行。子树保留完整成员，同一会话经原行、副本或智能组进入同一行时只取一次。 */
export function collapsedRows(visible, recent) {
  const rows = new Map()
  function collect(item, ids) {
    if (item.row) {
      for (const id of item.row.sessionIds) ids.add(id)
    } else if (item.id === 'sessions') {
      for (const session of recent) ids.add(session.id)
    } else {
      for (const child of item.children) collect(child, ids)
    }
  }
  for (const item of visible) {
    if (item.open) continue
    const ids = new Set()
    collect(item, ids)
    rows.set(item.rowKey, [...ids])
  }
  return rows
}

/** 以显示顺序批量移动，锚点只取同一置顶分区内的可见兄弟。 */
export function dropPosition(rows, ids, target, fraction) {
  const moving = new Set(ids)
  const index = new Map(rows.map(item => [item.id, item]))
  if (ids.some(id => !index.has(id))) return
  if (!target) return { parent: null, marker: 'root' }
  const inside = target.kind === 'group' && fraction >= 0.25 && fraction <= 0.75
  const parent = inside ? target.id : target.parent
  if (target.recent || moving.has(target.id)) return
  for (let id = parent; id; id = index.get(id)?.parent) if (moving.has(id)) return
  if (inside) return { parent, marker: target.id, edge: 'inside' }
  const flags = new Set(ids.map(id => index.get(id)?.pinned))
  let anchor = target
  let after = fraction > 0.5
  if (!flags.has(target.pinned)) {
    const pinned = flags.has(true)
    const siblings = rows.filter(item => item.parent === parent && !moving.has(item.id) && !item.recent)
    anchor = pinned ? siblings.find(item => !item.pinned) : siblings.findLast(item => item.pinned)
    after = !pinned
  }
  return { parent, anchor: anchor.id, after, marker: anchor.id, edge: after ? 'after' : 'before' }
}
