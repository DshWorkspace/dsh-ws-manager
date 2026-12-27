import { Button, IconRefreshOutlineRegular, Menu, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { cloneElement, createElement, isValidElement, useCallback, useLayoutEffect, useMemo, useSyncExternalStore } from 'react'
import { ArchiveSearch } from './archive-search.jsx'
import { groupMenu } from './group-menu.jsx'
import { OrderedHeader } from './group-rows.jsx'
import { GroupStatus, GroupTree } from './group-tree.jsx'
import styles from './groups.css'
import { workspaceOrderMenu } from './menu.js'
import { orderWorkspaces } from './order.js'
import { ArchiveMark, WorkspacePin } from './pin.jsx'
import { useSidebarOrder } from './sidebar-browsing.jsx'
import { filterWorkspaces } from './workspace-archive.js'

/** 在原生工作区浏览器内适配标题、菜单和树，保留外层来源插件的入口。 */
function adapt(node, replace) {
  if (Array.isArray(node)) return node.map(item => adapt(item, replace))
  if (!isValidElement(node)) return node
  const { type, props } = node
  if (typeof type === 'function') {
    const options = props.native ?? props
    if (options.onOrderPick && options.onGroupPick) return replace(node, 'options')
    if (props.workspaces && props.rowState && props.insertWorkspaceBefore) return replace(node, 'tree')
    if (props.sessionIds && props.rowState && props.setSessionOrder) return replace(node, 'flat')
    if (props.remote && props.workspaces && props.onUnarchive) return replace(node, 'search')
    if (props.useWorkspaces && props.useSessions && props.useStore) return replace(node, 'browser')
  }
  const children = adapt(props.children, replace)
  if (props['data-sidebar-workspace-header'] !== undefined && isValidElement(children[0])) {
    children[0] = replace(children[0], 'title')
  }
  return children === props.children ? node : cloneElement(node, {}, children)
}

// 原生 SessionTree 按输入顺序确定重复路径的父级，并以来源的下一行作为拖放锚点。
// 等它完成分组再移动整个分区，同时让 AnimatedRows 的键顺序与屏幕上的行一致。
function orderTree(tree, locale, orderSiblings, afterDrop) {
  const rowKeys = []
  const parents = new Map()
  function siblings(sections, parent) {
    return orderSiblings(sections, parent).map(section => {
      const [header, nested, sessions, overflow] = section.props.children
      parents.set(section.key, parent)
      rowKeys.push('workspace:' + section.key)
      const drop = section.props.onDrop
      if (drop) {
        section = cloneElement(section, { onDrop(event) {
          drop(event)
          afterDrop(event, section.key, parents)
        } })
      }
      const children = nested && cloneElement(nested, {}, siblings(nested.props.children, section.key))
      section = cloneElement(section, {}, <OrderedHeader header={header} locale={locale}/>, children, sessions, overflow)
      for (const session of sessions) rowKeys.push('session:' + session.key)
      if (overflow) rowKeys.push(overflow.props['data-row-key'])
      return section
    })
  }
  const [topIndicator, list] = tree.props.children
  const [empty, sections] = list.props.children
  if (!sections.length) return tree
  const ordered = siblings(sections)
  // 首行改变后，原生首行已有自己的组内落点，不应再在列表顶部绘制第二个落点。
  return cloneElement(tree, {}, sections[0].key === ordered[0].key && topIndicator,
    cloneElement(list, { rowKeys }, empty, ordered))
}

/** 对来源插件已筛选的最终列表排序。保留组件的原始 props，允许外层继续筛选或扩展菜单。 */
export function withWorkspaceOrder(Native, preferences, enabled, toggle, t, sessions) {
  const { groups } = preferences
  const useGroups = () => useSyncExternalStore(groups.subscribe, groups.getView)
  const components = new WeakMap()
  const flatViews = new WeakMap()
  function asTree(state) {
    if (state.groupBy !== 'flat') return state
    if (!flatViews.has(state)) flatViews.set(state, { ...state, groupBy: 'workspace' })
    return flatViews.get(state)
  }
  const usePreferences = () => useSyncExternalStore(preferences.subscribe, preferences.getSnapshot)
  function useFilteredList(props, filter) {
    const preference = usePreferences()
    const native = useMemo(() => {
      const filtered = filterWorkspaces(props, preference, filter)
      if (filter !== 'only' || filtered.workspaces?.length !== 0) return filtered
      return { ...filtered, t: (key, ...args) => key === 'empty.none' ? t('noArchivedWorkspaces') : props.t(key, ...args) }
    }, [props, preference, filter])
    const skipped = props.revealSessionId && !native.revealSessionId
    useLayoutEffect(() => {
      if (skipped) props.onSessionRevealed(props.revealSessionId)
    }, [skipped, props.revealSessionId, props.onSessionRevealed])
    return native
  }
  const setOrderBy = orderBy => preferences.setOrderBy(orderBy)

  // 原生标题宽度至多为工具栏的 45%。临时复用标题位置，保留搜索框和操作按钮的尺寸。
  function WorkspaceTitle({ children }) {
    const { orderNotice } = preferences
    const notice = useSyncExternalStore(orderNotice.subscribe, orderNotice.getSnapshot)
    if (!notice) return children
    return <Tooltip label={t('applyOrder')} side="bottom" delayMs={500} portal>
      <Button variant="ghost" size="sm" icon={<IconRefreshOutlineRegular size={14}/>}
        style={{ paddingInline: 4, verticalAlign: 'middle', outlineOffset: -2, color: 'var(--dsw-alias-state-business-primary)' }}
        onClick={notice.apply}>
        <span style={{ color: 'var(--dsw-alias-label-secondary)' }}>{t('orderUpdates')}</span>
      </Button>
    </Tooltip>
  }
  function replace(node, kind) {
    const { type, key, props } = node
    if (kind === 'title') return cloneElement(node, {}, <WorkspaceTitle>{props.children}</WorkspaceTitle>)
    if (!components.has(type)) components.set(type, wrappers[kind](type))
    return createElement(components.get(type), { ...props, key })
  }

  const wrappers = {
    browser: Browser => function WorkspaceBrowser(props) {
      const active = useSyncExternalStore(enabled.subscribe, enabled.getSnapshot)
      const grouped = useSyncExternalStore(groups.subscribe, () => groups.getSnapshot().grouped)
      // 逻辑树也需要原生 SessionTree 提供会话行。保留原生 flat 偏好供切回和停用时恢复。
      const tree = Browser(active && grouped && props.useStore ? { ...props,
        useStore: select => props.useStore(state => select(asTree(state))),
      } : props)
      return active ? adapt(tree, replace) : tree
    },
    options: Options => function ViewOptions(props) {
      const { orderBy } = usePreferences()
      const state = useGroups()
      const menu = Options(props)
      useLayoutEffect(() => {
        if (!menu?.props.open) return
        preferences.viewMenu.set(true)
        return () => preferences.viewMenu.set(false)
      }, [menu?.props.open])
      if (menu?.type !== Menu) return menu
      const ordered = workspaceOrderMenu(menu.props, state.grouped ? state.order : orderBy,
        state.grouped ? order => groups.submit({ type: 'order', order }) : setOrderBy, t)
      return cloneElement(menu, groupMenu({ ...menu.props, ...ordered }, preferences, orderBy, t))
    },
    search: Search => function WorkspaceSearch(props) {
      return <ArchiveSearch Search={Search} native={props} preferences={preferences} t={t}/>
    },
    flat: Flat => function WorkspaceList(props) {
      const filter = useSyncExternalStore(groups.subscribe, () => groups.getSnapshot().workspaceFilter)
      const native = useFilteredList(props, filter)
      return <Flat {...native} renderSlot={(name, owner, options) => {
        const slot = props.renderSlot(name, owner, options)
        if (name !== 'sidebar.session.row.trailing' || !native.archivedSessions?.has(owner.sessionId)) return slot
        return <><ArchiveMark label={t('archived')}/>{slot}</>
      }}/>
    },
    tree: Tree => function WorkspaceTree(props) {
      const state = useGroups()
      const native = useFilteredList(props, state.workspaceFilter)
      if (state.grouped && !state.tree) return <GroupStatus groups={groups} state={state} t={t}/>
      return <>
        <style>{styles}</style>
        {state.grouped
          ? <GroupTree Tree={Tree} native={native} preferences={preferences} state={state} t={t} sessions={sessions}/>
          : <OrderedTree Tree={Tree} native={native}/>}
      </>
    },
  }

  function OrderedTree({ Tree, native }) {
    const preference = usePreferences()
    const { native: props, browsing, marker } = useSidebarOrder(native, preferences, preference.orderBy)
    const { workspaces, list, rowState, renderFactorySlot, insertWorkspaceBefore } = native
    const ranks = useMemo(() => {
      const rows = orderWorkspaces(workspaces, list, rowState.archivedSessionIds, preference)
      return rows === workspaces ? null : new Map(rows.map(({ workspaceId }, index) => [workspaceId, index]))
    }, [workspaces, list, rowState.archivedSessionIds, preference])
    const pins = useMemo(() => new Set(preference.pinned), [preference.pinned])
    const locale = preferences.locale.getSnapshot()
    const renderActions = useCallback((name, options) => {
      const button = renderFactorySlot(name, options)
      if (!button || name !== 'contextMenu.button' || options.target?.kind !== 'workspace') return button
      const { workspaceId } = options.target.value
      const pinned = pins.has(workspaceId)
      return <>
        <WorkspacePin pinned={pinned} label={t(pinned ? 'unpin' : 'pin')} toggle={() => toggle(workspaceId)}
          archiveLabel={preference.archived.has(workspaceId) && t('archived')}/>
        {button}
      </>
    }, [renderFactorySlot, pins, preference.archived])
    let saving = false
    const tree = Tree({
      ...props,
      async insertWorkspaceBefore(id, before) {
        // 只有原生拖动通过同级及权限校验且保存成功时，才转入工作区手动排序。
        saving = true
        const saved = await insertWorkspaceBefore(id, before)
        if (saved !== false && !pins.has(id)) setOrderBy('manual')
      },
      renderFactorySlot: renderActions,
    })
    // 路径树只比较同级。子项的时间超过其父级时，屏幕顺序未变就不提示更新。
    function orderSiblings(sections, parent) {
      if (!ranks) return sections
      const rank = section => ranks.get(section.key) ?? Infinity
      const sorted = sections.toSorted((a, b) => rank(a) - rank(b))
      if (preference.orderBy === 'manual') return sorted
      const fixed = sorted.filter(section => pins.has(section.key)).length
      return browsing.keep('workspaces:' + parent, sorted, section => section.key, fixed)
    }
    const ordered = orderTree(tree, locale, orderSiblings, (event, target, parents) => {
      // 若用户拖回来源中已有的相邻位置，原生会跳过写入。只在实际同级落点恢复手动显示。
      if (saving || preference.orderBy === 'manual') return
      const id = event.dataTransfer.getData('text/plain')
      if (!ranks.has(id) || pins.has(id) || !target || id === target || parents.get(id) !== parents.get(target)) return
      if (!workspaces.find(row => row.workspaceId === target)?.preview) setOrderBy('manual')
    })
    return <>{marker}{ordered}</>
  }
  return wrappers.browser(Native)
}
