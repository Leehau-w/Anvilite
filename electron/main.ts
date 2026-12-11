import { app, BrowserWindow, ipcMain, dialog } from 'electron'
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import { localRecovery } from './localRecovery'
import type { RecoveryRequest } from '../src/drive/recoveryContract'
import { clearDriveSetups, driveRequest } from './driveConnection'
import type { DriveRequest } from '../src/drive/contract'
import fs from 'fs'
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import { createHash, randomUUID } from 'crypto'
import { LocalMcpBridge } from './mcpBridge'
import { readSyncDirectoryGrants, serializeSyncDirectoryGrants, type SyncDirectoryGrant } from './syncDirectoryGrants'
import type { BridgeBinding } from './mcpBridge'
import type { McpDispatch, McpResult, McpReply, McpConfiguration } from '../src/mcp/contracts'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const isDev = process.env.NODE_ENV === 'development'
const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL
const MAX_SAVE_FILE_SIZE = 100 * 1024 * 1024
const rendererURL = isDev && VITE_DEV_SERVER_URL
  ? new URL(VITE_DEV_SERVER_URL).href
  : pathToFileURL(path.join(__dirname, '../dist/index.html')).href

let mainWindow: BrowserWindow | null = null
let documentGeneration = 0
let approvedSyncDirectory: (SyncDirectoryGrant & { accountId: string }) | null = null

function trustedDocument(url: string): boolean {
  try {
    const actual = new URL(url)
    const expected = new URL(rendererURL)
    actual.hash = ''
    expected.hash = ''
    return actual.href === expected.href
  } catch { return false }
}

function trustedSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  const win = mainWindow
  return !!win && !win.isDestroyed() && event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame &&
    trustedDocument(event.senderFrame.url) && trustedDocument(win.webContents.getURL())
}

interface RendererMcpPending { binding: BridgeBinding; generation: number; resolve: (result: McpResult) => void }
const rendererMcpPending = new Map<string, RendererMcpPending>()
const localMcp = new LocalMcpBridge({
  clientConfig: (pipe, token) => ({
    command: process.execPath,
    args: [app.isPackaged ? path.join(process.resourcesPath, 'mcp/server.cjs') : path.resolve(__dirname, '../dist-mcp/server.cjs')],
    env: { ELECTRON_RUN_AS_NODE: '1', ANVILITE_MCP_PIPE: pipe, ANVILITE_MCP_TOKEN: token },
  }),
  dispatch: (dispatch: McpDispatch) => new Promise<McpResult>((resolve, reject) => {
    const win = mainWindow
    if (!win || win.isDestroyed() || !trustedDocument(win.webContents.getURL())) { reject(new Error('renderer_unavailable')); return }
    rendererMcpPending.set(dispatch.bridgeId, { binding: { accountId: dispatch.accountId, sessionId: dispatch.sessionId }, generation: documentGeneration, resolve })
    try { win.webContents.send('mcp-request', dispatch) } catch { rendererMcpPending.delete(dispatch.bridgeId); reject(new Error('renderer_unavailable')) }
  }),
  onFinished: bridgeId => { rendererMcpPending.delete(bridgeId) },
  onStatus: status => {
    if (!status.enabled) rendererMcpPending.clear()
    const win = mainWindow
    if (win && !win.isDestroyed() && trustedDocument(win.webContents.getURL())) win.webContents.send('mcp-status', status)
  },
})
function currentMcpBinding(): BridgeBinding | null {
  const status = localMcp.status()
  return status.accountId && status.sessionId ? { accountId: status.accountId, sessionId: status.sessionId } : null
}
function requireMcpSender(event: IpcMainEvent | IpcMainInvokeEvent): void {
  if (!trustedSender(event)) throw new Error('invalid_sender')
}
ipcMain.handle('mcp-ready', (event, context: unknown) => {
  requireMcpSender(event)
  const accountId = context && typeof context === 'object' && !Array.isArray(context) ? (context as Record<string, unknown>).accountId : null
  if (typeof accountId !== 'string' || !accountId || accountId.length > 256) throw new Error('invalid_account')
  localMcp.ready({ accountId, sessionId: randomUUID() })
  return localMcp.status()
})
ipcMain.handle('mcp-get-status', event => { requireMcpSender(event); return localMcp.status() })
ipcMain.handle('mcp-configure', async (event, configuration: McpConfiguration) => {
  requireMcpSender(event)
  const generation = documentGeneration
  const binding = currentMcpBinding()
  if (!binding) throw new Error('renderer_not_ready')
  const status = await localMcp.configure(binding, configuration)
  if (generation !== documentGeneration || !trustedSender(event)) throw new Error('invalid_sender')
  return status
})
ipcMain.handle('mcp-validate', (event, lease: unknown) => {
  if (!trustedSender(event) || !lease || typeof lease !== 'object' || Array.isArray(lease)) return false
  const value = lease as Record<string, unknown>
  if (typeof value.bridgeId !== 'string' || typeof value.sessionId !== 'string') return false
  const pending = rendererMcpPending.get(value.bridgeId)
  return !!pending && pending.generation === documentGeneration && pending.binding.sessionId === value.sessionId &&
    localMcp.canDispatch(value.bridgeId, pending.binding)
})
ipcMain.on('mcp-respond', (event, reply: McpReply) => {
  if (!trustedSender(event) || !reply || typeof reply !== 'object' || typeof reply.bridgeId !== 'string' || typeof reply.sessionId !== 'string') return
  const pending = rendererMcpPending.get(reply.bridgeId)
  if (!pending || pending.generation !== documentGeneration || pending.binding.sessionId !== reply.sessionId ||
      !localMcp.canDispatch(reply.bridgeId, pending.binding)) return
  if (!reply.result || typeof reply.result !== 'object' || typeof reply.result.ok !== 'boolean') return
  rendererMcpPending.delete(reply.bridgeId)
  pending.resolve(reply.result)
})

class FileAccessError extends Error {}
function syncGrantFile(): string { return path.join(app.getPath('userData'), 'sync-directory-grants.json') }
function syncAccount(value: unknown = 'default'): string {
  if (typeof value !== 'string' || !value || value.length > 256) throw new FileAccessError('invalid_account')
  const binding = currentMcpBinding()
  if (binding && binding.accountId !== value) throw new FileAccessError('account_changed')
  return value
}
function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}
function relativeJsonPath(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 32767 || path.isAbsolute(value)) throw new FileAccessError('invalid_path')
  const relative = path.normalize(value)
  if (relative.startsWith('..') || path.basename(relative).startsWith('.') || path.extname(relative).toLowerCase() !== '.json') {
    throw new FileAccessError('invalid_path')
  }
  return relative
}

function resolveApprovedSyncPath(directory: unknown, relativePath: unknown, createParents: boolean, accountId: string): string {
  if (approvedSyncDirectory?.accountId !== accountId) approvedSyncDirectory = null
  if (!approvedSyncDirectory) {
    const saved = readSyncDirectoryGrants(syncGrantFile()).get(accountId)
    if (saved) approvedSyncDirectory = { ...saved, accountId }
  }
  const approval = approvedSyncDirectory
  if (typeof directory !== 'string' || !approval ||
      ![approval.selected, approval.root].some(p => samePath(path.resolve(directory), p))) {
    throw new FileAccessError('directory_not_authorized')
  }
  const relative = relativeJsonPath(relativePath)
  let unchanged = false
  try {
    const rootStat = fs.statSync(approval.root, { bigint: true })
    unchanged = rootStat.isDirectory() && rootStat.dev === approval.dev && rootStat.ino === approval.ino &&
      samePath(fs.realpathSync(approval.selected), approval.root)
  } catch {
    // A Drive mount can arrive after the app launches. Keep its grant and retry later.
    throw new FileAccessError('directory_unavailable')
  }
  if (!unchanged) {
    approvedSyncDirectory = null
    throw new FileAccessError('directory_not_authorized')
  }
  const target = path.resolve(approval.root, relative)
  const grantFile = syncGrantFile()
  const canonicalGrant = path.join(fs.realpathSync(path.dirname(grantFile)), path.basename(grantFile))
  if ([path.resolve(grantFile), canonicalGrant].some(file => samePath(file, target))) throw new FileAccessError('invalid_path')
  const fromRoot = path.relative(approval.root, target)
  if (!fromRoot || fromRoot.startsWith('..') || path.isAbsolute(fromRoot)) throw new FileAccessError('invalid_path')
  let parent = approval.root
  for (const segment of path.dirname(relative).split(path.sep).filter(p => p !== '.')) {
    parent = path.join(parent, segment)
    if (!fs.existsSync(parent)) {
      if (!createParents) return target
      fs.mkdirSync(parent)
    }
    const stat = fs.lstatSync(parent)
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new FileAccessError('invalid_path')
  }
  if (fs.existsSync(target)) {
    const stat = fs.lstatSync(target)
    if (stat.isSymbolicLink() || !stat.isFile()) throw new FileAccessError('invalid_file')
  }
  return target
}

// Complete the replacement in the same directory. A failed write leaves the old file intact.
function writeFileAtomically(filePath: string, content: string, recheck: () => void): void {
  const temporary = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${randomUUID()}.tmp`)
  try {
    fs.writeFileSync(temporary, content, { encoding: 'utf-8', flag: 'wx', mode: 0o600, flush: true })
    recheck()
    fs.renameSync(temporary, filePath)
  } finally {
    try { fs.unlinkSync(temporary) } catch { /* The rename normally consumed the temporary file. */ }
  }
}

function accessFailure(error: unknown, fallback: string) {
  return { success: false, error: error instanceof FileAccessError ? error.message : fallback }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    frame: false,
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    backgroundColor: '#faf8f5',
    icon: app.isPackaged
      ? path.join(process.resourcesPath, 'build/icon.ico')
      : path.join(process.cwd(), 'build/icon.ico'),
  })
  mainWindow = win
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event, url) => { if (!trustedDocument(url)) event.preventDefault() })
  win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) { documentGeneration++; approvedSyncDirectory = null; clearDriveSetups(); localMcp.revoke() }
  })
  win.webContents.on('render-process-gone', () => { documentGeneration++; clearDriveSetups(); localMcp.revoke() })
  if (isDev && VITE_DEV_SERVER_URL) {
    win.loadURL(VITE_DEV_SERVER_URL)
    win.webContents.openDevTools()
  } else {
    win.loadFile(path.join(__dirname, '../dist/index.html'))
  }

  win.on('closed', () => {
    clearDriveSetups()
    approvedSyncDirectory = null
    localMcp.revoke()
    mainWindow = null
  })
}

ipcMain.on('window-minimize', event => { if (trustedSender(event)) mainWindow!.minimize() })
ipcMain.on('window-maximize', event => {
  if (!trustedSender(event)) return
  if (mainWindow!.isMaximized()) mainWindow!.unmaximize()
  else mainWindow!.maximize()
})
ipcMain.on('window-close', event => { if (trustedSender(event)) mainWindow!.close() })

ipcMain.handle('save-file', async (event, content: unknown, defaultName: unknown) => {
  if (!trustedSender(event)) return { success: false, error: 'invalid_sender' }
  if (typeof content !== 'string' || Buffer.byteLength(content, 'utf-8') > MAX_SAVE_FILE_SIZE) return { success: false, error: 'content_too_large' }
  const generation = documentGeneration
  try {
    const { filePath, canceled } = await dialog.showSaveDialog(mainWindow!, {
      defaultPath: typeof defaultName === 'string' ? path.basename(defaultName) : 'anvilite-backup.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    })
    if (generation !== documentGeneration || !trustedSender(event)) return { success: false, error: 'invalid_sender' }
    if (canceled || !filePath) return { success: false, canceled: true }
    if (path.extname(filePath).toLowerCase() !== '.json') return { success: false, error: 'invalid_extension' }
    writeFileAtomically(filePath, content, () => {
      if (generation !== documentGeneration || !trustedSender(event)) throw new FileAccessError('invalid_sender')
    })
    return { success: true }
  } catch (error) { return accessFailure(error, 'write_failed') }
})

ipcMain.handle('local-recovery', (event, account: string, request: RecoveryRequest) => {
  const check = () => {
    if (!trustedSender(event) || !account || currentMcpBinding()?.accountId !== account) throw Error('account_changed')
  }
  return localRecovery(app.getPath('userData'), account, request, check, writeFileAtomically)
})

ipcMain.handle('drive-sync', async (event, account: string, request: DriveRequest) => {
  const generation = documentGeneration
  const check = () => {
    if (!trustedSender(event) || generation !== documentGeneration || currentMcpBinding()?.accountId !== account) throw Error('account_changed')
  }
  return driveRequest(account, request, check, writeFileAtomically)
})

ipcMain.handle('get-sync-directory', (event, account: unknown) => {
  if (!trustedSender(event)) return { success: false, error: 'invalid_sender' }
  try {
    return { success: true, path: readSyncDirectoryGrants(syncGrantFile()).get(syncAccount(account))?.selected }
  } catch (error) { return accessFailure(error, 'read_failed') }
})

ipcMain.handle('select-sync-directory', async (event, account: unknown) => {
  if (!trustedSender(event)) return { success: false, error: 'invalid_sender' }
  const generation = documentGeneration
  try {
    const accountId = syncAccount(account)
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow!, {
      title: 'Select sync folder', properties: ['openDirectory', 'createDirectory'],
    })
    if (generation !== documentGeneration || !trustedSender(event)) return { success: false, error: 'invalid_sender' }
    if (canceled || filePaths.length === 0) return { success: false, error: 'canceled' }
    const selected = path.resolve(filePaths[0])
    const root = fs.realpathSync(selected)
    const stat = fs.statSync(root, { bigint: true })
    if (!stat.isDirectory()) return { success: false, error: 'invalid_path' }
    const grant = { selected, root, dev: stat.dev, ino: stat.ino }
    const file = syncGrantFile()
    const grants = readSyncDirectoryGrants(file)
    grants.set(accountId, grant)
    writeFileAtomically(file, serializeSyncDirectoryGrants(grants), () => {
      if (generation !== documentGeneration || !trustedSender(event)) throw new FileAccessError('invalid_sender')
      syncAccount(account)
    })
    approvedSyncDirectory = { ...grant, accountId }
    return { success: true, path: selected }
  } catch (error) { return accessFailure(error, 'read_failed') }
})

ipcMain.handle('read-sync-file', (event, directory: unknown, relativePath: unknown, account: unknown) => {
  if (!trustedSender(event)) return { success: false, error: 'invalid_sender' }
  try {
    const filePath = resolveApprovedSyncPath(directory, relativePath, false, syncAccount(account))
    // Virtual drives can temporarily deny access while fetching a placeholder.
    // Only an explicit ENOENT is evidence of an absent snapshot.
    let stat: fs.Stats
    try { stat = fs.lstatSync(filePath) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { success: true, exists: false }
      throw error
    }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_SAVE_FILE_SIZE) return { success: false, error: 'invalid_file' }
    return { success: true, exists: true, content: fs.readFileSync(filePath, 'utf-8') }
  } catch (error) { return accessFailure(error, 'sync_read_unavailable') }
})

ipcMain.handle('write-sync-file', (event, directory: unknown, relativePath: unknown, content: unknown, account: unknown, expectedRevision?: unknown) => {
  if (!trustedSender(event)) return { success: false, error: 'invalid_sender' }
  if (typeof content !== 'string' || Buffer.byteLength(content, 'utf-8') > MAX_SAVE_FILE_SIZE) return { success: false, error: 'content_too_large' }
  try {
    const generation = documentGeneration
    const filePath = resolveApprovedSyncPath(directory, relativePath, true, syncAccount(account))
    if (expectedRevision !== undefined && expectedRevision !== null &&
        (typeof expectedRevision !== 'string' || !/^[a-f0-9]{64}$/.test(expectedRevision))) {
      throw new FileAccessError('invalid_revision')
    }
    writeFileAtomically(filePath, content, () => {
      if (generation !== documentGeneration || !trustedSender(event)) throw new FileAccessError('invalid_sender')
      if (resolveApprovedSyncPath(directory, relativePath, false, syncAccount(account)) !== filePath) throw new FileAccessError('invalid_path')
      if (expectedRevision !== undefined) {
        let stat: fs.Stats | undefined
        try { stat = fs.lstatSync(filePath) } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new FileAccessError('sync_read_unavailable')
        }
        if (!!stat !== (expectedRevision !== null)) throw new FileAccessError('sync_conflict')
        if (stat) {
          if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_SAVE_FILE_SIZE) throw new FileAccessError('invalid_file')
          const revision = createHash('sha256').update(fs.readFileSync(filePath, 'utf-8'), 'utf-8').digest('hex')
          if (revision !== expectedRevision) throw new FileAccessError('sync_conflict')
        }
      }
    })
    return { success: true }
  } catch (error) { return accessFailure(error, 'write_failed') }
})

app.on('before-quit', () => localMcp.revoke())

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore()
    mainWindow?.focus()
  })
  app.whenReady().then(createWindow)
} else {
  app.quit()
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
})
