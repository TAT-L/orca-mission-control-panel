import { execFile } from 'node:child_process'
import { accessSync, constants as fsConstants, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { ProjectWorktreeRecord } from './project-chats'
import type { ActiveViewFocus, InstalledAgentSummary } from './protocol'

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
  ['bot', 'item', 'show'],
  ['agent', 'installed']
]

const CHAT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,159}$/
const SESSION_TERMINAL_HANDLE = /^orca_session_id:[A-Za-z0-9][A-Za-z0-9-]{7,80}$/
const AGENT_SESSION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const AGENT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,40}$/
const REVEAL_AGENT_SESSION_SCRIPT = fileURLToPath(new URL('./reveal-agent-session.cjs', import.meta.url))

export type LaunchAgentChatResult = {
  sessionId: string | null
  terminalId: string | null
  outcomeKind: string | null
  raw: unknown
}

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

export function isValidAgentId(value: unknown): value is string {
  if (typeof value !== 'string') return false
  return AGENT_ID_PATTERN.test(value.trim())
}

export function normalizeWorktreeLaunchSelector(raw: string): string {
  const trimmed = raw.trim()
  if (/^(?:id|folder|path|branch|name|identity):/.test(trimmed)) return trimmed
  return `id:${trimmed}`
}

export function normalizeLaunchPrompt(value: unknown): string {
  if (typeof value !== 'string') return ''
  const cleaned = value.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+/g, '').trim()
  if (!cleaned) return ''
  const capped = cleaned.length > 2000 ? cleaned.slice(0, 2000).trim() : cleaned
  return capped.startsWith('-') ? ` ${capped}` : capped
}

function isAllowedAgentLaunchArgs(args: readonly string[]): boolean {
  if (args.length < 5 || args[0] !== 'agent' || args[1] !== 'launch' || args[args.length - 1] !== '--json') {
    return false
  }
  let hasAgent = false
  let hasWorktree = false
  let hasSurface = false
  let hasPrompt = false
  let hasFocus = false
  for (let i = 2; i < args.length - 1; i += 1) {
    const tok = args[i]
    if (tok === '--agent') {
      if (hasAgent || i + 1 >= args.length - 1 || !isValidAgentId(args[i + 1])) return false
      hasAgent = true
      i += 1
    } else if (tok === '--worktree') {
      if (hasWorktree || i + 1 >= args.length - 1 || !isValidWorktreeSelector(args[i + 1])) return false
      hasWorktree = true
      i += 1
    } else if (tok === '--surface') {
      if (hasSurface || i + 1 >= args.length - 1 || !['chat', 'terminal'].includes(args[i + 1])) return false
      hasSurface = true
      i += 1
    } else if (tok === '--prompt') {
      if (hasPrompt || i + 1 >= args.length - 1 || typeof args[i + 1] !== 'string' || args[i + 1].length > 2010) {
        return false
      }
      hasPrompt = true
      i += 1
    } else if (tok === '--focus') {
      if (hasFocus) return false
      hasFocus = true
    } else {
      return false
    }
  }
  return hasAgent && hasWorktree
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
  if (isAllowedAgentLaunchArgs(args)) {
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
  private readonly readActiveViewImpl?: () => Promise<ActiveViewFocus | null>
  private readonly cleanEnv: Record<string, string | undefined>

  constructor(options: CliRunnerOptions = {}) {
    const sourceEnv = options.env ?? process.env
    this.binaryPath = resolveOrcaBinary(sourceEnv, options.binaryPath)
    this.timeoutMs = Math.max(1500, Math.min(15000, options.timeoutMs ?? 6000))
    this.concurrency = Math.max(1, Math.min(6, options.concurrency ?? 4))
    this.maxDetailItems = Math.max(0, Math.min(20, options.maxDetailItems ?? 8))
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

  async readActiveView(): Promise<ActiveViewFocus | null> {
    if (this.readActiveViewImpl) {
      return this.readActiveViewImpl()
    }
    return null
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

  async listInstalledAgents(): Promise<InstalledAgentSummary[]> {
    const res = await this.runJson<{ agents?: InstalledAgentSummary[] }>(['agent', 'installed', '--json'])
    if (!Array.isArray(res?.agents)) return []
    return res.agents
      .filter((a) => a && typeof a.id === 'string' && isValidAgentId(a.id))
      .map((a) => ({
        id: a.id.trim(),
        name: typeof a.name === 'string' && a.name.trim() ? a.name.trim() : a.id.trim(),
        default: Boolean(a.default)
      }))
  }

  async launchAgentChat(params: {
    agent: string
    worktreeId: string
    prompt?: string
    focus?: boolean
  }): Promise<LaunchAgentChatResult> {
    if (!isValidAgentId(params.agent)) {
      throw new Error('无效的 Agent 类型')
    }
    const selector = normalizeWorktreeLaunchSelector(params.worktreeId || '')
    if (!isValidWorktreeSelector(selector)) {
      throw new Error('无效的目标工作区')
    }
    const safeAgent = params.agent.trim()
    const safePrompt = normalizeLaunchPrompt(params.prompt)
    const args: string[] = ['agent', 'launch', '--agent', safeAgent, '--worktree', selector, '--surface', 'chat']
    if (safePrompt) {
      args.push('--prompt', safePrompt)
    }
    if (params.focus !== false) {
      args.push('--focus')
    }
    args.push('--json')
    if (!isAllowedReadOnlyArgs(args)) {
      throw new Error('启动参数未通过校验')
    }
    const { stdout } = await this.execImpl(this.binaryPath, args, {
      env: this.cleanEnv,
      timeout: Math.max(this.timeoutMs, 20000),
      maxBuffer: 2 * 1024 * 1024
    })
    const res = parseCliJsonEnvelope<Record<string, unknown>>(stdout)
    const outcome = res && typeof res.outcome === 'object' ? (res.outcome as Record<string, unknown>) : null
    const receipt = res && typeof res.receipt === 'object' ? (res.receipt as Record<string, unknown>) : null
    const rawSession =
      outcome?.sessionId ??
      outcome?.agentSessionId ??
      outcome?.orcaSessionId ??
      receipt?.sessionId ??
      res?.sessionId ??
      res?.agentSessionId ??
      res?.orcaSessionId ??
      null
    const sessionId =
      typeof rawSession === 'string' && rawSession.trim()
        ? rawSession.trim().replace(/^orca_session_id:/, '')
        : null
    const rawTerm = outcome?.terminalId ?? receipt?.terminalId ?? res?.terminalId ?? null
    const terminalId = typeof rawTerm === 'string' && rawTerm.trim() ? rawTerm.trim() : null
    const outcomeKind = typeof outcome?.kind === 'string' ? outcome.kind : null
    return {
      sessionId,
      terminalId,
      outcomeKind,
      raw: res
    }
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
   * (`terminal_unsupported_for_agent_session`). Restored locally for project-chat
   * tab switching through Orca's own local runtime client.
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
