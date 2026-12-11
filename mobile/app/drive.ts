import { DriveFiles, DriveHttpError } from '@/drive/files'
import type { DriveApi, DriveLink, DriveSetup } from '@/drive/contract'
import { assertAccountBindingCurrent, getBoundAccountId, getStoragePrefix } from '@/stores/accountManager'
import { authorization } from './native'

export function phoneDrive(auth = authorization, network = fetch): DriveApi['drive'] {
  const key = getStoragePrefix()+'-phone-drive-link'
  let token = '', expires = 0
  let setup: (DriveSetup & {allocation?:{id:string;workspace:string}}) | undefined

  return async (account,r) => {
    assertAccountBindingCurrent()
    if (account !== getBoundAccountId()) throw Error('account_changed')
    const link: DriveLink | null = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (r.op === 'status') return link
    if (r.op === 'cancelSetup' || r.op === 'unlink') {
      token=''; expires=0; setup=undefined
      if (r.op === 'unlink') localStorage.removeItem(key)
      return null
    }
    if (r.op === 'discover' && link) throw Error('workspace_already_bound')
    if (r.op === 'reauthorize' && !link) throw Error('workspace_not_bound')
    if (r.op === 'bind' && (link || !setup)) throw Error('setup_expired')
    if (r.op === 'discover') setup = undefined
    const interactive = r.op === 'discover' || r.op === 'reauthorize'
    if (interactive || Date.now()>=expires || !token) {
      const granted = await auth.authorize({interactive,email:link?.email ?? setup?.email})
      assertAccountBindingCurrent()
      token = granted.token; expires = Date.now()+45*60_000
    }
    const api = new DriveFiles(async (url,init) => {
      assertAccountBindingCurrent()
      const response = await network(url,{...init,redirect:'error',signal:AbortSignal.timeout(30000),
        headers:{...init?.headers,Authorization:'Bearer '+token}})
      if (response.status === 401) {token=''; expires=0}
      return response
    })
    if (r.op === 'discover') {
      setup = await api.discover()
      return setup
    }
    if (r.op === 'reauthorize') {
      if (!link) throw Error('workspace_not_bound')
      const renewed = await api.pair(link.folder)
      if (renewed.workspace !== link.workspace || renewed.email !== link.email) {token='';throw Error('invalid_workspace')}
      return link
    }
    if (r.op === 'bind') {
      if (link || !setup) throw Error('setup_expired')
      if (r.folder === undefined && !setup.allocation) setup.allocation = {id:await api.allocate(),workspace:crypto.randomUUID()}
      const paired = await api.pair(r.folder,setup.allocation)
      assertAccountBindingCurrent()
      if (paired.email !== setup.email) throw Error('invalid_workspace')
      localStorage.setItem(key,JSON.stringify(paired))
      setup=undefined
      return paired
    }
    if (!link || link.workspace !== r.workspace) throw Error('workspace_not_bound')
    switch (r.op) {
      case 'start': await api.check(link); return api.start()
      case 'list': return api.page(link,false,r.token)
      case 'changes': await api.check(link); return api.page(link,true,r.token)
      case 'allocate': return api.allocate()
      case 'read': return api.read(link,r.file)
      case 'create': await api.check(link); return api.create(link,r.id,r.content)
      default: throw new DriveHttpError(400)
    }
  }
}
