import { IconArchiveOutlineRegular, IconPinFillRegular, IconPinOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

/** 原生工作区操作区只在悬停时显示。图钉与它同级，置顶后也可直接操作。 */
export function WorkspacePin({ pinned, label, toggle, archiveLabel }) {
  const marker = useRef(null)
  const [seat, setSeat] = useState(null)

  useLayoutEffect(() => {
    const actions = marker.current.parentElement
    const row = actions.parentElement
    const button = actions.querySelector(':scope > button') ?? actions.querySelector('button')
    if (!button) return
    const holder = row.ownerDocument.createElement('span')
    // 操作区显隐时只向标题一侧伸缩，图钉始终留在行末。
    actions.after(holder)
    // 沿用同行操作区与按钮的样式，CSS Modules 的类名由实际加载的 DSH 决定。
    const slotClass = row.firstElementChild.classList[0]
    const archive = archiveLabel && row.ownerDocument.createElement('span')
    if (archive) {
      archive.className = slotClass
      actions.before(archive)
    }
    setSeat({ holder, archive, row, actions, buttonClass: button.className, slotClass })
    return () => { holder.remove(); if (archive) archive.remove() }
  }, [!!archiveLabel])

  useLayoutEffect(() => {
    if (!seat) return
    const { holder, row, actions, slotClass } = seat
    // 原生工作区行可聚焦。按 Tab 离开它之前要让下一个图钉也可聚焦。
    function refresh(event) {
      if (event?.type === 'focusout' && row.contains(event.relatedTarget)) return
      const focus = event?.type === 'focusout' ? event.relatedTarget : row.ownerDocument.activeElement
      const keyboard = row.contains(focus) && (event?.key === 'Tab' || focus.matches(':focus-visible'))
      holder.className = pinned || keyboard ? slotClass : actions.className
    }
    refresh()
    row.addEventListener('focusin', refresh)
    row.addEventListener('focusout', refresh)
    row.addEventListener('keydown', refresh)
    return () => {
      row.removeEventListener('focusin', refresh)
      row.removeEventListener('focusout', refresh)
      row.removeEventListener('keydown', refresh)
    }
  }, [seat, pinned])

  return <>
    <span hidden ref={marker} />
    {seat?.archive && archiveLabel && createPortal(<ArchiveMark label={archiveLabel}/>, seat.archive)}
    {seat && createPortal(
      <Tooltip label={label} side="bottom" align="end" delayMs={500} portal>
        <button type="button" className={seat.buttonClass} aria-pressed={pinned} aria-label={label}
          onMouseDown={event => event.preventDefault()}
          onClick={event => { event.stopPropagation(); toggle() }}>
          {pinned ? <IconPinFillRegular size={14} /> : <IconPinOutlineRegular size={14} />}
        </button>
      </Tooltip>, seat.holder)}
  </>
}

export function ArchiveMark({ label }) {
  return <span role="img" title={label} aria-label={label} style={{ display: 'inline-flex', color: 'var(--dsw-alias-label-tertiary)' }}>
    <IconArchiveOutlineRegular size={14}/>
  </span>
}
