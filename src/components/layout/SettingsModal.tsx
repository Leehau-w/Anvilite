import './syncSettings.css'
import { LocalRecoveryPanel } from './LocalRecoveryPanel'
import { recoveryPaused } from '@/drive/localRecovery'
import { observeSyncMethod, getSyncMethod, type SyncMethod } from '@/utils/syncMethod'
import { getDriveStatus, observeDrive, selectSyncMethod, resumeAfterRestore } from '@/drive/service'
import { DrivePanel } from './DrivePanel'
import { McpSettingsPanel } from './McpSettingsPanel'
import React, { useState, useRef, useEffect, useSyncExternalStore } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { useSettingsStore } from '@/stores/settingsStore'
import { useCharacterStore } from '@/stores/characterStore'
import { useToast } from '@/components/feedback/Toast'
import { THEMES } from '@/types/settings'
import { useT } from '@/i18n'
import type { Translations } from '@/i18n/zh'
import { getAccounts, getCurrentAccountId, createAccount, switchAccount, deleteAccount } from '@/stores/accountManager'
import { exportData, importData } from '@/utils/dataExport'
import {
  chooseSyncDir,
  getLastSyncExportedAt,
  getAutoSync,
  setAutoSync,
  onSyncUpdate,
  resolveSyncDir,
  startAutoSync,
  getSyncDir,
  getSyncFileName,
  hasNativeSyncSupport,
  readSyncMetadata,
  restoreFromSync,
  writeSyncSnapshot,
  type SyncMetadata,
} from '@/utils/dataSync'
import { getStorageUsage, formatBytes } from '@/utils/storageMonitor'

/** Map theme id → i18n key */
const THEME_NAME_KEY: Record<string, keyof Translations> = {
  'dawn-white':    'theme_name_dawn',
  'mint-paper':    'theme_name_mint',
  'parchment':     'theme_name_parchment',
  'slate-cloud':   'theme_name_slate',
  'forge-purple':  'theme_name_forge',
  'ore-cyan':      'theme_name_ore',
  'flame-cast':    'theme_name_flame',
  'jade-forest':   'theme_name_jade',
}

interface SettingsModalProps {
  personalOnly?: boolean
  open: boolean
  onClose: () => void
}

const THEME_COLORS: Record<string, { bg: string; accent: string }> = {
  'dawn-white':    { bg: '#faf8f5', accent: '#e8600a' },
  'mint-paper':    { bg: '#f3faf6', accent: '#0d9462' },
  'parchment':     { bg: '#f8f2e8', accent: '#a13820' },
  'slate-cloud':   { bg: '#f4f5f7', accent: '#2563eb' },
  'forge-purple':  { bg: '#0c0a1a', accent: '#a78bfa' },
  'ore-cyan':      { bg: '#0a1218', accent: '#22d3ee' },
  'flame-cast':    { bg: '#111010', accent: '#f97316' },
  'jade-forest':   { bg: '#0a120e', accent: '#34d399' },
}

export function SettingsModal({ open, onClose, personalOnly = false }: SettingsModalProps) {
  const { settings, setTheme, setLanguage } = useSettingsStore()
  const { character, setName } = useCharacterStore()
  const { showToast } = useToast()
  const t = useT()
  const [nameInput, setNameInput] = useState(character.name)

  // ── 数据导出/导入 ──
  const [importConfirm, setImportConfirm] = useState(false)
  const [pendingImportFile, setPendingImportFile] = useState<File | null>(null)
  const importInputRef = useRef<HTMLInputElement>(null)
  const drive = useSyncExternalStore(observeDrive, getDriveStatus)
  const method = useSyncExternalStore(observeSyncMethod, getSyncMethod)
  const driveAvailable = !!window.electronAPI?.drive
  const driveSelected = driveAvailable && method === 'drive'
  const syncSupported = hasNativeSyncSupport()
  const [syncDir, setSyncDirState] = useState<string | null>(() => getSyncDir())
  const [syncMeta, setSyncMeta] = useState<SyncMetadata | null>(null)
  const [syncExists, setSyncExists] = useState<boolean | null>(null)
  const [autoSync, setAutoSyncState] = useState(getAutoSync)
  const [syncBusy, setSyncBusy] = useState(false)
  const [syncError, setSyncError] = useState<string | null>(null)
  const metadataRequest = useRef(0)
  const [syncRestoreConfirm, setSyncRestoreConfirm] = useState(false)
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(() => getLastSyncExportedAt())

  function syncErrorMessage(error: string) {
    if (error === 'account_changed') return t.data_accountChanged
    if (error === 'directory_unavailable' || error === 'sync_read_unavailable') return t.data_syncFolderOffline
    if (error === 'sync_file_empty') return t.data_syncEmpty
    if (error === 'sync_file_missing') return t.data_syncMissing
    if (error === 'sync_setup_required') return t.data_syncSetupRequired
    if (error === 'sync_remote_changed') return t.data_syncRemoteChanged
    if (error === 'sync_conflict') return t.data_syncConflict
    if (error === 'sync_local_changed') return t.data_syncLocalChanged
    if (error === 'local_recovery_failed') return t.recovery.failed
    if (error === 'sync_busy') return t.data_syncBusy
    if (error === 'directory_not_authorized') return t.data_syncReselectFolder
    if (error === 'invalid_sender') return t.data_syncInvalidWindow
    if (['invalid_path', 'invalid_file', 'invalid_format', 'parse_error', 'account_mismatch'].includes(error) ||
        error.startsWith('invalid_') || error.startsWith('missing_') || error.startsWith('version')) return t.data_syncInvalidFile
    return t.data_syncError
  }

  function showSyncError(error = 'sync_failed') {
    setSyncError(error)
    showToast(syncErrorMessage(error))
  }

  async function handleExport() {
    const result = await exportData()
    if (result.success) showToast(t.data_exportSuccess)
    else if (!result.canceled) showToast(result.error === 'account_changed' ? t.data_accountChanged : t.data_exportError)
  }

  function handleImportSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    setPendingImportFile(file)
    setImportConfirm(true)
    e.target.value = ''
  }

  async function handleImportConfirm() {
    if (!pendingImportFile) return
    const result = await importData(pendingImportFile)
    setImportConfirm(false)
    setPendingImportFile(null)
    if (!result.success) {
      const msg = result.error === 'account_changed' ? t.data_accountChanged
        : result.error === 'local_recovery_failed' ? t.recovery.failed
        : result.error === 'sync_local_changed' ? t.recovery.changed
        : result.error === 'rollback_failed' ? t.data_importErrorRollback
        : result.error === 'write_failed' ? t.data_importErrorWrite
        : result.error?.startsWith('version') ? t.data_importErrorVersion
        : result.error === 'parse_error' ? t.data_importErrorParse
        : t.data_importErrorFormat
      showToast(msg)
    }
    // success: page reloads automatically
  }

  async function refreshSyncMetadata(dir = syncDir, notify = false) {
    const request = ++metadataRequest.current
    if (!dir || !syncSupported) return
    try {
      const result = await readSyncMetadata(dir)
      if (request !== metadataRequest.current || dir !== getSyncDir()) return
      if (result.success) {
        setSyncExists(!!result.exists)
        setSyncMeta(result.metadata ?? null)
        setSyncError(result.notice ?? null)
      } else {
        setSyncExists(null)
        setSyncMeta(null)
        setSyncError(result.error ?? 'read_failed')
        if (notify) showToast(syncErrorMessage(result.error ?? 'read_failed'))
      }
    } catch {
      if (request !== metadataRequest.current || dir !== getSyncDir()) return
      setSyncExists(null)
      setSyncMeta(null)
      setSyncError('read_failed')
      if (notify) showToast(t.data_syncError)
    }
  }

  async function handleChooseSyncDir() {
    if (syncBusy) return
    setSyncBusy(true)
    try {
      const result = await chooseSyncDir()
      if (!result.success || !result.dir) {
        if (result.error !== 'canceled') showSyncError(result.error)
        return
      }
      setSyncDirState(result.dir)
      await refreshSyncMetadata(result.dir, true)
    } catch {
      showSyncError()
    } finally { setSyncBusy(false) }
  }

  async function handleWriteSync() {
    if (syncBusy) return
    setSyncBusy(true)
    try {
      const result = await writeSyncSnapshot(syncDir)
      if (!result.success) {
        showSyncError(result.error)
        return
      }
      setSyncError(null)
      setSyncMeta(result.metadata ?? null)
      setSyncExists(true)
      setLastSyncAt(result.metadata?.exportedAt ?? getLastSyncExportedAt())
      showToast(t.data_syncWrote)
    } catch {
      showSyncError()
    } finally { setSyncBusy(false) }
  }

  async function handleRestoreSync() {
    if (syncBusy) return
    setSyncBusy(true)
    try {
      const result = await restoreFromSync(syncDir)
      if (!result.success) showSyncError(result.error)
    } catch {
      showSyncError()
    } finally {
      setSyncBusy(false)
      setSyncRestoreConfirm(false)
    }
  }

  // ── 账号管理 ──
  const accounts = getAccounts()
  const currentAccountId = getCurrentAccountId()
  const [showCreateAccount, setShowCreateAccount] = useState(false)
  const [newAccountName, setNewAccountName] = useState('')
  const [accountAction, setAccountAction] = useState<{ type: 'switch' | 'delete'; id: string; name: string } | null>(null)

  function handleCreateAccount() {
    if (!newAccountName.trim()) return
    const acc = createAccount(newAccountName.trim())
    showToast(t.account_toastCreated(acc.name))
    setNewAccountName('')
    setShowCreateAccount(false)
  }

  function handleConfirmAccountAction() {
    if (!accountAction) return
    if (accountAction.type === 'switch') {
      switchAccount(accountAction.id)
    } else {
      deleteAccount(accountAction.id)
      showToast(t.account_toastDeleted(accountAction.name))
      setAccountAction(null)
    }
  }

  function handleNameSave() {
    const name = nameInput.trim() || character.name
    if (name !== character.name) setName(name)
    setNameInput(name)
  }

  const [storageUsage, setStorageUsage] = useState(() => getStorageUsage())
  useEffect(() => {
    if (!open) return
    setStorageUsage(getStorageUsage())
    setSyncDirState(getSyncDir())
    setLastSyncAt(getLastSyncExportedAt())
    if (personalOnly || driveSelected) return
    let active = true
    void resolveSyncDir().then(dir => {
      if (active) { setSyncDirState(dir); void refreshSyncMetadata(dir) }
    }).catch(error => {
      if (active && syncSupported) setSyncError(error instanceof Error ? error.message : 'read_failed')
    })
    return () => { active = false }
  }, [open,driveSelected,personalOnly])

  useEffect(() => {
    if (personalOnly || driveSelected) return
    return startAutoSync(result => {
      metadataRequest.current++
      setSyncDirState(getSyncDir())
      if (result.success) {
        setSyncError(null)
        setSyncMeta(result.metadata ?? null)
        setSyncExists(true)
        setLastSyncAt(getLastSyncExportedAt())
      } else {
        setSyncError(result.error ?? 'sync_failed')
        setSyncMeta(null)
        setSyncExists(result.error === 'sync_remote_changed' || result.error === 'sync_conflict' ? true : null)
      }
    })
  }, [driveSelected,personalOnly])

  useEffect(() => onSyncUpdate(() => setAutoSyncState(getAutoSync())), [])

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(0,0,0,0.3)',
              backdropFilter: 'blur(4px)',
              zIndex: 500,
            }}
          />
          <motion.div data-settings-modal role="dialog" aria-modal="true" aria-label={t.settings_title}
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.95 }}
            transition={{ duration: 0.2 }}
            style={{
              position: 'fixed',
              top: '50%',
              left: '50%',
              x: '-50%',
              y: '-50%',
              width: 440,
              maxWidth: 'calc(100vw - 24px)',
              maxHeight: '80vh',
              background: 'var(--color-surface)',
              borderRadius: 'var(--radius-xl)',
              border: '1px solid var(--color-border)',
              boxShadow: 'var(--shadow-lg)',
              zIndex: 501,
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            {/* 标题栏 */}
            <div
              style={{
                height: 52,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '0 20px',
                borderBottom: '1px solid var(--color-border)',
                flexShrink: 0,
              }}
            >
              <span style={{ fontSize: 16, fontWeight: 600 }}>{t.settings_title}</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <button data-back-dismiss aria-label={t.topbar_close}
                  onClick={onClose}
                  style={{
                    width: 28, height: 28, borderRadius: 'var(--radius-md)',
                    background: 'none', border: 'none', cursor: 'pointer',
                    color: 'var(--color-text-dim)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                  }}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>
            </div>

            <div style={{ overflowY: 'auto', flex: 1, padding: 20, display: 'flex', flexDirection: 'column', gap: 24 }}>
              {/* 账号管理 */}
              <section>
                <SectionTitle>{t.account_section}</SectionTitle>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {accounts.map((acc) => {
                    const isCurrent = acc.id === currentAccountId
                    return (
                      <div
                        key={acc.id} data-account-id={acc.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '8px 12px',
                          borderRadius: 'var(--radius-md)',
                          border: `1px solid ${isCurrent ? 'var(--color-accent)' : 'var(--color-border)'}`,
                          background: isCurrent ? 'color-mix(in srgb, var(--color-accent) 6%, transparent)' : 'transparent',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                          <span style={{ flexShrink: 0, width: 6, height: 6, borderRadius: '50%', background: isCurrent ? 'var(--color-success)' : 'var(--color-border)' }} />
                          <span title={acc.name} style={{ overflowWrap: 'anywhere', minWidth: 0, fontSize: 13, fontWeight: isCurrent ? 600 : 400, color: 'var(--color-text)' }}>{acc.name}</span>
                          {isCurrent && (
                            <span style={{ whiteSpace: 'nowrap', fontSize: 11, color: 'var(--color-accent)', background: 'color-mix(in srgb, var(--color-accent) 12%, transparent)', padding: '1px 6px', borderRadius: 'var(--radius-full)' }}>
                              {t.account_current}
                            </span>
                          )}
                        </div>
                        {!isCurrent && (
                          <div style={{ display: 'flex', gap: 6 }}>
                            <button
                              onClick={() => setAccountAction({ type: 'switch', id: acc.id, name: acc.name })}
                              style={{ fontSize: 11, color: 'var(--color-accent)', background: 'none', border: 'none', cursor: 'pointer', padding: '2px 6px' }}
                            >
                              {t.account_switch}
                            </button>
                            <button
                              onClick={() => setAccountAction({ type: 'delete', id: acc.id, name: acc.name })}
                              style={{ fontSize: 11, color: 'var(--color-danger, #dc2626)', background: 'none', border: 'none', cursor: 'pointer', padding: '2px 6px' }}
                            >
                              {t.account_delete}
                            </button>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
                {/* 创建新账号 */}
                {showCreateAccount ? (
                  <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    <input
                      autoFocus
                      value={newAccountName}
                      onChange={(e) => setNewAccountName(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') handleCreateAccount(); if (e.key === 'Escape') setShowCreateAccount(false) }}
                      placeholder={t.account_namePlaceholder}
                      maxLength={20}
                      style={{
                        flex: 1, height: 32, padding: '0 10px',
                        borderRadius: 'var(--radius-md)',
                        border: '1px solid var(--color-border)',
                        background: 'var(--color-bg)',
                        color: 'var(--color-text)',
                        fontSize: 13, outline: 'none',
                      }}
                    />
                    <button
                      onClick={handleCreateAccount}
                      disabled={!newAccountName.trim()}
                      style={{
                        height: 32, padding: '0 14px',
                        borderRadius: 'var(--radius-md)',
                        border: 'none',
                        background: newAccountName.trim() ? 'var(--color-accent)' : 'var(--color-border)',
                        color: newAccountName.trim() ? 'white' : 'var(--color-text-dim)',
                        fontSize: 12, fontWeight: 600, cursor: newAccountName.trim() ? 'pointer' : 'default',
                      }}
                    >
                      {t.account_createBtn}
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => setShowCreateAccount(true)}
                    style={{
                      marginTop: 8, width: '100%', height: 32,
                      borderRadius: 'var(--radius-md)',
                      border: '1px dashed var(--color-border)',
                      background: 'transparent',
                      color: 'var(--color-text-dim)',
                      fontSize: 12, cursor: 'pointer',
                    }}
                  >
                    {t.account_create}
                  </button>
                )}
              </section>

              {/* 角色名 */}
              <section>
                <SectionTitle>{t.settings_char}</SectionTitle>
                <input
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  onBlur={handleNameSave}
                  onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && handleNameSave()}
                  placeholder={t.settings_charName}
                  style={{
                    width: '100%', height: 36, padding: '0 12px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--color-border)',
                    background: 'var(--color-bg)',
                    color: 'var(--color-text)',
                    fontSize: 14, outline: 'none',
                    boxSizing: 'border-box',
                  }}
                />
              </section>

              {/* 主题 */}
              <section>
                <SectionTitle>{t.settings_theme}</SectionTitle>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {(['light', 'dark'] as const).map((mode) => (
                    <div key={mode}>
                      <p style={{ fontSize: 11, color: 'var(--color-text-dim)', marginBottom: 8 }}>
                        {mode === 'light' ? t.settings_light : t.settings_dark}
                      </p>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                        {THEMES.filter((th) => th.dark === (mode === 'dark')).map((theme) => {
                          const nameKey = THEME_NAME_KEY[theme.id]
                          const displayName = nameKey ? (t[nameKey] as string) : theme.name
                          return (
                            <ThemeButton
                              key={theme.id}
                              theme={{ id: theme.id, name: displayName }}
                              isActive={settings.theme === theme.id}
                              onClick={() => setTheme(theme.id)}
                            />
                          )
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              {/* 语言 */}
              <section>
                <SectionTitle>{t.settings_language}</SectionTitle>
                <div style={{ display: 'flex', gap: 8 }}>
                  {(['zh', 'en'] as const).map((lang) => (
                    <button
                      key={lang}
                      onClick={() => setLanguage(lang)}
                      style={{
                        padding: '6px 16px',
                        borderRadius: 'var(--radius-md)',
                        border: `1px solid ${settings.language === lang ? 'var(--color-accent)' : 'var(--color-border)'}`,
                        background: settings.language === lang ? 'color-mix(in srgb, var(--color-accent) 12%, transparent)' : 'transparent',
                        color: settings.language === lang ? 'var(--color-accent)' : 'var(--color-text-dim)',
                        cursor: 'pointer',
                        fontSize: 13,
                      }}
                    >
                      {lang === 'zh' ? '中文' : 'English'}
                    </button>
                  ))}
                </div>
              </section>

              {!personalOnly && <><McpSettingsPanel />

              {/* 数据管理 */}
              <section>
                <SectionTitle>{t.data_section}</SectionTitle>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    onClick={handleExport}
                    style={{ flex: 1, padding: '8px 0', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-border)', background: 'transparent', color: 'var(--color-text)', fontSize: 13, cursor: 'pointer', transition: 'border-color 0.15s' }}
                    onMouseEnter={(e) => { e.currentTarget.style.borderColor = 'var(--color-accent)' }}
                    onMouseLeave={(e) => { e.currentTarget.style.borderColor = 'var(--color-border)' }}
                  >
                    📤 {t.data_export}
                  </button>
                  <button
                    onClick={() => importInputRef.current?.click()}
                    style={{ flex: 1, padding: '8px 0', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-border)', background: 'transparent', color: 'var(--color-text)', fontSize: 13, cursor: 'pointer', transition: 'border-color 0.15s' }}
                    onMouseEnter={(e) => { e.currentTarget.style.borderColor = 'var(--color-accent)' }}
                    onMouseLeave={(e) => { e.currentTarget.style.borderColor = 'var(--color-border)' }}
                  >
                    📥 {t.data_import}
                  </button>
                  <input ref={importInputRef} type="file" accept=".json" style={{ display: 'none' }} onChange={handleImportSelect} />
                </div>

                <div className="sync-settings">
                  {driveAvailable && <label className="sync-method">{t.drive.method}
                    <select aria-label={t.drive.method} value={method} disabled={syncBusy || drive.phase === 'working'}
                      onChange={event => {
                        try { selectSyncMethod(event.target.value as SyncMethod) } catch { showToast(t.data_syncError) }
                      }}>
                      <option value="folder">{t.drive.folderMethod}</option><option value="drive">Google Drive</option>
                    </select>
                  </label>}
                  {recoveryPaused() && <div className="sync-line" role="status">{t.drive.paused}
                    <button type="button" disabled={syncBusy || drive.phase === 'working'} onClick={() => void resumeAfterRestore()}>{t.drive.resume}</button>
                  </div>}
                  {driveSelected ? <DrivePanel /> : <>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-text)' }}>{t.data_syncTitle}</div>
                        <div style={{ fontSize: 11, color: 'var(--color-text-dim)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {syncSupported
                            ? syncDir ?? t.data_syncFolderUnset
                            : t.data_syncUnavailable}
                        </div>
                      </div>
                      {syncSupported && (
                        <button
                          className="sync-folder-picker"
                          onClick={handleChooseSyncDir}
                          disabled={syncBusy}
                          style={smallOutlineBtnStyle}
                        >
                          {syncError === 'directory_not_authorized' ? t.data_syncChooseFolder : syncDir ? t.data_syncChangeFolder : t.data_syncChooseFolder}
                        </button>
                      )}
                    </div>

                    {syncError && (
                      <div role="alert" style={{ fontSize: 12, color: 'var(--color-danger)', lineHeight: 1.5 }}>
                        {syncErrorMessage(syncError)}
                      </div>
                    )}

                    {syncSupported && syncDir && (
                      <>
                        <div style={{ fontSize: 11, color: 'var(--color-text-dim)', lineHeight: 1.7 }}>
                          <div>{t.data_syncFile}: {getSyncFileName()}</div>
                          <div>{t.data_syncLastRemote}: {syncMeta ? formatDateTime(syncMeta.exportedAt) : syncExists === false ? t.data_syncNoFile : '—'}</div>
                          <div>{t.data_syncLastLocal}: {lastSyncAt ? formatDateTime(lastSyncAt) : '—'}</div>
                        </div>
                        {window.electronAPI?.getSyncDirectory && <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
                          <input type="checkbox" checked={autoSync} disabled={syncBusy || recoveryPaused()}
                            onChange={event => { try { setAutoSync(event.target.checked) } catch { showSyncError() } }} />
                          {t.data_syncAuto}
                        </label>}
                        <div style={{ display: 'flex', gap: 8 }}>
                          <button onClick={handleWriteSync} disabled={syncBusy} style={{ ...smallOutlineBtnStyle, flex: 1 }}>
                            {t.data_syncSave}
                          </button>
                          <button
                            onClick={() => setSyncRestoreConfirm(true)}
                            disabled={syncBusy || syncExists === false}
                            style={{ ...smallOutlineBtnStyle, flex: 1, color: 'var(--color-warning)', borderColor: 'var(--color-warning)' }}
                          >
                            {t.data_syncRestore}
                          </button>
                          <button onClick={() => refreshSyncMetadata(syncDir, true)} disabled={syncBusy} style={smallOutlineBtnStyle}>
                            {t.data_syncRefresh}
                          </button>
                        </div>
                      </>
                    )}
                  </>}
                  <LocalRecoveryPanel syncBusy={syncBusy || drive.phase === 'working'} />
                </div>
              </section>

              {/* 存储用量 */}
              <section>
                <SectionTitle>{t.settings_storage}</SectionTitle>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ height: 6, borderRadius: 'var(--radius-full)', background: 'var(--color-border)', overflow: 'hidden' }}>
                    <div
                      style={{
                        height: '100%',
                        width: `${Math.min(storageUsage.usageRatio * 100, 100)}%`,
                        borderRadius: 'var(--radius-full)',
                        background: storageUsage.isWarning ? 'var(--color-danger)' : 'var(--color-accent)',
                        transition: 'width 0.3s ease',
                      }}
                    />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--color-text-dim)' }}>
                    <span>{t.storage_used}: {formatBytes(storageUsage.usedBytes)}</span>
                    <span>{t.storage_total}: {formatBytes(storageUsage.totalBytes)}</span>
                  </div>
                </div>
              </section></>}
            </div>
          </motion.div>

          {/* 导入确认弹窗 */}
          <AnimatePresence>
            {importConfirm && (
              <motion.div
                initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                style={{ position: 'fixed', inset: 0, zIndex: 700, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                onClick={() => { setImportConfirm(false); setPendingImportFile(null) }}
              >
                <motion.div
                  initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.9, opacity: 0 }}
                  onClick={(e) => e.stopPropagation()}
                  style={{ width: 320, background: 'var(--color-surface)', borderRadius: 'var(--radius-xl)', border: '1px solid var(--color-border)', padding: 20, boxShadow: '0 8px 32px rgba(0,0,0,0.15)' }}
                >
                  <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 10 }}>⚠️ {t.data_importConfirmTitle}</div>
                  <p style={{ fontSize: 13, color: 'var(--color-text-dim)', marginBottom: 16, lineHeight: 1.6 }}>{t.data_importConfirmMsg}</p>
                  <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                    <button onClick={() => { setImportConfirm(false); setPendingImportFile(null) }} style={{ padding: '6px 14px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--color-border)', background: 'transparent', color: 'var(--color-text-dim)', cursor: 'pointer', fontSize: 13 }}>{t.data_importCancel}</button>
                    <button onClick={handleImportConfirm} style={{ padding: '6px 14px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--color-danger)', background: 'color-mix(in srgb, var(--color-danger) 12%, transparent)', color: 'var(--color-danger)', cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>{t.data_importConfirm}</button>
                  </div>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* 同步恢复确认弹窗 */}
          <AnimatePresence>
            {syncRestoreConfirm && (
              <motion.div
                initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                style={{ position: 'fixed', inset: 0, zIndex: 700, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                onClick={() => setSyncRestoreConfirm(false)}
              >
                <motion.div
                  initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.9, opacity: 0 }}
                  onClick={(e) => e.stopPropagation()}
                  style={{ width: 330, background: 'var(--color-surface)', borderRadius: 'var(--radius-xl)', border: '1px solid var(--color-border)', padding: 20, boxShadow: '0 8px 32px rgba(0,0,0,0.15)' }}
                >
                  <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 10 }}>⚠️ {t.data_syncRestoreConfirmTitle}</div>
                  <p style={{ fontSize: 13, color: 'var(--color-text-dim)', marginBottom: 16, lineHeight: 1.6 }}>{t.data_syncRestoreConfirmMsg}</p>
                  <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                    <button onClick={() => setSyncRestoreConfirm(false)} style={{ padding: '6px 14px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--color-border)', background: 'transparent', color: 'var(--color-text-dim)', cursor: 'pointer', fontSize: 13 }}>{t.common_cancel}</button>
                    <button onClick={handleRestoreSync} disabled={syncBusy} style={{ padding: '6px 14px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--color-warning)', background: 'color-mix(in srgb, var(--color-warning) 12%, transparent)', color: 'var(--color-warning)', cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>{t.data_syncRestore}</button>
                  </div>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* 账号操作确认弹窗 */}
          <AnimatePresence>
            {accountAction && (
              <motion.div role="alertdialog" aria-modal="true" aria-label={accountAction.type === 'switch' ? t.account_confirmSwitchTitle : t.account_confirmDeleteTitle}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                style={{
                  position: 'fixed', inset: 0, zIndex: 600,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                }}
                onClick={() => setAccountAction(null)}
              >
                <motion.div
                  initial={{ scale: 0.9, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  exit={{ scale: 0.9, opacity: 0 }}
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    width: 320,
                    background: 'var(--color-surface)',
                    borderRadius: 'var(--radius-xl)',
                    border: '1px solid var(--color-border)',
                    padding: 20,
                    boxShadow: '0 8px 32px rgba(0,0,0,0.25)',
                    textAlign: 'center',
                  }}
                >
                  <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--color-text)', marginBottom: 8 }}>
                    {accountAction.type === 'switch' ? t.account_confirmSwitchTitle : t.account_confirmDeleteTitle}
                  </div>
                  <div style={{ fontSize: 13, color: 'var(--color-text-dim)', lineHeight: 1.6, marginBottom: 16 }}>
                    {accountAction.type === 'switch'
                      ? t.account_confirmSwitchMsg(accountAction.name)
                      : t.account_confirmDeleteMsg(accountAction.name)}
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="button" data-back-dismiss
                      onClick={() => setAccountAction(null)}
                      style={{
                        flex: 1, height: 34, borderRadius: 'var(--radius-md)',
                        border: '1px solid var(--color-border)', background: 'transparent',
                        color: 'var(--color-text-dim)', fontSize: 13, cursor: 'pointer',
                      }}
                    >
                      {t.account_cancel}
                    </button>
                    <button
                      onClick={handleConfirmAccountAction}
                      style={{
                        flex: 2, height: 34, borderRadius: 'var(--radius-md)',
                        border: 'none',
                        background: accountAction.type === 'delete' ? 'var(--color-danger, #dc2626)' : 'var(--color-accent)',
                        color: 'white', fontSize: 13, fontWeight: 600, cursor: 'pointer',
                      }}
                    >
                      {t.account_confirm}
                    </button>
                  </div>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>

        </>
      )}
    </AnimatePresence>
  )
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <p style={{
      fontSize: 12, fontWeight: 600, color: 'var(--color-text-dim)',
      marginBottom: 10, letterSpacing: '0.04em', textTransform: 'uppercase',
    }}>
      {children}
    </p>
  )
}

function formatDateTime(value: string): string {
  return new Date(value).toLocaleString([], {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

const smallOutlineBtnStyle: React.CSSProperties = {
  padding: '5px 10px',
  borderRadius: 'var(--radius-sm)',
  border: '1px solid var(--color-border)',
  background: 'transparent',
  color: 'var(--color-text-dim)',
  cursor: 'pointer',
  fontSize: 12,
  whiteSpace: 'nowrap',
}

function ThemeButton({ theme, isActive, onClick }: {
  theme: { id: string; name: string }
  isActive: boolean
  onClick: () => void
}) {
  const colors = THEME_COLORS[theme.id] ?? { bg: '#fff', accent: '#666' }
  return (
    <button type="button" data-theme-option={theme.id} aria-label={theme.name} aria-pressed={isActive}
      onClick={onClick}
      style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, background: 'none', border: 'none', cursor: 'pointer', padding: 4 }}>
      <div style={{ width: 52, height: 34, borderRadius: 'var(--radius-md)', background: colors.bg,
        border: `2px solid ${isActive ? colors.accent : 'rgba(0,0,0,0.12)'}`,
        boxShadow: isActive ? `0 0 0 2px ${colors.accent}40` : 'inset 0 0 0 1px rgba(0,0,0,0.1)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'all 0.15s' }}>
        <div style={{ width: 18, height: 9, borderRadius: 4, background: colors.accent }} />
      </div>
      <span style={{ fontSize: 11, color: 'var(--color-text-dim)', whiteSpace: 'nowrap' }}>{theme.name}</span>
    </button>
  )
}
