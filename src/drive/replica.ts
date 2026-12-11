import { accept, capture, commit, project, same, type Batch, type Conflict, type Journal, type Rows } from './protocol'
import type { DrivePage, DriveRequest, DriveResult } from './contract'

export interface Pending<T> { before: T; after: T; protected?: boolean }
export type Replica<T> = Journal & { transaction?: Pending<T>; backup?: Rows }
export interface ReplicaIO<T> {
  workspace: string
  read: () => Rows
  current: () => T
  protect: (before: T) => Promise<void>
  prepare: (rows: Rows) => T
  apply: (before: T, after: T) => void
  save: (j: Replica<T>) => Promise<void>
  request: (r: DriveRequest) => Promise<DriveResult>
  editing: () => boolean
  guard: () => void
}
export function resolveChoice(j: Journal,workspace: string,conflict: Conflict,head: string) {
  const current = project(j).conflicts.find(c => c.key === conflict.key)
  if (!current || !same(current.heads,conflict.heads)) throw Error('conflict_changed')
  const choice = current.choices.find(c => c.head === head)
  if (!choice) throw Error('conflict_changed')
  // Keep the previous visible baseline until this resolution is actually applied.
  const before = j.seen[conflict.key]
  commit(j,workspace,[{key:conflict.key,parents:current.heads,value:choice.value}])
  j.seen[conflict.key] = before
}

export async function exchange<T>(j: Replica<T>,io: ReplicaIO<T>) {
  const ws = io.workspace
  async function save() { io.guard(); await io.save(j); io.guard() }
  async function send(r: DriveRequest) { io.guard(); const result = await io.request(r); io.guard(); return result }
  async function captureLocal() {
    io.guard()
    const count = Object.keys(j.outbox).length
    capture(j,ws,io.read())
    if (Object.keys(j.outbox).length !== count) await save()
  }
  if (j.transaction) {
    io.guard()
    if (io.editing()) return { conflicts: [], waiting: true }
    if (!j.transaction.protected) {
      await io.protect(j.transaction.before)
      j.transaction.protected = true
      await save()
      if (io.editing()) return { conflicts: [], waiting: true }
    }
    io.apply(j.transaction.before,j.transaction.after)
    j.seen = j.applying!
    delete j.transaction; delete j.applying
    await save()
  }
  await captureLocal()
  const collect = async (page: DrivePage) => {
    for (const id of page.missing) if (Object.hasOwn(j.files,id)) throw Error('missing_history')
    for (const f of page.files) {
      const known = j.files[f.id]
      if (known && known !== f.digest) throw Error('invalid_digest')
      if (!known) {
        const b: Batch = JSON.parse(await send({op:'read',workspace:ws,file:f}) as string)
        accept(j,b,ws)
        j.files[f.id] = f.digest
      }
    }
  }
  async function full() {
    const start = await send({op:'start',workspace:ws}) as string
    if (!start) throw Error('invalid_cursor')
    const listed = new Set<string>()
    let token: string | undefined
    do {
      const p = await send({op:'list',workspace:ws,token}) as DrivePage
      await collect(p)
      for (const f of p.files) listed.add(f.id)
      token = p.next
    } while (token)
    if (Object.keys(j.files).some(id => !listed.has(id))) throw Error('missing_history')
    return start
  }
  let cursor = j.cursor ?? await full()
  let rescanned = false
  for (;;) {
    let page: DrivePage
    try { page = await send({op:'changes',workspace:ws,token:cursor}) as DrivePage }
    catch (err) {
      if (rescanned || !String(err).includes('drive_http_410')) throw err
      rescanned = true; cursor = await full(); continue
    }
    await collect(page)
    if (page.next) { cursor = page.next; continue }
    if (!page.cursor) throw Error('invalid_cursor')
    cursor = page.cursor; break
  }
  // Validate dependencies and the resulting business records before acknowledging the cursor or uploading.
  function target() {
    const p = project(j)
    const data: Rows = {}
    for (const [key,v] of Object.entries(p.versions)) if (v.value) data[key] = v.value
    return { ...p, after: io.prepare(data) }
  }
  await captureLocal()
  target()
  j.cursor = cursor
  await save()
  for (const id of Object.keys(j.outbox)) {
    if (!j.outbox[id]) {
      j.outbox[id] = await send({op:'allocate',workspace:ws}) as string
      if (!j.outbox[id]) throw Error('invalid_file')
      await save()
    }
    const file = j.outbox[id]!
    const hash = await send({op:'create',workspace:ws,id:file,content:JSON.stringify(j.batches[id])}) as string
    j.files[file] = hash; delete j.outbox[id]
    await save()
  }
  // Network I/O and IDB commits yield to the editor. Re-read at the final write boundary.
  io.guard()
  const outgoing = Object.keys(j.outbox).length
  capture(j,ws,io.read())
  if (Object.keys(j.outbox).length !== outgoing) {
    await save()
    return { conflicts: project(j).conflicts, waiting: true }
  }
  const next = target()
  const before = io.current()
  if (!same(before,next.after)) {
    if (io.editing()) return { conflicts: next.conflicts, waiting: true }
    await io.protect(before)
    io.guard()
    if (!same(before,io.current()) || io.editing()) return {conflicts:next.conflicts,waiting:true}
    j.transaction = { before,after:next.after,protected:true }; j.applying = next.versions
    await save()
    if (!same(before,io.current()) || io.editing()) {
      delete j.transaction; delete j.applying
      await save()
      return { conflicts: next.conflicts, waiting: true }
    }
    io.apply(before,next.after)
    delete j.transaction; delete j.applying
  }
  j.seen = next.versions
  await save()
  return { conflicts: next.conflicts, waiting:false }
}
