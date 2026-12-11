import type { Replica } from './replica'
import type { Slices } from './storeData'

export interface ReplicaStorage {
  load(key:string): Promise<Replica<Slices> | undefined>
  save(key:string,value:Replica<Slices>): Promise<void>
  abandon(account:string): Promise<void>
}
let phone: ReplicaStorage | undefined
export function setMobileReplicaStorage(storage:ReplicaStorage) { phone = storage }

// One IndexedDB transaction stores the outbox, merge bases, cursor and any pending multi-store write.
let opening: Promise<IDBDatabase> | undefined
function database() {
  return opening ??= new Promise<IDBDatabase>((resolve,reject) => {
    const request = indexedDB.open('anvilite-drive-v1',1)
    request.onupgradeneeded = () => request.result.createObjectStore('accounts')
    request.onerror = () => { opening = undefined; reject(request.error) }
    request.onsuccess = () => resolve(request.result)
  })
}
export async function loadReplica(key: string): Promise<Replica<Slices> | undefined> {
  if (phone) return phone.load(key)
  const db = await database()
  return new Promise((resolve,reject) => {
    const request = db.transaction('accounts').objectStore('accounts').get(key)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}
// A restored account may later rejoin any of its workspaces. In-memory redo data from
// before the restore must never replay over the user's chosen version.
export async function abandonPendingRemoteWrites(account: string) {
  if (phone) return phone.abandon(account)
  const db = await database()
  await new Promise<void>((resolve,reject) => {
    const tx = db.transaction('accounts','readwrite',{durability:'strict'})
    const cursor = tx.objectStore('accounts').openCursor()
    cursor.onsuccess = () => {
      const item = cursor.result
      if (!item) return
      if (typeof item.key === 'string' && JSON.parse(item.key)[0] === account) {
        const journal = item.value as Replica<Slices>
        if (journal.transaction) {
          delete journal.transaction
          delete journal.applying
          item.update(journal)
        }
      }
      item.continue()
    }
    tx.oncomplete = () => resolve()
    tx.onabort = tx.onerror = () => reject(tx.error ?? Error('journal_write_failed'))
  })
}

export async function saveReplica(key: string,value: Replica<Slices>) {
  if (phone) return phone.save(key,value)
  const db = await database()
  await new Promise<void>((resolve,reject) => {
    const tx = db.transaction('accounts','readwrite',{ durability:'strict' })
    tx.objectStore('accounts').put(value,key)
    tx.oncomplete = () => resolve()
    tx.onabort = tx.onerror = () => reject(tx.error ?? Error('journal_write_failed'))
  })
}
