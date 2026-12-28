import { visibleSessionIds } from '@deepseek-ai/dsh-client-ui-workspace/src/client/tree.ts'
import { cloneElement, useCallback, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { WorkspaceHeader } from './group-rows.jsx'
import { groupView } from './group-view.js'
import { sessionArchiveSlot } from './pin.jsx'
import { useRecentDrafts } from './recent-drafts.jsx'
import { setCollapsed, SidebarSection } from './section-options.jsx'
import { mergeVisibleOrder, sectionIds, sectionSessions } from './section-order.js'
import { renderSessionSection, useSessionSection } from './session-section.jsx'

/** 独立会话区复用原生分页和拖动。虚拟工作区 ID 仅作展示键，不向目录写入。 */
function Sessions({ Tree, native, id, ids, current, recent, drafts, preferences, t }) {
  const { flat } = preferences
  const source = { ...native, sidebarSource: native, renderSlot: sessionArchiveSlot(native, t),
    setSessionOrder(_, order) {
      flat.update(state => {
        state.ids = mergeVisibleOrder(state.ids, order)
        state.order = 'manual'
      })
    } }
  const [section, tree] = useSessionSection(Tree, source, id, ids, current)
  const list = tree.props.children[1]
  const rowKeys = []
  const rows = section && renderSessionSection(section, null, null, rowKeys, native, preferences, t, recent, drafts)
  if (!rowKeys.length) return <div className="wo-empty">{t(recent ? 'emptySessions' : 'noSessions')}</div>
  return cloneElement(tree, {}, cloneElement(list, { rowKeys }, rows))
}

/** 快捷入口单独折叠。项目标题和会话的操作仍然针对真实目录。 */
function Projects({ Tree, native, items, preferences, t }) {
  const [expansion, setExpansion] = useState({})
  const expand = useCallback((id, value) => setExpansion(previous => ({ ...previous, [id]: value })), [])
  const workspaces = items.map(({ id, row }) => ({ ...row, workspaceId: id }))
  const index = new Map(items.map(item => [item.id, item]))
  const tree = Tree({ ...native, sidebarSource: native, workspaces, list: { ...native.list, ids: [] },
    groupExpansion: expansion, setGroupExpanded() {}, nestWorkspaces: false,
    setSessionOrder: (id, order) => native.setSessionOrder(index.get(id).row.workspaceId, order) })
  const list = tree.props.children[1]
  const rowKeys = []
  const rows = list.props.children[1].map(section => {
    const item = index.get(section.key)
    rowKeys.push('workspace:' + section.key)
    const heading = <WorkspaceHeader header={section.props.children[0]} item={item} groups={preferences.groups}
      expand={expand} locale={preferences.locale.getSnapshot()} t={t}/>
    return renderSessionSection(section, heading, item, rowKeys, native, preferences, t)
  })
  return cloneElement(tree, {}, cloneElement(list, { rowKeys }, rows))
}

function pinnedItems(native, state, preferences, pins) {
  const { workspaces, list, rowState } = native
  const { archivedFilter, archivedSessionIds, pinnedSessionIds } = rowState
  const visible = new Set(visibleSessionIds(list, archivedSessionIds, archivedFilter))
  const ids = pins === 'workspaces' ? [] : pinnedSessionIds.filter(id => visible.has(id))
  const projects = []
  if (pins !== 'chats') {
    const archived = new Set(archivedSessionIds)
    for (const row of workspaces) {
      const original = preferences.original(row.workspaceId)
      if (!original?.pinned) continue
      if (archivedFilter === 'only' && !row.sessionIds.some(id => archived.has(id) && visible.has(id))) continue
      projects.push({ ...original, kind: 'pinned', row })
    }
    if (state.grouped) {
      const rank = new Map(state.tree.nodes.map((node, i) => [node.id, i]))
      projects.sort((a, b) => rank.get(a.id) - rank.get(b.id))
    }
  }
  return { projects, ids }
}

/** 每个分区从相同的筛选结果取成员。定位优先交给完整目录，只有一个列表能收到请求。 */
export function SidebarSections({ native, directory, Tree, state, preferences, sessions, browsing, current, options, t, children }) {
  const { layout, flat } = preferences
  const config = useSyncExternalStore(layout.subscribe, layout.getSnapshot)
  const saved = useSyncExternalStore(flat.subscribe, flat.getSnapshot)
  const keys = sectionIds(config, state, native.rowState.archivedFilter === 'only' || state.workspaceFilter === 'only')
  const open = id => keys.includes(id) && !config.collapsed.includes(id)
  const target = keys.includes('workspaces') ? 'workspaces' : 'allSessions'
  const reveal = native.revealSessionId || (target === 'workspaces' && state.reveal)
  useLayoutEffect(() => {
    if (reveal && config.collapsed.includes(target)) setCollapsed(layout, target, false)
  }, [reveal, target, config.collapsed, layout])

  const drafts = useRecentDrafts(sessions, native.list, current, open('sessions'))
  const shortcuts = open('projects') || open('sessions')
    ? groupView(native, preferences, { ...state, shortcuts: true }, drafts, browsing) : null
  const all = open('allSessions') ? sectionSessions(native.list, current, saved, browsing) : []
  // 首次选手动时固定当前列表。以后只补齐新成员，不丢掉被来源筛选或临时隐藏的槽位。
  useLayoutEffect(() => {
    if (saved.order !== 'manual' || !all.length) return
    const known = new Set(saved.ids)
    const added = all.filter(id => !known.has(id) && !native.list.byId[id].blank)
    if (added.length) flat.update(value => { value.ids.push(...added) })
  }, [flat, saved, all, native.list])

  const source = { ...native, revealSessionId: undefined }
  function content(id) {
    if (id === 'workspaces') return children
    if (id === 'allSessions') return <Sessions id="all" Tree={Tree} native={target === id ? native : source}
      preferences={preferences} current={current} ids={all} t={t}/>
    if (id === 'sessions') return <Sessions id="recent" Tree={Tree} native={source} preferences={preferences}
      current={current} ids={shortcuts.recent.map(item => item.id)} recent={shortcuts.recent} drafts={drafts} t={t}/>
    const { projects, ids } = id === 'projects' ? shortcuts : pinnedItems(native, state, preferences, config.pins)
    if (!projects.length && !ids?.length) return <div className="wo-empty">{t(id === 'projects' ? 'emptyProjects' : 'emptyPins')}</div>
    return <>
      {!!projects.length && <Projects Tree={Tree} native={{ ...directory, revealSessionId: undefined }} items={projects} preferences={preferences} t={t}/>}
      {!!ids?.length && <Sessions id="pinned" Tree={Tree} native={source} preferences={preferences} current={current} ids={ids} t={t}/>}
    </>
  }
  return <div className="wo-tree" style={{ '--dsh-workspace-indent': '0px' }}>
    {keys.map(id => <SidebarSection key={id} id={id} visible={keys} preferences={preferences} native={native} t={t}
      options={id === 'workspaces' && options} collapsed={!open(id)}>
      {open(id) && content(id)}
    </SidebarSection>)}
  </div>
}
