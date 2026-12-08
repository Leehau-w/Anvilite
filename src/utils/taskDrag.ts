import type { DragEvent } from 'react'
import type { Task } from '@/types/task'

export const TASK_DRAG_MIME = 'application/x-anvilite-task'
type TaskDragEvent = Pick<DragEvent<HTMLElement>, 'dataTransfer'>
let active: { taskId: string; token: string } | null = null

/** Keep task identity in this document; external text or copied task IDs cannot move a task. */
export function beginTaskDrag(event: TaskDragEvent, taskId: string): void {
  endTaskDrag()
  const token = crypto.randomUUID()
  event.dataTransfer.setData(TASK_DRAG_MIME, token)
  event.dataTransfer.effectAllowed = 'move'
  active = { taskId, token }
  window.addEventListener?.('dragend', endTaskDrag)
  window.addEventListener?.('blur', endTaskDrag)
}

export function endTaskDrag(): void {
  active = null
  window.removeEventListener?.('dragend', endTaskDrag)
  window.removeEventListener?.('blur', endTaskDrag)
}

// During dragover browsers expose formats but intentionally hide their contents.
export function isTaskDrag(event: TaskDragEvent): boolean {
  return active !== null && Array.from(event.dataTransfer.types).includes(TASK_DRAG_MIME)
}

export function takeDraggedTask(event: TaskDragEvent): string | null {
  if (!isTaskDrag(event) || event.dataTransfer.getData(TASK_DRAG_MIME) !== active!.token) return null
  const taskId = active!.taskId
  endTaskDrag()
  return taskId
}

export function taskDropOrder(
  event: Pick<DragEvent<HTMLElement>, 'clientY' | 'target' | 'currentTarget'>,
  tasks: ReadonlyArray<{ id: string }>,
  id: string,
): string[] | null {
  const row = (event.target as Element).closest<HTMLElement>('[data-sort-task-id]')
  const targetId = row && event.currentTarget.contains(row) ? row.dataset.sortTaskId : undefined
  if (targetId === id) return null
  const ids = tasks.map(task => task.id).filter(taskId => taskId !== id)
  const index = targetId ? ids.indexOf(targetId) : -1
  const bounds = row?.getBoundingClientRect()
  const after = bounds && event.clientY >= bounds.top + bounds.height / 2
  ids.splice(index < 0 ? ids.length : index + (after ? 1 : 0), 0, id)
  return ids
}

export function taskTitleDrag(task: Task) {
  if (task.deletedAt || task.isHidden || task.status === 'done') return {}
  return {
    draggable: true,
    onPointerDown: (event: React.PointerEvent) => event.stopPropagation(),
    onDragStart: (event: DragEvent<HTMLElement>) => { event.stopPropagation(); beginTaskDrag(event, task.id) },
    onDragEnd: (event: DragEvent<HTMLElement>) => { event.stopPropagation(); endTaskDrag() },
  }
}

export const WAITING_POINTER_EVENT = 'anvilite-waiting-pointer'
export type TaskDropLocation = Pick<DragEvent<HTMLElement>, 'clientY' | 'target' | 'currentTarget'>
export type WaitingPointerDetail = { id: string; location?: TaskDropLocation; commit: boolean }

export function taskPointerHit(event: MouseEvent | TouchEvent | PointerEvent): { target: Element; clientY: number } | null {
  const point = 'changedTouches' in event ? event.changedTouches[0] : event
  if (!point || event.type.endsWith('cancel')) return null
  const target = document.elementFromPoint(point.clientX, point.clientY)
  return target ? { target, clientY: point.clientY } : null
}

export function signalWaitingPointer(id: string, hit: ReturnType<typeof taskPointerHit>, commit = false) {
  const zone = hit?.target.closest<HTMLElement>('[data-task-drop-target="waiting"]')
  const location = hit && zone ? { ...hit, currentTarget: zone } : undefined
  window.dispatchEvent(new CustomEvent<WaitingPointerDetail>(WAITING_POINTER_EVENT, { detail: { id, location, commit } }))
}
