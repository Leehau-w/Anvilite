import type { RecoveryApi } from '../drive/recoveryContract'
import type { DriveApi } from '../drive/contract'
import type { McpRendererApi } from '../mcp/contracts'

interface ElectronAPI extends Partial<McpRendererApi>, Partial<DriveApi>, Partial<RecoveryApi> {
  minimize: () => void
  maximize: () => void
  close: () => void
  saveFile: (content: string, defaultName: string) => Promise<{ success: boolean; canceled?: boolean; error?: string }>
  getSyncDirectory?: (accountId: string) => Promise<{ success: boolean; path?: string; error?: string }>
  selectSyncDirectory: (accountId?: string) => Promise<{ success: boolean; path?: string; error?: string }>
  readSyncFile: (
    dirPath: string,
    relativePath: string,
    accountId?: string
  ) => Promise<{ success: boolean; exists?: boolean; content?: string; error?: string }>
  writeSyncFile: (
    dirPath: string,
    relativePath: string,
    content: string,
    accountId?: string,
    expectedRevision?: string | null
  ) => Promise<{ success: boolean; error?: string }>
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI
  }
}

export {}
