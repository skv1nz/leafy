import { useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import type { Track } from '../data/types'

type Move = (id: string, beforeId: string | null) => void

/**
 * Drag and keyboard reordering for the two visible queue lists. The store moves a track
 * relative to a row instead of to a numeric index: the same instruction then works for both
 * the play order and the plain queue, even when shuffle keeps them in different orders.
 */
export function useQueueReorder(
  upcoming: Track[],
  currentId: string | null,
  repeatAll: boolean,
  move: Move,
) {
  const [dragId, setDragId] = useState<string | null>(null)
  // Drop events can arrive before React has committed the drag start; the ref closes that gap.
  const dragRef = useRef<string | null>(null)
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null)

  const clear = () => {
    dragRef.current = null
    setDragId(null)
    setDrop(null)
  }

  const beforeId = (index: number, after: boolean) => {
    if (!after) return upcoming[index].id
    const next = upcoming[index + 1]
    if (next) return next.id
    // With repeat-all the list is a ring: the end of the visible run is right before the
    // current track in the underlying order.
    return repeatAll ? currentId : null
  }

  const handleProps = (track: Track, index: number) => ({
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
  })

  const rowProps = (track: Track, index: number) => ({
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
  })

  const rowClass = (id: string) => {
    if (dragId === id) return ' is-dragging'
    if (drop?.id !== id) return ''
    return drop.after ? ' is-drop-after' : ' is-drop-before'
  }

  return { handleProps, rowProps, rowClass }
}
