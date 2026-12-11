import { useRef, useState, useSyncExternalStore } from 'react'
import { Capacitor } from '@capacitor/core'
import { useT } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'
import { DrivePanel } from '@/components/layout/DrivePanel'
import { LocalRecoveryPanel } from '@/components/layout/LocalRecoveryPanel'
import { getDriveStatus, observeDrive, restoreLocalVersion, resumeAfterRestore } from '@/drive/service'
import { recoveryPaused } from '@/drive/localRecovery'
import { buildExportPayload, serializeExportData, parseImportText, type ExportData } from '@/utils/dataExport'
import { getBoundAccountId } from '@/stores/accountManager'
import { phoneStorage, recovery } from './native'

export function SyncPage() {
  const t=useT(), language=useSettingsStore(s=>s.settings.language)
  const drive=useSyncExternalStore(observeDrive,getDriveStatus)
  const picker=useRef<HTMLInputElement>(null)
  const [source,setSource]=useState<{name:string;data:ExportData}|null>(null)
  const [busy,setBusy]=useState(false), [message,setMessage]=useState('')
  async function choose(file?:File) {
    if (!file) return
    try {
      const result=parseImportText(await file.text())
      const known=buildExportPayload().data
      if (!result.data || Object.keys(result.data.data).some(key=>!Object.hasOwn(known,key))) throw Error()
      setSource({name:file.name,data:result.data}); setMessage('')
    } catch {setMessage(t.mobile.invalidBackup)}
  }
  async function restore() {
    if (!source || busy) return
    setBusy(true)
    try {
      const account=getBoundAccountId()
      const version=await recovery(account,{op:'archive',reason:'selected',content:serializeExportData({...source.data,accountId:account})})
      await restoreLocalVersion(version.id)
    } catch {setMessage(t.recovery.failed)} finally {setBusy(false)}
  }
  async function save() {
    setBusy(true)
    try { await phoneStorage.exportDocument({content:serializeExportData()}); setMessage(t.data_exportSuccess) }
    catch (e) { if (!String(e).includes('canceled')) setMessage(t.data_exportError) }
    finally {setBusy(false)}
  }
  return <><header><h1>{t.data_section}</h1></header>
    <section className="sync-settings"><h2>Google Drive</h2>
      {Capacitor.isNativePlatform() ? <DrivePanel accountHint={t.mobile.driveHint}/> : <p>{t.mobile.nativeOnly}</p>}
      {recoveryPaused() && <div className="sync-line">{t.drive.paused}<button onClick={()=>void resumeAfterRestore()}>{t.drive.resume}</button></div>}
    </section>
    <section className="sync-settings"><h2>{t.mobile.backup}</h2>
      <div className="actions"><button disabled={busy || !Capacitor.isNativePlatform()} onClick={()=>void save()}>{t.data_export}</button>
      <button disabled={busy || !Capacitor.isNativePlatform()} onClick={()=>picker.current?.click()}>{t.data_import}</button></div>
      <input ref={picker} hidden type="file" accept=".json,application/json" onChange={e=>{const file=e.target.files?.[0];e.target.value='';void choose(file)}}/>
      {source && <div><strong>{source.name}</strong><p>{t.recovery.confirm}</p><div className="actions">
        <button disabled={busy || drive.phase==='working'} onClick={()=>void restore()}>{t.data_importConfirm}</button>
        <button disabled={busy} onClick={()=>setSource(null)}>{t.common_cancel}</button></div></div>}
      {message && <p role="status">{message}</p>}
      <LocalRecoveryPanel syncBusy={busy || drive.phase==='working'}/>
    </section>
    <label className="language">{t.mobile.language}<select value={language} onChange={e=>useSettingsStore.getState().setLanguage(e.target.value==='en'?'en':'zh')}>
      <option value="zh">中文</option><option value="en">English</option></select></label>
  </>
}
