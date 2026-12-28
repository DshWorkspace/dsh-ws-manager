import { Button, IconUnarchiveOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { cloneElement, useMemo, useSyncExternalStore } from 'react'
import { ArchiveMark } from './pin.jsx'
import { restoreWorkspace } from './workspace-archive.js'

// 流式正文命中用摘要替代工作区名。标记放在原生标题旁，不改复制的标题、摘要和高亮区间。
function ArchivedExcerpt({ row, label }) {
  const card = row.type(row.props)
  const { anchor } = card.props
  const [heading, ...body] = anchor.props.children
  const marked = cloneElement(heading, {}, ...heading.props.children, <ArchiveMark label={label}/>)
  return cloneElement(card, { anchor: cloneElement(anchor, {}, marked, ...body) })
}

/** 原生搜索只列会话。另查已归档目录的名称和路径，空目录也能找回。 */
export function ArchiveSearch({ Search, native, preferences, t }) {
  const { archived, archivedSessions } = useSyncExternalStore(preferences.subscribe, preferences.getSnapshot)
  const { groups, sidebarFilter } = preferences
  const online = useSyncExternalStore(groups.subscribe, () => groups.getSnapshot().online)
  const listState = native.useSessions(state => state)
  const filter = sidebarFilter?.getSnapshot()
  const index = useMemo(() => {
    if (!archived.size) return
    const rows = native.workspaces.filter(row => archived.has(row.workspaceId))
    const visible = filter?.active ? filter.filterRows(rows, listState, native) : rows
    return new TextSearchIndex(visible, row => ({ fuzzy: [row.title], substring: [row.path] }))
  }, [archived, native.workspaces, filter, listState, native.archivedFilter, native.archivedSessionIds])
  const view = Search(native)
  if (!index) return view
  const projects = index.search(native.query).map(row => {
    const name = t('unarchive') + ' · ' + row.title
    return <div key={row.workspaceId} title={row.path}
      style={{ display: 'flex', alignItems: 'center', gap: 'var(--dsh-sidebar-label-gap)', paddingInline: 'var(--dsh-sidebar-row-padding)' }}>
      <ArchiveMark label={t('archived')}/>
      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{row.title}</span>
      <Tooltip label={name} side="bottom" portal>
        <Button variant="ghost" size="sm" icon={<IconUnarchiveOutlineRegular size={14}/>} aria-label={name}
          disabled={!online} onClick={() => restoreWorkspace(preferences, row.workspaceId)}/>
      </Tooltip>
    </div>
  })
  // 流式搜索把「无匹配」移到了列表末尾。只去掉这一条，保留索引状态、搜索范围提示和分页入口。
  const list = view.props.children
  const empty = native.t('search.noMatches')
  const children = list.props.children.map(child => {
    if (projects.length && child?.props?.children === empty) return null
    if (child?.props?.role !== 'tree') return child
    return cloneElement(child, {}, child.props.children.map(row => {
      const { result } = row.props
      if (!archivedSessions.has(result.id)) return row
      const label = t('archived') + ' · ' + result.workspace
      if (result.field && result.field !== 'title' && result.snippet !== undefined) {
        return <ArchivedExcerpt key={row.key} row={row} label={label}/>
      }
      return cloneElement(row, { result: { ...result, workspace: label } })
    }))
  })
  return cloneElement(view, {}, cloneElement(list, {}, projects, ...children))
}
