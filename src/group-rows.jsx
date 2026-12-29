import { IconCloseOutlineRegular, IconPlusOutlineRegular, IconTriangleRightFillRegular, relativeTime, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { cloneElement, memo, useId, useLayoutEffect, useMemo, useRef } from 'react'
import { GroupIcon, dismissAction } from './group-menu.jsx'
import { WorkspacePin } from './pin.jsx'
import { draftMarkId, draftSlot, DraftTitle } from './recent-drafts.jsx'

export function CopyMark({ label, className, style }) {
  return <span className={className} style={style} title={label} aria-label={label} role="img">
    <svg width="11" height="11" viewBox="0 0 12 12" stroke="currentColor" fill="var(--dsw-specific-sidebar-fill)" strokeWidth="1.4">
      <rect x="1" y="1" width="7" height="7" rx="1"/><rect x="4" y="4" width="7" height="7" rx="1"/>
    </svg>
  </span>
}

// 右键、键盘和省略号按钮必须带同一个位置。其余插件仍然收到原生 workspaceId。
function menus(props, decorate, extra, onDismiss, label) {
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
      return { getTriggerProps(target, handlers, opener) {
        const trigger = native.getTriggerProps(decorate(target), handlers, opener)
        if (!label) return { ...trigger, ...middleClick }
        // 标签在会话行内。仅新建按钮使用工作区行的点击捕获，让聚合页在 startSession 前选择来源。
        return { ...trigger, ...middleClick, onClickCapture(event) {
          if (!event.target.closest('.wo-workspace-label button')) return trigger.onClickCapture?.(event)
          const { workspaceId, path, title: displayTitle } = label
          const row = { kind: 'workspace', value: { workspaceId, path, displayTitle } }
          native.getTriggerProps(row, undefined, opener).onClickCapture?.(event)
        } }
      } }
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
    ?? button.closest('.wo-tree').querySelector('.wo-group [data-context-menu-trigger], [data-context-menu-trigger]')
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
  return <div className="wo-group" role="treeitem" data-row-key={item.rowKey} aria-expanded={item.open}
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

function sameFields(a, b) {
  return a === b || (a && b && Object.keys(a).length === Object.keys(b).length
    && Object.keys(b).every(key => Object.hasOwn(a, key) && Object.is(a[key], b[key])))
}

// 原生树每次派生都重建拖动回调。显示可以复用，事件必须交给最近一次提交的树，
// 否则 dragend 会读到拖动开始前的落点或顺序。
function useRowDrag(drag) {
  const current = useRef(drag)
  useLayoutEffect(() => { current.current = drag }, [drag])
  const events = useMemo(() => ({
    start: () => current.current.start(),
    end: (...args) => current.current.end(...args),
    hover: half => current.current.hover(half),
    drop: half => current.current.drop(half),
  }), [])
  if (!drag) return drag
  return drag.hover ? { ...drag, ...events } : { ...drag, start: events.start, end: events.end }
}

// 标题不读取会话数组。普通目录展开时需要最新父级关系，才能正确清理子树的分页状态。
function sameHeaderProps(header, next, grouped) {
  if (header.type !== next.type || header.key !== next.key) return false
  const a = header.props
  const b = next.props
  if (Object.keys(a).length !== Object.keys(b).length || Object.keys(a.group).length !== Object.keys(b.group).length) return false
  for (const key of Object.keys(b)) {
    if (key === 'group' || key === 'drag') continue
    if (key === 'parents' && (grouped || !b.group.expanded)) continue
    if (key === 'setGroupExpanded' && grouped) continue
    if (key === 'dropWatermarks' && !b.group.expanded) continue
    if (a[key] !== b[key]) return false
  }
  return Object.keys(b.group).every(key => key === 'sessions' || a.group[key] === b.group[key])
}

const NativeHeader = memo(function NativeHeader({ header, drag }) {
  return cloneElement(header, { drag })
}, (a, b) => a.locale === b.locale && sameFields(a.drag, b.drag) && sameHeaderProps(a.header, b.header, false))

export function OrderedHeader({ header, locale }) {
  const drag = useRowDrag(header.props.drag)
  return <NativeHeader header={header} drag={drag} locale={locale}/>
}

function sameHeader(before, after) {
  const { item } = before
  return before.locale === after.locale && before.t === after.t
    && before.groups === after.groups && before.selection === after.selection && before.expand === after.expand
    && item.id === after.item.id && item.kind === after.item.kind && item.pinned === after.item.pinned
    && item.archived === after.item.archived
    && item.row.workspaceId === after.item.row.workspaceId && item.row.preview === after.item.row.preview
    && item.recent?.key === after.item.recent?.key
    && item.recent?.activity === after.item.recent?.activity
    && sameHeaderProps(before.header, after.header, true)
}

export const WorkspaceHeader = memo(function WorkspaceHeader({ header, item, groups, selection, t, expand = groups.expand }) {
  const { id, pinned, recent, row } = item
  const decorate = target => item.kind === 'pinned' ? target
    : target && ({ ...target, value: { ...target.value, ...(recent ? { recent } : { treeNode: id, selection }) } })
  const dismiss = recent && dismissAction(groups, recent, t)
  // 缓存预览没有原生操作按钮。等正式工作区到达后再挂载依赖这些按钮定位的图钉。
  const actions = dismiss ? <Dismiss action={dismiss}/> : !row.preview &&
    <WorkspacePin pinned={pinned} label={t(pinned ? 'unpin' : 'pin')} archiveLabel={item.archived && t('archived')}
      toggle={() => groups.submit({ type: 'pin', id, pinned: !pinned })}/>
  return cloneElement(header, {
    ...menus(header.props, decorate, actions, dismiss?.run),
    group: { ...header.props.group, workspaceId: row.workspaceId,
      key: item.kind === 'workspace' ? row.workspaceId : id },
    dropWatermarks: () => header.props.dropWatermarks(key => key === id),
    drag: undefined,
    setGroupExpanded: (_, expanded) => expand(id, expanded),
  })
}, sameHeader)

// 角标和组头都指向真实工作区。沿用原生入口的权限、来源选择和草稿复用规则。
function WorkspaceLabel({ workspace: { workspaceId, title }, native: { useWorkspaceAccess, startSession, t } }) {
  const create = useWorkspaceAccess(workspaceId, 'session/create')
  return <span className="wo-workspace-label">
    <span aria-hidden="true">{title}</span>
    {create && <button type="button" aria-label={t('actions.newSession.aria', { name: title })}
      onAuxClick={event => event.stopPropagation()}
      onClick={event => { event.stopPropagation(); startSession(workspaceId) }}>
      <IconPlusOutlineRegular size={12}/>
    </button>}
  </span>
}

function sameSession(a, b) {
  if (a.rowKey !== b.rowKey || a.locale !== b.locale || a.t !== b.t || a.groups !== b.groups
    || a.draft !== b.draft || !sameFields(a.recent, b.recent) || !sameFields(a.workspace, b.workspace)
    || a.element.type !== b.element.type || a.element.key !== b.element.key || !sameFields(a.drag, b.drag)) return false
  if (b.workspace && (a.native.useWorkspaceAccess !== b.native.useWorkspaceAccess
    || a.native.startSession !== b.native.startSession || a.native.t !== b.native.t)) return false
  const prev = a.element.props
  const next = b.element.props
  if (next.onReveal || !sameFields(prev.node, next.node) || Object.keys(prev).length !== Object.keys(next).length) return false
  for (const key of Object.keys(next)) {
    if (key === 'node' || key === 'drag' || prev[key] === next[key]) continue
    // 行尾和悬浮卡共用相对时间，只在实际显示单位或数值变化时更新。
    if (key === 'now' && sameFields(relativeTime(prev.node.updatedAt, prev.now), relativeTime(next.node.updatedAt, next.now))) continue
    return false
  }
  return true
}

export function SessionRow(props) {
  const drag = useRowDrag(props.recent ? undefined : props.element.props.drag)
  return <SessionContent {...props} drag={drag}/>
}

// 原生树和单列表只有新会话缺少行尾插槽，其他行保持原组件及拖放行为。
export function withBlankMark(element) {
  if (!element.props.node.blank) return element
  return <SessionRow key={element.key} rowKey={'session:' + element.key} element={element}/>
}

/** 原生 SessionNodeItem 负责状态、菜单、快捷操作和权限。动画键单独带位置，不改会话 ID。 */
const SessionContent = memo(function SessionContent({ element, rowKey, recent, draft, workspace, native, groups, t, drag }) {
  const props = element.props
  // 草稿的原生菜单目标为空，仍由同一次 getTriggerProps 绑定移除动作、键盘事件和 opener。
  const action = recent && dismissAction(groups, recent, t)
  const dismiss = action && <Dismiss action={action}/>
  const label = workspace?.position === 'continuation' ? undefined : workspace
  const extra = recent ? menus(props, target => ({ kind: 'recentSession', value: { target, recent } }), dismiss, action.run, label)
    : label ? menus(props, target => target, null, undefined, label) : {}
  if (recent) {
    // 原生行内快捷操作和右键菜单分别注册。最近会话仍可归档，不能置顶或拖动。
    extra.renderSlot = (name, owner, options) => props.renderSlot(name, owner,
      name === 'sidebar.workspaces.session.row.action' ? { only: 'archive' } : options)
  }
  if (draft) {
    extra.node = { ...props.node, blank: true }
    extra.t = (key, options) => key === 'session.new'
      ? <DraftTitle input={draft} t={t} empty={props.t(key)}/> : props.t(key, options)
  }
  const card = element.type({ ...props, ...extra, drag })
  const anchor = card.props.anchor
  const attributes = { 'data-row-key': rowKey }
  if (recent) Object.assign(attributes, { draggable: false, onDragStart: undefined })
  if (workspace) {
    attributes['data-wo-workspace'] = workspace.position
    attributes['aria-description'] = workspace.title
  }
  const blank = draft || props.node.blank
  if (blank || label) {
    // 标签跟随原生行动画，连续会话只在首行绘制名称。草稿没有原生操作区。
    attributes.children = <>{anchor.props.children}
      {blank && props.renderSlot(draftSlot, { sessionId: props.node.id, blank: true }, { only: draftMarkId })}
      {draft && <span className="wo-draft-actions" data-menu-open={card.props.disabled || undefined}>{dismiss}</span>}
      {label && <WorkspaceLabel workspace={label} native={native}/>}
    </>
  }
  return cloneElement(card, { anchor: cloneElement(anchor, attributes) })
}, sameSession)
