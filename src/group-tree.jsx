import { currentRowSessionId } from '@deepseek-ai/dsh-client-ui-workspace/src/client/tree.ts'
import { cloneElement, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { dropPosition, groupView, visibleNodes } from './group-view.js'
import { GroupDialog } from './group-menu.jsx'
import { GroupHeader, RecentSessions, SessionRow, WorkspaceHeader } from './group-rows.jsx'
import styles from './groups.css'

function useSelection(groups, multi, visible) {
  const [selection, setSelection] = useState([])
  const anchor = useRef()
  const eligible = visible.filter(item => item.row && !item.recent).map(item => item.id)
  const selected = new Set(selection)
  const ids = multi ? eligible.filter(id => selected.has(id)) : []
  if (ids.length !== selection.length) setSelection(ids)
  useEffect(() => {
    if (!multi) { anchor.current = undefined; return }
    const escape = event => {
      if (event.key === 'Escape' && !groups.getSnapshot().dialog && !groups.menus.active.getSnapshot()) {
        groups.patch({ multi: false })
      }
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [groups, multi])
  useEffect(() => () => groups.patch({ multi: false, dialog: null }), [groups])
  function select(id, range) {
    if (!multi) groups.patch({ multi: true })
    const from = eligible.indexOf(anchor.current)
    const to = eligible.indexOf(id)
    if (range && from >= 0) {
      setSelection([...new Set([...ids, ...eligible.slice(Math.min(from, to), Math.max(from, to) + 1)])])
    } else {
      anchor.current = id
      setSelection(selected.has(id) ? ids.filter(key => key !== id) : [...ids, id])
    }
  }
  return { ids, select }
}

function useTreeDrag(visible, groups, state) {
  const pressed = useRef()
  const drag = useRef()
  const [marker, setMarker] = useState(null)
  function end() {
    pressed.current = undefined
    drag.current = undefined
    setMarker(null)
  }
  function handlers(item, selection) {
    if (item?.recent || !state.online) return {}
    function position(e) {
      if (!drag.current) return
      const rect = e.currentTarget.getBoundingClientRect()
      return dropPosition(visible, drag.current.ids, item, (e.clientY - rect.top) / rect.height)
    }
    return {
      draggable: !!item,
      onPointerDownCapture(e) {
        if (!item || e.button !== 0) return
        // 按下到开始拖动之间，滚动或活动排序可能把另一行移到指针下。
        pressed.current = { id: item.id, ids: selection ?? [item.id], revision: state.tree.revision }
      },
      onPointerUp() { pressed.current = undefined },
      onDragStart(e) {
        if (!pressed.current) { e.preventDefault(); return }
        drag.current = pressed.current
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', drag.current.id)
        setMarker({})
      },
      onDragEnd: end,
      onDragOver(e) {
        if (!drag.current) return
        const target = position(e)
        e.preventDefault()
        e.dataTransfer.dropEffect = target ? 'move' : 'none'
        if (marker?.marker !== target?.marker || marker?.edge !== target?.edge) setMarker(target ?? {})
      },
      onDrop(e) {
        const target = position(e)
        if (!target) return
        e.preventDefault()
        const { ids, revision } = drag.current
        end()
        const { parent, anchor, after } = target
        groups.submit({ type: 'move', ids, drag: true, parent, anchor, after }, revision)
      },
    }
  }
  return { marker, handlers }
}

function SelectionBar({ groups, ids, t }) {
  return <div className="wo-selection">
    <span>{t('selected', { count: ids.length })}</span>
    <button type="button" disabled={!ids.length} aria-haspopup="menu" data-context-menu-trigger=""
      onClick={event => {
        const { left, bottom } = event.currentTarget.getBoundingClientRect()
        groups.menus.open({ kind: 'workspaceBatch', value: { ids } }, { x: left, y: bottom })
      }}>{t('move')}</button>
    <button type="button" onClick={() => groups.patch({ multi: false })}>{t('cancel')}</button>
  </div>
}

export function GroupStatus({ groups, state, t }) {
  return <div className="wo-selection" role="status">{state.failed ? t('unavailable') : t('loading')}
    {state.failed && <button type="button" onClick={groups.connect}>{t('retry')}</button>}</div>
}

/** 用位置 ID 隔开原生树中的会话拖动与“显示更多”。发往来源的操作换回真实工作区 ID。 */
export function GroupTree({ Tree, native, preferences, state, t }) {
  const { groups } = preferences
  const { expansion, multi, dialog, reveal } = state
  const { roots, accounts, projected, recent, index } = groupView(native, preferences, state, currentRowSessionId(native.list))
  const container = useRef(null)
  function expand(id, expanded, save = true) {
    const values = groups.getSnapshot().expansion
    if (values[id] === expanded) return
    if (save && state.online && !id.startsWith('recent-')) return groups.submit({ type: 'expand', id, expanded })
    groups.patch({ expansion: { ...values, [id]: expanded } })
  }
  const tree = Tree({
    ...native,
    nestWorkspaces: false, workspaces: projected, groupExpansion: expansion,
    setGroupExpanded: (id, expanded) => expand(id, expanded, false),
    setSessionOrder: (id, order) => native.setSessionOrder(accounts.get(id)?.workspaceId ?? id, order),
  })
  const [, list] = tree.props.children
  const [empty, sections] = list.props.children
  const byId = new Map(sections.map(section => [section.key, section]))
  const visible = visibleNodes(roots, byId, native.rowState.archivedFilter === 'only')
  const { ids, select } = useSelection(groups, multi, visible)
  const { marker, handlers } = useTreeDrag(visible, groups, state)
  const rowKeys = []

  useLayoutEffect(() => {
    if (!native.revealSessionId) return
    const target = projected.find(row => row.sessionIds.includes(native.revealSessionId))
    const next = { ...expansion }
    for (let id = target?.workspaceId; id; id = index.get(id)?.parent) next[id] = true
    if (Object.keys(next).some(id => expansion[id] !== next[id])) groups.patch({ expansion: next })
  }, [native.revealSessionId, native.workspaces, state.tree])
  useLayoutEffect(() => {
    if (!reveal) return
    container.current.querySelector('[data-position="' + reveal + '"]')?.scrollIntoView({ block: 'nearest' })
    groups.patch({ reveal: undefined })
  }, [reveal, groups])

  function workspace(section, item) {
    const [header, , sessions, overflow] = section.props.children
    const key = section.key
    rowKeys.push('workspace:' + (item?.kind === 'workspace' ? item.row.workspaceId : key))
    const selectable = item && !item.recent
    const copy = item?.kind === 'copy'
    const active = ids.includes(key)
    // 行菜单与拖动只在操作已选行时使用整批可见位置。
    const selection = active ? ids : undefined
    const heading = !item ? cloneElement(header, { setGroupExpanded: expand }) :
      <div className="wo-heading" data-position={key} data-edge={marker?.marker === key ? marker.edge : undefined}
        data-selected={active || undefined} {...handlers(item, selection)}
        onClickCapture={event => {
          if (!selectable || !(event.ctrlKey || event.metaKey || event.shiftKey) || event.target.closest('button,input')) return
          event.preventDefault()
          event.stopPropagation()
          select(key, event.shiftKey)
        }}>
        {multi && selectable && <input type="checkbox" checked={active} readOnly aria-label={item.row.title}
          onClick={event => select(key, event.shiftKey)}/>}
        <div className="wo-project">
          <WorkspaceHeader header={header} item={item} groups={groups} toggle={value => expand(key, value)}
            selection={selection} t={t}/>
          {copy && <span className="wo-copy" title={t('copy')} aria-label={t('copy')} role="img">
            <svg width="11" height="11" viewBox="0 0 12 12" stroke="currentColor" fill="var(--dsw-specific-sidebar-fill)" strokeWidth="1.4">
              <rect x="1" y="1" width="7" height="7" rx="1"/><rect x="4" y="4" width="7" height="7" rx="1"/>
            </svg>
          </span>}
        </div>
      </div>
    const children = sessions.map(element => {
      const rowKey = 'session:' + key + ':' + element.key
      rowKeys.push(rowKey)
      return <SessionRow key={rowKey} element={element} rowKey={rowKey}/>
    })
    if (overflow) rowKeys.push(overflow.props['data-row-key'])
    return cloneElement(section, { style: { '--dsh-workspace-indent': (item?.depth ?? 0) * 12 + 'px' } },
      heading, children, overflow)
  }
  const rows = visible.map(item => {
    if (item.row) return workspace(byId.get(item.id), item)
    const { id, depth, open } = item
    rowKeys.push('group:' + id)
    const sessions = id === 'sessions'
    const hasChildren = sessions ? recent.length : item.children.length
    return <div key={id} style={{ '--dsh-workspace-indent': depth * 12 + 'px' }}>
      <div data-position={id} data-edge={marker?.marker === id ? marker.edge : undefined} {...handlers(item)}>
        <GroupHeader item={item} native={native} groups={groups} t={t} toggle={() => expand(id, !open)}/>
      </div>
      {open && !hasChildren && <div className="wo-empty">{t(sessions ? 'emptySessions' : id === 'projects' ? 'emptyProjects' : 'empty')}</div>}
      {open && sessions && !!recent.length && <div style={{ '--dsh-workspace-indent': (depth + 1) * 12 + 'px' }}>
        <RecentSessions Tree={Tree} native={native} recent={recent} groups={groups} t={t}/>
      </div>}
    </div>
  })
  if (byId.has('')) rows.push(workspace(byId.get('')))
  if (!rows.length) rowKeys.push('empty')

  return <div className="wo-tree" ref={container}>
    <style>{styles}</style>
    {!state.online && <GroupStatus groups={groups} state={state} t={t}/>}
    {multi && <SelectionBar groups={groups} ids={ids} t={t}/>}
    {cloneElement(tree, {}, cloneElement(list, { rowKeys }, rows.length ? rows : empty))}
    {marker && <div className="wo-root" data-edge={marker.marker === 'root' ? 'inside' : undefined} {...handlers()}>{t('dropRoot')}</div>}
    {dialog && <GroupDialog dialog={dialog} groups={groups} t={t}/>}
  </div>
}
