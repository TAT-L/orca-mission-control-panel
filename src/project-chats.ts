export type ProjectWorktreeAgentActivity = {
  listed?: boolean
  title?: string | null
  foldedChild?: boolean
  childOf?: string | null
  sortAt?: number | null
  status?: string | null
  unread?: boolean | null
}

export type ProjectWorktreeAgent = {
  orcaSessionId?: string | null
  address?: string | null
  paneKey?: string | null
  parentPaneKey?: string | null
  conversationName?: string | null
  displayName?: string | null
  taskTitle?: string | null
  prompt?: string | null
  lastAssistantMessage?: string | null
  state?: string | null
  toolName?: string | null
  interrupted?: boolean | null
  updatedAt?: number | null
  activity?: ProjectWorktreeAgentActivity | null
}

export type LiveAgentRuntimeInfo = {
  sessionKey: string
  liveState: string
  unread: boolean
  hasReply: boolean
  toolName: string | null
  interrupted: boolean
  updatedAt: number
}

export type ActiveChildWorkerInfo = {
  title: string
  toolName: string | null
  state: string
  updatedAt: number
  interrupted: boolean
}

export type ProjectWorktreeRecord = {
  worktreeId?: string | null
  workspaceKind?: string | null
  repo?: string | null
  path?: string | null
  branch?: string | null
  displayName?: string | null
  isArchived?: boolean | null
  botHome?: boolean | null
  bot?: unknown
  workspaceLineage?: { parentWorkspaceKey?: string | null } | null
  linkedItems?: unknown[] | null
  agents?: ProjectWorktreeAgent[] | null
}

export type SelectedProjectConversation = {
  sessionKey: string
  orcaSessionId: string | null
  paneKey: string | null
  worktreeId: string
  worktreePath: string
  repo: string
  displayName: string
  project: string
  title: string
  ownerLabel: string
  promptPreview: string | null
  saidPreview: string | null
  state: string
  liveState: string
  unread: boolean
  hasPrompt: boolean
  hasReply: boolean
  toolName: string | null
  interrupted: boolean
  activityAt: number
  terminalHandle: string | null
}

const GENERIC_TITLES = new Set([
  'home',
  'home chat',
  'new chat',
  'new conversation',
  'untitled',
  'conversation',
  'getting set up',
  '未命名',
  '未命名对话',
  '新对话',
  '新会话'
])

function cleanText(value: string | null | undefined): string {
  return (value || '').replace(/\s+/g, ' ').trim()
}

function finiteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

export type ProjectAliasRule = {
  label: string
  keywords: string[]
}

export function parseProjectAliasRules(raw: string | null | undefined): ProjectAliasRule[] {
  if (typeof raw !== 'string' || !raw.trim()) return []
  const rules: ProjectAliasRule[] = []
  for (const segment of raw.split(/[\r\n;；]+/)) {
    const line = segment.trim()
    if (!line || line.startsWith('#') || line.startsWith('//')) continue
    const match = line.match(/^([^=:：]+)[=:：](.+)$/)
    if (!match) continue
    const label = cleanText(match[1])
    const keywords = Array.from(
      new Set(
        match[2]
          .split(/[,，|]+/)
          .map((s) => cleanText(s).toLowerCase())
          .filter(Boolean)
      )
    )
    if (label && keywords.length > 0) {
      rules.push({ label, keywords })
    }
  }
  return rules
}

export function projectLabelFromRepo(
  repo: string | null | undefined,
  aliasRules: readonly ProjectAliasRule[] = []
): string {
  const raw = cleanText(repo)
  if (!raw) return '项目'
  const lower = raw.toLowerCase()
  for (const rule of aliasRules) {
    if (rule.keywords.some((kw) => kw === lower)) {
      return rule.label
    }
  }
  if (lower === 'mission-control-panel' || lower === 'orca-mission-control-panel') return 'Orca 插件'
  return raw
}

export function formatProjectChatOwner(project: string, worktreeName: string): string {
  const name = cleanText(worktreeName)
  if (!name || name === project || name.toLowerCase() === project.toLowerCase()) {
    return `项目对话 · ${project}`
  }
  return `项目对话 · ${project} (${name})`
}

export function isOwnerProjectWorktree(wt: ProjectWorktreeRecord | null | undefined): boolean {
  if (!wt || typeof wt !== 'object') return false
  if (wt.isArchived === true) return false
  if (Boolean(wt.bot)) return false
  if (Boolean(wt.workspaceLineage?.parentWorkspaceKey)) return false
  if ((wt.linkedItems?.length ?? 0) > 0) return false
  const repo = cleanText(wt.repo)
  if (!repo || repo === 'Bots') return false
  if (wt.botHome === true) return false
  if (wt.workspaceKind === 'folder-workspace') return false
  return true
}

function isAutomationRunTitle(title: string | null | undefined): boolean {
  const norm = cleanText(title).toLowerCase()
  if (!norm) return false
  return /\s+run\s+\d+$/.test(norm)
}

export function projectAgentSessionKey(agent: ProjectWorktreeAgent | null | undefined): string {
  if (!agent) return ''
  const sid = cleanText(agent.orcaSessionId)
  if (sid) return sid
  return cleanText(agent.paneKey)
}

export function isPublicOwnerProjectAgent(agent: ProjectWorktreeAgent | null | undefined): boolean {
  if (!agent) return false
  if (agent.activity?.listed === false) return false
  if (Boolean(agent.parentPaneKey)) return false
  if (agent.activity?.foldedChild === true) return false
  if (Boolean(agent.activity?.childOf)) return false

  const sid = cleanText(agent.orcaSessionId)
  if (sid.startsWith('bot-group-member-')) return false

  const prompt = cleanText(agent.prompt)
  if (prompt.startsWith('You are working inside Orca, a multi-agent IDE.')) return false
  if (prompt.startsWith('──── From:')) return false
  if (prompt === 'Getting set up') return false

  const titles = [agent.conversationName, agent.activity?.title, agent.taskTitle, agent.displayName]
  if (titles.some((title) => isAutomationRunTitle(title))) return false
  return Boolean(projectAgentSessionKey(agent))
}

function trimPreview(text: string | null | undefined, maxLen: number): string | null {
  const cleaned = cleanText(text)
  if (!cleaned) return null
  if (cleaned.length <= maxLen) return cleaned
  return `${cleaned.slice(0, maxLen - 1)}…`
}

function isGenericTitle(title: string, project: string, repo: string, displayName: string): boolean {
  if (!title) return true
  const norm = title.toLowerCase()
  if (GENERIC_TITLES.has(norm)) return true
  if (title === project || title === repo || title === displayName) return true
  if (norm === repo.toLowerCase() || norm === displayName.toLowerCase() || norm === project.toLowerCase()) return true
  return false
}

export function resolveProjectConversationTitle(
  agent: ProjectWorktreeAgent,
  wt: ProjectWorktreeRecord,
  project: string
): string {
  const primary = cleanText(agent.conversationName || agent.activity?.title)
  const repo = cleanText(wt.repo)
  const displayName = cleanText(wt.displayName)
  if (!isGenericTitle(primary, project, repo, displayName)) {
    return primary
  }
  const prompt = cleanText(agent.prompt)
  if (
    prompt &&
    !prompt.startsWith('You are working inside Orca, a multi-agent IDE.') &&
    !prompt.startsWith('──── From:') &&
    prompt !== 'Getting set up'
  ) {
    return prompt
  }
  return displayName || project || '项目对话'
}

function sessionTerminalHandle(orcaSessionId: string | null): string | null {
  if (!orcaSessionId) return null
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{7,80}$/.test(orcaSessionId)) return null
  return `orca_session_id:${orcaSessionId}`
}

function occupiedHas(occupiedKeys: ReadonlySet<string>, ...keys: Array<string | null | undefined>): boolean {
  for (const key of keys) {
    const cleaned = cleanText(key)
    if (!cleaned) continue
    if (occupiedKeys.has(cleaned)) return true
    if (occupiedKeys.has(`orca_session_id:${cleaned}`)) return true
  }
  return false
}

function extractAgentLiveState(agent: ProjectWorktreeAgent): string {
  return cleanText(agent.state || agent.activity?.status).toLowerCase()
}

export function buildLiveAgentRuntimeMap(
  worktrees: readonly ProjectWorktreeRecord[] | null | undefined
): Map<string, LiveAgentRuntimeInfo> {
  const map = new Map<string, LiveAgentRuntimeInfo>()
  if (!Array.isArray(worktrees)) return map

  const candidateRanks = new Map<string, { listed: boolean; updatedAt: number }>()

  for (const wt of worktrees) {
    if (!wt || typeof wt !== 'object' || wt.isArchived === true) continue
    const agents = Array.isArray(wt.agents) ? wt.agents : []
    for (const agent of agents) {
      if (!agent) continue
      if (Boolean(agent.parentPaneKey)) continue
      if (agent.activity?.foldedChild === true) continue
      if (Boolean(agent.activity?.childOf)) continue

      const sid = cleanText(agent.orcaSessionId)
      const pkey = cleanText(agent.paneKey)
      const sessionKey = sid || pkey
      if (!sessionKey) continue

      const listed = agent.activity?.listed !== false
      const updatedAt = Math.max(finiteNumber(agent.updatedAt), finiteNumber(agent.activity?.sortAt))
      const info: LiveAgentRuntimeInfo = {
        sessionKey,
        liveState: extractAgentLiveState(agent),
        unread: listed && agent.activity?.unread === true,
        hasReply: Boolean(cleanText(agent.lastAssistantMessage)),
        toolName: cleanText(agent.toolName) || null,
        interrupted: agent.interrupted === true,
        updatedAt
      }

      const keys = [sid, pkey].filter(Boolean)
      for (const k of keys) {
        const prev = candidateRanks.get(k)
        const shouldReplace =
          !prev ||
          (listed && !prev.listed) ||
          (listed === prev.listed && updatedAt >= prev.updatedAt)
        if (shouldReplace) {
          candidateRanks.set(k, { listed, updatedAt })
          map.set(k, info)
        }
      }
    }
  }

  return map
}

function parentChatIdFromAgent(agent: ProjectWorktreeAgent): string | null {
  const refs = [agent.activity?.childOf, agent.parentPaneKey]
  for (const raw of refs) {
    let value = cleanText(raw)
    if (!value) continue
    if (value.startsWith('structured-agent-session-')) {
      value = value.slice('structured-agent-session-'.length)
    }
    const colon = value.lastIndexOf(':')
    if (colon > 0) value = value.slice(0, colon)
    if (value) return value
  }
  return null
}

/**
 * Dispatched workers run as child sessions of the Bot chat. Build a lookup by
 * parent chat id so an in-progress item can still report "executing" when its
 * chat turn itself is idle while a linked worker is actively running.
 */
export function buildActiveChildWorkerByChatMap(
  worktrees: readonly ProjectWorktreeRecord[] | null | undefined
): Map<string, ActiveChildWorkerInfo> {
  const map = new Map<string, ActiveChildWorkerInfo>()
  if (!Array.isArray(worktrees)) return map

  for (const wt of worktrees) {
    if (!wt || typeof wt !== 'object' || wt.isArchived === true) continue
    const agents = Array.isArray(wt.agents) ? wt.agents : []
    for (const agent of agents) {
      if (!agent) continue
      const state = extractAgentLiveState(agent)
      if (state !== 'working' && state !== 'permission') continue
      const parentChatId = parentChatIdFromAgent(agent)
      if (!parentChatId) continue
      const updatedAt = Math.max(finiteNumber(agent.updatedAt), finiteNumber(agent.activity?.sortAt))
      const previous = map.get(parentChatId)
      if (previous && previous.updatedAt >= updatedAt) continue
      const title = cleanText(agent.taskTitle) || cleanText(agent.displayName) || cleanText(agent.conversationName)
      map.set(parentChatId, {
        title,
        toolName: cleanText(agent.toolName) || null,
        state,
        updatedAt,
        interrupted: agent.interrupted === true
      })
    }
  }

  return map
}

export function selectOwnerProjectConversations(
  worktrees: readonly ProjectWorktreeRecord[] | null | undefined,
  options: { occupiedKeys?: ReadonlySet<string>; aliasRules?: readonly ProjectAliasRule[] } = {}
): SelectedProjectConversation[] {
  const occupiedKeys = options.occupiedKeys ?? new Set<string>()
  const aliasRules = options.aliasRules ?? []
  const seen = new Set<string>()
  const selected: SelectedProjectConversation[] = []
  if (!Array.isArray(worktrees)) return selected

  for (const wt of worktrees) {
    if (!isOwnerProjectWorktree(wt)) continue
    const worktreeId = cleanText(wt.worktreeId)
    if (!worktreeId) continue
    const project = projectLabelFromRepo(wt.repo, aliasRules)
    const displayName = cleanText(wt.displayName)
    const agents = Array.isArray(wt.agents) ? wt.agents : []
    for (const agent of agents) {
      if (!isPublicOwnerProjectAgent(agent)) continue
      const sessionKey = projectAgentSessionKey(agent)
      const orcaSessionId = cleanText(agent.orcaSessionId) || null
      const paneKey = cleanText(agent.paneKey) || null
      if (seen.has(sessionKey) || occupiedHas(occupiedKeys, sessionKey, orcaSessionId, paneKey, agent.address)) {
        continue
      }
      seen.add(sessionKey)
      const activityAt = Math.max(finiteNumber(agent.updatedAt), finiteNumber(agent.activity?.sortAt))
      const liveState = extractAgentLiveState(agent)
      const unread = agent.activity?.listed !== false && agent.activity?.unread === true
      const promptPreview = trimPreview(agent.prompt, 120)
      const saidPreview = trimPreview(agent.lastAssistantMessage, 140)
      selected.push({
        sessionKey,
        orcaSessionId,
        paneKey,
        worktreeId,
        worktreePath: cleanText(wt.path),
        repo: cleanText(wt.repo),
        displayName,
        project,
        title: resolveProjectConversationTitle(agent, wt, project),
        ownerLabel: formatProjectChatOwner(project, displayName),
        promptPreview,
        saidPreview,
        state: cleanText(agent.state),
        liveState,
        unread,
        hasPrompt: Boolean(cleanText(agent.prompt)),
        hasReply: Boolean(cleanText(agent.lastAssistantMessage)),
        toolName: cleanText(agent.toolName) || null,
        interrupted: agent.interrupted === true,
        activityAt,
        terminalHandle: sessionTerminalHandle(orcaSessionId)
      })
    }
  }

  selected.sort((a, b) => b.activityAt - a.activityAt || a.sessionKey.localeCompare(b.sessionKey))
  return selected
}
