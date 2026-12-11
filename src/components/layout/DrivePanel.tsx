import { useState, useSyncExternalStore } from 'react'
import { useT, type Translations } from '@/i18n'
import { recoveryPaused } from '@/drive/localRecovery'
import { cancelDriveSetup, connectDrive, discoverDrive, disconnectDrive, getDriveStatus, observeDrive, syncNow } from '@/drive/service'
import type { Conflict } from '@/drive/protocol'

function errorHint(error: string,t: Translations['drive']) {
  if (error.includes('android_authorization_failed')) return t.androidAuth
  if (error.includes('local_recovery')) return t.backupFailed
  if (error.includes('setup_expired')) return t.expired
  if (error.includes('authorization_timeout')) return t.authTimeout
  if (error.includes('authorize_again') || error.includes('401')) return t.reauth
  if (error.includes('oauth_client')) return t.client
  if (error.includes('encryption_unavailable')) return t.noEncryption
  if (/drive_http_40[34]|invalid_workspace/.test(error)) return t.access
  if (/invalid_|missing_history|collision|recovery_conflict/.test(error)) return t.invalid
  if (error.includes('conflict_changed')) return t.changed
  return t.retry
}

function ConflictRow({conflict,device,busy}: {conflict: Conflict;device: string;busy: boolean}) {
  const t = useT().drive
  const c = conflict
  const title = c.choices.map(x => x.value?.title ?? x.value?.name).find(x => typeof x === 'string')
  const partial = c.fields.includes('progress') && c.choices.every(v => {
    const p = v.value?.progress
    return p && typeof p === 'object' && !Array.isArray(p) && Number(p.currentCycleCount) > 0
  })
  return <details data-drive-conflict className="sync-disclosure">
    <summary>{t.conflict} · {String(title ?? t.record)}</summary>
    {partial && <p className="sync-note">{t.partial}</p>}
    {c.choices.map(v => {
      const source = v.device === device ? t.thisDevice : t.otherDevice
      const changes = v.value && c.fields.filter(field => Object.hasOwn(v.value!,field) && ['string','number'].includes(typeof v.value![field]))
      return <div className="sync-version" key={v.head}>
        <div className="sync-line"><strong>{source}</strong><button type="button" disabled={busy} onClick={() => void syncNow({conflict:c,head:v.head})}>{t.use}</button></div>
        {!v.value ? <span>{t.deleted}</span> : changes && changes.length === c.fields.length && changes.length > 0 ? changes.map(field =>
          <p key={field}>{String(v.value![field]) || t.empty}</p>) : <pre>{JSON.stringify(v.value,null,2)}</pre>}
      </div>
    })}
  </details>
}
export function DrivePanel({accountHint}: {accountHint?: string} = {}) {
  const t = useT().drive
  const s = useSyncExternalStore(observeDrive,getDriveStatus)
  const [workspace,setWorkspace] = useState('')
  const [manual,setManual] = useState('')
  const [advanced,setAdvanced] = useState(false)
  const [unlink,setUnlink] = useState(false)
  const [copyNote,setCopyNote] = useState('')
  const busy = s.phase === 'working'
  const found = s.setup?.workspaces ?? []
  const selected = found.some(w => w.id === workspace) ? workspace : found[0]?.id ?? ''
  const canJoin = /^[a-zA-Z0-9_-]{1,220}$/.test(manual.trim())
  function resetForm() { setManual(''); setWorkspace(''); setAdvanced(false); setUnlink(false); setCopyNote('') }
  return <div data-drive-panel className="sync-provider">
    {s.link ? <>
      <div className="sync-line"><div className="sync-identity"><strong>{s.link.email}</strong>
        <span role="status" className="sync-note">{t[s.phase]}{s.pending ? ' · '+t.pending+' '+s.pending : ''}
          {s.last > 0 && <span> · {new Date(s.last).toLocaleString([], {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}</span>}
        </span></div>
        <button type="button" className="sync-primary" disabled={busy || recoveryPaused()} onClick={() => void syncNow()}>{t.now}</button>
      </div>
      {s.conflicts.map(c => <ConflictRow key={c.key} conflict={c} device={s.device} busy={busy}/>)}
      <details className="sync-disclosure">
        <summary>{t.manage}</summary>
        <div className="sync-line"><label className="sync-identity">{t.folder}<input readOnly value={s.link.folder} onFocus={e => e.target.select()} /></label>
          <button type="button" onClick={async () => {
            try { await navigator.clipboard.writeText(s.link!.folder); setCopyNote(t.copied) } catch { setCopyNote(t.selectCopy) }
          }}>{t.copy}</button></div>
        {copyNote && <span role="status" className="sync-note">{copyNote}</span>}
        <div className="sync-actions"><button type="button" disabled={busy} onClick={() => void connectDrive()}>{t.authorize}</button>
          <button type="button" disabled={busy} onClick={() => setUnlink(true)}>{t.unlink}</button></div>
        {unlink && <div className="sync-confirm"><p>{t.unlinkHint}</p><div className="sync-actions">
          <button type="button" disabled={busy} onClick={() => { resetForm(); void disconnectDrive() }}>{t.confirmUnlink}</button>
          <button type="button" onClick={() => setUnlink(false)}>{t.cancel}</button></div></div>}
      </details>
    </> : s.setup ? <>
      <div className="sync-identity"><strong>{s.setup.email}</strong><span className="sync-note">{found.length ? t.chooseLibrary : t.firstLibrary}</span></div>
      {!!found.length && <div className="sync-line"><select aria-label={t.library} value={selected} disabled={busy} onChange={e => setWorkspace(e.target.value)}>
        {found.map(w => <option key={w.id} value={w.id}>{w.name} · {new Date(w.createdTime).toLocaleDateString()} · {w.id.slice(-6)}</option>)}</select>
        <button className="sync-primary" type="button" disabled={busy} onClick={() => void connectDrive(selected)}>{t.join}</button></div>}
      <div className="sync-actions"><button type="button" className={found.length ? '' : 'sync-primary'} disabled={busy} onClick={() => void connectDrive()}>{t.create}</button>
        <button type="button" disabled={busy} onClick={() => { resetForm(); void cancelDriveSetup() }}>{t.cancel}</button></div>
      <details className="sync-disclosure" open={advanced} onToggle={e => setAdvanced(e.currentTarget.open)}>
        <summary>{t.byId}</summary><form className="sync-line" onSubmit={e => {e.preventDefault(); if (canJoin && !busy) void connectDrive(manual.trim())}}>
          <input aria-label={t.folder} placeholder={t.folder} value={manual} disabled={busy} onChange={e => setManual(e.target.value)}/>
          <button type="submit" disabled={busy || !canJoin}>{t.join}</button></form>
      </details>
    </> : <div className="sync-line"><div className="sync-identity"><strong>{busy ? t.authorizing : t.off}</strong>
      <span className="sync-note">{accountHint ?? t.accountHint}</span></div>
      <button type="button" disabled={busy} className="sync-primary" onClick={() => {resetForm(); void discoverDrive()}}>{t.connect}</button></div>}
    {s.error && <p role="alert" className="sync-error">{errorHint(s.error,t)}</p>}
  </div>
}
