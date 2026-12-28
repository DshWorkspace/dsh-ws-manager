import {
  Button, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconEllipsisOutlineRegular, Menu,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { useLayoutEffect, useState } from 'react'
import { SectionHandle } from './section-handle.jsx'

const pinChoices = ['both', 'workspaces', 'chats']

// 同一份三态偏好用于三种列表。原生子菜单不读取父菜单的 selectedIds，直接标注当前选择。
export function priorityOption(layout, scope, t) {
  const id = 'priority/' + scope
  const selected = layout.pinPriority?.[scope] ?? 'auto'
  return {
    id, label: t('pinPriority') + ' · ' + t(selected),
    submenu: ['auto', 'always', 'never'].map(mode => ({
      id: id + '/' + mode, label: t(mode), icon: mode === selected ? <IconCheckOutlineRegular/> : undefined,
    })),
  }
}

export function selectPriority(layout, id) {
  if (!id.startsWith('priority/')) return false
  const [, scope, mode] = id.split('/')
  layout.update(state => { state.pinPriority = { ...state.pinPriority, [scope]: mode } })
  return true
}

export function setCollapsed(layout, id, collapsed) {
  layout.update(state => {
    state.collapsed = collapsed ? [...state.collapsed, id] : state.collapsed.filter(key => key !== id)
  })
}

// 布局切换只影响展示方式。原生工作区、路径树、单列表和按分组各自保留偏好。
export function LayoutMenu({ preferences, separate, t }) {
  const { layout, viewMenu } = preferences
  const [open, setOpen] = useState(false)
  useMenuBrowsing(open, viewMenu)
  const selected = separate ? 'separate' : 'workspaces'
  return <Menu open={open} onClose={() => setOpen(false)} portal dense selectedId={selected}
    className={separate ? 'wo-layout wo-layout-separate' : 'wo-layout'}
    items={['workspaces', 'separate'].map(id => ({ id, label: t(id) }))}
    onSelect={id => {
      setOpen(false)
      layout.update(state => { state.enabled = id === 'separate' })
    }}
    anchor={<Button size="sm" aria-label={t('layout')} aria-haspopup="menu" aria-expanded={open}
      style={{ paddingInline: 4, color: 'inherit', minWidth: 0 }} onClick={() => setOpen(!open)}>
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{t(selected)}</span><IconChevronDownOutlineRegular size={12}/>
    </Button>}/>
}

// 原生菜单通过 portal 打开，鼠标离开侧栏去选菜单时仍需保持列表顺序。
export function useMenuBrowsing(open, viewMenu) {
  useLayoutEffect(() => {
    if (!open) return
    viewMenu.set(true)
    return () => viewMenu.set(false)
  }, [open, viewMenu])
}

/** 仅手柄可拖动整个分区，标题点击、行菜单与树内拖动保持独立。 */
export function SidebarSection({ id, visible, preferences, t, options, native, collapsed, children }) {
  const { layout, flat, viewMenu } = preferences
  const [open, setOpen] = useState(false)
  const name = t(id)
  const all = id === 'allSessions'
  const menu = all || id === 'pinned'
  useMenuBrowsing(open, viewMenu)
  return <section data-wo-section={id} aria-label={name}>
    <div className="wo-section-heading" role="treeitem" aria-expanded={!collapsed} data-row-key={'group:section:' + id}>
      {visible.length > 1 && <SectionHandle id={id} visible={visible} layout={layout} label={t('moveSection', { name })}/>}
      <button className="wo-section-toggle" type="button" aria-expanded={!collapsed} onClick={() => setCollapsed(layout, id, !collapsed)}>
        <span>{name}</span><IconChevronRightOutlineRegular size={14}/>
      </button>
      {/* Pulse 在最后一个元素之前插入计数。没有菜单的分区也保留这一列。 */}
      <span className="wo-section-actions">
        {options}
        {menu && <Menu portal dense align="end" open={open} onClose={() => setOpen(false)}
          items={all ? [...['updated', 'manual'].map(id => ({ id, label: native.t('orderBy.' + id) })),
            priorityOption(layout.getSnapshot(), 'allSessions', t)]
            : [{ id: 'type', type: 'label', text: t('pinTypes') }, ...pinChoices.map(id => ({ id, label: t(id) }))]}
          selectedId={all ? flat.getSnapshot().order : layout.getSnapshot().pins}
          onSelect={value => {
            setOpen(false)
            if (selectPriority(layout, value)) return
            if (all) flat.update(state => { state.order = value })
            else layout.update(state => { state.pins = value })
          }}
          anchor={<Button size="sm" aria-label={t('sectionOptions', { name })} onClick={() => setOpen(!open)}
            icon={<IconEllipsisOutlineRegular/>}/>}/>}
      </span>
    </div>
    {!collapsed && children}
  </section>
}
