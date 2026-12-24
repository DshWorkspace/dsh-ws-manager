import { readConversationDraft } from '@deepseek-ai/dsh-client-ui-conversation/src/client/stores.ts'
import { useEffect, useLayoutEffect, useMemo, useReducer, useSyncExternalStore } from 'react'

const editedPrefix = 'dsh.workspace-order.draft-edited.'

function lastEdit(id) {
  try { return Number(localStorage.getItem(editedPrefix + id)) || undefined } catch { return undefined }
}

// 只跟踪当前输入框的内容变化。初始快照包含恢复的草稿，打开、光标移动和发送状态变化都不计时。
function watchDraft(id, input) {
  let previous = input.getSnapshot()
  return input.subscribe(() => {
    const next = input.getSnapshot()
    if (previous.draftRev === next.draftRev && previous.attachmentIds === next.attachmentIds) return
    previous = next
    try {
      if (next.draft.trim() || next.attachmentIds.length) localStorage.setItem(editedPrefix + id, String(Date.now()))
      else localStorage.removeItem(editedPrefix + id)
    } catch { /* 与 DSH 草稿一样，存储不可用时不影响输入。 */ }
  })
}

// 只读 DSH 已保留的输入框。切走后通常只剩持久化文字，带附件的输入框由 DSH 自行保留。
function draftInput(sessions, id) {
  const scope = sessions.scope(id)
  const input = scope?.get('conversation')?.input.for(scope).state
  if (input) return input
  const saved = { draft: readConversationDraft(id).text, attachmentIds: [] }
  return { getSnapshot: () => saved, subscribe: () => () => {} }
}

/** 当前草稿始终排第一，打字只更新标题和时间。切换或其他标签页更新保存内容时再核对成员。 */
export function useRecentDrafts(sessions, list, current, enabled) {
  const [revision, refresh] = useReducer(n => n + 1, 0)
  const drafts = useMemo(() => {
    const rows = new Map()
    if (!enabled) return rows
    for (const id of list.ids) {
      if (!list.byId[id]?.blank) continue
      const input = draftInput(sessions, id)
      const { draft, attachmentIds } = input.getSnapshot()
      if (id === current || draft.trim() || attachmentIds.length) {
        rows.set(id, { input, rank: id === current ? Infinity : lastEdit(id) })
      }
    }
    return rows
  }, [sessions, list, current, enabled, revision])
  const active = drafts.get(current)?.input
  useLayoutEffect(() => {
    if (active) return watchDraft(current, active)
  }, [current, active])
  useEffect(() => {
    if (!enabled) return
    const prefix = 'dsh.conversation.'
    function changed({ key }) {
      if (key === null) return refresh()
      const field = key.startsWith(prefix) ? prefix : editedPrefix
      if (key.startsWith(field) && list.byId[key.slice(field.length)]?.blank) refresh()
    }
    window.addEventListener('storage', changed)
    return () => window.removeEventListener('storage', changed)
  }, [enabled, list])
  return drafts
}

/** 仅在最近分区派生成员和分页时让切走的草稿作为普通行通过，渲染前恢复草稿的原生操作限制。 */
export function recentSessionList(list, ids, current) {
  let byId = list.byId
  for (const id of ids) {
    const row = byId[id]
    if (id === current || !row.blank) continue
    if (byId === list.byId) byId = { ...byId }
    byId[id] = { ...row, blank: false }
  }
  return { ...list, ids, byId }
}

export function DraftTitle({ input, t, empty }) {
  const { draft, attachmentIds } = useSyncExternalStore(input.subscribe, input.getSnapshot)
  const first = draft.trim().split(/[\r\n]/, 1)[0].trimEnd()
  if (!first && !attachmentIds.length) return empty
  return t('draft') + ' · ' + (first || t('attachment'))
}
