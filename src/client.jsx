import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { FLAT_SESSION_ORDER_KEY } from '@deepseek-ai/dsh-client-ui-workspace/src/client/stores.ts'
import { archiveActions, dismissAction, GroupDialog, registerGroupMenus, treeActions } from './group-menu.jsx'
import { groupSubscription } from './group-subscription.js'
import { restoreOnUse } from './workspace-archive.js'
import { workspacePreferences } from './preferences.js'
import { DraftMark, draftMarkId, draftSlot } from './recent-drafts.jsx'
import { withWorkspaceOrder } from './sidebar.jsx'
import { setCollapsed } from './section-options.jsx'
import { withWorkspacePicker } from './workspace-picker.jsx'

const sidebar = 'sidebar.workspaces'
const picker = 'conversation.hero.workspace'
const locale = 'dsh-ws-manager'
const workspaceMenu = 'workspace-order.pin'
const labels = {
  zh: { sessionOrder: '会话排序', workspaceOrder: '工作区排序', pin: '置顶工作区', unpin: '取消置顶工作区',
    layout: '侧栏布局', showSections: '显示分区', separate: '分区布局', pinned: '置顶', allSessions: '全部会话', workspaces: '工作区',
    sectionOptions: '{name}选项', insideOrder: '工作区内的会话排序', both: '两者', pinTypes: '置顶内容', chats: '会话',
    pinPriority: '置顶优先', auto: '自动', always: '始终开启', never: '始终关闭',
    moveSection: '移动「{name}」分区', emptyPins: '还没有置顶项', noSessions: '暂无会话',
    pinProject: '置顶当前项目', unpinProject: '取消置顶当前项目',
    moveProject: '移动当前项目到分组', copyProject: '创建当前项目副本到',
    archive: '归档工作区', unarchive: '取消归档工作区', archived: '工作区已归档',
    workspaceFilter: '筛选工作区', activeWorkspaces: '未归档', archivedWorkspaces: '仅已归档', allWorkspaces: '全部',
    noArchivedWorkspaces: '暂无已归档的工作区',
    noActiveWorkspaces: '暂无未归档的工作区，可搜索已归档工作区',
    orderUpdates: '有更新', applyOrder: '按最新活动重新排序',
    groups: '按分组', groupOptions: '分组选项', projects: '最近项目', sessions: '最近会话',
    draft: '草稿', attachment: '附件',
    create: '新建分组…', deleteGroup: '删除分组', rename: '重命名分组', name: '分组名称', cancel: '取消', confirm: '确定',
    promote: '只删除分组，里面的项目和子分组将移到上一级。', root: '根层', child: '新建子分组…',
    move: '移动到分组', copyTo: '创建副本到', deleteCopy: '删除副本', copy: '副本', pinGroup: '置顶分组', unpinGroup: '取消置顶分组',
    hideProject: '从最近项目移除', hideSession: '从最近会话移除', selected: '已选 {count} 项', actions: '分组操作',
    conflict: '分组已在其他页面更新，请重新操作。', saveFailed: '无法保存分组，请重试。', retry: '重试',
    unavailable: '暂时无法连接共享分组', loading: '正在加载分组…', empty: '空分组', dropRoot: '移到根层',
    emptyProjects: '这里会显示之后有新活动的项目', emptySessions: '这里会显示之后有新活动的会话',
  },
  en: { sessionOrder: 'Session order', workspaceOrder: 'Workspace order', pin: 'Pin workspace', unpin: 'Unpin workspace',
    layout: 'Sidebar layout', showSections: 'Show sections', separate: 'Sections', pinned: 'Pinned', allSessions: 'All sessions', workspaces: 'Workspaces',
    sectionOptions: '{name} options', insideOrder: 'Sessions in workspaces', both: 'Both', pinTypes: 'Pinned items', chats: 'Sessions',
    pinPriority: 'Pinned first', auto: 'Auto', always: 'Always', never: 'Never',
    moveSection: 'Move {name} section', emptyPins: 'No pinned items yet', noSessions: 'No sessions',
    pinProject: 'Pin current project', unpinProject: 'Unpin current project',
    moveProject: 'Move current project to group', copyProject: 'Create copy of current project in',
    archive: 'Archive workspace', unarchive: 'Unarchive workspace', archived: 'Archived workspace',
    workspaceFilter: 'Filter workspaces', activeWorkspaces: 'Active workspaces', archivedWorkspaces: 'Archived workspaces only', allWorkspaces: 'All workspaces',
    noArchivedWorkspaces: 'No archived workspaces yet',
    noActiveWorkspaces: 'No active workspaces. Search to find archived workspaces.',
    orderUpdates: 'Updates', applyOrder: 'Apply latest order',
    groups: 'By group', groupOptions: 'Group options', projects: 'Recent projects', sessions: 'Recent sessions',
    draft: 'Draft', attachment: 'Attachment',
    create: 'New group…', deleteGroup: 'Delete group', rename: 'Rename group', name: 'Group name', cancel: 'Cancel', confirm: 'Confirm',
    promote: 'Delete only this group. Its contents will move up one level.', root: 'Top level', child: 'New subgroup…',
    move: 'Move to group', copyTo: 'Create copy in', deleteCopy: 'Delete copy', copy: 'Copy', pinGroup: 'Pin group', unpinGroup: 'Unpin group',
    hideProject: 'Remove from recent projects', hideSession: 'Remove from recent sessions', selected: '{count} selected', actions: 'Group actions',
    conflict: 'Groups changed elsewhere. Please try again.', saveFailed: 'Could not save groups. Please try again.', retry: 'Retry',
    unavailable: 'Shared groups unavailable', loading: 'Loading groups…', empty: 'Empty group', dropRoot: 'Move to top level',
    emptyProjects: 'Projects with new activity will appear here', emptySessions: 'Sessions with new activity will appear here',
  },
}

export const inject = ['configForms', 'slots', 'locale', 'contextMenus', 'workspaces', 'sessions', 'remote']

/** 搜索菜单沿用原有操作。定位仅展开目录，原行滚动和高亮交给搜索插件。 */
function registerSearch(ctx, t, preferences) {
  function describe(key, current, ...aliases) {
    return { currentLabel: t(current), terms: [labels.zh[key], labels.en[key], labels.zh[current], labels.en[current], ...aliases] }
  }
  ctx.inject(['searchEverywhere'], scope => scope.effect(() => scope.searchEverywhere.register({
    id: locale,
    prepareWorkspaceReveal(workspaceId) {
      const { layout, groups } = preferences
      const config = layout.getSnapshot()
      if (config.enabled) {
        if (config.hidden.includes('workspaces')) return 'hidden'
        if (config.collapsed.includes('workspaces')) setCollapsed(layout, 'workspaces', false)
      }
      if (groups.getSnapshot().grouped) {
        groups.expandPath(preferences.original(workspaceId)?.id)
        return 'grouped'
      }
      if (config.enabled) return 'workspace'
    },
    menus: { workspace: {
      [workspaceMenu + '/pin']: item => item.icon.key === 'workspace.unpin'
        ? describe('unpin', 'unpinProject', '取消置顶项目', 'unpin project')
        : describe('pin', 'pinProject', '置顶项目', 'pin project'),
      [workspaceMenu + '/move']: () => describe('move', 'moveProject', '移动分组'),
      [workspaceMenu + '/copy']: () => describe('copyTo', 'copyProject', '创建副本', '复制到分组', 'copy to group'),
    } },
  })))
}

// DSH 在置顶成功后还会把会话写到两个手动列表的开头。分区内仅让原生单列表保留该写入，
// 目录靠分页前的置顶分段展示，切回混排后才能找回用户拖好的位置。
function preserveManualOrder(view, { layout, form, save }) {
  const { actions } = view
  const original = actions.pinSessionOrder
  const { setOrderBy, setSessionOrder } = actions
  // 原生 setOrderBy 会清空手动排列。同步其他终端的模式时只改显示方式。
  function sync() {
    const orderBy = form.getSnapshot().value?.sessionOrder
    if (orderBy && orderBy !== view.getSnapshot().orderBy) view.store.update(state => { state.orderBy = orderBy })
  }
  const stop = form.subscribe(sync)
  sync()
  function pick(orderBy, initial) {
    if (orderBy === 'manual' && !Object.keys(view.getSnapshot().sessionOrderByAccount).length) {
      view.store.update(state => { state.sessionOrderByAccount = initial })
    }
    void save({ sessionOrder: orderBy })
  }
  function move(...args) {
    const wasManual = view.getSnapshot().orderBy === 'manual'
    setSessionOrder(...args)
    if (!wasManual) void save({ sessionOrder: 'manual' }).then(sync)
  }
  actions.setOrderBy = pick
  actions.setSessionOrder = move
  let active = true
  function pinSessionOrder(id, accounts, source) {
    if (!active || !layout.getSnapshot().enabled || view.getSnapshot().orderBy !== 'manual') {
      return original(id, accounts, source)
    }
    const rowState = { ...source.rowState, pinnedSessionIds: source.rowState.pinnedSessionIds.filter(key => key !== id) }
    return original(id, accounts.filter(key => key === FLAT_SESSION_ORDER_KEY), { ...source, rowState })
  }
  actions.pinSessionOrder = pinSessionOrder
  return () => {
    active = false
    stop()
    if (actions.setOrderBy === pick) actions.setOrderBy = setOrderBy
    if (actions.setSessionOrder === move) actions.setSessionOrder = setSessionOrder
    if (actions.pinSessionOrder === pinSessionOrder) actions.pinSessionOrder = original
  }
}

/** 为浏览器侧栏及工作区菜单共享同一份偏好，不写入会话置顶或工作区登记表。 */
export async function apply(ctx) {
  await ctx.remote.$mount(groupSubscription)
  ctx.effect(() => ctx.locale.register(locale, labels))
  const t = ctx.locale.bind(locale)
  const preferences = workspacePreferences(ctx, t)
  const { toggle, groups } = preferences
  restoreOnUse(ctx, preferences)
  registerGroupMenus(ctx, groups, t)
  ctx.slots.inject(draftSlot, () => ctx.slots.register({
    name: draftSlot, id: draftMarkId, locale, inject: () => ({ sessions: ctx.sessions }),
  }, DraftMark))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: locale, locale, inject: () => ({ groups }),
  }, GroupDialog))
  ctx.effect(() => ctx.contextMenus.register({
    id: workspaceMenu, target: 'workspace', order: 50,
    observe: () => [preferences, groups, ctx.locale],
    resolve({ workspaceId, treeNode, recent, selection }) {
      const id = treeNode ?? preferences.original(workspaceId)?.id
      const archive = id ? archiveActions(groups, selection ?? [id], t) : []
      if (recent) return [dismissAction(groups, recent, t), ...archive]
      // 没有指定树中位置的入口只操作原行，不借用侧栏多选。
      if (treeNode || groups.getSnapshot().grouped) return [...treeActions(groups, id, t, selection), ...archive]
      const pinned = preferences.getSnapshot().pinned.includes(workspaceId)
      return [{ id: 'pin', label: t(pinned ? 'unpin' : 'pin'), icon: { key: pinned ? 'workspace.unpin' : 'workspace.pin' },
        run: () => toggle(workspaceId) }, ...archive]
    },
  }))
  registerSearch(ctx, t, preferences)
  // 两个原生入口独立注册。选择器只读侧栏的视图实例，侧栏收起时也能取得分组方式。
  const expansion = createSnapshotStore({})
  const entryOf = name => ctx.slots.entries(name).find(item => item.locale === 'workspace')
  const groupBy = () => entryOf(sidebar)?.store?.create().getSnapshot().groupBy
  for (const slot of [sidebar, picker]) ctx.effect(() => {
    const enabled = createSnapshotStore(true)
    let current, restore
    function sync() {
      const entry = entryOf(slot)
      if (entry === current) return
      restore?.()
      current = entry
      restore = undefined
      const Native = entry?.component
      if (!Native) return
      const Ordered = slot === sidebar
        ? withWorkspaceOrder(Native, preferences, enabled, toggle, t, ctx.sessions)
        : withWorkspacePicker(Native, preferences, enabled, expansion, groupBy, t)
      const restoreOrder = slot === sidebar ? preserveManualOrder(entry.store.create(), preferences) : undefined
      entry.component = Ordered
      restore = () => {
        restoreOrder?.()
        if (entry.component === Ordered) entry.component = Native
      }
    }
    const stop = ctx.slots.subscribe(slot, sync)
    sync()
    return () => {
      stop()
      // 其他插件可能在更外层保留着旧组件。停用时通知已挂载的视图恢复原生行为。
      enabled.set(false)
      restore?.()
    }
  })
}
