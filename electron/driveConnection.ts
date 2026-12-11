import { app, dialog, shell, safeStorage } from 'electron'
import { createServer } from 'node:http'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DriveFiles, fileId } from './driveApi'
import type { DriveRequest, DriveResult, DriveLink } from '../src/drive/contract'

const tokenUrl = 'https://oauth2.googleapis.com/token'
const scope = 'https://www.googleapis.com/auth/drive.file'
interface Credentials { id: string; secret: string; refresh: string; link: DriveLink }
async function tokens(params: Record<string,string>) {
  const response = await fetch(tokenUrl,{method:'POST',body:new URLSearchParams(params),signal:AbortSignal.timeout(30000)})
  if (!response.ok) throw Error(response.status === 400 || response.status === 401 ? 'authorize_again' : 'token_unavailable')
  const result = await response.json() as { access_token?: unknown; refresh_token?: unknown }
  if (typeof result?.access_token !== 'string' || (result.refresh_token !== undefined && typeof result.refresh_token !== 'string')) throw Error('authorize_again')
  return result as { access_token: string; refresh_token?: string }
}

async function authorize(id: string,secret: string) {
  const verifier = randomBytes(48).toString('base64url'), state = randomBytes(32).toString('base64url')
  const server = createServer()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await new Promise<void>((resolve,reject) => { server.once('error',reject); server.listen(0,'127.0.0.1',resolve) })
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('callback_unavailable')
    const redirect = 'http://127.0.0.1:'+address.port+'/oauth2callback'
    const params = new URLSearchParams({client_id:id,redirect_uri:redirect,response_type:'code',scope,
      access_type:'offline',prompt:'consent select_account',state,code_challenge_method:'S256',
      code_challenge:createHash('sha256').update(verifier).digest('base64url')})
    const code = await new Promise<string>((resolve,reject) => {
      timer = setTimeout(() => reject(Error('authorization_timeout')),180000)
      server.on('request',(req,res) => {
        let u: URL
        try { u = new URL(req.url ?? '',redirect) } catch { res.writeHead(400).end(); return }
        if (req.method !== 'GET' || req.headers.host !== new URL(redirect).host || u.pathname !== '/oauth2callback' || u.searchParams.get('state') !== state) {
          res.writeHead(400).end(); return
        }
        res.writeHead(200,{'Content-Type':'text/plain; charset=UTF-8','Cache-Control':'no-store'}).end('Return to Anvilite.')
        const value = u.searchParams.get('code')
        if (value) resolve(value); else reject(Error('authorization_canceled'))
      })
      void shell.openExternal('https://accounts.google.com/o/oauth2/v2/auth?'+params).catch(reject)
    })
    return await tokens({client_id:id,client_secret:secret,code,redirect_uri:redirect,code_verifier:verifier,grant_type:'authorization_code'})
  } finally { clearTimeout(timer); server.closeAllConnections(); server.close() }
}

type Atomic = (file: string,data: string,recheck: () => void) => void
const access = new Map<string,{token:string;until:number}>()
const busy = new Set<string>()
type Setup = Omit<Credentials,'link'> & { token: string; email: string; expires: number; newFolder?: {id:string;workspace:string} }
const pairing = new Map<string,Setup>()
export function clearDriveSetups() { pairing.clear() }

async function desktopClient(saved: Credentials | null,check: () => void) {
  if (saved) return {client_id:saved.id,client_secret:saved.secret}
  let source = path.join(process.resourcesPath,'google-drive-desktop.json')
  if (!app.isPackaged || !fs.existsSync(source)) {
    const title = app.getLocale().startsWith('zh') ? '选择 Google 桌面应用客户端 JSON' : 'Choose the Google desktop OAuth client JSON'
    const pick = await dialog.showOpenDialog({title,properties:['openFile'],filters:[{name:'Google OAuth desktop client',extensions:['json']}]})
    check()
    if (pick.canceled || !pick.filePaths[0]) throw Error('authorization_canceled')
    source = pick.filePaths[0]
  }
  try {
    if (fs.statSync(source).size > 65536) throw Error()
    const client = JSON.parse(fs.readFileSync(source,'utf8')).installed
    if (typeof client?.client_id !== 'string' || !client.client_id.endsWith('.apps.googleusercontent.com') ||
        typeof client.client_secret !== 'string') throw Error()
    return {client_id:client.client_id as string,client_secret:client.client_secret as string}
  } catch { throw Error('invalid_oauth_client') }
}
function filesFor(token: string,check: () => void) {
  return new DriveFiles((url,init) => {
    check()
    return fetch(url,{...init,signal:AbortSignal.timeout(30000),headers:{...init?.headers,Authorization:'Bearer '+token}})
  })
}
export async function driveRequest(account: string,r: DriveRequest,check: () => void,atomic: Atomic): Promise<DriveResult> {
  check()
  if (busy.has(account)) throw Error('drive_busy')
  busy.add(account)
  try {
    const file = path.join(app.getPath('userData'),'drive-'+createHash('sha256').update(account).digest('hex')+'.bin')
    const saved: Credentials | null = fs.existsSync(file) ? JSON.parse(safeStorage.decryptString(Buffer.from(fs.readFileSync(file,'utf8'),'base64'))) : null
    if (r.op === 'status') return saved?.link ?? null
    if (r.op === 'cancelSetup') { pairing.delete(account); return null }
    if (r.op === 'unlink') {
      pairing.delete(account)
      if (saved) fs.unlinkSync(file)
      access.delete(account)
      return null
    }
    if (r.op === 'discover' || r.op === 'reauthorize' || r.op === 'bind') {
      if (!safeStorage.isEncryptionAvailable()) throw Error('encryption_unavailable')
      if (r.op === 'reauthorize' && !saved) throw Error('workspace_not_bound')
      if (saved && r.op !== 'reauthorize') throw Error('workspace_already_bound')
      let setup = pairing.get(account)
      if (r.op !== 'bind') {
        pairing.delete(account)
        const client = await desktopClient(saved,check)
        check()
        const result = await authorize(client.client_id,client.client_secret)
        check()
        if (!result.refresh_token) throw Error('authorize_again')
        setup = {id:client.client_id,secret:client.client_secret,refresh:result.refresh_token,token:result.access_token,
          email:saved?.link.email ?? '',expires:Date.now()+15*60_000}
        if (r.op === 'discover') {
          const found = await filesFor(setup.token,check).discover()
          check()
          setup.email = found.email
          pairing.set(account,setup)
          const expires = setup.expires
          setTimeout(() => {
            if (pairing.get(account)?.expires === expires) pairing.delete(account)
          },Math.max(0,expires - Date.now())).unref()
          return found
        }
      }
      if (!setup || setup.expires < Date.now()) { pairing.delete(account); throw Error('setup_expired') }
      const api = filesFor(setup.token,check)
      const folder = r.op === 'bind' ? r.folder : saved!.link.folder
      if (folder !== undefined && !fileId(folder)) throw Error('invalid_workspace')
      if (!folder && !setup.newFolder) setup.newFolder = {id:await api.allocate(),workspace:randomUUID()}
      const link = await api.pair(folder,setup.newFolder)
      check()
      if (link.email !== setup.email || (saved && saved.link.workspace !== link.workspace)) throw Error('invalid_workspace')
      const encrypted = safeStorage.encryptString(JSON.stringify({id:setup.id,secret:setup.secret,refresh:setup.refresh,link}))
      atomic(file,encrypted.toString('base64'),check)
      access.set(account,{token:setup.token,until:Date.now()+2500000})
      pairing.delete(account)
      return link
    }
    if (!saved || saved.link.workspace !== r.workspace) throw Error('workspace_not_bound')
    const api = new DriveFiles(async (url,init) => {
      const send = async () => {
        let cached = access.get(account)
        if (!cached || cached.until < Date.now()) {
          const t = await tokens({client_id:saved.id,client_secret:saved.secret,refresh_token:saved.refresh,grant_type:'refresh_token'})
          check()
          cached = {token:t.access_token,until:Date.now()+3000000}
          access.set(account,cached)
        }
        check()
        return fetch(url,{...init,signal:AbortSignal.timeout(30000),headers:{...init?.headers,Authorization:'Bearer '+cached.token}})
      }
      let response = await send()
      if (response.status === 401) { access.delete(account); response = await send() }
      return response
    })
    switch (r.op) {
      case 'start': await api.check(saved.link); return api.start()
      case 'list': return api.page(saved.link,false,r.token)
      case 'changes': await api.check(saved.link); return api.page(saved.link,true,r.token)
      case 'allocate': return api.allocate()
      case 'read': return api.read(saved.link,r.file)
      case 'create': await api.check(saved.link); return api.create(saved.link,r.id,r.content)
      default: throw Error('unknown_operation')
    }
  } finally { busy.delete(account) }
}
