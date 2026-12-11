import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react'
import { getStorageUsage } from '@/utils/storageMonitor'
import { useTaskStore } from '@/stores/taskStore'
import { useCharacterStore } from '@/stores/characterStore'
import { useHabitStore } from '@/stores/habitStore'
import { useAreaStore } from '@/stores/areaStore'
import {
  useDashboardStore,
  DEFAULT_LAYOUT,
  ALL_CARD_IDS,
  gridRect,
  snapPos,
  snapSpan,
  gridHeight,
  COLS,
  isTaskCardId,
  isHabitCardId,
  isWaitingCardId,
  type BaseCardId,
  type CardId,
  type CardLayout,
  type WaitingCardId,
} from '@/stores/dashboardStore'
import { getGreetingKey, getTodayString } from '@/utils/time'
import { isTaskVisibleOnDashboard } from '@/utils/task'
import { getTaskActivity } from '@/utils/activityStats'
import { useT } from '@/i18n'
import { QuickInput } from '@/components/tasks/QuickInput'
import { TaskDrawer } from '@/components/tasks/TaskDrawer'
import { CharacterMiniCard } from './CharacterMiniCard'
import { HabitCard } from './HabitCard'
import { HabitDrawer } from './HabitDrawer'
import { HabitManageModal } from './HabitManageModal'
import { Heatmap } from './Heatmap'
import { InspirationCard } from './InspirationCard'
import { FlowsSummaryCard } from './FlowsSummaryCard'
import { WaitingTasksCard } from './WaitingTasksCard'
import { TaskCard, matchesTaskCardFilter } from './TaskCard'
import { TaskCardFilterButton, getCardFilterSummary } from './TaskCardFilter'
import type { Habit } from '@/types/habit'
import type { Task } from '@/types/task'

type NavTab = 'dashboard' | 'tasks' | 'worldmap' | 'timeline' | 'milestone' | 'sop'

interface DashboardProps {
  onNavigate?: (tab: NavTab) => void
  onOpenInspiration?: () => void
}

export function Dashboard({ onNavigate, onOpenInspiration }: DashboardProps) {
  const { tasks } = useTaskStore()
  const { character } = useCharacterStore()
  const areas = useAreaStore(s => s.areas)
  const { getTodayStats: getHabitStats } = useHabitStore()
  const t = useT()
  const { layout, visibleCards, updateCard, removeCard, addCard, addTaskCard, addHabitCard, addWaitingCard, resetLayout } = useDashboardStore()
  const [editMode, setEditMode] = useState(false)
  const [cardPickerOpen, setCardPickerOpen] = useState(false)

  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerCategory, setDrawerCategory] = useState<string | undefined>()
  const [editTask, setEditTask] = useState<Task | null>(null)
  const [habitDrawerOpen, setHabitDrawerOpen] = useState(false)
  const [habitDrawerCategory, setHabitDrawerCategory] = useState<string | undefined>()
  const [editHabit, setEditHabit] = useState<Habit | null>(null)
  const [habitManageOpen, setHabitManageOpen] = useState(false)

  const containerRef = useRef<HTMLDivElement>(null)
  const [cw, setCw] = useState(800)
  useEffect(() => {
    if (!containerRef.current) return
    const ro = new ResizeObserver(([e]) => setCw(e.contentRect.width))
    ro.observe(containerRef.current)
    return () => ro.disconnect()
  }, [])

  function openEditTask(task: Task) {
    setEditTask(task)
    setDrawerOpen(true)
  }

  const [dashboardNow, setDashboardNow] = useState(Date.now)
  useEffect(() => {
    const update = () => setDashboardNow(Date.now())
    const now = Date.now()
    const next = tasks.reduce((nearest, task) => {
      const at = Date.parse(task.dashboardVisibleAt ?? '')
      return at > now && task.status !== 'done' && !task.deletedAt && !task.isHidden ? Math.min(nearest, at) : nearest
    }, Infinity)
    const timer = Number.isFinite(next) ? setTimeout(update, Math.min(next - now, 2_147_483_647)) : undefined
    window.addEventListener('focus', update)
    document.addEventListener('visibilitychange', update)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', update)
      document.removeEventListener('visibilitychange', update)
    }
  }, [tasks, dashboardNow])
  const now = Date.now()
  const greetingKey = getGreetingKey()
  const greeting =
    greetingKey === 'morning' ? t.greeting_morning : greetingKey === 'afternoon' ? t.greeting_afternoon : t.greeting_evening
  const taskStats = getTaskActivity(tasks, undefined, getTodayString())
  const habitStats = getHabitStats()
  const totalCompleted = taskStats.completedCount + habitStats.completed

  function getCard(id: CardId) {
    return layout.find((c) => c.id === id) ?? DEFAULT_LAYOUT.find((c) => c.id === id)!
  }

  const visibleLayout = useMemo(() => layout.filter((c) => visibleCards.includes(c.id)), [layout, visibleCards])
  const gh = useMemo(() => gridHeight(visibleLayout.length ? visibleLayout : DEFAULT_LAYOUT), [visibleLayout])
  const hiddenCards = useMemo(() => [...new Set([...ALL_CARD_IDS, ...layout.map(card => card.id)])].filter(id => !visibleCards.includes(id)), [layout, visibleCards])
  const restoreCardLabel = (id: CardId) => {
    const card = layout.find(item => item.id === id)
    if (isTaskCardId(id)) return t.dash_tasks + ' · ' + getCardFilterSummary(card?.taskFilter, areas, t)
    if (isHabitCardId(id)) return t.dash_habits + ' · ' + getCardFilterSummary(card?.habitFilter, areas, t)
    if (isWaitingCardId(id)) return t.card_waiting + ' · ' + getCardFilterSummary(card?.waitingFilter, areas, t)
    return undefined
  }

  const storageWarning = useMemo(() => {
    const usage = getStorageUsage()
    return usage.isWarning ? usage : null
  }, [])

  return (
    <div style={{ height: '100%', overflow: 'hidden', display: 'flex', flexDirection: 'column', background: 'var(--color-bg)' }}>
      {/* 问候语 + 重置 */}
      <div style={{ padding: '16px 24px 12px', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <h1 style={{ fontSize: 20, fontWeight: 700, color: 'var(--color-text)', margin: 0 }}>
          {greeting}，<span style={{ color: 'var(--color-accent)' }}>{character.name}</span>
        </h1>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {editMode && (
            <>
              <button type="button"
                onClick={() => setCardPickerOpen(true)}
                style={{ fontSize: 11, color: 'var(--color-accent)', background: 'color-mix(in srgb, var(--color-accent) 10%, transparent)', border: '1px solid var(--color-accent)', borderRadius: 'var(--radius-sm)', padding: '3px 8px', cursor: 'pointer', fontWeight: 600 }}
              >
                {t.dash_addCard}
              </button>
              <button
                onClick={() => { resetLayout(); setEditMode(false) }}
                style={{ fontSize: 11, color: 'var(--color-text-dim)', background: 'none', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', padding: '3px 8px', cursor: 'pointer' }}
              >
                {t.dash_resetLayout}
              </button>
            </>
          )}
          <button
            onClick={() => setEditMode((v) => !v)}
            style={{
              fontSize: 11, padding: '3px 10px', borderRadius: 'var(--radius-sm)', cursor: 'pointer', fontWeight: 600,
              border: `1px solid ${editMode ? 'var(--color-accent)' : 'var(--color-border)'}`,
              background: editMode ? 'color-mix(in srgb, var(--color-accent) 12%, transparent)' : 'transparent',
              color: editMode ? 'var(--color-accent)' : 'var(--color-text-dim)',
              transition: 'all 0.15s',
            }}
          >
            {editMode ? t.dash_doneEditing : t.dash_editLayout}
          </button>
        </div>
      </div>

      {/* 存储警告 */}
      {storageWarning && (
        <div style={{
          margin: '0 24px 8px',
          padding: '7px 12px',
          borderRadius: 'var(--radius-md)',
          background: 'color-mix(in srgb, var(--color-danger) 10%, transparent)',
          border: '1px solid color-mix(in srgb, var(--color-danger) 30%, transparent)',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          fontSize: 12,
          color: 'var(--color-danger)',
          flexShrink: 0,
        }}>
          <span>⚠️</span>
          <span style={{ flex: 1 }}>{t.storage_warning}</span>
        </div>
      )}

      {/* 网格 */}
      <div style={{ flex: 1, overflow: 'auto', padding: '0 24px 16px' }}>
        <div data-dashboard-grid data-editing={editMode} ref={containerRef} style={{ position: 'relative', height: gh, minHeight: gh }}>

          {visibleCards.includes('quickAdd') && (
            <GridCard card={getCard('quickAdd')} cw={cw} containerRef={containerRef} onUpdate={(p) => updateCard('quickAdd', p)} locked={!editMode} onRemove={editMode ? () => removeCard('quickAdd') : undefined} title={t.dash_quickAdd}>
              <QuickInput onOpenDrawer={(category) => { setEditTask(null); setDrawerCategory(category); setDrawerOpen(true) }} />
            </GridCard>
          )}

          {visibleCards.includes('stats') && (
            <GridCard card={getCard('stats')} cw={cw} containerRef={containerRef} onUpdate={(p) => updateCard('stats', p)} locked={!editMode} onRemove={editMode ? () => removeCard('stats') : undefined} title={t.dash_stats}>
              <div style={{ display: 'flex', justifyContent: 'space-around', padding: '4px 0' }}>
                <BigStat label={t.dash_statDone} value={totalCompleted} />
                <div style={{ width: 1, background: 'var(--color-border)' }} />
                <BigStat label={t.stats_todayMinutes} value={t.heatmap_minutes(taskStats.minutes)} />
              </div>
            </GridCard>
          )}

          {visibleLayout.filter(card => isTaskCardId(card.id)).map(card => (
            <GridCard key={card.id} card={card} cw={cw} containerRef={containerRef} onUpdate={patch => updateCard(card.id, patch)} locked={!editMode} onRemove={editMode ? () => removeCard(card.id) : undefined} resizable title={t.dash_tasks}
              titleExtra={<>
                <span style={{ fontSize: 11, color: 'var(--color-text-dim)' }}>{t.dash_pendingCount(tasks.filter(task => matchesTaskCardFilter(task, card.taskFilter) && isTaskVisibleOnDashboard(task, now) && (task.status === 'todo' || task.status === 'doing')).length)}</span>
                <TaskCardFilterButton cardId={card.id} filter={card.taskFilter} />
              </>}
            >
              <TaskCard cardId={card.id} filter={card.taskFilter} onEdit={openEditTask} now={now} layoutEditing={editMode} />
            </GridCard>
          ))}

          {visibleLayout.filter(card => isWaitingCardId(card.id)).map(card => (
            <GridCard key={card.id} card={card} cw={cw} containerRef={containerRef} onUpdate={patch => updateCard(card.id, patch)} locked={!editMode} onRemove={editMode ? () => removeCard(card.id) : undefined} resizable title={t.card_waiting}
              titleExtra={<TaskCardFilterButton kind="waiting" cardId={card.id} filter={card.waitingFilter} />}
            >
              <WaitingTasksCard cardId={card.id as WaitingCardId} filter={card.waitingFilter} onEdit={openEditTask} now={now} layoutEditing={editMode} />
            </GridCard>
          ))}

          {visibleCards.includes('character') && (
            <GridCard card={getCard('character')} cw={cw} containerRef={containerRef} onUpdate={(p) => updateCard('character', p)} locked={!editMode} onRemove={editMode ? () => removeCard('character') : undefined} noShell>
              <CharacterMiniCard now={now} onClickMilestone={() => onNavigate?.('milestone')} />
            </GridCard>
          )}

          {visibleLayout.filter(card => isHabitCardId(card.id)).map(card => (
            <GridCard key={card.id} card={card} cw={cw} containerRef={containerRef} onUpdate={patch => updateCard(card.id, patch)} locked={!editMode} onRemove={editMode ? () => removeCard(card.id) : undefined} resizable title={t.dash_habits}
              titleExtra={
                <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 4 }}>
                  <TaskCardFilterButton kind="habits" cardId={card.id} filter={card.habitFilter} />
                  <ActionBtn onClick={() => setHabitManageOpen(true)} title={t.dash_habitManage}>{t.dash_habitManage}</ActionBtn>
                  <ActionBtn onClick={() => { setEditHabit(null); setHabitDrawerCategory(card.habitFilter?.mode === 'single' ? card.habitFilter.categories[0] : undefined); setHabitDrawerOpen(true) }} title={t.dash_addHabit} accent>＋</ActionBtn>
                </div>
              }
            >
              <div style={{ overflowY: 'auto', height: '100%', scrollbarWidth: 'thin', scrollbarColor: 'var(--color-border) transparent' }}>
                <HabitCard cardId={card.id} filter={card.habitFilter} onEdit={(h) => { setEditHabit(h); setHabitDrawerOpen(true) }} />
              </div>
            </GridCard>
          ))}

          {visibleCards.includes('growth') && (
            <GridCard card={getCard('growth')} cw={cw} containerRef={containerRef} onUpdate={(p) => updateCard('growth', p)} locked={!editMode} onRemove={editMode ? () => removeCard('growth') : undefined} title={t.dash_growth}>
              <Heatmap />
            </GridCard>
          )}

          {visibleCards.includes('inspiration') && (
            <GridCard card={getCard('inspiration')} cw={cw} containerRef={containerRef} onUpdate={(p) => updateCard('inspiration', p)} locked={!editMode} onRemove={editMode ? () => removeCard('inspiration') : undefined} resizable title={`💡 ${t.inspiration_list}`}
              titleExtra={
                onOpenInspiration && (
                  <ActionBtn onClick={onOpenInspiration} title={t.inspiration_save} accent>＋</ActionBtn>
                )
              }
            >
              <InspirationCard onOpenModal={onOpenInspiration} />
            </GridCard>
          )}

          {visibleCards.includes('flows') && (
            <GridCard card={getCard('flows')} cw={cw} containerRef={containerRef} onUpdate={(p) => updateCard('flows', p)} locked={!editMode} onRemove={editMode ? () => removeCard('flows') : undefined} resizable title={`📋 ${t.dash_flows}`}>
              <FlowsSummaryCard onNavigate={() => onNavigate?.('sop')} />
            </GridCard>
          )}

        </div>
      </div>

      <TaskDrawer initialCategory={drawerCategory} open={drawerOpen} onClose={() => { setDrawerOpen(false); setEditTask(null) }} editTask={editTask} />
      <HabitDrawer defaultCategory={habitDrawerCategory} open={habitDrawerOpen} onClose={() => { setHabitDrawerOpen(false); setEditHabit(null) }} editHabit={editHabit} />
      <HabitManageModal open={habitManageOpen} onClose={() => setHabitManageOpen(false)} onEdit={(h) => { setEditHabit(h); setHabitDrawerOpen(true) }} />
      <CardPickerModal open={cardPickerOpen} onClose={() => setCardPickerOpen(false)} hiddenCards={hiddenCards} restoreCardLabel={restoreCardLabel} onAddWaiting={() => { addWaitingCard(); setCardPickerOpen(false) }} onAddHabit={() => { addHabitCard(); setCardPickerOpen(false) }} onAddTask={() => { addTaskCard(); setCardPickerOpen(false) }} onAdd={(id) => { addCard(id); setCardPickerOpen(false) }} />
    </div>
  )
}

// ─── GridCard: draggable + resizable card with live grid snap ─────────────────

interface GridCardProps {
  card: CardLayout
  cw: number
  containerRef: React.RefObject<HTMLDivElement | null>
  onUpdate: (patch: Partial<Omit<CardLayout, 'id'>>) => void
  onRemove?: () => void
  resizable?: boolean
  noShell?: boolean
  /** Disable drag and resize entirely */
  locked?: boolean
  title?: string
  titleExtra?: React.ReactNode
  children: React.ReactNode
}

function GridCard({ card, cw, containerRef, onUpdate, onRemove, resizable, noShell, locked, title, titleExtra, children }: GridCardProps) {
  const [hovered, setHovered] = useState(false)
  const [isDragging, setIsDragging] = useState(false)
  const [isResizing, setIsResizing] = useState(false)
  const [resizeDelta, setResizeDelta] = useState({ dw: 0, dh: 0 })
  const lastSnap = useRef({ col: card.col, row: card.row })

  // ── Drag (live snap) ──────────────────────────────────────────────────────
  const startDrag = useCallback((e: React.PointerEvent) => {
    if (locked) return
    e.preventDefault()
    const container = containerRef.current
    if (!container) return

    const cRect = container.getBoundingClientRect()
    const cardRect = gridRect(card, cw)
    const offsetX = e.clientX - cRect.left - cardRect.x
    const offsetY = e.clientY - cRect.top - cardRect.y
    lastSnap.current = { col: card.col, row: card.row }
    setIsDragging(true)

    function onMove(ev: PointerEvent) {
      const cr = container!.getBoundingClientRect()
      const mx = ev.clientX - cr.left - offsetX
      const my = ev.clientY - cr.top - offsetY
      const { col, row } = snapPos(mx, my, cw)
      const clampedCol = Math.min(col, COLS - card.colSpan)
      if (clampedCol !== lastSnap.current.col || row !== lastSnap.current.row) {
        lastSnap.current = { col: clampedCol, row }
        onUpdate({ col: clampedCol, row })
      }
    }

    function onUp() {
      setIsDragging(false)
      window.removeEventListener('pointermove', onMove)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp, { once: true })
  }, [card, cw, containerRef, onUpdate, locked])

  // ── Resize (live preview) ─────────────────────────────────────────────────
  const startResize = useCallback((e: React.PointerEvent) => {
    e.stopPropagation()
    e.preventDefault()
    const sx = e.clientX, sy = e.clientY
    setIsResizing(true)

    function onMove(ev: PointerEvent) {
      setResizeDelta({ dw: ev.clientX - sx, dh: ev.clientY - sy })
    }

    function onUp(ev: PointerEvent) {
      const { colSpan, rowSpan } = snapSpan(ev.clientX - sx, ev.clientY - sy, card, cw)
      onUpdate({ colSpan, rowSpan })
      setResizeDelta({ dw: 0, dh: 0 })
      setIsResizing(false)
      window.removeEventListener('pointermove', onMove)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp, { once: true })
  }, [card, cw, onUpdate])

  // ── Render ────────────────────────────────────────────────────────────────
  const rect = gridRect(card, cw)
  const isActive = isDragging || isResizing
  const displayW = isResizing ? Math.max(80, rect.w + resizeDelta.dw) : rect.w
  const displayH = isResizing ? Math.max(60, rect.h + resizeDelta.dh) : rect.h

  return (
    <div
      data-dashboard-card={card.id}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        position: 'absolute',
        left: rect.x,
        top: rect.y,
        order: card.row * COLS + card.col,
        width: displayW,
        height: displayH,
        zIndex: isActive ? 100 : 1,
        transition: isActive ? 'none' : 'left 0.15s ease, top 0.15s ease, width 0.15s ease, height 0.15s ease',
      }}
    >
      {noShell ? (
        <div style={{ position: 'relative', width: '100%', height: '100%' }}>
          <div
            onPointerDown={startDrag}
            style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 24, cursor: locked ? 'default' : 'grab', pointerEvents: locked ? 'none' : 'auto', zIndex: 2 }}
          />
          {onRemove && hovered && (
            <button
              onClick={onRemove}
              title="移除卡片"
              style={{
                position: 'absolute', top: 4, right: 4, zIndex: 10,
                width: 20, height: 20, borderRadius: '50%',
                border: '1px solid var(--color-border)',
                background: 'var(--color-surface)', color: 'var(--color-text-dim)',
                cursor: 'pointer', fontSize: 12, lineHeight: 1,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                opacity: 0.7, transition: 'opacity 0.15s',
              }}
              onMouseEnter={(e) => { e.currentTarget.style.opacity = '1'; e.currentTarget.style.color = 'var(--color-danger)' }}
              onMouseLeave={(e) => { e.currentTarget.style.opacity = '0.7'; e.currentTarget.style.color = 'var(--color-text-dim)' }}
            >×</button>
          )}
          {children}
        </div>
      ) : (
        <div
          style={{
            width: '100%',
            height: '100%',
            background: 'var(--color-surface)',
            borderRadius: 'var(--radius-lg)',
            border: `1px ${!locked && !isActive ? 'dashed' : 'solid'} ${isActive ? 'var(--color-accent)' : 'var(--color-border)'}`,
            boxShadow: isActive ? '0 8px 24px rgba(0,0,0,0.12)' : 'var(--shadow-sm)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
            transition: 'border-color 0.15s, box-shadow 0.15s',
            position: 'relative',
          }}
        >
          {/* Title bar (drag handle) */}
          {title !== undefined ? (
            <div
              onPointerDown={locked ? undefined : startDrag}
              style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                padding: '10px 16px 0', flexShrink: 0, gap: 6, flexWrap: 'wrap', cursor: locked ? 'default' : 'grab', userSelect: 'none',
              }}
            >
              <span data-card-title style={{ fontSize: 14, fontWeight: 600, color: 'var(--color-text)' }}>{title}</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', minWidth: 0, maxWidth: '100%' }} onPointerDown={(e) => e.stopPropagation()}>
                {titleExtra}
                {onRemove && hovered && (
                  <button
                    onClick={onRemove}
                    title="移除卡片"
                    style={{
                      width: 18, height: 18, borderRadius: '50%',
                      border: '1px solid var(--color-border)',
                      background: 'transparent', color: 'var(--color-text-dim)',
                      cursor: 'pointer', fontSize: 12, lineHeight: 1,
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      opacity: 0.6, transition: 'opacity 0.15s, color 0.15s', flexShrink: 0,
                    }}
                    onMouseEnter={(e) => { e.currentTarget.style.opacity = '1'; e.currentTarget.style.color = 'var(--color-danger)' }}
                    onMouseLeave={(e) => { e.currentTarget.style.opacity = '0.6'; e.currentTarget.style.color = 'var(--color-text-dim)' }}
                  >×</button>
                )}
              </div>
            </div>
          ) : (
            <>
              <div
                onPointerDown={startDrag}
                style={{ position: 'absolute', top: 0, left: 0, right: resizable ? 20 : 0, height: 20, cursor: 'grab', zIndex: 1 }}
              />
              {onRemove && hovered && (
                <button
                  onClick={onRemove}
                  title="移除卡片"
                  style={{
                    position: 'absolute', top: 4, right: 4, zIndex: 10,
                    width: 18, height: 18, borderRadius: '50%',
                    border: '1px solid var(--color-border)',
                    background: 'var(--color-surface)', color: 'var(--color-text-dim)',
                    cursor: 'pointer', fontSize: 12, lineHeight: 1,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    opacity: 0.6, transition: 'opacity 0.15s, color 0.15s',
                  }}
                  onMouseEnter={(e) => { e.currentTarget.style.opacity = '1'; e.currentTarget.style.color = 'var(--color-danger)' }}
                  onMouseLeave={(e) => { e.currentTarget.style.opacity = '0.6'; e.currentTarget.style.color = 'var(--color-text-dim)' }}
                >×</button>
              )}
            </>
          )}

          {/* Content */}
          <div style={{ flex: 1, padding: '10px 16px', overflow: 'hidden', minHeight: 0 }}>
            {children}
          </div>

          {/* Resize handle */}
          {resizable && !locked && (
            <div
              onPointerDown={startResize}
              style={{
                position: 'absolute', right: 0, bottom: 0, width: 18, height: 18,
                cursor: 'se-resize', display: 'flex', alignItems: 'center', justifyContent: 'center',
                color: 'var(--color-text-dim)', opacity: 0.35, zIndex: 2,
              }}
              onMouseEnter={(e) => { e.currentTarget.style.opacity = '0.8' }}
              onMouseLeave={(e) => { e.currentTarget.style.opacity = '0.35' }}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor">
                <circle cx="3" cy="7" r="1.2" />
                <circle cx="7" cy="3" r="1.2" />
                <circle cx="7" cy="7" r="1.2" />
              </svg>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ─── 子组件 ───────────────────────────────────────────────────────────────────

function ActionBtn({ children, onClick, title, accent }: { children: React.ReactNode; onClick: () => void; title?: string; accent?: boolean }) {
  return (
    <button
      onClick={onClick} title={title}
      style={{
        fontSize: 11, padding: '2px 8px', borderRadius: 'var(--radius-sm)',
        border: `1px solid ${accent ? 'var(--color-accent)' : 'var(--color-border)'}`,
        background: accent ? 'color-mix(in srgb, var(--color-accent) 10%, transparent)' : 'transparent',
        color: accent ? 'var(--color-accent)' : 'var(--color-text-dim)',
        cursor: 'pointer', transition: 'all 0.15s', fontWeight: accent ? 600 : 400,
      }}
    >
      {children}
    </button>
  )
}

function BigStat({ label, value, emoji }: { label: string; value: number | string; emoji?: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
      <div style={{ fontSize: 20, fontWeight: 800, fontFamily: 'var(--font-num)', color: 'var(--color-text)', lineHeight: 1 }}>
        {emoji && <span style={{ marginRight: 2 }}>{emoji}</span>}
        {value}
      </div>
      <div style={{ fontSize: 11, color: 'var(--color-text-dim)' }}>{label}</div>
    </div>
  )
}

// ─── CardPickerModal ──────────────────────────────────────────────────────────

function CardPickerModal({ open, onClose, hiddenCards, onAdd, onAddTask, onAddHabit, onAddWaiting, restoreCardLabel }: {
  open: boolean
  onClose: () => void
  hiddenCards: CardId[]
  onAdd: (id: CardId) => void
  onAddTask: () => void
  onAddHabit: () => void
  onAddWaiting: () => void
  restoreCardLabel: (id: CardId) => string | undefined
}) {
  const t = useT()

  const CARD_LABELS: Record<BaseCardId, string> = {
    quickAdd: t.dash_quickAdd,
    stats: t.dash_stats,
    tasks: t.dash_tasks,
    character: t.dash_character,
    habits: t.dash_habits,
    growth: t.dash_growth,
    inspiration: t.inspiration_list,
    flows: t.dash_flows,
    waiting: t.card_waiting,
  }

  if (!open) return null

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed', inset: 0, zIndex: 1000,
        background: 'rgba(0,0,0,0.35)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: 'var(--color-surface)',
          borderRadius: 'var(--radius-xl)',
          border: '1px solid var(--color-border)',
          padding: '20px 24px',
          minWidth: 280,
          maxWidth: 400,
          maxHeight: 'calc(100vh - 40px)',
          overflowY: 'auto',
          boxShadow: '0 8px 32px rgba(0,0,0,0.15)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
          <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--color-text)' }}>{t.dash_cardPickerTitle}</span>
          <button
            onClick={onClose}
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-text-dim)', fontSize: 18, lineHeight: 1, padding: '0 4px' }}
          >×</button>
        </div>

        <button type="button" data-add-task-card onClick={onAddTask} style={{ width: '100%', padding: '10px 14px', marginBottom: 12, borderRadius: 'var(--radius-md)', border: '1px solid var(--color-accent)', background: 'color-mix(in srgb, var(--color-accent) 8%, var(--color-bg))', color: 'var(--color-accent)', fontWeight: 600, cursor: 'pointer', textAlign: 'left' }}>＋ {t.dash_addTaskCard}</button>
        <button type="button" data-add-habit-card onClick={onAddHabit} style={{ width: '100%', padding: '10px 14px', marginBottom: 12, borderRadius: 'var(--radius-md)', border: '1px solid var(--color-accent)', background: 'color-mix(in srgb, var(--color-accent) 8%, var(--color-bg))', color: 'var(--color-accent)', fontWeight: 600, cursor: 'pointer', textAlign: 'left' }}>＋ {t.dash_addHabitCard}</button>
        <button type="button" data-add-waiting-card onClick={onAddWaiting} style={{ width: '100%', padding: '10px 14px', marginBottom: 12, borderRadius: 'var(--radius-md)', border: '1px solid var(--color-accent)', background: 'color-mix(in srgb, var(--color-accent) 8%, var(--color-bg))', color: 'var(--color-accent)', fontWeight: 600, cursor: 'pointer', textAlign: 'left' }}>＋ {t.dash_addWaitingCard}</button>
        {hiddenCards.length === 0 ? (
          <p style={{ fontSize: 13, color: 'var(--color-text-dim)', textAlign: 'center', padding: '12px 0' }}>
            {t.dash_cardPickerEmpty}
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {hiddenCards.map((id) => (
              <button
                type="button"
                key={id}
                data-restore-card={id}
                onClick={() => onAdd(id)}
                style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  padding: '10px 14px',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--color-border)',
                  background: 'var(--color-bg)',
                  cursor: 'pointer',
                  transition: 'border-color 0.15s, background 0.15s',
                  textAlign: 'left',
                }}
                onMouseEnter={(e) => { e.currentTarget.style.borderColor = 'var(--color-accent)'; e.currentTarget.style.background = 'color-mix(in srgb, var(--color-accent) 6%, var(--color-bg))' }}
                onMouseLeave={(e) => { e.currentTarget.style.borderColor = 'var(--color-border)'; e.currentTarget.style.background = 'var(--color-bg)' }}
              >
                <span style={{ fontSize: 14, fontWeight: 500, color: 'var(--color-text)' }}>{restoreCardLabel(id) ?? CARD_LABELS[id as BaseCardId]}</span>
                <span style={{ fontSize: 12, color: 'var(--color-accent)', fontWeight: 600 }}>＋ {t.dash_restoreCard}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
