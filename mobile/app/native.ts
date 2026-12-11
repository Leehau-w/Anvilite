import { registerPlugin } from '@capacitor/core'
import type { RecoveryPoint, RecoveryRequest, RecoveryApi } from '@/drive/recoveryContract'
import type { ReplicaStorage } from '@/drive/database'
import { hashContent } from '@/drive/files'
import { assertAccountBindingCurrent, getBoundAccountId } from '@/stores/accountManager'

export const phoneStorage = registerPlugin<{
  save(args: {id:string;kind:string;content:string;keep?:boolean}): Promise<RecoveryPoint>
  read(args: {id:string}): Promise<{content?:string}>
  list(): Promise<{entries:RecoveryPoint[]}>
  exportDocument(args: {content:string}): Promise<void>
}>('PhoneStorage')

// A SQLite record contains one entire revision, including outbox, cursor and pending application.
function journalId(key:string) { return 'journal:'+key }
export const journal:ReplicaStorage = {
  async load(key) {
    const {content}=await phoneStorage.read({id:journalId(key)})
    return content===undefined ? undefined : JSON.parse(content)
  },
  async save(key,value) {
    await phoneStorage.save({id:journalId(key),kind:'journal',content:JSON.stringify(value)})
  },
  async abandon(account) {
    const {entries}=await phoneStorage.list()
    for (const entry of entries) {
      if (!entry.id.startsWith('journal:')) continue
      const key = entry.id.slice('journal:'.length)
      if (JSON.parse(key)[0]!==account) continue
      const replica=await this.load(key)
      if (!replica?.transaction) continue
      delete replica.transaction; delete replica.applying
      await this.save(key,replica)
    }
  },
}

export const authorization = registerPlugin<{
  authorize(options: {interactive:boolean;email?:string}): Promise<{token:string}>
}>('DriveAuthorization')

async function recover(account: string,r: RecoveryRequest): Promise<RecoveryPoint | RecoveryPoint[] | string> {
  assertAccountBindingCurrent()
  if (account !== getBoundAccountId()) throw Error('account_changed')
  const prefix = encodeURIComponent(account) + '/'
  const latest = prefix+'latest'
  async function localPoint(p:RecoveryPoint) {
    const {content} = await phoneStorage.read({id:latest})
    if (!content) throw Error('invalid_recovery')
    return {...p,id:latest+'/'+await hashContent(content)}
  }
  if (r.op === 'list') {
    const {entries} = await phoneStorage.list()
    return Promise.all(entries.filter(p=>p.id.startsWith(prefix)).map(p=>p.id===latest ? localPoint(p) : p))
  }
  if (r.op === 'read') {
    if (!r.id.startsWith(prefix)) throw Error('invalid_recovery')
    const isLatest = r.id.startsWith(latest+'/')
    const {content} = await phoneStorage.read({id:isLatest ? latest : r.id})
    if (!content || (isLatest && r.id !== latest+'/'+await hashContent(content))) throw Error('recovery_changed')
    return content
  }
  const snapshot = JSON.parse(r.content)
  if (snapshot.accountId !== account || !snapshot.data || snapshot.exportVersion !== 1) throw Error('invalid_recovery')
  if (r.op === 'latest') {
    const point = await phoneStorage.save({id:latest,kind:'local',content:r.content,keep:r.initialize})
    return point
  }
  const id = prefix+r.reason+'/'+await hashContent(JSON.stringify(snapshot.data))
  return phoneStorage.save({id,kind:r.reason,content:r.content,keep:true})
}
export const recovery: RecoveryApi['localRecovery'] = recover as RecoveryApi['localRecovery']
