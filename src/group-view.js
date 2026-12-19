import { latestActivity, sessionActivity, workspaceTime } from './order.js'

function qualifies(group, key, time) {
  return time > Math.max(group.since, group.removed[key] ?? 0)
}

/** 先把共享位置映射到当前来源，再做同级排序。筛选和折叠不会改变手动顺序或会话归属。 */
export function groupView({ workspaces, list, rowState }, preferences, state, drafts) {
  const { tree, order, expansion } = state
  const activity = sessionActivity(list, rowState.archivedSessionIds)
  const archived = rowState.archivedFilter === 'only'
  const catalog = new Map()
  for (const row of workspaces) {
    const item = preferences.original(row.workspaceId)
    if (item) catalog.set(item.key, { row, item, time: workspaceTime(row, activity) })
  }
  const index = new Map()
  const siblings = new Map()
  const accounts = new Map()
  const recent = []
  const add = item => {
    index.set(item.id, item)
    if (!siblings.has(item.parent)) siblings.set(item.parent, [])
    siblings.get(item.parent).push(item)
    if (item.row) accounts.set(item.id, item.row)
  }
  for (const node of tree.nodes) {
    const entry = catalog.get(node.key)
    if (node.kind === 'smart') {
      if (!node.shown || archived) continue
      if (node.id === 'projects') {
        for (const [key, { row, item }] of catalog) {
          const time = latestActivity(row, activity, false)
          if (qualifies(node, key, time)) add({ id: 'recent-' + item.id, parent: node.id,
            kind: 'project', row, time, recent: { id: node.id, key, activity: time } })
        }
      } else {
        for (const [id, time] of activity) {
          const key = preferences.sessionKey(id)
          if (list.byId[id].blank && !drafts.has(id)) continue
          if (qualifies(node, key, time)) recent.push({ id, time, recent: { id: node.id, key, activity: time } })
        }
        recent.sort((a, b) => b.time - a.time)
      }
    } else if (node.kind !== 'group' && !entry) continue
    add({ ...node, row: entry?.row, time: entry?.time })
  }
  // 原行优先，确保原生搜索定位不落到副本。尚待补齐的目录仍须参与原生会话归属核算。
  const projected = []
  for (const row of workspaces) {
    const id = preferences.original(row.workspaceId)?.id
    projected.push({ ...row, workspaceId: id ?? 'pending-' + row.workspaceId })
  }
  for (const [id, row] of accounts) {
    if (index.get(id).kind !== 'workspace') projected.push({ ...row, workspaceId: id })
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
    return rows.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned)
      || (order === 'updated' || parent === 'projects' ? b.time - a.time : 0))
  }
  return { roots: arrange(null), index, accounts, projected, recent }
}

/** 只标注原生分区实际显示的会话。一次扫描批量匹配，和 DSH 的 owningGroupKey 一样取首个所属工作区。 */
export function recentWorkspaceLabels(workspaces, ids) {
  if (!ids.length) return []
  const owners = new Map(ids.map(id => [id, undefined]))
  for (const row of workspaces) {
    for (const id of row.sessionIds) {
      if (owners.has(id) && !owners.get(id)) owners.set(id, row)
    }
  }
  return ids.map((id, i) => {
    const row = owners.get(id)
    if (!row) return
    // 使用同一份原生工作区记录判断相邻关系，同名目录仍然分开。
    const position = owners.get(ids[i - 1]) === row ? 'continuation'
      : owners.get(ids[i + 1]) === row ? 'start' : 'single'
    return { workspaceId: row.workspaceId, title: row.title, position }
  })
}

/** 空归档分支不显示。原生树负责根据当前筛选判断一个工作区是否有可见归档。 */
export function visibleNodes(roots, sections, archived) {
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
        if (!hasChildren && archived) { result.pop(); continue }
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
