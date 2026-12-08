import type { MindMapTaskSource } from './mindMap'

export interface SubTask {
  /** Durable node identity prevents duplicate children on a failed association retry. */
  mindMapSource?: MindMapTaskSource
  id: string
  title: string
  completed: boolean
  sortOrder: number
  subTasks: SubTask[]  // 递归，最多 3 层（depth 0/1/2）
  createdAt: string
}

export interface Task {
  id: string
  title: string
  /** Durable conversion identity lets a failed cross-store save recover the same task. */
  mindMapSource?: MindMapTaskSource
  category: string
  difficulty: 1 | 2 | 3 | 4 | 5
  priority: 'urgent' | 'high' | 'medium' | 'low'
  /** null or absent follows priority; custom colors use six-digit hex. */
  backgroundColor?: string | null
  dueDate: string | null
  dashboardVisibleAt?: string | null
  description: string
  /** @deprecated UI 不再使用，字段保留供历史数据兼容 */
  estimatedMinutes?: number | null
  actualMinutes: number
  status: 'todo' | 'doing' | 'waiting' | 'done'
  /** Legacy reward retained for backup compatibility; new completions record zero. */
  xpReward: number
  completedAt: string | null
  completionId?: string
  /** Return a waiting task to feedback after undoing this completion; old records default to todo. */
  completionReturnStatus?: 'waiting'
  deletedAt: string | null
  isHidden: boolean
  sortOrder: number
  timerStartedAt: string | null
  timerAccumulated: number
  tags: string[]
  subTasks: SubTask[]
  createdAt: string
  updatedAt: string
}

export type TaskStatus = Task['status']
export type TaskPriority = Task['priority']
export type TaskDifficulty = Task['difficulty']

export interface TaskGroup {
  id: string
  name: string
  type: 'custom'
  taskIds: string[]
  createdAt: string
}
