import { syncPlatform } from './platform'
import { assertAccountBindingCurrent, getBoundAccountId, getStoragePrefix } from '../stores/accountManager'
import type { ArchiveReason, RecoveryPoint } from './recoveryContract'

let pending: Promise<void> = Promise.resolve()
let lastFailure: unknown
export const localEditKey = () => getStoragePrefix()+'-recovery-edit'
export const recoveryRestoreKey = () => getStoragePrefix()+'-recovery-restore'
export const recoveryEvent = 'anvilite-local-recovery'
export function recoveryPaused() { return localStorage.getItem(getStoragePrefix()+'-recovery-paused') === 'true' }
export function pauseForRecovery() {
  assertAccountBindingCurrent()
  localStorage.setItem(getStoragePrefix()+'-recovery-paused','true')
}
export function clearRecoveryPause() {
  assertAccountBindingCurrent()
  localStorage.removeItem(getStoragePrefix()+'-recovery-paused')
}
export function savingFailed() { return !!lastFailure }
function api() {
  assertAccountBindingCurrent()
  const call = syncPlatform()?.localRecovery
  if (!call) throw Error('local_recovery_unavailable')
  return call
}
function notify() { window.dispatchEvent?.(new Event(recoveryEvent)) }
export function writeLatest(content: string,initialize = false) {
  const account = getBoundAccountId()
  const edit = localStorage.getItem(localEditKey())
  const write = pending.then(async () => {
    await api()(account,{op:'latest',content,initialize})
    assertAccountBindingCurrent()
    if (edit !== null && localStorage.getItem(localEditKey()) === edit) localStorage.removeItem(localEditKey())
    lastFailure = undefined
    notify()
  })
  pending = write.catch(err => { lastFailure = err; notify() })
  return write
}
export async function protectBeforeWrite(content: string,reason: ArchiveReason) {
  await pending
  // A failed edit backup must be repaired before a cloud change can land.
  if (lastFailure && reason !== 'restore') await writeLatest(content)
  try {
    await api()(getBoundAccountId(),{op:'archive',reason,content})
    assertAccountBindingCurrent()
    notify()
  } catch { throw Error('local_recovery_failed') }
}
export async function recoveryPoints(): Promise<RecoveryPoint[]> {
  await pending
  const points = await api()(getBoundAccountId(),{op:'list'})
  assertAccountBindingCurrent()
  return points
}
export async function readRecovery(id: string) {
  const text = await api()(getBoundAccountId(),{op:'read',id})
  assertAccountBindingCurrent()
  return text
}
