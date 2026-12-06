import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import type { Track } from '../data/types'

type Move = (id: string, beforeId: string | null) => void

/**
 * Drag and keyboard reordering for the two visible queue lists. The store moves a track
 * relative to a row instead of to a numeric index: the same instruction then works for both
 * the play order and the plain queue, even when shuffle keeps them in different orders.
 *
 * `enabled` is false while a queue filter is active: moving among the visible matches would
 * silently jump over hidden tracks, so the grip is disabled until the filter is cleared.
 */
export function useQueueReorder(
  upcoming: Track[],
  currentId: string | null,
  repeatAll: boolean,
  move: Move,
  enabled = true,
) {
  const [dragId, setDragId] = useState<string | null>(null)
  // Drop events can arrive before React has committed the drag start; the ref closes that gap.
  const dragRef = useRef<string | null>(null)
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  // One rAF loop only while the pointer is held in an edge zone. At rest this is completely idle.
  const scrollRef = useRef({ dir: 0, speed: 0, raf: 0, last: 0 })

  const stopScroll = () => {
    const state = scrollRef.current
    state.dir = 0
    if (state.raf) cancelAnimationFrame(state.raf)
    state.raf = 0
  }

  useEffect(() => stopScroll, [])

  const clear = () => {
    dragRef.current = null
    setDragId(null)
    setDrop(null)
    stopScroll()
  }

  const beforeId = (index: number, after: boolean) => {
    if (!after) return upcoming[index].id
    const next = upcoming[index + 1]
    if (next) return next.id
    // With repeat-all the list is a ring: the end of the visible run is right before the
    // current track in the underlying order.
    return repeatAll ? currentId : null
  }

  const step = (now: number) => {
    const state = scrollRef.current
    const node = listRef.current
    if (!state.dir || !dragRef.current || !node) {
      state.raf = 0
      return
    }
    const dt = Math.min(48, Math.max(0, now - state.last))
    state.last = now
    const before = node.scrollTop
    node.scrollTop = before + state.dir * state.speed * dt
    // Stop at the boundary instead of leaving a timer painting the same frame.
    if (node.scrollTop === before) {
      state.raf = 0
      return
    }
    state.raf = requestAnimationFrame(step)
  }

  const listProps = {
    ref: listRef,
    onDragOver: (event: DragEvent<HTMLDivElement>) => {
      // event.currentTarget is the scroll container; keeping it as a fallback makes the
      // first drag work even if the ref is still empty.
      const node = listRef.current ?? event.currentTarget
      if (!enabled || !dragRef.current || !node) return
      listRef.current = node
      if (node.scrollHeight <= node.clientHeight + 1) {
        scrollRef.current.dir = 0
        return
      }
      const box = node.getBoundingClientRect()
      // Keep a dead zone in the middle even when the panel is short; otherwise the two
      // edge strips overlap and every drag would start scrolling in one direction.
      const edge = Math.max(12, Math.min(58, box.height * 0.22, (box.height - 20) / 2))
      let dir = 0
      let depth = 0
      if (event.clientY < box.top + edge) {
        dir = -1
        depth = Math.min(1, (box.top + edge - event.clientY) / edge)
      } else if (event.clientY > box.bottom - edge) {
        dir = 1
        depth = Math.min(1, (event.clientY - (box.bottom - edge)) / edge)
      }
      const state = scrollRef.current
      state.dir = dir
      if (!dir) return
      state.speed = 0.35 + depth * 0.85
      if (!state.raf) {
        state.last = performance.now()
        state.raf = requestAnimationFrame(step)
      }
    },
    // A drag can leave the list without a drop; stop the loop instead of scrolling to the end.
    onDragLeave: (event: DragEvent<HTMLDivElement>) => {
      const next = event.relatedTarget as Node | null
      if (next && event.currentTarget.contains(next)) return
      stopScroll()
    },
  }

  const handleProps = (track: Track, index: number) => {
    if (!enabled) return { draggable: false, disabled: true }
    return {
      draggable: true,
      onDragStart: (event: DragEvent<HTMLElement>) => {
        dragRef.current = track.id
        setDragId(track.id)
        setDrop(null)
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', track.id)
      },
      onDragEnd: clear,
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
        event.preventDefault()
        event.stopPropagation()
        if (event.key === 'ArrowUp') {
          const previous = upcoming[index - 1]
          if (previous) move(track.id, previous.id)
          return
        }
        if (index >= upcoming.length - 1) return
        const afterNext = upcoming[index + 2]
        move(track.id, afterNext ? afterNext.id : repeatAll ? currentId : null)
      },
    }
  }

  const rowProps = (track: Track, index: number) => {
    if (!enabled) return {}
    return {
      onDragOver: (event: DragEvent<HTMLElement>) => {
        const id = dragRef.current
        if (!id || id === track.id) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        const box = event.currentTarget.getBoundingClientRect()
        const after = event.clientY > box.top + box.height / 2
        setDrop((previous) => (
          previous && previous.id === track.id && previous.after === after
            ? previous
            : { id: track.id, after }
        ))
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        const id = dragRef.current
        if (!id || id === track.id) {
          clear()
          return
        }
        event.preventDefault()
        const box = event.currentTarget.getBoundingClientRect()
        const after = event.clientY > box.top + box.height / 2
        move(id, beforeId(index, after))
        clear()
      },
    }
  }

  const rowClass = (id: string) => {
    if (!enabled) return ''
    if (dragId === id) return ' is-dragging'
    if (drop?.id !== id) return ''
    return drop.after ? ' is-drop-after' : ' is-drop-before'
  }

  return { handleProps, rowProps, rowClass, listProps }
}
