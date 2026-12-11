import { useEffect, useState } from 'react'
import { ListChecks, Repeat2, ListTree, RefreshCw, Menu, Plus, Check } from 'lucide-react'
import { useT } from '@/i18n'
import { useTaskStore } from '@/stores/taskStore'
import { useHabitStore } from '@/stores/habitStore'
import { useSOPStore } from '@/stores/sopStore'
import { useSettingsStore } from '@/stores/settingsStore'
import type { Task } from '@/types/task'
import type { Habit } from '@/types/habit'
import type { SOPStep } from '@/types/sop'
import type { JSONContent } from '@tiptap/react'
import { TaskDrawer } from '@/components/tasks/TaskDrawer'
import { HabitDrawer } from '@/components/dashboard/HabitDrawer'
import { HabitDuration } from '@/components/dashboard/HabitDuration'
import { categoryDisplay } from '@/utils/area'
import { getTodayString } from '@/utils/time'
import { isTaskVisibleOnDashboard, sortTasksInGroup } from '@/utils/task'
import { taskPriorityBackground } from '@/utils/taskPriority'
import { canUndoHabitAction, refreshHabitCycle } from '@/utils/habitCycle'
import { isHabitDueToday } from '@/engines/habitEngine'
import { startDateWatcher } from '@/utils/dateWatcher'
import { resolveSOPLibrary, flowsInFolder } from '@/utils/sopLibrary'
import { SyncPage } from './SyncPage'
import { Workspace, type WorkspacePage } from './Workspace'

function Tasks() {
  const t=useT()
  const tasks=useTaskStore(s=>s.tasks)
  const [filter,setFilter]=useState<'today'|'todo'|'waiting'|'done'>('todo')
  const [editor,setEditor]=useState<Task|null|undefined>()
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{
    if (filter!=='today') return
    const tick=()=>setNow(Date.now())
    tick()
    const timer=window.setInterval(tick,30000)
    document.addEventListener('visibilitychange',tick)
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',tick)}
  },[filter])
  const shown=sortTasksInGroup(tasks.filter(x=>{
    if (x.deletedAt || x.isHidden) return false
    const pending=x.status==='todo' || x.status==='doing'
    if (filter==='today') return pending && isTaskVisibleOnDashboard(x,now) && (x.status==='doing' || !!x.dueDate && x.dueDate<=getTodayString())
    return filter==='todo' ? pending : x.status===filter
  }))
  return <>
    <header><h1>{t.sidebar_tasks}</h1><button className="add" aria-label={t.taskDrawer_createTitle} onClick={()=>setEditor(null)}><Plus/></button></header>
    <div className="segments">{(['today','todo','waiting','done'] as const).map(k=>
      <button aria-pressed={filter===k} key={k} onClick={()=>setFilter(k)}>{k==='today'?t.task_today:t[`tasklist_${k}`]}</button>)}</div>
    {!shown.length && <p className="empty">{t.mobile.noTasks}</p>}
    {shown.map(task=><article key={task.id} style={{background:taskPriorityBackground(task.priority,task.status==='done',task.backgroundColor)}}>
      <div className="item-head"><button className="item-name" onClick={()=>setEditor(task)}>{task.title}</button>
        <button className="check" aria-label={task.status==='done'?t.common_undo:t.mobile.finish} aria-pressed={task.status==='done'}
          onClick={()=>{const s=useTaskStore.getState(); if(task.status==='done') s.undoComplete(task.id); else s.completeTask(task.id)}}><Check size={19}/></button></div>
      <div className="item-foot"><span>{categoryDisplay(task.category,t)} · {t[`priority_${task.priority}`]}{task.dueDate && ' · '+task.dueDate}</span>
      {task.status!=='done' && <button onClick={()=>{const s=useTaskStore.getState(); if(task.status==='waiting') s.resumeWaitingTask(task.id); else s.waitTask(task.id)}}>
        {task.status==='waiting'?t.task_resumeWaiting:t.task_waitingAction}</button>}</div>
    </article>)}
    {editor!==undefined && <TaskDrawer open editTask={editor} onClose={()=>setEditor(undefined)}/>}
  </>
}

function Habits() {
  const t=useT()
  const habits=useHabitStore(s=>s.habits)
  const [editor,setEditor]=useState<Habit|null|undefined>()
  const [all,setAll]=useState(false)
  const shown=habits.filter(h=>!h.isHidden && !h.deletedAt && !['archived','mastered'].includes(h.status) && (all || h.status!=='paused' && isHabitDueToday(h)))
  return <>
    <header><h1>{t.tasklist_tabHabits}</h1><button className="add" aria-label={t.habitDrawer_createTitle} onClick={()=>setEditor(null)}><Plus/></button></header>
    <div className="segments"><button aria-pressed={!all} onClick={()=>setAll(false)}>{t.task_today}</button>
      <button aria-pressed={all} onClick={()=>setAll(true)}>{t.tasklist_all}</button></div>
    {!shown.length && <p className="empty">{t.mobile.noHabits}</p>}
    {shown.map(h=><article key={h.id}>
      <div className="item-head"><HabitDuration habit={h}/><button onClick={()=>setEditor(h)}>{t.common_edit}</button></div>
      <div className="item-foot"><span>{categoryDisplay(h.category,t)} · {h.lastAction?.kind==='skip' && h.status==='completed_today' ? t.mobile.skipped : t.mobile.habitStatus[h.status]}</span>
        <div className="actions">{canUndoHabitAction(h) && <button onClick={()=>useHabitStore.getState().undoComplete(h.id,h.lastAction?.id)}>{t.common_undo}</button>}
        {h.status==='active' && isHabitDueToday(h) && <><button onClick={()=>useHabitStore.getState().skipHabit(h.id)}>{t.mobile.skip}</button>
          <button className="primary" onClick={()=>useHabitStore.getState().completeHabit(h.id)}>{t.mobile.checkIn}{h.targetCount>1?' '+h.currentCycleCount+'/'+h.targetCount:''}</button></>}</div>
      </div></article>)}
    {editor!==undefined && <HabitDrawer open editHabit={editor} onClose={()=>setEditor(undefined)}/>}
  </>
}

function plainText(node:JSONContent):string {
  if (node.text) return node.text
  return (node.content ?? []).map(plainText).join(node.type==='doc'?'\n':'')
}
function Steps({flow,steps,checks}:{flow:string;steps:SOPStep[];checks:string[]}) {
  return <ul className="steps">{steps.map(step=><li key={step.id}><label><input type="checkbox" checked={checks.includes(step.id)}
    onChange={()=>useSOPStore.getState().toggleExecutionCheck(flow,step.id)}/><span>{step.time && step.time+' · '}{step.title}</span></label>
    {step.content && <p>{plainText(step.content)}</p>}
    {!!step.childSteps.length && <Steps flow={flow} steps={step.childSteps} checks={checks}/>}</li>)}</ul>
}
function Flows() {
  const t=useT(), state=useSOPStore(), lang=useSettingsStore(s=>s.settings.language)
  const library=resolveSOPLibrary(state,lang)
  return <><header><h1>{t.sidebar_sop}</h1></header>
    {!library.sops.length && <p className="empty">{t.mobile.noFlows}</p>}
    {library.folders.map(folder=>{
      const flows=flowsInFolder(library.sops,folder.id)
      return flows.length>0 && <section key={folder.id}><h2>{folder.name}</h2>
        {flows.map(flow=><details className="flow" key={flow.id}><summary>{flow.title}</summary>
          <Steps flow={flow.id} steps={flow.steps} checks={state.executionChecks[flow.id] ?? []}/></details>)}</section>
    })}</>
}
export function App() {
  const t=useT(), lang=useSettingsStore(s=>s.settings.language)
  const [tab,setTab]=useState<'tasks'|'habits'|'flows'|'sync'|'more'>('tasks')
  const [page,setPage]=useState<WorkspacePage>('menu')
  useEffect(()=>{
    function refresh() {
      const s=useHabitStore.getState()
      if (s.habits.some(h=>JSON.stringify(refreshHabitCycle(h))!==JSON.stringify(h))) s.resetDailyHabits()
    }
    refresh()
    return startDateWatcher(refresh)
  },[])
  useEffect(()=>{document.documentElement.lang=lang},[lang])
  useEffect(() => {
    function goBack(event: Event) {
      if (event.defaultPrevented) return
      const layers = document.querySelectorAll<HTMLElement>('[aria-modal="true"], [data-app-drawer]')
      const layer = layers[layers.length - 1]
      if (layer) {
        event.preventDefault()
        layer.querySelector<HTMLButtonElement>('[data-back-dismiss]')?.click()
      } else if (tab === 'more' && page !== 'menu') {
        event.preventDefault()
        setPage('menu')
      } else if (tab !== 'tasks') {
        event.preventDefault()
        setTab('tasks')
      }
    }
    window.addEventListener('anvilite-back', goBack)
    return () => window.removeEventListener('anvilite-back', goBack)
  }, [tab, page])
  const tabs=[{id:'tasks',label:t.sidebar_tasks,Icon:ListChecks},{id:'habits',label:t.tasklist_tabHabits,Icon:Repeat2},
    {id:'flows',label:t.sidebar_sop,Icon:ListTree},{id:'sync',label:t.mobile.sync,Icon:RefreshCw},{id:'more',label:t.mobile.more,Icon:Menu}] as const
  return <div className="phone"><main key={tab} className={tab==='more'?'workspace-main':undefined}>{tab==='tasks'?<Tasks/>:tab==='habits'?<Habits/>:tab==='flows'?<Flows/>:tab==='sync'?<SyncPage/>:<Workspace page={page} open={setPage}/>}</main>
    <nav>{tabs.map(({id,label,Icon})=><button key={id} aria-current={id===tab?'page':undefined} onClick={()=>{if(id==='more' && tab==='more') setPage('menu');setTab(id)}}><Icon size={21}/>{label}</button>)}</nav>
  </div>
}
