import { buildExportPayload, serializeExportData, applyImportPayload, parseImportText } from './dataExport'
import { assertAccountBindingCurrent, getBoundAccountId, getStoragePrefix, isAccountBindingCurrent } from '@/stores/accountManager'

const SYNC_DIR_KEY = `${getStoragePrefix()}-sync-dir`
const LAST_SYNC_KEY = `${getStoragePrefix()}-sync-last-exported-at`

const AUTO_SYNC_KEY = getStoragePrefix() + '-sync-auto'
const SYNC_BASE_KEY = getStoragePrefix() + '-sync-base'
const SYNC_UPDATE = 'anvilite-sync-update'
let syncing = false

interface SyncResult { success: boolean; metadata?: SyncMetadata; error?: string }

export function getAutoSync(): boolean { return localStorage.getItem(AUTO_SYNC_KEY) === 'true' }
export function setAutoSync(enabled: boolean): void {
  assertAccountBindingCurrent()
  localStorage.setItem(AUTO_SYNC_KEY, String(enabled))
  window.dispatchEvent(new Event(SYNC_UPDATE))
}
export function onSyncUpdate(listener: () => void): () => void {
  window.addEventListener(SYNC_UPDATE, listener)
  return () => window.removeEventListener(SYNC_UPDATE, listener)
}

export async function resolveSyncDir(): Promise<string | null> {
  assertAccountBindingCurrent()
  const getDirectory = window.electronAPI?.getSyncDirectory
  if (!getDirectory) return getSyncDir()
  const result = await getDirectory(getBoundAccountId())
  assertAccountBindingCurrent()
  if (!result.success) throw new Error(result.error ?? 'read_failed')
  if (result.path && result.path !== getSyncDir()) setSyncDir(result.path)
  return result.path ?? getSyncDir()
}

async function digest(content: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content))
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}
function baseFor(dir: string): string | null {
  try {
    const base = JSON.parse(localStorage.getItem(SYNC_BASE_KEY) ?? 'null')
    return base?.dir === dir && typeof base.revision === 'string' ? base.revision : null
  } catch { return null }
}
function rememberBase(dir: string, revision: string, exportedAt: string): void {
  assertAccountBindingCurrent()
  localStorage.setItem(SYNC_BASE_KEY, JSON.stringify({ dir, revision }))
  setLastSyncExportedAt(exportedAt)
}

export interface SyncMetadata {
  appVersion: string
  exportedAt: string
  accountId: string
}

export function hasNativeSyncSupport(): boolean {
  return !!window.electronAPI?.selectSyncDirectory &&
    !!window.electronAPI?.readSyncFile &&
    !!window.electronAPI?.writeSyncFile
}

export function getSyncDir(): string | null {
  return localStorage.getItem(SYNC_DIR_KEY)
}

export function setSyncDir(dir: string): void {
  assertAccountBindingCurrent()
  localStorage.setItem(SYNC_DIR_KEY, dir)
}

export function getLastSyncExportedAt(): string | null {
  return localStorage.getItem(LAST_SYNC_KEY)
}

function setLastSyncExportedAt(value: string): void {
  assertAccountBindingCurrent()
  localStorage.setItem(LAST_SYNC_KEY, value)
}

export function getSyncFileName(): string {
  return `anvilite-sync-${getBoundAccountId()}.json`
}

function makeBackupFileName(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  return `backups/anvilite-before-sync-restore-${stamp}.json`
}

export async function chooseSyncDir(): Promise<{ success: boolean; dir?: string; error?: string }> {
  if (!isAccountBindingCurrent()) return { success: false, error: 'account_changed' }
  if (!hasNativeSyncSupport()) return { success: false, error: 'unsupported' }
  try {
    const result = await window.electronAPI!.selectSyncDirectory(getBoundAccountId())
    if (!isAccountBindingCurrent()) return { success: false, error: 'account_changed' }
    if (!result.success || !result.path) return { success: false, error: result.error ?? 'canceled' }
    setSyncDir(result.path)
    return { success: true, dir: result.path }
  } catch {
    return { success: false, error: isAccountBindingCurrent() ? 'select_failed' : 'account_changed' }
  }
}

export async function readSyncMetadata(dir = getSyncDir()): Promise<{
  success: boolean
  exists?: boolean
  metadata?: SyncMetadata
  error?: string
}> {
  if (!isAccountBindingCurrent()) return { success: false, error: 'account_changed' }
  if (!dir) return { success: false, error: 'no_dir' }
  if (!hasNativeSyncSupport()) return { success: false, error: 'unsupported' }
  try {
    const result = await window.electronAPI!.readSyncFile(dir, getSyncFileName(), getBoundAccountId())
    if (!isAccountBindingCurrent()) return { success: false, error: 'account_changed' }
    if (!result.success) return { success: false, error: result.error ?? 'read_failed' }
    if (!result.exists) return { success: true, exists: false }
    const parsed = parseImportText(result.content ?? '')
    if (!parsed.success || !parsed.data) return { success: false, error: parsed.error ?? 'invalid_format' }
    const data = parsed.data
    if (data.accountId !== getBoundAccountId()) return { success: false, error: 'account_mismatch' }
    return { success: true, exists: true, metadata: {
      appVersion: data.appVersion, exportedAt: data.exportedAt, accountId: data.accountId,
    } }
  } catch {
    return { success: false, error: isAccountBindingCurrent() ? 'read_failed' : 'account_changed' }
  }
}

export async function writeSyncSnapshot(dir = getSyncDir(), automatic = false): Promise<SyncResult> {
  return runSync(() => writeSnapshot(dir, automatic))
}

async function runSync<T extends { success: boolean; error?: string }>(operation: () => Promise<T>): Promise<T | { success: false; error: string }> {
  if (syncing) return { success: false, error: 'sync_busy' }
  syncing = true
  try { return await operation() } finally { syncing = false }
}

async function writeSnapshot(dir: string | null, automatic: boolean): Promise<SyncResult> {
  if (!isAccountBindingCurrent()) return { success: false, error: 'account_changed' }
  if (!dir) return { success: false, error: 'no_dir' }
  if (!hasNativeSyncSupport()) return { success: false, error: 'unsupported' }
  try {
    const api = window.electronAPI!
    const payload = buildExportPayload()
    const serialized = serializeExportData(payload)
    const localData = JSON.stringify(payload.data)
    let expectedRevision: string | null | undefined
    let localRevision: string | undefined
    if (api.getSyncDirectory) {
      const read = await api.readSyncFile(dir, getSyncFileName(), getBoundAccountId())
      assertAccountBindingCurrent()
      if (!read.success) return { success: false, error: read.error ?? 'read_failed' }
      const base = baseFor(dir)
      expectedRevision = read.exists ? await digest(read.content ?? '') : null
      if (read.exists) {
        const parsed = parseImportText(read.content ?? '')
        if (!parsed.success || !parsed.data) return { success: false, error: parsed.error ?? 'invalid_format' }
        const remote = parsed.data
        if (remote.accountId !== getBoundAccountId()) return { success: false, error: 'account_mismatch' }
        if (localData === JSON.stringify(remote.data)) {
          if (base !== expectedRevision) rememberBase(dir, expectedRevision!, remote.exportedAt)
          return { success: true, metadata: { appVersion: remote.appVersion, exportedAt: remote.exportedAt, accountId: remote.accountId } }
        }
      }
      if (expectedRevision !== base) return { success: false, error: 'sync_conflict' }
      localRevision = await digest(serialized)
    } else if (automatic) return { success: false, error: 'unsupported' }
    assertAccountBindingCurrent()
    if (automatic && (!getAutoSync() || dir !== getSyncDir())) return { success: false, error: 'sync_changed' }
    if (localData !== JSON.stringify(buildExportPayload().data)) return { success: false, error: 'sync_local_changed' }
    const result = expectedRevision === undefined
      ? await api.writeSyncFile(dir, getSyncFileName(), serialized, getBoundAccountId())
      : await api.writeSyncFile(dir, getSyncFileName(), serialized, getBoundAccountId(), expectedRevision)
    if (!isAccountBindingCurrent()) return { success: false, error: 'account_changed' }
    if (!result.success) return { success: false, error: result.error ?? 'write_failed' }
    if (localRevision) rememberBase(dir, localRevision, payload.exportedAt)
    else setLastSyncExportedAt(payload.exportedAt)
    return { success: true, metadata: {
      appVersion: payload.appVersion, exportedAt: payload.exportedAt, accountId: payload.accountId,
    } }
  } catch {
    return { success: false, error: isAccountBindingCurrent() ? 'write_failed' : 'account_changed' }
  }
}

export async function restoreFromSync(dir = getSyncDir()): Promise<SyncResult> {
  return runSync(() => restoreSnapshot(dir))
}

async function restoreSnapshot(dir: string | null): Promise<SyncResult> {
  if (!isAccountBindingCurrent()) return { success: false, error: 'account_changed' }
  if (!dir) return { success: false, error: 'no_dir' }
  if (!hasNativeSyncSupport()) return { success: false, error: 'unsupported' }
  try {
    const read = await window.electronAPI!.readSyncFile(dir, getSyncFileName(), getBoundAccountId())
    if (!isAccountBindingCurrent()) return { success: false, error: 'account_changed' }
    if (!read.success) return { success: false, error: read.error ?? 'read_failed' }
    if (!read.exists) return { success: false, error: 'not_found' }
    const parsed = parseImportText(read.content ?? '')
    if (!parsed.success || !parsed.data) return { success: false, error: parsed.error ?? 'invalid_format' }
    if (parsed.data.accountId !== getBoundAccountId()) return { success: false, error: 'account_mismatch' }

    const currentPayload = buildExportPayload()
    const currentData = JSON.stringify(currentPayload.data)
    const incomingRevision = window.electronAPI!.getSyncDirectory ? await digest(read.content ?? '') : null
    assertAccountBindingCurrent()
    const backup = await window.electronAPI!.writeSyncFile(
      dir, makeBackupFileName(), serializeExportData(currentPayload), getBoundAccountId(),
    )
    if (!isAccountBindingCurrent()) return { success: false, error: 'account_changed' }
    if (!backup.success) return { success: false, error: backup.error ?? 'backup_failed' }

    if (JSON.stringify(buildExportPayload().data) !== currentData) return { success: false, error: 'sync_local_changed' }
    const result = applyImportPayload(parsed.data)
    if (!result.success) return result
    if (!isAccountBindingCurrent()) return { success: false, error: 'account_changed' }
    // Import has succeeded. An optional timestamp must not strand the old stores
    // in memory if storage is now full; reload the restored records either way.
    try {
      if (incomingRevision) rememberBase(dir, incomingRevision, parsed.data.exportedAt)
      else setLastSyncExportedAt(parsed.data.exportedAt)
    } catch { /* metadata only */ }
    window.location.reload()
    return { success: true }
  } catch {
    return { success: false, error: isAccountBindingCurrent() ? 'restore_failed' : 'account_changed' }
  }
}

export function startAutoSync(onResult: (result: SyncResult) => void): () => void {
  if (!hasNativeSyncSupport() || !window.electronAPI?.getSyncDirectory) return () => {}
  let stopped = false
  let running = false
  let previous = ''
  const run = async () => {
    if (stopped || running || !getAutoSync() || !isAccountBindingCurrent()) return
    running = true
    let result: SyncResult
    try {
      const dir = await resolveSyncDir()
      if (stopped || !dir) return
      result = await writeSyncSnapshot(dir, true)
    } catch {
      result = { success: false, error: 'read_failed' }
    } finally { running = false }
    if (stopped || ['sync_busy', 'sync_changed', 'account_changed'].includes(result.error ?? '')) return
    const signature = JSON.stringify(result)
    if (signature !== previous) { previous = signature; onResult(result) }
  }
  const timer = window.setInterval(() => void run(), 30_000)
  const refresh = () => { previous = ''; void run() }
  const off = onSyncUpdate(refresh)
  window.addEventListener('focus', run)
  void run()
  return () => { stopped = true; clearInterval(timer); off(); window.removeEventListener('focus', run) }
}
