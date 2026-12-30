import z from '@deepseek-ai/schemastery'
import { changeGroups, groupDomain, InvalidChange } from './groups.js'
import { groupSubscription } from './group-subscription.js'

const sections = ['pinned', 'allSessions', 'workspaces', 'projects', 'sessions']
const order = () => z.union(['updated', 'manual']).default('updated').volatile()
const priority = () => z.union(['auto', 'always', 'never']).default('auto').volatile()

// 这里只保存显示规则。具体目录、会话 ID 和分组成员仍由原来的数据源管理。
export const Config = z.object({
  workspaceOrder: order(), groupOrder: order(), sessionOrder: order(), allOrder: order(),
  separate: z.boolean().default(false).volatile(),
  sections: z.array(z.union(sections)).default(sections).volatile(),
  hidden: z.array(z.union(sections)).default([]).volatile(),
  localRecent: z.boolean().default(false).volatile(),
  pins: z.union(['both', 'workspaces', 'chats']).default('both').volatile(),
  workspacesFirst: priority(), insideFirst: priority(), allSessionsFirst: priority(),
})

export const inject = ['storageDomain', 'webServer', 'loader', 'typert']

/** 修订号校验和写入必须在同一个串行队列内。只向有权读取整个目录的 Host 所有者提供共享树。 */
export async function apply(ctx) {
  const { TypertRemoteService, RemoteError } = await ctx.loader.import('@deepseek-ai/dsh-typert-protocol')
  let domain
  let pending = Promise.resolve()
  const life = new AbortController()
  const listeners = new Set()
  const open = () => domain ??= ctx.storageDomain.open(groupDomain()).catch(error => {
    domain = undefined
    throw error
  })
  ctx.effect(() => async () => {
    life.abort()
    await pending
    await (await domain)?.close()
  })

  class WorkspaceGroups extends TypertRemoteService {
    constructor() { super(ctx, 'workspaceGroups') }

    async *watch(signal) {
      if (this.ctx.invocation.peer.principal.kind !== 'owner') {
        throw new RemoteError('remote-access/denied', '只有 Host 所有者可以订阅工作区分组。', {
          action: 'workspaceGroups/watch', reason: 'owner-required',
        })
      }
      const lifetime = AbortSignal.any([signal, life.signal])
      const store = (await open()).global
      if (lifetime.aborted) return
      // 读取首帧与挂接监听之间不让出执行权。Gateway 忙时只保留最新完整快照。
      let latest = store.get()
      let wake = Promise.withResolvers()
      const notify = snapshot => { latest = snapshot; wake.resolve() }
      const stop = () => wake.resolve()
      listeners.add(notify)
      lifetime.addEventListener('abort', stop, { once: true })
      try {
        while (!lifetime.aborted) {
          yield latest
          await wake.promise
          wake = Promise.withResolvers()
        }
      } finally {
        listeners.delete(notify)
        lifetime.removeEventListener('abort', stop)
      }
    }
  }
  new WorkspaceGroups()
  ctx.typert.register({
    package: groupSubscription.package, face: 'host', schemas: [], invocations: groupSubscription.descriptors,
    model: { services: [], events: [], objects: [] },
  })

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/api/workspace-groups', auth: 'required',
    async handler(req, res, peer) {
      const send = (status, value) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
      res.setHeader('Cache-Control', 'no-store')
      if (peer?.principal.kind !== 'owner') return send(403)
      try {
        const store = (await open()).global
        if (req.method === 'GET') return send(200, store.get())
        if (req.method !== 'POST') return send(405)
        if (req.headers['content-type'] !== 'application/json') return send(415)
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        const { revision, action } = JSON.parse(Buffer.concat(chunks).toString()) ?? {}
        const update = pending.then(async () => {
          const previous = store.get()
          if (revision !== previous.revision) return send(409, { tree: previous })
          const result = changeGroups(previous, action)
          if (result.tree !== previous) {
            await store.set(result.tree)
            const snapshot = { ...result.tree, change: action.type }
            for (const notify of listeners) notify(snapshot)
          }
          send(200, result)
        })
        pending = update.catch(() => {})
        await update
      } catch (error) {
        if (error instanceof SyntaxError || error instanceof InvalidChange) return send(400)
        ctx.logger.warn('workspace-groups: %s', error)
        send(503)
      }
    },
  }))
}
