import { beforeEach, expect, it, vi } from 'vitest'

beforeEach(() => { localStorage.clear(); vi.resetModules() })

it('uses the saved profile name for old account rows and the directory name for an untouched profile', async () => {
  localStorage.setItem('anvilite-accounts', JSON.stringify([
    { id: 'default', name: '旅行者', createdAt: '2026-01-01' },
    { id: 'second', name: 'Second', createdAt: '2026-01-01' },
  ]))
  localStorage.setItem('anvilite-character', JSON.stringify({state:{character:{name:'Leehau',level:7}},version:0}))
  const oldLink = JSON.stringify({workspace:'same-workspace'})
  localStorage.setItem('anvilite-phone-drive-link', oldLink)
  const accounts = await import('./accountManager')
  const { useCharacterStore } = await import('./characterStore')
  expect(accounts.getAccounts().map(a => a.name)).toEqual(['Leehau', 'Second'])
  expect(useCharacterStore.getState().character).toMatchObject({name:'Leehau',level:7})

  useCharacterStore.getState().setName('  Renamed  ')
  expect(accounts.getAccounts()[0].name).toBe('Renamed')
  useCharacterStore.getState().setName('旅行者')
  expect(accounts.getAccounts()[0].name).toBe('旅行者')
  expect(localStorage.getItem('anvilite-phone-drive-link')).toBe(oldLink)

  localStorage.setItem('anvilite-current-account','second')
  expect(() => useCharacterStore.getState().setName('Stale')).toThrow('account_changed')
  vi.resetModules()
  const second = (await import('./characterStore')).useCharacterStore
  expect(second.getState().character.name).toBe('Second')
  second.getState().setName('Updated second')
  expect((await import('./accountManager')).getAccounts().map(a => a.name)).toEqual(['旅行者','Updated second'])
})
