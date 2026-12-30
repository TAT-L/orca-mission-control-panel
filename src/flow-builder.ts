import type { CliBotChat, CliBotItem, CliBotSummary, CliItemEvent, L2CliCollection } from './cli-runner'
import type { HostWorkspaceRecord } from './navigation'
import type { ParsedObsidianPlan } from './obsidian-parser'
import {
  buildActiveChildWorkerByChatMap,
  buildLiveAgentRuntimeMap,
  parseProjectAliasRules,
  projectLabelFromRepo,
  selectOwnerProjectConversations,
  type ActiveChildWorkerInfo,
  type LiveAgentRuntimeInfo,
  type ProjectAliasRule,
  type SelectedProjectConversation
} from './project-chats'
import type {
  ActiveViewFocus,
  AutomationItem,
  CanonicalMetrics,
  ChatArchiveEntry,
  ChatArchiveMap,
  CurrentOpenStatus,
  CurrentOpenTone,
  HandoffFoldEntry,
  JumpTarget,
  L2SourceStatus,
  MissionControlSnapshot,
  PanelMode,
  PanelPreferences,
  RadarBot,
  RadarChat,
  RadarWorkspace,
  StageStatus,
  TaskCategoryKind,
  TaskFlowItem,
  TaskReplyState,
  TaskResponseNeed,
  TaskStage,
  TaskStatus
} from './protocol'

export type HostProjectRecord = {
  id: string
  name: string
  kind: 'git' | 'folder'
  hostId: string | null
  path: string
  hidden?: boolean
}

export type HostAutomationRecord = {
  id: string
  name: string
  agent: string
  prompt: string
  projectId: string | null
  hostId: string | null
  workspaceId: string | null
  workspaceMode: 'existing' | 'new-per-run'
  schedule: string | null
  timezone: string
  enabled: boolean
  nextRunAt: number | null
  lastRunAt: number | null
  createdByThisPlugin: boolean
}

export type ActiveContextRecord = {
  workspaceId?: string
  branch: string
  displayName: string
  terminals: { id: string; title?: string }[]
} | null

export type LastOpenedHint = {
  taskId?: string | null
  sessionId?: string | null
  workspaceId?: string | null
  at?: number
}

export type SnapshotInputs = {
  now: number
  workspaces: HostWorkspaceRecord[]
  projects: HostProjectRecord[]
  automations: HostAutomationRecord[]
  activeContext: ActiveContextRecord
  activeFocus?: ActiveViewFocus | null
  lastOpenedHint?: LastOpenedHint | null
  l2Cli: L2CliCollection | null
  obsidian: ParsedObsidianPlan | null
  preferences: PanelPreferences
  chatArchives?: ChatArchiveMap
  lastL2SuccessAt: number | null
}

export const CHAT_TASK_WINDOW_MS = 7 * 24 * 60 * 60 * 1000
const MAX_ITEM_TASKS = 14
export const MAX_ACTIVE_CHAT_TASKS = 30
export const MAX_ARCHIVED_CHAT_TASKS = 6
export const MAX_RADAR_CHATS_PER_BOT = 10
export const MAX_PROJECT_CHATS_PER_TREE = 8

const queueRank: Record<TaskReplyState, number> = {
  needs_human: 0,
  replied_unread: 1,
  interrupted: 2,
  ai_working: 3,
  waiting_ai: 4,
  replied: 5,
  completed: 6
}

// During selection, let ordinary waits and replies compete by recency so stale
// waits cannot evict new replies. Only group them separately after the cap.
function compareForSelection(a: TaskFlowItem, b: TaskFlowItem): number {
  const rank = (state: TaskReplyState) => queueRank[state === 'waiting_ai' ? 'replied' : state]
  return rank(a.replyState) - rank(b.replyState) || b.updatedAt - a.updatedAt
}

const KNOWN_BOT_NAMES = [
  '原型Bot',
  '需求Bot',
  '个人助理Bot',
  '编程Bot',
  '审查Bot',
  '运维Bot'
]

export function formatRelativeTime(timestampMs: number | null | undefined, now: number): string {
  if (!timestampMs || !Number.isFinite(timestampMs)) return '近期'
  const diffSec = Math.max(0, Math.floor((now - timestampMs) / 1000))
  if (diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m 前`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h 前`
  const diffDay = Math.floor(diffHr / 24)
  if (diffDay < 30) return `${diffDay}d 前`
  const d = new Date(timestampMs)
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function formatShortTime(timestampMs: number | null | undefined, now: number): string {
  if (!timestampMs || !Number.isFinite(timestampMs)) return '近期'
  const d = new Date(timestampMs)
  const n = new Date(now)
  const sameDay =
    d.getFullYear() === n.getFullYear() &&
    d.getMonth() === n.getMonth() &&
    d.getDate() === n.getDate()
  if (sameDay) {
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function matchKnownProject(
  primaryText: string,
  fallbackTexts: readonly string[] = [],
  extraProjectNames: readonly string[] = [],
  aliasRules: readonly ProjectAliasRule[] = []
): string | null {
  const collectMatches = (raw: string): string[] => {
    const lower = (raw || '').toLowerCase()
    if (!lower) return []
    const hits: string[] = []
    if (
      lower.includes('总控') ||
      lower.includes('中控台') ||
      lower.includes('流程轨') ||
      lower.includes('侧边栏') ||
      lower.includes('mission-control') ||
      /orca\s*插件/.test(lower)
    ) {
      hits.push('Orca 插件')
    }
    for (const rule of aliasRules) {
      if (
        rule.label &&
        rule.keywords.some((kw) => kw.length >= 2 && lower.includes(kw)) &&
        !hits.includes(rule.label)
      ) {
        hits.push(rule.label)
      }
    }
    for (const extra of extraProjectNames) {
      const cleanExtra = (extra || '').trim()
      if (cleanExtra.length < 2) continue
      const lowerExtra = cleanExtra.toLowerCase()
      if (lowerExtra === 'bots' || lowerExtra === '项目') continue
      if (lower.includes(lowerExtra) && !hits.includes(cleanExtra)) {
        hits.push(cleanExtra)
      }
    }
    return hits
  }

  const primaryHits = collectMatches(primaryText)
  if (primaryHits.length > 0) return primaryHits[0]
  for (let i = 0; i < fallbackTexts.length; i++) {
    const text = fallbackTexts[i]
    if (!text) continue
    const hits = collectMatches(text)
    if (hits.length === 0) continue
    // A multi-project body/description (e.g. "shop-api, mobile-app, mission-control-panel")
    // represents a cross-project general task when title/chatTitle named no project.
    if (i > 0 && hits.length >= 2) continue
    return hits[0]
  }
  return null
}

export function inferProjectLabel(title: string, ...fallbackTexts: string[]): string {
  return matchKnownProject(title, fallbackTexts) || '独立提问'
}

export function describeToolActivity(toolName: string | null | undefined, actor = 'AI'): string {
  const clean = (toolName || '').trim().toLowerCase()
  const prefix = actor.trim() ? `${actor.trim()} ` : ''
  if (!clean) return `${prefix}正在思考生成回复`
  if (/exec|command|bash|shell|terminal/.test(clean)) return `${prefix}正在执行终端命令`
  if (/edit|write|patch/.test(clean)) return `${prefix}正在编写修改代码`
  if (/read|grep|glob|find|list|inspect/.test(clean)) return `${prefix}正在检索分析上下文`
  if (/web|fetch|browser|search/.test(clean)) return `${prefix}正在检索外部资料`
  if (/subagent|worker|swarm|workflow/.test(clean)) return `${prefix}正在调度子任务协同`
  if (/mcp/.test(clean)) return `${prefix}正在读取扩展服务数据`
  return `${prefix}正在调用工具处理`
}

export function normalizeTitleForMatch(raw: string | null | undefined): string {
  return (raw || '').replace(/\s+/g, ' ').trim().toLowerCase()
}

export function buildNormalizedAutomationNames(
  automations: readonly Pick<HostAutomationRecord, 'name'>[] | undefined
): Set<string> {
  const names = new Set<string>()
  if (!Array.isArray(automations)) return names
  for (const auto of automations) {
    const norm = normalizeTitleForMatch(auto?.name)
    if (norm) names.add(norm)
  }
  return names
}

export function isHistoricalHomeTitle(title: string | null | undefined): boolean {
  const norm = normalizeTitleForMatch(title)
  return norm === 'home' || norm === 'home chat'
}

export function extractAutomationRunPrefix(title: string | null | undefined): string | null {
  const norm = normalizeTitleForMatch(title)
  if (!norm) return null
  const match = norm.match(/^(.+?)\s+run\s+\d+$/)
  return match ? match[1].trim() : null
}

export function isAutomationRunChat(
  title: string | null | undefined,
  automationNames?: ReadonlySet<string>
): boolean {
  const prefix = extractAutomationRunPrefix(title)
  if (!prefix) return false
  // 1. Direct match against L1 automation.list() names (normalized)
  if (automationNames && automationNames.size > 0 && automationNames.has(prefix)) {
    return true
  }
  // 2. Generic fallback: any `<name> run <digits>` batch automation chat
  //    (covers deleted or renamed legacy automations such as `... run 3`)
  return true
}

export function selectDisplayChatsForBot(
  rawChats: readonly CliBotChat[],
  automationNames: ReadonlySet<string> = new Set(),
  maxChats: number = MAX_RADAR_CHATS_PER_BOT
): CliBotChat[] {
  const safeMax = Math.max(1, Math.floor(maxChats))
  const sorted = [...rawChats].sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))
  const regularChats: CliBotChat[] = []
  const latestAutomationRuns: CliBotChat[] = []
  const seenRunPrefixes = new Set<string>()

  for (const ch of sorted) {
    if (!ch || !ch.id) continue
    // Exclude rotated historical Home chats (keep active ch.home === true)
    if (ch.home !== true && isHistoricalHomeTitle(ch.title)) {
      continue
    }
    const runPrefix = extractAutomationRunPrefix(ch.title)
    if (runPrefix && isAutomationRunChat(ch.title, automationNames)) {
      if (!seenRunPrefixes.has(runPrefix)) {
        seenRunPrefixes.add(runPrefix)
        latestAutomationRuns.push(ch)
      }
      continue
    }
    regularChats.push(ch)
  }

  // Prioritize human/regular chats over routine automation runs when capping to safeMax
  const selected = [...regularChats.slice(0, safeMax)]
  if (selected.length < safeMax) {
    selected.push(...latestAutomationRuns.slice(0, safeMax - selected.length))
  }
  selected.sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))
  return selected
}

export function isBotPrefixedTitle(title: string, knownBotNames: readonly string[]): boolean {
  const trimmed = (title || '').trim()
  if (!trimmed) return false
  if (trimmed.startsWith('──── From:')) return true
  const uniqueNames = Array.from(new Set([...knownBotNames, ...KNOWN_BOT_NAMES])).filter(Boolean)
  return uniqueNames.some((bot) => {
    if (!trimmed.startsWith(bot)) return false
    const rest = trimmed.slice(bot.length).trimStart()
    return rest.startsWith(':') || rest.startsWith('：')
  })
}

export function isStandaloneShortTermChat(
  chat: CliBotChat,
  knownBotNames: readonly string[],
  itemBoundChatIds: ReadonlySet<string>,
  now: number,
  windowMs: number = CHAT_TASK_WINDOW_MS,
  automationNames: ReadonlySet<string> = new Set()
): boolean {
  if (!chat || !chat.id) return false
  if (chat.closed === true) return false
  // Include real active human <-> Bot Home chats; still exclude rotated historical Home chats.
  if (chat.home !== true && isHistoricalHomeTitle(chat.title)) return false
  if (chat.id.startsWith('bot-group-member-')) return false
  if (itemBoundChatIds.has(chat.id)) return false

  const asked = (chat.lastAsked || '').trim()
  const said = (chat.lastSaid || '').trim()
  if (!asked && !said) return false
  if (chat.home === true && /^getting set up$/i.test(asked)) return false

  // Exclude bot-to-bot handoff sub-chats (including renamed agent-mail chats with replies)
  // and Orca dispatched-worker sub-sessions (already represented by their parent Bot Item)
  if (isBotPrefixedTitle(chat.title || '', knownBotNames)) return false
  if (asked.startsWith('──── From:')) return false
  if (/^You are working inside Orca,\s*a multi-agent IDE\./i.test(asked) || /\bYour task ID is:\s*task_/i.test(asked)) {
    return false
  }

  // Exclude scheduled automation batch runs (`<automation.name> run N` & generic `\s+run\s+\d+$`)
  if (isAutomationRunChat(chat.title, automationNames)) return false

  // 7-day activity window
  const lastAt = chat.lastActivityAt ?? 0
  if (!lastAt || now - lastAt > windowMs) return false

  return true
}

export function isBotWorkspace(ws: HostWorkspaceRecord, cliBotNames: Set<string>): boolean {
  if (cliBotNames.has(ws.name)) return true
  if (ws.kind === 'folder' && /\/\.orca\/bots\/bot(?:-\d+)?\/?$/.test(ws.path)) return true
  if (ws.kind === 'folder' && KNOWN_BOT_NAMES.includes(ws.name)) return true
  return false
}

function itemStatusToTaskStatus(status: string): TaskStatus {
  const s = status.toLowerCase()
  if (s === 'needs_you') return 'decision'
  if (s === 'done') return 'done'
  return 'running'
}

type ActiveDispatchInfo = {
  title: string
  agent: string
}

const ACTIVE_DISPATCH_STATES = new Set(['working', 'running', 'starting', 'queued', 'in_progress'])

function findActiveDispatchLink(item: CliBotItem): ActiveDispatchInfo | null {
  if (!Array.isArray(item.links)) return null
  for (const link of item.links) {
    if (!link || typeof link !== 'object') continue
    const rec = link as {
      kind?: unknown
      state?: unknown
      title?: unknown
      agent?: unknown
      settledAt?: unknown
    }
    if (String(rec.kind || '').toLowerCase() !== 'dispatch') continue
    if (typeof rec.settledAt === 'number' && rec.settledAt > 0) continue
    const state = String(rec.state || '').trim().toLowerCase()
    if (!ACTIVE_DISPATCH_STATES.has(state)) continue
    return {
      title: typeof rec.title === 'string' ? rec.title.trim() : '',
      agent: typeof rec.agent === 'string' ? rec.agent.trim() : ''
    }
  }
  return null
}

// Orca CLI emits the American spelling "canceled"; older fixtures/aliases use "cancelled".
function isCanceledStatus(status: unknown): boolean {
  const s = String(status || '').trim().toLowerCase()
  return s === 'canceled' || s === 'cancelled'
}

function detectMentionedBot(
  text: string | null | undefined,
  candidateBotNames: readonly string[] = KNOWN_BOT_NAMES
): string | null {
  if (!text) return null
  const uniqueNames = Array.from(new Set([...candidateBotNames, ...KNOWN_BOT_NAMES])).filter(Boolean)
  const handoffAnchor = text.search(/交接|移交|派发|转交|等待/)
  let bestBot: string | null = null
  let bestPos = Number.POSITIVE_INFINITY

  for (const bot of uniqueNames) {
    const idx = handoffAnchor >= 0 ? text.indexOf(bot, handoffAnchor) : text.indexOf(bot)
    if (idx >= 0 && idx < bestPos) {
      bestPos = idx
      bestBot = bot
    }
  }
  if (bestBot) return bestBot

  for (const bot of uniqueNames) {
    const idx = text.indexOf(bot)
    if (idx >= 0 && idx < bestPos) {
      bestPos = idx
      bestBot = bot
    }
  }
  return bestBot
}

function shortBotLabel(botName: string): string {
  const stripped = botName.replace(/Bot$/i, '').trim()
  if (!stripped) return '推进'
  return stripped.length > 4 ? stripped.slice(0, 4) : stripped
}

function cleanBranch(branch: string | null | undefined): string {
  return (branch || '').replace(/^refs\/heads\//, '')
}

function trimSnippet(text: string | null | undefined, maxLen = 78): string {
  const cleaned = (text || '').replace(/\s+/g, ' ').trim()
  if (!cleaned) return ''
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned
}

function buildItemTarget(
  item: CliBotItem,
  botName: string,
  wsByName: Map<string, HostWorkspaceRecord>
): JumpTarget {
  const ws = wsByName.get(botName)
  return {
    label: item.chat?.title ? `${botName} · ${trimSnippet(item.chat.title, 24)}` : botName,
    workspaceId: ws?.id ?? null,
    workspaceName: ws?.name ?? botName,
    botName,
    chatId: item.chat?.id ?? null,
    chatTitle: item.chat?.title ? trimSnippet(item.chat.title, 48) : null
  }
}

function isSameJumpTarget(a: JumpTarget | undefined, b: JumpTarget | undefined): boolean {
  if (!a || !b) return false
  return (
    (a.botName ?? null) === (b.botName ?? null) &&
    (a.workspaceId ?? null) === (b.workspaceId ?? null) &&
    (a.chatId ?? null) === (b.chatId ?? null) &&
    (a.branch ?? null) === (b.branch ?? null) &&
    (a.terminalId ?? null) === (b.terminalId ?? null)
  )
}

function compactStageTargets(stages: TaskStage[], primaryTarget: JumpTarget): TaskStage[] {
  return stages.map((stage) => {
    if (!stage.target || isSameJumpTarget(stage.target, primaryTarget)) {
      const { target: _omitted, ...rest } = stage
      return rest
    }
    return stage
  })
}

const HANDOFF_SEMANTICS_RE =
  /派单|交接|handoff|移交|转交|派发|协办|提请.{0,12}审查|等待.{0,16}(?:回复|回传|审查|复审|验收)|已发\s*(?:question|handoff)/i

const INCOMING_ITEM_REF_RE = /(?:承接|关联|回应|回复|来自|接手|handoff|reply|对应)/i

export type MergedHandoffGroup = {
  primaryItem: CliBotItem
  foldedItems: HandoffFoldEntry[]
  handoffSummary?: string
  effectiveUpdatedAt: number
  sharedActiveChild?: CliBotItem
}

type ExtractedItemSignals = {
  item: CliBotItem
  ownerBot: string
  rawStatus: string
  isDone: boolean
  isNeedsYou: boolean
  isWaiting: boolean
  normTitle: string
  outgoingMsgIds: Set<string>
  incomingMsgIds: Set<string>
  allMsgIds: Set<string>
  incomingItemRefs: Set<number>
  dispatchIds: Set<string>
  waitTargetBots: Set<string>
  hasWaitingHandoff: boolean
  hasHistoricalHandoff: boolean
  chatPrefixBot: string | null
}

function getItemOwnerBot(item: CliBotItem): string {
  return (item.owner?.name || item.assignee?.name || '个人助理Bot').trim()
}

function extractMsgIds(text: string | null | undefined): string[] {
  if (!text) return []
  const matches = text.match(/\bmsg_[a-z0-9]{6,}\b/gi)
  return matches ? matches.map((m) => m.toLowerCase()) : []
}

function extractDispatchIdsFromItem(item: CliBotItem): Set<string> {
  const out = new Set<string>()
  if (Array.isArray(item.links)) {
    for (const link of item.links) {
      if (typeof link === 'string') {
        const m = link.match(/^dispatch:(ctx_[a-z0-9]{6,})$/i)
        if (m) out.add(m[1].toLowerCase())
      } else if (link && typeof link === 'object') {
        const rec = link as { kind?: unknown; ref?: unknown }
        if (String(rec.kind || '').toLowerCase() === 'dispatch' && typeof rec.ref === 'string') {
          const ref = rec.ref.trim().toLowerCase()
          if (ref) out.add(ref)
        }
      }
    }
  }
  const corpus = [item.description, item.wait?.text].filter(Boolean).join('\n')
  const matches = corpus.match(/\bdispatch:(ctx_[a-z0-9]{6,})\b/gi)
  if (matches) {
    for (const m of matches) {
      out.add(m.replace(/^dispatch:/i, '').toLowerCase())
    }
  }
  return out
}

function extractChatPrefixBot(
  chatTitle: string | null | undefined,
  knownBotNames: readonly string[]
): string | null {
  const trimmed = (chatTitle || '').trim()
  if (!trimmed) return null
  const uniqueNames = Array.from(new Set([...knownBotNames, ...KNOWN_BOT_NAMES])).filter(Boolean)
  for (const bot of uniqueNames) {
    if (!trimmed.startsWith(bot)) continue
    const rest = trimmed.slice(bot.length).trimStart()
    if (rest.startsWith(':') || rest.startsWith('：')) {
      return bot
    }
  }
  return null
}

function extractIncomingItemRefsFromText(
  text: string | null | undefined,
  selfNumber: number,
  allowUnprefixed: boolean
): Set<number> {
  const refs = new Set<number>()
  if (!text) return refs
  const re = /(?:^|[^A-Za-z0-9_])item\s*[:：]\s*(\d+)\b/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    const num = Number(match[1])
    if (!Number.isInteger(num) || num <= 0 || num === selfNumber) continue
    if (allowUnprefixed) {
      refs.add(num)
      continue
    }
    const start = Math.max(0, match.index - 48)
    const rawPrefix = text.slice(start, match.index)
    // Stay within the current clause so unrelated examples separated by commas/`+`/`。`/`；` don't bleed in
    const clause = rawPrefix.split(/[+。；;，,\n]/).pop() || ''
    if (INCOMING_ITEM_REF_RE.test(clause)) {
      refs.add(num)
    }
  }
  return refs
}

function extractItemSignals(
  item: CliBotItem,
  knownBotNames: readonly string[]
): ExtractedItemSignals {
  const ownerBot = getItemOwnerBot(item)
  const rawStatus = String(item.status || 'planned').toLowerCase()
  const isDone = rawStatus === 'done'
  const isNeedsYou = rawStatus === 'needs_you'
  const isWaiting = rawStatus === 'waiting'
  const normTitle = normalizeTitleForMatch(item.title)

  const outgoingMsgIds = new Set<string>()
  const incomingMsgIds = new Set<string>()
  const allMsgIds = new Set<string>()
  const waitTargetBots = new Set<string>()

  const waitText = item.wait?.text || ''
  let hasWaitingHandoff = isWaiting && HANDOFF_SEMANTICS_RE.test(waitText)
  let hasHistoricalHandoff = hasWaitingHandoff

  if (waitText) {
    for (const id of extractMsgIds(waitText)) {
      outgoingMsgIds.add(id)
      allMsgIds.add(id)
    }
    const targetBot = detectMentionedBot(waitText, knownBotNames)
    if (targetBot && targetBot !== ownerBot) waitTargetBots.add(targetBot)
  }

  const desc = item.description || ''
  const chatTitle = item.chat?.title || ''
  const chatPrefixBot = extractChatPrefixBot(chatTitle, knownBotNames)

  for (const id of [...extractMsgIds(desc), ...extractMsgIds(chatTitle)]) {
    incomingMsgIds.add(id)
    allMsgIds.add(id)
  }

  const incomingItemRefs = new Set<number>()
  for (const ref of extractIncomingItemRefsFromText(desc, item.number, false)) {
    incomingItemRefs.add(ref)
  }
  if (chatPrefixBot && chatPrefixBot !== ownerBot) {
    for (const ref of extractIncomingItemRefsFromText(chatTitle, item.number, true)) {
      incomingItemRefs.add(ref)
    }
  } else {
    for (const ref of extractIncomingItemRefsFromText(chatTitle, item.number, false)) {
      incomingItemRefs.add(ref)
    }
  }

  if (Array.isArray(item.links)) {
    for (const link of item.links) {
      if (typeof link === 'string') {
        const m = link.match(/^item:(\d+)$/i)
        if (m) {
          const num = Number(m[1])
          if (num > 0 && num !== item.number) incomingItemRefs.add(num)
        }
      } else if (link && typeof link === 'object') {
        const rec = link as { kind?: unknown; ref?: unknown }
        if (String(rec.kind || '').toLowerCase() === 'item' && typeof rec.ref === 'string') {
          const num = Number(rec.ref.replace(/^item:/i, '').trim())
          if (Number.isInteger(num) && num > 0 && num !== item.number) incomingItemRefs.add(num)
        }
      }
    }
  }

  const events = Array.isArray(item.events) ? item.events : []
  for (const evt of events) {
    if (!evt || !evt.data) continue
    const note = typeof evt.data.note === 'string' ? evt.data.note : ''
    const text = typeof evt.data.text === 'string' ? evt.data.text : ''
    const evtDesc = typeof evt.data.description === 'string' ? evt.data.description : ''
    if (evt.kind === 'made' && evtDesc) {
      for (const id of extractMsgIds(evtDesc)) {
        incomingMsgIds.add(id)
        allMsgIds.add(id)
      }
      for (const ref of extractIncomingItemRefsFromText(evtDesc, item.number, false)) {
        incomingItemRefs.add(ref)
      }
    }
    if (evt.kind === 'status' && String(evt.data.to || '').toLowerCase() === 'waiting' && note) {
      if (HANDOFF_SEMANTICS_RE.test(note)) {
        hasHistoricalHandoff = true
        if (isWaiting) hasWaitingHandoff = true
      }
      for (const id of extractMsgIds(note)) {
        outgoingMsgIds.add(id)
        allMsgIds.add(id)
      }
      const targetBot = detectMentionedBot(note, knownBotNames)
      if (targetBot && targetBot !== ownerBot) waitTargetBots.add(targetBot)
    }
    if (evt.kind === 'commented' && text) {
      const msgIds = extractMsgIds(text)
      if (HANDOFF_SEMANTICS_RE.test(text)) {
        hasHistoricalHandoff = true
        for (const id of msgIds) {
          outgoingMsgIds.add(id)
          allMsgIds.add(id)
        }
        const targetBot = detectMentionedBot(text, knownBotNames)
        if (targetBot && targetBot !== ownerBot) waitTargetBots.add(targetBot)
      } else {
        for (const id of msgIds) allMsgIds.add(id)
      }
    }
  }

  return {
    item,
    ownerBot,
    rawStatus,
    isDone,
    isNeedsYou,
    isWaiting,
    normTitle,
    outgoingMsgIds,
    incomingMsgIds,
    allMsgIds,
    incomingItemRefs,
    dispatchIds: extractDispatchIdsFromItem(item),
    waitTargetBots,
    hasWaitingHandoff,
    hasHistoricalHandoff,
    chatPrefixBot
  }
}

function sharesAny(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const v of a) {
    if (b.has(v)) return true
  }
  return false
}

function itemOrderAsc(a: CliBotItem, b: CliBotItem): number {
  const ca = a.createdAt ?? 0
  const cb = b.createdAt ?? 0
  if (ca !== cb && ca > 0 && cb > 0) return ca - cb
  return a.number - b.number
}

function formatFoldSequence(
  entries: readonly HandoffFoldEntry[],
  canReach: (from: number, to: number) => boolean,
  mode: 'upstream' | 'downstream'
): string {
  if (entries.length === 0) return ''
  const label = (e: HandoffFoldEntry): string => `${e.botName} item:${e.itemNumber}`
  if (entries.length <= 3) {
    let out = label(entries[0])
    for (let i = 1; i < entries.length; i++) {
      const sep = canReach(entries[i - 1].itemNumber, entries[i].itemNumber) ? ' → ' : '、'
      out += sep + label(entries[i])
    }
    return out
  }
  if (mode === 'upstream') {
    const first = entries[0]
    const last = entries[entries.length - 1]
    if (canReach(first.itemNumber, last.itemNumber)) {
      return `${label(first)} → … → ${label(last)}`
    }
    const sep = canReach(first.itemNumber, entries[1].itemNumber) ? ' → ' : '、'
    return `${label(first)}${sep}${label(entries[1])} 等 ${entries.length} 项`
  }
  const sep = canReach(entries[0].itemNumber, entries[1].itemNumber) ? ' → ' : '、'
  return `${label(entries[0])}${sep}${label(entries[1])} 等 ${entries.length} 项`
}

function buildHandoffSummary(
  folded: readonly HandoffFoldEntry[],
  canReach: (from: number, to: number) => boolean = () => false
): string | undefined {
  if (folded.length === 0) return undefined
  const upstream = folded.filter((e) => e.relation === 'upstream')
  const downstream = folded.filter((e) => e.relation === 'downstream')
  const parts: string[] = []
  if (upstream.length > 0) {
    parts.push(`由 ${formatFoldSequence(upstream, canReach, 'upstream')} 交接`)
  }
  if (downstream.length > 0) {
    const activeDown = downstream.filter((e) => String(e.status).toLowerCase() !== 'done')
    const doneDown = downstream.filter((e) => String(e.status).toLowerCase() === 'done')
    if (activeDown.length > 0) {
      parts.push(`协办中：${formatFoldSequence(activeDown, canReach, 'downstream')}`)
    }
    if (doneDown.length > 0) {
      parts.push(`协办已完结：${formatFoldSequence(doneDown, canReach, 'downstream')}`)
    }
  }
  return parts.join(' · ')
}

function toFoldEntry(sig: ExtractedItemSignals, relation: 'upstream' | 'downstream'): HandoffFoldEntry {
  const entry: HandoffFoldEntry = {
    itemNumber: sig.item.number,
    botName: sig.ownerBot,
    status: sig.rawStatus,
    relation
  }
  if (sig.item.chat?.id) entry.chatId = sig.item.chat.id
  if (sig.item.chat?.title) entry.chatTitle = trimSnippet(sig.item.chat.title, 48)
  return entry
}

/**
 * Merges cross-bot handoff duplicate Orca items for panel display ONLY (never mutates Orca Items).
 * Priority:
 *   1) Shared handoff `msg_<id>` across different bots
 *   2) Explicit cross-bot `item:<N>` reference in incoming handoff context with corroboration
 *   3) Shared `dispatch:<ctx_id>` across different bots
 *   4) Controlled fallback: exact normalized title + Waiting handoff semantics (different bots)
 */
export function mergeHandoffItems(
  items: readonly CliBotItem[],
  knownBotNames: readonly string[] = KNOWN_BOT_NAMES
): MergedHandoffGroup[] {
  const validItems = items.filter((it) => it && typeof it.number === 'number')
  if (validItems.length === 0) return []

  const signalsByNum = new Map<number, ExtractedItemSignals>()
  for (const item of validItems) {
    signalsByNum.set(item.number, extractItemSignals(item, knownBotNames))
  }
  const signalList = Array.from(signalsByNum.values())

  // Directed candidate edges: key = `${from}->${to}`, value = priority (4 highest .. 1 lowest)
  const edgePriority = new Map<string, number>()
  const addEdge = (from: number, to: number, priority: number): void => {
    if (from === to) return
    const key = `${from}->${to}`
    const prev = edgePriority.get(key) ?? 0
    if (priority > prev) edgePriority.set(key, priority)
  }

  for (let i = 0; i < signalList.length; i++) {
    const a = signalList[i]
    for (let j = i + 1; j < signalList.length; j++) {
      const b = signalList[j]
      // Anti-false-merge hard guard: NEVER merge two items owned by the same Bot
      if (a.ownerBot === b.ownerBot) continue

      // Priority 1: Shared handoff msg_<id>
      if (sharesAny(a.allMsgIds, b.allMsgIds)) {
        const aToB = sharesAny(a.outgoingMsgIds, b.incomingMsgIds) || b.incomingItemRefs.has(a.item.number)
        const bToA = sharesAny(b.outgoingMsgIds, a.incomingMsgIds) || a.incomingItemRefs.has(b.item.number)
        if (aToB && !bToA) {
          addEdge(a.item.number, b.item.number, 4)
        } else if (bToA && !aToB) {
          addEdge(b.item.number, a.item.number, 4)
        } else if (b.chatPrefixBot === a.ownerBot && a.chatPrefixBot !== b.ownerBot) {
          addEdge(a.item.number, b.item.number, 4)
        } else if (a.chatPrefixBot === b.ownerBot && b.chatPrefixBot !== a.ownerBot) {
          addEdge(b.item.number, a.item.number, 4)
        } else if (itemOrderAsc(a.item, b.item) <= 0) {
          addEdge(a.item.number, b.item.number, 4)
        } else {
          addEdge(b.item.number, a.item.number, 4)
        }
        continue
      }

      // Priority 2: Explicit cross-bot incoming item:<N> reference + corroboration
      const checkExplicitRef = (parent: ExtractedItemSignals, child: ExtractedItemSignals): boolean => {
        if (!child.incomingItemRefs.has(parent.item.number)) return false
        const parentTargetedChild =
          parent.waitTargetBots.has(child.ownerBot) ||
          ((parent.hasWaitingHandoff || parent.hasHistoricalHandoff) && parent.waitTargetBots.size === 0)
        const childChatFromBot = Boolean(child.chatPrefixBot && child.chatPrefixBot !== child.ownerBot)
        const sameTitle = parent.normTitle.length >= 4 && parent.normTitle === child.normTitle
        const descStartsWithRef =
          /^\s*(?:承接|关联|回应|回复|接手|来自|交接|移交)/.test(child.item.description || '') &&
          new RegExp(`item\\s*[:：]\\s*${parent.item.number}\\b`, 'i').test((child.item.description || '').slice(0, 90))
        return parentTargetedChild || childChatFromBot || sameTitle || descStartsWithRef
      }

      const explicitAB = checkExplicitRef(a, b)
      const explicitBA = checkExplicitRef(b, a)
      if (explicitAB || explicitBA) {
        if (explicitAB && !explicitBA) {
          addEdge(a.item.number, b.item.number, 3)
        } else if (explicitBA && !explicitAB) {
          addEdge(b.item.number, a.item.number, 3)
        } else if (itemOrderAsc(a.item, b.item) <= 0) {
          addEdge(a.item.number, b.item.number, 3)
        } else {
          addEdge(b.item.number, a.item.number, 3)
        }
        continue
      }

      // Priority 3: Shared dispatch:<ctx_id>
      if (sharesAny(a.dispatchIds, b.dispatchIds)) {
        if (itemOrderAsc(a.item, b.item) <= 0) {
          addEdge(a.item.number, b.item.number, 2)
        } else {
          addEdge(b.item.number, a.item.number, 2)
        }
        continue
      }

      // Priority 4: Controlled fallback — exact normalized title + Waiting/handoff semantics (different bots)
      if (a.normTitle.length >= 4 && a.normTitle === b.normTitle) {
        const canFallback = (sender: ExtractedItemSignals, receiver: ExtractedItemSignals): boolean => {
          // Case 4a: Sender currently Waiting with explicit handoff semantics
          if (sender.hasWaitingHandoff) {
            if (sender.waitTargetBots.size > 0 && !sender.waitTargetBots.has(receiver.ownerBot)) {
              return false
            }
            const receiverAt = receiver.item.lastActivityAt ?? receiver.item.createdAt ?? 0
            const senderCreatedAt = sender.item.createdAt ?? 0
            // Avoid merging an active waiting item with an ancient unrelated done item
            if (receiver.isDone && senderCreatedAt > 0 && receiverAt > 0 && receiverAt < senderCreatedAt - 24 * 3600 * 1000) {
              return false
            }
            return true
          }
          // Case 4b: Both done (or sender moved back to needs_you/in_progress) with explicit historical handoff or bot-prefixed chat
          const hasHistoricalLink =
            sender.waitTargetBots.has(receiver.ownerBot) ||
            receiver.chatPrefixBot === sender.ownerBot
          if (hasHistoricalLink && (receiver.isDone || !sender.isDone)) {
            return true
          }
          return false
        }

        const fbAB = canFallback(a, b)
        const fbBA = canFallback(b, a)
        if (fbAB && !fbBA) {
          addEdge(a.item.number, b.item.number, 1)
        } else if (fbBA && !fbAB) {
          addEdge(b.item.number, a.item.number, 1)
        } else if (fbAB && fbBA) {
          if (itemOrderAsc(a.item, b.item) <= 0) {
            addEdge(a.item.number, b.item.number, 1)
          } else {
            addEdge(b.item.number, a.item.number, 1)
          }
        }
      }
    }
  }

  // Resolve opposite 2-cycles deterministically
  const resolvedEdges: Array<{ from: number; to: number; priority: number }> = []
  for (const [key, prio] of edgePriority.entries()) {
    const [fromStr, toStr] = key.split('->')
    const from = Number(fromStr)
    const to = Number(toStr)
    const revKey = `${to}->${from}`
    const revPrio = edgePriority.get(revKey)
    if (revPrio !== undefined) {
      if (prio < revPrio) continue
      if (prio === revPrio) {
        const sFrom = signalsByNum.get(from)!.item
        const sTo = signalsByNum.get(to)!.item
        if (itemOrderAsc(sFrom, sTo) > 0) continue
      }
    }
    resolvedEdges.push({ from, to, priority: prio })
  }

  // Build cycle-free DAG by adding edges in descending priority (ties: earlier -> later)
  resolvedEdges.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority
    return a.from - b.from || a.to - b.to
  })

  const adj = new Map<number, Set<number>>()
  const revAdj = new Map<number, Set<number>>()
  for (const sig of signalList) {
    adj.set(sig.item.number, new Set())
    revAdj.set(sig.item.number, new Set())
  }

  const canReach = (start: number, target: number): boolean => {
    if (start === target) return false
    const visited = new Set<number>([start])
    const queue = [start]
    while (queue.length > 0) {
      const cur = queue.shift()!
      for (const next of adj.get(cur) || []) {
        if (next === target) return true
        if (!visited.has(next)) {
          visited.add(next)
          queue.push(next)
        }
      }
    }
    return false
  }

  for (const edge of resolvedEdges) {
    // Skip any edge that would introduce a cycle
    if (canReach(edge.to, edge.from)) continue
    adj.get(edge.from)!.add(edge.to)
    revAdj.get(edge.to)!.add(edge.from)
  }

  // Global topological sort on the cycle-free handoff DAG G = (V, E)
  const inDeg = new Map<number, number>()
  for (const sig of signalList) {
    inDeg.set(sig.item.number, (revAdj.get(sig.item.number) || new Set()).size)
  }
  const ready = signalList
    .map((s) => s.item.number)
    .filter((n) => (inDeg.get(n) ?? 0) === 0)
    .sort((a, b) => itemOrderAsc(signalsByNum.get(a)!.item, signalsByNum.get(b)!.item))
  const globalTopo: number[] = []
  while (ready.length > 0) {
    const cur = ready.shift()!
    globalTopo.push(cur)
    for (const nxt of adj.get(cur) || []) {
      const nextDeg = (inDeg.get(nxt) ?? 1) - 1
      inDeg.set(nxt, nextDeg)
      if (nextDeg === 0) {
        ready.push(nxt)
        ready.sort((a, b) => itemOrderAsc(signalsByNum.get(a)!.item, signalsByNum.get(b)!.item))
      }
    }
  }
  for (const sig of signalList) {
    if (!globalTopo.includes(sig.item.number)) globalTopo.push(sig.item.number)
  }
  const topoIdx = new Map<number, number>(globalTopo.map((num, idx) => [num, idx]))

  // Compute directed root-ancestor set roots(v) for every node v in topological order:
  //   - If inDegree(v) === 0, roots(v) = {v}
  //   - Otherwise roots(v) = union of roots(p) over all directed parents p -> v
  // Invariant: distinct roots NEVER merge across a shared fan-in downstream node (|roots(v)| >= 2).
  const rootsOf = new Map<number, Set<number>>()
  const rootNumbers: number[] = []
  for (const num of globalTopo) {
    const parents = revAdj.get(num) || new Set<number>()
    if (parents.size === 0) {
      rootsOf.set(num, new Set([num]))
      rootNumbers.push(num)
    } else {
      const mergedRoots = new Set<number>()
      for (const p of parents) {
        for (const r of rootsOf.get(p) || []) {
          mergedRoots.add(r)
        }
      }
      if (mergedRoots.size === 0) {
        mergedRoots.add(num)
        rootNumbers.push(num)
      }
      rootsOf.set(num, mergedRoots)
    }
  }

  // Partition nodes into:
  //   1) Exclusive single-root lineages L(r) = { v | roots(v) === {r} }
  //   2) Multi-root fan-in shared nodes M = { v | |roots(v)| >= 2 }
  const lineageByRoot = new Map<number, number[]>()
  for (const r of rootNumbers) {
    lineageByRoot.set(r, [])
  }
  const sharedFanInNums: number[] = []
  for (const num of globalTopo) {
    const rSet = rootsOf.get(num)!
    if (rSet.size === 1) {
      const onlyRoot = Array.from(rSet)[0]
      const list = lineageByRoot.get(onlyRoot)
      if (list) list.push(num)
      else lineageByRoot.set(onlyRoot, [num])
    } else {
      sharedFanInNums.push(num)
    }
  }

  const groups: MergedHandoffGroup[] = []
  const groupsByRoot = new Map<number, MergedHandoffGroup[]>()

  const buildFoldedListForPrimary = (
    primarySig: ExtractedItemSignals,
    members: readonly ExtractedItemSignals[]
  ): HandoffFoldEntry[] => {
    const pNum = primarySig.item.number
    const pTopo = topoIdx.get(pNum) ?? 0
    const folded: HandoffFoldEntry[] = []
    for (const s of members) {
      if (s.item.number === pNum) continue
      let relation: 'upstream' | 'downstream'
      if (canReach(s.item.number, pNum)) {
        relation = 'upstream'
      } else if (canReach(pNum, s.item.number)) {
        relation = 'downstream'
      } else if (s.isDone && !primarySig.isDone) {
        relation = 'downstream'
      } else {
        relation = (topoIdx.get(s.item.number) ?? 0) < pTopo ? 'upstream' : 'downstream'
      }
      folded.push(toFoldEntry(s, relation))
    }
    return folded
  }

  // Process each exclusive single-root lineage L(r)
  for (const r of rootNumbers) {
    const lineageNums = lineageByRoot.get(r) || []
    if (lineageNums.length === 0) continue

    if (lineageNums.length === 1) {
      const only = signalsByNum.get(lineageNums[0])!.item
      const grp: MergedHandoffGroup = {
        primaryItem: only,
        foldedItems: [],
        effectiveUpdatedAt: only.lastActivityAt ?? only.updatedAt ?? only.createdAt ?? 0
      }
      groups.push(grp)
      groupsByRoot.set(r, [grp])
      continue
    }

    const compSignals = lineageNums.map((n) => signalsByNum.get(n)!)

    // Lifecycle boundary protection 1: NEVER swallow any `needs_you` card
    const needsYouList = compSignals.filter((s) => s.isNeedsYou)
    if (needsYouList.length > 1) {
      const nonNeedsYou = compSignals.filter((s) => !s.isNeedsYou)
      const created: MergedHandoffGroup[] = []
      needsYouList.forEach((ny, idx) => {
        const folded = idx === 0 ? buildFoldedListForPrimary(ny, nonNeedsYou) : []
        const grp: MergedHandoffGroup = {
          primaryItem: ny.item,
          foldedItems: folded,
          handoffSummary: buildHandoffSummary(folded, canReach),
          effectiveUpdatedAt: ny.item.lastActivityAt ?? ny.item.updatedAt ?? ny.item.createdAt ?? 0
        }
        groups.push(grp)
        created.push(grp)
      })
      groupsByRoot.set(r, created)
      continue
    }

    // Secondary guard within L(r): never let parallel active non-waiting items of the SAME Bot
    // with no directed ancestor-descendant relation swallow each other
    if (needsYouList.length === 0) {
      const activeNonWaiting = compSignals.filter((s) => !s.isDone && !s.isWaiting)
      const parallelActiveSiblings: ExtractedItemSignals[] = []
      for (const cand of activeNonWaiting) {
        const hasSameBotParallel = activeNonWaiting.some(
          (other) =>
            other.item.number !== cand.item.number &&
            other.ownerBot === cand.ownerBot &&
            !canReach(other.item.number, cand.item.number) &&
            !canReach(cand.item.number, other.item.number)
        )
        if (hasSameBotParallel) parallelActiveSiblings.push(cand)
      }
      if (parallelActiveSiblings.length > 1) {
        const siblingSet = new Set(parallelActiveSiblings.map((s) => s.item.number))
        const others = compSignals.filter((s) => !siblingSet.has(s.item.number))
        const created: MergedHandoffGroup[] = []
        parallelActiveSiblings.forEach((sib, idx) => {
          const relevantOthers =
            idx === 0
              ? others
              : others.filter((o) => canReach(o.item.number, sib.item.number) || canReach(sib.item.number, o.item.number))
          const folded = buildFoldedListForPrimary(sib, relevantOthers)
          const grp: MergedHandoffGroup = {
            primaryItem: sib.item,
            foldedItems: folded,
            handoffSummary: buildHandoffSummary(folded, canReach),
            effectiveUpdatedAt: sib.item.lastActivityAt ?? sib.item.updatedAt ?? sib.item.createdAt ?? 0
          }
          groups.push(grp)
          created.push(grp)
        })
        groupsByRoot.set(r, created)
        continue
      }
    }

    let primarySig: ExtractedItemSignals
    if (needsYouList.length === 1) {
      primarySig = needsYouList[0]
    } else {
      const activeNonWaiting = compSignals.filter((s) => !s.isDone && !s.isWaiting)
      const activeWaiting = compSignals.filter((s) => s.isWaiting)
      if (activeNonWaiting.length > 0) {
        // Prefer in_progress over planned, then deepest in topological chain, then latest activity
        activeNonWaiting.sort((a, b) => {
          const rankA = a.rawStatus === 'in_progress' ? 0 : 1
          const rankB = b.rawStatus === 'in_progress' ? 0 : 1
          if (rankA !== rankB) return rankA - rankB
          const depthDiff = (topoIdx.get(b.item.number) ?? 0) - (topoIdx.get(a.item.number) ?? 0)
          if (depthDiff !== 0) return depthDiff
          return (b.item.lastActivityAt ?? 0) - (a.item.lastActivityAt ?? 0) || b.item.number - a.item.number
        })
        primarySig = activeNonWaiting[0]
      } else if (activeWaiting.length > 0) {
        // Most downstream active waiting handoff item
        activeWaiting.sort((a, b) => {
          const depthDiff = (topoIdx.get(b.item.number) ?? 0) - (topoIdx.get(a.item.number) ?? 0)
          if (depthDiff !== 0) return depthDiff
          return (b.item.lastActivityAt ?? 0) - (a.item.lastActivityAt ?? 0) || b.item.number - a.item.number
        })
        primarySig = activeWaiting[0]
      } else {
        // All done: keep root/origin item as the single done card
        primarySig = compSignals[0]
      }
    }

    const foldedEntries = buildFoldedListForPrimary(primarySig, compSignals)
    const effectiveUpdatedAt = compSignals.reduce(
      (maxAt, s) => Math.max(maxAt, s.item.lastActivityAt ?? s.item.updatedAt ?? s.item.createdAt ?? 0),
      0
    )

    const grp: MergedHandoffGroup = {
      primaryItem: primarySig.item,
      foldedItems: foldedEntries,
      handoffSummary: buildHandoffSummary(foldedEntries, canReach),
      effectiveUpdatedAt
    }
    groups.push(grp)
    groupsByRoot.set(r, [grp])
  }

  // Handle multi-root fan-in shared nodes M = { v | |roots(v)| >= 2 }:
  //   - NEVER bridge/merge distinct roots together.
  //   - If v itself is `needs_you`, preserve v as an independent decision card with its upstream roots.
  //   - Otherwise attach v as a shared downstream record onto each contributing root's card(s)
  //     without creating an extra duplicate card.
  for (const sharedNum of sharedFanInNums) {
    const sharedSig = signalsByNum.get(sharedNum)!
    const contributingRoots = Array.from(rootsOf.get(sharedNum) || []).sort(
      (a, b) => (topoIdx.get(a) ?? 0) - (topoIdx.get(b) ?? 0)
    )

    if (sharedSig.isNeedsYou) {
      const upstreamEntries = contributingRoots.map((r) => toFoldEntry(signalsByNum.get(r)!, 'upstream'))
      groups.push({
        primaryItem: sharedSig.item,
        foldedItems: upstreamEntries,
        handoffSummary: buildHandoffSummary(upstreamEntries, canReach),
        effectiveUpdatedAt: sharedSig.item.lastActivityAt ?? sharedSig.item.updatedAt ?? sharedSig.item.createdAt ?? 0
      })
      continue
    }

    const sharedAt = sharedSig.item.lastActivityAt ?? sharedSig.item.updatedAt ?? sharedSig.item.createdAt ?? 0
    for (const r of contributingRoots) {
      const rootGroups = groupsByRoot.get(r) || []
      for (const grp of rootGroups) {
        if (grp.primaryItem.number === sharedNum) continue
        if (!grp.foldedItems.some((e) => e.itemNumber === sharedNum)) {
          grp.foldedItems.push(toFoldEntry(sharedSig, 'downstream'))
          grp.foldedItems.sort((a, b) => (topoIdx.get(a.itemNumber) ?? 0) - (topoIdx.get(b.itemNumber) ?? 0))
          grp.handoffSummary = buildHandoffSummary(grp.foldedItems, canReach)
        }
        if (sharedAt > grp.effectiveUpdatedAt) {
          grp.effectiveUpdatedAt = sharedAt
        }
        // If this root card is currently `waiting` and `sharedSig` is an active shared downstream executor,
        // remember it so the waiting card can reuse its precise `chatId` / `botName` jump target.
        const primarySig = signalsByNum.get(grp.primaryItem.number)
        if (
          primarySig &&
          primarySig.isWaiting &&
          !sharedSig.isDone &&
          canReach(primarySig.item.number, sharedNum) &&
          sharedSig.item.chat?.id
        ) {
          const prevSharedAt =
            grp.sharedActiveChild?.lastActivityAt ??
            grp.sharedActiveChild?.updatedAt ??
            grp.sharedActiveChild?.createdAt ??
            0
          if (!grp.sharedActiveChild || sharedAt >= prevSharedAt) {
            grp.sharedActiveChild = sharedSig.item
          }
        }
      }
    }
  }

  return groups
}

function findHandoffChatForBot(
  item: CliBotItem,
  senderBot: string,
  targetBot: string,
  chatsByBot: Record<string, CliBotChat[]> | undefined
): CliBotChat | null {
  if (!chatsByBot) return null
  const list = chatsByBot[targetBot]
  if (!Array.isArray(list) || list.length === 0) return null
  const normItemTitle = normalizeTitleForMatch(item.title)
  const itemRefRe = new RegExp(`item\\s*[:：]\\s*${item.number}\\b`, 'i')
  const candidates = list.filter((ch) => ch && ch.id && ch.closed !== true && ch.home !== true)

  // 1. Direct `item:<N>` match in chat title
  const byRef = candidates.find((ch) => itemRefRe.test(ch.title || ''))
  if (byRef) return byRef

  // 2. Sender-prefixed handoff chat whose title shares a meaningful prefix with item.title
  if (normItemTitle.length >= 6) {
    const keySlice = normItemTitle.slice(0, Math.min(12, normItemTitle.length))
    const bySenderAndTitle = candidates.find((ch) => {
      const title = (ch.title || '').trim()
      if (!title.startsWith(senderBot)) return false
      const rest = title.slice(senderBot.length).trimStart()
      if (!rest.startsWith(':') && !rest.startsWith('：')) return false
      return normalizeTitleForMatch(rest.slice(1)).includes(keySlice)
    })
    if (bySenderAndTitle) return bySenderAndTitle
  }

  return null
}

export type ScheduledWaitInfo = {
  shortDate: string | null
  dateTime: string | null
  pastDue?: true
}

export type EndedScheduledWaitInfo = {
  kind: 'cancelled' | 'ended'
  at?: number
}

function inspectAutomationLinks(item: CliBotItem): {
  hasAutomationLink: boolean
  hasActiveLink: boolean
  hasActiveWithoutWake: boolean
} {
  let hasAutomationLink = false
  let hasActiveLink = false
  let hasActiveWithoutWake = false
  if (Array.isArray(item.links)) {
    for (const link of item.links) {
      if (!link || typeof link !== 'object') continue
      const rec = link as { kind?: unknown; active?: unknown; wakesAt?: unknown }
      if (String(rec.kind || '').toLowerCase() !== 'automation') continue
      hasAutomationLink = true
      if (rec.active !== false) {
        hasActiveLink = true
        if (!(typeof rec.wakesAt === 'number' && rec.wakesAt > 0)) {
          hasActiveWithoutWake = true
        }
      }
    }
  }
  return { hasAutomationLink, hasActiveLink, hasActiveWithoutWake }
}

function findWaitEndedState(item: CliBotItem): {
  ended: EndedScheduledWaitInfo | null
  hasOlderWaitEnded: boolean
} {
  if (!Array.isArray(item.events) || item.events.length === 0) {
    return { ended: null, hasOlderWaitEnded: false }
  }
  let latestWaitStartAt =
    typeof item.wait?.at === 'number' && Number.isFinite(item.wait.at) ? item.wait.at : 0
  for (const evt of item.events) {
    if (!evt || evt.kind !== 'status') continue
    if (
      String(evt.data?.to || '').toLowerCase() === 'waiting' &&
      typeof evt.at === 'number' &&
      Number.isFinite(evt.at) &&
      evt.at > latestWaitStartAt
    ) {
      latestWaitStartAt = evt.at
    }
  }

  let ended: EndedScheduledWaitInfo | null = null
  let matchedAt = -Infinity
  let hasOlderWaitEnded = false
  for (const evt of item.events) {
    if (!evt || evt.kind !== 'wait_ended') continue
    const evtAt = typeof evt.at === 'number' && Number.isFinite(evt.at) ? evt.at : undefined
    const endingRec = evt.data?.ending as { kind?: unknown; at?: unknown } | undefined
    const endingAt =
      typeof endingRec?.at === 'number' && Number.isFinite(endingRec.at) ? endingRec.at : undefined
    const ts = evtAt ?? endingAt ?? 0
    if (latestWaitStartAt > 0 && ts < latestWaitStartAt) {
      hasOlderWaitEnded = true
      continue
    }
    if (ts < matchedAt) continue
    matchedAt = ts
    const endingKind = String(endingRec?.kind || '').trim().toLowerCase()
    ended = {
      kind: isCanceledStatus(endingKind) ? 'cancelled' : 'ended',
      ...(evtAt || endingAt ? { at: evtAt ?? endingAt } : {})
    }
  }
  return { ended, hasOlderWaitEnded }
}

export function extractEndedScheduledWaitInfo(item: CliBotItem): EndedScheduledWaitInfo | null {
  const { hasAutomationLink, hasActiveLink } = inspectAutomationLinks(item)
  if (hasActiveLink) return null
  const { ended, hasOlderWaitEnded } = findWaitEndedState(item)
  if (ended) return ended
  if (hasAutomationLink && !hasOlderWaitEnded) {
    return { kind: 'ended' }
  }
  return null
}

export function extractScheduledWaitInfo(item: CliBotItem, now = Date.now()): ScheduledWaitInfo | null {
  let upcoming = Infinity
  let previous = -Infinity
  let selected: ScheduledWaitInfo | null = null
  const addTime = (d: Date, hasTime = true) => {
    // Date-only reminders remain pending throughout the indicated local day.
    const at = hasTime ? d.getTime() : d.setHours(23, 59, 59, 999)
    if (!Number.isFinite(at)) return
    const pastDue = at < now
    if (pastDue) {
      if (Number.isFinite(upcoming) || at <= previous) return
      previous = at
    } else {
      if (at >= upcoming) return
      upcoming = at
    }
    const pad = (n: number) => String(n).padStart(2, '0')
    const shortDate = `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    selected = {
      shortDate,
      dateTime: hasTime ? `${shortDate} ${pad(d.getHours())}:${pad(d.getMinutes())}` : shortDate,
      ...(pastDue ? { pastDue: true } : {})
    }
  }
  if (Array.isArray(item.links)) {
    for (const link of item.links) {
      if (!link || typeof link !== 'object') continue
      const rec = link as { kind?: unknown; active?: unknown; wakesAt?: unknown }
      if (
        String(rec.kind || '').toLowerCase() === 'automation' &&
        rec.active !== false &&
        typeof rec.wakesAt === 'number' &&
        rec.wakesAt > 0
      ) {
        addTime(new Date(rec.wakesAt))
      }
    }
    if (selected) return selected
  }

  // If the linked automation was deleted/cancelled/ended (or a wait_ended event closed
  // the current wait), do not resurrect the stale reminder text from item.wait.text.
  const { hasAutomationLink, hasActiveLink, hasActiveWithoutWake } = inspectAutomationLinks(item)
  const { ended, hasOlderWaitEnded } = findWaitEndedState(item)
  if (ended) return null
  if (hasAutomationLink && !hasActiveLink && !hasOlderWaitEnded) return null
  if (hasAutomationLink && hasActiveLink && !hasActiveWithoutWake) return null

  const waitText = (item.wait?.text || '').trim()
  if (!waitText || !/(?:提醒|唤醒|定时|终验|核对|核验|实跑|automation:|到点)/i.test(waitText)) {
    return null
  }

  // A missing year gives no reliable evidence that a date has passed.
  let partial: ScheduledWaitInfo | null = null
  for (const match of waitText.matchAll(/\b(?:(20\d{2})-)?(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?\b/g)) {
    const [, year, month, day, hour, minute] = match
    const dt = new Date(Number(year || 2000), Number(month) - 1, Number(day), Number(hour || 0), Number(minute || 0))
    if (
      dt.getMonth() + 1 !== Number(month) || dt.getDate() !== Number(day) ||
      Number(hour) > 23 || Number(minute) > 59
    ) continue
    if (year) {
      addTime(dt, Boolean(hour))
      continue
    }
    const shortDate = `${month.padStart(2, '0')}-${day.padStart(2, '0')}`
    const dateTime = hour ? `${shortDate} ${hour.padStart(2, '0')}:${minute}` : shortDate
    if (!partial || (hour && partial.dateTime === partial.shortDate)) partial = { shortDate, dateTime }
  }
  if (selected) return selected
  if (partial) return partial

  if (/(?:automation:[0-9a-f-]+|定时提醒|自动唤醒|到点提醒)/i.test(waitText)) {
    return { shortDate: null, dateTime: null }
  }

  return null
}

function scheduledActivity(wait: ScheduledWaitInfo): string {
  if (wait.pastDue) return `${wait.dateTime} 计划时间已过，待核实`
  return wait.dateTime ? `等待 ${wait.dateTime} 定时唤醒` : '等待定时提醒自动唤醒'
}

function endedScheduledActivity(ended: EndedScheduledWaitInfo): string {
  return ended.kind === 'cancelled'
    ? '定时任务已取消，待确认后续处理'
    : '定时唤醒已结束，待核实后续处理'
}

function resolveEffectiveLiveState(
  botName: string,
  chatId: string | null | undefined,
  wsByName: Map<string, HostWorkspaceRecord>,
  liveAgentMap?: ReadonlyMap<string, LiveAgentRuntimeInfo>,
  hasWorktreeTelemetry?: boolean
): string | undefined {
  if (hasWorktreeTelemetry) {
    return chatId ? liveAgentMap?.get(chatId)?.liveState : undefined
  }
  return wsByName.get(botName)?.status?.state
}

function buildFoldTarget(entry: HandoffFoldEntry, wsByName: Map<string, HostWorkspaceRecord>): JumpTarget {
  return {
    label: entry.chatTitle
      ? `${entry.botName} · ${trimSnippet(entry.chatTitle, 24)}`
      : `${entry.botName} · item:${entry.itemNumber}`,
    workspaceId: wsByName.get(entry.botName)?.id ?? null,
    workspaceName: entry.botName,
    botName: entry.botName,
    chatId: entry.chatId ?? null,
    chatTitle: entry.chatTitle ?? null
  }
}

export type DeriveStagesOptions = {
  foldedItems?: readonly HandoffFoldEntry[]
  liveAgentMap?: ReadonlyMap<string, LiveAgentRuntimeInfo>
  hasWorktreeTelemetry?: boolean
}

export function deriveStagesFromItem(
  item: CliBotItem,
  wsByName: Map<string, HostWorkspaceRecord>,
  now: number,
  knownBotNames: readonly string[] = KNOWN_BOT_NAMES,
  chatsByBot?: Record<string, CliBotChat[]>,
  options?: DeriveStagesOptions
): {
  stages: TaskStage[]
  hasL1Overlay: boolean
  effectiveStatus: TaskStatus
  ownerLabel: string
  sourceOwner: string
  primaryTarget: JumpTarget
  primaryMethod: 'bot.chats.open' | 'terminal.focus' | 'workspace.open'
} {
  const ownerBot = getItemOwnerBot(item)
  const rawStatus = String(item.status || 'planned').toLowerCase()
  let effectiveStatus: TaskStatus = itemStatusToTaskStatus(rawStatus)
  let hasL1Overlay = false

  const baseTarget = buildItemTarget(item, ownerBot, wsByName)
  const baseMethod: 'bot.chats.open' | 'workspace.open' = item.chat?.id ? 'bot.chats.open' : 'workspace.open'
  let primaryTarget = baseTarget
  let primaryMethod: 'bot.chats.open' | 'terminal.focus' | 'workspace.open' = baseMethod
  let activeOwner = ownerBot

  const foldedItems = options?.foldedItems ?? []
  const liveAgentMap = options?.liveAgentMap
  const hasWorktreeTelemetry = options?.hasWorktreeTelemetry
  const upstreamFolds = foldedItems.filter((e) => e.relation === 'upstream')
  const doneDownstreamFolds = foldedItems.filter(
    (e) => e.relation === 'downstream' && String(e.status).toLowerCase() === 'done'
  )
  const activeDownstreamFold = foldedItems.find(
    (e) => e.relation === 'downstream' && String(e.status).toLowerCase() !== 'done'
  )
  const hasCompletedReviewDispatch = Array.isArray(item.links)
    ? item.links.some((link) => {
        if (!link || typeof link !== 'object') return false
        const rec = link as { kind?: unknown; state?: unknown; title?: unknown }
        return (
          String(rec.kind || '').toLowerCase() === 'dispatch' &&
          String(rec.state || '').toLowerCase() === 'completed' &&
          typeof rec.title === 'string' &&
          /审查|复审|review/i.test(rec.title)
        )
      })
    : false
  const scheduledWait = rawStatus === 'waiting' ? extractScheduledWaitInfo(item, now) : null
  const endedScheduledWait =
    rawStatus === 'waiting' && !scheduledWait ? extractEndedScheduledWaitInfo(item) : null
  const mentionedWaitBot =
    rawStatus === 'waiting'
      ? detectMentionedBot(item.wait?.text, knownBotNames) || activeDownstreamFold?.botName || null
      : null

  const events: CliItemEvent[] = Array.isArray(item.events) ? item.events : []
  const meaningfulEvents = events.filter(
    (e) => e && (e.kind === 'made' || e.kind === 'status' || e.kind === 'commented')
  )

  const stages: TaskStage[] = []
  const useMultiStage =
    meaningfulEvents.length >= 2 ||
    foldedItems.length > 0 ||
    hasCompletedReviewDispatch ||
    Boolean(scheduledWait) ||
    Boolean(endedScheduledWait) ||
    Boolean(mentionedWaitBot && mentionedWaitBot !== ownerBot)

  if (useMultiStage) {
    const madeEvt = meaningfulEvents.find((e) => e.kind === 'made') || meaningfulEvents[0]
    if (upstreamFolds.length > 0) {
      const firstUp = upstreamFolds[0]
      stages.push({
        id: `item-${item.number}-made`,
        short: '立项',
        full: `${firstUp.botName} 立项派发`,
        bot: firstUp.botName,
        status: 'done',
        ref: `item:${firstUp.itemNumber}`,
        time: formatShortTime(madeEvt?.at ?? item.createdAt, now),
        layer: 'L2',
        note: `由 ${firstUp.botName} 立项派发`,
        target: buildFoldTarget(firstUp, wsByName),
        preferredMethod: firstUp.chatId ? 'bot.chats.open' : 'workspace.open'
      })
    } else {
      stages.push({
        id: `item-${item.number}-made`,
        short: '立项',
        full: '立项承接',
        bot: ownerBot,
        status: rawStatus === 'planned' ? 'pending' : 'done',
        ref: `item:${item.number}`,
        time: formatShortTime(madeEvt?.at ?? item.createdAt, now),
        layer: 'L2',
        note: rawStatus === 'planned' ? '已创建待启动' : '已完成立项登记',
        target: baseTarget,
        preferredMethod: baseMethod
      })
    }

    const midCap = rawStatus === 'done' ? 6 : 5
    const seenShorts = new Set<string>(['立项'])

    for (const up of upstreamFolds.slice(1)) {
      if (stages.length >= midCap) break
      const shortLbl = shortBotLabel(up.botName)
      if (seenShorts.has(shortLbl)) continue
      seenShorts.add(shortLbl)
      stages.push({
        id: `item-${item.number}-up-${up.itemNumber}`,
        short: shortLbl,
        full: `${up.botName} 交接`,
        bot: up.botName,
        status: 'done',
        ref: `item:${up.itemNumber}`,
        time: '已交接',
        layer: 'L2',
        note: `已交接 ${up.botName} 推进`,
        target: buildFoldTarget(up, wsByName),
        preferredMethod: up.chatId ? 'bot.chats.open' : 'workspace.open'
      })
    }

    for (const evt of meaningfulEvents) {
      if (stages.length >= midCap) break
      if (evt.kind === 'status') {
        const to = String(evt.data?.to || '').toLowerCase()
        const note = typeof evt.data?.note === 'string' ? evt.data.note : ''
        const mentionedBot = detectMentionedBot(note, knownBotNames)

        if (to === 'waiting' && mentionedBot && mentionedBot !== ownerBot) {
          const shortLbl = shortBotLabel(mentionedBot)
          if (!seenShorts.has(shortLbl)) {
            seenShorts.add(shortLbl)
            const matchedChat = findHandoffChatForBot(item, ownerBot, mentionedBot, chatsByBot)
            const foldMatch = !matchedChat
              ? doneDownstreamFolds.find((d) => d.botName === mentionedBot && d.chatId)
              : undefined
            const resolvedChatId = matchedChat?.id ?? foldMatch?.chatId ?? null
            const resolvedChatTitle = matchedChat?.title ?? foldMatch?.chatTitle ?? null
            const handoffTarget: JumpTarget = {
              label: resolvedChatTitle
                ? `${mentionedBot} · ${trimSnippet(resolvedChatTitle, 24)}`
                : `${mentionedBot} · item:${item.number}`,
              workspaceId: wsByName.get(mentionedBot)?.id ?? null,
              workspaceName: mentionedBot,
              botName: mentionedBot,
              chatId: resolvedChatId,
              chatTitle: resolvedChatTitle ? trimSnippet(resolvedChatTitle, 48) : null
            }
            stages.push({
              id: `item-${item.number}-${evt.id}`,
              short: shortLbl,
              full: `交接 ${mentionedBot}`,
              bot: mentionedBot,
              status: 'done',
              ref: `item:${item.number}`,
              time: formatShortTime(evt.at, now),
              layer: 'L2',
              note: `已交接 ${mentionedBot} 协办推进`,
              target: handoffTarget,
              preferredMethod: resolvedChatId ? 'bot.chats.open' : 'workspace.open'
            })
          }
        } else if (to === 'needs_you' && rawStatus !== 'needs_you') {
          if (!seenShorts.has('评审')) {
            seenShorts.add('评审')
            stages.push({
              id: `item-${item.number}-${evt.id}`,
              short: '评审',
              full: '方案评审确认',
              bot: '主人 / 助理',
              status: 'done',
              ref: `item:${item.number}`,
              time: formatShortTime(evt.at, now),
              layer: 'L2',
              note: '已完成阶段评审确认',
              target: baseTarget,
              preferredMethod: baseMethod
            })
          }
        }
      }
    }

    for (const down of doneDownstreamFolds) {
      if (stages.length >= midCap) break
      if (down.botName === ownerBot) continue
      const shortLbl = shortBotLabel(down.botName)
      if (seenShorts.has(shortLbl)) continue
      seenShorts.add(shortLbl)
      stages.push({
        id: `item-${item.number}-down-${down.itemNumber}`,
        short: shortLbl,
        full: `${down.botName} 协办完成`,
        bot: down.botName,
        status: 'done',
        ref: `item:${down.itemNumber}`,
        time: '已完结',
        layer: 'L2',
        note: `${down.botName} 协办已完成`,
        target: buildFoldTarget(down, wsByName),
        preferredMethod: down.chatId ? 'bot.chats.open' : 'workspace.open'
      })
    }

    if (hasCompletedReviewDispatch && !seenShorts.has('审查') && stages.length < midCap) {
      seenShorts.add('审查')
      stages.push({
        id: `item-${item.number}-review-dispatch`,
        short: '审查',
        full: '独立只读审查',
        bot: '审查Bot',
        status: 'done',
        ref: `item:${item.number}`,
        time: '已完结',
        layer: 'L2',
        note: '已完成独立只读审查',
        target: {
          label: '审查Bot · 独立审查',
          workspaceId: wsByName.get('审查Bot')?.id ?? null,
          workspaceName: '审查Bot',
          botName: '审查Bot'
        },
        preferredMethod: 'workspace.open'
      })
    }

    if (rawStatus === 'needs_you') {
      activeOwner = ownerBot
      stages.push({
        id: `item-${item.number}-cur`,
        short: '拍板',
        full: '等待主人拍板',
        bot: '主人 / 助理',
        status: 'decision',
        ref: `item:${item.number}`,
        time: formatRelativeTime(item.lastActivityAt ?? item.updatedAt, now),
        layer: 'L2',
        note: '等待主人拍板确认',
        target: baseTarget,
        preferredMethod: baseMethod
      })
      stages.push({
        id: `item-${item.number}-next`,
        short: '闭环',
        full: '拍板后落地闭环',
        bot: '待派发',
        status: 'pending',
        ref: `item:${item.number}`,
        time: '后续',
        layer: 'L2',
        note: '拍板后继续推进直至验收闭环',
        target: baseTarget,
        preferredMethod: baseMethod
      })
    } else if (rawStatus === 'waiting') {
      const waitBot = mentionedWaitBot || ownerBot
      activeOwner = waitBot
      const matchedFoldWait =
        waitBot !== ownerBot && activeDownstreamFold?.botName === waitBot && activeDownstreamFold.chatId
          ? activeDownstreamFold
          : null
      const matchedWaitChat =
        waitBot !== ownerBot
          ? matchedFoldWait
            ? { id: matchedFoldWait.chatId!, title: matchedFoldWait.chatTitle || '' }
            : findHandoffChatForBot(item, ownerBot, waitBot, chatsByBot)
          : null
      const waitTarget: JumpTarget =
        waitBot !== ownerBot
          ? {
              label: matchedWaitChat
                ? `${waitBot} · ${trimSnippet(matchedWaitChat.title || `item:${item.number}`, 24)}`
                : `${waitBot} · 协办推进`,
              workspaceId: wsByName.get(waitBot)?.id ?? null,
              workspaceName: waitBot,
              botName: waitBot,
              chatId: matchedWaitChat?.id ?? null,
              chatTitle: matchedWaitChat?.title ? trimSnippet(matchedWaitChat.title, 48) : null
            }
          : baseTarget

      const waitL1 = resolveEffectiveLiveState(waitBot, waitTarget.chatId, wsByName, liveAgentMap, hasWorktreeTelemetry)
      let waitStatus: StageStatus = 'running'
      let waitLayer: 'L1' | 'L2' = 'L2'

      if (waitL1 === 'permission') {
        waitStatus = 'decision'
        waitLayer = 'L1'
        hasL1Overlay = true
        effectiveStatus = 'decision'
      } else if (waitL1 === 'working') {
        waitStatus = 'running'
        waitLayer = 'L1'
        hasL1Overlay = true
      } else if (waitBot === ownerBot && endedScheduledWait) {
        waitStatus = 'pending'
      }

      primaryTarget = waitTarget
      primaryMethod =
        waitBot === ownerBot ? baseMethod : matchedWaitChat?.id ? 'bot.chats.open' : 'workspace.open'

      const waitShort =
        waitBot !== ownerBot
          ? shortBotLabel(waitBot)
          : scheduledWait
            ? '定时'
            : endedScheduledWait
              ? endedScheduledWait.kind === 'cancelled'
                ? '已取消'
                : '已结束'
              : '等待'
      const waitFull =
        waitBot !== ownerBot
          ? `${waitBot} 协办推进`
          : scheduledWait
            ? scheduledActivity(scheduledWait)
            : endedScheduledWait
              ? endedScheduledWait.kind === 'cancelled'
                ? '定时任务已取消'
                : '定时唤醒已结束'
              : '等待阶段回传'
      const waitStageNote =
        waitBot !== ownerBot
          ? `已交接 ${waitBot} 协办推进`
          : scheduledWait
            ? scheduledActivity(scheduledWait)
            : endedScheduledWait
              ? endedScheduledActivity(endedScheduledWait)
              : '等待协办回传结果'

      const waitTimeLabel =
        waitL1 === 'working'
          ? '运行中'
          : formatRelativeTime(
              (waitBot === ownerBot ? endedScheduledWait?.at : undefined) ?? item.wait?.at ?? item.lastActivityAt,
              now
            )

      const last = stages[stages.length - 1]
      if (
        last &&
        last.id !== `item-${item.number}-made` &&
        (last.short === waitShort || (waitBot !== ownerBot && last.bot === waitBot))
      ) {
        last.short = waitShort
        last.full = waitFull
        last.status = waitStatus
        last.layer = waitLayer
        last.time = waitTimeLabel
        last.note = waitStageNote
        last.target = waitTarget
        last.preferredMethod = primaryMethod
      } else {
        stages.push({
          id: `item-${item.number}-wait`,
          short: waitShort,
          full: waitFull,
          bot: waitBot,
          status: waitStatus,
          ref: waitL1 === 'working' ? 'L1 working' : `item:${item.number}`,
          time: waitTimeLabel,
          layer: waitLayer,
          note: waitStageNote,
          target: waitTarget,
          preferredMethod: primaryMethod
        })
      }

      stages.push({
        id: `item-${item.number}-finish`,
        short: '闭环',
        full: '验收闭环',
        bot: ownerBot,
        status: 'pending',
        ref: `item:${item.number}`,
        time: '后续',
        layer: 'L2',
        note: '回传完成后验收闭环',
        target: baseTarget,
        preferredMethod: baseMethod
      })
    } else if (rawStatus === 'in_progress' || rawStatus === 'planned') {
      const l1State = resolveEffectiveLiveState(ownerBot, item.chat?.id, wsByName, liveAgentMap, hasWorktreeTelemetry)
      let nodeStatus: StageStatus = rawStatus === 'planned' ? 'pending' : 'running'
      let layer: 'L1' | 'L2' = 'L2'
      if (l1State === 'permission') {
        nodeStatus = 'decision'
        layer = 'L1'
        hasL1Overlay = true
        effectiveStatus = 'decision'
      } else if (l1State === 'working') {
        nodeStatus = 'running'
        layer = 'L1'
        hasL1Overlay = true
      }

      const actShort =
        nodeStatus === 'decision'
          ? '授权'
          : rawStatus === 'planned'
            ? '待推'
            : ownerBot !== '个人助理Bot'
              ? shortBotLabel(ownerBot)
              : '进行'
      const actFull =
        nodeStatus === 'decision'
          ? '等待终端权限授权'
          : rawStatus === 'planned'
            ? '已排期等待推进'
            : `${ownerBot} 推进中`
      const actNote =
        nodeStatus === 'decision'
          ? '等待终端权限授权'
          : rawStatus === 'planned'
            ? '已排期等待推进'
            : `${ownerBot} 正在推进`

      const last = stages[stages.length - 1]
      if (last && last.id !== `item-${item.number}-made` && last.short === actShort) {
        last.full = actFull
        last.status = nodeStatus
        last.layer = layer
        last.ref = layer === 'L1' ? `L1 ${l1State}` : `item:${item.number}`
        last.time = layer === 'L1' ? '运行中' : formatRelativeTime(item.lastActivityAt ?? item.updatedAt, now)
        last.note = actNote
        last.target = baseTarget
        last.preferredMethod = primaryMethod
      } else {
        stages.push({
          id: `item-${item.number}-act`,
          short: actShort,
          full: actFull,
          bot: ownerBot,
          status: nodeStatus,
          ref: layer === 'L1' ? `L1 ${l1State}` : `item:${item.number}`,
          time: layer === 'L1' ? '运行中' : formatRelativeTime(item.lastActivityAt ?? item.updatedAt, now),
          layer,
          note: actNote,
          target: baseTarget,
          preferredMethod: primaryMethod
        })
      }
      stages.push({
        id: `item-${item.number}-done`,
        short: '闭环',
        full: '验收闭环',
        bot: ownerBot,
        status: 'pending',
        ref: `item:${item.number}`,
        time: '后续',
        layer: 'L2',
        note: '达标后验收闭环',
        target: baseTarget,
        preferredMethod: baseMethod
      })
    } else {
      if (
        upstreamFolds.length > 0 &&
        ownerBot !== '个人助理Bot' &&
        !seenShorts.has(shortBotLabel(ownerBot)) &&
        stages.length < 6
      ) {
        const ownerShort = shortBotLabel(ownerBot)
        seenShorts.add(ownerShort)
        stages.push({
          id: `item-${item.number}-owner-done`,
          short: ownerShort,
          full: `${ownerBot} 执行完成`,
          bot: ownerBot,
          status: 'done',
          ref: `item:${item.number}`,
          time: formatShortTime(item.closedAt ?? item.lastActivityAt, now),
          layer: 'L2',
          note: `${ownerBot} 已完成处理`,
          target: baseTarget,
          preferredMethod: primaryMethod
        })
      }
      stages.push({
        id: `item-${item.number}-done`,
        short: '闭环',
        full: '已验收完成',
        bot: ownerBot,
        status: 'done',
        ref: `item:${item.number}`,
        time: formatShortTime(item.closedAt ?? item.lastActivityAt, now),
        layer: 'L2',
        note: '任务已验收闭环',
        target: baseTarget,
        preferredMethod: primaryMethod
      })
    }
  } else {
    // Standard 3-stage fallback: 待开始 → 进行/拍板 → 完成 (never fabricates fake stages)
    const l1State = resolveEffectiveLiveState(ownerBot, item.chat?.id, wsByName, liveAgentMap, hasWorktreeTelemetry)
    let midStatus: StageStatus =
      rawStatus === 'done'
        ? 'done'
        : rawStatus === 'needs_you'
          ? 'decision'
          : rawStatus === 'in_progress' || rawStatus === 'waiting'
            ? 'running'
            : 'pending'
    let midLayer: 'L1' | 'L2' = 'L2'

    if (rawStatus !== 'done' && !isCanceledStatus(rawStatus)) {
      if (l1State === 'permission') {
        midStatus = 'decision'
        midLayer = 'L1'
        hasL1Overlay = true
        effectiveStatus = 'decision'
      } else if (l1State === 'working' && (rawStatus === 'in_progress' || rawStatus === 'waiting')) {
        midLayer = 'L1'
        hasL1Overlay = true
      }
    }

    const midShort =
      midStatus === 'decision'
        ? rawStatus === 'needs_you'
          ? '拍板'
          : '授权'
        : rawStatus === 'waiting'
          ? '等待'
          : rawStatus === 'planned'
            ? '待推'
            : '进行'

    stages.push(
      {
        id: `item-${item.number}-s1`,
        short: '立项',
        full: '待开始 / 立项',
        bot: ownerBot,
        status: rawStatus === 'planned' ? 'pending' : 'done',
        ref: `item:${item.number}`,
        time: formatShortTime(item.createdAt, now),
        layer: 'L2',
        note: rawStatus === 'planned' ? '已创建待启动' : '已完成立项登记',
        target: baseTarget,
        preferredMethod: primaryMethod
      },
      {
        id: `item-${item.number}-s2`,
        short: midShort,
        full:
          midStatus === 'decision'
            ? '等待主人拍板/授权'
            : rawStatus === 'waiting'
              ? '等待协办回传'
              : rawStatus === 'done'
                ? '执行与核验'
                : '推进中',
        bot: rawStatus === 'needs_you' ? '主人 / 助理' : ownerBot,
        status: midStatus,
        ref: midLayer === 'L1' ? `L1 ${l1State}` : `item:${item.number}`,
        time: formatRelativeTime(item.lastActivityAt ?? item.updatedAt, now),
        layer: midLayer,
        note:
          midStatus === 'decision'
            ? rawStatus === 'needs_you'
              ? '等待主人拍板确认'
              : '等待终端权限授权'
            : rawStatus === 'waiting'
              ? '等待协办回传结果'
              : rawStatus === 'done'
                ? '已完成执行与核验'
                : `${ownerBot} 正在推进`,
        target: baseTarget,
        preferredMethod: primaryMethod
      },
      {
        id: `item-${item.number}-s3`,
        short: '完成',
        full: '已完成归档',
        bot: ownerBot,
        status: rawStatus === 'done' ? 'done' : 'pending',
        ref: `item:${item.number}`,
        time: rawStatus === 'done' ? formatShortTime(item.closedAt ?? item.lastActivityAt, now) : '后续',
        layer: 'L2',
        note: rawStatus === 'done' ? '任务已验收闭环' : '达标后验收闭环',
        target: baseTarget,
        preferredMethod: baseMethod
      }
    )
  }

  return {
    stages: compactStageTargets(stages, primaryTarget),
    hasL1Overlay,
    effectiveStatus,
    ownerLabel: activeOwner,
    sourceOwner: ownerBot,
    primaryTarget,
    primaryMethod
  }
}

function normalizeWorkspacePath(path: string | null | undefined): string {
  return (path || '').replace(/\/+$/, '')
}

function matchProjectWorkspace(
  conv: SelectedProjectConversation,
  workspaces: readonly HostWorkspaceRecord[]
): HostWorkspaceRecord | null {
  const wantPath = normalizeWorkspacePath(conv.worktreePath)
  if (wantPath) {
    const byPath = workspaces.find(
      (ws) => ws.kind === 'worktree' && normalizeWorkspacePath(ws.path) === wantPath
    )
    if (byPath) return byPath
  }
  if (conv.worktreeId) {
    const byId = workspaces.find((ws) => ws.id === conv.worktreeId)
    if (byId) return byId
  }
  return null
}

function isChatArchived(
  archive: ChatArchiveEntry | undefined,
  activityAt: number,
  liveState: string | undefined
): boolean {
  // Live status can arrive before the conversation's timestamp advances.
  if (!archive || liveState === 'working' || liveState === 'permission') return false
  return activityAt <= archive.lastActivityAtAtArchive
}

type ConversationTelemetryInput = {
  idPrefix: string
  actorLabel: string
  refAsk: string
  refFollow: string
  activityAt: number
  isArchived: boolean
  archivedAt: number | undefined
  liveState: string
  hasReply: boolean
  unread: boolean
  toolName: string | null
  interrupted: boolean
  preferredMethod: 'bot.chats.open' | 'terminal.focus'
  now: number
}

function deriveConversationTelemetry(input: ConversationTelemetryInput): {
  status: TaskStatus
  replyState: TaskReplyState
  replyLabel: string
  unreadReply: boolean
  currentStageLabel: string
  activitySummary: string
  responseNeed: TaskResponseNeed
  responseLabel: string
  stages: TaskStage[]
} {
  const {
    idPrefix,
    actorLabel,
    refAsk,
    refFollow,
    activityAt,
    isArchived,
    archivedAt,
    liveState,
    hasReply,
    unread,
    toolName,
    interrupted,
    preferredMethod,
    now
  } = input

  const isPermission = !isArchived && liveState === 'permission'
  const isWorking = !isArchived && !isPermission && liveState === 'working'
  const isUnread = !isArchived && !isWorking && !isPermission && unread && hasReply

  let status: TaskStatus
  let replyState: TaskReplyState
  let replyLabel: string
  let unreadReply = false
  let currentStageLabel: string
  let activitySummary: string
  let responseNeed: TaskResponseNeed
  let responseLabel: string
  let midShort: string
  let midFull: string
  let midStatus: StageStatus
  let midNote: string
  let endShort: string
  let endFull: string
  let endStatus: StageStatus
  let endNote: string

  if (isArchived) {
    status = 'done'
    replyState = 'completed'
    replyLabel = '已结束'
    currentStageLabel = '3/3 已归档'
    activitySummary = '对话已归档（新消息自动恢复）'
    responseNeed = 'none'
    responseLabel = '无需响应 · 已归档结束'
    midShort = hasReply ? '已回复' : '跟进'
    midFull = hasReply ? 'AI 已完成回复' : '已完成沟通跟进'
    midStatus = 'done'
    midNote = '本轮沟通已完成'
    endShort = '已结束'
    endFull = '已手动标为结束'
    endStatus = 'done'
    endNote = '已本地归档结束'
  } else if (isPermission) {
    status = 'decision'
    replyState = 'needs_human'
    replyLabel = '待你授权'
    currentStageLabel = '2/3 待授权'
    activitySummary = '请求执行权限，等待你确认'
    responseNeed = 'required'
    responseLabel = '需要你响应 · 待授予权限'
    midShort = '待授权'
    midFull = '等待权限确认'
    midStatus = 'decision'
    midNote = '等待主人确认操作权限'
    endShort = '结束'
    endFull = '待手动标为结束'
    endStatus = 'pending'
    endNote = '确认完成后可归档'
  } else if (isWorking) {
    status = 'running'
    replyState = 'ai_working'
    replyLabel = 'AI 回复中…'
    currentStageLabel = '2/3 AI 作答'
    activitySummary = `${describeToolActivity(toolName, '')} · 无需响应`
    responseNeed = 'none'
    responseLabel = '无需响应 · 等待 AI 完成回复'
    midShort = '回复中'
    midFull = 'AI 正在处理并生成回复'
    midStatus = 'running'
    midNote = activitySummary
    endShort = '结束'
    endFull = '待手动标为结束'
    endStatus = 'pending'
    endNote = '回复完成后可归档'
  } else if (hasReply && !interrupted) {
    status = 'running'
    if (isUnread) {
      replyState = 'replied_unread'
      replyLabel = 'AI 已回复 · 未读'
      unreadReply = true
      currentStageLabel = '2/3 待查看'
      activitySummary = '有未读新回复，点击直接查看'
      responseNeed = 'check_reply'
      responseLabel = '建议去查看 · AI 已给出新回复'
    } else {
      replyState = 'replied'
      replyLabel = 'AI 已回复'
      currentStageLabel = '2/3 待收尾'
      activitySummary = '已回答完毕 · 无需响应'
      responseNeed = 'optional'
      responseLabel = '暂无需响应 · 已回复（阅后可归档）'
    }
    midShort = '已回复'
    midFull = 'AI 已输出本轮回复'
    midStatus = 'done'
    midNote = isUnread ? '有未读新回复待查看' : 'AI 已完成回答'
    endShort = '待收尾'
    endFull = '待查看或标为结束'
    endStatus = 'running'
    endNote = '阅后可继续追问或标为已结束'
  } else {
    status = 'running'
    replyState = interrupted ? 'interrupted' : 'waiting_ai'
    unreadReply = isUnread
    replyLabel = interrupted ? (isUnread ? '回复已中断 · 未读' : '回复已中断') : '待 AI 回复'
    currentStageLabel = interrupted ? '2/3 已中断' : '2/3 待回复'
    activitySummary = interrupted ? '生成已中断，点击打开可重试' : '提问已发出，等待 AI 回复'
    responseNeed = interrupted ? 'optional' : 'none'
    responseLabel = interrupted
      ? '可前往重试 · 回复生成已中断'
      : '无需响应 · 等待 AI 回复'
    midShort = interrupted ? '已中断' : '待回复'
    midFull = interrupted ? '回复生成已中断' : '等待 AI 回复'
    midStatus = 'running'
    midNote = activitySummary
    endShort = '结束'
    endFull = '待手动标为结束'
    endStatus = 'pending'
    endNote = '问题解决后可标为已结束'
  }

  const stages: TaskStage[] = [
    {
      id: `${idPrefix}-ask`,
      short: '提问',
      full: '发起会话提问',
      bot: '主人',
      status: 'done',
      ref: refAsk,
      time: formatShortTime(activityAt, now),
      layer: 'L2',
      note: '主人已发起会话提问',
      preferredMethod
    },
    {
      id: `${idPrefix}-follow`,
      short: midShort,
      full: midFull,
      bot: actorLabel,
      status: midStatus,
      ref: refFollow,
      time: isWorking ? '进行中' : formatRelativeTime(activityAt, now),
      layer: 'L2',
      note: midNote,
      preferredMethod
    },
    {
      id: `${idPrefix}-end`,
      short: endShort,
      full: endFull,
      bot: '主人',
      status: endStatus,
      ref: isArchived ? '已归档' : '可归档',
      time: isArchived ? formatShortTime(archivedAt, now) : '后续',
      layer: 'L2',
      note: endNote,
      preferredMethod
    }
  ]

  return {
    status,
    replyState,
    replyLabel,
    unreadReply,
    currentStageLabel,
    activitySummary,
    responseNeed,
    responseLabel,
    stages
  }
}

function buildProjectConversationTask(
  conv: SelectedProjectConversation,
  l1: HostWorkspaceRecord | null,
  isArchived: boolean,
  archivedAt: number | undefined,
  now: number
): TaskFlowItem {
  const title = trimSnippet(conv.title, 68) || conv.displayName || conv.project
  const telemetry = deriveConversationTelemetry({
    idPrefix: `project-${conv.sessionKey}`,
    actorLabel: conv.project,
    refAsk: '项目对话',
    refFollow: conv.displayName || conv.project,
    activityAt: conv.activityAt,
    isArchived,
    archivedAt,
    liveState: conv.liveState,
    hasReply: conv.hasReply,
    unread: conv.unread,
    toolName: conv.toolName,
    interrupted: conv.interrupted,
    preferredMethod: 'terminal.focus',
    now
  })
  const cleanDisplayName = (conv.displayName || '').trim()
  const sameAsProject =
    !cleanDisplayName ||
    cleanDisplayName === conv.project ||
    cleanDisplayName.toLowerCase() === conv.project.toLowerCase() ||
    cleanDisplayName.toLowerCase() === (conv.repo || '').trim().toLowerCase()
  const scopeSubLabel = sameAsProject
    ? '项目对话'
    : `项目对话 · ${trimSnippet(cleanDisplayName, 20)}`

  const target: JumpTarget = {
    label: `${conv.displayName || conv.project} · ${trimSnippet(title, 24)}`,
    workspaceId: l1?.id ?? null,
    workspaceName: l1?.name ?? conv.displayName,
    chatId: conv.sessionKey,
    chatTitle: trimSnippet(title, 48),
    terminalId: conv.terminalHandle,
    worktreeId: conv.worktreeId,
    sessionId: conv.orcaSessionId || conv.sessionKey
  }
  return {
    id: `task-project-${conv.sessionKey}`,
    title,
    project: conv.project,
    categoryKind: 'project',
    categoryLabel: `项目 · ${conv.project}`,
    scopeSubLabel,
    replyState: telemetry.replyState,
    replyLabel: telemetry.replyLabel,
    unreadReply: telemetry.unreadReply,
    currentStageLabel: telemetry.currentStageLabel,
    activitySummary: telemetry.activitySummary,
    responseNeed: telemetry.responseNeed,
    responseLabel: telemetry.responseLabel,
    status: telemetry.status,
    owner: conv.ownerLabel,
    sourceType: 'chat',
    chatKind: 'project',
    chatId: conv.sessionKey,
    chatLastActivityAt: conv.activityAt,
    chatArchived: isArchived,
    target,
    apiMethod: 'terminal.focus',
    layer: 'L2',
    hasL1Overlay: Boolean(l1),
    updated: formatRelativeTime(conv.activityAt, now),
    updatedAt: conv.activityAt,
    branch: conv.displayName || conv.repo,
    stages: telemetry.stages
  }
}

function projectRadarChatsForWorkspace(
  ws: HostWorkspaceRecord,
  conversations: readonly SelectedProjectConversation[],
  now: number
): RadarChat[] {
  const wantPath = normalizeWorkspacePath(ws.path)
  const matched = conversations.filter((conv) => {
    if (wantPath && normalizeWorkspacePath(conv.worktreePath) === wantPath) return true
    return conv.worktreeId === ws.id
  })
  return matched.slice(0, MAX_PROJECT_CHATS_PER_TREE).map((conv) => {
    const title = trimSnippet(conv.title, 48) || conv.displayName || conv.sessionKey.slice(0, 8)
    const isUnread = Boolean(conv.unread && conv.hasReply)
    const state =
      conv.liveState === 'permission'
        ? '待授权'
        : conv.liveState === 'working'
          ? 'AI 回复中'
          : conv.interrupted
            ? isUnread ? '回复已中断 · 未读' : '回复已中断'
            : isUnread
              ? '已回复 · 未读'
              : conv.hasReply
                ? '已回复'
                : '待回复'
    return {
      id: conv.sessionKey,
      title,
      state,
      unread: isUnread,
      home: false,
      time: formatRelativeTime(conv.activityAt, now),
      lastActivityAt: conv.activityAt,
      openMode: 'project' as const,
      target: {
        label: `${ws.name} · ${trimSnippet(title, 24)}`,
        workspaceId: ws.id,
        workspaceName: ws.name,
        chatId: conv.sessionKey,
        chatTitle: title,
        terminalId: conv.terminalHandle,
        worktreeId: conv.worktreeId,
        sessionId: conv.orcaSessionId || conv.sessionKey
      }
    }
  })
}

function buildAutomationsList(automations: readonly HostAutomationRecord[], now: number): AutomationItem[] {
  return automations.map((a) => {
    const parts: string[] = []
    if (a.schedule) parts.push(a.schedule)
    if (!a.enabled) {
      parts.push('已暂停')
    } else if (a.nextRunAt) {
      const d = new Date(a.nextRunAt)
      parts.push(
        `下次 ${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
      )
    } else if (a.lastRunAt) {
      parts.push(`上次 ${formatRelativeTime(a.lastRunAt, now)}`)
    } else {
      parts.push('事件/手动触发')
    }
    return {
      id: a.id,
      name: a.name,
      enabled: a.enabled,
      schedule: parts.join(' · '),
      agent: a.agent
    }
  })
}

function normWorkspaceId(value: string | null | undefined): string {
  return (value || '').trim().replace(/^id:/i, '')
}

function normFocusSessionId(value: string | null | undefined): string {
  return (value || '').trim().replace(/^(?:chat:|orca_session_id:|agent-session:)+/i, '')
}

function toneForTask(task: TaskFlowItem): CurrentOpenTone {
  const rs = task.replyState
  if (rs === 'needs_human' || rs === 'interrupted') return 'decision'
  if (rs === 'replied_unread') return 'unread'
  if (rs === 'ai_working') return 'working'
  if (rs === 'replied') return 'replied'
  if (rs === 'completed' || task.status === 'done') return 'done'
  return 'waiting'
}

export function resolveCurrentOpenStatus(params: {
  mode: PanelMode
  tasks: readonly TaskFlowItem[]
  workspaces: readonly HostWorkspaceRecord[]
  cliBotNames: Set<string>
  chatsByBot: Readonly<Record<string, readonly CliBotChat[]>>
  cliItems: readonly CliBotItem[]
  activeContext: ActiveContextRecord
  activeFocus?: ActiveViewFocus | null
  lastOpenedHint?: LastOpenedHint | null
  aliasRules?: readonly ProjectAliasRule[]
}): CurrentOpenStatus | null {
  const {
    mode,
    tasks,
    workspaces,
    cliBotNames,
    chatsByBot,
    cliItems,
    activeContext,
    activeFocus,
    lastOpenedHint,
    aliasRules = []
  } = params

  const wsId = normWorkspaceId(activeFocus?.workspaceId) || normWorkspaceId(activeContext?.workspaceId) || null
  const matchedWs =
    (wsId ? workspaces.find((w) => normWorkspaceId(w.id) === wsId) : undefined) ||
    (activeContext?.displayName ? workspaces.find((w) => w.name === activeContext.displayName) : undefined) ||
    null

  const sessionId = normFocusSessionId(activeFocus?.activeSessionId)
  const terminalId =
    (activeFocus?.activeTerminalId || '').trim() ||
    (activeContext?.terminals?.length === 1 ? activeContext.terminals[0].id : '')

  if (!wsId && !matchedWs && !activeContext?.displayName && !sessionId && !terminalId) {
    return null
  }

  const homeChatIds = new Set<string>()
  for (const list of Object.values(chatsByBot)) {
    if (!Array.isArray(list)) continue
    for (const ch of list) {
      if (ch && ch.home === true) {
        const nid = normFocusSessionId(ch.id)
        if (nid) homeChatIds.add(nid)
      }
    }
  }
  for (const item of cliItems) {
    if (item?.chat?.kind === 'home') {
      const nid = normFocusSessionId(item.chat.id)
      if (nid) homeChatIds.add(nid)
    }
  }

  const tabTitle = (activeFocus?.activeTabTitle || '').trim()
  const tabType = (activeFocus?.activeTabType || '').trim()
  const isHomeTab = Boolean(
    (sessionId && homeChatIds.has(sessionId)) || /^home(\s+chat)?$/i.test(tabTitle)
  )

  if (mode === 'full' && (sessionId || terminalId)) {
    type Candidate = {
      task: TaskFlowItem
      matchKind: 'primary' | 'stage'
      stageSubLabel: string | null
      hintMatched: boolean
    }
    const hintTaskId = (lastOpenedHint?.taskId || '').trim()
    const hintSessionId = normFocusSessionId(lastOpenedHint?.sessionId)
    const hintWorkspaceId = normWorkspaceId(lastOpenedHint?.workspaceId)
    const candidates: Candidate[] = []

    for (const task of tasks) {
      let matchKind: 'primary' | 'stage' | null = null
      let stageSubLabel: string | null = null

      if (sessionId) {
        const primaryIds = [
          normFocusSessionId(task.chatId),
          normFocusSessionId(task.target?.chatId),
          normFocusSessionId(task.target?.sessionId),
          normFocusSessionId(task.target?.terminalId)
        ].filter(Boolean)
        if (primaryIds.includes(sessionId)) {
          matchKind = 'primary'
        }
      }
      if (!matchKind && terminalId) {
        const taskTerm = (task.target?.terminalId || '').trim()
        const derivedTerm = task.chatId ? `orca_session_id:${task.chatId}` : ''
        if ((taskTerm && taskTerm === terminalId) || (derivedTerm && derivedTerm === terminalId)) {
          matchKind = 'primary'
        }
      }
      if (!matchKind && task.sourceType === 'orca' && sessionId) {
        const stageHit = (task.stages || []).find((s) => normFocusSessionId(s.target?.chatId) === sessionId)
        if (stageHit) {
          matchKind = 'stage'
          stageSubLabel = stageHit.bot ? `${stageHit.bot} · ${stageHit.short}` : stageHit.short
        } else {
          const handoffHit = (task.handoffChain || []).find((h) => normFocusSessionId(h.chatId) === sessionId)
          if (handoffHit) {
            matchKind = 'stage'
            stageSubLabel = `${handoffHit.botName} #${handoffHit.itemNumber}`
          }
        }
      }

      if (!matchKind) continue

      const hintMatched = Boolean(
        hintTaskId &&
          hintTaskId === task.id &&
          (hintSessionId ? hintSessionId === sessionId : Boolean(hintWorkspaceId && wsId && hintWorkspaceId === wsId))
      )

      if (isHomeTab && task.status === 'done') {
        if (!(hintTaskId === task.id && hintSessionId && hintSessionId === sessionId)) {
          continue
        }
      }

      candidates.push({ task, matchKind, stageSubLabel, hintMatched })
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => {
        if (a.hintMatched !== b.hintMatched) return a.hintMatched ? -1 : 1
        const aOpen = a.task.status !== 'done'
        const bOpen = b.task.status !== 'done'
        if (aOpen !== bOpen) return aOpen ? -1 : 1
        if (a.matchKind !== b.matchKind) return a.matchKind === 'primary' ? -1 : 1
        const rankDiff = (queueRank[a.task.replyState] ?? 9) - (queueRank[b.task.replyState] ?? 9)
        if (rankDiff !== 0) return rankDiff
        return b.task.updatedAt - a.task.updatedAt
      })

      const winner = candidates[0]
      const t = winner.task
      const openCount = candidates.filter((c) => c.task.status !== 'done').length
      const scopeLabel =
        typeof t.itemNumber === 'number'
          ? t.categoryKind === 'project'
            ? `${t.project} #${t.itemNumber}`
            : `#${t.itemNumber}`
          : t.categoryKind === 'project'
            ? t.project
            : t.scopeSubLabel || t.categoryLabel

      const resolvedSubLabel = winner.stageSubLabel
        ? winner.stageSubLabel
        : openCount > 1
          ? `共 ${openCount} 项关联`
          : null

      const out: CurrentOpenStatus = {
        kind: 'task',
        taskId: t.id,
        title: t.title,
        scopeLabel,
        subLabel: resolvedSubLabel,
        stateLabel: t.replyLabel,
        tone: toneForTask(t),
        workspaceId: wsId || t.target.workspaceId || null,
        sessionId: sessionId || normFocusSessionId(t.chatId || t.target.sessionId || t.target.chatId) || null
      }
      if (typeof t.itemNumber === 'number') {
        out.itemNumber = t.itemNumber
      }
      return out
    }
  }

  if (mode === 'full' && !sessionId && !terminalId && !isHomeTab && (!tabType || tabType === 'agent-session') && (wsId || matchedWs)) {
    const effectiveWsId = wsId || normWorkspaceId(matchedWs?.id) || ''
    const effectiveWsName = (matchedWs?.name || activeContext?.displayName || '').trim()
    const isMatchedBotWs = Boolean(matchedWs && isBotWorkspace(matchedWs, cliBotNames))

    const matchTaskToWorkspace = (
      task: TaskFlowItem
    ): { matched: boolean; stageSubLabel: string | null } => {
      const targetWsId = normWorkspaceId(task.target?.workspaceId)
      const targetWtId = normWorkspaceId(task.target?.worktreeId)
      const primaryMatch =
        Boolean(effectiveWsId && (targetWsId === effectiveWsId || targetWtId === effectiveWsId)) ||
        Boolean(
          effectiveWsName &&
            (task.target?.workspaceName === effectiveWsName ||
              (isMatchedBotWs && matchedWs && task.target?.botName === matchedWs.name))
        )
      if (primaryMatch) return { matched: true, stageSubLabel: null }

      if (task.sourceType === 'orca') {
        const stageHit = (task.stages || []).find(
          (st) =>
            Boolean(effectiveWsId && normWorkspaceId(st.target?.workspaceId) === effectiveWsId) ||
            Boolean(isMatchedBotWs && matchedWs && st.target?.botName === matchedWs.name)
        )
        if (stageHit) {
          return {
            matched: true,
            stageSubLabel: stageHit.bot ? `${stageHit.bot} · ${stageHit.short}` : stageHit.short
          }
        }
      }
      return { matched: false, stageSubLabel: null }
    }

    const buildWsTaskStatus = (t: TaskFlowItem, stageSubLabel: string | null): CurrentOpenStatus => {
      const taskScopeLabel =
        typeof t.itemNumber === 'number'
          ? t.categoryKind === 'project'
            ? `${t.project} #${t.itemNumber}`
            : `#${t.itemNumber}`
          : t.categoryKind === 'project'
            ? t.project
            : t.scopeSubLabel || t.categoryLabel
      const out: CurrentOpenStatus = {
        kind: 'task',
        taskId: t.id,
        title: t.title,
        scopeLabel: taskScopeLabel,
        subLabel: stageSubLabel,
        stateLabel: t.replyLabel,
        tone: toneForTask(t),
        workspaceId: wsId || t.target.workspaceId || null,
        sessionId: normFocusSessionId(t.chatId || t.target.sessionId || t.target.chatId) || null
      }
      if (typeof t.itemNumber === 'number') {
        out.itemNumber = t.itemNumber
      }
      return out
    }

    const hintTaskId = (lastOpenedHint?.taskId || '').trim()
    if (hintTaskId) {
      const hintedTask = tasks.find((t) => t.id === hintTaskId)
      if (hintedTask) {
        const match = matchTaskToWorkspace(hintedTask)
        if (match.matched) {
          return buildWsTaskStatus(hintedTask, match.stageSubLabel)
        }
      }
    }

    if (matchedWs && matchedWs.kind === 'worktree') {
      const wtProjectTasks = tasks.filter(
        (t) => t.status !== 'done' && t.chatKind === 'project' && matchTaskToWorkspace(t).matched
      )
      if (wtProjectTasks.length === 1) {
        return buildWsTaskStatus(wtProjectTasks[0], null)
      }
    }
  }

  const scopeLabel =
    matchedWs && isBotWorkspace(matchedWs, cliBotNames)
      ? matchedWs.name
      : matchedWs && matchedWs.kind === 'worktree'
        ? projectLabelFromRepo(matchedWs.project || matchedWs.name, aliasRules) || matchedWs.name
        : matchedWs
          ? matchedWs.name
          : activeFocus?.workspaceName || activeContext?.displayName || '当前窗口'

  const baseWsTitle =
    matchedWs?.name || activeFocus?.workspaceName || activeContext?.displayName || '当前窗口'
  const wsBranch = cleanBranch(activeFocus?.branch || matchedWs?.branch || activeContext?.branch)
  const wsTitleWithBranch = wsBranch && wsBranch !== baseWsTitle ? `${baseWsTitle} (${wsBranch})` : baseWsTitle

  if (mode === 'l1') {
    return {
      kind: 'context',
      taskId: null,
      title: wsTitleWithBranch,
      scopeLabel,
      subLabel: null,
      stateLabel: 'L1 工作区',
      tone: 'context',
      workspaceId: wsId || matchedWs?.id || null,
      sessionId: sessionId || null
    }
  }

  if (isHomeTab) {
    return {
      kind: 'context',
      taskId: null,
      title: '主对话 (Home)',
      scopeLabel,
      subLabel: null,
      stateLabel: '未绑任务',
      tone: 'context',
      workspaceId: wsId || matchedWs?.id || null,
      sessionId: sessionId || null
    }
  }

  if (tabType && tabType !== 'agent-session') {
    return {
      kind: 'context',
      taskId: null,
      title: tabTitle || baseWsTitle,
      scopeLabel,
      subLabel: null,
      stateLabel: tabType === 'terminal' ? '终端页' : tabType === 'browser' ? '浏览器' : '非任务页',
      tone: 'context',
      workspaceId: wsId || matchedWs?.id || null,
      sessionId: sessionId || null
    }
  }

  if (tabType === 'agent-session') {
    return {
      kind: 'context',
      taskId: null,
      title: tabTitle || '未追踪对话',
      scopeLabel,
      subLabel: null,
      stateLabel: '未入列表',
      tone: 'context',
      workspaceId: wsId || matchedWs?.id || null,
      sessionId: sessionId || null
    }
  }

  return {
    kind: 'context',
    taskId: null,
    title: wsTitleWithBranch,
    scopeLabel,
    subLabel: null,
    stateLabel: '工作区',
    tone: 'context',
    workspaceId: wsId || matchedWs?.id || null,
    sessionId: sessionId || null
  }
}

export function buildMissionControlSnapshot(inputs: SnapshotInputs): MissionControlSnapshot {
  const {
    now,
    workspaces,
    projects,
    automations,
    activeContext,
    activeFocus = null,
    lastOpenedHint = null,
    l2Cli,
    obsidian,
    preferences,
    chatArchives = {},
    lastL2SuccessAt
  } = inputs

  const cliAvailable = Boolean(preferences.l2Enabled && l2Cli && l2Cli.ok)
  // v0.2.5: Obsidian note todos are no longer read or counted. The settings field stays for old configs.
  const obsidianAvailable = false
  const l2Available = cliAvailable

  let degradedReason: string | null = null
  if (!preferences.l2Enabled) {
    degradedReason = '已在设置中关闭 L2 只读聚合，当前仅展示 L1 实时态'
  } else if (!cliAvailable) {
    degradedReason = l2Cli?.error || '仅 L1 原生实时态（无 L2 流程连线）'
  }

  const cliBots: CliBotSummary[] = cliAvailable && l2Cli ? l2Cli.bots : []
  const cliItems: CliBotItem[] = cliAvailable && l2Cli ? l2Cli.items : []
  const chatsByBot: Record<string, CliBotChat[]> = cliAvailable && l2Cli ? l2Cli.chatsByBot : {}
  const cliBotNames = new Set(cliBots.map((b) => b.name))
  const dynamicBotNameList = Array.from(new Set([...cliBotNames, ...KNOWN_BOT_NAMES]))

  const aliasRules = parseProjectAliasRules(preferences.projectAliasRules)
  const extraProjectSet = new Set<string>()
  const builtInProjects = new Set(['Bots', '项目', 'Orca 插件', ...aliasRules.map((r) => r.label)])
  for (const p of projects || []) {
    if (p && p.kind === 'git' && !p.hidden && p.name) {
      const label = projectLabelFromRepo(p.name, aliasRules)
      if (label.length >= 2 && !builtInProjects.has(label)) {
        extraProjectSet.add(label)
      }
    }
  }
  for (const wt of l2Cli?.projectWorktrees || []) {
    if (wt && !wt.isArchived && !wt.bot && wt.workspaceKind === 'git' && wt.repo && wt.repo !== 'Bots') {
      const label = projectLabelFromRepo(wt.repo, aliasRules)
      if (label.length >= 2 && !builtInProjects.has(label)) {
        extraProjectSet.add(label)
      }
    }
  }
  const extraProjectNames = Array.from(extraProjectSet)

  const hasWorktreeTelemetry = Boolean(
    cliAvailable && Array.isArray(l2Cli?.projectWorktrees) && l2Cli.projectWorktrees.length > 0
  )

  const liveAgentMap: Map<string, LiveAgentRuntimeInfo> = cliAvailable
    ? buildLiveAgentRuntimeMap(l2Cli?.projectWorktrees)
    : new Map()
  const activeChildWorkerByChat: Map<string, ActiveChildWorkerInfo> = cliAvailable
    ? buildActiveChildWorkerByChatMap(l2Cli?.projectWorktrees)
    : new Map()

  const chatById = new Map<string, CliBotChat>()
  for (const list of Object.values(chatsByBot)) {
    if (!Array.isArray(list)) continue
    for (const ch of list) {
      if (ch && ch.id) chatById.set(ch.id, ch)
    }
  }

  const wsByName = new Map<string, HostWorkspaceRecord>()
  for (const ws of workspaces) {
    wsByName.set(ws.name, ws)
  }

  const assistantWs = wsByName.get('个人助理Bot')
  const assistantTarget: JumpTarget = {
    label: '个人助理Bot',
    workspaceId: assistantWs?.id ?? null,
    workspaceName: assistantWs?.name ?? '个人助理Bot',
    botName: '个人助理Bot'
  }

  // 1. Build Unified Tasks Array (Single Source of Truth — NEVER fabricated in L1-only mode)
  const tasks: TaskFlowItem[] = []
  const sortAt = (task: TaskFlowItem) =>
    task.chatArchived && task.chatId ? chatArchives[task.chatId].archivedAt : task.updatedAt
  const compareRecency = (a: TaskFlowItem, b: TaskFlowItem) => sortAt(b) - sortAt(a) || b.updatedAt - a.updatedAt
  let retainedProjectConversations: SelectedProjectConversation[] = []
  if (cliAvailable) {
    // Merge cross-bot handoff duplicates BEFORE capping recentDone / total cards
    const candidateItems = cliItems.filter((it) => !isCanceledStatus(it.status))
    const mergedGroups = mergeHandoffItems(candidateItems, dynamicBotNameList)
    const openGroups = mergedGroups
      .filter((g) => String(g.primaryItem.status).toLowerCase() !== 'done')
      .sort((a, b) => b.effectiveUpdatedAt - a.effectiveUpdatedAt)
    const recentDoneGroups = mergedGroups
      .filter((g) => String(g.primaryItem.status).toLowerCase() === 'done')
      .sort((a, b) => b.effectiveUpdatedAt - a.effectiveUpdatedAt)
      .slice(0, 6)

    // Live authorization and unread state can depend on a handoff's final
    // target, so derive each open item's state before selecting visible items.
    const itemTasks: TaskFlowItem[] = []
    for (const group of [...openGroups, ...recentDoneGroups]) {
      const item = group.primaryItem
      const derived = deriveStagesFromItem(item, wsByName, now, dynamicBotNameList, chatsByBot, {
        foldedItems: group.foldedItems,
        liveAgentMap,
        hasWorktreeTelemetry
      })
      let primaryTarget = derived.primaryTarget
      let primaryMethod = derived.primaryMethod
      let stages = derived.stages

      // If this root card is currently `waiting` on an active multi-root shared child with a concrete chatId,
      // reuse that child's exact `bot.chats.open` target while preserving this parent card's own title/status/owner.
      if (
        String(item.status || '').toLowerCase() === 'waiting' &&
        group.sharedActiveChild?.chat?.id
      ) {
        const sharedBot = getItemOwnerBot(group.sharedActiveChild)
        const sharedTarget = buildItemTarget(group.sharedActiveChild, sharedBot, wsByName)
        primaryTarget = sharedTarget
        primaryMethod = 'bot.chats.open'
        stages = compactStageTargets(
          stages.map((st) => {
            if (st.status === 'running' || st.status === 'decision') {
              return {
                ...st,
                target: sharedTarget,
                preferredMethod: 'bot.chats.open' as const
              }
            }
            return st
          }),
          primaryTarget
        )
      }

      const matchedProject = matchKnownProject(
        item.title,
        [item.chat?.title || '', item.description || ''],
        extraProjectNames,
        aliasRules
      )
      const categoryKind: TaskCategoryKind = matchedProject ? 'project' : 'general'
      const project = matchedProject || '通用任务'
      const categoryLabel = matchedProject ? `项目 · ${matchedProject}` : '通用任务'
      const scopeSubLabel = `#${item.number} · ${derived.ownerLabel}`

      const rawStatus = String(item.status || 'planned').toLowerCase()
      const activeStageIdx = stages.findIndex((s) => s.status === 'decision' || s.status === 'running')
      const stepNum =
        derived.effectiveStatus === 'done'
          ? stages.length
          : activeStageIdx >= 0
            ? activeStageIdx + 1
            : stages.length
      const linkedChatId = primaryTarget.chatId || item.chat?.id || ''
      const linkedChat = linkedChatId ? chatById.get(linkedChatId) : undefined
      const linkedChatHasSaid = Boolean((linkedChat?.lastSaid || '').trim())
      const liveInfo = linkedChatId ? liveAgentMap.get(linkedChatId) : undefined
      const activeDispatch = findActiveDispatchLink(item)
      const activeChildWorker = linkedChatId ? activeChildWorkerByChat.get(linkedChatId) : undefined
      const effectiveOwnerL1 = resolveEffectiveLiveState(
        derived.ownerLabel,
        linkedChatId,
        wsByName,
        liveAgentMap,
        hasWorktreeTelemetry
      )
      const ownerL1Working = effectiveOwnerL1 === 'working'
      // Live chat state belongs to the whole Bot chat, not to every item that
      // happens to point at it (e.g. a shared project group chat linked by several
      // items, or a planned item reusing the direct chat that handled another
      // task). Only an item whose own status is in_progress may inherit the
      // working/interrupted/unread overlay from its bound chat.
      const itemInProgress = rawStatus === 'in_progress'

      let replyState: TaskReplyState
      let replyLabel: string
      let unreadReply = false
      let currentStageLabel: string
      let activitySummary: string
      let responseNeed: TaskResponseNeed
      let responseLabel: string

      if (derived.effectiveStatus === 'done') {
        replyState = 'completed'
        replyLabel = '已完成'
        currentStageLabel = `${stages.length}/${stages.length} 已闭环`
        activitySummary = '任务已验收闭环 · 无需响应'
        responseNeed = 'none'
        responseLabel = '无需响应 · 任务已完结'
      } else if (derived.effectiveStatus === 'decision') {
        replyState = 'needs_human'
        replyLabel = rawStatus === 'needs_you' ? '待你拍板' : '待你授权'
        currentStageLabel =
          rawStatus === 'needs_you'
            ? `${stepNum}/${stages.length} 等待拍板`
            : `${stepNum}/${stages.length} 等待授权`
        activitySummary =
          rawStatus === 'needs_you'
            ? '已提交方案，等待你拍板决策'
            : '请求执行权限，等待你确认'
        responseNeed = 'required'
        responseLabel = rawStatus === 'needs_you' ? '需要你响应 · 待拍板决策' : '需要你响应 · 待授予权限'
      } else {
        if (
          itemInProgress &&
          (liveInfo?.liveState === 'working' || ownerL1Working || activeDispatch || activeChildWorker)
        ) {
          replyState = 'ai_working'
          replyLabel = 'AI 执行中…'
          currentStageLabel = `${stepNum}/${stages.length} 执行中`
          activitySummary = activeChildWorker
            ? `${describeToolActivity(activeChildWorker.toolName, '')} · 无需响应`
            : activeDispatch
              ? `${activeDispatch.agent || 'Worker'} 执行中${activeDispatch.title ? ` · ${trimSnippet(activeDispatch.title, 24)}` : ''}`
              : `${describeToolActivity(liveInfo?.toolName, '')} · 无需响应`
          responseNeed = 'none'
          responseLabel = `无需响应 · ${derived.ownerLabel} 正在后台执行`
        } else if (liveInfo?.interrupted && itemInProgress) {
          replyState = 'interrupted'
          unreadReply = liveInfo.unread && (liveInfo.hasReply || linkedChatHasSaid)
          replyLabel = unreadReply ? '执行已中断 · 未读' : '执行已中断'
          currentStageLabel = `${stepNum}/${stages.length} 已中断`
          activitySummary = '执行已中断，可打开对话查看'
          responseNeed = 'optional'
          responseLabel = '可查看中断原因并按需重试'
          if (activeStageIdx >= 0) {
            const active = stages[activeStageIdx]
            active.full = `${active.short} · 执行已中断`
            active.short = '已中断'
            active.note = activitySummary
          }
        } else if (itemInProgress && liveInfo?.unread && (liveInfo.hasReply || linkedChatHasSaid)) {
          replyState = 'replied_unread'
          replyLabel = '有新进展 · 未读'
          unreadReply = true
          currentStageLabel = `${stepNum}/${stages.length} 新进展`
          activitySummary = '关联对话有新回复，点击查看'
          responseNeed = 'check_reply'
          responseLabel = '建议去查看 · 关联对话有未读回复'
        } else if (rawStatus === 'planned') {
          replyState = 'waiting_ai'
          replyLabel = '排队待推'
          currentStageLabel = `1/${stages.length} 待启动`
          activitySummary = '已立项排期，等待启动执行'
          responseNeed = 'none'
          responseLabel = '无需响应 · 已排期等待启动'
        } else if (rawStatus === 'waiting') {
          replyState = 'waiting_ai'
          const isHandedOff = derived.ownerLabel !== derived.sourceOwner
          const scheduledWait = !isHandedOff ? extractScheduledWaitInfo(item, now) : null
          const endedScheduledWait =
            !isHandedOff && !scheduledWait ? extractEndedScheduledWaitInfo(item) : null
          if (isHandedOff) {
            replyLabel = `${shortBotLabel(derived.ownerLabel)}协办中`
            currentStageLabel = `${stepNum}/${stages.length} 协办中`
            activitySummary = `已交接 ${derived.ownerLabel} · 无需响应`
            responseNeed = 'none'
            responseLabel = '无需响应 · 协办/等待回传中'
          } else if (scheduledWait) {
            const stageTitle = scheduledWait.pastDue ? '定时待核实' : '定时等待'
            replyLabel = scheduledWait.shortDate ? `${stageTitle} · ${scheduledWait.shortDate}` : stageTitle
            currentStageLabel = `${stepNum}/${stages.length} ${stageTitle}`
            activitySummary = scheduledActivity(scheduledWait)
            responseNeed = scheduledWait.pastDue ? 'optional' : 'none'
            responseLabel = scheduledWait.pastDue ? '可核实定时唤醒结果' : '无需响应 · 到点自动唤醒核验'
          } else if (endedScheduledWait) {
            const stageTitle = endedScheduledWait.kind === 'cancelled' ? '定时已取消' : '定时已结束'
            const pendingIdx = stages.findIndex((s) => s.status !== 'done')
            const waitStepNum = pendingIdx >= 0 ? pendingIdx + 1 : stepNum
            replyLabel = stageTitle
            currentStageLabel = `${waitStepNum}/${stages.length} ${stageTitle}`
            activitySummary = endedScheduledActivity(endedScheduledWait)
            responseNeed = 'optional'
            responseLabel =
              endedScheduledWait.kind === 'cancelled'
                ? '定时任务已取消 · 可确认后续或闭环'
                : '定时唤醒已结束 · 可核实后续或闭环'
          } else {
            replyLabel = '等待回传'
            currentStageLabel = `${stepNum}/${stages.length} 等待中`
            activitySummary = '等待阶段回传 · 无需响应'
            responseNeed = 'none'
            responseLabel = '无需响应 · 协办/等待回传中'
          }
        } else if (liveInfo?.hasReply || linkedChatHasSaid) {
          replyState = 'replied'
          replyLabel = 'AI 已回复'
          currentStageLabel = `${stepNum}/${stages.length} 待命跟进`
          activitySummary = '本轮已输出进展 · 无需响应'
          responseNeed = 'optional'
          responseLabel = '按需查看 · 当前回合已有回复'
        } else {
          replyState = 'waiting_ai'
          replyLabel = '推进中'
          currentStageLabel = `${stepNum}/${stages.length} 推进中`
          activitySummary = `${derived.ownerLabel} 跟进中 · 无需响应`
          responseNeed = 'none'
          responseLabel = '无需响应 · 任务推进中'
        }
      }

      const taskEntry: TaskFlowItem = {
        id: `task-item-${item.number}`,
        title: item.title,
        project,
        categoryKind,
        categoryLabel,
        scopeSubLabel,
        replyState,
        replyLabel,
        unreadReply,
        currentStageLabel,
        activitySummary,
        responseNeed,
        responseLabel,
        status: derived.effectiveStatus,
        owner: derived.ownerLabel,
        sourceOwner: derived.sourceOwner,
        sourceType: 'orca',
        target: primaryTarget,
        apiMethod: primaryMethod,
        layer: derived.hasL1Overlay ? 'L1' : 'L2',
        hasL1Overlay: derived.hasL1Overlay,
        updated: formatRelativeTime(group.effectiveUpdatedAt || item.lastActivityAt || item.updatedAt || item.createdAt, now),
        updatedAt: group.effectiveUpdatedAt || item.lastActivityAt || item.updatedAt || item.createdAt || 0,
        branch: `item:${item.number}`,
        itemNumber: item.number,
        stages
      }
      if (group.foldedItems.length > 0) {
        const up = group.foldedItems.filter((e) => e.relation === 'upstream')
        const down = group.foldedItems.filter((e) => e.relation === 'downstream')
        const capped = [...up.slice(0, 4), ...down.slice(-Math.max(0, 6 - Math.min(up.length, 4)))]
        taskEntry.handoffChain = capped
      }
      if (group.handoffSummary) {
        taskEntry.handoffSummary = group.handoffSummary
      }
      itemTasks.push(taskEntry)
    }
    tasks.push(...itemTasks.sort(compareForSelection).slice(0, MAX_ITEM_TASKS))

    // Auto-track unlinked standalone short-term human chats (sourceType: 'chat')
    const itemBoundChatIds = new Set<string>()
    for (const item of cliItems) {
      if (item.chat?.id) itemBoundChatIds.add(item.chat.id)
    }
    const automationNames = buildNormalizedAutomationNames(automations)
    const activeChatTasks: TaskFlowItem[] = []
    const archivedChatTasks: TaskFlowItem[] = []

    for (const bot of cliBots) {
      const botChats = chatsByBot[bot.name] || []
      const botWs = wsByName.get(bot.name)
      for (const ch of botChats) {
        if (
          !isStandaloneShortTermChat(
            ch,
            dynamicBotNameList,
            itemBoundChatIds,
            now,
            CHAT_TASK_WINDOW_MS,
            automationNames
          )
        ) {
          continue
        }
        const lastAt = ch.lastActivityAt ?? now
        const archiveEntry = chatArchives[ch.id]
        const liveInfo = liveAgentMap.get(ch.id)
        const isArchived = isChatArchived(archiveEntry, lastAt, liveInfo?.liveState)
        const rawTitle = (ch.title || '').trim()
        const primaryAsk = (ch.lastAsked || '').trim()
        const firstAskLine = primaryAsk.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || ''
        const rawSaid = (ch.lastSaid || '').trim()
        const effectiveTitle = ch.home === true && isHistoricalHomeTitle(rawTitle) ? '' : rawTitle
        const cleanTitle = trimSnippet(effectiveTitle || firstAskLine || `${bot.name} 对话`, 68)
        // Only match project from title and the user's question (ignore AI reply disclaimers unless both are empty)
        const matchFallback = effectiveTitle || primaryAsk ? [primaryAsk] : [rawSaid]
        const matchedProject = matchKnownProject(cleanTitle, matchFallback, extraProjectNames, aliasRules)
        const categoryKind: TaskCategoryKind = matchedProject ? 'project' : 'question'
        const project = matchedProject || '独立提问'
        const categoryLabel = matchedProject ? `项目 · ${matchedProject}` : '独立提问'
        const scopeSubLabel = matchedProject ? `AI 问答 · ${bot.name}` : bot.name

        const telemetry = deriveConversationTelemetry({
          idPrefix: `chat-${ch.id}`,
          actorLabel: bot.name,
          refAsk: matchedProject ? '项目问答' : '独立提问',
          refFollow: bot.name,
          activityAt: lastAt,
          isArchived,
          archivedAt: archiveEntry?.archivedAt,
          liveState: liveInfo?.liveState || '',
          hasReply: Boolean(rawSaid) || Boolean(liveInfo?.hasReply),
          unread: Boolean(liveInfo?.unread),
          toolName: liveInfo?.toolName ?? null,
          interrupted: Boolean(liveInfo?.interrupted),
          preferredMethod: 'bot.chats.open',
          now
        })

        const chatTarget: JumpTarget = {
          label: `${bot.name} · ${trimSnippet(cleanTitle, 24)}`,
          workspaceId: botWs?.id ?? null,
          workspaceName: botWs?.name ?? bot.name,
          botName: bot.name,
          chatId: ch.id,
          chatTitle: ch.title ? trimSnippet(ch.title, 48) : cleanTitle
        }

        const chatTask: TaskFlowItem = {
          id: `task-chat-${ch.id}`,
          title: cleanTitle,
          project,
          categoryKind,
          categoryLabel,
          scopeSubLabel,
          replyState: telemetry.replyState,
          replyLabel: telemetry.replyLabel,
          unreadReply: telemetry.unreadReply,
          currentStageLabel: telemetry.currentStageLabel,
          activitySummary: telemetry.activitySummary,
          responseNeed: telemetry.responseNeed,
          responseLabel: telemetry.responseLabel,
          status: telemetry.status,
          owner: `短期对话 · ${bot.name}`,
          sourceType: 'chat',
          chatKind: 'bot',
          chatId: ch.id,
          chatLastActivityAt: lastAt,
          chatArchived: isArchived,
          target: chatTarget,
          apiMethod: 'bot.chats.open',
          layer: 'L2',
          hasL1Overlay: false,
          updated: formatRelativeTime(lastAt, now),
          updatedAt: lastAt,
          branch: `${bot.name} · 对话`,
          stages: telemetry.stages
        }
        if (isArchived) {
          archivedChatTasks.push(chatTask)
        } else {
          activeChatTasks.push(chatTask)
        }
      }
    }

    const occupiedChatKeys = new Set<string>(itemBoundChatIds)
    for (const chatTask of [...activeChatTasks, ...archivedChatTasks]) {
      if (chatTask.chatId) occupiedChatKeys.add(chatTask.chatId)
    }
    const projectConversations = selectOwnerProjectConversations(l2Cli?.projectWorktrees, {
      occupiedKeys: occupiedChatKeys,
      aliasRules
    })
    for (const conv of projectConversations) {
      const l1 = matchProjectWorkspace(conv, workspaces)
      const archiveEntry = chatArchives[conv.sessionKey]
      const isArchived = isChatArchived(archiveEntry, conv.activityAt, conv.liveState)
      const projectTask = buildProjectConversationTask(conv, l1, isArchived, archiveEntry?.archivedAt, now)
      if (isArchived) archivedChatTasks.push(projectTask)
      else activeChatTasks.push(projectTask)
    }

    activeChatTasks.sort(compareForSelection)
    archivedChatTasks.sort(compareRecency)
    tasks.push(
      ...activeChatTasks.slice(0, MAX_ACTIVE_CHAT_TASKS),
      ...archivedChatTasks.slice(0, MAX_ARCHIVED_CHAT_TASKS)
    )
    retainedProjectConversations = projectConversations
  }

  tasks.sort((a, b) => queueRank[a.replyState] - queueRank[b.replyState] || compareRecency(a, b))

  // 2. Build Workspaces & Bots (Tab 2 — 100% L1 native workspaces + optional L2 sub-chats)
  const bots: RadarBot[] = []
  const groupsAndTrees: RadarWorkspace[] = []

  const radarAutomationNames = buildNormalizedAutomationNames(automations)
  for (const ws of workspaces) {
    if (isBotWorkspace(ws, cliBotNames)) {
      const cliBot = cliBots.find((b) => b.name === ws.name)
      const rawChats = chatsByBot[ws.name] || []
      const displayChats = selectDisplayChatsForBot(rawChats, radarAutomationNames, MAX_RADAR_CHATS_PER_BOT)
      const mappedChats: RadarChat[] = displayChats.map((ch) => {
        const displayTitle = trimSnippet(ch.title || (ch.home ? 'Home Chat' : ch.id.slice(0, 8)), 48)
        const liveInfo = liveAgentMap.get(ch.id)
        const hasReply = Boolean((ch.lastSaid || '').trim()) || Boolean(liveInfo?.hasReply)
        const isUnread = Boolean(liveInfo?.unread && hasReply)
        let chatState = '活跃'
        if (ch.closed) chatState = '已关闭'
        else if (ch.home) chatState = 'Home'
        else if (liveInfo?.liveState === 'permission') chatState = '待授权'
        else if (liveInfo?.liveState === 'working') chatState = 'AI 回复中'
        else if (liveInfo?.interrupted) chatState = isUnread ? '回复已中断 · 未读' : '回复已中断'
        else if (isUnread) chatState = '已回复 · 未读'
        else if (hasReply) chatState = '已回复'

        return {
          id: ch.id,
          title: displayTitle,
          state: chatState,
          unread: isUnread,
          home: Boolean(ch.home),
          time: formatRelativeTime(ch.lastActivityAt, now),
          lastActivityAt: ch.lastActivityAt ?? 0,
          target: {
            label: `${ws.name} · ${trimSnippet(displayTitle, 24)}`,
            workspaceId: ws.id,
            workspaceName: ws.name,
            botName: ws.name,
            chatId: ch.id,
            chatTitle: displayTitle
          }
        }
      })

      const latestChat = rawChats[0]
      const signal =
        cliAvailable && latestChat
          ? trimSnippet(latestChat.lastSaid || latestChat.title || latestChat.lastAsked || cliBot?.specialty || ws.path, 72)
          : trimSnippet(cliBot?.specialty || 'L1 工作区在线（子对话摘要需 L2）', 72)

      bots.push({
        id: `bot-${ws.id}`,
        workspaceId: ws.id,
        name: ws.name,
        role: trimSnippet(cliBot?.specialty || 'Orca Bot 工作区', 42),
        status: ws.status?.state ?? 'inactive',
        unread: Boolean(ws.status?.unread),
        chatCount: cliAvailable ? (cliBot?.chats?.count ?? mappedChats.length) : null,
        terminals: ws.status?.terminalCount ?? 0,
        lastActive:
          ws.status?.state === 'working'
            ? '运行中'
            : formatRelativeTime(ws.status?.lastActivityAt ?? latestChat?.lastActivityAt, now),
        lastActivityAt: ws.status?.lastActivityAt ?? latestChat?.lastActivityAt ?? 0,
        signal,
        workspacePath: ws.path,
        chatsLoaded: cliAvailable,
        chats: mappedChats,
        target: {
          label: ws.name,
          workspaceId: ws.id,
          workspaceName: ws.name,
          botName: ws.name
        }
      })
    } else {
      const typeLabel =
        ws.kind === 'worktree'
          ? 'Worktree'
          : /group-/.test(ws.path) || ws.name.includes('开发')
            ? '项目群'
            : '目录'
      const projectChats = projectRadarChatsForWorkspace(ws, retainedProjectConversations, now)
      const wantPath = normalizeWorkspacePath(ws.path)
      const projectChatCount = retainedProjectConversations.filter((conv) => {
        if (wantPath && normalizeWorkspacePath(conv.worktreePath) === wantPath) return true
        return conv.worktreeId === ws.id
      }).length
      groupsAndTrees.push({
        id: `ws-${ws.id}`,
        workspaceId: ws.id,
        name: ws.name,
        type: typeLabel,
        branch: cleanBranch(ws.branch) || ws.path.split('/').pop() || ws.kind,
        status: ws.status?.state ?? 'inactive',
        unread: Boolean(ws.status?.unread),
        terminals: ws.status?.terminalCount ?? 0,
        lastActive: ws.status?.state === 'working' ? '运行中' : formatRelativeTime(ws.status?.lastActivityAt, now),
        chatCount: projectChatCount,
        chats: projectChats,
        target: {
          label: ws.name,
          workspaceId: ws.id,
          workspaceName: ws.name,
          branch: cleanBranch(ws.branch) || null
        }
      })
    }
  }

  const botRank = (b: RadarBot): number => {
    if (b.status === 'permission') return 0
    if (b.status === 'working') return 1
    if (b.unread) return 2
    if (b.status === 'active' || b.status === 'done') return 3
    return 4
  }
  bots.sort((a, b) => botRank(a) - botRank(b) || b.lastActivityAt - a.lastActivityAt)

  // 3. Automations (L1 native)
  const mappedAutomations = buildAutomationsList(automations, now)

  // 4. Determine Mode
  let mode: PanelMode = l2Available ? 'full' : 'l1'
  if (mode === 'full' && tasks.length === 0 && workspaces.length === 0) {
    mode = 'empty'
  }

  const finalTasks = mode === 'l1' ? [] : tasks

  // 5. SINGLE SOURCE OF TRUTH METRICS (Zero Conflicting Counts!)
  const decision = finalTasks.filter((t) => t.status === 'decision').length
  const running = finalTasks.filter((t) => t.status === 'running').length
  const done = finalTasks.filter((t) => t.status === 'done').length
  const wsPermission = workspaces.filter((w) => w.status?.state === 'permission').length
  const wsRunning = workspaces.filter((w) => w.status?.state === 'working').length
  const wsUnread = workspaces.filter((w) => Boolean(w.status?.unread)).length

  const metrics: CanonicalMetrics = {
    total: finalTasks.length,
    decision,
    running,
    done,
    wsTotal: bots.length + groupsAndTrees.length,
    wsBots: bots.length,
    wsTrees: groupsAndTrees.length,
    wsPermission,
    wsRunning,
    wsUnread,
    autoTotal: mappedAutomations.length,
    autoEnabled: mappedAutomations.filter((a) => a.enabled).length
  }

  const totalChats = Object.values(chatsByBot).reduce((sum, list) => sum + list.length, 0)

  const l2Status: L2SourceStatus = {
    enabled: preferences.l2Enabled,
    available: l2Available,
    cliAvailable,
    obsidianAvailable,
    degradedReason,
    obsidianReason: '笔记待办不再计入',
    cliLatencyMs: l2Cli ? l2Cli.latencyMs : null,
    lastSuccessAt: l2Available ? now : lastL2SuccessAt,
    botCount: cliBots.length,
    itemCount: cliItems.length,
    chatCount: totalChats
  }

  const currentOpen = resolveCurrentOpenStatus({
    mode,
    tasks: finalTasks,
    workspaces,
    cliBotNames,
    chatsByBot,
    cliItems,
    activeContext,
    activeFocus,
    lastOpenedHint,
    aliasRules
  })

  return {
    generatedAt: now,
    mode,
    l2Status,
    preferences,
    metrics,
    tasks: finalTasks,
    bots,
    groupsAndTrees,
    automations: mappedAutomations,
    obsidianPlanPath: obsidian?.filePath || preferences.obsidianPlanPath,
    assistantTarget,
    activeContext: activeContext
      ? {
          ...(activeContext.workspaceId ? { workspaceId: activeContext.workspaceId } : {}),
          displayName: activeContext.displayName,
          branch: cleanBranch(activeContext.branch)
        }
      : null,
    currentOpen
  }
}

export function formatStatusBarPayload(snapshot: MissionControlSnapshot): {
  text: string
  tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
  tooltip: string
} {
  const { metrics, mode, l2Status } = snapshot

  if (mode === 'empty') {
    return {
      text: '全部静默 · 总控',
      tone: 'success',
      tooltip: '工作与聊天总控 · 当前无活跃任务与工作区 · 点击切换右侧边栏'
    }
  }

  if (mode === 'l1') {
    if (!metrics.wsTotal) {
      return {
        text: '任务状态不可用 · L1',
        tone: 'warning',
        tooltip: `工作与聊天总控 · ${l2Status.degradedReason || 'L2 降级'} · 暂无工作区数据`
      }
    }
    const parts: string[] = []
    if (metrics.wsPermission > 0) parts.push(`${metrics.wsPermission} 待授权`)
    if (metrics.wsRunning > 0) parts.push(`${metrics.wsRunning} 运行`)
    if (metrics.wsUnread > 0) parts.push(`${metrics.wsUnread} 未读`)
    if (parts.length === 0) {
      return {
        text: '全部静默 · 总控 · L1',
        tone: 'success',
        tooltip: `工作与聊天总控 · 仅 L1 实时态（${l2Status.degradedReason || 'L2 降级'}）`
      }
    }
    parts.push('L1')
    return {
      text: parts.join(' · '),
      tone: metrics.wsPermission > 0 ? 'warning' : metrics.wsRunning > 0 ? 'accent' : 'neutral',
      tooltip: `工作与聊天总控 · 仅 L1 实时态（${l2Status.degradedReason || 'L2 降级'}）`
    }
  }

  // Workspace unread counts and lifecycle status can include unrelated or
  // dormant conversations. Count the same exclusive queues as the task list.
  const counts = new Map<TaskReplyState, number>()
  for (const { replyState } of snapshot.tasks) {
    counts.set(replyState, (counts.get(replyState) || 0) + 1)
  }
  const parts: string[] = []
  if (counts.has('needs_human')) parts.push(`${counts.get('needs_human')} 需处理`)
  if (counts.has('replied_unread')) parts.push(`${counts.get('replied_unread')} 新回复`)
  if (counts.has('interrupted')) parts.push(`${counts.get('interrupted')} 中断`)
  if (counts.has('ai_working')) parts.push(`${counts.get('ai_working')} 执行中`)
  const quiet = `${counts.get('waiting_ai') || 0} 等待中 · ${counts.get('replied') || 0} 已回复`
  if (!parts.length) {
    if (counts.has('waiting_ai')) parts.push(`${counts.get('waiting_ai')} 等待中`)
    if (counts.has('replied')) parts.push(`${counts.get('replied')} 已回复`)
  }

  const healthNote = l2Status.degradedReason
    ? `部分降级（${l2Status.degradedReason}）`
    : `L1+L2 在线（${metrics.total} 任务 / ${l2Status.chatCount} 对话）`

  return {
    text: parts.join(' · ') || '全部静默 · 总控',
    tone: counts.has('needs_human') || counts.has('interrupted')
      ? 'warning'
      : counts.has('replied_unread') || counts.has('ai_working') ? 'accent' : 'neutral',
    tooltip: `工作与聊天总控 · ${healthNote} · ${quiet} · ${metrics.done} 已完成`
  }
}
