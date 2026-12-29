import { owningParentFolder } from '@deepseek-ai/dsh-client-ui-workspace/src/client/tree.ts'
import { groupView, visibleNodes } from './group-view.js'
import { orderWorkspaces } from './order.js'

/** 保留原生选择器的工作区身份。位置只区分菜单行，不作为创建会话的目标。 */
export function pickerRows(snapshot, list, preference, original, state, expansion, groupBy, browsing) {
  const { archivedSessionIds } = snapshot
  const workspaces = snapshot.items.filter(row => !preference.archived.has(row.workspaceId))
  const pins = new Set(preference.pinned)
  function workspace(row, depth = 0) {
    return { row, depth, pinned: pins.has(row.workspaceId), rowKey: 'workspace:' + row.workspaceId }
  }
  // 选择器没有独立置顶区，各视图都沿用同级置顶优先的默认排序。
  if (state.grouped && state.tree) {
    const { roots, accounts } = groupView({ workspaces, list, rowState: { archivedSessionIds } }, { original },
      { tree: state.tree, order: state.order, expansion, workspacesOnly: true, separate: state.separate }, undefined, browsing)
    const rows = visibleNodes(roots, accounts, true)
    // 预览和刚加入的目录尚无共享位置。已折叠组中的成员仍在 accounts 里，不能再次列在根层。
    const placed = new Set(accounts.values())
    for (const row of workspaces) if (!placed.has(row)) rows.push(workspace(row))
    return rows
  }

  const sorted = orderWorkspaces(workspaces, list, archivedSessionIds, preference)
  const fixed = sorted.filter(row => pins.has(row.workspaceId)).length
  const rows = browsing.keep('picker', sorted, row => row.workspaceId, fixed)
  if (groupBy !== 'workspace-tree') return rows.map(row => workspace(row))

  // 和 DSH 一样用来源顺序确定等价路径的父级，再按排序结果依次列出兄弟目录。
  const byPath = new Map(workspaces.map(row => [row.path, row]))
  const paths = [...byPath.keys()]
  const children = Map.groupBy(rows, row => byPath.get(owningParentFolder(row.path, paths)))
  const result = []
  function visit(parent, depth) {
    for (const row of children.get(parent) ?? []) {
      result.push(workspace(row, depth))
      visit(row, depth + 1)
    }
  }
  visit(undefined, 0)
  return result
}
