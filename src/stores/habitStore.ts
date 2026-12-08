import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { Habit, SubHabit, HabitGroup, HabitAction } from '@/types/habit'
import { canUndoHabitAction, habitCycleKey, refreshHabitCycle, closedHabitDate } from '@/utils/habitCycle'
import { findCompletionEvent, restoreRemovedCompletionEvent } from '@/utils/completionEvent'
import { getStoragePrefix, isAccountBindingCurrent } from './accountManager'
import { generateId } from '@/utils/id'
import { migrateCategory } from '@/utils/area'
import { getTodayString, isSameLocalDate } from '@/utils/time'
import { isHabitDueToday, calculateNewStreak, calculateToleranceUpdate } from '@/engines/habitEngine'
import { useCharacterStore } from './characterStore'
import { useGrowthEventStore } from './growthEventStore'
import {
  addNestedSubHabit,
  toggleNestedHabit,
  removeNestedHabit,
  editNestedHabit,
  makeSubHabit,
  setSubHabitsCompleted,
  reorderNestedHabits,
} from '@/utils/subTaskUtils'

const SUBHABIT_MIGRATION_KEY = 'anvilite-subhabit-migration-v3'

interface HabitStore {
  habits: Habit[]
  completedHabitViewMode: 'area' | 'custom'
  customHabitGroups: HabitGroup[]
  addHabit: (partial: Omit<Habit, 'id' | 'status' | 'isHidden' | 'deletedAt' | 'timerStartedAt' | 'timerAccumulated' | 'actualMinutes' | 'consecutiveCount' | 'totalCompletions' | 'toleranceCharges' | 'toleranceNextAt' | 'weeklyCompletionCount' | 'lastCompletedAt' | 'lastDueAt' | 'currentCycleCount' | 'subHabits' | 'sortOrder' | 'createdAt' | 'updatedAt'>) => void
  updateHabit: (id: string, patch: Partial<Habit>) => void
  recordCompletionMinutes: (habit: Habit, minutes: number) => boolean
  deleteHabit: (id: string) => void
  restoreHabit: (id: string) => void
  permanentlyDeleteHabit: (id: string) => void
  pauseHabit: (id: string) => void
  resumeHabit: (id: string) => void
  archiveHabit: (id: string) => void
  masterHabit: (id: string) => void
  hideHabit: (id: string) => void
  unhideHabit: (id: string) => void
  startHabitTimer: (id: string) => void
  pauseHabitTimer: (id: string) => void

  completeHabit: (id: string) => { xp: number; ore: number; newStreak: number; partial: boolean } | null
  undoComplete: (id: string, actionId?: string) => boolean
  skipHabit: (id: string) => { newStreak: number } | null
  missHabit: (id: string) => { usedTolerance: boolean; newStreak: number } | null

  // ── 子习惯 ──────────────────────────────────────────────────
  addSubHabit: (habitId: string, title: string, parentSubHabitId?: string) => void
  toggleSubHabit: (habitId: string, subHabitId: string) => void
  removeSubHabit: (habitId: string, subHabitId: string) => void
  editSubHabit: (habitId: string, subHabitId: string, title: string) => void
  reorderSubHabits: (habitId: string, parentId: string | null, ids: string[]) => void

  reorderHabits: (ids: string[]) => void
  resetDailyHabits: () => void
  getTodayHabits: () => Habit[]
  getHabitsByCategory: (category: string) => Habit[]
  getTodayStats: () => { completed: number; totalXP: number }

  setCompletedHabitViewMode: (mode: 'area' | 'custom') => void
  addCustomHabitGroup: (name: string) => HabitGroup
  renameCustomHabitGroup: (id: string, name: string) => void
  deleteCustomHabitGroup: (id: string) => void
  moveHabitToGroup: (habitId: string, groupId: string) => void
  removeHabitFromGroup: (habitId: string, groupId: string) => void
}

function actionSnapshot(habit: Habit, kind: HabitAction['kind'], xp: number): HabitAction {
  const { consecutiveCount, totalCompletions, toleranceCharges, toleranceNextAt,
    weeklyCompletionCount, currentCycleCount, lastCompletedAt, lastDueAt, subHabits, actualMinutes } = habit
  return {
    id: generateId(), kind, xp, at: new Date().toISOString(),
    before: { consecutiveCount, totalCompletions, toleranceCharges, toleranceNextAt,
      weeklyCompletionCount, currentCycleCount, lastCompletedAt, lastDueAt, subHabits, actualMinutes },
  }
}

// Undo only the completion flags on surviving IDs. Content, ordering, additions,
// and removals made after completion belong to the user's later edits.
function restoreSubHabitCompletion(current: SubHabit[], before: SubHabit[]): SubHabit[] {
  const flags = new Map<string, boolean>()
  const collect = (items: SubHabit[]) => items.forEach(item => {
    flags.set(item.id, item.completed)
    collect(item.subHabits)
  })
  collect(before)
  const restore = (items: SubHabit[]): SubHabit[] => items.map(item => ({
    ...item,
    completed: flags.get(item.id) ?? item.completed,
    subHabits: restore(item.subHabits),
  }))
  return restore(current)
}

function makeDefaultHabit(partial: Parameters<HabitStore['addHabit']>[0]): Habit {
  const now = new Date().toISOString()
  return {
    ...partial,
    id: generateId(),
    lastMissCheckDate: closedHabitDate(),
    subHabits: [],
    status: 'active',
    isHidden: false,
    deletedAt: null,
    timerStartedAt: null,
    timerAccumulated: 0,
    actualMinutes: 0,
    consecutiveCount: 0,
    totalCompletions: 0,
    toleranceCharges: 0,
    toleranceNextAt: 0,
    weeklyCompletionCount: 0,
    currentCycleCount: 0,
    lastCompletedAt: null,
    lastDueAt: null,
    sortOrder: Date.now(),
    createdAt: now,
    updatedAt: now,
  }
}

// Restore only this failed action, retaining unrelated activity created by other callers.
function rollbackHabitAction(habit: Habit, action: HabitAction) {
  try { useHabitStore.setState(state => ({ habits: state.habits.map(current =>
    current.id === habit.id && current.lastAction?.id === action.id ? habit : current) })) } catch { /* best-effort storage rollback */ }
  const events = useGrowthEventStore.getState().events
  const kept = events.filter(event => !(event.type === (action.kind === 'complete' ? 'habit_complete' : 'habit_skip') &&
    event.details.entityId === habit.id && event.details.completionId === action.id))
  if (kept.length !== events.length) {
    try { useGrowthEventStore.setState({ events: kept }) } catch { /* memory is restored even if storage remains full */ }
  }
}

export const useHabitStore = create<HabitStore>()(
  persist(
    (set, get) => ({
      habits: [],
      completedHabitViewMode: 'area',
      customHabitGroups: [],

      addHabit: (partial) => {
        const habit = makeDefaultHabit(partial)
        set((s) => ({ habits: [...s.habits, habit] }))
      },

      updateHabit: (id, patch) => {
        const habit = get().habits.find(h => h.id === id)
        set((s) => ({
          habits: s.habits.map((h) =>
            h.id === id ? {
              ...h, ...patch,
              // Resuming or changing a schedule starts observation with the new
              // active schedule, without charging for an inactive interval.
              ...((patch.status === 'active' || patch.isHidden === false || patch.deletedAt === null ||
                ['repeatType', 'startDate', 'endDate', 'weeklyDays', 'weeklyMode', 'weeklyFlexibleCount',
                  'monthlyDays', 'customIntervalDays', 'targetCount'].some(key => key in patch)) ? {
                lastMissCheckDate: h.lastMissCheckDate && h.lastMissCheckDate > closedHabitDate()
                  ? h.lastMissCheckDate : closedHabitDate(),
              } : {}),
              updatedAt: new Date().toISOString(),
            } : h
          ),
        }))
        if (habit?.status === 'completed_today' && habit.lastAction?.kind === 'complete' && patch.actualMinutes !== undefined) {
          const event = findCompletionEvent(useGrowthEventStore.getState().events.filter(e => e.type === 'habit_complete'), id, habit.lastAction.id)
          if (event) useGrowthEventStore.getState().updateEventDetails(event.id, { actualMinutes: patch.actualMinutes })
        }
      },

      recordCompletionMinutes: (seen, minutes) => {
        if (!isAccountBindingCurrent() || !Number.isFinite(minutes) || minutes < 0 || minutes > 525600) return false
        const habit = get().habits.find(item => item.id === seen.id)
        if (!habit || habit.deletedAt || habit.isHidden || habit.status !== 'completed_today' ||
            refreshHabitCycle(habit).status !== 'completed_today' || habit.lastAction?.kind === 'skip' ||
            !habit.lastCompletedAt || habit.lastCompletedAt !== seen.lastCompletedAt ||
            habit.lastAction?.id !== seen.lastAction?.id || habit.actualMinutes !== seen.actualMinutes) return false
        const eventStore = useGrowthEventStore.getState()
        const event = habit.lastAction && findCompletionEvent(eventStore.events.filter(e => e.type === 'habit_complete'), habit.id, habit.lastAction.id)
        try {
          get().updateHabit(habit.id, { actualMinutes: minutes })
        } catch (error) {
          try { set(state => ({ habits: state.habits.map(item =>
            item.id === habit.id && item.lastAction?.id === habit.lastAction?.id && item.actualMinutes === minutes
              ? { ...item, actualMinutes: habit.actualMinutes } : item) })) } catch { /* restore in-memory state */ }
          if (event) {
            try { useGrowthEventStore.setState(state => ({ events: state.events.map(item =>
              item.id === event.id && item.details.actualMinutes === minutes
                ? { ...item, details: { ...item.details, actualMinutes: event.details.actualMinutes } } : item) })) } catch { /* restore in-memory state */ }
          }
          throw error
        }
        return true
      },

      deleteHabit: (id) => {
        const now = new Date().toISOString()
        set((s) => ({
          habits: s.habits.map((h) => h.id === id ? { ...h, deletedAt: now, updatedAt: now } : h),
        }))
      },

      restoreHabit: (id) => {
        get().updateHabit(id, { deletedAt: null })
      },

      permanentlyDeleteHabit: (id) => {
        set((s) => ({ habits: s.habits.filter((h) => h.id !== id) }))
      },

      pauseHabit: (id) => {
        get().updateHabit(id, { status: 'paused' })
      },

      resumeHabit: (id) => {
        get().updateHabit(id, { status: 'active' })
      },

      archiveHabit: (id) => {
        get().updateHabit(id, { status: 'archived' })
      },

      masterHabit: (id) => {
        get().updateHabit(id, { status: 'mastered' })
      },

      hideHabit: (id) => {
        get().updateHabit(id, { isHidden: true })
      },

      unhideHabit: (id) => {
        get().updateHabit(id, { isHidden: false })
      },

      startHabitTimer: (id) => {
        const habit = get().habits.find((h) => h.id === id)
        if (!habit || habit.timerStartedAt) return
        get().updateHabit(id, { timerStartedAt: new Date().toISOString() })
      },

      pauseHabitTimer: (id) => {
        const habit = get().habits.find((h) => h.id === id)
        if (!habit || !habit.timerStartedAt) return
        let accumulated = habit.timerAccumulated ?? 0
        accumulated += Math.max(0, Math.floor((Date.now() - new Date(habit.timerStartedAt).getTime()) / 1000))
        // Only accumulate; completeHabit settles into actualMinutes
        get().updateHabit(id, {
          timerAccumulated: accumulated,
          timerStartedAt: null,
        })
      },

      completeHabit: (id) => {
        get().resetDailyHabits()
        const habit = get().habits.find((h) => h.id === id)
        if (!habit || habit.deletedAt || habit.isHidden || habit.status !== 'active' || !isHabitDueToday(habit)) return null

        const targetCount = habit.targetCount ?? 1
        const newCycleCount = (habit.currentCycleCount ?? 0) + 1
        const now = new Date().toISOString()

        // 未达到目标次数：局部完成，不结算XP/连续
        if (newCycleCount < targetCount) {
          set((s) => ({
            habits: s.habits.map((h) =>
              h.id === id ? { ...h, currentCycleCount: newCycleCount, updatedAt: now } : h
            ),
          }))
          return { xp: 0, ore: 0, newStreak: habit.consecutiveCount, partial: true }
        }

        // 达到目标次数：完整结算
        const newStreak = calculateNewStreak(habit, 'complete')
        const tolerance = calculateToleranceUpdate(habit, 'complete')

        // 每周弹性习惯：累计本周完成次数
        let newWeeklyCount = habit.weeklyCompletionCount ?? 0
        if (habit.repeatType === 'weekly' && habit.weeklyMode === 'flexible') {
          const today = new Date()
          const dow = today.getDay() === 0 ? 7 : today.getDay()
          const monday = new Date(today)
          monday.setDate(today.getDate() - (dow - 1))
          monday.setHours(0, 0, 0, 0)
          const lastDone = habit.lastCompletedAt ? new Date(habit.lastCompletedAt) : null
          newWeeklyCount = (!lastDone || lastDone < monday) ? 1 : newWeeklyCount + 1
        }

        // Auto-record timer into actualMinutes
        let habitActualMinutes = habit.actualMinutes
        if (habit.timerStartedAt || (habit.timerAccumulated ?? 0) > 0) {
          let totalSec = habit.timerAccumulated ?? 0
          if (habit.timerStartedAt) {
            totalSec += Math.max(0, Math.floor((Date.now() - new Date(habit.timerStartedAt).getTime()) / 1000))
          }
          habitActualMinutes += Math.round(totalSec / 60)
        }

        const action = actionSnapshot({ ...habit, actualMinutes: habitActualMinutes }, 'complete', 0)
        try {
          set((s) => ({
            habits: s.habits.map((h) =>
              h.id === id
                ? {
                    ...h,
                    status: 'completed_today',
                    cycleKey: habitCycleKey({ ...h, lastDueAt: now }),
                    lastAction: action,
                    consecutiveCount: newStreak,
                    totalCompletions: h.totalCompletions + 1,
                    toleranceCharges: tolerance.charges,
                    toleranceNextAt: tolerance.nextAt,
                    weeklyCompletionCount: newWeeklyCount,
                    currentCycleCount: 0,
                    lastCompletedAt: now,
                    lastDueAt: now,
                    updatedAt: now,
                    actualMinutes: habitActualMinutes,
                    timerStartedAt: null,
                    timerAccumulated: 0,
                    subHabits: setSubHabitsCompleted(h.subHabits, true),
                  }
                : h
            ),
          }))

          useGrowthEventStore.getState().addEvent({
            type: 'habit_complete', title: habit.title,
            details: { entityId: id, completionId: action.id, actualMinutes: habitActualMinutes,
              consecutiveCount: newStreak, categoryName: habit.category },
            isMilestone: false,
          })
        } catch (error) {
          rollbackHabitAction(habit, action)
          throw error
        }
        try { useCharacterStore.getState().recordActivity() } catch (error) { console.warn('[HabitStore] Unable to record activity:', error) }
        return { xp: 0, ore: 0, newStreak, partial: false }
      },

      undoComplete: (id, actionId) => {
        const habit = get().habits.find((h) => h.id === id)
        if (!habit || habit.status !== 'completed_today') return false
        const action = habit.lastAction
        // Legacy records cannot reconstruct a prior snapshot or a reliable event identity.
        if (!action || (actionId && action.id !== actionId) || !canUndoHabitAction(habit)) return false
        const previousEvents = useGrowthEventStore.getState().events
        const event = findCompletionEvent(previousEvents.filter(e =>
          e.type === (action.kind === 'complete' ? 'habit_complete' : 'habit_skip')), id, action.id)
        try {
          set((s) => ({
            habits: s.habits.map((h) => h.id === id ? {
              ...h, ...action.before,
              subHabits: action.kind === 'complete'
                ? restoreSubHabitCompletion(h.subHabits, action.before.subHabits) : h.subHabits,
              status: 'active', lastAction: null,
              ...(h.actualMinutes !== action.before.actualMinutes && action.kind === 'skip' ? { actualMinutes: h.actualMinutes } : {}),
              cycleKey: habitCycleKey({ ...h, ...action.before }),
              updatedAt: new Date().toISOString(),
            } : h),
          }))
          if (event) useGrowthEventStore.getState().removeEvent(event.id)
        } catch (error) {
          try { set(state => ({ habits: state.habits.map(current =>
            current.id === id && current.status === 'active' && !current.lastAction ? habit : current) })) } catch { /* best-effort storage rollback */ }
          if (event) {
            const current = useGrowthEventStore.getState().events
            const restored = restoreRemovedCompletionEvent(current, previousEvents, event)
            if (restored !== current) {
              try { useGrowthEventStore.setState({ events: restored }) } catch { /* memory is restored even if storage remains full */ }
            }
          }
          throw error
        }
        return true
      },

      skipHabit: (id) => {
        get().resetDailyHabits()
        const habit = get().habits.find((h) => h.id === id)
        if (!habit || habit.deletedAt || habit.isHidden || habit.status !== 'active' || !isHabitDueToday(habit)) return null

        const newStreak = calculateNewStreak(habit, 'skip')
        const now = new Date().toISOString()
        const action = actionSnapshot(habit, 'skip', 0)

        try {
          set((s) => ({
            habits: s.habits.map((h) =>
              h.id === id
                ? {
                    ...h,
                    status: 'completed_today',
                    timerStartedAt: null,
                    timerAccumulated: h.timerAccumulated + (h.timerStartedAt
                      ? Math.max(0, Math.floor((Date.parse(now) - Date.parse(h.timerStartedAt)) / 1000)) : 0),
                    consecutiveCount: newStreak,
                    lastDueAt: now,
                    cycleKey: habitCycleKey({ ...h, lastDueAt: now }),
                    lastAction: action,
                    updatedAt: now,
                  }
                : h
            ),
          }))

          useGrowthEventStore.getState().addEvent({
            type: 'habit_skip', title: habit.title,
            details: { entityId: id, completionId: action.id, consecutiveCount: newStreak, categoryName: habit.category },
            isMilestone: false,
          })
        } catch (error) {
          rollbackHabitAction(habit, action)
          throw error
        }
        return { newStreak }
      },

      missHabit: (id) => {
        const habit = get().habits.find((h) => h.id === id)
        if (!habit) return null

        const usedTolerance = habit.toleranceCharges > 0
        const tolerance = calculateToleranceUpdate(habit, 'miss')
        const newStreak = calculateNewStreak(habit, 'miss')
        const now = new Date().toISOString()

        set((s) => ({
          habits: s.habits.map((h) =>
            h.id === id
              ? {
                  ...h,
                  consecutiveCount: usedTolerance ? h.consecutiveCount : newStreak,
                  toleranceCharges: tolerance.charges,
                  toleranceNextAt: tolerance.nextAt,
                  lastDueAt: now,
                  updatedAt: now,
                }
              : h
          ),
        }))

        return { usedTolerance, newStreak: usedTolerance ? habit.consecutiveCount : newStreak }
      },

      // ── 子习惯 actions ──────────────────────────────────────────

      addSubHabit: (habitId, title, parentSubHabitId) => {
        set((s) => ({
          habits: s.habits.map((h) => {
            if (h.id !== habitId) return h
            const newSub: SubHabit = makeSubHabit(title, h.subHabits.length)
            if (!parentSubHabitId) {
              return { ...h, subHabits: [...h.subHabits, newSub], updatedAt: new Date().toISOString() }
            }
            return {
              ...h,
              subHabits: addNestedSubHabit(h.subHabits, parentSubHabitId, newSub),
              updatedAt: new Date().toISOString(),
            }
          }),
        }))
      },

      toggleSubHabit: (habitId, subHabitId) => {
        set((s) => ({
          habits: s.habits.map((h) => {
            if (h.id !== habitId) return h
            return { ...h, subHabits: toggleNestedHabit(h.subHabits, subHabitId), updatedAt: new Date().toISOString() }
          }),
        }))
      },

      removeSubHabit: (habitId, subHabitId) => {
        set((s) => ({
          habits: s.habits.map((h) => {
            if (h.id !== habitId) return h
            return { ...h, subHabits: removeNestedHabit(h.subHabits, subHabitId), updatedAt: new Date().toISOString() }
          }),
        }))
      },

      editSubHabit: (habitId, subHabitId, title) => {
        set((s) => ({
          habits: s.habits.map((h) => {
            if (h.id !== habitId) return h
            return { ...h, subHabits: editNestedHabit(h.subHabits, subHabitId, title), updatedAt: new Date().toISOString() }
          }),
        }))
      },

      reorderSubHabits: (habitId, parentId, ids) => {
        set(s => ({ habits: s.habits.map(h => h.id === habitId
          ? { ...h, subHabits: reorderNestedHabits(h.subHabits, parentId, ids), updatedAt: new Date().toISOString() }
          : h) }))
      },

      setCompletedHabitViewMode: (mode) => {
        set({ completedHabitViewMode: mode })
      },

      addCustomHabitGroup: (name) => {
        const group: HabitGroup = {
          id: generateId(),
          name,
          type: 'custom',
          habitIds: [],
          createdAt: new Date().toISOString(),
        }
        set((s) => ({ customHabitGroups: [...s.customHabitGroups, group] }))
        return group
      },

      renameCustomHabitGroup: (id, name) => {
        set((s) => ({
          customHabitGroups: s.customHabitGroups.map((g) =>
            g.id === id ? { ...g, name } : g
          ),
        }))
      },

      deleteCustomHabitGroup: (id) => {
        set((s) => ({ customHabitGroups: s.customHabitGroups.filter((g) => g.id !== id) }))
      },

      moveHabitToGroup: (habitId, groupId) => {
        set((s) => ({
          customHabitGroups: s.customHabitGroups.map((g) => {
            if (g.id === groupId) {
              return { ...g, habitIds: g.habitIds.includes(habitId) ? g.habitIds : [...g.habitIds, habitId] }
            }
            return { ...g, habitIds: g.habitIds.filter((id) => id !== habitId) }
          }),
        }))
      },

      removeHabitFromGroup: (habitId, groupId) => {
        set((s) => ({
          customHabitGroups: s.customHabitGroups.map((g) =>
            g.id === groupId ? { ...g, habitIds: g.habitIds.filter((id) => id !== habitId) } : g
          ),
        }))
      },

      reorderHabits: (ids) => {
        set((s) => {
          const reorderedIds = new Set(ids)
          const reordered = ids.map((id, idx) => {
            const h = s.habits.find((h) => h.id === id)
            return h ? { ...h, sortOrder: idx } : null
          }).filter(Boolean) as Habit[]
          const rest = s.habits.filter((h) => !reorderedIds.has(h.id))
          return { habits: [...reordered, ...rest] }
        })
      },

      resetDailyHabits: () => {
        set(s => ({ habits: s.habits.map(h => refreshHabitCycle(h)) }))
      },

      getTodayHabits: () => {
        // LOW-20: include completed_today so finished habits remain visible in today's dashboard
        return get().habits.filter(
          (h) => !h.deletedAt && !h.isHidden && (h.status === 'active' || h.status === 'completed_today') && isHabitDueToday(h)
        )
      },

      getHabitsByCategory: (category) => {
        return get().habits.filter(
          (h) => !h.deletedAt && !h.isHidden && h.status !== 'archived' && h.status !== 'mastered' && h.category === category
        )
      },

      getTodayStats: () => {
        const today = getTodayString()
        const todayDone = get().habits.filter(
          (h) => !h.deletedAt && isSameLocalDate(h.lastCompletedAt, today) &&
            (h.lastAction?.kind === 'complete' || (!h.lastAction && h.status === 'completed_today'))
        )
        return {
          completed: todayDone.length,
          totalXP: 0,
        }
      },
    }),
    {
      name: `${getStoragePrefix()}-habits`,
      onRehydrateStorage: () => (state) => {
        if (!state) return
        const attendanceBefore = new Map(state.habits.map(h => [h.id, h]))
        // ── v0.3 迁移：移除 parentId/childIds/nestingLevel，过滤掉旧子习惯 ──
        if (!localStorage.getItem(SUBHABIT_MIGRATION_KEY)) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          state.habits = (state.habits as any[]).filter((h) => !h.parentId)
          localStorage.setItem(SUBHABIT_MIGRATION_KEY, new Date().toISOString())
        }

        state.habits = state.habits.map((h) => {
          const weeklyCount = h.weeklyCompletionCount ?? 0
          const patched: Habit = {
            ...h,
            sortOrder: h.sortOrder ?? Date.now(),
            isHidden: h.isHidden ?? (h.status === 'archived'),
            deletedAt: h.deletedAt ?? null,
            timerStartedAt: h.timerStartedAt ?? null,
            actualMinutes: h.actualMinutes ?? 0,
            timerAccumulated: h.timerAccumulated ?? 0,
            subHabits: h.subHabits ?? [],
            category: migrateCategory(h.category),
            status: h.status,
            weeklyCompletionCount: weeklyCount,
          }
          // 清理旧字段
          delete (patched as any).parentId
          delete (patched as any).childIds
          delete (patched as any).nestingLevel
          return refreshHabitCycle(patched)
        })

        // ── v0.3.1 迁移：timerAccumulated ──────────────────────
        const HABIT_TIMER_MIGRATION = 'anvilite-migration-habit-timer-v031'
        if (!localStorage.getItem(HABIT_TIMER_MIGRATION)) {
          localStorage.setItem(HABIT_TIMER_MIGRATION, new Date().toISOString())
        }

        // ── 4 小时过期自动暂停 ────────────────────────────────
        const STALE_THRESHOLD = 4 * 60 * 60
        const nowMs = Date.now()
        state.habits = state.habits.map((h) => {
          if (!h.timerStartedAt) return h
          const elapsed = (nowMs - new Date(h.timerStartedAt).getTime()) / 1000
          if (elapsed > STALE_THRESHOLD) {
            return { ...h, timerAccumulated: (h.timerAccumulated ?? 0) + STALE_THRESHOLD, timerStartedAt: null }
          }
          return h
        })

        if (!state.completedHabitViewMode) state.completedHabitViewMode = 'area'
        if (!state.customHabitGroups) state.customHabitGroups = []
        // Hydration normalizes in memory; save changed attendance state so cold
        // restarts observe misses even without an edit. A later action already
        // persists the new state, so never write a superseded hydration snapshot.
        const hydratedHabits = state.habits
        const attendanceChanged = hydratedHabits.some(h => {
          const before = attendanceBefore.get(h.id)
          return !before || h.lastMissCheckDate !== before.lastMissCheckDate ||
            h.consecutiveCount !== before.consecutiveCount || h.toleranceCharges !== before.toleranceCharges ||
            h.toleranceNextAt !== before.toleranceNextAt
        })
        if (attendanceChanged) queueMicrotask(() => {
          if (useHabitStore.getState().habits !== hydratedHabits || !isAccountBindingCurrent()) return
          try { useHabitStore.setState({ habits: hydratedHabits }) }
          catch (error) { console.warn('[HabitStore] Unable to persist attendance watermark:', error) }
        })
      },
    }
  )
)
