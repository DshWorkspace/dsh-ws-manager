import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { closedRecentSessions } from './group-view.js'

/** 一个页面只保留一条变更流。当前页视图偏好只在首次连接时从 Host 恢复。 */
export function sharedGroups(ctx, t, sessionKey) {
  const url = new URL('api/workspace-groups', document.baseURI)
  const state = createSnapshotStore({ online: false, grouped: false, order: 'updated', expansion: {}, multi: false,
    workspaceFilter: 'default' })
  const get = state.getSnapshot
  let view = get()
  // 菜单和写入始终读取最新修订。只更新已保存的折叠偏好时，不让列表重复渲染。
  function patch(change, render = true) {
    if (render) view = { ...view, ...change }
    state.set({ ...get(), ...change })
  }
  let source, pendingView, tail = Promise.resolve()
  const life = new AbortController()

  function receive(tree, change) {
    const current = get().tree
    if (current && current.revision > tree.revision) return
    if (!current) {
      const expansion = Object.fromEntries(tree.nodes.filter(item => item.expanded !== undefined)
        .map(item => [item.id, item.expanded]))
      if (tree.looseExpanded !== undefined) expansion[''] = tree.looseExpanded
      patch({ tree, grouped: tree.grouped, order: tree.order, expansion, online: true, failed: false })
    } else if (tree.revision !== current.revision || !get().online) {
      // 跳过修订或断线重连时，完整快照可能还包含结构编辑。
      const preferenceOnly = get().online && change === 'expand' && tree.revision === current.revision + 1
      patch({ tree, online: true, failed: false }, !preferenceOnly)
    }
  }
  function connect() {
    source?.close()
    source = new EventSource(url)
    source.onmessage = event => {
      const enterView = pendingView
      pendingView = undefined
      const { change, ...tree } = JSON.parse(event.data)
      receive(tree, change)
      enterView?.()
    }
    source.onerror = () => patch({ online: false, failed: true })
  }
  ctx.effect(() => {
    connect()
    return () => { life.abort(); source.close() }
  })

  // 同一页面快速连续操作排队，外部变更不覆盖已捕获的编辑。目录同步可用最新快照重新尝试。
  function submit(action, revision) {
    const queued = tail.then(async () => {
      if (life.signal.aborted) return false
      if (!get().online) {
        if (action.type !== 'sync') ctx.contextMenus.notify(t('unavailable'))
        return false
      }
      const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: revision ?? get().tree.revision, action }), signal: life.signal })
      if (response.status === 409) {
        receive((await response.json()).tree)
        if (action.type !== 'sync') ctx.contextMenus.notify(t('conflict'))
        return false
      }
      if (!response.ok) throw new Error(String(response.status))
      const { tree, reveal, reordered } = await response.json()
      receive(tree, action.type)
      if (action.type === 'view') patch({ order: tree.order, multi: false })
      // 跨组移动只定位到新位置，不能把另一页面保存的排序带到当前页。
      if (action.type === 'order' || reordered) patch({ order: tree.order })
      if (reveal) {
        const index = new Map(tree.nodes.map(item => [item.id, item]))
        const expansion = { ...get().expansion }
        for (let id = index.get(reveal).parent; id; id = index.get(id).parent) expansion[id] = true
        patch({ reveal, expansion, multi: false })
      }
      return true
    }).catch(() => {
      if (!life.signal.aborted) {
        ctx.contextMenus.notify(t('saveFailed'))
        patch({ online: false, failed: true })
      }
      return false
    })
    tail = queued
    return queued
  }

  // 只在操作发起页联动。来自其他设备或断线重连的快照不能关闭本机标签。
  let tabs, closingTabs = false
  ctx.inject(['dshSessionTabs'], scope => scope.effect(() => {
    tabs = scope.dshSessionTabs
    const stop = tabs.onClose(ids => {
      // dsh-tab 在同一次关签调用中可能同步请求替补草稿。只标记本次调用，不延迟下一次用户操作。
      closingTabs = true
      queueMicrotask(() => { closingTabs = false })
      const group = get().tree?.nodes.find(node => node.id === 'sessions')
      if (!group?.shown) return
      const items = closedRecentSessions(group, ids, ctx.sessions.list.getSnapshot().byId,
        ctx.workspaces.list.getSnapshot().archivedSessionIds, sessionKey)
      if (items.length) void submit({ type: 'dismissSessions', items })
    })
    return () => { stop(); tabs = undefined }
  }))

  async function dismiss({ sessionId, ...recent }) {
    const saved = await submit({ type: 'dismiss', ...recent })
    if (saved && sessionId) tabs?.close(sessionId)
    return saved
  }

  // 当前页立即生效。保存沿用串行队列和失败提示，旧回执不得覆盖后续点击或搜索定位。
  function expand(id, expanded, save = true) {
    const { expansion, online } = get()
    if (expansion[id] === expanded) return
    patch({ expansion: { ...expansion, [id]: expanded } })
    if (save && online && !id.startsWith('recent-')) void submit({ type: 'expand', id, expanded })
  }

  function enter(order, workspaceKeys) {
    const { tree, online } = get()
    patch({ grouped: true, order: tree?.initialized ? tree.order : order })
    if (online) {
      void submit({ type: 'view', grouped: true, order, keys: tree.initialized ? undefined : workspaceKeys() })
    } else {
      pendingView = () => enter(order, workspaceKeys)
      connect()
    }
  }
  function leave(order) {
    pendingView = undefined
    patch({ grouped: false, multi: false, dialog: null })
    if (get().online) void submit({ type: 'view', grouped: false, order })
  }

  return { ...state, getView: () => view, patch, submit, dismiss, expand, connect, enter, leave, menus: ctx.contextMenus,
    get closingTabs() { return closingTabs } }
}
