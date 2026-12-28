import {
  Button, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconEllipsisOutlineRegular, Menu,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { useLayoutEffect, useState } from 'react'
import { SectionHandle } from './section-handle.jsx'

const pinChoices = ['both', 'workspaces', 'chats']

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
  return <Menu open={open} onClose={() => setOpen(false)} portal dense selectedId={selected} className="wo-layout"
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
    <div className="wo-section-heading">
      <button type="button" aria-expanded={!collapsed} onClick={() => setCollapsed(layout, id, !collapsed)}>
        {name}<IconChevronRightOutlineRegular size={14}/>
      </button>
      {visible.length > 1 && <SectionHandle id={id} visible={visible} layout={layout} label={t('moveSection', { name })}/>}
      {options}
      {menu && <Menu portal dense align="end" open={open} onClose={() => setOpen(false)}
        items={all ? ['updated', 'manual'].map(id => ({ id, label: native.t('orderBy.' + id) }))
          : [{ id: 'type', type: 'label', text: t('pinTypes') }, ...pinChoices.map(id => ({ id, label: t(id) }))]}
        selectedId={all ? flat.getSnapshot().order : layout.getSnapshot().pins}
        onSelect={value => {
          if (all) flat.update(state => { state.order = value })
          else layout.update(state => { state.pins = value })
          setOpen(false)
        }}
        anchor={<Button size="sm" aria-label={t('sectionOptions', { name })} onClick={() => setOpen(!open)}
          icon={<IconEllipsisOutlineRegular/>}/>}/>}
    </div>
    {!collapsed && children}
  </section>
}
