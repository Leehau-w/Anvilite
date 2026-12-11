import { syncPlatform } from '@/drive/platform'
import { useEffect, useState } from 'react'
import { useT } from '@/i18n'
import { recoveryEvent, recoveryPoints, savingFailed } from '@/drive/localRecovery'
import { restoreLocalVersion } from '@/drive/service'
import type { RecoveryPoint } from '@/drive/recoveryContract'

export function LocalRecoveryPanel({syncBusy}: {syncBusy: boolean}) {
  const t = useT().recovery
  const [points,setPoints] = useState<RecoveryPoint[]>([])
  const [selected,setSelected] = useState('')
  const [confirm,setConfirm] = useState<RecoveryPoint | null>(null)
  const [busy,setBusy] = useState(false)
  const [problem,setProblem] = useState('')
  const available = !!syncPlatform()?.localRecovery
  useEffect(() => {
    if (!available) return
    let active = true, generation = 0
    const refresh = () => {
      const seq = ++generation
      void recoveryPoints().then(list => {
        if (!active || generation !== seq) return
        setPoints(list)
        setSelected(old => list.some(p => p.id === old) ? old : (list[0]?.id ?? ''))
        setProblem(savingFailed() ? t.failed : '')
      }).catch(() => { if (active && generation === seq) setProblem(t.failed) })
    }
    refresh()
    window.addEventListener(recoveryEvent,refresh)
    return () => { active = false; window.removeEventListener(recoveryEvent,refresh) }
  },[available,t.failed])
  if (!available) return null
  const label = (p: RecoveryPoint) => t[p.reason]+' · '+new Date(p.at).toLocaleString()
  async function restore() {
    if (!confirm) return
    setBusy(true); setProblem('')
    try { await restoreLocalVersion(confirm.id) }
    catch (e) {
      setProblem(String(e).includes('close_editor') ? t.closeEditor : String(e).includes('recovery_changed') ? t.changed : t.failed)
      setConfirm(null)
    } finally { setBusy(false) }
  }
  return <details data-local-recovery className="sync-disclosure sync-recovery">
    <summary>{t.title}</summary>
    {!points.length && !problem && <p className="sync-note">{t.none}</p>}
    {points.length > 0 && <>
      <select aria-label={t.title} value={selected} disabled={busy || !!confirm} onChange={e => setSelected(e.target.value)}>
        {points.map(p => <option value={p.id} key={p.id}>{label(p)}</option>)}
      </select>
      {confirm ? <>
        <p style={{margin:0}}>{label(confirm)} · {t.confirm}</p>
        <div style={{display:'flex',gap:8}}>
          <button type="button" disabled={busy || syncBusy} onClick={() => void restore()}>{t.apply}</button>
          <button type="button" disabled={busy} onClick={() => setConfirm(null)}>{t.cancel}</button>
        </div>
      </> : <button type="button" disabled={syncBusy || !selected} onClick={() => setConfirm(points.find(p => p.id === selected) ?? null)}>{t.restoreButton}</button>}
    </>}
    {problem && <span role="alert">{problem}</span>}
  </details>
}
