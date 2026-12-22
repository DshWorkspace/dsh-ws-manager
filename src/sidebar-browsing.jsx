import { currentRowSessionId, orderByRecency } from '@deepseek-ai/dsh-client-ui-workspace/src/client/tree.ts'
import { useCallback, useLayoutEffect, useMemo, useReducer, useRef } from 'react'
import { runningTimes, sidebarOrder } from './sidebar-order.js'

// 监听侧栏本身，避免跨行、移到标题或在抽屉内滚动时反复解除保序。
function watchSidebar(sidebar, menus, options, held, apply) {
  const life = new AbortController()
  const events = { signal: life.signal, capture: true }
  let pointer = sidebar.matches(':hover')
  let keyboard = sidebar.querySelector(':focus-visible') !== null
  let dragging = false
  let timer
  function release() {
    held.current = false
    apply()
  }
  function sync() {
    clearTimeout(timer)
    if (sidebar.matches('[data-shortcut-modal="sidebar"]')) {
      if (sidebar.hasAttribute('aria-modal')) held.current = true
      else release()
    } else if (pointer || keyboard || dragging || options.getSnapshot() || (held.current && menus.getSnapshot())) {
      held.current = true
    } else if (held.current) timer = setTimeout(release, 300)
  }
  sidebar.addEventListener('pointerenter', event => {
    if (event.pointerType === 'mouse') { pointer = true; sync() }
  }, { signal: life.signal })
  sidebar.addEventListener('pointerleave', () => { pointer = false; sync() }, { signal: life.signal })
  sidebar.addEventListener('keydown', () => { keyboard = true; sync() }, events)
  sidebar.addEventListener('focusin', event => { keyboard = event.target.matches(':focus-visible'); sync() }, events)
  sidebar.addEventListener('focusout', () => { keyboard = false; sync() }, events)
  sidebar.addEventListener('pointerdown', () => { keyboard = false; sync() }, events)
  sidebar.addEventListener('dragstart', () => { dragging = true; sync() }, events)
  function end() {
    if (!dragging) return
    dragging = false
    pointer = sidebar.matches(':hover')
    sync()
  }
  window.addEventListener('drop', end, events)
  window.addEventListener('dragend', end, events)
  const drawer = new MutationObserver(sync)
  drawer.observe(sidebar, { attributeFilter: ['aria-modal', 'data-shortcut-modal'] })
  const stopMenu = menus.subscribe(sync)
  const stopOptions = options.subscribe(sync)
  sync()
  return () => {
    clearTimeout(timer)
    drawer.disconnect()
    stopMenu()
    stopOptions()
    life.abort()
  }
}

/** 同一页看到的是同一轮运行，打开选择器时不要用流式输出时间重新确定起点。 */
export function useRunningTimes(list, statuses, preferences) {
  const running = useMemo(() => list && runningTimes(list, statuses, preferences.running), [list, statuses, preferences])
  useLayoutEffect(() => {
    if (running) preferences.running = running
  }, [running, preferences])
  return running
}

/** 只改变交给原生分页的 ID 顺序。保留实时摘要、可见性、原生会话置顶和拖动处理。 */
export function useSidebarOrder(props, preferences, orderBy) {
  const marker = useRef(null)
  const held = useRef(false)
  const last = useRef()
  const [, refresh] = useReducer(n => n + 1, 0)
  const apply = useCallback(() => {
    if (!last.current?.pending) return
    last.current = undefined
    refresh()
  }, [])
  useLayoutEffect(() => {
    const port = marker.current.closest('[data-sidebar-scrollport]')
    if (!port) return
    return watchSidebar(port.parentElement.parentElement, preferences.groups.menus.active, preferences.viewMenu, held, apply)
  }, [preferences, apply])

  const { list, animationResetKey } = props
  const statuses = props.useSessionStatus(state => state)
  const running = useRunningTimes(list, statuses, preferences)
  const current = useMemo(() => currentRowSessionId(list), [list])
  const blank = list.byId[current]?.blank ? current : undefined
  const previous = last.current
  const keep = held.current && previous?.mode === animationResetKey && previous.orderBy === orderBy
    && (!blank || blank === previous.blank) && !props.revealSessionId
  // 切到历史会话时原草稿仍在目录中。首发若换了 ID，原草稿会随主视图交接退出目录。
  const replacement = previous?.blank && !list.byId[previous.blank] ? current : undefined
  const browsing = sidebarOrder(keep ? previous : undefined, running, replacement)
  useLayoutEffect(() => {
    last.current = { sections: browsing.sections, pending: browsing.pending, mode: animationResetKey, orderBy, blank }
    const notice = preferences.orderNotice
    if (browsing.pending !== !!notice.getSnapshot()) notice.set(browsing.pending ? { apply } : null)
  })
  useLayoutEffect(() => () => preferences.orderNotice.set(null), [preferences])

  // DSH 的动画键以「视图/会话排序/归档筛选」开头，来源还可追加 Agents 筛选。
  let native = props
  if (animationResetKey.split('/')[1] === 'updated') {
    // 仅向原生排序函数提供运行起点，不能让原生行显示旧时间。
    let summaries = list.byId
    for (const [id, time] of running) {
      if (list.byId[id].updatedAt === time) continue
      if (summaries === list.byId) summaries = { ...list.byId }
      summaries[id] = { updatedAt: time }
    }
    function sessions(key, ids) {
      const ranked = summaries !== list.byId && ids.some(id => running.has(id))
        ? orderByRecency(ids, summaries) : ids
      return browsing.keep('sessions:' + key, ranked)
    }
    const workspaces = props.workspaces.map(row => {
      const sessionIds = sessions(row.workspaceId, row.sessionIds)
      return sessionIds === row.sessionIds ? row : { ...row, sessionIds }
    })
    native = { ...props, workspaces, ungroupedSessionIds: sessions('', props.ungroupedSessionIds) }
  }

  return { native, browsing, current, marker: <span hidden ref={marker}/> }
}
