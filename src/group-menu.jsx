import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import { useState, useSyncExternalStore } from 'react'
import { recentSections, sectionIds } from './section-order.js'

export function GroupIcon() {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="1.4">
    <rect x="5.5" y="5.5" width="9" height="9" rx="2"/>
    <path d="M3.5 11H3a1.5 1.5 0 0 1-1.5-1.5V3A1.5 1.5 0 0 1 3 1.5h6.5A1.5 1.5 0 0 1 11 3v.5"/>
  </svg>
}

const nativeViews = ['workspace', 'workspace-tree', 'flat']
const workspaceFilters = [
  ['default', 'activeWorkspaces', 'hide-archived'],
  ['only', 'archivedWorkspaces', 'only-archived'],
  ['show', 'allWorkspaces', 'show-archived'],
]

/** 只在插件内部选择逻辑树。原生菜单仍处理自身三个选项、会话排序和来源筛选。 */
export function groupMenu(menu, preferences, orderBy, t, scope = 'original') {
  const { groups, layout } = preferences
  const state = groups.getSnapshot()
  const { grouped, tree, online, workspaceFilter } = state
  const items = menu.items.flatMap(item => item.id === 'flat'
    ? [item, { id: 'groups', label: t('groups'), icon: <GroupIcon/> }] : [item])
  const selectedIds = menu.selectedIds.filter(id => !grouped || !nativeViews.includes(id))
  const section = items.findIndex(item => item.id === 'archived-filter-separator')
  items.splice(section < 0 ? items.length : section, 0,
    { type: 'separator', id: 'workspace-filter-separator' },
    { type: 'label', id: 'workspace-filter', text: t('workspaceFilter') },
    ...workspaceFilters.map(([mode, label, native]) => ({
      id: 'workspaces/' + mode, label: t(label), icon: menu.items.find(item => item.id === native)?.icon,
    })))
  selectedIds.push('workspaces/' + workspaceFilter)
  if (grouped) {
    selectedIds.push('groups')
    if (scope === 'original') items.splice(items.findIndex(item => item.id === 'groups') + 1, 0,
      { type: 'separator', id: 'groups-separator' },
      { type: 'label', id: 'groups-label', text: t('groupOptions') },
      ...recentSections.map(id => ({ id, label: t(id), disabled: !online })))
    for (const item of tree?.nodes ?? []) if (item.shown) selectedIds.push(item.id)
  }
  // 分区模式把分组方式和两种目录排序移入工作区标题，来源及归档筛选仍对所有分区生效。
  const workspaceIds = ['group-by', ...nativeViews, 'groups', 'order-by-separator', 'order-by', 'manual', 'updated']
  const workspaceItem = item => workspaceIds.includes(item.id) || item.id.startsWith('workspace-order/')
  const visible = scope === 'workspace' ? items.filter(item => workspaceItem(item) && item.id !== 'flat')
    : scope === 'global' ? items.filter(item => !workspaceItem(item)) : items
  if (scope === 'global') {
    const config = layout.getSnapshot()
    const shown = sectionIds(config, state)
    visible.unshift({ type: 'label', id: 'show-sections', text: t('showSections') },
      ...config.sections.map(id => ({
        id: 'section/' + id, label: t(id),
        disabled: recentSections.includes(id) && !online && tree?.nodes.find(node => node.id === id)?.since === undefined
          || id === 'workspaces' && !shown.includes('allSessions')
          || id === 'allSessions' && !shown.includes('workspaces'),
      })))
    selectedIds.push(...shown.map(id => 'section/' + id))
  }
  return { items: visible, selectedIds, onSelect(id) {
    // 连续切换多个分区时保留菜单。只在首次建立最近列表的起点时等待 Host 回执。
    if (id.startsWith('section/')) {
      const key = id.slice('section/'.length)
      if (recentSections.includes(key) && tree.nodes.find(node => node.id === key).since === undefined) {
        return groups.submit({ type: 'startRecent', id: key }).then(ok => {
          if (ok) layout.update(config => { config.hidden = config.hidden.filter(item => item !== key) })
        })
      }
      return layout.update(config => {
        config.hidden = config.hidden.includes(key) ? config.hidden.filter(item => item !== key) : [...config.hidden, key]
      })
    }
    if (nativeViews.includes(id)) {
      if (grouped) groups.leave(orderBy)
      return menu.onSelect(id)
    }
    if (id.startsWith('workspaces/')) {
      groups.patch({ workspaceFilter: id.slice('workspaces/'.length), multi: false })
    } else if (id === 'groups') {
      if (!grouped) groups.enter(orderBy, preferences.workspaceKeys)
    } else if (recentSections.includes(id)) {
      toggleRecent(id)
    } else return menu.onSelect(id)
    menu.onClose()
  } }

  function toggleRecent(id) {
    void groups.submit({ type: 'smart', id, shown: !tree.nodes.find(item => item.id === id).shown })
  }
}

function openDialog(groups, action, name = '') {
  groups.patch({ dialog: { action, name, revision: groups.getSnapshot().tree.revision } })
}

/** 从搜索打开时侧栏可能已经卸载，弹窗随页面浮层挂载。 */
export function GroupDialog({ groups, t }) {
  const dialog = useSyncExternalStore(groups.subscribe, () => groups.getSnapshot().dialog)
  return dialog && <GroupForm groups={groups} dialog={dialog} t={t}/>
}

function GroupForm({ groups, dialog: { action, name, revision }, t }) {
  const [title, setTitle] = useState(name)
  const [saving, setSaving] = useState(false)
  const deleting = action.type === 'delete'
  const label = t(deleting ? 'deleteGroup' : action.type === 'rename' ? 'rename' : 'create')
  const close = () => groups.patch({ dialog: null })
  const disabled = saving || (!deleting && !title.trim())
  async function confirm() {
    if (disabled) return
    setSaving(true)
    await groups.submit(deleting ? action : { ...action, title }, revision)
    close()
  }
  return <Modal open onClose={() => !saving && close()} title={label} closeLabel={t('cancel')}
    description={deleting ? t('promote') : undefined}
    footer={<>
      <Button variant="outline" onClick={close} disabled={saving}>{t('cancel')}</Button>
      <Button variant="primary" onClick={confirm} disabled={disabled}>{t('confirm')}</Button>
    </>}>
    {deleting ? name : <input data-modal-autofocus aria-label={t('name')} value={title}
      style={{ width: '100%', boxSizing: 'border-box', background: 'transparent', color: 'inherit', padding: '8px 10px',
        border: '1px solid var(--dsw-alias-label-tertiary)', borderRadius: 'var(--dsw-radius-md)' }}
      onFocus={e => e.target.select()} onChange={e => setTitle(e.target.value)}
      onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); confirm() } }} />}
  </Modal>
}

/** 子菜单按完整分组路径定位目标。当前节点及其后代不能成为自己的父级。 */
function destinations(groups, ids, copy, t) {
  const { tree: { nodes, revision } } = groups.getSnapshot()
  const index = new Map(nodes.map(item => [item.id, item]))
  // 菜单保留打开时的选区。远端删除其中一行后，不能只对剩余行执行原来的批量操作。
  if (ids.some(id => !index.has(id))) return []
  const parents = new Set(ids.map(id => index.get(id).parent))
  const action = copy ? { type: 'copy', id: ids[0] } : { type: 'move', ids }
  const choices = [{ id: null, label: t('root') }]
  for (const node of nodes) {
    if (node.kind !== 'group') continue
    const path = []
    for (let current = node; current; current = index.get(current.parent)) {
      if (ids.includes(current.id)) break
      path.unshift(current.title)
      if (!current.parent) choices.push({ id: node.id, label: path.join(' / ') })
    }
  }
  const parent = parents.size === 1 ? [...parents][0] : null
  return [...choices.map(choice => ({
    id: choice.id ?? 'root', label: choice.label,
    disabled: !copy && parents.size === 1 && choice.id === parent,
    run: () => groups.submit({ ...action, parent: choice.id }, revision).then(ok => {
      if (ok) groups.patch({ multi: false })
    }),
  })), { id: 'create', label: t('create'), separatorBefore: true,
    run: () => openDialog(groups, { ...action, parent }) }]
}

export function dismissAction(groups, recent, t) {
  return { id: 'dismiss', label: t(recent.id === 'projects' ? 'hideProject' : 'hideSession'),
    run: () => groups.dismiss(recent) }
}

/** 选区按位置保存，归档只提交唯一的原行。远端删除选中位置后不能静默缩小本次操作。 */
export function archiveActions(groups, ids, t) {
  const { tree, online } = groups.getSnapshot()
  if (!online || !ids.length) return []
  const byId = new Map(tree.nodes.map(node => [node.id, node]))
  const keys = new Set()
  for (const id of ids) {
    const node = byId.get(id)
    if (!node?.key) return []
    keys.add(node.key)
  }
  const originals = tree.nodes.filter(node => node.kind === 'workspace' && keys.has(node.key))
  return [true, false].flatMap(archived => {
    const ids = originals.filter(node => !!node.archived !== archived).map(node => node.id)
    if (!ids.length) return []
    const id = archived ? 'archive' : 'unarchive'
    return [{ id, label: t(id), icon: { key: 'workspace.' + id },
      async run() {
        if (await groups.submit({ type: 'archive', archived, ids }, tree.revision)) groups.patch({ multi: false })
      } }]
  })
}

export function treeActions(groups, id, t, moveIds = [id]) {
  const { tree, online } = groups.getSnapshot()
  const item = tree?.nodes.find(node => node.id === id)
  if (!item || !online) return []
  const isGroup = item.kind === 'group'
  const pin = item.pinned ? 'unpin' : 'pin'
  const moves = destinations(groups, moveIds, false, t)
  const actions = [
    { id: 'pin', label: t(isGroup || item.kind === 'smart' ? pin + 'Group' : pin), icon: { key: 'workspace.' + pin },
      run: () => groups.submit({ type: 'pin', id, pinned: !item.pinned }) },
  ]
  if (moves.length) actions.push({ id: 'move', label: t('move'), children: moves })
  if (isGroup) {
    const deletion = { type: 'delete', id }
    actions.push({ id: 'create', label: t('child'), run: () => openDialog(groups, { type: 'create', parent: id }) },
      { id: 'rename', label: t('rename'), run: () => openDialog(groups, { type: 'rename', id }, item.title) },
      { id: 'delete', label: t('deleteGroup'), danger: true, separatorBefore: true,
        run: () => tree.nodes.some(node => node.parent === id)
          ? openDialog(groups, deletion, item.title) : groups.submit(deletion, tree.revision) })
  } else if (item.kind !== 'smart') {
    actions.push({ id: 'copy', label: t('copyTo'), children: destinations(groups, [id], true, t) })
    if (item.kind === 'copy') actions.push({ id: 'delete', label: t('deleteCopy'), run: () => groups.submit({ type: 'delete', id }) })
  }
  return actions
}

export function registerGroupMenus(ctx, groups, t) {
  const register = (target, resolve) => ctx.effect(() => ctx.contextMenus.register({
    id: 'workspace-order.groups', target, order: 50, resolve, observe: () => [groups, ctx.locale],
  }))
  register('workspaceGroup', ({ id }) => treeActions(groups, id, t))
  register('workspaceBatch', ({ ids }) => destinations(groups, ids, false, t))
  // 智能会话沿用已获授权的原生动作，仅在此处去除会话置顶。菜单关闭时释放本次解析。
  register('recentSession', async ({ target, recent }, signal) => {
    if (!target) return [dismissAction(groups, recent, t)]
    const menu = ctx.contextMenus.resolve(target)
    signal.addEventListener('abort', () => queueMicrotask(() => menu.dispose()), { once: true })
    await menu.ready
    const forward = item => ({ ...item, children: item.children?.map(forward), run: () => menu.select(item.id) })
    return [dismissAction(groups, recent, t),
      ...menu.source.getSnapshot().filter(item => item.id !== 'session.pin/pin').map(forward)]
  })
}
