import { cloneElement, useLayoutEffect, useRef } from 'react'
import { recentWorkspaceLabels } from './group-view.js'
import { SessionRow } from './group-rows.jsx'
import { recentSessionList } from './recent-drafts.jsx'

// 分页前去掉原生置顶优先级，分页后只恢复图钉。拖放仍按眼前完整的顺序处理。
export function displayPin(element, pins) {
  if (!pins?.has(element.key) || element.props.node.archived || element.props.node.pinned) return element
  return cloneElement(element, { node: { ...element.props.node, pinned: true } })
}

// 用一个临时工作区复用原生分页、会话行和拖放，不向 Host 登记目录。
export function useSessionSection(Tree, native, id, ids, current, prioritize = false) {
  const members = id === 'recent' ? recentSessionList(native.list, ids, current) : { ...native.list, ids }
  const tree = Tree({ ...native, list: members, workspaces: [{ workspaceId: id, sessionIds: ids }],
    rowState: prioritize ? native.rowState : { ...native.rowState, pinnedSessionIds: [] },
    groupExpansion: { [id]: true }, nestWorkspaces: false,
    setGroupExpanded() {} })
  const list = tree.props.children[1]
  let section = list.props.children[1][0]
  const [header, nested, rows, overflow] = section?.props.children ?? []
  const manual = useRef()
  const automatic = useRef(false)
  const last = rows?.at(-1)?.props
  const node = last?.node
  // 原生分页只增不减。末行失去自动展示条件时，让 DSH 重新核算还需露出的行。
  const attention = node && !node.blank && (node.running || node.runningSubagentCount > 0
    || node.pendingInteraction || node.completed || node.id === last.currentId)
  useLayoutEffect(() => {
    if (!ids.length) manual.current = undefined
    if (!ids.length || (automatic.current && !attention)) {
      header?.props.dropWatermarks(key => key === id)
      manual.current?.()
    }
    automatic.current = attention
  })
  if (overflow) {
    // 原生展开操作写入点击时确定的绝对条数（含全部展开）。只需保留最后一次，重算时恢复手动范围。
    const toggle = () => {
      manual.current = overflow.props['aria-expanded'] ? undefined : overflow.props.onClick
      automatic.current = false
      overflow.props.onClick()
    }
    section = cloneElement(section, {}, header, nested, rows, cloneElement(overflow, { onClick: toggle }))
  }
  return [section, tree]
}

// 原生分区直接包含标题、会话和展开按钮。只有分区本身有层级，行距由 DSH 控制。
export function renderSessionSection(section, heading, item, rowKeys, native, preferences, t, recent, drafts) {
  const { groups } = preferences
  const locale = preferences.locale.getSnapshot()
  const [, , sessions, overflow] = section.props.children
  const details = recent ? new Map(recent.map((item, i) => [item.id, i])) : null
  // 原生分页会把当前草稿提到最前，分页后还原最近列表已确定的显示顺序。
  const ordered = details ? sessions.toSorted((a, b) => details.get(a.key) - details.get(b.key)) : sessions
  const flat = !heading || !!details
  const labels = flat && recentWorkspaceLabels(native.workspaces, ordered.map(element => element.key))
  const pins = flat && !recent ? new Set(native.rowState.pinnedSessionIds) : native.displayPins
  const children = ordered.map((row, i) => {
    let element = displayPin(row, pins)
    if (section.key === 'pinned') element = cloneElement(element, { drag: undefined })
    const rowKey = 'session:' + section.key + ':' + element.key
    rowKeys.push(rowKey)
    return <SessionRow key={rowKey} locale={locale} element={element} rowKey={rowKey} recent={details && recent[details.get(element.key)].recent}
      draft={details && drafts.get(element.key)?.input} workspace={labels?.[i]} native={native} groups={groups} t={t}/>
  })
  const content = details && !details.size ? <div className="wo-empty">{t('emptySessions')}</div> : children
  if (overflow) rowKeys.push(overflow.props['data-row-key'])
  return cloneElement(section, { key: item?.id ?? section.key, 'data-wo-recent': flat || undefined,
    style: { '--dsh-workspace-indent': (item?.depth ?? 0) * 12 + 'px' } }, heading, content, overflow)
}
