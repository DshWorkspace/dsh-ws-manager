import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { preferenceKey } from './order.js'
import { withWorkspaceOrder } from './sidebar.jsx'

const sidebar = 'sidebar.workspaces'
const locale = 'dsh-workspace-order'
const labels = {
  zh: { sessionOrder: '会话排序', workspaceOrder: '工作区排序', pin: '置顶工作区', unpin: '取消置顶工作区' },
  en: { sessionOrder: 'Session order', workspaceOrder: 'Workspace order', pin: 'Pin workspace', unpin: 'Unpin workspace' },
}

export const inject = ['slots', 'locale', 'contextMenus']

/** 为浏览器侧栏及工作区菜单共享同一份偏好，不写入会话置顶或工作区登记表。 */
export function apply(ctx) {
  const name = preferenceKey(document.baseURI, globalThis.__DSH_CODEX_WEB_MODE__?.mode)
  const preferences = createSnapshotStore({ orderBy: 'updated', pinned: [] }, { persist: { name } })
  ctx.effect(() => ctx.locale.register(locale, labels))
  const t = ctx.locale.bind(locale)
  function toggle(id) {
    preferences.update(({ pinned }) => {
      const index = pinned.indexOf(id)
      if (index === -1) pinned.push(id)
      else pinned.splice(index, 1)
    })
  }
  ctx.effect(() => ctx.contextMenus.register({
    id: 'workspace-order.pin', target: 'workspace', order: 50,
    observe: () => [preferences, ctx.locale],
    resolve({ workspaceId }) {
      const pinned = preferences.getSnapshot().pinned.includes(workspaceId)
      return [{ id: 'pin', label: t(pinned ? 'unpin' : 'pin'), icon: { key: pinned ? 'workspace.unpin' : 'workspace.pin' },
        run: () => toggle(workspaceId) }]
    },
  }))
  ctx.effect(() => {
    const enabled = createSnapshotStore(true)
    let current, restore
    function sync() {
      const entry = ctx.slots.entries(sidebar).find(item => item.locale === 'workspace')
      if (entry === current) return
      restore?.()
      current = entry
      restore = undefined
      const Native = entry?.component
      if (!Native) return
      const Ordered = withWorkspaceOrder(Native, preferences, enabled, toggle, t)
      entry.component = Ordered
      restore = () => { if (entry.component === Ordered) entry.component = Native }
    }
    const stop = ctx.slots.subscribe(sidebar, sync)
    sync()
    return () => {
      stop()
      // 其他插件可能在更外层保留着旧组件。停用时通知已挂载的视图恢复原生行为。
      enabled.set(false)
      restore?.()
    }
  })
}
