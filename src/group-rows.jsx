import { IconCloseOutlineRegular, IconTriangleRightFillRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { cloneElement, memo, useId } from 'react'
import { GroupIcon, dismissAction } from './group-menu.jsx'
import { WorkspacePin } from './pin.jsx'

// 右键、键盘和省略号按钮必须带同一个位置。其余插件仍然收到原生 workspaceId。
function menus(props, decorate, extra, onDismiss) {
  // 两种最近列表都通过 getTriggerProps 绑定到行本身。按下时阻止自动滚动，移出行再松开不移除。
  const middleClick = onDismiss && {
    onMouseDown(event) {
      if (event.button === 1) event.preventDefault()
    },
    onAuxClick(event) {
      if (event.button !== 1) return
      event.preventDefault()
      event.stopPropagation()
      onDismiss()
    },
  }
  return {
    useContextMenu() {
      const native = props.useContextMenu()
      return { getTriggerProps: (target, ...args) => ({
        ...native.getTriggerProps(decorate(target), ...args),
        ...middleClick,
      }) }
    },
    renderFactorySlot(name, options) {
      if (name !== 'contextMenu.button') return props.renderFactorySlot(name, options)
      const button = props.renderFactorySlot(name, { ...options, target: decorate(options.target) })
      return <>{extra}{button}</>
    },
  }
}

// 复用 DSH 行菜单按钮的 CSS Modules 类。草稿行没有菜单按钮，沿用分组标题的同款按钮。
function styleDismiss(button) {
  if (!button) return
  const menu = button.parentElement.querySelector('[data-context-menu-trigger]')
    ?? button.closest('.wo-tree').querySelector('.wo-group [data-context-menu-trigger]')
  if (menu) button.className = menu.className
}

function Dismiss({ action }) {
  return <Tooltip label={action.label} side="bottom" align="end" delayMs={500} portal>
    <button ref={styleDismiss} type="button" aria-label={action.label}
      onClick={event => { event.stopPropagation(); action.run() }}>
      <IconCloseOutlineRegular size={14}/>
    </button>
  </Tooltip>
}

export function GroupHeader({ item, native, groups, toggle, t }) {
  const { getTriggerProps } = native.useContextMenu()
  const opener = useId()
  const menuOpen = native.useContextMenuOpener(current => current === opener)
  const target = { kind: 'workspaceGroup', value: { id: item.id } }
  const label = item.title ?? t(item.id)
  const pinLabel = t(item.pinned ? 'unpinGroup' : 'pinGroup')
  return <div className="wo-group" role="treeitem" data-row-key={'group:' + item.id} aria-expanded={item.open}
    data-menu-open={menuOpen || undefined}
    onClick={toggle} {...getTriggerProps(target, { onKeyDown(event) {
      if (event.target === event.currentTarget && ['Enter', ' '].includes(event.key)) { event.preventDefault(); toggle() }
    } }, opener)}>
    <span className="wo-slot wo-symbol"><GroupIcon/></span>
    <span className="wo-slot wo-chevron"><IconTriangleRightFillRegular/></span>
    <span className="wo-title" title={label}>{label}</span>
    <span className="wo-actions">
      <WorkspacePin pinned={item.pinned} label={pinLabel}
        toggle={() => groups.submit({ type: 'pin', id: item.id, pinned: !item.pinned })}/>
      {native.renderFactorySlot('contextMenu.button', { target, label: t('actions') + ' ' + label, size: 'row', opener })}
    </span>
  </div>
}

// 原生树每次派生都会重建 group、会话数组和拖动回调。标题只依赖行信息及仍由原生处理的操作。
function sameHeader(before, after) {
  const { header, item } = before
  const next = after.header
  if (header.type !== next.type || before.locale !== after.locale || before.t !== after.t
    || before.groups !== after.groups || before.selection !== after.selection
    || item.id !== after.item.id || item.kind !== after.item.kind || item.pinned !== after.item.pinned
    || item.row.workspaceId !== after.item.row.workspaceId || item.recent?.key !== after.item.recent?.key
    || item.recent?.activity !== after.item.recent?.activity) return false
  const a = header.props
  const b = next.props
  if (Object.keys(a).length !== Object.keys(b).length || Object.keys(a.group).length !== Object.keys(b.group).length) return false
  // 逻辑树不使用原生的嵌套、工作区拖动或折叠回调。只有打开的行能清除自己的“显示更多”。
  for (const key of Object.keys(b)) {
    if (key === 'group' || key === 'parents' || key === 'drag' || key === 'setGroupExpanded') continue
    if (key === 'dropWatermarks' && !b.group.expanded) continue
    if (a[key] !== b[key]) return false
  }
  return Object.keys(b.group).every(key => key === 'sessions' || a.group[key] === b.group[key])
}

export const WorkspaceHeader = memo(function WorkspaceHeader({ header, item, groups, selection, t }) {
  const { id, pinned, recent, row } = item
  const decorate = target => target && ({ ...target, value: { ...target.value, ...(recent ? { recent } : { treeNode: id, selection }) } })
  const dismiss = recent && dismissAction(groups, recent, t)
  const actions = dismiss ? <Dismiss action={dismiss}/> :
    <WorkspacePin pinned={pinned} label={t(pinned ? 'unpin' : 'pin')}
      toggle={() => groups.submit({ type: 'pin', id, pinned: !pinned })}/>
  return cloneElement(header, {
    ...menus(header.props, decorate, actions, dismiss?.run),
    group: { ...header.props.group, workspaceId: row.workspaceId,
      key: item.kind === 'workspace' ? row.workspaceId : id },
    dropWatermarks: () => header.props.dropWatermarks(key => key === id),
    drag: undefined,
    setGroupExpanded: (_, expanded) => groups.expand(id, expanded),
  })
}, sameHeader)

/** 原生 SessionNodeItem 负责状态、菜单、快捷操作和权限。动画键单独带位置，不改会话 ID。 */
export function SessionRow({ element, rowKey, recent, groups, t }) {
  const props = element.props
  // 草稿的原生菜单目标为空，仍由同一次 getTriggerProps 绑定移除动作、键盘事件和 opener。
  const action = recent && dismissAction(groups, recent, t)
  const dismiss = action && <Dismiss action={action}/>
  const extra = recent ? menus(props, target => ({ kind: 'recentSession', value: { target, recent } }), dismiss, action.run) : {}
  if (recent) {
    extra.drag = undefined
    // 原生行内快捷操作和右键菜单分别注册。最近会话仍可归档，不能置顶或拖动。
    extra.renderSlot = (name, owner, options) => props.renderSlot(name, owner,
      name === 'sidebar.workspaces.session.row.action' ? { only: 'archive' } : options)
  }
  const card = element.type({ ...props, ...extra })
  const anchor = card.props.anchor
  const blank = recent && props.node.blank
  const attributes = { 'data-row-key': rowKey }
  if (recent) Object.assign(attributes, { draggable: false, onDragStart: undefined })
  if (blank) {
    // 草稿没有原生操作区，且不可拖动。此时仅本行菜单打开会禁用悬浮卡片。
    attributes.children = <>{anchor.props.children}
      <span className="wo-draft-actions" data-menu-open={card.props.disabled || undefined}>{dismiss}</span>
    </>
  }
  return cloneElement(card, { anchor: cloneElement(anchor, attributes) })
}

/** 独立的原生会话分区只接收最近成员，不影响未分组区域和真实工作区的手动会话顺序。 */
export function RecentSessions({ Tree, native, recent, groups, t }) {
  const ids = recent.map(item => item.id)
  const tree = Tree({ ...native, list: { ...native.list, ids }, workspaces: [], ungroupedSessionIds: undefined,
    rowState: { ...native.rowState, pinnedSessionIds: [] }, groupExpansion: { '': true }, nestWorkspaces: false,
    revealSessionId: undefined, setGroupExpanded() {} })
  const list = tree.props.children[1]
  const section = list.props.children[1][0]
  if (!section) return null
  const [, , sessions, overflow] = section.props.children
  const details = new Map(recent.map(item => [item.id, item.recent]))
  const rowKeys = []
  const rows = sessions.toSorted((a, b) => b.props.node.updatedAt - a.props.node.updatedAt).map(element => {
    const rowKey = 'session:recent:' + element.key
    rowKeys.push(rowKey)
    return <SessionRow key={rowKey} rowKey={rowKey} element={element} recent={details.get(element.key)} groups={groups} t={t}/>
  })
  if (overflow) rowKeys.push('overflow:recent')
  // 复用行动画，只有最外层列表需要为侧栏底部的渐隐留白。
  return cloneElement(list, { rowKeys, className: '' }, rows, overflow && cloneElement(overflow, { 'data-row-key': 'overflow:recent' }))
}
