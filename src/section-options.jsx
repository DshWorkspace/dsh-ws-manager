import {
  Button, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconChevronUpOutlineRegular,
  IconEllipsisOutlineRegular, Menu, Modal, SegmentedControl, Switch,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'

const recent = ['projects', 'sessions']
const pinChoices = ['both', 'workspaces', 'chats']

function enabled(layout, state, id) {
  if (!recent.includes(id)) return !layout.hidden.includes(id)
  return !!state.tree?.nodes.find(node => node.id === id)?.shown
}

/** 最近列表沿用 Host 开关，归档视图只临时隐藏它们。 */
export function sectionIds(layout, state, archivedOnly) {
  return layout.sections.filter(id => enabled(layout, state, id) && !(archivedOnly && recent.includes(id)))
}

export function LayoutDialog({ preferences, t }) {
  const dialog = preferences.layoutDialog
  const open = useSyncExternalStore(dialog.subscribe, dialog.getSnapshot)
  return open && <LayoutForm preferences={preferences} close={() => dialog.set(false)} t={t}/>
}

function LayoutForm({ preferences: { groups, layout }, close, t }) {
  const id = useId()
  const state = useSyncExternalStore(groups.subscribe, groups.getView)
  const [draft, setDraft] = useState(layout.getSnapshot)
  const [changes, setChanges] = useState({})
  const [saving, setSaving] = useState(false)
  const shown = key => changes[key] ?? enabled(draft, state, key)
  const choices = keys => keys.map(value => ({ value, label: t(value) }))
  const mode = draft.enabled ? 'separate' : 'classic'
  function move(from, to) {
    const sections = [...draft.sections]
    sections.splice(to, 0, ...sections.splice(from, 1))
    setDraft({ ...draft, sections })
  }
  function toggle(key, show) {
    if (recent.includes(key)) return setChanges({ ...changes, [key]: show })
    const hidden = show ? draft.hidden.filter(item => item !== key) : [...draft.hidden, key]
    setDraft({ ...draft, hidden })
  }
  async function save() {
    setSaving(true)
    if (draft.enabled) {
      for (const [key, show] of Object.entries(changes)) {
        if (show === enabled(draft, groups.getSnapshot(), key)) continue
        if (!await groups.submit({ type: 'smart', id: key, shown: show })) {
          setSaving(false)
          return
        }
      }
    }
    layout.set(draft)
    close()
  }
  return <Modal open onClose={() => !saving && close()} title={t('layout')} closeLabel={t('cancel')}
    footer={<>
      <Button variant="outline" disabled={saving} onClick={close}>{t('cancel')}</Button>
      <Button variant="primary" disabled={saving} onClick={save}>{t('confirm')}</Button>
    </>}>
    <SegmentedControl id={id} label={t('layout')} value={mode} disabled={saving}
      onChange={value => setDraft({ ...draft, enabled: value === 'separate' })} options={choices(['classic', 'separate'])}/>
    <div role="tabpanel" id={id + '-' + mode + '-panel'} aria-labelledby={id + '-' + mode}>
      {draft.enabled && <>
        {draft.sections.map((key, index) => {
          const name = t(key)
          const locked = key === 'workspaces' && !shown('allSessions') || key === 'allSessions' && !shown('workspaces')
          return <div key={key} style={{ display: 'flex', gap: 6, alignItems: 'center', marginBlock: 10 }}>
            <span style={{ flex: 1 }}>{name}</span>
            <Button size="sm" aria-label={t('up', { name })} disabled={saving || !index}
              icon={<IconChevronUpOutlineRegular/>} onClick={() => move(index, index - 1)}/>
            <Button size="sm" aria-label={t('down', { name })} disabled={saving || index === draft.sections.length - 1}
              icon={<IconChevronDownOutlineRegular/>} onClick={() => move(index, index + 1)}/>
            <Switch label={name} checked={shown(key)} disabled={saving || locked || (recent.includes(key) && !state.online)}
              onChange={show => toggle(key, show)}/>
          </div>
        })}
        {shown('pinned') && <>
          <div style={{ marginBlock: '14px 6px', color: 'var(--dsw-alias-label-secondary)' }}>{t('pinTypes')}</div>
          <SegmentedControl id={id + '-pins'} label={t('pinTypes')} value={draft.pins}
            options={choices(pinChoices)} disabled={saving} onChange={pins => setDraft({ ...draft, pins })}/>
        </>}
        <div style={{ marginTop: 12, fontSize: 12, color: 'var(--dsw-alias-label-secondary)' }}>{t('sectionsHint')}</div>
      </>}
    </div>
  </Modal>
}

export function setCollapsed(layout, id, collapsed) {
  layout.update(state => {
    state.collapsed = collapsed ? [...state.collapsed, id] : state.collapsed.filter(key => key !== id)
  })
}

// 跳转时先展开，再滚动到标题。长目录不需要单独的滚动条。
export function SectionJump({ preferences, t }) {
  const { layout, groups } = preferences
  const state = useSyncExternalStore(groups.subscribe, groups.getView)
  const config = useSyncExternalStore(layout.subscribe, layout.getSnapshot)
  const [open, setOpen] = useState(false)
  const ref = useRef()
  const area = ref.current?.closest('[data-sidebar-workspace-header]')?.parentElement
  const target = id => area?.querySelector('[data-wo-section="' + id + '"]')
  const items = open ? sectionIds(config, state).filter(target).map(id => ({ id, label: t(id) })) : []
  return <Menu open={open} onClose={() => setOpen(false)} items={items} portal dense selection="none"
    onSelect={id => {
      setOpen(false)
      setCollapsed(layout, id, false)
      requestAnimationFrame(() => target(id)?.scrollIntoView({ block: 'start' }))
    }}
    anchor={<Button size="sm" ref={ref} onClick={() => setOpen(!open)} aria-label={t('globalSections')}
      style={{ paddingInline: 4, color: 'inherit' }}>{t('separate')} <IconChevronDownOutlineRegular size={12}/></Button>}/>
}

/** 顶层标题不使用树节点的菜单和拖动，避免分区变成可移动的工作区。 */
export function SidebarSection({ id, preferences, t, options, native, collapsed, children }) {
  const { layout, flat, viewMenu } = preferences
  const [open, setOpen] = useState(false)
  const name = t(id)
  const all = id === 'allSessions'
  const menu = all || id === 'pinned'
  useLayoutEffect(() => {
    if (!open) return
    viewMenu.set(true)
    return () => viewMenu.set(false)
  }, [open, viewMenu])
  return <section data-wo-section={id} aria-label={name}>
    <div className="wo-section-heading">
      <button type="button" aria-expanded={!collapsed} onClick={() => setCollapsed(layout, id, !collapsed)}>
        {name}<IconChevronRightOutlineRegular size={14}/>
      </button>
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
