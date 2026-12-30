import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { sharedGroups } from './shared.js'
import { migratePreferences, pageKey, preferenceKey, reconcilePins } from './order.js'
import { recentSections } from './section-order.js'

function read(name) {
  try { return JSON.parse(localStorage.getItem(name)) } catch { return null }
}

function initial(name) {
  const saved = read(name)
  if (saved) return saved
  try {
    return migratePreferences(document.baseURI, Object.keys(localStorage), read)
  } catch {
    return { pinned: [], unpinned: [] }
  }
}

function changedMembers(next, previous) {
  if (next.size !== previous.size) return true
  for (const id of next) if (!previous.has(id)) return true
  return false
}

/** 持久化共享身份，向工作区视图和菜单投影当前页 ID。筛选和折叠不参与迁移。 */
export function workspacePreferences(ctx, t) {
  const { mode = 'dsh', workspaceCache } = globalThis.__DSH_CODEX_WEB_MODE__ ?? {}
  // 聚合页和独立 ACP 页已经带来源前缀。独立 Codex 的裸 ID 与聚合页的 codex:ID 等价。
  const sessionKey = id => mode === 'codex' && !globalThis.__DSH_CODEX_WEB_MODE__?.standalone ? 'codex:' + id : id
  const form = ctx.configForms.get('dsh-ws-manager')
  const profile = () => form.getSnapshot().value
  async function save(fields) {
    const ops = Object.entries(fields).map(([key, value]) => ({ op: 'set', path: [key], value }))
    try {
      if (await form.mutate(ops)) return true
    } catch {}
    ctx.contextMenus.notify(t('saveFailed'))
    return false
  }
  const groups = sharedGroups(ctx, t, sessionKey, save)
  // 分区标题和目录树独立挂载。各自只撤下自己的成员表，避免收起目录时清空其他计数。
  const groupRows = createSnapshotStore(null)
  const sectionRows = createSnapshotStore(null)
  const counting = createSnapshotStore(false)
  let observers = 0
  ctx.provide('workspaceGroupRows', {
    observe(publish) {
      function refresh() {
        const directory = groupRows.getSnapshot()
        const sections = sectionRows.getSnapshot()
        publish(directory && sections ? new Map([...directory, ...sections]) : directory ?? sections)
      }
      const stopGroups = groupRows.subscribe(refresh)
      const stopSections = sectionRows.subscribe(refresh)
      if (++observers === 1) counting.set(true)
      refresh()
      return () => {
        stopGroups()
        stopSections()
        if (--observers === 0) counting.set(false)
      }
    },
  })
  const name = preferenceKey(document.baseURI, workspaceCache)
  const saved = createSnapshotStore(initial(name), { persist: { name } })
  // 旧记录混有设置和视图状态。仅接续折叠和手动顺序，不把其他字段带到 Profile。
  const collapsed = createSnapshotStore(read(name + '.layout')?.collapsed ?? [],
    { persist: { name: name + '.layout.collapsed' } })
  const sessionKeyName = name + '.sessions.' + mode
  const ids = createSnapshotStore(read(sessionKeyName)?.ids ?? [], { persist: { name: sessionKeyName + '.ids' } })
  const layout = createSnapshotStore({ enabled: false, sections: [], hidden: [], collapsed: collapsed.getSnapshot(), pins: 'both' })
  const flat = createSnapshotStore({ order: 'updated', ids: ids.getSnapshot() })
  layout.save = save
  layout.select = separate => {
    const { tree } = groups.getSnapshot()
    if (separate && !layout.getSnapshot().localRecent) {
      const hidden = recentSections.filter(id => !tree?.nodes.find(item => item.id === id).shown)
      return save({ separate, hidden, localRecent: true })
    }
    return save({ separate })
  }
  layout.collapse = value => {
    collapsed.set(value)
    layout.update(state => { state.collapsed = value })
  }
  flat.saveOrder = order => save({ allOrder: order })
  flat.saveIds = next => {
    ids.set(next)
    flat.update(state => { state.ids = next })
  }
  function syncSettings() {
    const config = profile()
    if (!config) return
    const { separate, sections, hidden, pins, localRecent, workspacesFirst, insideFirst, allSessionsFirst } = config
    layout.set({ enabled: separate, sections, hidden, pins, localRecent, collapsed: collapsed.getSnapshot(),
      pinPriority: { workspaces: workspacesFirst, inside: insideFirst, allSessions: allSessionsFirst } })
    if (flat.getSnapshot().order !== config.allOrder) flat.set({ order: config.allOrder, ids: ids.getSnapshot() })
    if (groups.getSnapshot().order !== config.groupOrder) groups.patch({ order: config.groupOrder })
    refresh()
  }
  const view = createSnapshotStore({ orderBy: 'updated', pinned: [], archived: new Set(), archivedSessions: new Set() })
  const list = ctx.workspaces.list
  let keys, syncing, recorded
  let stopped = false
  let originals = new Map()
  const key = id => keys?.get(id)?.workspaceId ?? pageKey(mode, id)
  function refresh() {
    const { pinned, unpinned } = saved.getSnapshot()
    const orderBy = profile()?.workspaceOrder ?? 'updated'
    const { items } = list.getSnapshot()
    if (keys) {
      const merged = reconcilePins(pinned, keys.values(), unpinned)
      if (merged !== pinned) {
        saved.update(state => { state.pinned = merged })
        return
      }
    }
    const { tree, online } = groups.getSnapshot()
    if (recorded !== tree) {
      recorded = tree
      originals = new Map()
      for (const item of tree?.nodes ?? []) {
        if (item.kind !== 'workspace') continue
        for (const name of [item.key, ...item.aliases]) originals.set(name, item)
      }
    }
    const active = new Set(pinned)
    const ids = []
    const archived = new Set()
    const archivedSessions = new Set()
    for (const row of items) {
      const identity = key(row.workspaceId)
      const item = originals.get(identity)
      if (item?.pinned ?? active.has(identity)) ids.push(row.workspaceId)
      if (!item?.archived) continue
      archived.add(row.workspaceId)
      for (const id of row.sessionIds) archivedSessions.add(id)
    }
    if (online && !syncing && !stopped) {
      const rows = items.filter(row => !row.preview).map(({ workspaceId }) => {
        const identity = key(workspaceId)
        return { key: identity, pinned: active.has(identity), aliases: keys?.get(workspaceId)?.workspaceAliases ?? [] }
      })
      // 同一快照中有独立行的身份不能作为其他行的别名回传。
      const names = new Set(rows.map(row => row.key))
      for (const row of rows) row.aliases = row.aliases.filter(alias => !names.has(alias))
      const missing = rows.some(row => {
        const item = originals.get(row.key)
        return !item || row.aliases.some(alias => originals.get(alias) !== item)
      })
      if (missing) {
        syncing = groups.submit({ type: 'sync', rows }).then(() => {
          syncing = undefined
          if (!stopped && groups.getSnapshot().tree !== tree) refresh()
        })
      }
    }
    const previous = view.getSnapshot()
    if (orderBy !== previous.orderBy || ids.length !== previous.pinned.length || ids.some((id, i) => id !== previous.pinned[i])
      || changedMembers(archived, previous.archived) || changedMembers(archivedSessions, previous.archivedSessions)) {
      view.set({ orderBy, pinned: ids, archived, archivedSessions })
    }
  }
  ctx.effect(() => {
    const stop = saved.subscribe(refresh)
    const stopLayout = form.subscribe(syncSettings)
    syncSettings()
    const stopList = list.subscribe(refresh)
    // 本页展开、多选和弹窗都不会改变目录身份；仅折叠偏好的回执也不需要重新核对。
    let previous = groups.getView()
    const stopGroup = groups.subscribe(() => {
      const next = groups.getView()
      const changed = next.tree !== previous.tree || next.online !== previous.online
      previous = next
      if (changed) refresh()
    })
    const sync = event => {
      if (event.key !== name) return
      const current = read(name)
      if (current && JSON.stringify(current) !== JSON.stringify(saved.getSnapshot())) saved.set(current)
    }
    window.addEventListener('storage', sync)
    refresh()
    return () => { stopped = true; stop(); stopLayout(); stopList(); stopGroup(); window.removeEventListener('storage', sync) }
  })
  ctx.inject(['workspacePreferenceKeys'], scope => scope.effect(() => {
    const stop = scope.workspacePreferenceKeys.observe(value => { keys = value; refresh() })
    return () => { stop(); keys = undefined; refresh() }
  }))
  return {
    ...view,
    form, save, setOrderBy: workspaceOrder => save({ workspaceOrder }),
    groups, sessionKey, locale: ctx.locale, sidebarFilter: ctx.workspaces.sidebarFilter,
    counting, setGroupRows: groupRows.set, setSectionRows: sectionRows.set,
    layout, flat,
    viewMenu: createSnapshotStore(false), orderNotice: createSnapshotStore(null),
    original: id => originals.get(key(id)),
    workspaceKeys: () => list.getSnapshot().items.filter(row => !row.preview).map(row => key(row.workspaceId)),
    toggle(id) {
      const item = originals.get(key(id))
      if (!item || !groups.getSnapshot().online) return ctx.contextMenus.notify(t('unavailable'))
      return groups.submit({ type: 'pin', id: item.id, pinned: !item.pinned })
    },
  }
}
