import { changeGroups, groupDomain, InvalidChange } from './groups.js'

export const inject = ['storageDomain', 'webServer']

/** 修订号校验和写入必须在同一个串行队列内。只向有权读取整个目录的 Host 所有者提供共享树。 */
export function apply(ctx) {
  let domain
  let pending = Promise.resolve()
  const streams = new Set()
  const open = () => domain ??= ctx.storageDomain.open(groupDomain()).catch(error => {
    domain = undefined
    throw error
  })
  const frame = tree => 'data: ' + JSON.stringify(tree) + '\n\n'
  ctx.effect(() => async () => {
    for (const stream of streams) stream.end()
    await pending
    await (await domain)?.close()
  })

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/api/workspace-groups', auth: 'required',
    async handler(req, res, peer) {
      const send = (status, value) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
      res.setHeader('Cache-Control', 'no-store')
      if (peer?.principal.kind !== 'owner') return send(403)
      try {
        const store = (await open()).global
        if (req.method === 'GET') {
          if (req.headers.accept !== 'text/event-stream') return send(200, store.get())
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' })
          streams.add(res)
          res.once('close', () => streams.delete(res))
          res.write(frame(store.get()))
          return
        }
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
            const message = frame({ ...result.tree, change: action.type })
            for (const stream of streams) stream.write(message)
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
