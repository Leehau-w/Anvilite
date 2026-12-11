import { syncPlatform } from './platform'
import { assertAccountBindingCurrent, getBoundAccountId, isAccountBindingCurrent } from '../stores/accountManager'
import { getAutoSync, setAutoSync } from '../utils/dataSync'
import { adoptExistingDriveLink, getSyncMethod, rememberSyncMethod, type SyncMethod } from '../utils/syncMethod'
import type { DriveLink, DriveRequest, DriveSetup } from './contract'
import { newJournal, same, type Conflict } from './protocol'
import { buildExportPayload, serializeExportData, subscribeExportData, parseImportText, applyImportPayload, type ExportData } from '../utils/dataExport'
import { pauseForRecovery, clearRecoveryPause, recoveryPaused, writeLatest, protectBeforeWrite, readRecovery, recoveryRestoreKey, localEditKey } from './localRecovery'
import { abandonPendingRemoteWrites, loadReplica, saveReplica } from './database'
import { exchange, resolveChoice } from './replica'
import { readRows, prepare, currentSlices, applySlice, subscribeRows, type Slices } from './storeData'

type Phase = 'paused' | 'off' | 'working' | 'ready' | 'waiting' | 'error'
interface Status { setup: DriveSetup | null; device: string; link: DriveLink | null; phase: Phase; error: string; pending: number; conflicts: Conflict[]; last: number }
let status: Status = {setup:null,device:'',link:null,phase:'off',error:'',pending:0,conflicts:[],last:0}
const listeners = new Set<() => void>()
export const getDriveStatus = () => status
export function observeDrive(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } }
function update(patch: Partial<Status>) { status = {...status,...patch}; listeners.forEach(fn => fn()) }
const account = getBoundAccountId()
const key = (link: DriveLink) => JSON.stringify([account,link.workspace,link.folder])
const request = (r: DriveRequest) => syncPlatform()!.drive!(account,r)
let timer: ReturnType<typeof setTimeout>, retries = 0, applying = false, inFlight = false, again = false
function editing() {
  return !!document.querySelector('form[data-task-drawer], [data-drive-draft], [contenteditable="true"], [role="dialog"]:not([data-settings-modal])') ||
    !!document.activeElement?.matches('textarea,input:not([type="button"]):not([type="checkbox"]):not([readonly])')
}
function schedule(delay: number) {
  clearTimeout(timer)
  if (getSyncMethod() === 'drive' && status.link && isAccountBindingCurrent() && !recoveryPaused()) timer = setTimeout(() => { void syncNow() },delay)
}
const errText = (err: unknown) => err instanceof Error ? err.message : String(err)
async function locked(fn: () => Promise<void>) {
  if (inFlight) { again = true; return }
  const previous = {phase:status.phase,error:status.error}
  inFlight = true
  try { await navigator.locks.request('anvilite-drive:'+account,fn) }
  catch (e) {
    const error = errText(e)
    if (error.includes('authorization_canceled')) update(previous)
    else { update({phase:'error',error,...(error.includes('setup_expired') ? {setup:null} : {})}); retries++ }
  }
  finally {
    inFlight = false
    schedule(again ? 1000 : retries ? Math.min(120000,5000 * 2 ** Math.min(5,retries-1)) : 15000)
    again = false
  }
}
async function run(link: DriveLink, resolution?: {conflict: Conflict; head: string}) {
  const id = key(link)
  const guard = () => {
    assertAccountBindingCurrent()
    if (getSyncMethod() !== 'drive' || !same(link,status.link) || recoveryPaused()) throw Error('workspace_changed')
  }
  guard()
  const j = await loadReplica(id) ?? {...newJournal(),backup:readRows()}
  guard()
  if (status.device !== j.device) update({device:j.device})
  if (resolution) {
    resolveChoice(j,link.workspace,resolution.conflict,resolution.head)
    await saveReplica(id,j)
  }
  const result = await exchange(j,{
    workspace:link.workspace,read:readRows,prepare,current:currentSlices,guard,editing,request,
    protect:async before => {
      const payload = buildExportPayload()
      // On upgrading mid-transaction some live stores might already contain the remote
      // version. The pending transaction retains their original pre-apply slices.
      for (const k of Object.keys(before) as (keyof Slices)[]) {
        Object.assign(payload.data,{[k]:{...payload.data[k],...before[k]}})
      }
      await protectBeforeWrite(serializeExportData(payload),'drive')
    },
    save:async value => {
      guard(); await saveReplica(id,value)
      const pending = Object.keys(value.outbox).length
      if (pending !== status.pending) update({pending})
    },
    apply:(before,after) => {
      guard()
      const current = currentSlices(), keys = Object.keys(after) as (keyof Slices)[]
      for (const k of keys) if (!same(current[k],before[k]) && !same(current[k],after[k])) throw Error('recovery_conflict')
      applying = true
      try {
        for (const k of keys) if (!same(current[k],after[k])) applySlice(k,after[k])
      } finally { applying = false }
    },
  })
  guard(); retries = 0
  if (Object.keys(j.outbox).length) again = true
  update({phase:result.waiting ? 'waiting' : 'ready',error:'',conflicts:result.conflicts,last:result.waiting ? status.last : Date.now()})
}
export async function syncNow(resolution?: {conflict: Conflict; head: string}) {
  if (getSyncMethod() !== 'drive' || !status.link || recoveryPaused()) return
  const link = status.link
  await locked(async () => { update({phase:'working',error:''}); await run(link,resolution) })
}
export function selectSyncMethod(method: SyncMethod) {
  if (inFlight || method === getSyncMethod()) return
  rememberSyncMethod(method)
  clearTimeout(timer)
  retries = 0
  update({setup:null,error:'',phase:recoveryPaused() ? 'paused' : 'off'})
  if (method === 'drive' && status.link && !recoveryPaused()) void syncNow()
  if (method === 'folder') void request({op:'cancelSetup'}).catch(() => {})
}
export async function discoverDrive() {
  if (getSyncMethod() !== 'drive') return
  await locked(async () => {
    update({phase:'working',error:''})
    const setup = await request({op:'discover'}) as DriveSetup
    assertAccountBindingCurrent()
    update({setup,phase:'off'})
  })
}
export async function cancelDriveSetup() {
  await locked(async () => {
    await request({op:'cancelSetup'})
    update({setup:null,phase:'off',error:''})
  })
}
export async function connectDrive(folder?: string) {
  if (getSyncMethod() !== 'drive') return
  await locked(async () => {
    update({phase:'working',error:''})
    const link = await request(status.link ? {op:'reauthorize'} : {op:'bind',folder}) as DriveLink
    assertAccountBindingCurrent()
    update({link,setup:null})
    if (recoveryPaused()) update({phase:'paused'})
    else await run(link)
  })
}
export async function disconnectDrive() {
  await locked(async () => {
    await request({op:'unlink'}); assertAccountBindingCurrent()
    update({link:null,setup:null,device:'',phase:'off',error:'',pending:0,conflicts:[],last:0})
  })
}
function checkedBackup(text: string): ExportData {
  const parsed = parseImportText(text)
  if (!parsed.success || !parsed.data || parsed.data.accountId !== account) throw Error('invalid_recovery')
  return parsed.data
}

export async function restoreLocalVersion(id: string) {
  if (inFlight) throw Error('drive_busy')
  inFlight = true
  clearTimeout(timer)
  try {
    await navigator.locks.request('anvilite-drive:'+account,async () => {
      assertAccountBindingCurrent()
      if (editing()) throw Error('close_editor')
      const original = buildExportPayload(), baseline = JSON.stringify(original.data)
      const selected = checkedBackup(await readRecovery(id))
      await protectBeforeWrite(serializeExportData(original),'restore')
      assertAccountBindingCurrent()
      if (editing() || JSON.stringify(buildExportPayload().data) !== baseline) throw Error('recovery_changed')
      pauseForRecovery()
      if (getAutoSync()) setAutoSync(false)
      update({phase:'paused',conflicts:[],error:''})
      // Pin an immutable copy so a killed process can finish the exact restore on restart.
      const pinned = await syncPlatform()!.localRecovery!(account,{op:'archive',reason:'selected',content:serializeExportData(selected)})
      assertAccountBindingCurrent()
      if (editing() || JSON.stringify(buildExportPayload().data) !== baseline) throw Error('recovery_changed')
      await abandonPendingRemoteWrites(account)
      assertAccountBindingCurrent()
      if (editing() || JSON.stringify(buildExportPayload().data) !== baseline) throw Error('recovery_changed')
      localStorage.setItem(recoveryRestoreKey(),pinned.id)
      const outcome = applyImportPayload(selected)
      if (!outcome.success) {
        if (outcome.error !== 'rollback_failed') localStorage.removeItem(recoveryRestoreKey())
        throw Error(outcome.error ?? 'restore_failed')
      }
      localStorage.removeItem(recoveryRestoreKey())
      window.location.reload()
    })
  } finally { inFlight = false; schedule(15000) }
}

export async function resumeAfterRestore() {
  if (inFlight || localStorage.getItem(recoveryRestoreKey())) return
  clearRecoveryPause()
  if (status.link && getSyncMethod() === 'drive') await syncNow()
  else update({phase:'off',error:''})
}

export async function startDrive() {
  if (!syncPlatform()?.drive) return
  const start = async () => {
    try {
      const interrupted = localStorage.getItem(recoveryRestoreKey())
      if (interrupted) {
        const selected = checkedBackup(await readRecovery(interrupted))
        await abandonPendingRemoteWrites(account)
        assertAccountBindingCurrent()
        const outcome = applyImportPayload(selected)
        if (!outcome.success) throw Error('restore_failed')
        localStorage.removeItem(recoveryRestoreKey())
        window.location.reload()
        return false
      }
      if (syncPlatform()?.localRecovery) {
        let queued = false
        subscribeExportData(() => {
          if (applying || queued || !isAccountBindingCurrent()) return
          localStorage.setItem(localEditKey(),crypto.randomUUID())
          queued = true
          queueMicrotask(() => {
            queued = false
            if (isAccountBindingCurrent()) void writeLatest(serializeExportData()).catch(() => {})
          })
        })
        await writeLatest(serializeExportData(),localStorage.getItem(localEditKey()) === null)
      }
      const link = await request({op:'status'}) as DriveLink | null
      assertAccountBindingCurrent()
      if (link) adoptExistingDriveLink()
      update({link})
      if (recoveryPaused()) { update({phase:'paused'}); return }
      if (link && getSyncMethod() === 'drive') void syncNow()
    } catch (e) { update({phase:'error',error:errText(e)}) }
  }
  subscribeRows(() => { if (!applying) schedule(850) })
  window.addEventListener('online',() => schedule(0))
  window.addEventListener('focus',() => schedule(0))
  return await start()
}
