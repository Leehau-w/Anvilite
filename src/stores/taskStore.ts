import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { Task, SubTask, TaskGroup } from '@/types/task'
import { getStoragePrefix } from './accountManager'
import { generateId } from '@/utils/id'
import { useGrowthEventStore } from './growthEventStore'
import { useCharacterStore } from './characterStore'
import { findCompletionEvent, restoreRemovedCompletionEvent } from '@/utils/completionEvent'
import { getTodayString, getTomorrowString, isSameLocalDate } from '@/utils/time'
import { migrateCategory } from '@/utils/area'
import {
  addNestedSubTask,
  toggleNested,
  removeNested,
  editNested,
  reorderNested,
  makeSubTask,
  buildSubTasksFromFlat,
  setSubTasksCompleted,
} from '@/utils/subTaskUtils'

const SUBTASK_MIGRATION_KEY = 'anvilite-subtask-migration-v3'

interface TaskStore {
  tasks: Task[]
  lastCategory: string
  completedViewMode: 'month' | 'area' | 'custom'
  customTaskGroups: TaskGroup[]

  addTask: (partial: Partial<Task> & { title: string }) => Task
  updateTask: (id: string, patch: Partial<Task>) => void
  deleteTask: (id: string) => void
  restoreTask: (id: string) => void
  permanentlyDeleteTask: (id: string) => void

  hideTask: (id: string) => void

  completeTask: (id: string) => Task | null
  undoComplete: (id: string) => void

  startTask: (id: string) => void
  pauseTask: (id: string) => void
  waitTask: (id: string, waitingOrder?: string[]) => boolean
  resumeWaitingTask: (id: string) => boolean

  // ── 子任务 ───────────────────────────────────────────────────
  addSubTask: (taskId: string, title: string, parentSubTaskId?: string) => void
  toggleSubTask: (taskId: string, subTaskId: string) => void
  removeSubTask: (taskId: string, subTaskId: string) => void
  editSubTask: (taskId: string, subTaskId: string, title: string) => void
  reorderSubTasks: (taskId: string, parentSubTaskId: string | null, newOrder: string[]) => void

  reorderTasks: (ids: string[]) => void

  setCompletedViewMode: (mode: 'month' | 'area' | 'custom') => void
  addCustomTaskGroup: (name: string) => TaskGroup
  renameCustomTaskGroup: (id: string, name: string) => void
  deleteCustomTaskGroup: (id: string) => void
  moveTaskToGroup: (taskId: string, groupId: string) => void
  removeTaskFromGroup: (taskId: string, groupId: string) => void

  getTasksByCategory: (category?: string) => Task[]
  getActiveTasks: () => Task[]
  getTodayStats: () => { completedCount: number; totalXP: number }

  // ── 计时器 ──────────────────────────────────────────────────
  startTimer: (taskId: string) => void
  pauseTimer: (taskId: string) => void
  stopTimer: (taskId: string) => void

  // ── 标签 ────────────────────────────────────────────────────
  addTag: (taskId: string, tag: string) => void
  removeTag: (taskId: string, tag: string) => void

  createTaskFromSOP: (params: {
    title: string
    category: string
    difficulty: 1 | 2 | 3 | 4 | 5
    priority: 'urgent' | 'high' | 'medium' | 'low'
    dueDate: string | null
    steps: import('@/types/sop').SOPStep[]
  }) => string
}

function mapStepToSubTask(step: import('@/types/sop').SOPStep, index: number): SubTask {
  const now = new Date().toISOString()
  return {
    id: generateId(),
    title: step.title,
    completed: false,
    sortOrder: index,
    subTasks: step.childSteps.map(mapStepToSubTask),
    createdAt: now,
  }
}

function makeDefaultTask(partial: Partial<Task> & { title: string }): Task {
  const now = new Date().toISOString()
  return {
    id: partial.id ?? generateId(),
    title: partial.title,
    ...(partial.mindMapSource ? { mindMapSource: { ...partial.mindMapSource } } : {}),
    category: partial.category ?? 'other',
    difficulty: partial.difficulty ?? 3,
    priority: partial.priority ?? 'medium',
    backgroundColor: partial.backgroundColor ?? null,
    dueDate: partial.dueDate !== undefined ? partial.dueDate : getTomorrowString(),
    dashboardVisibleAt: partial.dashboardVisibleAt ?? null,
    description: partial.description ?? '',
    status: 'todo',
    xpReward: 0,
    actualMinutes: 0,
    completedAt: null,
    deletedAt: null,
    isHidden: false,
    timerStartedAt: null,
    timerAccumulated: 0,
    tags: partial.tags ?? [],
    sortOrder: partial.sortOrder ?? Date.now(),
    subTasks: partial.subTasks ?? [],
    createdAt: now,
    updatedAt: now,
  }
}

export const useTaskStore = create<TaskStore>()(
  persist(
    (set, get) => ({
      tasks: [],
      lastCategory: 'other',
      completedViewMode: 'month',
      customTaskGroups: [],

      addTask: (partial) => {
        const task = makeDefaultTask(partial)
        set((s) => ({
          tasks: [task, ...s.tasks],
          lastCategory: task.category,
        }))
        return task
      },

      updateTask: (id, patch) => {
        const task = get().tasks.find(t => t.id === id)
        set((s) => ({
          tasks: s.tasks.map((t) =>
            t.id === id ? { ...t, ...patch, updatedAt: new Date().toISOString() } : t
          ),
        }))
        if (task?.status === 'done' && patch.actualMinutes !== undefined) {
          const event = findCompletionEvent(useGrowthEventStore.getState().events.filter(e => e.type === 'task_complete'), id, task.completionId)
          if (event) useGrowthEventStore.getState().updateEventDetails(event.id, { actualMinutes: patch.actualMinutes })
        }
      },

      deleteTask: (id) => {
        const task = get().tasks.find(t => t.id === id)
        if (!task || task.deletedAt) return
        const previousEvents = useGrowthEventStore.getState().events
        const event = findCompletionEvent(previousEvents.filter(e => e.type === 'task_complete'), id, task.completionId)
        const now = new Date().toISOString()
        try {
          set((s) => ({
            tasks: s.tasks.map((t) =>
              t.id === id ? { ...t, deletedAt: now, completionId: undefined, updatedAt: now } : t
            ),
          }))
          if (event) useGrowthEventStore.getState().removeEvent(event.id)
        } catch (error) {
          // The entity and its event are one operation; retain the receipt for a clean retry.
          try { set(state => ({ tasks: state.tasks.map(current =>
            current.id === id && current.deletedAt === now && current.completionId === undefined ? task : current) })) } catch { /* best-effort storage rollback */ }
          if (event) {
            const current = useGrowthEventStore.getState().events
            const restored = restoreRemovedCompletionEvent(current, previousEvents, event)
            if (restored !== current) {
              try { useGrowthEventStore.setState({ events: restored }) } catch { /* memory is restored even if storage remains full */ }
            }
          }
          throw error
        }
      },

      restoreTask: (id) => {
        set((s) => ({
          tasks: s.tasks.map((t) =>
            t.id === id && t.deletedAt ? {
              ...t, deletedAt: null, completionId: undefined,
              updatedAt: new Date().toISOString(),
            } : t
          ),
        }))
      },

      permanentlyDeleteTask: (id) => {
        set((s) => ({ tasks: s.tasks.filter((t) => t.id !== id) }))
      },

      hideTask: (id) => {
        set((s) => ({
          tasks: s.tasks.map((t) =>
            t.id === id ? { ...t, isHidden: true, updatedAt: new Date().toISOString() } : t
          ),
        }))
      },

      completeTask: (id) => {
        const task = get().tasks.find((t) => t.id === id)
        if (!task || task.deletedAt || task.status === 'done') return null

        const now = new Date().toISOString()

        // Auto-record timer into actualMinutes
        let taskActualMinutes = task.actualMinutes
        if (task.timerStartedAt || task.timerAccumulated > 0) {
          let totalSec = task.timerAccumulated
          if (task.timerStartedAt) {
            totalSec += Math.max(0, Math.floor((Date.now() - new Date(task.timerStartedAt).getTime()) / 1000))
          }
          taskActualMinutes += Math.round(totalSec / 60)
        }

        const updatedTask: Task = {
          ...task,
          status: 'done',
          completedAt: now,
          completionId: generateId(),
          completionReturnStatus: task.status === 'waiting' ? 'waiting' : undefined,
          xpReward: 0,
          updatedAt: now,
          actualMinutes: taskActualMinutes,
          timerStartedAt: null,
          timerAccumulated: 0,
          subTasks: setSubTasksCompleted(task.subTasks, true),
        }

        try {
          set((s) => ({
            tasks: s.tasks.map((t) => (t.id === id ? updatedTask : t)),
          }))

          useGrowthEventStore.getState().addEvent({
            type: 'task_complete', title: task.title,
            details: { entityId: id, completionId: updatedTask.completionId,
              actualMinutes: updatedTask.actualMinutes, categoryName: task.category },
            isMilestone: false,
          })
        } catch (error) {
          // Persist may update memory before a write throws. Restore both sides of this receipt.
          try { set(state => ({ tasks: state.tasks.map(current =>
            current.id === id && current.completionId === updatedTask.completionId ? task : current) })) } catch { /* best-effort storage rollback */ }
          const events = useGrowthEventStore.getState().events
          const kept = events.filter(event => !(event.type === 'task_complete' && event.details.entityId === id &&
            event.details.completionId === updatedTask.completionId))
          if (kept.length !== events.length) {
            try { useGrowthEventStore.setState({ events: kept }) } catch { /* memory is restored even if storage remains full */ }
          }
          throw error
        }
        // Activity bookkeeping must not invalidate an otherwise completed, recorded task.
        try { useCharacterStore.getState().recordActivity() } catch (error) { console.warn('[TaskStore] Unable to record activity:', error) }
        return updatedTask
      },

      undoComplete: (id) => {
        const task = get().tasks.find(t => t.id === id)
        if (!task || task.deletedAt || task.status !== 'done') return
        const previousEvents = useGrowthEventStore.getState().events
        const event = findCompletionEvent(previousEvents.filter(e => e.type === 'task_complete'), id, task.completionId)
        const returnStatus = task.completionReturnStatus === 'waiting' ? 'waiting' : 'todo'
        try {
          set((s) => ({
            tasks: s.tasks.map((t) =>
              t.id === id
                ? { ...t, status: returnStatus, completedAt: null, completionId: undefined, completionReturnStatus: undefined, timerStartedAt: null, updatedAt: new Date().toISOString() }
                : t
            ),
          }))
          if (event) useGrowthEventStore.getState().removeEvent(event.id)
        } catch (error) {
          // The entity and its event are one operation; retain the receipt for a clean retry.
          try { set(state => ({ tasks: state.tasks.map(current =>
            current.id === id && current.status === returnStatus && current.completedAt === null && current.completionId === undefined && current.completionReturnStatus === undefined ? task : current) })) } catch { /* best-effort storage rollback */ }
          if (event) {
            const current = useGrowthEventStore.getState().events
            const restored = restoreRemovedCompletionEvent(current, previousEvents, event)
            if (restored !== current) {
              try { useGrowthEventStore.setState({ events: restored }) } catch { /* memory is restored even if storage remains full */ }
            }
          }
          throw error
        }
      },

      startTask: (id) => {
        const task = get().tasks.find(t => t.id === id)
        if (!task || task.deletedAt || task.isHidden || !['todo', 'doing'].includes(task.status)) return
        const now = new Date().toISOString()
        set((s) => ({
          tasks: s.tasks.map((t) =>
            t.id === id
              ? { ...t, status: 'doing', updatedAt: now, timerStartedAt: t.timerStartedAt ?? now }
              : t
          ),
        }))
      },

      pauseTask: (id) => {
        const task = get().tasks.find((t) => t.id === id)
        if (!task || task.deletedAt || task.isHidden || !['todo', 'doing'].includes(task.status)) return
        // Accumulate elapsed time but don't settle into actualMinutes yet
        // (only completeTask settles the timer)
        let accumulated = task.timerAccumulated
        if (task.timerStartedAt) {
          accumulated += Math.max(0, Math.floor((Date.now() - new Date(task.timerStartedAt).getTime()) / 1000))
        }
        set((s) => ({
          tasks: s.tasks.map((t) =>
            t.id === id
              ? {
                  ...t,
                  status: 'todo',
                  updatedAt: new Date().toISOString(),
                  timerStartedAt: null,
                  timerAccumulated: accumulated,
                }
              : t
          ),
        }))
      },

      waitTask: (id, waitingOrder) => {
        const task = get().tasks.find(t => t.id === id)
        if (!task || task.deletedAt || task.isHidden || !['todo', 'doing'].includes(task.status)) return false
        const now = new Date().toISOString()
        const elapsed = task.timerStartedAt
          ? Math.max(0, Math.floor((Date.now() - new Date(task.timerStartedAt).getTime()) / 1000)) : 0
        const order = new Map(waitingOrder?.map((taskId, index) => [taskId, index]))
        set(s => ({ tasks: s.tasks.map(t => {
          if (t.id === id) return { ...t, status: 'waiting', timerStartedAt: null,
            timerAccumulated: (t.timerAccumulated ?? 0) + elapsed, updatedAt: now,
            sortOrder: order.get(id) ?? t.sortOrder }
          const index = order.get(t.id)
          return index !== undefined && t.status === 'waiting' && t.sortOrder !== index ? { ...t, sortOrder: index } : t
        }) }))
        return true
      },

      resumeWaitingTask: (id) => {
        const task = get().tasks.find(t => t.id === id)
        if (!task || task.deletedAt || task.isHidden || task.status !== 'waiting') return false
        set(s => ({ tasks: s.tasks.map(t => t.id === id ? {
          ...t, status: 'todo', timerStartedAt: null, updatedAt: new Date().toISOString(),
        } : t) }))
        return true
      },

      // ── 子任务 actions ─────────────────────────────────────────

      addSubTask: (taskId, title, parentSubTaskId) => {
        set((s) => ({
          tasks: s.tasks.map((t) => {
            if (t.id !== taskId) return t
            const newSub: SubTask = makeSubTask(title, t.subTasks.length)
            if (!parentSubTaskId) {
              return { ...t, subTasks: [...t.subTasks, newSub], updatedAt: new Date().toISOString() }
            }
            return {
              ...t,
              subTasks: addNestedSubTask(t.subTasks, parentSubTaskId, newSub),
              updatedAt: new Date().toISOString(),
            }
          }),
        }))
      },

      toggleSubTask: (taskId, subTaskId) => {
        set((s) => ({
          tasks: s.tasks.map((t) => {
            if (t.id !== taskId) return t
            return { ...t, subTasks: toggleNested(t.subTasks, subTaskId), updatedAt: new Date().toISOString() }
          }),
        }))
      },

      removeSubTask: (taskId, subTaskId) => {
        set((s) => ({
          tasks: s.tasks.map((t) => {
            if (t.id !== taskId) return t
            return { ...t, subTasks: removeNested(t.subTasks, subTaskId), updatedAt: new Date().toISOString() }
          }),
        }))
      },

      editSubTask: (taskId, subTaskId, title) => {
        set((s) => ({
          tasks: s.tasks.map((t) => {
            if (t.id !== taskId) return t
            return { ...t, subTasks: editNested(t.subTasks, subTaskId, title), updatedAt: new Date().toISOString() }
          }),
        }))
      },

      reorderSubTasks: (taskId, parentSubTaskId, newOrder) => {
        set((s) => ({
          tasks: s.tasks.map((t) => {
            if (t.id !== taskId) return t
            return {
              ...t,
              subTasks: reorderNested(t.subTasks, parentSubTaskId, newOrder),
              updatedAt: new Date().toISOString(),
            }
          }),
        }))
      },

      // ── 计时器 actions ────────────────────────────────────────

      startTimer: (taskId) => {
        const task = get().tasks.find(t => t.id === taskId)
        if (!task || task.deletedAt || task.isHidden || !['todo', 'doing'].includes(task.status)) return
        set((s) => ({
          tasks: s.tasks.map((t) =>
            t.id === taskId && !t.timerStartedAt
              ? { ...t, timerStartedAt: new Date().toISOString() }
              : t
          ),
        }))
      },

      pauseTimer: (taskId) => {
        const task = get().tasks.find((t) => t.id === taskId)
        if (!task || !task.timerStartedAt) return
        const elapsed = Math.floor((Date.now() - new Date(task.timerStartedAt).getTime()) / 1000)
        set((s) => ({
          tasks: s.tasks.map((t) =>
            t.id === taskId
              ? { ...t, timerAccumulated: t.timerAccumulated + Math.max(0, elapsed), timerStartedAt: null }
              : t
          ),
        }))
      },

      stopTimer: (taskId) => {
        const task = get().tasks.find((t) => t.id === taskId)
        if (!task) return
        let totalSeconds = task.timerAccumulated
        if (task.timerStartedAt) {
          totalSeconds += Math.max(0, Math.floor((Date.now() - new Date(task.timerStartedAt).getTime()) / 1000))
        }
        set((s) => ({
          tasks: s.tasks.map((t) =>
            t.id === taskId
              ? { ...t, actualMinutes: t.actualMinutes + Math.round(totalSeconds / 60), timerAccumulated: 0, timerStartedAt: null }
              : t
          ),
        }))
      },

      // ── 标签 actions ───────────────────────────────────────────

      addTag: (taskId, tag) => {
        const trimmed = tag.trim().slice(0, 20)
        if (!trimmed) return
        set((s) => ({
          tasks: s.tasks.map((t) => {
            if (t.id !== taskId) return t
            if (t.tags.includes(trimmed) || t.tags.length >= 5) return t
            return { ...t, tags: [...t.tags, trimmed], updatedAt: new Date().toISOString() }
          }),
        }))
      },

      removeTag: (taskId, tag) => {
        set((s) => ({
          tasks: s.tasks.map((t) =>
            t.id === taskId
              ? { ...t, tags: t.tags.filter((tg) => tg !== tag), updatedAt: new Date().toISOString() }
              : t
          ),
        }))
      },

      // ── 其余 actions ──────────────────────────────────────────

      reorderTasks: (ids) => {
        set((s) => {
          const taskMap = new Map(s.tasks.map((t) => [t.id, t]))
          const reordered = ids.map((id, idx) => {
            const t = taskMap.get(id)
            return t ? { ...t, sortOrder: idx } : null
          }).filter(Boolean) as Task[]

          const reorderedIds = new Set(ids)
          const rest = s.tasks.filter((t) => !reorderedIds.has(t.id))
          return { tasks: [...reordered, ...rest] }
        })
      },

      setCompletedViewMode: (mode) => {
        set({ completedViewMode: mode })
      },

      addCustomTaskGroup: (name) => {
        const group: TaskGroup = {
          id: generateId(),
          name,
          type: 'custom',
          taskIds: [],
          createdAt: new Date().toISOString(),
        }
        set((s) => ({ customTaskGroups: [...s.customTaskGroups, group] }))
        return group
      },

      renameCustomTaskGroup: (id, name) => {
        set((s) => ({
          customTaskGroups: s.customTaskGroups.map((g) =>
            g.id === id ? { ...g, name } : g
          ),
        }))
      },

      deleteCustomTaskGroup: (id) => {
        set((s) => ({ customTaskGroups: s.customTaskGroups.filter((g) => g.id !== id) }))
      },

      moveTaskToGroup: (taskId, groupId) => {
        set((s) => ({
          customTaskGroups: s.customTaskGroups.map((g) => {
            if (g.id === groupId) {
              return { ...g, taskIds: g.taskIds.includes(taskId) ? g.taskIds : [...g.taskIds, taskId] }
            }
            return { ...g, taskIds: g.taskIds.filter((id) => id !== taskId) }
          }),
        }))
      },

      removeTaskFromGroup: (taskId, groupId) => {
        set((s) => ({
          customTaskGroups: s.customTaskGroups.map((g) =>
            g.id === groupId ? { ...g, taskIds: g.taskIds.filter((id) => id !== taskId) } : g
          ),
        }))
      },

      createTaskFromSOP: ({ title, category, difficulty, priority, dueDate, steps }) => {
        const now = new Date().toISOString()
        const task: Task = {
          id: generateId(),
          title,
          category,
          difficulty,
          priority,
          dueDate,
          description: '',
          actualMinutes: 0,
          status: 'todo',
          xpReward: 0,
          completedAt: null,
          deletedAt: null,
          isHidden: false,
          timerStartedAt: null,
          timerAccumulated: 0,
          tags: [],
          sortOrder: get().tasks.length,
          createdAt: now,
          updatedAt: now,
          subTasks: steps.map((step, i) => mapStepToSubTask(step, i)),
        }
        set((s) => ({ tasks: [...s.tasks, task], lastCategory: category }))
        return task.id
      },

      getTasksByCategory: (category) => {
        const { tasks } = get()
        return tasks.filter((t) => {
          if (t.deletedAt) return false
          if (category && category !== '全部') return t.category === category
          return true
        })
      },

      getActiveTasks: () => {
        return get().tasks.filter((t) => !t.deletedAt && t.status !== 'done')
      },

      getTodayStats: () => {
        const today = getTodayString()
        const todayDone = get().tasks.filter(
          (t) => isSameLocalDate(t.completedAt, today)
        )
        return {
          completedCount: todayDone.length,
          totalXP: 0,
        }
      },
    }),
    {
      name: `${getStoragePrefix()}-tasks`,
      onRehydrateStorage: () => (state) => {
        if (!state) return

        // ── v0.3 迁移：平铺子任务 → 内嵌 subTasks ────────────────
        if (!localStorage.getItem(SUBTASK_MIGRATION_KEY)) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const allRaw = state.tasks as any[]
          const rootTasks = allRaw.filter((t) => !t.parentId)
          const childTasks = allRaw.filter((t) => t.parentId)

          const childrenMap = new Map<string, typeof childTasks>()
          childTasks.forEach((child) => {
            const pid = child.parentId as string
            const siblings = childrenMap.get(pid) ?? []
            siblings.push(child)
            childrenMap.set(pid, siblings)
          })

          state.tasks = rootTasks.map((root) => ({
            ...root,
            subTasks: root.subTasks ?? buildSubTasksFromFlat(childrenMap, root.id),
          })) as Task[]

          localStorage.setItem(SUBTASK_MIGRATION_KEY, new Date().toISOString())
        }

        // ── 兼容：每次载入补齐旧备份的子项、计时和标签字段 ────────
        state.tasks = state.tasks.map((t) => ({
          ...t,
          category: migrateCategory(t.category),
          actualMinutes: t.actualMinutes ?? 0,
          sortOrder: t.sortOrder ?? 0,
          subTasks: t.subTasks ?? [],
          timerStartedAt: t.timerStartedAt ?? null,
          timerAccumulated: t.timerAccumulated ?? 0,
          tags: t.tags ?? [],
        }))

        // ── v0.3.1 迁移：timer + tags 字段 ──────────────────────
        const TIMER_TAGS_MIGRATION = 'anvilite-migration-timer-tags-v031'
        if (!localStorage.getItem(TIMER_TAGS_MIGRATION)) {
          localStorage.setItem(TIMER_TAGS_MIGRATION, new Date().toISOString())
        }

        // ── 4 小时过期自动暂停（每次 rehydrate 执行）──────────
        const STALE_THRESHOLD = 4 * 60 * 60
        const nowMs = Date.now()
        let staleCount = 0
        state.tasks = state.tasks.map((t) => {
          if (!t.timerStartedAt) return t
          const elapsed = (nowMs - new Date(t.timerStartedAt).getTime()) / 1000
          if (elapsed > STALE_THRESHOLD) {
            staleCount++
            return { ...t, timerAccumulated: t.timerAccumulated + STALE_THRESHOLD, timerStartedAt: null }
          }
          return t
        })
        if (staleCount > 0) {
          sessionStorage.setItem('anvilite-stale-timers', String(staleCount))
        }

        state.lastCategory = migrateCategory(state.lastCategory)
        if (!state.completedViewMode) state.completedViewMode = 'month'
        if (!state.customTaskGroups) state.customTaskGroups = []
      },
    }
  )
)
