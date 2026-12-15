import { Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import { cloneElement, createElement, isValidElement, useLayoutEffect, useMemo, useSyncExternalStore } from 'react'
import { workspaceOrderMenu } from './menu.js'
import { orderWorkspaces, reconcilePins } from './order.js'
import { WorkspacePin } from './pin.jsx'

/** 仅替换原生浏览器里的菜单、工作区树或仍包在模式入口里的浏览器。 */
function adapt(node, replace) {
  if (Array.isArray(node)) return node.map(item => adapt(item, replace))
  if (!isValidElement(node)) return node
  const { type, props } = node
  if (typeof type === 'function') {
    const options = props.native ?? props
    if (options.onOrderPick && options.onGroupPick) return replace(node, 'options')
    if (props.workspaces && props.rowState && props.insertWorkspaceBefore) return replace(node, 'tree')
    if (props.useWorkspaces && props.useSessions && props.useStore) return replace(node, 'browser')
  }
  const children = adapt(props.children, replace)
  return children === props.children ? node : cloneElement(node, {}, children)
}

// 原生 SessionTree 按输入顺序确定重复路径的父级，并以来源的下一行作为拖放锚点。
// 等它完成分组再移动整个分区，同时让 AnimatedRows 的键顺序与屏幕上的行一致。
function orderTree(tree, ranks, afterDrop) {
  const rowKeys = []
  const rank = section => ranks.get(section.key) ?? Infinity
  function siblings(sections) {
    return sections.toSorted((a, b) => rank(a) - rank(b)).map(section => {
      const [header, nested, sessions, overflow] = section.props.children
      rowKeys.push('workspace:' + section.key)
      const drop = section.props.onDrop
      if (drop) {
        section = cloneElement(section, { onDrop(event) {
          drop(event)
          afterDrop(event, header.props)
        } })
      }
      if (nested) {
        const children = cloneElement(nested, {}, siblings(nested.props.children))
        section = cloneElement(section, {}, header, children, sessions, overflow)
      }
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
export function withWorkspaceOrder(Native, preferences, enabled, toggle, t) {
  const components = new WeakMap()
  const usePreferences = () => useSyncExternalStore(preferences.subscribe, preferences.getSnapshot)
  const setOrderBy = orderBy => preferences.update(draft => { draft.orderBy = orderBy })

  function replace({ type, key, props }, kind) {
    if (!components.has(type)) components.set(type, wrappers[kind](type))
    return createElement(components.get(type), { ...props, key })
  }

  const wrappers = {
    browser: Browser => function WorkspaceBrowser(props) {
      const active = useSyncExternalStore(enabled.subscribe, enabled.getSnapshot)
      const tree = Browser(props)
      return active ? adapt(tree, replace) : tree
    },
    options: Options => function ViewOptions(props) {
      const { orderBy } = usePreferences()
      const menu = Options(props)
      return menu?.type === Menu ? cloneElement(menu, workspaceOrderMenu(menu.props, orderBy, setOrderBy, t)) : menu
    },
    tree: Tree => function WorkspaceTree(props) {
      const preference = usePreferences()
      const { workspaces, list, rowState, renderFactorySlot, insertWorkspaceBefore } = props
      useLayoutEffect(() => {
        const pinned = reconcilePins(preference.pinned, workspaces)
        if (pinned !== preference.pinned) preferences.update(draft => { draft.pinned = pinned })
      }, [preference.pinned, workspaces])
      const ranks = useMemo(() => {
        const rows = orderWorkspaces(workspaces, list, rowState.archivedSessionIds, preference)
        return rows === workspaces ? null : new Map(rows.map(({ workspaceId }, index) => [workspaceId, index]))
      }, [workspaces, list, rowState.archivedSessionIds, preference])
      const pins = useMemo(() => new Set(preference.pinned), [preference.pinned])
      let saving = false
      const tree = Tree({
        ...props,
        async insertWorkspaceBefore(id, before) {
          // 只有原生拖动通过同级及权限校验且保存成功时，才转入工作区手动排序。
          saving = true
          const saved = await insertWorkspaceBefore(id, before)
          if (saved !== false) setOrderBy('manual')
        },
        renderFactorySlot(name, options) {
          const native = renderFactorySlot(name, options)
          if (!native || name !== 'contextMenu.button' || options.target?.kind !== 'workspace') return native
          const { workspaceId } = options.target.value
          const pinned = pins.has(workspaceId)
          return <>
            <WorkspacePin pinned={pinned} label={t(pinned ? 'unpin' : 'pin')} toggle={() => toggle(workspaceId)} />
            {native}
          </>
        },
      })
      if (!ranks) return tree
      return orderTree(tree, ranks, (event, { group, parents }) => {
        // 若用户拖回来源中已有的相邻位置，原生会跳过写入。只在实际同级落点恢复手动显示。
        if (saving || preference.orderBy === 'manual') return
        const id = event.dataTransfer.getData('text/plain')
        const target = group.workspaceId
        if (!ranks.has(id) || !target || id === target || parents.get(id) !== parents.get(target)) return
        if (!workspaces.find(row => row.workspaceId === target)?.preview) setOrderBy('manual')
      })
    },
  }
  return wrappers.browser(Native)
}
