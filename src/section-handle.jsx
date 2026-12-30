import { Button, IconDragDotsFillRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { useLayoutEffect, useRef } from 'react'
import { mergeVisibleOrder } from './section-order.js'

// 只移动可见分区。始终用释放时的完整顺序填回可见位置，避免改写隐藏分区。
function move(layout, visible, from, to, handle) {
  if (from === to || to < 0 || to >= visible.length) return
  const next = [...visible]
  next.splice(to, 0, ...next.splice(from, 1))
  void layout.save({ sections: mergeVisibleOrder(layout.getSnapshot().sections, next) })
  requestAnimationFrame(() => handle.scrollIntoView({ block: 'nearest' }))
}

/** 手柄独占指针，拖过工作区和会话时不触发树内拖放。移动期间只画落点，松开才保存。 */
export function SectionHandle({ id, visible, layout, label }) {
  const from = visible.indexOf(id)
  const cancel = useRef()
  // Host 开关或筛选可能在拖动中改变可见分区。内容更新则不影响本次拖动。
  const order = visible.join('/')
  useLayoutEffect(() => () => cancel.current?.(), [order])
  function start(event) {
    if (event.button !== 0 || !event.isPrimary) return
    const handle = event.currentTarget
    const area = handle.closest('[data-sidebar-list-area]')
    const viewport = area.closest('[data-sidebar-scrollport]')
    const headings = [...area.querySelectorAll('.wo-section-heading')]
    const source = headings[from]
    const { pointerId, clientY: startY } = event
    const life = new AbortController()
    const options = { signal: life.signal }
    let target = from
    let frame
    let pointer
    function mark(index) {
      if (target === index) return
      delete headings[target].dataset.dropTarget
      target = index
      if (index !== from) headings[index].dataset.dropTarget = index < from ? 'before' : 'after'
    }
    function update() {
      const { clientY: y, clientX: x } = pointer
      const rect = area.getBoundingClientRect()
      if (x < rect.left || x > rect.right) return mark(from)
      // 以吸顶后的标题为准，越过相邻标题的中心就能换位，无需拖过整棵展开的目录。
      let index = from
      for (const [i, heading] of headings.entries()) {
        const { top, height } = heading.getBoundingClientRect()
        const center = top + height / 2
        if (i < from && y <= center) index = Math.min(index, i)
        if (i > from && y >= center) index = i
      }
      mark(index)
      // 导航尚未卷走时，列表的底边在可视区域之外。指针拖动不触发原生 dragover 滚动。
      const bottom = Math.min(rect.bottom, viewport.getBoundingClientRect().bottom)
      const delta = y < rect.top + 24 ? -10 : y > bottom - 24 ? 10 : 0
      if (delta && (delta < 0 ? area.scrollTop > 0 : area.scrollTop + area.clientHeight < area.scrollHeight)) {
        area.scrollTop += delta
        frame = requestAnimationFrame(update)
      }
    }
    function stop() {
      life.abort()
      cancelAnimationFrame(frame)
      mark(from)
      delete source.dataset.dragging
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId)
      cancel.current = undefined
    }
    cancel.current = stop
    handle.setPointerCapture(pointerId)
    handle.addEventListener('pointermove', e => {
      if (e.pointerId !== pointerId || (!pointer && Math.abs(e.clientY - startY) < 4)) return
      pointer = e
      source.dataset.dragging = ''
      cancelAnimationFrame(frame)
      update()
    }, options)
    handle.addEventListener('pointerup', e => {
      if (e.pointerId !== pointerId) return
      const to = target
      stop()
      move(layout, visible, from, to, handle)
    }, options)
    handle.addEventListener('lostpointercapture', stop, options)
    window.addEventListener('blur', stop, options)
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); stop() }
    }, { ...options, capture: true })
  }
  return <Tooltip label={label} side="bottom" delayMs={500} portal>
    <Button size="sm" className="wo-section-grip" aria-label={label} aria-keyshortcuts="ArrowUp ArrowDown"
      icon={<IconDragDotsFillRegular size={16}/>} onPointerDown={start}
      onKeyDown={event => {
        if (cancel.current || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
        event.preventDefault()
        move(layout, visible, from, from + (event.key === 'ArrowUp' ? -1 : 1), event.currentTarget)
      }}/>
  </Tooltip>
}
