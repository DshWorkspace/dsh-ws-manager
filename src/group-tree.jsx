import { cloneElement, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { dropPosition, groupView, recentWorkspaceLabels, visibleNodes } from './group-view.js'
import { archiveActions } from './group-menu.jsx'
import { CopyMark, GroupHeader, SessionRow, WorkspaceHeader } from './group-rows.jsx'
import { recentSessionList, useRecentDrafts } from './recent-drafts.jsx'
import { useSidebarOrder } from './sidebar-browsing.jsx'

function useSelection(groups, multi, visible) {
  const [selection, setSelection] = useState([])
  const anchor = useRef()
  const cancelHold = useRef()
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
  useEffect(() => () => {
    cancelHold.current?.()
    groups.patch({ multi: false })
  }, [groups])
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
  // 只在单指按住标题期间监听手势。等待时保留原生滚动，第二指即使落在树外也取消。
  function hold(event, id) {
    if (event.touches.length !== 1 || event.target.closest('button,input')) return
    const row = event.currentTarget
    const { clientX, clientY } = event.touches[0]
    const press = new AbortController()
    const options = { signal: press.signal, capture: true }
    let accepted = false
    const timer = setTimeout(() => {
      // 远端更新或排序可能已把按下的行移走。
      if (!row.contains(document.elementFromPoint(clientX, clientY)) || groups.getSnapshot().multi) return cancel()
      accepted = true
      select(id)
    }, 500)
    function cancel() {
      clearTimeout(timer)
      press.abort()
      cancelHold.current = undefined
    }
    cancelHold.current = cancel
    window.addEventListener('touchstart', cancel, options)
    window.addEventListener('touchcancel', cancel, options)
    window.addEventListener('blur', cancel, { signal: press.signal })
    window.addEventListener('touchmove', e => {
      const touch = e.touches[0]
      if (!accepted && Math.hypot(touch.clientX - clientX, touch.clientY - clientY) > 8) cancel()
    }, { ...options, passive: true })
    // 浏览器可能把同一次长按解释为右键或拖动，松手时还会给移动后的标题补发 click。
    row.addEventListener('contextmenu', e => e.preventDefault(), options)
    row.addEventListener('dragstart', e => { e.preventDefault(); e.stopPropagation() }, options)
    window.addEventListener('touchend', e => {
      if (accepted && e.cancelable) e.preventDefault()
      cancel()
    }, { ...options, passive: false })
  }
  return { ids, select, hold }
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
        pressed.current = { id: item.id, ids: selection ?? [item.id], revision: groups.getSnapshot().tree.revision }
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
    {archiveActions(groups, ids, t).map(action =>
      <button key={action.id} type="button" onClick={action.run}>{action.label}</button>)}
    <button type="button" onClick={() => groups.patch({ multi: false })}>{t('cancel')}</button>
  </div>
}

export function GroupStatus({ groups, state, t }) {
  return <div className="wo-selection" role="status">{state.failed ? t('unavailable') : t('loading')}
    {state.failed && <button type="button" onClick={groups.connect}>{t('retry')}</button>}</div>
}

// 只在原生树内投影最近会话的成员顺序，不登记工作区。未分组分区在没有成员时会消失，
// 固定的分区让空列表、折叠和展开共用同一个标题和间距，布局和动画仍交给整棵树。
function useRecentSection(Tree, native, recent, current) {
  const ids = recent.map(item => item.id)
  const tree = Tree({ ...native, list: recentSessionList(native.list, ids, current), workspaces: [{ workspaceId: 'recent', sessionIds: ids }],
    rowState: { ...native.rowState, pinnedSessionIds: [] }, groupExpansion: { recent: true }, nestWorkspaces: false,
    revealSessionId: undefined, setGroupExpanded() {} })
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
    if (!recent.length) manual.current = undefined
    if (!recent.length || (automatic.current && !attention)) {
      header?.props.dropWatermarks(key => key === 'recent')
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
  return [section, list.props.resetKey]
}

/** 用位置 ID 隔开原生树中的会话拖动与“显示更多”。发往来源的操作换回真实工作区 ID。 */
export function GroupTree({ Tree, native: props, preferences, state, t, sessions }) {
  const { groups } = preferences
  const locale = preferences.locale.getSnapshot()
  const { expansion, multi, reveal } = state
  const { native, browsing, current, marker: sidebarMarker } = useSidebarOrder(props, preferences, state.order)
  const onlyArchived = native.rowState.archivedFilter === 'only' || state.workspaceFilter === 'only'
  const drafts = useRecentDrafts(sessions, native.list, current, !onlyArchived
    && state.tree.nodes.some(node => node.id === 'sessions' && node.shown))
  const { roots, accounts, projected, recent, index } = groupView(native, preferences, state, drafts, browsing)
  const container = useRef(null)
  const { expand } = groups
  // 两次调用原生树都只生成展示行。向目录读取方保留筛选、排序后的真实工作区和会话。
  const source = { ...native, sidebarSource: native }
  const tree = Tree({
    ...source,
    nestWorkspaces: false, workspaces: projected, groupExpansion: expansion,
    setGroupExpanded: (id, expanded) => expand(id, expanded, false),
    setSessionOrder: (id, order) => native.setSessionOrder(accounts.get(id)?.workspaceId ?? id, order),
  })
  const [, list] = tree.props.children
  const [empty, sections] = list.props.children
  const byId = new Map(sections.map(section => [section.key, section]))
  const visible = visibleNodes(roots, byId, onlyArchived)
  const showRecent = visible.some(item => item.id === 'sessions' && item.open)
  const [recentSection, recentReset] = useRecentSection(Tree, source, showRecent ? recent : [], current)
  const { ids, select, hold } = useSelection(groups, multi, visible)
  const { marker, handlers } = useTreeDrag(visible, groups, state)
  const rowKeys = []

  // 仅成员和折叠状态变化需要重新发布，跳过状态指示、拖动和多选引起的重绘。
  useLayoutEffect(() => {
    preferences.setGroupRows({ visible, recent })
  }, [preferences, state.tree, expansion, props.workspaces, native.list, drafts,
    native.rowState.archivedFilter, native.rowState.archivedSessionIds])
  useLayoutEffect(() => () => preferences.setGroupRows(null), [preferences])

  useLayoutEffect(() => {
    if (!native.revealSessionId) return
    const target = projected.find(row => row.sessionIds.includes(native.revealSessionId))
    const next = { ...expansion }
    for (let id = target?.workspaceId; id; id = index.get(id)?.parent) next[id] = true
    if (Object.keys(next).some(id => expansion[id] !== next[id])) groups.patch({ expansion: next })
  }, [native.revealSessionId, props.workspaces, state.tree])
  useLayoutEffect(() => {
    if (!reveal) return
    container.current.querySelector('[data-position="' + reveal + '"]')?.scrollIntoView({ block: 'nearest' })
    groups.patch({ reveal: undefined })
  }, [reveal, groups])

  // 原生分区直接包含标题、会话和展开按钮。只有分区本身有层级，行距由 DSH 控制。
  function sessionSection(section, heading, item) {
    const [, , sessions, overflow] = section.props.children
    const details = section === recentSection && item.open ? new Map(recent.map((item, i) => [item.id, i])) : null
    // 原生分页会把当前草稿提到最前，分页后还原最近列表已确定的显示顺序。
    const ordered = details ? sessions.toSorted((a, b) => details.get(a.key) - details.get(b.key)) : sessions
    const labels = details && recentWorkspaceLabels(native.workspaces, ordered.map(element => element.key))
    const children = ordered.map((element, i) => {
      const rowKey = 'session:' + section.key + ':' + element.key
      rowKeys.push(rowKey)
      return <SessionRow key={rowKey} locale={locale} element={element} rowKey={rowKey} recent={details && recent[details.get(element.key)].recent}
        draft={details && drafts.get(element.key)?.input} workspace={labels?.[i]} native={native} groups={groups} t={t}/>
    })
    const content = details && !details.size ? <div className="wo-empty">{t('emptySessions')}</div> : children
    if (overflow) rowKeys.push(overflow.props['data-row-key'])
    return cloneElement(section, { key: item?.id ?? section.key, 'data-wo-recent': details ? true : undefined,
      style: { '--dsh-workspace-indent': (item?.depth ?? 0) * 12 + 'px' } }, heading, content, overflow)
  }

  function workspace(section, item) {
    const [header] = section.props.children
    const key = section.key
    rowKeys.push(item?.rowKey ?? 'workspace:' + key)
    const selectable = item && !item.recent
    const copy = item?.kind === 'copy'
    const active = ids.includes(key)
    // 行菜单与拖动只在操作已选行时使用整批可见位置。
    const selection = active ? ids : undefined
    const heading = !item ? cloneElement(header, { setGroupExpanded: expand }) :
      <div className="wo-heading" data-position={key} data-edge={marker?.marker === key ? marker.edge : undefined}
        data-selected={active || undefined} {...handlers(item, selection)}
        onTouchStart={selectable && !multi ? event => hold(event, key) : undefined}
        onClickCapture={event => {
          if (!selectable || !(event.ctrlKey || event.metaKey || event.shiftKey) || event.target.closest('button,input')) return
          event.preventDefault()
          event.stopPropagation()
          select(key, event.shiftKey)
        }}>
        {multi && selectable && <input type="checkbox" checked={active} readOnly aria-label={item.row.title}
          onClick={event => select(key, event.shiftKey)}/>}
        <div className="wo-project">
          <WorkspaceHeader header={header} item={item} groups={groups} locale={locale}
            selection={selection} t={t}/>
          {copy && <CopyMark className="wo-copy" label={t('copy')}/>}
        </div>
      </div>
    return sessionSection(section, heading, item)
  }
  const rows = visible.map(item => {
    if (item.row) return workspace(byId.get(item.id), item)
    const { id, depth, open } = item
    rowKeys.push(item.rowKey)
    const heading = <div data-position={id} data-edge={marker?.marker === id ? marker.edge : undefined} {...handlers(item)}>
      <GroupHeader item={item} native={native} groups={groups} t={t} toggle={() => expand(id, !open)}/>
    </div>
    if (id === 'sessions') return sessionSection(recentSection, heading, item)
    // DSH 只为相邻的原生分区留间距。仅显示归档会话时，空的最近会话分区会被过滤。
    const section = recentSection ?? sections[0]
    return <div key={id} className={section.props.className} style={{ '--dsh-workspace-indent': depth * 12 + 'px' }}>
      {heading}
      {open && !item.children.length && <div className="wo-empty">{t(id === 'projects' ? 'emptyProjects' : 'empty')}</div>}
    </div>
  })
  if (byId.has('')) rows.push(workspace(byId.get('')))
  if (!rows.length) rowKeys.push('empty')
  const resetKey = JSON.stringify([list.props.resetKey, recentReset])

  return <div className="wo-tree" ref={container}>
    {sidebarMarker}
    {!state.online && <GroupStatus groups={groups} state={state} t={t}/>}
    {multi && <SelectionBar groups={groups} ids={ids} t={t}/>}
    {cloneElement(tree, {}, cloneElement(list, { rowKeys, resetKey }, rows.length ? rows : empty))}
    {marker && <div className="wo-root" data-edge={marker.marker === 'root' ? 'inside' : undefined} {...handlers()}>{t('dropRoot')}</div>}
  </div>
}
