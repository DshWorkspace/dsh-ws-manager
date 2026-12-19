import { Button, IconUnarchiveOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { cloneElement, useMemo, useSyncExternalStore } from 'react'
import { ArchiveMark } from './pin.jsx'
import { restoreWorkspace } from './workspace-archive.js'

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
  // 只给原生结果加标识，不改搜索索引、会话归档状态、打开回调和正文匹配顺序。
  const list = view.props.children
  const [tree, pending, empty, more] = list.props.children
  const sessions = tree.props.children.map(row => {
    const { result } = row.props
    return archivedSessions.has(result.id)
      ? cloneElement(row, { result: { ...result, workspace: t('archived') + ' · ' + result.workspace } }) : row
  })
  const matches = index.search(native.query)
  const projects = matches.map(row => {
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
  return cloneElement(view, {}, cloneElement(list, {}, projects, cloneElement(tree, {}, sessions),
    pending, !matches.length && empty, more))
}
