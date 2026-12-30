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
  const remote = ctx.get('remote.workspaceGroups')

  function receive(tree, change, fromStream = false) {
    const { tree: current, online } = get()
    if (current && current.revision > tree.revision) return
    // 断线前提交的 HTTP 回执仍可推进修订号，只有订阅快照能恢复在线状态。
    const restored = fromStream && !online
    if (!current) {
      const expansion = Object.fromEntries(tree.nodes.filter(item => item.expanded !== undefined)
        .map(item => [item.id, item.expanded]))
      if (tree.looseExpanded !== undefined) expansion[''] = tree.looseExpanded
      patch({ tree, grouped: tree.grouped, order: tree.order, expansion, online: true, failed: false })
    } else if (tree.revision !== current.revision || restored) {
      // 跳过修订或断线重连时，完整快照可能还包含结构编辑。
      const preferenceOnly = online && change === 'expand' && tree.revision === current.revision + 1
      patch(restored ? { tree, online: true, failed: false } : { tree }, !preferenceOnly)
    }
  }
  function disconnected() {
    patch({ online: false, failed: true })
  }

  // Gateway 负责等待物理连接恢复。手动重试只重启本页的逻辑流，首帧补齐断线期间的修改。
  async function connect() {
    if (life.signal.aborted) return
    if (source && !source.signal.aborted) return source.restart()
    source = ctx.remote.$stream({
      name: 'Workspace groups',
      open: signal => remote.watch(signal),
      ended: () => Object.assign(new Error('分组订阅已结束。'), { code: 'gateway/carrier-lost' }),
      carrierFailed: disconnected,
    })
    try {
      for await (const item of source) {
        if (item.signal.aborted) continue
        const { change, ...tree } = item.value
        const enterView = pendingView
        pendingView = undefined
        receive(tree, change, true)
        item.accept()
        enterView?.()
      }
    } catch (error) {
      if (life.signal.aborted) return
      disconnected()
      ctx.logger.warn('workspace-groups: %s', error)
    }
  }
  ctx.effect(() => {
    void connect()
    return () => { life.abort(); return source.dispose() }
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
        disconnected()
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
    const linked = sessionId && get().tree?.nodes.find(node => node.id === 'sessions')?.shown
    const saved = await submit({ type: 'dismiss', ...recent })
    if (saved && linked) tabs?.close(sessionId)
    return saved
  }

  // 当前页立即生效。保存沿用串行队列和失败提示，旧回执不得覆盖后续点击或搜索定位。
  function expand(id, expanded, save = true) {
    const { expansion, online } = get()
    if (expansion[id] === expanded) return
    patch({ expansion: { ...expansion, [id]: expanded } })
    if (save && online && !id.startsWith('recent-')) void submit({ type: 'expand', id, expanded })
  }

  // 搜索定位只展开本页的原行和沿途分组，不写回用户手动保存的折叠偏好。
  function expandPath(id, index) {
    const { expansion, tree } = get()
    if (!id) return
    index ??= new Map(tree.nodes.map(node => [node.id, node]))
    const next = { ...expansion }
    for (let key = id; key; key = index.get(key)?.parent) next[key] = true
    if (Object.keys(next).some(key => next[key] !== expansion[key])) patch({ expansion: next })
  }

  function enter(order, workspaceKeys) {
    const { tree, online } = get()
    patch({ grouped: true, order: tree?.initialized ? tree.order : order })
    if (online) {
      void submit({ type: 'view', grouped: true, order, keys: tree.initialized ? undefined : workspaceKeys() })
    } else {
      pendingView = () => enter(order, workspaceKeys)
      void connect()
    }
  }
  function leave(order) {
    pendingView = undefined
    patch({ grouped: false, multi: false, dialog: null })
    if (get().online) void submit({ type: 'view', grouped: false, order })
  }

  return { ...state, getView: () => view, patch, submit, dismiss, expand, expandPath, connect, enter, leave, menus: ctx.contextMenus,
    get closingTabs() { return closingTabs } }
}
