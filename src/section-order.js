import {
  orderByRecency, pinCurrentBlank, reconcileManualOrder, sessionMemberIds,
} from '@deepseek-ai/dsh-client-ui-workspace/src/client/tree.ts'

/** 旧偏好未记录三处选择，按自动处理。分区是否折叠、当前是否有成员均不改变优先级。 */
export function pinsFirst(layout, scope) {
  if (!layout.enabled) return true
  const mode = layout.pinPriority?.[scope] ?? 'auto'
  if (mode !== 'auto') return mode === 'always'
  return layout.hidden.includes('pinned') || layout.pins === (scope === 'workspaces' ? 'chats' : 'workspaces')
}

/** 仅计算独立会话列表的基础顺序。原生分区再按实际置顶优先级分段和分页。 */
export function sectionSessions(list, current, flat, browsing) {
  const members = sessionMemberIds(list)
  const manual = flat.order === 'manual'
  const order = manual ? reconcileManualOrder(members, flat.ids, list.byId) : orderByRecency(members, list.byId)
  const ids = pinCurrentBlank(order, list.byId[current]?.blank ? current : undefined)
  return manual ? ids : browsing.sessions('sessions:all', ids)
}

/** 分区和会话只重排可见成员。保留筛选、隐藏或暂未加载成员的位置，新成员追加在后。 */
export function mergeVisibleOrder(previous, ids) {
  const visible = new Set(ids)
  let next = 0
  const merged = previous.map(id => visible.has(id) ? ids[next++] : id)
  return merged.concat(ids.slice(next))
}

export const recentSections = ['projects', 'sessions']

/** 首次进入分区布局时沿用原有开关。此后仅共享起点和移除记录，归档筛选不改勾选。 */
export function sectionIds(layout, state, archivedOnly = false) {
  return layout.sections.filter(id => {
    if (layout.hidden.includes(id)) return false
    if (!recentSections.includes(id)) return true
    if (archivedOnly || !state.tree) return false
    const group = state.tree.nodes.find(node => node.id === id)
    return layout.localRecent ? group.since !== undefined : group.shown
  })
}

/** 分区只发布成员，不在这里判断运行或未读。独立置顶区内的会话可能也在置顶项目中。 */
export function collapsedSections(keys, collapsed, expansion, sessions, pinned, shortcuts) {
  const rows = new Map()
  for (const id of keys) {
    const items = id === 'pinned' ? pinned : id === 'projects' ? shortcuts : undefined
    if (!collapsed.includes(id)) {
      for (const item of items?.projects ?? []) {
        if (!expansion[item.id]) rows.set('workspace:' + item.id, item.row.sessionIds)
      }
      continue
    }
    let members = sessions
    if (items) {
      const ids = new Set(items.ids)
      for (const { row } of items.projects) for (const session of row.sessionIds) ids.add(session)
      members = [...ids]
    } else if (id === 'sessions') members = shortcuts.recent.map(item => item.id)
    rows.set('group:section:' + id, members)
  }
  return rows
}

/** 分区布局会取代 Pulse 对原生视图的推断。沿 DSH 已解析的父级把子目录计入可见的折叠祖先。 */
export function collapsedWorkspaces(folded, parents, workspaces, ungrouped) {
  const rows = new Map()
  if (!folded.size) return rows
  for (const row of workspaces) {
    let owner = row.workspaceId
    while (owner !== undefined && !folded.has(owner)) owner = parents.get(owner)
    if (owner === undefined) continue
    const key = 'workspace:' + owner
    if (!rows.has(key)) rows.set(key, new Set())
    const ids = rows.get(key)
    for (const id of row.sessionIds) ids.add(id)
  }
  for (const [key, ids] of rows) rows.set(key, [...ids])
  if (folded.has('')) rows.set('workspace:', ungrouped)
  return rows
}
