/** 只筛选最终列表。原生浏览器仍持有完整目录，避免清除隐藏项目的折叠和手动顺序。 */
export function filterWorkspaces(props, { archived, archivedSessions }, filter) {
  if (!archived.size && filter !== 'only') return props
  const only = filter === 'only'
  const common = { animationResetKey: props.animationResetKey + '/workspaces-' + filter, archivedSessions }
  if (filter === 'show') return { ...props, ...common }
  const visible = id => archivedSessions.has(id) === only
  // 原生搜索会请求定位一次。隐藏的命中仍正常打开，但不能触发未分组展开或留下待定位请求。
  if (props.revealSessionId && !visible(props.revealSessionId)) common.revealSessionId = undefined
  if (props.sessionIds) {
    const sessionIds = props.sessionIds.filter(visible)
    return { ...props, ...common, sessionIds,
      setSessionOrder(account, order) {
        // 单列表拖动只重新排列可见成员，隐藏的会话留在原来的槽位。
        let next = 0
        props.setSessionOrder(account, props.sessionIds.map(id => visible(id) ? order[next++] : id))
      } }
  }
  // 仅删工作区行会让原生树把其中的会话重新列为未分组。同步裁剪成员清单，保留摘要供主视图读取。
  return { ...props, ...common,
    workspaces: props.workspaces.filter(row => archived.has(row.workspaceId) === only),
    list: { ...props.list, ids: props.list.ids.filter(visible) },
    ungroupedSessionIds: only ? [] : props.ungroupedSessionIds }
}

/** 搜索和主动使用都按当前页工作区 ID 找到共享原行，不改会话状态。 */
export function restoreWorkspace(preferences, id) {
  const item = preferences.original(id)
  if (item?.archived) void preferences.groups.submit({ type: 'archive', ids: [item.id], archived: false })
}

/** DSH 的启动恢复和打开历史不经过 openWorkspace。仅观察显式打开草稿和编辑器的发送回执。 */
export function restoreOnUse(ctx, preferences) {
  // 来源插件也会包裹这两个方法。卸载后即使外层仍持有本方法，也只透传原调用。
  function observe(service, name, wrap) {
    ctx.inject([service], scope => scope.effect(() => {
      const target = scope[service]
      const previous = Object.getOwnPropertyDescriptor(target, name)
      const original = target[name]
      let active = true
      const method = wrap(original, id => { if (active) restoreWorkspace(preferences, id) })
      Object.defineProperty(target, name, { configurable: true, writable: true, value: method })
      return () => {
        active = false
        if (Object.getOwnPropertyDescriptor(target, name)?.value !== method) return
        if (previous) Object.defineProperty(target, name, previous)
        else Reflect.deleteProperty(target, name)
      }
    }))
  }
  observe('uiWorkspace', 'openWorkspace', (open, resume) => function (id, prepare, options) {
    if (preferences.groups.closingTabs || !preferences.original(id)?.archived) return open.call(this, id, prepare, options)
    return open.call(this, id, sessionId => {
      // 草稿复用也算新建。导航取消或原来的草稿准备失败时不恢复。
      prepare?.(sessionId)
      resume(id)
    }, options)
  })
  observe('conversation', 'sendSession', (send, resume) => async function (session, ...args) {
    // 发送过程中可能切走，首发还可能换成正式的会话 ID。以提交时的归属为准。
    const { archivedSessions } = preferences.getSnapshot()
    if (!archivedSessions.has(session.sessionId)) return send.call(this, session, ...args)
    const row = ctx.workspaces.list.getSnapshot().items.find(item => item.sessionIds.includes(session.sessionId))
    const result = await send.call(this, session, ...args)
    if (row && result.kind === 'success') resume(row.workspaceId)
    return result
  })
}
