import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installWorkingStorage } from './workingStorage'

vi.mock('@capacitor/core', () => ({Capacitor: {isNativePlatform: () => true}}))

const original = Object.getOwnPropertyDescriptor(window,'localStorage')!
const legacy = new Map<string,string>()
const oldStorage = {
  get length() { return legacy.size },
  key: (index:number) => Array.from(legacy.keys())[index] ?? null,
  setItem: (key:string,value:string) => legacy.set(key,value),
  getItem: (key:string) => legacy.get(key) ?? null,
  clear: () => legacy.clear(),
}
const attachLegacy = () => Object.defineProperty(window,'localStorage',{value:oldStorage,configurable:true})
let committed: Record<string,string>
let rejectWrites: boolean

beforeEach(() => {
  committed = {}
  rejectWrites = false
  oldStorage.clear()
  attachLegacy()
  Object.defineProperty(window,'AnviliteWorkingStorage',{configurable:true,value:{transact:(payload:string) => {
    const [op,key,value] = JSON.parse(payload)
    if (op === 'read') return JSON.stringify(committed)
    if (rejectWrites) return null
    if (op === 'migrate') committed = {...key}
    if (op === 'set') committed[key] = value
    if (op === 'remove') delete committed[key]
    if (op === 'clear') committed = {}
    return 'ok'
  }}})
})
afterEach(() => {
  Object.defineProperty(window,'localStorage',original)
  Reflect.deleteProperty(window,'AnviliteWorkingStorage')
})

it('reads migrated data before stores hydrate and opens the committed version after a cold start', () => {
  oldStorage.setItem('task','local')
  installWorkingStorage()
  expect(window.localStorage.getItem('task')).toBe('local')
  expect(oldStorage.length).toBe(0)
  window.localStorage.setItem('task','edited')
  attachLegacy()
  installWorkingStorage()
  expect(window.localStorage.getItem('task')).toBe('edited')
  expect(window.localStorage.key(0)).toBe('task')
  window.localStorage.removeItem('task')
  expect(committed).toEqual({})
})

it('keeps the previous value and the original migration source after a failed commit', () => {
  oldStorage.setItem('task','offline')
  rejectWrites = true
  expect(installWorkingStorage).toThrow('android_storage_unavailable')
  expect(oldStorage.getItem('task')).toBe('offline')
  rejectWrites = false
  installWorkingStorage()
  rejectWrites = true
  expect(() => window.localStorage.setItem('task','next')).toThrow()
  expect(window.localStorage.getItem('task')).toBe('offline')
  expect(() => window.localStorage.clear()).toThrow()
  expect(committed.task).toBe('offline')
})
