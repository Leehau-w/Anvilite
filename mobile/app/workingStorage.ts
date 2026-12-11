import { Capacitor } from '@capacitor/core'

declare global {
  interface Window {
    AnviliteWorkingStorage?: { transact(payload:string):string|null }
  }
}

// Desktop stores hydrate as modules are imported. Install their Android storage
// first so the first screen, import rollback and sync markers see the same data.
export function installWorkingStorage() {
  if (!Capacitor.isNativePlatform()) return
  const bridge = window.AnviliteWorkingStorage
  if (!bridge) throw new Error('android_storage_unavailable')
  const transact = bridge.transact.bind(bridge)
  function request(...args: unknown[]): string {
    const result = transact(JSON.stringify(args))
    if (result === null) throw new Error('android_storage_unavailable')
    return result
  }
  const previous = window.localStorage
  let initial: Record<string,string> = JSON.parse(request('read'))
  if (!Object.keys(initial).length && previous.length) {
    const legacy = Object.fromEntries(Array.from({length:previous.length}, (_,i) => {
      const key = previous.key(i)!
      return [key, previous.getItem(key)!]
    }))
    request('migrate', legacy)
    initial = JSON.parse(request('read'))
  }
  // Remove the old copy only after the initial database transaction succeeded.
  // A later clear must not resurrect the stale WebView data.
  previous.clear()
  const values = new Map(Object.entries(initial))
  const storage:Storage = {
    get length() { return values.size },
    key(index) { return Array.from(values.keys())[index] ?? null },
    getItem(key) { return values.get(String(key)) ?? null },
    setItem(key,value) {
      key=String(key); value=String(value)
      if (values.get(key) === value) return
      request('set',key,value)
      values.set(key,value)
    },
    removeItem(key) {
      key=String(key)
      if (!values.has(key)) return
      request('remove',key)
      values.delete(key)
    },
    clear() {
      request('clear')
      values.clear()
    },
  }
  Object.defineProperty(window,'localStorage',{value:storage,configurable:true})
}
