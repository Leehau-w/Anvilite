import type { DriveFile, DriveLink, DrivePage, DriveWorkspace, DriveSetup } from './contract'

const root = 'https://www.googleapis.com/drive/v3/'
const upload = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart'
const folderType = 'application/vnd.google-apps.folder'
const fields = 'id,parents,mimeType,trashed,appProperties'
export const fileId = (s: unknown): s is string => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,220}$/.test(s)
export async function hashContent(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes),byte => byte.toString(16).padStart(2,'0')).join('')
}
type Meta = { id: string; parents?: string[]; mimeType?: string; trashed?: boolean; appProperties?: Record<string,string> }
export class DriveHttpError extends Error {
  readonly status: number
  constructor(status: number) { super('drive_http_' + status); this.status = status }
}
export class DriveFiles {
  private readonly request: (url: string, init?: RequestInit) => Promise<Response>
  constructor(request: (url: string, init?: RequestInit) => Promise<Response>) { this.request = request }
  private async json<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await this.request(url,init)
    if (!response.ok) throw new DriveHttpError(response.status)
    return response.json() as Promise<T>
  }
  private meta(id: string) {
    if (!fileId(id)) throw Error('invalid_file')
    return this.json(root + 'files/' + id + '?fields=' + fields) as Promise<Meta>
  }
  async discover(): Promise<DriveSetup> {
    const {user} = await this.json<{user:{emailAddress:string}}>(root+'about?fields=user(emailAddress)')
    const q = new URLSearchParams({
      spaces:'drive', pageSize:'100', orderBy:'createdTime',
      q:"trashed = false and mimeType = '"+folderType+"' and appProperties has { key='anvilite' and value='workspace-1' }",
      fields:'incompleteSearch,nextPageToken,files(id,name,createdTime,appProperties)',
    })
    const workspaces: DriveWorkspace[] = []
    do {
      const page = await this.json<{incompleteSearch?:boolean;nextPageToken?:string;files:(Meta & DriveWorkspace)[]}>(root+'files?'+q)
      if (page.incompleteSearch) throw Error('drive_search_incomplete')
      for (const f of page.files) if (fileId(f.id) && f.appProperties?.anvilite === 'workspace-1' && fileId(f.appProperties.workspace)) {
        workspaces.push({id:f.id,name:f.name,createdTime:f.createdTime})
      }
      if (!page.nextPageToken) break
      q.set('pageToken',page.nextPageToken)
    } while (true)
    return {email:user.emailAddress,workspaces}
  }
  async pair(folder: string | undefined, allocation?: {id:string;workspace:string}): Promise<DriveLink> {
    const account = await this.json<{user:{emailAddress:string}}>(root + 'about?fields=user(emailAddress)')
    let f: Meta
    if (folder !== undefined) f = await this.meta(folder)
    else {
      if (!allocation || !fileId(allocation.id) || !fileId(allocation.workspace)) throw Error('invalid_workspace')
      try {
        f = await this.json<Meta>(root + 'files?fields=' + fields,{ method: 'POST',headers:{ 'Content-Type':'application/json' },
          body:JSON.stringify({ id:allocation.id,name:'Anvilite',mimeType:folderType,
            appProperties:{ anvilite:'workspace-1',workspace:allocation.workspace } }) })
      } catch (error) {
        if (!(error instanceof DriveHttpError) || error.status !== 409) throw error
        f = await this.meta(allocation.id)
      }
      if (f.id !== allocation.id || f.appProperties?.workspace !== allocation.workspace) throw Error('invalid_workspace')
    }
    if (f.trashed || f.mimeType !== folderType || f.appProperties?.anvilite !== 'workspace-1' ||
        !fileId(f.id) || !fileId(f.appProperties.workspace)) throw Error('invalid_workspace')
    return { folder:f.id,workspace:f.appProperties.workspace,email:account.user.emailAddress }
  }
  async check(link: DriveLink) {
    const f = await this.meta(link.folder)
    if (f.trashed || f.mimeType !== folderType || f.appProperties?.workspace !== link.workspace ||
        f.appProperties?.anvilite !== 'workspace-1') throw Error('invalid_workspace')
  }
  async start() { return (await this.json<{startPageToken:string}>(root + 'changes/startPageToken')).startPageToken as string }
  async allocate() { return (await this.json<{ids:string[]}>(root + 'files/generateIds?count=1&space=drive')).ids[0] as string }
  private file(f: Meta,link: DriveLink): DriveFile | null {
    if (!f.parents?.includes(link.folder) || f.trashed) return null
    if (f.appProperties?.anvilite !== 'batch-1' || f.appProperties.workspace !== link.workspace ||
        !fileId(f.id) || !/^[0-9a-f]{64}$/.test(f.appProperties.digest)) throw Error('invalid_batch')
    return { id:f.id,digest:f.appProperties.digest }
  }
  async page(link: DriveLink,changes: boolean,token?: string): Promise<DrivePage> {
    if (token !== undefined && (typeof token !== 'string' || token.length > 4096)) throw Error('invalid_cursor')
    const q = new URLSearchParams({ spaces:'drive',pageSize:'100' })
    if (token) q.set('pageToken',token)
    const files: DriveFile[] = [], missing: string[] = []
    if (changes) {
      q.set('fields','nextPageToken,newStartPageToken,changes(fileId,removed,file('+fields+'))')
      const data = await this.json<{changes:{fileId:string; removed?:boolean;file?:Meta}[];nextPageToken?:string;newStartPageToken?:string}>(root+'changes?'+q)
      for (const c of data.changes) {
        const f = !c.removed && c.file && this.file(c.file,link)
        if (f) files.push(f)
        else missing.push(c.fileId)
      }
      return { files,missing,next:data.nextPageToken,cursor:data.newStartPageToken }
    }
    q.set('q',"'"+link.folder+"' in parents and trashed = false")
    q.set('fields','incompleteSearch,nextPageToken,files('+fields+')')
    const data = await this.json<{files:Meta[];incompleteSearch?:boolean;nextPageToken?:string}>(root+'files?'+q)
    if (data.incompleteSearch) throw Error('missing_history')
    for (const meta of data.files) { const f = this.file(meta,link); if (f) files.push(f) }
    return { files,missing,next:data.nextPageToken }
  }
  async read(link: DriveLink,file: DriveFile) {
    const meta = this.file(await this.meta(file.id),link)
    if (!meta || meta.digest !== file.digest) throw Error('invalid_batch')
    const response = await this.request(root+'files/'+file.id+'?alt=media')
    if (!response.ok) throw new DriveHttpError(response.status)
    const text = await response.text()
    if (await hashContent(text) !== meta.digest) throw Error('invalid_digest')
    return text
  }
  async create(link: DriveLink,id: string,content: string) {
    if (!fileId(id) || typeof content !== 'string' || new TextEncoder().encode(content).byteLength > 32*1024*1024) throw Error('invalid_batch_size')
    const batch = JSON.parse(content)
    if (batch.protocol !== 1 || batch.workspace !== link.workspace || !fileId(batch.id)) throw Error('invalid_batch')
    const hash = await hashContent(content), boundary = crypto.randomUUID()
    const metadata = { id,name:batch.id+'.json',parents:[link.folder],mimeType:'application/json',
      appProperties:{ anvilite:'batch-1',workspace:link.workspace,digest:hash } }
    const body = ['--'+boundary,'Content-Type: application/json; charset=UTF-8','',JSON.stringify(metadata),
      '--'+boundary,'Content-Type: application/json; charset=UTF-8','',content,'--'+boundary+'--',''].join('\r\n')
    const response = await this.request(upload,{method:'POST',headers:{'Content-Type':'multipart/related; boundary='+boundary},body})
    if (response.status === 409) {
      if (await this.read(link,{id,digest:hash}) !== content) throw Error('batch_collision')
    } else if (!response.ok) throw new DriveHttpError(response.status)
    return hash
  }
}
