import { IconArchiveOutlineRegular, IconPinFillRegular, IconPinOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

/** 菜单插槽位于新建按钮之前。把图钉挂在同一操作区末尾，让排列和 Tab 顺序都跟随原生按钮。 */
export function WorkspacePin({ pinned, label, toggle, archiveLabel }) {
  const marker = useRef(null)
  const [seat, setSeat] = useState(null)
  // 取消置顶会移动整行。React 恢复焦点前 DOM 会短暂失焦，此时图钉仍须可聚焦。
  const [focused, setFocused] = useState(false)

  useLayoutEffect(() => {
    const actions = marker.current.parentElement
    const button = actions.querySelector(':scope > button') ?? actions.querySelector('button')
    if (!button) return
    // 归档标记属于标题，操作区收起时仍可见。
    const archive = archiveLabel && actions.ownerDocument.createElement('span')
    if (archive) {
      archive.className = actions.parentElement.firstElementChild.classList[0]
      actions.before(archive)
    }
    setSeat({ actions, archive, buttonClass: button.className })
    return () => { if (archive) archive.remove() }
  }, [!!archiveLabel])

  return <>
    <span hidden ref={marker} />
    {seat?.archive && archiveLabel && createPortal(<ArchiveMark label={archiveLabel}/>, seat.archive)}
    {seat && createPortal(
      <Tooltip label={label} side="bottom" align="end" delayMs={500} portal>
        <button type="button" data-wo-pin={focused ? 'focused' : ''} className={seat.buttonClass} aria-pressed={pinned} aria-label={label}
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          onMouseDown={event => event.preventDefault()}
          onClick={event => { event.stopPropagation(); toggle() }}>
          {pinned ? <IconPinFillRegular size={14} /> : <IconPinOutlineRegular size={14} />}
        </button>
      </Tooltip>, seat.actions)}
  </>
}

export function ArchiveMark({ label }) {
  return <span role="img" title={label} aria-label={label} style={{ display: 'inline-flex', color: 'var(--dsw-alias-label-tertiary)' }}>
    <IconArchiveOutlineRegular size={14}/>
  </span>
}

/** 没有工作区标题的会话列表在行尾标明所属工作区已归档。 */
export function sessionArchiveSlot({ renderSlot, archivedSessions }, t) {
  if (!archivedSessions?.size) return renderSlot
  return (name, owner, options) => {
    const slot = renderSlot(name, owner, options)
    if (name !== 'sidebar.session.row.trailing' || options?.only || !archivedSessions.has(owner.sessionId)) return slot
    return <><ArchiveMark label={t('archived')}/>{slot}</>
  }
}
