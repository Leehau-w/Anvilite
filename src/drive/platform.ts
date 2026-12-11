import type { DriveApi } from './contract'
import type { RecoveryApi } from './recoveryContract'

type SyncPlatform = Partial<DriveApi & RecoveryApi>
let mobile: SyncPlatform | undefined

export function setMobileSyncPlatform(platform: SyncPlatform) { mobile = platform }
export function syncPlatform(): SyncPlatform | undefined { return mobile ?? window.electronAPI }
