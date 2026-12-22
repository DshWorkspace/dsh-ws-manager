/** DSH 没有统一的轮次开始时间。只为本轮仍在运行的主会话保留首次看到的活动时间。 */
export function runningTimes(list, statuses, previous) {
  const times = new Map()
  for (const id of list.ids) {
    const row = list.byId[id]
    if (!row || row.origin === 'side' || row.origin === 'subagent') continue
    if (!(statuses.get(id)?.running ?? row.running)) continue
    const time = previous?.get(id) ?? row.updatedAt
    if (Number.isFinite(time) && time > 0) times.set(id, time)
  }
  return times
}

/** 每次渲染只读取上一次已提交的 ID 顺序。新建分区直接用当前顺序，旧分区保留仍在场的行。 */
export function sidebarOrder({ sections: previous, blank } = {}, running, replacement) {
  const sections = new Map()
  const order = { sections, pending: false, keep, running }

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
