import { beforeEach, expect, it, vi } from 'vitest'
import { phoneDrive } from './drive'
import { exchange, type Replica } from '@/drive/replica'
import { keyOf, newJournal, type Rows } from '@/drive/protocol'
import type { DriveApi, DriveLink } from '@/drive/contract'

const folder={id:'folder',name:'Anvilite',createdTime:'2026-12-10',mimeType:'application/vnd.google-apps.folder',appProperties:{anvilite:'workspace-1',workspace:'w'}}
const link:DriveLink={folder:'folder',workspace:'w',email:'test@example.invalid'}
function server() {
  const files=new Map<string,{meta:{id:string};content:string}>()
  let offline=false, loseReply=false
  const json=(o:unknown,status=200)=>new Response(JSON.stringify(o),{status})
  const network:typeof fetch=async(url,init)=>{
    if (offline) throw Error('offline')
    const u=new URL(String(url)), p=u.searchParams
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer dummy')
    if(u.pathname.endsWith('/about')) return json({user:{emailAddress:link.email}})
    if(u.pathname.endsWith('/generateIds')) return json({ids:[crypto.randomUUID()]})
    if(u.pathname.endsWith('/startPageToken')) return json({startPageToken:String(files.size)})
    if(u.pathname.endsWith('/changes')) return json({newStartPageToken:String(files.size),changes:[...files.values()].slice(Number(p.get('pageToken'))).map(f=>({fileId:f.meta.id,file:f.meta}))})
    if(u.pathname.startsWith('/upload/')) {
      const boundary=new Headers(init?.headers).get('Content-Type')!.split('boundary=')[1]
      const [metaText,content]=String(init?.body).split('--'+boundary).slice(1,3).map(part=>part.slice(part.indexOf('\r\n\r\n')+4,-2))
      const meta=JSON.parse(metaText)
      if (files.has(meta.id)) return json({},409)
      files.set(meta.id,{meta,content})
      if (loseReply) {loseReply=false;throw Error('response lost')}
      return json(meta)
    }
    if(u.pathname.endsWith('/files')) return json({files:p.get('q')?.includes('appProperties has')?[folder]:[...files.values()].map(f=>f.meta)})
    const id=u.pathname.split('/').at(-1)!
    if (id==='folder') return json(folder)
    const file=files.get(id)
    return file ? p.get('alt')==='media' ? new Response(file.content) : json(file.meta) : json({},404)
  }
  return {network,files,online:(value:boolean)=>{offline=!value},dropReply:()=>{loseReply=true}}
}
function device(request:DriveApi['drive'],rows:Rows={}) {
  const state={rows,disk:newJournal() as Replica<Rows>}
  return {state,sync:()=>exchange(structuredClone(state.disk),{workspace:'w',read:()=>structuredClone(state.rows),current:()=>structuredClone(state.rows),
    prepare:structuredClone,request:r=>request('default',r),save:async j=>{state.disk=structuredClone(j)},protect:async()=>{},
    guard:()=>{},editing:()=>false,apply:(_before,after)=>{state.rows=after}})}
}
beforeEach(()=>localStorage.clear())
it('pairs once, merges three independent offline edits and replays a lost Android upload without duplicating it',async()=>{
  const cloud=server(), auth={authorize:vi.fn().mockResolvedValue({token:'dummy'})}
  const mobile=phoneDrive(auth,cloud.network)
  expect(await mobile('default',{op:'discover'})).toMatchObject({workspaces:[{id:folder.id}]})
  expect(await mobile('default',{op:'bind',folder:folder.id})).toEqual(link)
  const task=keyOf('task','shared')
  const a=device(phoneDrive(auth,cloud.network),{[task]:{id:'shared',title:'base',description:''}})
  const b=device(phoneDrive(auth,cloud.network)), phone=device(mobile)
  await a.sync(); await b.sync(); await phone.sync()
  cloud.online(false)
  a.state.rows[task].description='desktop A'
  b.state.rows[keyOf('flow','x')]={id:'x',title:'desktop B'}
  phone.state.rows[task].title='phone'
  await expect(phone.sync()).rejects.toThrow('offline')
  const reboot=device(phoneDrive(auth,cloud.network),structuredClone(phone.state.rows))
  reboot.state.disk=structuredClone(phone.state.disk)
  cloud.online(true); await a.sync(); await b.sync()
  cloud.dropReply(); await expect(reboot.sync()).rejects.toThrow('response lost')
  const count=cloud.files.size
  await reboot.sync(); await b.sync(); await a.sync()
  expect(cloud.files.size).toBe(count)
  expect(a.state.rows).toEqual(b.state.rows);expect(a.state.rows).toEqual(reboot.state.rows)
  expect(a.state.rows[task]).toMatchObject({title:'phone',description:'desktop A'})
  expect(auth.authorize.mock.calls.filter(([args])=>args.interactive)).toHaveLength(1)
  expect(auth.authorize.mock.calls.slice(1).every(([args])=>!args.interactive && args.email===link.email)).toBe(true)
  const cold = phoneDrive(auth,cloud.network)
  const calls = auth.authorize.mock.calls.length
  expect(await cold('default',{op:'status'})).toEqual(link)
  await expect(cold('default',{op:'discover'})).rejects.toThrow('workspace_already_bound')
  expect(auth.authorize).toHaveBeenCalledTimes(calls)
  await expect(mobile('other',{op:'status'})).rejects.toThrow('account_changed')
  await expect(mobile('default',{op:'list',workspace:'wrong'})).rejects.toThrow('workspace_not_bound')
})
