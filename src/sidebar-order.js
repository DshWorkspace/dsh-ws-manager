/** 与 DSH 行状态一致。运行标记和新消息可能分批到达，不能用状态变化时的旧时间排序。 */
export function runningSessions(list, statuses) {
  const running = new Set()
  for (const id of list.ids) {
    const row = list.byId[id]
    if (!row || row.origin === 'side' || row.origin === 'subagent') continue
    if (statuses.get(id)?.running ?? row.running) running.add(id)
  }
  return running
}

/** 每次渲染只读取上一次已提交的 ID 顺序。新建分区直接用当前顺序，旧分区保留仍在场的行。 */
export function sidebarOrder({ sections: previous, blank, runs: priorRuns } = {}, running, replacement) {
  const sections = new Map()
  const runs = new Map()
  const order = { sections, runs, pending: false, keep, sessions, running }

  // 先按最新时间划段。只有上次和本次都在同一段里的行互相保序，新进入这一段的行占用最新位置。
  function sessions(key, rows, id, owners) {
    if (!(running?.size > 1)) return keep(key, rows, id)
    const prior = priorRuns?.get(key)
    const ranks = new Map()
    const identify = id ?? (value => value)
    let ranked = rows
    for (let start = 0; start < rows.length;) {
      if (!running.has(identify(rows[start]))) { start++; continue }
      let end = start + 1
      while (end < rows.length && running.has(identify(rows[end]))) end++
      if (end - start > 1) {
        let block = rows.slice(start, end)
        if (prior) {
          const rank = row => prior.get(identify(row))
          const slots = Map.groupBy(block.keys(), i => rank(block[i])?.start)
          for (const [from, indices] of slots) {
            if (from === undefined || indices.length < 2) continue
            const held = indices.map(i => block[i]).sort((a, b) => rank(a).index - rank(b).index)
            indices.forEach((slot, i) => { block[slot] = held[i] })
          }
        }
        // 仅最近会话提供工作区归属。无归属的会话各自独立。
        if (owners) block = [...Map.groupBy(block, row => owners.get(identify(row)) ?? identify(row)).values()].flat()
        if (ranked === rows) ranked = rows.slice()
        block.forEach((row, index) => {
          ranked[start + index] = row
          ranks.set(identify(row), { start, index })
        })
      }
      start = end
    }
    if (ranks.size) runs.set(key, ranks)
    return keep(key, ranked, id)
  }

  function keep(key, rows, id, fixed = 0) {
    const ids = id ? rows.map(id) : rows
    const prior = previous?.get(key)
    // 置顶、取消或手动调整置顶顺序属于明确操作，应立即显示新位置。
    sections.set(key, { ids, fixed })
    if (!prior || prior.fixed !== fixed || ids.length < 2) return rows
    // 正式 ID 可能已随目录更新追加到末尾。让它占用草稿原位，避免分页把当前会话藏起来。
    const before = blank && replacement && (key === 'recent' || key.startsWith('sessions:')) && prior.ids.includes(blank)
      ? prior.ids.filter(value => value !== replacement).map(value => value === blank ? replacement : value)
      : prior.ids
    for (let i = 0; i < fixed; i++) if (ids[i] !== before[i]) return rows
    if (!before.length || ids.every((value, i) => value === before[i])) return rows
    const remaining = new Map(rows.map((row, i) => [ids[i], row]))
    const held = []
    for (const value of before) {
      if (!remaining.has(value)) continue
      held.push(remaining.get(value))
      remaining.delete(value)
    }
    for (const row of remaining.values()) held.push(row)
    if (held.every((row, i) => row === rows[i])) return rows
    order.pending = true
    sections.set(key, { ids: id ? held.map(id) : held, fixed })
    return held
  }
  return order
}
