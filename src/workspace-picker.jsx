import { IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconPinFillRegular, Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { cloneElement, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { GroupIcon } from './group-menu.jsx'
import { CopyMark } from './group-rows.jsx'
import { pickerRows } from './picker-rows.js'
import { ArchiveMark } from './pin.jsx'
import { sidebarOrder } from './sidebar-order.js'
import { pinsFirst } from './section-order.js'

const line = { display: 'flex', alignItems: 'center', gap: 6 }
const title = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }

function pickerLabel(item, native, t) {
  const { depth, open, pinned } = item
  const Chevron = open ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular
  return <span style={{ ...line, paddingInlineStart: depth * 12 }}>
    {native
      ? <span style={{ display: 'inline-flex', position: 'relative' }}>
          {cloneElement(native.icon, { size: 14 })}
          {item.kind === 'copy' && <CopyMark label={t('copy')}
            style={{ position: 'absolute', insetInlineEnd: -3, bottom: -3, display: 'flex' }}/>}
        </span>
      : <GroupIcon/>}
    <span style={title}>{native ? native.label : item.title ?? t(item.id)}</span>
    {pinned && <IconPinFillRegular size={12}/>}
    {!native && <span style={{ display: 'flex', marginInlineStart: 'auto' }} ref={el => {
      // 原生菜单只给弹出子菜单的按钮标注展开状态，行内折叠也要让读屏器知道。
      el?.closest('[role="menuitem"]')?.setAttribute('aria-expanded', open)
    }}>
      <Chevron size={14}/>
    </span>}
  </span>
}

// 搜索始终使用原生匹配顺序、同名目录后缀和真实 ID，不让副本或折叠状态参与匹配。
function searchResults(items, archived, t) {
  return items.map(item => archived.has(item.id) ? { ...item, icon: undefined,
    label: <span style={line}><ArchiveMark label={t('archived')}/><span style={title}>{item.label}</span></span>,
  } : item)
}

function treeMenu(menu, rows, expansion, t) {
  const entries = new Map(menu.items.map(item => [item.id, item]))
  const positions = new Map()
  const selectedIds = []
  const items = rows.map(item => {
    const id = item.rowKey
    const target = item.row?.workspaceId
    const native = entries.get(target)
    positions.set(id, item)
    if (target && target === menu.selectedId) selectedIds.push(id)
    if (native && !item.depth && !item.pinned && item.kind !== 'copy') return { ...native, id }
    return { id, disabled: native?.disabled, label: pickerLabel(item, native, t) }
  })
  return { items, selectedId: undefined, selectedIds, onSelect(id) {
    const item = positions.get(id)
    if (!item) return menu.onSelect(id) // 原生底部的添加操作
    if (item.row) return menu.onSelect(item.row.workspaceId)
    expansion.update(state => { state[item.id] = !item.open })
  } }
}

/** 只调整空白会话菜单。原生 Flow 继续管理搜索、目录选择、忙碌状态和失败重试。 */
export function withWorkspacePicker(Native, preferences, enabled, expansion, groupBy, t) {
  const { groups } = preferences
  function PickerFlow({ flow, owner }) {
    const snapshot = owner.useWorkspaces(state => state)
    const view = flow.type({ ...flow.props, useWorkspaces: select => select(snapshot) })
    const [menu, ...rest] = view.props.children
    const active = useSyncExternalStore(enabled.subscribe, enabled.getSnapshot)
    const open = active && menu.type === Menu && menu.props.open && snapshot.items.length > 0
    const preference = useSyncExternalStore(preferences.subscribe, () => open && preferences.getSnapshot())
    const state = useSyncExternalStore(groups.subscribe, () => open && groups.getView())
    const layout = useSyncExternalStore(preferences.layout.subscribe, () => open && preferences.layout.getSnapshot())
    const expanded = useSyncExternalStore(expansion.subscribe, () => open && expansion.getSnapshot())
    const list = owner.useSessions(value => open && value)
    const last = useRef()
    const ordered = useMemo(() => {
      if (!open) return
      const browsing = sidebarOrder(last.current)
      const rows = pickerRows(snapshot, list, preference, preferences.original,
        { ...state, separate: layout.enabled, workspacePinsFirst: pinsFirst(layout, 'workspaces') }, expanded, groupBy(), browsing)
      return { rows, sections: browsing.sections }
    }, [open, snapshot, list, preference, state, expanded, layout])
    useLayoutEffect(() => { last.current = ordered }, [ordered])

    // DSH 在仅有一个工作区时省略搜索。归档后仍须能找到它，不能把菜单变成只能添加。
    const [query, setQuery] = useState('')
    const single = open && !menu.props.search && preference.archived.has(snapshot.items[0].workspaceId)
    if (!single && query) setQuery('')
    if (!open) return view
    const native = menu.props
    const search = single ? { label: owner.t('picker.search'), value: query, onChange: setQuery,
      emptyMessage: owner.t('picker.noResults'), skipAutoFocusOnTouch: true } : native.search
    let options
    if (search?.value.trim()) {
      const matches = single ? new TextSearchIndex(native.items, item => ({
        fuzzy: [item.label], substring: [snapshot.items[0].path],
      })).search(query) : native.items
      options = { items: searchResults(matches, preference.archived, t), search }
    } else {
      options = treeMenu(native, ordered.rows, expansion, t)
      if (!options.items.length) options.search = { ...search, emptyMessage: t('noActiveWorkspaces') }
    }
    return cloneElement(view, {}, cloneElement(menu, options), ...rest)
  }
  return function WorkspacePicker(props) {
    const flow = Native(props)
    return flow?.props?.renderDirectoryFlow ? <PickerFlow flow={flow} owner={props}/> : flow
  }
}
