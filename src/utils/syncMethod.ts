import { assertAccountBindingCurrent, getStoragePrefix } from '../stores/accountManager'

export type SyncMethod = 'folder' | 'drive'
const key = getStoragePrefix() + '-sync-method'
const changed = 'anvilite-sync-method'

export function getSyncMethod(): SyncMethod {
  return localStorage.getItem(key) === 'drive' ? 'drive' : 'folder'
}
export function rememberSyncMethod(method: SyncMethod) {
  assertAccountBindingCurrent()
  localStorage.setItem(key,method)
  window.dispatchEvent(new Event(changed))
}
export function adoptExistingDriveLink() {
  if (localStorage.getItem(key) === null) rememberSyncMethod('drive')
}
export function observeSyncMethod(listener: () => void) {
  window.addEventListener(changed,listener)
  return () => window.removeEventListener(changed,listener)
}
