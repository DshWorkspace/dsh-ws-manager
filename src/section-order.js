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

/** 来源、归档或暂未加载的会话不能被局部拖动覆盖；新成员追加到已有槽位之后。 */
export function mergeSessionOrder(previous, ids) {
  const visible = new Set(ids)
  let next = 0
  const merged = previous.map(id => visible.has(id) ? ids[next++] : id)
  return merged.concat(ids.slice(next))
}
