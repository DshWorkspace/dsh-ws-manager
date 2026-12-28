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
    return { orderBy: 'updated', pinned: [], unpinned: [] }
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
  const groups = sharedGroups(ctx, t, sessionKey)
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
  const layout = createSnapshotStore({
    enabled: false, sections: ['pinned', 'allSessions', 'workspaces', 'projects', 'sessions'],
    hidden: [], collapsed: [], pins: 'both',
  }, { persist: { name: name + '.layout' } })
  // 先进入分区布局或先收到 Host 快照都能迁移。之后切回原布局修改智能组不再改写本地显隐。
  function initializeRecent() {
    const config = layout.getSnapshot()
    const { tree } = groups.getSnapshot()
    if (!config.enabled || config.localRecent || !tree) return
    layout.update(state => {
      for (const id of recentSections) {
        if (!tree.nodes.find(item => item.id === id).shown) state.hidden.push(id)
      }
      state.localRecent = true
    })
  }
  // 各来源页的会话 ID 与手动顺序相互独立。原生会话排序切换时会清空其所有手动顺序。
  const flat = createSnapshotStore({ order: 'updated', ids: [] }, { persist: { name: name + '.sessions.' + mode } })
  const view = createSnapshotStore({ orderBy: 'updated', pinned: [], archived: new Set(), archivedSessions: new Set() })
  const list = ctx.workspaces.list
  let keys, syncing, recorded
  let stopped = false
  let originals = new Map()
  const key = id => keys?.get(id)?.workspaceId ?? pageKey(mode, id)
  function refresh() {
    const { orderBy, pinned, unpinned } = saved.getSnapshot()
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
      initializeRecent()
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
    const stopLayout = layout.subscribe(initializeRecent)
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
    setOrderBy(orderBy) { saved.update(state => { state.orderBy = orderBy }) },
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
