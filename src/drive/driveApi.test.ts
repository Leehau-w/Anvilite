import { expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { DriveFiles } from './files'

const link={folder:'folder',workspace:'test',email:'dummy@example.invalid'}
const content=JSON.stringify({protocol:1,workspace:'test',id:'batch'})
const file={id:'file',digest:createHash('sha256').update(content).digest('hex')}
const meta={id:'file',parents:['folder'],mimeType:'application/json',appProperties:{anvilite:'batch-1',workspace:'test',digest:file.digest}}
const json=(o: unknown,status=200)=>new Response(JSON.stringify(o),{status})

it('accepts a create replay only if the original Drive file, workspace and SHA-256 all match',async()=>{
  const http=vi.fn(async (url:string,init?: RequestInit)=>{
    if (init?.method==='POST') {
      expect(String(init.body)).toContain('"id":"file"')
      return json({},409)
    }
    return url.endsWith('alt=media') ? new Response(content) : json(meta)
  })
  const api=new DriveFiles(http)
  await expect(api.create(link,file.id,content)).resolves.toBe(file.digest)
  expect(http).toHaveBeenCalledTimes(3)
  http.mockImplementation(async (url,_init)=>url.includes('/upload/') ? json({},409) : json({...meta,parents:['other']}))
  await expect(api.create(link,file.id,content)).rejects.toThrow('invalid_batch')
  http.mockImplementation(async url=>url.endsWith('alt=media') ? new Response('changed') : json(meta))
  await expect(api.read(link,file)).rejects.toThrow('invalid_digest')
})
it('scopes listing and changes to the paired folder, preserves pagination and reports removals',async()=>{
  const api=new DriveFiles(async url=>{
    const u=new URL(url)
    if(u.pathname.endsWith('/changes')){
      expect(u.searchParams.get('pageToken')).toBe('cursor')
      return json({newStartPageToken:'end',changes:[{fileId:'file',file:meta},{fileId:'gone',removed:true}]})
    }
    expect(u.searchParams.get('q')).toBe("'folder' in parents and trashed = false")
    return json({nextPageToken:'page2',files:[meta]})
  })
  await expect(api.page(link,false)).resolves.toEqual({files:[file],missing:[],next:'page2'})
  await expect(api.page(link,true,'cursor')).resolves.toMatchObject({files:[file],missing:['gone'],cursor:'end'})
})
it('rejects inaccessible, incomplete and newer-protocol workspaces without writing',async()=>{
  const wrong=new DriveFiles(async()=>json({id:'folder',mimeType:'application/vnd.google-apps.folder',appProperties:{anvilite:'workspace-2'}}))
  await expect(wrong.pair('folder')).rejects.toThrow('invalid_workspace')
  const partial=new DriveFiles(async()=>json({incompleteSearch:true,files:[]}))
  await expect(partial.page(link,false)).rejects.toThrow('missing_history')
  const denied=new DriveFiles(async()=>json({},403))
  await expect(denied.check(link)).rejects.toThrow('drive_http_403')
})

const workspace = {
  id:'folder', name:'Anvilite', createdTime:'2026-12-10T12:00:00Z',
  mimeType:'application/vnd.google-apps.folder',appProperties:{anvilite:'workspace-1',workspace:'test'},
}
it('discovers marked workspaces across pages without creating or joining one',async()=>{
  const http=vi.fn(async (url:string,init?:RequestInit)=>{
    expect(init?.method ?? 'GET').toBe('GET')
    const u=new URL(url)
    if (u.pathname.endsWith('/about')) return json({user:{emailAddress:link.email}})
    const query=u.searchParams.get('q')
    expect(query).toContain('trashed = false')
    expect(query).toContain("value='workspace-1'")
    return u.searchParams.get('pageToken')==='next'
      ? json({files:[{...workspace,id:'other'}]})
      : json({nextPageToken:'next',files:[workspace,{...workspace,appProperties:{anvilite:'workspace-2'}}]})
  })
  const setup=await new DriveFiles(http).discover()
  expect(setup.email).toBe(link.email)
  expect(setup.workspaces.map(w=>w.id)).toEqual(['folder','other'])
  expect(http).toHaveBeenCalledTimes(3)
  http.mockImplementation(async url=>url.includes('/about') ? json({user:{emailAddress:link.email}}) : json({files:[],incompleteSearch:true}))
  await expect(new DriveFiles(http).discover()).rejects.toThrow('drive_search_incomplete')
})
it('reuses the allocated folder after a lost create response and rejects an unrelated workspace',async()=>{
  const allocation={id:workspace.id,workspace:'test'}
  let folder: typeof workspace | undefined
  let creations=0
  const api=new DriveFiles(async (url,init)=>{
    if (url.includes('/about')) return json({user:{emailAddress:link.email}})
    if (init?.method==='POST') {
      expect(JSON.parse(String(init.body))).toMatchObject({id:allocation.id,appProperties:workspace.appProperties})
      if (folder) return json({},409)
      creations++
      folder=workspace
      throw Error('network reply lost')
    }
    return json(folder)
  })
  await expect(api.pair(undefined,allocation)).rejects.toThrow('network reply lost')
  await expect(api.pair(undefined,allocation)).resolves.toEqual(link)
  expect(creations).toBe(1)
  folder={...workspace,appProperties:{...workspace.appProperties,workspace:'different'}}
  await expect(api.pair(undefined,allocation)).rejects.toThrow('invalid_workspace')
})
