import { beforeEach, expect, it, vi, afterEach } from 'vitest'
import { accept, capture, keyOf, newJournal, project, type Journal, type Rows } from './protocol'
import { exchange, resolveChoice, type Replica } from './replica'
import type { DriveRequest } from './contract'
import { readRows, prepare, applySlice, currentSlices, type Slices } from './storeData'
import { useHabitStore } from '../stores/habitStore'
import { useSOPStore } from '../stores/sopStore'
import { useTaskStore } from '../stores/taskStore'
import { useMindMapStore } from '../stores/mindMapStore'
import { useInspirationStore } from '../stores/inspirationStore'
import { useGrowthEventStore } from '../stores/growthEventStore'

const ws = 'synthetic-workspace', key = keyOf('task','one')
const initial: Rows = { [key]: {id:'one',title:'original',description:'',subTasks:[]} }
function copy<T>(v: T): T { return JSON.parse(JSON.stringify(v)) }
class Cloud {
  files = new Map<string,string>()
  offline = false
  lostReply = false
  expire = false
  async request(r: DriveRequest) {
    if (this.offline) throw Error('offline')
    switch (r.op) {
      case 'allocate': return crypto.randomUUID()
      case 'start': return String(this.files.size)
      case 'list': case 'changes': {
        if (this.expire && r.op === 'changes') { this.expire=false; throw Error('drive_http_410') }
        const ids = [...this.files.keys()]
        const offset = Number(r.token ?? 0)
        const page = ids.slice(offset,offset+2)
        return {files:page.map(id => ({id,digest:id})),missing:[],
          ...(offset+page.length < ids.length ? {next:String(offset+page.length)} : {cursor:String(ids.length)})}
      }
      case 'read': return this.files.get(r.file.id)!
      case 'create':
        if (this.files.has(r.id)) expect(this.files.get(r.id)).toBe(r.content)
        this.files.set(r.id,r.content)
        if (this.lostReply) { this.lostReply=false; throw Error('timeout') }
        return r.id
      default: throw Error('unexpected')
    }
  }
}
function desktop(cloud: Cloud,rows: Rows = {}) {
  const d = { rows:copy(rows),disk:newJournal() as Replica<Rows>,editing:false,failApply:false,
    protect:async (_before: Rows) => {},
    async sync() {
      const j = copy(d.disk)
      return exchange(j,{workspace:ws,read:()=>copy(d.rows),current:()=>copy(d.rows),prepare:copy,
        request:r => cloud.request(r),protect:before=>d.protect(copy(before)),save:async v => {d.disk=copy(v)},guard:()=>{},editing:()=>d.editing,
        apply:(_before,after)=>{ if (d.failApply) throw Error('interrupted'); d.rows=copy(after) }})
    } }
  return d
}
it('merges disjoint offline fields and independent child insertions after restart in either order',async () => {
  const cloud = new Cloud(), a=desktop(cloud,initial), b=desktop(cloud)
  await a.sync(); await b.sync()
  a.rows[key].title='from A'; a.rows[key].subTasks=[{id:'a',title:'A'}]
  b.rows[key].description='from B'; b.rows[key].subTasks=[{id:'b',title:'B'}]
  cloud.offline=true
  await expect(a.sync()).rejects.toThrow('offline'); await expect(b.sync()).rejects.toThrow('offline')
  expect(Object.keys(a.disk.outbox)).toHaveLength(1)
  const fresh=desktop(cloud,b.rows); fresh.disk=copy(b.disk)
  cloud.offline=false
  await fresh.sync(); await a.sync(); await fresh.sync()
  expect(a.rows).toEqual(fresh.rows)
  expect(a.rows[key]).toMatchObject({title:'from A',description:'from B',subTasks:[{id:'a'},{id:'b'}]})
})
it('retains competing titles, merges other fields and replicates an explicit resolution',async () => {
  const cloud=new Cloud(),a=desktop(cloud,initial),b=desktop(cloud)
  await a.sync(); await b.sync()
  a.rows[key].title='A'; b.rows[key].title='B'; b.rows[key].description='keep'
  await a.sync(); const {conflicts}=await b.sync(); await a.sync()
  expect(conflicts[0].fields).toEqual(['title'])
  const c=conflicts[0]; const chosen=c.choices.find(v=>v.value?.title==='B')!
  resolveChoice(b.disk,ws,c,chosen.head)
  expect((await b.sync()).conflicts).toHaveLength(0); await a.sync()
  expect(a.rows[key]).toMatchObject({title:'B',description:'keep'})
  expect(() => resolveChoice(b.disk,ws,c,chosen.head)).toThrow('conflict_changed')
})
it('preserves delete versus edit and both nonempty devices on first pairing',async () => {
  const cloud=new Cloud(),a=desktop(cloud,initial),extra=keyOf('task','local')
  const b=desktop(cloud,{[extra]:{id:'local',title:'other'}})
  await a.sync(); await b.sync(); await a.sync(); expect(Object.keys(a.rows)).toHaveLength(2)
  delete a.rows[key]; b.rows[key].title='offline'
  await a.sync(); const result=await b.sync()
  expect(result.conflicts[0].choices.map(c=>c.value?.title ?? null).sort()).toEqual([null,'offline'].sort())
})
it('reuses the preallocated file ID after a lost reply, and refuses missing history on rescan',async () => {
  const cloud=new Cloud(),a=desktop(cloud,initial)
  cloud.lostReply=true
  await expect(a.sync()).rejects.toThrow('timeout')
  expect(Object.values(a.disk.outbox)).toEqual([...cloud.files.keys()])
  await a.sync(); await a.sync(); expect(cloud.files.size).toBe(1)
  cloud.expire=true; await a.sync()
  cloud.files.clear(); cloud.expire=true
  await expect(a.sync()).rejects.toThrow('missing_history'); expect(a.rows).toEqual(initial)
})
it('defers open drafts and replays the persisted local transaction after interruption',async () => {
  const cloud=new Cloud(),a=desktop(cloud,initial),b=desktop(cloud)
  await a.sync(); b.editing=true
  expect((await b.sync()).waiting).toBe(true); expect(b.rows).toEqual({})
  b.editing=false; b.failApply=true; await expect(b.sync()).rejects.toThrow('interrupted')
  const recovered=desktop(cloud); recovered.disk=copy(b.disk)
  await recovered.sync(); expect(recovered.rows).toEqual(initial); expect(recovered.disk.transaction).toBeUndefined()
})
function importBatches(to: Journal,from: Journal) {
  for (const b of Object.values(from.batches).reverse()) { accept(to,b,ws); accept(to,b,ws) }
}
function restore(s: Slices) {
  for (const k of Object.keys(s) as (keyof Slices)[]) applySlice(k,copy(s[k]))
}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-10T12:00:00'))
  useMindMapStore.setState({maps:[],selectedMapId:null});useInspirationStore.setState({inspirations:[]})
  useHabitStore.setState({habits:[]}); useTaskStore.setState({tasks:[]}); useGrowthEventStore.setState({events:[]})
})
afterEach(() => vi.useRealTimers())
it.each(['habit','task'] as const)('two independent %s completions produce one valid receipt and one undo',kind => {
  let id: string
  if (kind==='task') id=useTaskStore.getState().addTask({title:'Same task'}).id
  else {
    const h=useHabitStore.getState()
    h.addHabit({title:'Same habit',category:'other',difficulty:2,repeatType:'daily',startDate:'2026-12-01',endDate:null,
      targetCount:2} as Parameters<typeof h.addHabit>[0])
    id=useHabitStore.getState().habits[0].id
  }
  const baseline=copy(currentSlices()),a=newJournal()
  capture(a,ws,readRows()); const b=copy(a); b.device=crypto.randomUUID()
  for (const j of [a,b]) {
    restore(baseline); vi.advanceTimersByTime(2100)
    if (kind==='habit') {
      expect(useHabitStore.getState().completeHabit(id)?.partial).toBe(true)
      capture(j,ws,readRows())
      expect(useHabitStore.getState().completeHabit(id)?.partial).toBe(false)
    } else useTaskStore.getState().completeTask(id)
    capture(j,ws,readRows())
  }
  importBatches(a,b); importBatches(b,a)
  const result=project(a)
  expect(project(b)).toEqual(result); expect(result.conflicts).toEqual([])
  const rows=Object.fromEntries(Object.entries(result.versions).flatMap(([k,v])=>v.value?[[k,v.value]]:[]))
  restore(prepare(rows)); expect(useGrowthEventStore.getState().events).toHaveLength(1)
  if (kind==='habit') {
    const h=useHabitStore.getState().habits[0]; expect(h.totalCompletions).toBe(1)
    expect(useHabitStore.getState().undoComplete(id,h.lastAction!.id)).toBe(true)
    expect(useHabitStore.getState().habits[0].totalCompletions).toBe(0)
  } else useTaskStore.getState().undoComplete(id)
  expect(useGrowthEventStore.getState().events).toHaveLength(0)
})

it('merges workflow step edits and independent execution checks by stable IDs',async () => {
  const cloud=new Cloud(), sop=useSOPStore.getState(), folder=sop.addFolder('Synthetic')
  const steps=['a','b'].map((id,sortOrder)=>({id,title:id,content:null,time:null,sortOrder,childSteps:[]}))
  const id=sop.addSOP({title:'Flow',displayStyle:'bullet',folderId:folder,steps,isSystem:false})
  const a=desktop(cloud,readRows()), b=desktop(cloud)
  await a.sync(); await b.sync()
  const field=keyOf('flow',id)
  for (const [idx,d] of [a,b].entries()) {
    restore(prepare(d.rows))
    const flow=useSOPStore.getState().sops.find(f=>f.id===id)!
    sop.updateSOP(id,{steps:flow.steps.map((s,i)=>i===idx?{...s,title:'edited '+idx}:s)})
    sop.toggleExecutionCheck(id,steps[idx].id)
    d.rows=readRows()
  }
  await b.sync(); expect((await a.sync()).conflicts).toEqual([]); await b.sync()
  expect(a.rows[field]).toEqual(b.rows[field]); restore(prepare(a.rows))
  expect(useSOPStore.getState().executionChecks[id].sort()).toEqual(['a','b'])
  expect(useSOPStore.getState().sops.find(s=>s.id===id)?.steps.map(s=>s.title)).toEqual(['edited 0','edited 1'])
})
it('does not overwrite a local edit made while remote data is being downloaded',async () => {
  const cloud=new Cloud(),a=desktop(cloud,initial),b=desktop(cloud)
  await a.sync(); await b.sync()
  a.rows[key].title='remote'; await a.sync()
  const send=cloud.request.bind(cloud)
  cloud.request=async r=>{
    if(r.op==='read') b.rows[key].description='typed during fetch'
    return send(r)
  }
  await b.sync(); await a.sync()
  expect(a.rows[key]).toMatchObject({title:'remote',description:'typed during fetch'})
})

it('keeps ambiguous offline partial check-ins visible for an explicit choice',async()=>{
  const cloud=new Cloud(), k=keyOf('habit','daily')
  const a=desktop(cloud,{[k]:{id:'daily',progress:{currentCycleCount:0,status:'active',history:[]}}}), b=desktop(cloud)
  await a.sync(); await b.sync()
  for(const d of [a,b]) d.rows[k].progress={currentCycleCount:1,status:'active',history:[]}
  await a.sync()
  const {conflicts}=await b.sync()
  expect(conflicts[0].fields).toEqual(['progress'])
  expect(conflicts[0].choices).toHaveLength(2)
  resolveChoice(b.disk,ws,conflicts[0],conflicts[0].choices[0].head)
  expect((await b.sync()).conflicts).toEqual([])
})

it('holds remote data if the local checkpoint cannot be written, then protects the latest edit on retry',async()=>{
  const cloud=new Cloud(),a=desktop(cloud,initial),b=desktop(cloud)
  await a.sync();await b.sync()
  a.rows[key].title='remote';await a.sync()
  b.rows[key].description='local draft'
  b.protect=async()=>{throw Error('disk_full')}
  await expect(b.sync()).rejects.toThrow('disk_full')
  expect(b.rows[key]).toMatchObject({title:'original',description:'local draft'})
  const saved: Rows[]=[]
  b.protect=async before=>{saved.push(copy(before))}
  await b.sync()
  expect(saved.at(-1)?.[key]).toMatchObject({title:'original',description:'local draft'})
  expect(b.rows[key]).toMatchObject({title:'remote',description:'local draft'})
})
it('rechecks edits made during checkpoint write before applying remote data',async()=>{
  const cloud=new Cloud(),a=desktop(cloud,initial),b=desktop(cloud)
  await a.sync(); await b.sync(); a.rows[key].title='remote';await a.sync()
  b.protect=async()=>{b.rows[key].description='typed while writing to disk'}
  expect((await b.sync()).waiting).toBe(true)
  expect(b.rows[key].title).toBe('original')
  const snapshots:Rows[]=[]
  b.protect=async before=>{snapshots.push(before)}
  await b.sync()
  expect(snapshots.at(-1)?.[key].description).toBe('typed while writing to disk')
  expect(b.rows[key]).toMatchObject({title:'remote',description:'typed while writing to disk'})
})

it('adds personal records to an existing journal and preserves device selections and local revision guards',async()=>{
  const cloud=new Cloud(), first=desktop(cloud), second=desktop(cloud)
  first.rows=readRows()
  await first.sync()
  await second.sync()
  const blank=currentSlices()
  const map=useMindMapStore.getState().createMap('Project')!
  useInspirationStore.getState().addInspiration('Offline idea')
  useGrowthEventStore.getState().addEvent({type:'custom_milestone',title:'Shipped',isMilestone:true,details:{}})
  first.rows=readRows()
  await first.sync()
  await second.sync()
  restore(blank)
  restore(prepare(second.rows))
  expect(useInspirationStore.getState().inspirations[0].content).toEqual('Offline idea')
  expect(useGrowthEventStore.getState().events.map(e=>e.title)).toEqual(['Shipped'])
  const local=useMindMapStore.getState().maps[0]
  expect(local.root).toEqual(map.root)
  const mapKey=keyOf('mindMap',map.id)
  const editRoot=(rows:Rows,title:string)=>{rows[mapKey].root={id:map.root.id,topic:title}}
  editRoot(first.rows,'Computer');editRoot(second.rows,'Phone')
  await first.sync()
  const {conflicts}=await second.sync()
  expect(conflicts).toHaveLength(1)
  expect(conflicts[0].fields).toContain('root')
  const choice=conflicts[0].choices.find(c=>JSON.stringify(c.value?.root).includes('Phone'))!
  resolveChoice(second.disk,ws,conflicts[0],choice.head)
  await second.sync();await first.sync()
  expect(first.rows).toEqual(second.rows)
  const next=prepare(second.rows)
  restore(next)
  expect(useMindMapStore.getState().maps[0].revision).toBe(local.revision+1)
  expect(useMindMapStore.getState().updateMapTree(map.id,local.root,local.revision)).toBe(false)
  expect(readRows()).toEqual(second.rows)
})
