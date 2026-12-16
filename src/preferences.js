import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { migratePreferences, pageKey, preferenceKey, reconcilePins } from './order.js'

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

/** 持久化共享身份，向工作区视图和菜单投影当前页 ID。筛选和折叠不参与迁移。 */
export function workspacePreferences(ctx) {
  const { mode = 'dsh', workspaceCache } = globalThis.__DSH_CODEX_WEB_MODE__ ?? {}
  const name = preferenceKey(document.baseURI, workspaceCache)
  const saved = createSnapshotStore(initial(name), { persist: { name } })
  const view = createSnapshotStore({ orderBy: 'updated', pinned: [] })
  const list = ctx.workspaces.list
  let keys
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
    const active = new Set(pinned)
    const ids = items.map(row => row.workspaceId).filter(id => active.has(key(id)))
    const previous = view.getSnapshot()
    if (orderBy !== previous.orderBy || ids.length !== previous.pinned.length || ids.some((id, i) => id !== previous.pinned[i])) {
      view.set({ orderBy, pinned: ids })
    }
  }
  ctx.effect(() => {
    const stop = saved.subscribe(refresh)
    const stopList = list.subscribe(refresh)
    const sync = event => {
      if (event.key !== name) return
      const current = read(name)
      if (current && JSON.stringify(current) !== JSON.stringify(saved.getSnapshot())) saved.set(current)
    }
    window.addEventListener('storage', sync)
    refresh()
    return () => { stop(); stopList(); window.removeEventListener('storage', sync) }
  })
  ctx.inject(['workspacePreferenceKeys'], scope => scope.effect(() => {
    const stop = scope.workspacePreferenceKeys.observe(value => { keys = value; refresh() })
    return () => { stop(); keys = undefined; refresh() }
  }))
  return {
    ...view,
    setOrderBy(orderBy) { saved.update(state => { state.orderBy = orderBy }) },
    toggle(id) {
      const target = key(id)
      saved.update(state => {
        const index = state.pinned.indexOf(target)
        if (index === -1) {
          state.pinned.push(target)
          state.unpinned = state.unpinned.filter(item => item !== target)
        } else {
          state.pinned.splice(index, 1)
          // 某些旧来源可能在本次取消之后才首次返回。
          state.unpinned.push(target)
        }
      })
    },
  }
}
