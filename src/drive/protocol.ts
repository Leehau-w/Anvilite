import { canonicalJSON } from '../mcp/version'

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
export type Row = { [key: string]: Json }
export type Rows = Record<string, Row>
export const keyOf = (table: string, id: string) => JSON.stringify([table, id])
export const same = (a: unknown, b: unknown) => a === b || (a !== undefined && b !== undefined && canonicalJSON(a) === canonicalJSON(b))
const obj = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v)
export interface Change { key: string; parents: string[]; value: Row | null }
export interface Batch { protocol: 1; workspace: string; id: string; device: string; changes: Change[] }
export interface Version { heads: string[]; value: Row | null }
export interface Conflict { key: string; heads: string[]; fields: string[]; choices: { head: string; device: string; value: Row | null }[] }
export interface Journal {
  device: string
  batches: Record<string, Batch>
  seen: Record<string, Version>
  outbox: Record<string, string | null>
  files: Record<string, string>
  cursor: string | null
  applying?: Record<string, Version>
}
export function newJournal(): Journal {
  return { device: crypto.randomUUID(), batches: {}, seen: {}, outbox: {}, files: {}, cursor: null }
}
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i
const tables = new Set(['task','habit','flow','folder','taskGroup','habitGroup','category','flowCheck','removedFlow','removedFolder','history','mindMap','inspiration','milestone'])
export function accept(j: Journal, b: Batch, workspace: string) {
  if (!b || b.protocol !== 1 || b.workspace !== workspace || !uuid.test(b.id) || !uuid.test(b.device) ||
      !Array.isArray(b.changes) || !b.changes.length) throw Error('invalid_batch')
  const keys = new Set<string>()
  for (const c of b.changes) {
    const pair = JSON.parse(c.key)
    if (!Array.isArray(pair) || pair.length !== 2 || !tables.has(pair[0]) || typeof pair[1] !== 'string' || !pair[1] ||
        keyOf(pair[0],pair[1]) !== c.key || keys.has(c.key) || !Array.isArray(c.parents) ||
        new Set(c.parents).size !== c.parents.length || c.parents.some(id => !uuid.test(id) || id === b.id) ||
        !(c.value === null || obj(c.value) && c.value.id === pair[1])) throw Error('invalid_batch')
    keys.add(c.key)
  }
  if (j.batches[b.id] && !same(j.batches[b.id], b)) throw Error('batch_collision')
  j.batches[b.id] = b
}
export function commit(j: Journal, workspace: string, changes: Change[]) {
  if (!changes.length) return
  const b: Batch = { protocol: 1, workspace, id: crypto.randomUUID(), device: j.device, changes }
  accept(j,b,workspace)
  j.outbox[b.id] = null
  for (const c of changes) j.seen[c.key] = { heads: [b.id], value: c.value }
}
export function capture(j: Journal, workspace: string, rows: Rows) {
  const changes: Change[] = []
  let conflictKeys: Set<string> | undefined
  for (const key of new Set([...Object.keys(rows), ...Object.keys(j.seen)])) {
    const before = j.seen[key]
    const value = rows[key] ?? null
    if (same(before?.value ?? null,value)) continue
    let parents = before?.heads ?? []
    if (parents.length > 1) {
      conflictKeys ??= new Set(project(j).conflicts.map(c => c.key))
      if (conflictKeys.has(key)) parents = [parents[0]]
    }
    changes.push({key,parents,value})
  }
  commit(j,workspace,changes)
}

type Value = Json | undefined
function keyed(v: Json[]): v is Row[] {
  return v.every(item => obj(item) && typeof item.id === 'string') && new Set(v.map(item => (item as Row).id)).size === v.length
}
// Check-in counters, undo receipt and its linked history are a single business change.
// Only ignore generated identities/times when every other detail agrees on this occurrence.
function equivalentProgress(a: Value, b: Value): boolean {
  if (!obj(a) || !obj(b) || !Array.isArray(a.history) || !Array.isArray(b.history)) return false
  function signature(p: Row) {
    const action = obj(p.lastAction) ? p.lastAction : null
    const receipt = action?.id ?? p.completionId
    if (typeof receipt !== 'string') return null
    const history = (p.history as Json[]).map(e => {
      if (!obj(e) || !obj(e.details) || e.details.completionId !== receipt) return e
      return { ...e, id: '', timestamp: '', details: { ...e.details, completionId: '' } }
    })
    return { ...p, history, ...(action ? { lastAction: { ...action, id: '', at: '' }, lastDueAt: '',
      ...(action.kind === 'complete' ? { lastCompletedAt: '' } : {}) } : { completionId: '', completedAt: '' }) }
  }
  const left = signature(a), right = signature(b)
  return left !== null && right !== null && same(left,right)
}

function duplicatePartial(base: Value, values: Value[]): boolean {
  if (!obj(base) || typeof base.currentCycleCount !== 'number' || !Array.isArray(base.history)) return false
  return values.length > 1 && values.every(v => obj(v) && typeof v.currentCycleCount === 'number' &&
    v.currentCycleCount > Number(base.currentCycleCount) && v.status === 'active' && same(v.history,base.history))
}

function merge(base: Value, values: Value[], field: string, conflicts: Set<string>, preferred: number): Value {
  const changed = values.filter(v => !same(v,base))
  if (!changed.length) return base
  if (field === 'progress' && duplicatePartial(base,changed)) conflicts.add(field)
  if (obj(base) && values.filter(v => !same(v,base)).length > 1 &&
      duplicatePartial(base.progress,changed.map(v => obj(v) ? v.progress : undefined))) {
    conflicts.add('progress')
  }
  if (changed.every(v => same(v,changed[0]))) return changed[0]
  if ((field === 'updatedAt' || field === 'createdAt') && changed.every(v => typeof v === 'string')) return [...changed].sort().at(field === 'updatedAt' ? -1 : 0)
  if (field === 'progress' && changed.every(v => equivalentProgress(v,changed[0]))) return changed[0]
  if (field !== 'progress' && field !== 'content' && field !== 'root') {
    if ((base == null || obj(base)) && changed.every(obj)) {
      const original = obj(base) ? base : {}
      const keys = new Set([...Object.keys(original), ...changed.flatMap(v => Object.keys(v as Row))])
      // Soft deletion concurrent with an edit requires a decision at the record level.
      if (!(base && field === '' && changed.some(v => !same((v as Row).deletedAt,original.deletedAt)) &&
            changed.some(v => same((v as Row).deletedAt,original.deletedAt)))) {
        return Object.fromEntries([...keys].flatMap(k => {
          const val = merge(original[k], values.map(v => obj(v) && Object.hasOwn(v,k) ? v[k] : undefined),
            field ? field + '.' + k : k, conflicts,preferred)
          return val === undefined ? [] : [[k,val]]
        }))
      }
    }
    if (Array.isArray(base) && keyed(base) && values.every(v => Array.isArray(v) && keyed(v))) {
      const lists = [base, ...values] as Row[][]
      const indexes = lists.map(list => new Map(list.map(v => [v.id,v])))
      const ids = new Set(lists.flatMap(list => list.map(v => v.id)))
      const merged = [...ids].sort().flatMap(id => {
        const v = merge(indexes[0].get(id), indexes.slice(1).map(m => m.get(id)),field + '[' + id + ']',conflicts,preferred)
        return v === undefined ? [] : [v as Row]
      })
      return merged.sort((a,b) => Number(a.sortOrder ?? 0)-Number(b.sortOrder ?? 0))
    }
  }
  conflicts.add(field || '*')
  return values[preferred]
}

interface Node { b: Batch; c: Change }
export function project(j: Journal) {
  const groups = new Map<string, Map<string,Node>>()
  for (const b of Object.values(j.batches)) for (const c of b.changes) {
    if (!groups.has(c.key)) groups.set(c.key,new Map())
    groups.get(c.key)!.set(b.id,{ b,c })
  }
  const versions: Record<string,Version> = {}
  const conflicts: Conflict[] = []
  for (const [key,nodes] of groups) {
    const heads = new Set(nodes.keys())
    for (const { c } of nodes.values()) for (const p of c.parents) {
      if (!nodes.has(p)) throw Error('missing_history')
      heads.delete(p)
    }
    const tips = [...heads].sort()
    // Topologically validate even components with no tips.
    const visited = new Set<string>(), active = new Set<string>()
    function visit(id: string) {
      if (visited.has(id)) return
      if (active.has(id)) throw Error('invalid_history')
      active.add(id)
      for (const parent of nodes!.get(id)!.c.parents) visit(parent)
      visited.add(id); active.delete(id)
    }
    for (const id of nodes.keys()) visit(id)
    const ancestors = (id: string) => {
      const set = new Set<string>(), queue = [id]
      while (queue.length) {
        const item = queue.pop()!
        if (set.has(item)) continue
        set.add(item); queue.push(...nodes.get(item)!.c.parents)
      }
      return set
    }
    const fields = new Set<string>()
    function combine(ids: string[], preferred: number): Row | null {
      if (!ids.length) return null
      const values = ids.map(id => nodes!.get(id)!.c.value)
      if (ids.length === 1) return values[0]
      const sets = ids.map(ancestors)
      const common = [...sets[0]].filter(id => sets.every(s => s.has(id)))
      const bases = new Set(common)
      for (const id of common) for (const parent of nodes!.get(id)!.c.parents) bases.delete(parent)
      const before = combine([...bases].sort(),0)
      return merge(before,values,'',fields,preferred) as Row | null
    }
    versions[key] = { heads: tips, value: combine(tips,0) }
    if (fields.size) conflicts.push({ key, heads: tips, fields: [...fields], choices: tips.map((head,i) =>
      ({ head, device: nodes.get(head)!.b.device, value: combine(tips,i) })) })
  }
  return { versions, conflicts }
}
