/** 连接和 Profile 共享显示偏好。手动排列仍由各页的原生服务保存。 */
export function preferenceKey(base, profile) {
  return 'dsh.workspace-order.v2.' + JSON.stringify([new URL('./', base).href, profile])
}

export const pageKey = (mode, id) => JSON.stringify([mode, id])

/** 旧记录只有页面行 ID。尚未加载的来源等目录就绪后再按别名归并。 */
export function migratePreferences(base, names, read) {
  const prefix = 'dsh.workspace-order.v1.'
  const mount = new URL('./', base).href
  const saved = new Map()
  const pinned = []
  for (const name of names) {
    if (!name.startsWith(prefix)) continue
    try {
      const [url, mode] = JSON.parse(name.slice(prefix.length))
      if (url !== mount) continue
      const preferences = read(name)
      saved.set(mode, preferences.orderBy)
      for (const id of preferences.pinned) pinned.push(pageKey(mode, id))
    } catch {
      // 损坏的旧页不影响其他来源。
    }
  }
  return { orderBy: saved.get('aggregate') ?? saved.get('dsh') ?? saved.values().next().value ?? 'updated', pinned, unpinned: [] }
}

/** 统一主会话的活动口径，保留切离草稿的创建时间。 */
export function sessionActivity(list, archivedSessionIds) {
  const activity = new Map()
  const archived = new Set(archivedSessionIds)
  for (const id of list.ids) {
    const session = list.byId[id]
    if (!session || archived.has(id) || session.origin === 'side' || session.origin === 'subagent') continue
    if (Number.isFinite(session.updatedAt) && session.updatedAt > 0) activity.set(id, session.updatedAt)
  }
  return activity
}

/** 缓存预览仅用于排序，不能让历史记录进入智能组。 */
export function latestActivity(row, activity, preview = true) {
  let time = preview && Number.isFinite(row.lastSessionActivityAt) ? Math.max(0, row.lastSessionActivityAt) : 0
  for (const id of row.sessionIds) time = Math.max(time, activity.get(id) ?? 0)
  return time
}

export function workspaceTime(row, activity) {
  return latestActivity(row, activity) || Math.max(0, Date.parse(row.createdAt) || 0)
}

/** 逻辑树显示、落点和 Host 调序共用同一分段规则。组和副本只在当前位置置顶。 */
export function fixedPin(item, workspacePinsFirst = true) {
  return !!item.pinned && (workspacePinsFirst || item.kind !== 'workspace')
}

/** 按工作区活动及置顶给出显示顺序，原生树仍以来源顺序建立父子关系及拖放锚点。 */
export function orderWorkspaces(rows, list, archivedSessionIds, { orderBy = 'updated', pinned = [] }, workspacePinsFirst = true) {
  if (orderBy === 'manual' && (!workspacePinsFirst || !pinned.length)) return rows
  const pins = new Set(workspacePinsFirst ? pinned : [])
  const latest = new Map()
  if (orderBy === 'updated') {
    const activity = sessionActivity(list, archivedSessionIds)
    for (const row of rows) latest.set(row, workspaceTime(row, activity))
  }
  // 原地排序会改写来源顺序。相同时间和无活动行依靠稳定排序恢复手动顺序。
  return rows.toSorted((a, b) => Number(pins.has(b.workspaceId)) - Number(pins.has(a.workspaceId))
    || (orderBy === 'updated' && !pins.has(a.workspaceId) ? latest.get(b) - latest.get(a) : 0))
}

/** 目录核对合并前后的 ID 可以不同。只迁移明确的别名，保留离线和筛选隐藏的置顶。 */
export function reconcilePins(pinned, rows, unpinned = []) {
  if (!pinned.length) return pinned
  const aliases = new Map()
  for (const { workspaceId, workspaceAliases } of rows) {
    if (!workspaceAliases) continue
    for (const id of workspaceAliases) if (id !== workspaceId) aliases.set(id, workspaceId)
  }
  if (!pinned.some(id => aliases.has(id))) return pinned
  const removed = new Set(unpinned)
  return [...new Set(pinned.map(id => aliases.get(id) ?? id).filter(id => !removed.has(id)))]
}
