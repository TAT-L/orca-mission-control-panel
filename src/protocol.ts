export type PanelMode = 'full' | 'l1' | 'empty'

export type TaskStatus = 'decision' | 'running' | 'done'

export type StageStatus = 'done' | 'running' | 'decision' | 'pending'

export type TaskSourceType = 'orca' | 'obsidian' | 'chat'

export type DataLayer = 'L1' | 'L2'

export type TaskGroupBy = 'status' | 'project'

export type TaskCategoryKind = 'project' | 'question' | 'general'

export type TaskReplyState =
  | 'needs_human'
  | 'replied_unread'
  | 'interrupted'
  | 'ai_working'
  | 'waiting_ai'
  | 'replied'
  | 'completed'

export type TaskResponseNeed = 'required' | 'check_reply' | 'optional' | 'none'

export type JumpTarget = {
  label: string
  workspaceId?: string | null
  workspaceName?: string | null
  botName?: string | null
  chatId?: string | null
  chatTitle?: string | null
  terminalId?: string | null
  branch?: string | null
  worktreeId?: string | null
  sessionId?: string | null
}

export type TaskStage = {
  id: string
  short: string
  full: string
  bot: string
  status: StageStatus
  ref: string
  time: string
  layer: DataLayer
  note: string
  target?: JumpTarget
  preferredMethod: 'bot.chats.open' | 'terminal.focus' | 'workspace.open'
}

export type ChatArchiveEntry = {
  archivedAt: number
  lastActivityAtAtArchive: number
}

export type ChatArchiveMap = Record<string, ChatArchiveEntry>

export type HandoffFoldEntry = {
  itemNumber: number
  botName: string
  status: string
  relation: 'upstream' | 'downstream'
  chatId?: string | null
  chatTitle?: string | null
}

export type TaskFlowItem = {
  id: string
  title: string
  project: string
  categoryKind: TaskCategoryKind
  categoryLabel: string
  scopeSubLabel: string
  replyState: TaskReplyState
  replyLabel: string
  unreadReply: boolean
  currentStageLabel: string
  activitySummary: string
  responseNeed: TaskResponseNeed
  responseLabel: string
  status: TaskStatus
  owner: string
  sourceOwner?: string
  handoffChain?: HandoffFoldEntry[]
  handoffSummary?: string
  sourceType: TaskSourceType
  obsidianPath?: string
  assistantTarget?: JumpTarget
  chatId?: string
  chatKind?: 'bot' | 'project'
  chatLastActivityAt?: number
  chatArchived?: boolean
  target: JumpTarget
  apiMethod: 'bot.chats.open' | 'terminal.focus' | 'workspace.open' | 'obsidian-uri'
  layer: DataLayer
  hasL1Overlay: boolean
  updated: string
  updatedAt: number
  branch: string
  itemNumber?: number
  stages: TaskStage[]
}

export type RadarChat = {
  id: string
  title: string
  state: string
  unread: boolean
  home: boolean
  time: string
  lastActivityAt: number
  openMode?: 'bot' | 'project'
  target: JumpTarget
}

export type RadarBot = {
  id: string
  workspaceId: string | null
  name: string
  role: string
  status: 'working' | 'permission' | 'done' | 'active' | 'inactive'
  unread: boolean
  chatCount: number | null
  terminals: number
  lastActive: string
  lastActivityAt: number
  signal: string
  workspacePath: string
  chatsLoaded: boolean
  chats: RadarChat[]
  target: JumpTarget
}

export type RadarWorkspace = {
  id: string
  workspaceId: string
  name: string
  type: string
  branch: string
  status: 'working' | 'permission' | 'done' | 'active' | 'inactive'
  unread: boolean
  terminals: number
  lastActive: string
  chatCount: number
  chats: RadarChat[]
  target: JumpTarget
}

export type AutomationItem = {
  id: string
  name: string
  enabled: boolean
  schedule: string
  agent: string
}

/**
 * Single Source of Truth metrics:
 * - Task metrics (total, decision, running, done) are ALWAYS derived solely from `snapshot.tasks`.
 * - Workspace metrics (wsTotal, wsBots, wsTrees, wsPermission, wsRunning, wsUnread) are ALWAYS derived solely from L1 `workspace.list`.
 */
export type CanonicalMetrics = {
  total: number
  decision: number
  running: number
  done: number
  wsTotal: number
  wsBots: number
  wsTrees: number
  wsPermission: number
  wsRunning: number
  wsUnread: number
  autoTotal: number
  autoEnabled: number
}

export type L2SourceStatus = {
  enabled: boolean
  available: boolean
  cliAvailable: boolean
  obsidianAvailable: boolean
  degradedReason: string | null
  obsidianReason: string | null
  cliLatencyMs: number | null
  lastSuccessAt: number | null
  botCount: number
  itemCount: number
  chatCount: number
}

export type PanelPreferences = {
  showSourceBadges: boolean
  defaultTaskGroupBy: TaskGroupBy
  obsidianPlanPath: string
  projectAliasRules?: string
  l2Enabled: boolean
  l2RefreshIntervalSec: number
}

export type ActiveViewFocus = {
  workspaceId?: string | null
  workspaceName?: string | null
  branch?: string | null
  activeTabId?: string | null
  activeTabType?: string | null
  activeTabTitle?: string | null
  activeSessionId?: string | null
  activeTerminalId?: string | null
}

export type CurrentOpenKind = 'task' | 'context'

export type CurrentOpenTone =
  | 'decision'
  | 'unread'
  | 'working'
  | 'replied'
  | 'waiting'
  | 'done'
  | 'context'

export type CurrentOpenStatus = {
  kind: CurrentOpenKind
  taskId: string | null
  title: string
  scopeLabel: string
  subLabel?: string | null
  stateLabel: string
  tone: CurrentOpenTone
  workspaceId?: string | null
  sessionId?: string | null
  itemNumber?: number
}

export type MissionControlSnapshot = {
  generatedAt: number
  mode: PanelMode
  l2Status: L2SourceStatus
  preferences: PanelPreferences
  metrics: CanonicalMetrics
  tasks: TaskFlowItem[]
  bots: RadarBot[]
  groupsAndTrees: RadarWorkspace[]
  automations: AutomationItem[]
  obsidianPlanPath: string
  assistantTarget: JumpTarget
  activeContext: {
    workspaceId?: string
    displayName?: string
    branch?: string
  } | null
  currentOpen?: CurrentOpenStatus | null
}

export type JumpResult = {
  ok: boolean
  method: 'bot.chats.open' | 'terminal.focus' | 'workspace.open' | 'none'
  workspaceId?: string
  workspaceName?: string
  botName?: string
  chatId?: string
  chatTitle?: string
  terminalId?: string
  fallbackReason?: string
  error?: string
}

export type ProjectChatOpenResult = {
  ok: boolean
  method: 'terminal.focus' | 'workspace.open' | 'worktree.activate' | 'agentSession.reveal' | 'none'
  workspaceId?: string
  worktreeId?: string
  sessionId?: string
  terminalId?: string
  focused?: boolean
  activate?: unknown
  switched?: unknown
  revealed?: unknown
  fallbackReason?: string
  error?: string
}

export type ObsidianOpenResult = {
  ok: boolean
  method: 'obsidian-uri' | 'fallback'
  resolvedPath?: string
  obsidianUri?: string
  error?: string
}

export type ProjectChatRenameResult = {
  ok: boolean
  sessionId?: string
  title?: string
  snapshot?: MissionControlSnapshot
  error?: string
}

export type ProjectChatGenerateTitleResult = {
  ok: boolean
  sessionId?: string
  title?: string
  model?: string
  error?: string
}

export type TodoPriority = 'high' | 'medium' | 'low'

export type TodoSubtask = {
  id: string
  title: string
  done: boolean
}

export type TodoLinkedTask = {
  taskId: string
  title: string
  sourceType?: TaskSourceType
  project?: string
  owner?: string
  linkedAt: number
  chatId?: string | null
  sessionId?: string | null
  workspaceId?: string | null
  worktreeId?: string | null
  botName?: string | null
  chatKind?: 'bot' | 'project'
}

export type TodoLinkedTaskInput = {
  taskId: string
  title: string
  sourceType?: TaskSourceType
  project?: string
  owner?: string
  chatId?: string | null
  sessionId?: string | null
  workspaceId?: string | null
  worktreeId?: string | null
  botName?: string | null
  chatKind?: 'bot' | 'project'
}

export type InstalledAgentSummary = {
  id: string
  name: string
  default: boolean
}

export type TodoLaunchTaskResult = {
  ok: boolean
  todo?: TodoItem | null
  todos: TodoItem[]
  linkedTask?: TodoLinkedTask | null
  sessionId?: string | null
  terminalId?: string | null
  outcomeKind?: string | null
  error?: string
}

export type TodoItem = {
  id: string
  title: string
  completed: boolean
  priority: TodoPriority
  dueDate: string | null
  project: string
  note: string
  subtasks: TodoSubtask[]
  linkedTasks: TodoLinkedTask[]
  createdAt: number
  updatedAt: number
  completedAt: number | null
}

export type TodoCreateInput = {
  title: string
  priority?: TodoPriority
  dueDate?: string | null
  project?: string
  note?: string
  subtasks?: { id?: string; title: string; done?: boolean }[]
  linkedTasks?: TodoLinkedTaskInput[]
}

export type TodoUpdateInput = {
  id: string
  title?: string
  priority?: TodoPriority
  dueDate?: string | null
  project?: string
  note?: string
  completed?: boolean
  subtasks?: { id?: string; title: string; done?: boolean }[]
  linkedTasks?: TodoLinkedTaskInput[]
}

export type TodoMutationResult = {
  ok: boolean
  todo?: TodoItem | null
  todos: TodoItem[]
  error?: string
}

declare module 'orca' {
  interface PluginRequests {
    'snapshot.get': {
      input: { forceRefresh?: boolean; retryL2?: boolean } | undefined
      output: MissionControlSnapshot
    }
    'navigate.jump': {
      input: { target: JumpTarget; taskId?: string | null }
      output: JumpResult
    }
    'obsidian.openPlan': {
      input: { path?: string } | undefined
      output: ObsidianOpenResult
    }
    'chatTask.setArchived': {
      input: { chatId: string; archived: boolean; lastActivityAt?: number }
      output: { ok: boolean; archived: boolean; snapshot: MissionControlSnapshot; error?: string }
    }
    'projectChat.open': {
      input: {
        workspaceId?: string | null
        worktreeId?: string | null
        sessionId?: string | null
        terminalId?: string | null
        taskId?: string | null
      }
      output: ProjectChatOpenResult
    }
    'projectChat.rename': {
      input: { sessionId: string; name: string }
      output: ProjectChatRenameResult
    }
    'projectChat.generateTitle': {
      input: {
        sessionId: string
        currentTitle?: string | null
        project?: string | null
      }
      output: ProjectChatGenerateTitleResult
    }
    'bot.loadChats': {
      input: { botName: string }
      output: { ok: boolean; botName: string; chats: RadarChat[]; error?: string }
    }
    'todo.list': {
      input: Record<string, never> | undefined
      output: { ok: boolean; todos: TodoItem[] }
    }
    'todo.create': {
      input: TodoCreateInput
      output: TodoMutationResult
    }
    'todo.update': {
      input: TodoUpdateInput
      output: TodoMutationResult
    }
    'todo.delete': {
      input: { id: string }
      output: { ok: boolean; deleted?: TodoItem | null; todos: TodoItem[]; error?: string }
    }
    'todo.restore': {
      input: { todo: TodoItem }
      output: TodoMutationResult
    }
    'todo.assignTask': {
      input: { todoId: string | null; task: TodoLinkedTaskInput }
      output: TodoMutationResult
    }
    'todo.unlinkTask': {
      input: { todoId: string; taskId: string }
      output: TodoMutationResult
    }
    'agent.installed': {
      input: Record<string, never> | undefined
      output: { ok: boolean; agents: InstalledAgentSummary[]; error?: string }
    }
    'todo.launchTask': {
      input: {
        todoId: string
        workspaceId: string
        worktreeId?: string | null
        agent: string
        title?: string
        prompt?: string
        focus?: boolean
      }
      output: TodoLaunchTaskResult
    }
  }

  interface PluginPanelEvents {
    'snapshot.updated': MissionControlSnapshot
    'todos.updated': TodoItem[]
  }
}
