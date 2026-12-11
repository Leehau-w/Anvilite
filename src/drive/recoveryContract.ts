export type ArchiveReason = 'drive' | 'folder' | 'import' | 'restore' | 'selected'
export interface RecoveryPoint { id: string; at: number; reason: ArchiveReason | 'local' }
export type RecoveryRequest =
  | { op: 'list' }
  | { op: 'read'; id: string }
  | { op: 'latest'; content: string; initialize?: boolean }
  | { op: 'archive'; content: string; reason: ArchiveReason }
export interface RecoveryApi {
  localRecovery(account: string, request: {op:'list'}): Promise<RecoveryPoint[]>
  localRecovery(account: string, request: {op:'read'; id:string}): Promise<string>
  localRecovery(account: string, request: Extract<RecoveryRequest,{op:'latest' | 'archive'}>): Promise<RecoveryPoint>
}
