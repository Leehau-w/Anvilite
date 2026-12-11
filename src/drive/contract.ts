export interface DriveLink { folder: string; workspace: string; email: string }
export interface DriveWorkspace { id: string; name: string; createdTime: string }
export interface DriveSetup { email: string; workspaces: DriveWorkspace[] }
export interface DriveFile { id: string; digest: string }
export interface DrivePage { files: DriveFile[]; next?: string; cursor?: string; missing: string[] }
export type DriveRequest =
  | { op: 'status' }
  | { op: 'discover' }
  | { op: 'cancelSetup' }
  | { op: 'reauthorize' }
  | { op: 'bind'; folder?: string }
  | { op: 'unlink' }
  | { op: 'start' | 'allocate'; workspace: string }
  | { op: 'list' | 'changes'; workspace: string; token?: string }
  | { op: 'read'; workspace: string; file: DriveFile }
  | { op: 'create'; workspace: string; id: string; content: string }
export type DriveResult = DriveLink | DriveSetup | DrivePage | string | null
export interface DriveApi { drive: (account: string, request: DriveRequest) => Promise<DriveResult> }
