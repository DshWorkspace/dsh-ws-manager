import {
  orderByRecency, pinCurrentBlank, reconcileManualOrder, sessionMemberIds,
} from '@deepseek-ai/dsh-client-ui-workspace/src/client/tree.ts'

/** 独立会话列表按自身顺序分页。置顶只影响行上的图钉，不影响这里的排名。 */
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

/** 最近列表沿用 Host 开关，仅归档筛选临时隐藏它们，不改变菜单的勾选。 */
export function sectionIds(layout, state, archivedOnly = false) {
  return layout.sections.filter(id => recentSections.includes(id)
    ? !archivedOnly && state.tree?.nodes.some(node => node.id === id && node.shown)
    : !layout.hidden.includes(id))
}
