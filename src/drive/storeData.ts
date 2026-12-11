import { useTaskStore } from '../stores/taskStore'
import { useHabitStore } from '../stores/habitStore'
import { useSOPStore } from '../stores/sopStore'
import { useInspirationStore } from '../stores/inspirationStore'
import { useMindMapStore } from '../stores/mindMapStore'
import type { MindMapDocument } from '../types/mindMap'
import type { Inspiration } from '../types/inspiration'
import { isManualActivityEvent } from '../utils/activityHistory'
import { useAreaStore } from '../stores/areaStore'
import { useGrowthEventStore } from '../stores/growthEventStore'
import { buildExportPayload, validateStoreSlices } from '../utils/dataExport'
import { keyOf, same, type Row, type Rows } from './protocol'

const shared = ['status','actualMinutes','timerStartedAt','timerAccumulated']
const taskProgress = [...shared,'completionId','completionReturnStatus','completedAt','xpReward']
const habitProgress = [...shared,'lastAction','cycleKey','currentCycleCount','lastCompletedAt','lastDueAt',
  'consecutiveCount','totalCompletions','weeklyCompletionCount','toleranceCharges','toleranceNextAt','lastMissCheckDate']
const isLinked = (type: string) => ['task_complete','habit_complete','habit_skip','habit_miss'].includes(type)
export function readRows(): Rows {
  const rows: Rows = {}
  const add = (table: string, item: { id: string }) => { rows[keyOf(table,item.id)] = JSON.parse(JSON.stringify(item)) }
  const events = useGrowthEventStore.getState().events
  const linked = new Map<string,typeof events>()
  for (const e of events) {
    if (!e.details.entityId || !isLinked(e.type)) {
      if (isManualActivityEvent(e)) add('milestone',e)
      continue
    }
    const key = keyOf(e.type === 'task_complete' ? 'task' : 'habit',e.details.entityId)
    if (!linked.has(key)) linked.set(key,[])
    linked.get(key)!.push(e)
  }
  for (const [table,records,fields] of [
    ['task',useTaskStore.getState().tasks,taskProgress],['habit',useHabitStore.getState().habits,habitProgress],
  ] as const) for (const record of records) {
    add(table,record)
    const key = keyOf(table,record.id), row = rows[key]
    const history = [...(linked.get(key) ?? [])].sort((a,b) => a.id.localeCompare(b.id))
    const progress: Row = { history: JSON.parse(JSON.stringify(history)) }
    for (const field of fields) if (Object.hasOwn(row,field)) { progress[field] = row[field]; delete row[field] }
    row.progress = progress
    linked.delete(key)
  }
  for (const list of linked.values()) for (const e of list) add('history',e)
  for (const record of useTaskStore.getState().customTaskGroups) add('taskGroup',record)
  for (const record of useHabitStore.getState().customHabitGroups) add('habitGroup',record)
  for (const record of useAreaStore.getState().areas) add('category',record)
  for (const {revision: _revision,...doc} of useMindMapStore.getState().maps) add('mindMap',doc)
  useInspirationStore.getState().inspirations.forEach((idea,position) => {
    const row = {...idea,position}
    add('inspiration',row)
  })
  const sop = useSOPStore.getState()
  for (const record of sop.folders) add('folder',record)
  for (const record of sop.sops) add('flow',record)
  for (const id of sop.deletedSystemFolderIds) add('removedFolder',{ id })
  for (const id of sop.deletedSystemSOPIds) add('removedFlow',{ id })
  for (const [flow,checks] of Object.entries(sop.executionChecks)) for (const id of checks) add('flowCheck',{ id: keyOf(flow,id) })
  return rows
}

export function prepare(rows: Rows) {
  const groups = new Map<string, Row[]>()
  function put(table: string,row: Row) {
    if (!groups.has(table)) groups.set(table,[])
    groups.get(table)!.push(row)
  }
  for (const [key,row] of Object.entries(rows)) {
    const [table,id] = JSON.parse(key)
    if (row.id !== id) throw Error('invalid_record')
    if (table !== 'task' && table !== 'habit') { put(table,row); continue }
    const { progress,...record } = row
    if (!progress || typeof progress !== 'object' || Array.isArray(progress) || !Array.isArray(progress.history)) throw Error('invalid_record')
    const { history,...fields } = progress
    const allowed = table === 'task' ? taskProgress : habitProgress
    if (Object.keys(fields).some(key => !allowed.includes(key))) throw Error('invalid_record')
    for (const e of history) {
      const event = e as Row, details = event?.details as Row
      if (!details || details.entityId !== id || !isLinked(String(event.type)) ||
          (event.type === 'task_complete') !== (table === 'task')) throw Error('invalid_record')
      put('history',event)
    }
    put(table,{ ...record,...fields })
  }
  const get = <T>(table: string) => (groups.get(table) ?? []) as T[]
  const ids = (table: string) => get<{id:string}>(table).map(v => v.id)
  const sop = useSOPStore.getState()
  const executionChecks: Record<string,string[]> = Object.create(null)
  for (const key of ids('flowCheck')) {
    const pair = JSON.parse(key)
    if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(id => typeof id === 'string')) throw Error('invalid_record')
    ;(executionChecks[pair[0]] ??= []).push(pair[1])
  }
  const data = buildExportPayload().data
  for (const e of get<Row>('history')) {
    const details = e.details as Row
    if (!details || typeof details.entityId !== 'string' || !isLinked(String(e.type))) throw Error('invalid_record')
  }
  const maps = useMindMapStore.getState()
  const localMaps = new Map(maps.maps.map(map => [map.id,map]))
  const documents = get<Omit<MindMapDocument,'revision'>>('mindMap').map(doc => {
    const local = localMaps.get(doc.id)
    if (!local) return {...doc,revision:0}
    // Each device owns its revision counter. A remote edit invalidates stale local drafts.
    const {revision,...working} = local
    return same(doc,working) ? local : {...doc,revision:revision+1}
  })
  const ideas = get<Inspiration & {position:number}>('inspiration')
  if (ideas.some(idea=>!Number.isSafeInteger(idea.position) || idea.position<0)) throw Error('invalid_record')
  const personal = get<typeof data.growthEvents.events[number]>('milestone')
  if (personal.some(e=>!e.details || !isManualActivityEvent(e) || e.details.entityId && isLinked(e.type))) throw Error('invalid_record')
  const slices = {
    mindMaps:{maps:documents,selectedMapId:documents.some(m=>m.id===maps.selectedMapId) ? maps.selectedMapId : documents[0]?.id ?? null},
    inspirations:{inspirations:ideas.sort((a,b)=>a.position-b.position || a.id.localeCompare(b.id)).map(({position:_position,...idea})=>idea)},
    tasks: { tasks: get<typeof data.tasks.tasks[number]>('task'), customTaskGroups: get<typeof data.tasks.customTaskGroups[number]>('taskGroup') },
    habits: { habits: get<typeof data.habits.habits[number]>('habit'), customHabitGroups: get<typeof data.habits.customHabitGroups[number]>('habitGroup') },
    areas: { areas: get<typeof data.areas.areas[number]>('category') },
    sops: { folders: get<typeof sop.folders[number]>('folder'), sops: get<typeof sop.sops[number]>('flow'),
      deletedSystemFolderIds: ids('removedFolder'), deletedSystemSOPIds: ids('removedFlow'), executionChecks },
    growthEvents: { events: [...data.growthEvents.events.filter(e => (!e.details.entityId || !isLinked(e.type)) && !isManualActivityEvent(e)), ...personal,
      ...get<typeof data.growthEvents.events[number]>('history')].sort((a,b) => b.timestamp.localeCompare(a.timestamp) || a.id.localeCompare(b.id)) },
  }
  const error = validateStoreSlices({ ...data,...slices })
  if (error) throw Error(error)
  return slices
}
export type Slices = ReturnType<typeof prepare>
export function currentSlices(): Slices {
  const { tasks,customTaskGroups } = useTaskStore.getState(), { habits,customHabitGroups } = useHabitStore.getState()
  const { folders,sops,deletedSystemFolderIds,deletedSystemSOPIds,executionChecks } = useSOPStore.getState()
  const {maps,selectedMapId} = useMindMapStore.getState()
  return { mindMaps:{maps,selectedMapId},inspirations:{inspirations:useInspirationStore.getState().inspirations},tasks: { tasks,customTaskGroups }, habits: { habits,customHabitGroups }, areas: { areas: useAreaStore.getState().areas },
    sops: { folders,sops,deletedSystemFolderIds,deletedSystemSOPIds,executionChecks }, growthEvents: { events: useGrowthEventStore.getState().events } }
}
export function applySlice<K extends keyof Slices>(key: K, value: Slices[K]) {
  switch (key) {
    case 'mindMaps': useMindMapStore.setState(value as Slices['mindMaps']); break
    case 'inspirations': useInspirationStore.setState(value as Slices['inspirations']); break
    case 'tasks': useTaskStore.setState(value as Slices['tasks']); break
    case 'habits': useHabitStore.setState(value as Slices['habits']); break
    case 'areas': useAreaStore.setState(value as Slices['areas']); break
    case 'sops': useSOPStore.setState(value as Slices['sops']); break
    case 'growthEvents': useGrowthEventStore.setState(value as Slices['growthEvents']); break
  }
}
export function subscribeRows(notify: () => void) {
  const off = [useTaskStore,useHabitStore,useAreaStore,useSOPStore,useGrowthEventStore,useMindMapStore,useInspirationStore].map(store => store.subscribe((s,p) => {
    if (s !== p) notify()
  }))
  return () => off.forEach(fn => fn())
}
