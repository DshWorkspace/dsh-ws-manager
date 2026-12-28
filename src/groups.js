import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { fixedPin } from './order.js'

const id = z.string().min(1)
const parent = id.nullable()
const order = z.enum(['updated', 'manual'])
const title = z.string().trim().min(1)
const placement = { parent, title: title.optional() }
const smart = z.enum(['projects', 'sessions'])
const member = { key: id, activity: z.number() }
const node = z.object({
  id, parent, created: z.number(), pinned: z.boolean(), expanded: z.boolean().optional(),
  kind: z.enum(['workspace', 'copy', 'group', 'smart']),
  title: title.optional(), key: id.optional(), aliases: z.array(id).optional(),
  touched: z.boolean().optional(), pinChanged: z.boolean().optional(), archived: z.boolean().optional(),
  shown: z.boolean().optional(), since: z.number().optional(), removed: z.record(id, z.number()).optional(),
})
const schema = z.object({
  revision: z.number().int(), nodes: z.array(node), grouped: z.boolean(), order,
  initialized: z.boolean(), looseExpanded: z.boolean().optional(),
})

const command = z.discriminatedUnion('type', [
  z.object({ type: z.literal('sync'), rows: z.array(z.object({ key: id, aliases: z.array(id), pinned: z.boolean() })) }),
  z.object({ type: z.literal('view'), grouped: z.boolean(), order, keys: z.array(id).optional() }),
  z.object({ type: z.literal('order'), order }),
  z.object({ type: z.literal('expand'), id: z.string(), expanded: z.boolean() }),
  z.object({ type: z.literal('smart'), id: smart, shown: z.boolean() }),
  z.object({ type: z.literal('startRecent'), id: smart }),
  z.object({ type: z.literal('dismiss'), id: smart, ...member }),
  z.object({ type: z.literal('dismissSessions'), items: z.array(z.object(member)).min(1) }),
  z.object({ type: z.literal('pin'), id, pinned: z.boolean() }),
  z.object({ type: z.literal('archive'), ids: z.array(id).min(1), archived: z.boolean() }),
  z.object({ type: z.literal('create'), parent, title }),
  z.object({ type: z.literal('rename'), id, title }),
  z.object({ type: z.literal('delete'), id }),
  z.object({ type: z.literal('copy'), id, ...placement }),
  z.object({ type: z.literal('move'), ids: z.array(id).min(1), ...placement,
    drag: z.boolean().optional(), anchor: id.optional(), after: z.boolean().optional(),
    workspacePinsFirst: z.boolean().optional(), visibleMove: z.boolean().optional() }),
])

function entry(kind, parent, created, fields) {
  return { id: randomUUID(), kind, parent, created, pinned: false, ...fields }
}

/** 每次打开都从领域读取已提交的数据。数组中同父级节点的相对顺序就是手动顺序。 */
export function groupDomain() {
  const initial = { revision: 0, grouped: false, initialized: false, order: 'updated',
    nodes: ['projects', 'sessions'].map(id => entry('smart', null, Date.now(), { id, shown: false, removed: {} })) }
  return { name: 'workspace_groups', version: 1, tables: {}, global: { schema, initial } }
}

export class InvalidChange extends Error {}

function requireValid(ok) {
  if (!ok) throw new InvalidChange()
}

// 目录核对可以晚于第一次整理。只归并来源明确给出的别名，不因当前页缺少某个工作区而删除它。
function reconcile(tree, rows, now) {
  const projects = tree.nodes.find(item => item.id === 'projects')
  const canonical = new Set(rows.map(row => row.key))
  const originals = new Map()
  const register = item => {
    originals.set(item.key, item)
    for (const alias of item.aliases) originals.set(alias, item)
  }
  for (const item of tree.nodes) if (item.kind === 'workspace') register(item)
  for (const row of rows) {
    const keys = [row.key, ...row.aliases.filter(key => !canonical.has(key))]
    const matches = [...new Set(keys.map(key => originals.get(key)).filter(Boolean))]
    if (!matches.length) {
      const item = entry('workspace', null, now, { key: row.key, aliases: keys.slice(1), pinned: row.pinned })
      tree.nodes.push(item)
      register(item)
      continue
    }
    const existing = matches[0]
    // 旧页面可能还只认识别名，不能反向把已核对的身份改回去。
    const key = existing.aliases.includes(row.key) ? existing.key : row.key
    const names = new Set(keys)
    for (const item of matches) {
      names.add(item.key)
      for (const alias of item.aliases) names.add(alias)
    }
    if (matches.length === 1 && existing.key === key && names.size === existing.aliases.length + 1) continue
    const [primary, ...others] = matches.sort((a, b) => Number(!!b.touched) - Number(!!a.touched)
      || Number(b.key === key) - Number(a.key === key) || a.created - b.created)
    for (const item of tree.nodes) {
      if (item.kind === 'copy' && names.has(item.key)) item.key = key
    }
    for (const item of others) {
      // 工作区身份归并后只在原行记录归档。保留位置的副本仍有自己独立的置顶。
      if (item.archived) primary.archived = true
      delete item.archived
      if (item.touched) {
        item.kind = 'copy'
        item.key = key
        delete item.aliases
      } else {
        if (!primary.pinChanged && item.pinned) primary.pinned = true
        tree.nodes.splice(tree.nodes.indexOf(item), 1)
      }
    }
    for (const alias of names) {
      if (alias === key || !Object.hasOwn(projects.removed, alias)) continue
      projects.removed[key] = Math.max(projects.removed[key] ?? 0, projects.removed[alias])
      delete projects.removed[alias]
    }
    primary.key = key
    primary.aliases = [...names].filter(alias => alias !== key)
    register(primary)
  }
  if (!tree.initialized) tree.nodes.sort((a, b) => Number(a.kind === 'smart') - Number(b.kind === 'smart'))
}

/** 在独立快照上校验并执行整条命令，任何一个目标无效都不会提交部分变更。 */
export function changeGroups(previous, input, now = Date.now()) {
  const parsed = command.safeParse(input)
  requireValid(parsed.success)
  const op = parsed.data
  const tree = structuredClone(previous)
  const nodes = tree.nodes
  const index = new Map(nodes.map(item => [item.id, item]))
  const lookup = id => {
    const item = index.get(id)
    requireValid(item)
    return item
  }
  const group = id => {
    const item = lookup(id)
    requireValid(item.kind === 'group')
    return item
  }
  let reveal, reordered
  const destination = () => {
    if (op.parent !== null) group(op.parent)
    if (op.title === undefined) return op.parent
    const created = entry('group', op.parent, now, { title: op.title })
    nodes.push(created)
    index.set(created.id, created)
    return created.id
  }
  switch (op.type) {
    case 'sync':
      reconcile(tree, op.rows, now)
      break
    case 'view':
      if (op.grouped && !tree.initialized) {
        // 原生页面在首次归组前可能已经调整过手动顺序，使用进入视图时的来源清单。
        const ranks = new Map(op.keys?.map((key, rank) => [key, rank]))
        const rank = node => node.kind === 'smart' ? Infinity : ranks.get(node.key) ?? ranks.size
        nodes.sort((a, b) => rank(a) - rank(b))
        tree.order = op.order
        tree.initialized = true
      }
      tree.grouped = op.grouped
      break
    case 'order':
      tree.order = op.order
      break
    case 'expand':
      if (op.id === '') tree.looseExpanded = op.expanded
      else lookup(op.id).expanded = op.expanded
      break
    case 'startRecent':
    case 'smart': {
      const item = lookup(op.id)
      // 独立分区只需共享起点和移除记录，不能改变原布局和标签联动。
      if (op.type === 'smart') item.shown = op.shown
      if (op.type === 'startRecent' || op.shown) item.since ??= now
      break
    }
    case 'dismiss':
    case 'dismissSessions': {
      const item = lookup(op.type === 'dismiss' ? op.id : 'sessions')
      requireValid(op.type === 'dismiss' ? item.since !== undefined : item.shown)
      // 一次批量关闭共用同一修订和 Host 时间，逐项保留已知的最新活动界限。
      for (const { key, activity } of op.type === 'dismiss' ? [op] : op.items) {
        item.removed[key] = Math.max(now, activity, item.removed[key] ?? 0)
      }
      break
    }
    case 'archive':
      for (const id of op.ids) {
        const item = lookup(id)
        requireValid(item.kind === 'workspace')
        if (op.archived) item.archived = true
        else delete item.archived
      }
      break
    case 'pin': {
      const item = lookup(op.id)
      item.pinned = op.pinned
      if (item.kind === 'workspace') {
        item.pinChanged = true
        item.touched = true
      }
      break
    }
    case 'create':
      reveal = destination()
      break
    case 'rename':
      group(op.id).title = op.title
      break
    case 'copy': {
      const source = lookup(op.id)
      requireValid(source.kind === 'workspace' || source.kind === 'copy')
      const item = entry('copy', destination(), now, { key: source.key })
      nodes.push(item)
      reveal = item.id
      break
    }
    case 'delete': {
      const item = lookup(op.id)
      requireValid(item.kind === 'group' || item.kind === 'copy')
      const children = nodes.filter(child => child.parent === item.id)
      tree.nodes = nodes.filter(child => child.parent !== item.id)
      for (const child of children) child.parent = item.parent
      tree.nodes.splice(tree.nodes.indexOf(item), 1, ...children)
      break
    }
    case 'move': {
      const destinationId = destination()
      const ids = new Set(op.ids)
      requireValid(ids.size === op.ids.length)
      for (let parent = destinationId; parent !== null; parent = group(parent).parent) requireValid(!ids.has(parent))
      if (ids.size > 1) requireValid(op.ids.every(id => ['workspace', 'copy'].includes(lookup(id).kind)))
      const moving = op.ids.map(lookup).filter(item => op.drag || item.parent !== destinationId)
      if (!moving.length) break
      // 锚点使用持久节点 ID。被筛掉或暂时离线的兄弟不参与重排。
      const selected = new Set(moving)
      const remaining = nodes.filter(item => !selected.has(item))
      let at = remaining.length
      if (op.anchor) {
        const anchor = lookup(op.anchor)
        requireValid(op.drag && !ids.has(op.anchor) && anchor.parent === destinationId)
        at = remaining.indexOf(anchor) + Number(!!op.after)
      }
      remaining.splice(at, 0, ...moving)
      // 只要有一项换组，整批都只保存落点，不改变排序偏好。
      if (op.drag && moving.every(item => item.parent === destinationId)) {
        const siblings = rows => rows.filter(item => item.parent === destinationId)
        const before = siblings(nodes)
        const unchanged = siblings(remaining).every((item, i) => item === before[i])
        if (!(op.visibleMove ?? !unchanged)) break
        // 置顶区始终沿用手动顺序，调整它不切换普通区的排序方式。
        if (moving.some(item => !fixedPin(item, op.workspacePinsFirst))) {
          tree.order = 'manual'
          reordered = true
        }
        if (unchanged) break
      }
      for (const item of moving) {
        item.parent = destinationId
        if (item.kind === 'workspace') item.touched = true
      }
      tree.nodes = remaining
      reveal = moving[0].id
      break
    }
  }
  if (JSON.stringify(tree) === JSON.stringify(previous)) return { tree: previous, reordered }
  tree.revision++
  return { tree, reveal, reordered }
}
