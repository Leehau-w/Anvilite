import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { localRecovery } from '../../electron/localRecovery'
import type { RecoveryRequest, RecoveryPoint } from './recoveryContract'

let profile: string
beforeEach(() => { profile = fs.mkdtempSync(path.join(os.tmpdir(),'anvilite-recovery-test-')) })
afterEach(() => { fs.rmSync(profile,{recursive:true,force:true}) })
const check = () => {}
const write = (file: string,text: string) => fs.writeFileSync(file,text)
const call = (r: RecoveryRequest,account = 'a') => localRecovery(profile,account,r,check,write)
const content = (title: string,account='a') => JSON.stringify({exportVersion:1,exportedAt:new Date().toISOString(),accountId:account,data:{tasks:[title]}})
const points = () => call({op:'list'}) as RecoveryPoint[]
it('keeps the local edit after multiple remote writes and a cold initialization',() => {
  const original = content('local edit')
  const latest = call({op:'latest',content:original}) as RecoveryPoint
  const before1 = call({op:'archive',reason:'drive',content:original}) as RecoveryPoint
  call({op:'archive',reason:'drive',content:content('cloud v1')})
  call({op:'latest',initialize:true,content:content('cloud v2')})
  expect(points()).toHaveLength(3)
  expect(JSON.parse(call({op:'read',id:latest.id}) as string).data.tasks).toEqual(['local edit'])
  call({op:'latest',content:content('new local edit')})
  expect(()=>call({op:'read',id:latest.id})).toThrow('recovery_changed')
  expect(call({op:'read',id:before1.id})).toBe(original)
})
it('isolates accounts and verifies archives independently of the latest file',() => {
  const original = content('a')
  const archive = call({op:'archive',reason:'import',content:original}) as RecoveryPoint
  call({op:'latest',content:original})
  expect(()=>call({op:'latest',content:original},'b')).toThrow('invalid_recovery')
  expect(call({op:'list'},'b')).toEqual([])
  expect(()=>call({op:'read',id:archive.id},'b')).toThrow()
  expect(()=>call({op:'read',id:'../../elsewhere'})).toThrow('invalid_recovery')
  const dir = path.join(profile,'local-recovery',fs.readdirSync(path.join(profile,'local-recovery'))[0])
  fs.writeFileSync(path.join(dir,'latest.json'),content('damaged'))
  expect(points()).toEqual([archive])
  expect(call({op:'read',id:archive.id})).toBe(original)
  fs.writeFileSync(path.join(dir,archive.id+'.json'),content('modified'))
  expect(()=>call({op:'read',id:archive.id})).toThrow('invalid_recovery')
  expect(()=>call({op:'archive',reason:'import',content:original})).toThrow('invalid_recovery')
})
it('deduplicates successive checkpoints without replacing the last readable file after a disk error',() => {
  const original=content('one'), a=call({op:'archive',reason:'restore',content:original})
  expect(call({op:'archive',reason:'restore',content:content('one')})).toEqual(a)
  const p=call({op:'latest',content:original}) as RecoveryPoint
  const failed=vi.fn(()=>{throw Error('ENOSPC')})
  expect(()=>localRecovery(profile,'a',{op:'latest',content:content('two')},check,failed)).toThrow('ENOSPC')
  expect(JSON.parse(call({op:'read',id:p.id}) as string).data.tasks).toEqual(['one'])
})
