import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { ArchiveReason, RecoveryPoint, RecoveryRequest } from '../src/drive/recoveryContract'

const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const entry = /^(\d{13})-(drive|folder|import|restore|selected)-([a-f0-9]{64})$/
const reasons: ArchiveReason[] = ['drive','folder','import','restore','selected']
type AtomicWrite = (file: string,text: string,check: () => void) => void

// Stored only under the Electron profile. No API accepts a directory or a file name.
export function localRecovery(profile: string,account: string,r: RecoveryRequest,check: () => void,write: AtomicWrite) {
  check()
  const dir = path.join(profile,'local-recovery',sha(account))
  const latest = path.join(dir,'latest.json')
  function payload(text: string) {
    if (typeof text !== 'string' || Buffer.byteLength(text) > 100*1024*1024) throw Error('recovery_size')
    const data = JSON.parse(text)
    if (data?.accountId !== account || data.exportVersion !== 1 || !data.data || !Number.isFinite(Date.parse(data.exportedAt))) throw Error('invalid_recovery')
    // Timestamp is presentation metadata. Identical business data need only one copy.
    const revision = sha(JSON.stringify([data.accountId,data.exportVersion,data.data]))
    return { data, revision }
  }
  function local() {
    if (!fs.existsSync(latest)) return null
    const text = fs.readFileSync(latest,'utf8')
    const {data,revision} = payload(text)
    if (revision !== data.localRecoveryHash) throw Error('invalid_recovery')
    delete data.localRecoveryHash
    const point: RecoveryPoint = {id:'local-'+revision,reason:'local',at:Date.parse(data.exportedAt)}
    return {point,text:JSON.stringify(data)}
  }
  function archives(): RecoveryPoint[] {
    if (!fs.existsSync(dir)) return []
    return fs.readdirSync(dir).flatMap(file => {
      if (!file.endsWith('.json')) return []
      const id = file.slice(0,-5), m = entry.exec(id)
      return m ? [{id,at:Number(m[1]),reason:m[2] as ArchiveReason}] : []
    }).sort((a,b) => b.at-a.at || b.id.localeCompare(a.id))
  }
  if (r.op === 'list') {
    const history = archives()
    try {
      const point = local()?.point
      return [...(point ? [point] : []),...history]
    } catch (e) {
      if (!history.length) throw e
      return history
    }
  }
  if (r.op === 'read') {
    if (typeof r.id !== 'string') throw Error('invalid_recovery')
    if (r.id.startsWith('local-')) {
      const value = local()
      if (!value || value.point.id !== r.id) throw Error('recovery_changed')
      return value.text
    }
    const m = entry.exec(r.id)
    if (!m) throw Error('invalid_recovery')
    const text = fs.readFileSync(path.join(dir,r.id+'.json'),'utf8')
    if (payload(text).revision !== m[3]) throw Error('invalid_recovery')
    return text
  }
  if (r.op !== 'latest' && r.op !== 'archive') throw Error('invalid_recovery')
  const {data,revision} = payload(r.content)
  fs.mkdirSync(dir,{recursive:true})
  if (r.op === 'latest') {
    const previous = local()?.point
    if (previous && (r.initialize || previous.id === 'local-'+revision)) return previous
    write(latest,JSON.stringify({...data,localRecoveryHash:revision}),check)
    return {id:'local-'+revision,at:Date.parse(data.exportedAt),reason:'local'} satisfies RecoveryPoint
  }
  if (!reasons.includes(r.reason)) throw Error('invalid_recovery')
  const prior = archives().find(p => p.reason === r.reason && p.id.endsWith('-'+revision))
  if (prior) {
    // Fail closed if a supposedly identical recovery file is unreadable or damaged.
    if (payload(fs.readFileSync(path.join(dir,prior.id+'.json'),'utf8')).revision !== revision) throw Error('invalid_recovery')
    return prior
  }
  const at = Date.now(), id = at+'-'+r.reason+'-'+revision
  write(path.join(dir,id+'.json'),r.content,check)
  return {at,id,reason:r.reason} satisfies RecoveryPoint
}
