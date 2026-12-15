import { visibleSessionIds } from '@deepseek-ai/dsh-client-ui-workspace/src/client/tree.ts'

/** 以 Web 挂载点和当前页面模式标识连接，刷新及断线重连不改变偏好。 */
export function preferenceKey(base, mode = 'dsh') {
  return 'dsh.workspace-order.v1.' + JSON.stringify([new URL('./', base).href, mode])
}

/** 按工作区活动及置顶给出显示顺序，原生树仍以来源顺序建立父子关系及拖放锚点。 */
export function orderWorkspaces(rows, list, archivedSessionIds, { orderBy = 'updated', pinned = [] }) {
  if (orderBy === 'manual' && !pinned.length) return rows
  const pins = new Set(pinned)
  const latest = new Map()
  if (orderBy === 'updated') {
    // 沿用来源筛选后的主会话集合。原生会额外展示当前空草稿，它不代表实际活动。
    const visible = new Set(visibleSessionIds(list, archivedSessionIds, 'default'))
    for (const row of rows) {
      // 聚合来源未到齐时可附上上次确认的同一组活动，完整列表会撤掉预览。
      // ACP 等来源以 0 表示缺失时间，和空工作区使用相同的排序基准。
      let time = Number.isFinite(row.lastSessionActivityAt) ? Math.max(0, row.lastSessionActivityAt) : 0
      for (const id of row.sessionIds) {
        if (!visible.has(id)) continue
        const { blank, updatedAt } = list.byId[id]
        if (!blank && Number.isFinite(updatedAt)) time = Math.max(time, updatedAt)
      }
      latest.set(row, time)
    }
  }
  // 原地排序会改写来源顺序。相同时间和无活动行依靠稳定排序恢复手动顺序。
  return rows.toSorted((a, b) => Number(pins.has(b.workspaceId)) - Number(pins.has(a.workspaceId))
    || (orderBy === 'updated' ? latest.get(b) - latest.get(a) : 0))
}

/** 目录核对合并前后的 ID 可以不同。只迁移明确的别名，保留离线和筛选隐藏的置顶。 */
export function reconcilePins(pinned, rows) {
  if (!pinned.length) return pinned
  const aliases = new Map()
  for (const { workspaceId, workspaceAliases } of rows) {
    if (!workspaceAliases) continue
    for (const id of workspaceAliases) if (id !== workspaceId) aliases.set(id, workspaceId)
  }
  if (!pinned.some(id => aliases.has(id))) return pinned
  return [...new Set(pinned.map(id => aliases.get(id) ?? id))]
}
