import { useState } from 'react'
import { useT } from '@/i18n'
import { useHabitStore } from '@/stores/habitStore'
import type { Habit } from '@/types/habit'
import { ActualDurationCard } from '@/components/tasks/ActualDurationCard'
import { workItemTitle } from '@/components/tasks/workItemUI'

export function canRecordHabitDuration(habit: Habit): boolean {
  return habit.status === 'completed_today' && !habit.isHidden && !habit.deletedAt &&
    !!habit.lastCompletedAt && habit.lastAction?.kind !== 'skip'
}

export function HabitDuration({ habit }: { habit: Habit }) {
  const t = useT()
  const [seen, setSeen] = useState<Habit | null>(null)
  if (!canRecordHabitDuration(habit)) return <span title={habit.title} style={workItemTitle}>{habit.title}</span>

  return <>
    <button type="button" data-habit-duration={habit.id} title={t.task_setActualDuration}
      onClick={event => { event.stopPropagation(); setSeen(habit) }}
      style={{ ...workItemTitle, display: 'flex', alignItems: 'center', gap: 6,
        textAlign: 'left', padding: 0, border: 0, background: 'transparent', color: 'var(--color-text-dim)', cursor: 'pointer' }}>
      <span title={habit.title} style={{ ...workItemTitle, color: 'inherit', textDecoration: 'line-through' }}>{habit.title}</span>
      <span style={{ fontSize: 11, flexShrink: 0 }}>
        {habit.actualMinutes > 0 ? t.task_actualMin(habit.actualMinutes) : t.task_actualMinutes}
      </span>
    </button>
    {seen && <ActualDurationCard title={habit.title}
      initial={seen.actualMinutes > 0 ? seen.actualMinutes : seen.estimatedMinutes}
      onClose={() => setSeen(null)} onSave={minutes => {
        if (!useHabitStore.getState().recordCompletionMinutes(seen, minutes)) throw new Error('Completion changed')
      }} />}
  </>
}
