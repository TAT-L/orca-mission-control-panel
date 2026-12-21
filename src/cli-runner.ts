import { execFile } from 'node:child_process'
import { accessSync, constants as fsConstants, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { ProjectWorktreeRecord } from './project-chats'
import type { ActiveViewFocus } from './protocol'

const execFileAsync = promisify(execFile)

export type CliBotSummary = {
  id: string
  name: string
  agent: string
  paused: boolean
  specialty?: string
  chats?: {
    count?: number
    home?: boolean
  }
}

export type CliItemEvent = {
  id: string
  kind: string
  actor?: {
    kind?: string
    botId?: string
    chatId?: string
    name?: string
  }
  data?: Record<string, unknown>
  at?: number
}

export type CliBotItem = {
  uid?: string
  number: number
  owner?: {
    botId?: string
    name?: string
  }
  assignee?: {
    kind?: string
    botId?: string
    name?: string
  } | null
  title: string
  description?: string | null
  doneMeans?: string | null
  status: string
  chat?: {
    id?: string
    kind?: string
    title?: string
  } | null
  question?: {
    eventId?: string
    text?: string
  } | null
  wait?: {
    text?: string
    at?: number
  } | null
  closeNote?: string | null
  links?: unknown[]
  lastActivityAt?: number
  createdAt?: number
  updatedAt?: number
  closedAt?: number | null
  events?: CliItemEvent[]
}

export type CliBotChat = {
  id: string
  title: string
  lastActivityAt?: number | null
  lastAsked?: string | null
  lastSaid?: string | null
  home?: boolean
  self?: boolean
  closed?: boolean
}

export type CliOpenChatResult = {
  bot: string
  chatId: string
  sessionId?: string
  title?: string
  focused: boolean
}

export type L2CliCollection = {
  ok: boolean
  latencyMs: number
  error?: string
  bots: CliBotSummary[]
  items: CliBotItem[]
  chatsByBot: Record<string, CliBotChat[]>
  projectWorktrees?: ProjectWorktreeRecord[]
}

export type ExecFileLike = (
  file: string,
  args: readonly string[],
  options: {
    env: Record<string, string | undefined>
    timeout: number
    maxBuffer: number
  }
) => Promise<{ stdout: string; stderr: string }>

export type CliRunnerOptions = {
  binaryPath?: string
  timeoutMs?: number
  concurrency?: number
  maxDetailItems?: number
  execImpl?: ExecFileLike
  readActiveViewImpl?: () => Promise<ActiveViewFocus | null>
  env?: NodeJS.ProcessEnv
}

const DEFAULT_FALLBACK_PATHS = [
  '/Applications/Orca.app/Contents/Resources/bin/orca',
  '/opt/homebrew/bin/orca',
  '/usr/local/bin/orca'
]

const ALLOWED_READ_ONLY_PREFIXES: readonly (readonly string[])[] = [
  ['bot', 'list'],
  ['bot', 'item', 'list'],
  ['bot', 'item', 'show']
]

const CHAT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,159}$/
const SESSION_TERMINAL_HANDLE = /^orca_session_id:[A-Za-z0-9][A-Za-z0-9-]{7,80}$/
const AGENT_SESSION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const REVEAL_AGENT_SESSION_SCRIPT = fileURLToPath(new URL('./reveal-agent-session.cjs', import.meta.url))

export function isValidBotName(botName: unknown): botName is string {
  if (typeof botName !== 'string') return false
  const trimmed = botName.trim()
  if (trimmed.length === 0 || trimmed.length > 120) return false
  if (trimmed.startsWith('-')) return false
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return false
  return true
}

export function isValidChatId(chatId: unknown): chatId is string {
  if (typeof chatId !== 'string') return false
  const trimmed = chatId.trim()
  if (trimmed.length === 0 || trimmed.length > 160) return false
  if (trimmed.startsWith('-')) return false
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return false
  return CHAT_ID_PATTERN.test(trimmed)
}

export function isValidItemNumber(itemNumber: unknown): itemNumber is number {
  return typeof itemNumber === 'number' && Number.isInteger(itemNumber) && itemNumber > 0
}

export function isValidWorktreeSelector(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (trimmed.length < 2 || trimmed.length > 512) return false
  if (trimmed.startsWith('-')) return false
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return false
  return true
}

export function isValidSessionTerminalHandle(value: unknown): value is string {
  if (typeof value !== 'string') return false
  return SESSION_TERMINAL_HANDLE.test(value.trim())
}

export function isValidAgentSessionId(value: unknown): value is string {
  if (typeof value !== 'string') return false
  return AGENT_SESSION_UUID.test(value.trim())
}

export function normalizeChatTitleInput(value: unknown): string {
  if (typeof value !== 'string') return ''
  const cleaned = value
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return ''
  return cleaned.length > 80 ? cleaned.slice(0, 80).trim() : cleaned
}

export function resolveOrcaElectronBinary(binaryPath: string): string {
  let resolved = binaryPath
  try {
    resolved = realpathSync(binaryPath)
  } catch {
    // Keep the given path when it is not on disk yet (tests).
  }
  const marker = '.app/Contents/'
  const idx = resolved.indexOf(marker)
  if (idx >= 0) {
    return `${resolved.slice(0, idx)}.app/Contents/MacOS/Orca`
  }
  return '/Applications/Orca.app/Contents/MacOS/Orca'
}

export function isAllowedReadOnlyArgs(args: readonly string[]): boolean {
  if (args.length < 2) return false
  if (
    ALLOWED_READ_ONLY_PREFIXES.some((prefix) =>
      prefix.every((part, idx) => args[idx] === part)
    )
  ) {
    return true
  }
  if (args[0] === 'bot' && args[1] === 'chats') {
    // Allow read-only listing: `bot chats --bot <name> --json` (or `bot chats --json`)
    if (args.length === 2 || (args[2] && args[2].startsWith('--'))) {
      return true
    }
    // Allow strictly shaped navigation/focus command:
    // `bot chats open <safeChatId> --bot <safeBotName> --focus --json`
    if (
      args.length === 8 &&
      args[2] === 'open' &&
      isValidChatId(args[3]) &&
      args[4] === '--bot' &&
      isValidBotName(args[5]) &&
      args[6] === '--focus' &&
      args[7] === '--json'
    ) {
      return true
    }
  }
  if (args.length === 3 && args[0] === 'worktree' && args[1] === 'ps' && args[2] === '--json') {
    return true
  }
  if (
    args.length === 5 &&
    args[0] === 'worktree' &&
    args[1] === 'activate' &&
    args[2] === '--worktree' &&
    isValidWorktreeSelector(args[3]) &&
    args[4] === '--json'
  ) {
    return true
  }
  if (
    args.length === 5 &&
    args[0] === 'terminal' &&
    args[1] === 'switch' &&
    args[2] === '--terminal' &&
    isValidSessionTerminalHandle(args[3]) &&
    args[4] === '--json'
  ) {
    return true
  }
  if (
    args.length === 7 &&
    args[0] === 'chat' &&
    args[1] === 'rename' &&
    args[2] === '--session' &&
    (isValidAgentSessionId(args[3]) || isValidChatId(args[3])) &&
    args[4] === '--name' &&
    Boolean(normalizeChatTitleInput(args[5])) &&
    args[6] === '--json'
  ) {
    return true
  }
  return false
}

export function resolveOrcaBinary(env: NodeJS.ProcessEnv = process.env, explicitPath?: string): string {
  if (explicitPath && explicitPath.trim().length > 0) {
    return explicitPath.trim()
  }
  const fromEnv = env.ORCA_CLI_COMMAND?.trim()
  if (fromEnv) {
    return fromEnv
  }
  const binDir = env.ORCA_CLI_BIN_DIR?.trim()
  if (binDir) {
    const candidate = `${binDir.replace(/\/+$/, '')}/orca`
    try {
      accessSync(candidate, fsConstants.X_OK)
      return candidate
    } catch {
      // fall through
    }
  }
  for (const candidate of DEFAULT_FALLBACK_PATHS) {
    try {
      accessSync(candidate, fsConstants.X_OK)
      return candidate
    } catch {
      // try next fallback
    }
  }
  return 'orca'
}

export function buildCleanCliEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string | undefined> {
  // Strip bot-chat-bound environment variables so the CLI runs deterministically
  // without inheriting a specific bot session context.
  const basePath = env.PATH || '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin'
  return {
    PATH: basePath,
    HOME: env.HOME,
    USER: env.USER,
    TMPDIR: env.TMPDIR,
    LANG: env.LANG || 'en_US.UTF-8',
    ORCA_USER_DATA_PATH: env.ORCA_USER_DATA_PATH
  }
}

export function parseCliJsonEnvelope<T>(stdout: string): T {
  const trimmed = stdout.trim()
  if (!trimmed) {
    throw new Error('Empty JSON output from Orca CLI')
  }
  const parsed = JSON.parse(trimmed) as { ok?: boolean; result?: T; error?: { message?: string; code?: string } }
  if (parsed && parsed.ok === false) {
    throw new Error(parsed.error?.message || parsed.error?.code || 'Orca CLI returned ok=false')
  }
  if (parsed && typeof parsed === 'object' && 'result' in parsed && parsed.result !== undefined) {
    return parsed.result
  }
  return parsed as unknown as T
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const safeLimit = Math.max(1, Math.floor(limit))
  const results = new Array<R>(items.length)
  let nextIdx = 0

  async function runNext(): Promise<void> {
    while (nextIdx < items.length) {
      const idx = nextIdx++
      results[idx] = await worker(items[idx], idx)
    }
  }

  const runners = Array.from({ length: Math.min(safeLimit, items.length) }, () => runNext())
  await Promise.all(runners)
  return results
}

export class OrcaCliReadOnlyRunner {
  private readonly binaryPath: string
  private readonly timeoutMs: number
  private readonly concurrency: number
  private readonly maxDetailItems: number
  private readonly execImpl: ExecFileLike
  private readonly hasCustomExecImpl: boolean
  private readonly readActiveViewImpl?: () => Promise<ActiveViewFocus | null>
  private readonly cleanEnv: Record<string, string | undefined>
  private runtimeClient: {
    call: (method: string, params?: unknown, options?: { timeoutMs?: number }) => Promise<{ result?: unknown }>
  } | null = null

  constructor(options: CliRunnerOptions = {}) {
    const sourceEnv = options.env ?? process.env
    this.binaryPath = resolveOrcaBinary(sourceEnv, options.binaryPath)
    this.timeoutMs = Math.max(1500, Math.min(15000, options.timeoutMs ?? 6000))
    this.concurrency = Math.max(1, Math.min(6, options.concurrency ?? 4))
    this.maxDetailItems = Math.max(0, Math.min(20, options.maxDetailItems ?? 8))
    this.hasCustomExecImpl = Boolean(options.execImpl)
    this.readActiveViewImpl = options.readActiveViewImpl
    this.cleanEnv = buildCleanCliEnv(sourceEnv)
    this.execImpl =
      options.execImpl ??
      (async (file, args, opts) => {
        const res = await execFileAsync(file, [...args], {
          env: opts.env,
          timeout: opts.timeout,
          maxBuffer: opts.maxBuffer
        })
        return { stdout: String(res.stdout), stderr: String(res.stderr) }
      })
  }

  private getRuntimeClient(): {
    call: (method: string, params?: unknown, options?: { timeoutMs?: number }) => Promise<{ result?: unknown }>
  } {
    if (this.runtimeClient) return this.runtimeClient
    const electron = resolveOrcaElectronBinary(this.binaryPath)
    const clientPath = path.join(
      path.dirname(electron),
      '../Resources/app.asar.unpacked/out/cli/runtime/client.js'
    )
    const req = createRequire(import.meta.url)
    const mod = req(clientPath) as {
      RuntimeClient: new () => {
        call: (method: string, params?: unknown, options?: { timeoutMs?: number }) => Promise<{ result?: unknown }>
      }
    }
    this.runtimeClient = new mod.RuntimeClient()
    return this.runtimeClient
  }

  async readActiveView(): Promise<ActiveViewFocus | null> {
    if (this.readActiveViewImpl) {
      return this.readActiveViewImpl()
    }
    if (this.hasCustomExecImpl || !this.binaryPath.includes('.app/Contents/')) {
      return null
    }
    try {
      const client = this.getRuntimeClient()
      const winRes = await client.call('window.list', undefined, { timeoutMs: 2000 })
      const winResult = (winRes?.result ?? null) as {
        windows?: Array<{
          live?: boolean
          focused?: boolean
          kind?: string
          view?: { activeWorkspace?: { workspaceKey?: string | null } | null } | null
        }>
      } | null
      const windows = Array.isArray(winResult?.windows) ? winResult.windows : []
      const liveWithWs = (w: (typeof windows)[number]) =>
        Boolean(w && w.live !== false && typeof w.view?.activeWorkspace?.workspaceKey === 'string' && w.view.activeWorkspace.workspaceKey.trim())
      const picked =
        windows.find((w) => liveWithWs(w) && w.focused === true) ||
        windows.find((w) => liveWithWs(w) && w.kind === 'main') ||
        windows.find((w) => liveWithWs(w))
      const workspaceKey = picked?.view?.activeWorkspace?.workspaceKey?.trim() || ''
      if (!workspaceKey) return null

      const worktreeSelector =
        workspaceKey.startsWith('folder:') || workspaceKey.startsWith('id:')
          ? workspaceKey
          : `id:${workspaceKey}`

      let tabsResult: {
        activeGroupId?: string | null
        activeTabId?: string | null
        activeTabType?: string | null
        tabGroups?: Array<{ id?: string | null; activeTabId?: string | null }>
        tabs?: Array<{
          id?: string | null
          type?: string | null
          title?: string | null
          sessionId?: string | null
          terminal?: string | null
          parentTabId?: string | null
          isActive?: boolean
        }>
      } | null = null
      try {
        const tabsRes = await client.call('session.tabs.list', { worktree: worktreeSelector }, { timeoutMs: 2000 })
        tabsResult = (tabsRes?.result ?? null) as typeof tabsResult
      } catch {
        return { workspaceId: workspaceKey }
      }

      const tabs = Array.isArray(tabsResult?.tabs) ? tabsResult.tabs : []
      const tabGroups = Array.isArray(tabsResult?.tabGroups) ? tabsResult.tabGroups : []
      const activeGroupId = typeof tabsResult?.activeGroupId === 'string' ? tabsResult.activeGroupId : ''
      const matchedGroup = activeGroupId ? tabGroups.find((g) => g && g.id === activeGroupId) : undefined
      const activeTabId =
        (typeof matchedGroup?.activeTabId === 'string' && matchedGroup.activeTabId.trim()) ||
        (typeof tabsResult?.activeTabId === 'string' && tabsResult.activeTabId.trim()) ||
        null

      const activeTab =
        (activeTabId ? tabs.find((t) => t && t.id === activeTabId) : undefined) ||
        tabs.find((t) => t && t.isActive === true) ||
        null

      const effectiveTabId = activeTabId || (typeof activeTab?.id === 'string' ? activeTab.id.trim() : null)
      const activeTabType =
        (typeof activeTab?.type === 'string' && activeTab.type.trim()) ||
        (typeof tabsResult?.activeTabType === 'string' && tabsResult.activeTabType.trim()) ||
        null
      const activeTabTitle =
        typeof activeTab?.title === 'string' && activeTab.title.trim() ? activeTab.title.trim() : null

      let activeSessionId: string | null = null
      if (typeof activeTab?.sessionId === 'string' && activeTab.sessionId.trim()) {
        activeSessionId = activeTab.sessionId.trim()
      } else if (effectiveTabId) {
        if (effectiveTabId.startsWith('agent-session:')) {
          activeSessionId = effectiveTabId.slice('agent-session:'.length).trim() || null
        } else if (effectiveTabId.startsWith('structured-agent-session-')) {
          const rest = effectiveTabId.slice('structured-agent-session-'.length)
          const colonIdx = rest.indexOf(':')
          const extracted = (colonIdx >= 0 ? rest.slice(0, colonIdx) : rest).trim()
          activeSessionId = extracted || null
        }
      }

      let activeTerminalId: string | null = null
      if (activeTabType === 'terminal') {
        if (typeof activeTab?.terminal === 'string' && activeTab.terminal.trim()) {
          activeTerminalId = activeTab.terminal.trim()
        } else if (effectiveTabId) {
          const handles = tabs
            .filter(
              (t) =>
                t &&
                t.type === 'terminal' &&
                t.parentTabId === effectiveTabId &&
                typeof t.terminal === 'string' &&
                t.terminal.trim().length > 0
            )
            .map((t) => t.terminal!.trim())
          if (handles.length === 1) {
            activeTerminalId = handles[0]
          }
        }
      }

      return {
        workspaceId: workspaceKey,
        activeTabId: effectiveTabId,
        activeTabType,
        activeTabTitle,
        activeSessionId,
        activeTerminalId
      }
    } catch {
      this.runtimeClient = null
      return null
    }
  }

  async runJson<T>(args: readonly string[]): Promise<T> {
    if (!isAllowedReadOnlyArgs(args)) {
      throw new Error(`Blocked non-allowlisted Orca CLI command: ${args.slice(0, 3).join(' ')}`)
    }
    try {
      const { stdout } = await this.execImpl(this.binaryPath, args, {
        env: this.cleanEnv,
        timeout: this.timeoutMs,
        maxBuffer: 6 * 1024 * 1024
      })
      return parseCliJsonEnvelope<T>(stdout)
    } catch (error) {
      const maybeStdout =
        error && typeof error === 'object' && 'stdout' in error
          ? String((error as { stdout?: unknown }).stdout || '')
          : ''
      if (maybeStdout.trim().startsWith('{')) {
        try {
          const parsed = JSON.parse(maybeStdout.trim()) as {
            ok?: boolean
            error?: { message?: string; code?: string }
          }
          if (parsed && parsed.ok === false && (parsed.error?.message || parsed.error?.code)) {
            throw new Error(parsed.error.message || parsed.error.code || 'Orca CLI returned ok=false')
          }
        } catch (inner) {
          if (inner instanceof Error && inner.message && !inner.message.includes('JSON')) {
            throw inner
          }
        }
      }
      throw error
    }
  }

  async listBots(): Promise<CliBotSummary[]> {
    const res = await this.runJson<{ bots?: CliBotSummary[] }>(['bot', 'list', '--json'])
    return Array.isArray(res?.bots) ? res.bots : []
  }

  async listBotItems(botName: string): Promise<CliBotItem[]> {
    if (!isValidBotName(botName)) {
      throw new Error('Invalid botName for bot item list')
    }
    const res = await this.runJson<{ items?: CliBotItem[] }>([
      'bot',
      'item',
      'list',
      '--bot',
      botName.trim(),
      '--all',
      '--limit',
      '50',
      '--json'
    ])
    return Array.isArray(res?.items) ? res.items : []
  }

  async showItem(itemNumber: number): Promise<{ item?: CliBotItem; events?: CliItemEvent[] }> {
    if (!isValidItemNumber(itemNumber)) {
      throw new Error('Invalid itemNumber for bot item show')
    }
    return this.runJson<{ item?: CliBotItem; events?: CliItemEvent[] }>([
      'bot',
      'item',
      'show',
      String(itemNumber),
      '--json'
    ])
  }

  async listBotChats(botName: string): Promise<CliBotChat[]> {
    if (!isValidBotName(botName)) {
      throw new Error('Invalid botName for bot chats')
    }
    const res = await this.runJson<{ chats?: CliBotChat[] }>([
      'bot',
      'chats',
      '--bot',
      botName.trim(),
      '--json'
    ])
    return Array.isArray(res?.chats) ? res.chats : []
  }

  async listProjectWorktrees(): Promise<ProjectWorktreeRecord[]> {
    try {
      const res = await this.runJson<{ worktrees?: ProjectWorktreeRecord[] }>(['worktree', 'ps', '--json'])
      return Array.isArray(res?.worktrees) ? res.worktrees : []
    } catch {
      return []
    }
  }

  async activateWorktree(worktreeId: string): Promise<unknown> {
    if (!isValidWorktreeSelector(worktreeId)) {
      throw new Error('Invalid worktree selector')
    }
    return this.runJson(['worktree', 'activate', '--worktree', worktreeId.trim(), '--json'])
  }

  async switchSessionTerminal(sessionHandle: string): Promise<unknown> {
    if (!isValidSessionTerminalHandle(sessionHandle)) {
      throw new Error('Invalid session terminal handle')
    }
    return this.runJson(['terminal', 'switch', '--terminal', sessionHandle.trim(), '--json'])
  }

  async renameProjectChat(sessionId: string, name: string): Promise<unknown> {
    const bare = typeof sessionId === 'string' ? sessionId.trim().replace(/^orca_session_id:/, '') : ''
    if (!isValidAgentSessionId(bare) && !isValidChatId(bare)) {
      throw new Error('Invalid session id for chat rename')
    }
    const safeName = normalizeChatTitleInput(name)
    if (!safeName) {
      throw new Error('对话名称不能为空')
    }
    return this.runJson(['chat', 'rename', '--session', bare, '--name', safeName, '--json'])
  }

  /**
   * Focus a structured project chat tab. `terminal switch` rejects these ids
   * (`terminal_unsupported_for_agent_session`). The call is only
   * `agentSession.reveal` for one UUID, through Orca's own local runtime client.
   */
  async revealAgentSession(sessionId: string): Promise<unknown> {
    const bare = sessionId.trim().replace(/^orca_session_id:/, '')
    if (!isValidAgentSessionId(bare)) {
      throw new Error('Invalid agent session id')
    }
    const electron = resolveOrcaElectronBinary(this.binaryPath)
    const { stdout } = await this.execImpl(electron, [REVEAL_AGENT_SESSION_SCRIPT, bare], {
      env: { ...this.cleanEnv, ELECTRON_RUN_AS_NODE: '1' },
      timeout: Math.max(this.timeoutMs, 15000),
      maxBuffer: 1024 * 1024
    })
    return parseCliJsonEnvelope(stdout)
  }

  async openBotChat(chatId: string, botName: string): Promise<CliOpenChatResult> {
    if (!isValidChatId(chatId)) {
      throw new Error('Invalid chatId for bot chats open')
    }
    if (!isValidBotName(botName)) {
      throw new Error('Invalid botName for bot chats open')
    }
    const safeChatId = chatId.trim()
    const safeBotName = botName.trim()
    const res = await this.runJson<CliOpenChatResult>([
      'bot',
      'chats',
      'open',
      safeChatId,
      '--bot',
      safeBotName,
      '--focus',
      '--json'
    ])
    return {
      bot: res?.bot || safeBotName,
      chatId: res?.chatId || safeChatId,
      sessionId: res?.sessionId,
      title: res?.title,
      focused: res?.focused !== false
    }
  }

  async collectAll(): Promise<L2CliCollection> {
    const startedAt = Date.now()
    try {
      const bots = await this.listBots()
      const botNames = bots.map((b) => b.name).filter((n): n is string => isValidBotName(n))

      // Single unified concurrency-bounded queue so total peak subprocesses <= this.concurrency
      type SubTask = { kind: 'items' | 'chats'; botName: string }
      const tasks: SubTask[] = []
      for (const botName of botNames) {
        tasks.push({ kind: 'items', botName })
        tasks.push({ kind: 'chats', botName })
      }

      const itemsPerBot: CliBotItem[][] = []
      const chatsByBot: Record<string, CliBotChat[]> = {}
      let itemFailureCount = 0
      let chatFailureCount = 0
      let firstError: string | null = null

      await mapWithConcurrency(tasks, this.concurrency, async (task) => {
        if (task.kind === 'items') {
          try {
            itemsPerBot.push(await this.listBotItems(task.botName))
          } catch (err) {
            itemFailureCount += 1
            if (!firstError) firstError = err instanceof Error ? err.message : String(err)
          }
        } else {
          try {
            chatsByBot[task.botName] = await this.listBotChats(task.botName)
          } catch (err) {
            chatFailureCount += 1
            chatsByBot[task.botName] = []
            if (!firstError) firstError = err instanceof Error ? err.message : String(err)
          }
        }
      })

      // Honest failure reporting: never silently return ok=true when all per-bot queries failed
      const projectWorktrees = await this.listProjectWorktrees()

      if (botNames.length > 0 && (itemFailureCount === botNames.length || chatFailureCount === botNames.length)) {
        return {
          ok: false,
          latencyMs: Date.now() - startedAt,
          error: firstError || '所有 Bot 的只读 CLI 查询均失败或超时',
          bots: [],
          items: [],
          chatsByBot: {},
          projectWorktrees
        }
      }

      const itemByNumber = new Map<number, CliBotItem>()
      for (const batch of itemsPerBot) {
        for (const item of batch) {
          if (typeof item?.number === 'number') {
            itemByNumber.set(item.number, item)
          }
        }
      }
      const allItems = Array.from(itemByNumber.values()).sort(
        (a, b) => (b.lastActivityAt ?? b.updatedAt ?? 0) - (a.lastActivityAt ?? a.updatedAt ?? 0)
      )

      // Fetch detailed events for open/active items (bounded by maxDetailItems and concurrency)
      const openItems = allItems
        .filter((it) => !['done', 'canceled', 'cancelled'].includes(String(it.status || '').trim().toLowerCase()))
        .slice(0, this.maxDetailItems)

      if (openItems.length > 0) {
        const detailed = await mapWithConcurrency(openItems, this.concurrency, async (it) => {
          try {
            const detail = await this.showItem(it.number)
            return { number: it.number, detail }
          } catch {
            return { number: it.number, detail: null }
          }
        })
        for (const entry of detailed) {
          const existing = itemByNumber.get(entry.number)
          if (existing && entry.detail) {
            if (entry.detail.item) {
              Object.assign(existing, entry.detail.item)
            }
            if (Array.isArray(entry.detail.events)) {
              existing.events = entry.detail.events
            }
          }
        }
      }

      return {
        ok: true,
        latencyMs: Date.now() - startedAt,
        bots,
        items: Array.from(itemByNumber.values()).sort(
          (a, b) => (b.lastActivityAt ?? b.updatedAt ?? 0) - (a.lastActivityAt ?? a.updatedAt ?? 0)
        ),
        chatsByBot,
        projectWorktrees
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        error: msg,
        bots: [],
        items: [],
        chatsByBot: {},
        projectWorktrees: []
      }
    }
  }
}
