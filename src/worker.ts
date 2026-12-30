import type { OrcaWorkerApi } from 'orca/worker'
import './protocol'
import {
  isValidBotName,
  isValidChatId,
  isValidAgentSessionId,
  normalizeChatTitleInput,
  OrcaCliReadOnlyRunner,
  type L2CliCollection
} from './cli-runner'
import { generateChineseChatTitle, type TitleGenerationInput, type TitleGenerationResult } from './title-generator'
import {
  buildMissionControlSnapshot,
  buildNormalizedAutomationNames,
  formatStatusBarPayload,
  MAX_RADAR_CHATS_PER_BOT,
  selectDisplayChatsForBot,
  type ActiveContextRecord,
  type HostAutomationRecord,
  type HostProjectRecord,
  type LastOpenedHint
} from './flow-builder'
import { openProjectWorktreeChat, routeJumpTarget, type HostWorkspaceRecord } from './navigation'
import { openConfiguredObsidianPlan, type ObsidianOpenerDeps } from './obsidian-opener'
import type { ObsidianReadOnlyReader } from './obsidian-parser'
import type {
  ActiveViewFocus,
  ChatArchiveMap,
  MissionControlSnapshot,
  PanelPreferences,
  RadarChat,
  TodoItem
} from './protocol'
import {
  assignTaskToTodo,
  createTodoFromInput,
  deleteTodoById,
  normalizeTodos,
  restoreTodoItem,
  sortTodos,
  STORAGE_TODOS_KEY,
  unlinkTaskFromTodo,
  updateTodoFromInput
} from './todos'

const STORAGE_CHAT_ARCHIVE_KEY = 'mc.chatArchive.v1'
const DEFAULT_OBSIDIAN_PATH = ''
const STATUS_BAR_ID = 'mission-control-capsule'

const RESERVED_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/**
 * Recursively strips `undefined` / non-JSON values so every RPC response returned across
 * Orca's `serialization: 'advanced'` worker bridge passes `PluginPanelBridge` strict `z.json()`.
 */
export function sanitizeJsonValue<T>(value: T, ancestors = new Set<object>()): T {
  if (value === null || value === undefined) return null as T
  const kind = typeof value
  if (kind === 'string' || kind === 'boolean') return value
  if (kind === 'number') return (Number.isFinite(value) ? value : null) as T
  if (kind !== 'object') return null as T
  if (value instanceof Date) {
    return (Number.isFinite(value.getTime()) ? value.toISOString() : null) as T
  }
  const obj = value as object
  if (ancestors.has(obj)) return null as T
  ancestors.add(obj)
  try {
    if (Array.isArray(value)) {
      return value.map((item) => sanitizeJsonValue(item, ancestors)) as T
    }
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue
      out[k] = sanitizeJsonValue(v, ancestors)
    }
    return out as T
  } finally {
    ancestors.delete(obj)
  }
}

function isSafeChatId(chatId: string): boolean {
  return Boolean(chatId && chatId.length <= 160 && !RESERVED_OBJECT_KEYS.has(chatId))
}

function normalizeChatArchives(raw: unknown): ChatArchiveMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: ChatArchiveMap = {}
  const entries = Object.entries(raw as Record<string, unknown>)
  for (const [chatId, val] of entries) {
    if (!isSafeChatId(chatId) || !val || typeof val !== 'object') continue
    const rec = val as Record<string, unknown>
    const archivedAt = typeof rec.archivedAt === 'number' && Number.isFinite(rec.archivedAt) ? rec.archivedAt : 0
    const lastActivityAtAtArchive =
      typeof rec.lastActivityAtAtArchive === 'number' && Number.isFinite(rec.lastActivityAtAtArchive)
        ? rec.lastActivityAtAtArchive
        : archivedAt
    if (archivedAt > 0) {
      out[chatId] = { archivedAt, lastActivityAtAtArchive }
    }
  }
  return out
}

function pruneChatArchives(map: ChatArchiveMap, maxEntries = 200): ChatArchiveMap {
  const entries = Object.entries(map)
  if (entries.length <= maxEntries) return map
  entries.sort((a, b) => b[1].archivedAt - a[1].archivedAt)
  return Object.fromEntries(entries.slice(0, maxEntries))
}

export type WorkerDeps = {
  cliRunner?: OrcaCliReadOnlyRunner
  obsidianReader?: ObsidianReadOnlyReader
  obsidianOpenerDeps?: ObsidianOpenerDeps
  generateTitleFn?: (input: TitleGenerationInput) => Promise<TitleGenerationResult>
  now?: () => number
  enablePolling?: boolean
}

type RuntimeState = {
  disposables: { dispose(): void }[]
  pollTimer: ReturnType<typeof setInterval> | null
  focusPollTimer: ReturnType<typeof setInterval> | null
  focusSyncTimer: ReturnType<typeof setTimeout> | null
  debounceTimer: ReturnType<typeof setTimeout> | null
  disposed: boolean
}

let activeRuntime: RuntimeState | null = null

export function parsePreferences(raw: Record<string, unknown> | undefined): PanelPreferences {
  // Distinguish undefined (use default path) from explicit string "" (skip Obsidian read)
  const obsidianPlanPath =
    raw && Object.prototype.hasOwnProperty.call(raw, 'obsidianPlanPath') && typeof raw.obsidianPlanPath === 'string'
      ? raw.obsidianPlanPath.trim()
      : DEFAULT_OBSIDIAN_PATH
  const l2Enabled = typeof raw?.l2Enabled === 'boolean' ? raw.l2Enabled : true
  const rawInterval = typeof raw?.l2RefreshIntervalSec === 'number' ? Math.round(raw.l2RefreshIntervalSec) : 25
  const l2RefreshIntervalSec = Math.max(10, Math.min(300, rawInterval))
  const showSourceBadges = typeof raw?.showSourceBadges === 'boolean' ? raw.showSourceBadges : false
  const defaultTaskGroupBy = raw?.defaultTaskGroupBy === 'project' ? 'project' : 'status'
  const projectAliasRules = typeof raw?.projectAliasRules === 'string' ? raw.projectAliasRules.trim() : ''
  return {
    obsidianPlanPath,
    projectAliasRules,
    l2Enabled,
    l2RefreshIntervalSec,
    showSourceBadges,
    defaultTaskGroupBy
  }
}

export function createWorkerActivation(deps: WorkerDeps = {}) {
  return async function activate(orca: OrcaWorkerApi): Promise<void> {
    if (activeRuntime) {
      cleanupRuntime(activeRuntime)
    }

    const runtime: RuntimeState = {
      disposables: [],
      pollTimer: null,
      focusPollTimer: null,
      focusSyncTimer: null,
      debounceTimer: null,
      disposed: false
    }
    activeRuntime = runtime

    const cliRunner = deps.cliRunner ?? new OrcaCliReadOnlyRunner()
    const nowFn = deps.now ?? (() => Date.now())

    let cachedL2Cli: L2CliCollection | null = null
    let cachedL2CliAt = 0
    let lastL2SuccessAt: number | null = null
    let inFlightL2: Promise<L2CliCollection | null> | null = null
    let inFlightSnapshot: Promise<MissionControlSnapshot> | null = null
    let inFlightFocusCheck: Promise<void> | null = null
    let latestSnapshot: MissionControlSnapshot | null = null
    let latestPrefs: PanelPreferences | null = null
    let latestL1: {
      workspaces: HostWorkspaceRecord[]
      projects: HostProjectRecord[]
      automations: HostAutomationRecord[]
      activeContext: ActiveContextRecord
    } | null = null
    let latestActiveFocus: ActiveViewFocus | null = null
    let lastFocusFingerprint = ''
    let lastOpenedHint: LastOpenedHint | null = null
    let chatArchives: ChatArchiveMap = {}
    let archiveQueue = Promise.resolve()
    let todoItems: TodoItem[] = []
    let todoQueue = Promise.resolve()

    function queueTodoChange<T>(change: () => Promise<T>): Promise<T> {
      const result = todoQueue.then(change)
      todoQueue = result.then(() => undefined, () => undefined)
      return result
    }

    async function loadTodos(): Promise<boolean> {
      try {
        todoItems = sortTodos(normalizeTodos(await orca.storage.get(STORAGE_TODOS_KEY), nowFn()))
        return true
      } catch {
        return false
      }
    }

    function broadcastTodos(): void {
      if (runtime.disposed) return
      try {
        orca.panels.post('todos.updated', sanitizeJsonValue(todoItems))
      } catch {
        // No open panel or rate-limited; ignore silently
      }
    }

    function computeFocusFingerprint(
      focus: ActiveViewFocus | null,
      ctx: ActiveContextRecord,
      hint: LastOpenedHint | null
    ): string {
      return [
        focus?.workspaceId || '',
        focus?.activeTabId || '',
        focus?.activeSessionId || '',
        focus?.activeTabType || '',
        focus?.activeTabTitle || '',
        focus?.activeTerminalId || '',
        ctx?.workspaceId || '',
        ctx?.displayName || '',
        ctx?.branch || '',
        ctx?.terminals?.[0]?.id || '',
        hint?.taskId || ''
      ].join('\0')
    }

    // Each mutation replaces the whole map. Serialize read-modify-write and
    // storage notifications so a delayed read can't undo a later action.
    function queueArchiveChange<T>(change: () => Promise<T>): Promise<T> {
      const result = archiveQueue.then(change)
      archiveQueue = result.then(() => undefined, () => undefined)
      return result
    }

    async function loadChatArchives(): Promise<boolean> {
      try {
        chatArchives = normalizeChatArchives(await orca.storage.get(STORAGE_CHAT_ARCHIVE_KEY))
        return true
      } catch {
        // Keep the last confirmed state if storage is temporarily unavailable.
        return false
      }
    }

    async function loadPreferences(): Promise<PanelPreferences> {
      try {
        const all = await orca.settings.get()
        return parsePreferences(all as Record<string, unknown>)
      } catch {
        return parsePreferences(undefined)
      }
    }

    async function fetchL1Data(): Promise<{
      workspaces: HostWorkspaceRecord[]
      projects: HostProjectRecord[]
      automations: HostAutomationRecord[]
      activeContext: ActiveContextRecord
    }> {
      const [wsRes, projRes, autoRes, ctxRes] = await Promise.all([
        orca.host
          .call('workspace.list', { includeStatus: true })
          .catch(() => ({ workspaces: [] as HostWorkspaceRecord[], truncated: false })),
        orca.host
          .call('project.list', {})
          .catch(() => ({ projects: [] as HostProjectRecord[], truncated: false })),
        orca.host
          .call('automation.list', {})
          .catch(() => ({ automations: [] as HostAutomationRecord[], truncated: false })),
        orca.host.call('workspace.readContext', {}).catch(() => null)
      ])

      return {
        workspaces: Array.isArray(wsRes?.workspaces) ? (wsRes.workspaces as HostWorkspaceRecord[]) : [],
        projects: Array.isArray(projRes?.projects) ? (projRes.projects as HostProjectRecord[]) : [],
        automations: Array.isArray(autoRes?.automations) ? (autoRes.automations as HostAutomationRecord[]) : [],
        activeContext: (ctxRes as ActiveContextRecord) ?? null
      }
    }

    async function fetchL2Cli(prefs: PanelPreferences, force: boolean): Promise<L2CliCollection | null> {
      if (!prefs.l2Enabled) return null
      const now = nowFn()
      const ttlMs = prefs.l2RefreshIntervalSec * 1000
      if (!force && cachedL2Cli && now - cachedL2CliAt < ttlMs) {
        return cachedL2Cli
      }
      if (inFlightL2) return inFlightL2

      inFlightL2 = cliRunner
        .collectAll()
        .then((res) => {
          cachedL2Cli = res
          cachedL2CliAt = nowFn()
          if (res.ok) lastL2SuccessAt = cachedL2CliAt
          return res
        })
        .catch((err) => {
          const failed: L2CliCollection = {
            ok: false,
            latencyMs: 0,
            error: err instanceof Error ? err.message : String(err),
            bots: [],
            items: [],
            chatsByBot: {}
          }
          cachedL2Cli = failed
          cachedL2CliAt = nowFn()
          return failed
        })
        .finally(() => {
          inFlightL2 = null
        })

      return inFlightL2
    }

    async function updateStatusBar(snapshot: MissionControlSnapshot): Promise<void> {
      if (runtime.disposed) return
      const payload = formatStatusBarPayload(snapshot)
      try {
        await orca.host.call('statusBar.update', {
          id: STATUS_BAR_ID,
          text: payload.text,
          tone: payload.tone,
          tooltip: payload.tooltip,
          visible: true
        })
      } catch (error) {
        orca.log(`statusBar.update skipped: ${error instanceof Error ? error.message : String(error)}`)
      }
    }

    async function refreshSnapshot(options: { forceL2?: boolean; broadcast?: boolean } = {}): Promise<MissionControlSnapshot> {
      if (inFlightSnapshot && !options.forceL2) {
        return inFlightSnapshot
      }

      const work = (async () => {
        const [prefs, l1] = await Promise.all([loadPreferences(), fetchL1Data()])
        const [l2Cli, activeFocus] = await Promise.all([
          fetchL2Cli(prefs, Boolean(options.forceL2)),
          prefs.l2Enabled ? cliRunner.readActiveView().catch(() => null) : Promise.resolve(null)
        ])

        latestPrefs = prefs
        latestL1 = l1
        latestActiveFocus = activeFocus
        lastFocusFingerprint = computeFocusFingerprint(activeFocus, l1.activeContext, lastOpenedHint)

        const snapshot = sanitizeJsonValue(
          buildMissionControlSnapshot({
            now: nowFn(),
            workspaces: l1.workspaces,
            projects: l1.projects,
            automations: l1.automations,
            activeContext: l1.activeContext,
            activeFocus,
            lastOpenedHint,
            l2Cli,
            obsidian: null,
            preferences: prefs,
            chatArchives,
            lastL2SuccessAt
          })
        )

        latestSnapshot = snapshot
        await updateStatusBar(snapshot)
        // A concurrent archive may already have produced a newer view.
        if (latestSnapshot !== snapshot) return latestSnapshot

        if (options.broadcast !== false && !runtime.disposed) {
          try {
            orca.panels.post('snapshot.updated', snapshot)
          } catch {
            // No open panel or rate-limited; ignore silently
          }
        }
        return snapshot
      })()

      inFlightSnapshot = work
      try {
        return await work
      } finally {
        if (inFlightSnapshot === work) {
          inFlightSnapshot = null
        }
      }
    }

    function syncActiveFocusOnly(): Promise<void> {
      if (runtime.disposed || inFlightSnapshot || inFlightFocusCheck || !latestPrefs || !latestL1) {
        return Promise.resolve()
      }
      const prefs = latestPrefs
      const l1 = latestL1
      const work = (async () => {
        const [activeFocus, freshCtx] = await Promise.all([
          prefs.l2Enabled ? cliRunner.readActiveView().catch(() => null) : Promise.resolve(null),
          orca.host.call('workspace.readContext', {}).catch(() => null)
        ])
        if (runtime.disposed || inFlightSnapshot) return
        const nextContext = (freshCtx as ActiveContextRecord) ?? l1.activeContext
        const nextFingerprint = computeFocusFingerprint(activeFocus, nextContext, lastOpenedHint)
        if (nextFingerprint === lastFocusFingerprint) return

        l1.activeContext = nextContext
        latestActiveFocus = activeFocus
        lastFocusFingerprint = nextFingerprint

        const snapshot = sanitizeJsonValue(
          buildMissionControlSnapshot({
            now: nowFn(),
            workspaces: l1.workspaces,
            projects: l1.projects,
            automations: l1.automations,
            activeContext: l1.activeContext,
            activeFocus,
            lastOpenedHint,
            l2Cli: prefs.l2Enabled ? cachedL2Cli : null,
            obsidian: null,
            preferences: prefs,
            chatArchives,
            lastL2SuccessAt
          })
        )
        latestSnapshot = snapshot
        try {
          orca.panels.post('snapshot.updated', snapshot)
        } catch {
          // No open panel or rate-limited; ignore silently
        }
      })()

      inFlightFocusCheck = work
      void work.finally(() => {
        if (inFlightFocusCheck === work) {
          inFlightFocusCheck = null
        }
      })
      return work
    }

    function scheduleFocusSyncSoon(): void {
      if (deps.enablePolling === false || runtime.disposed) return
      if (runtime.focusSyncTimer) clearTimeout(runtime.focusSyncTimer)
      runtime.focusSyncTimer = setTimeout(() => {
        runtime.focusSyncTimer = null
        void syncActiveFocusOnly()
      }, 150)
      if (typeof runtime.focusSyncTimer.unref === 'function') {
        runtime.focusSyncTimer.unref()
      }
    }

    function scheduleDebouncedRefresh(forceL2 = false): void {
      if (runtime.disposed) return
      if (runtime.debounceTimer) clearTimeout(runtime.debounceTimer)
      runtime.debounceTimer = setTimeout(() => {
        runtime.debounceTimer = null
        void refreshSnapshot({ forceL2, broadcast: true })
      }, 280)
    }

    await Promise.all([loadChatArchives(), loadTodos()])

    // Register Panel Request Handlers (every return value is strictly JSON-sanitized)
    runtime.disposables.push(
      orca.panels.handle('snapshot.get', async (input) => {
        const forceL2 = Boolean(input?.forceRefresh || input?.retryL2)
        return sanitizeJsonValue(await refreshSnapshot({ forceL2, broadcast: false }))
      }),

      orca.panels.handle('navigate.jump', async (input) => {
        if (!input || !input.target || typeof input.target !== 'object') {
          return sanitizeJsonValue({ ok: false, method: 'none' as const, error: '缺少跳转目标参数' })
        }
        try {
          const result = await routeJumpTarget(input.target, {
            openBotChat: async (chatId, botName) => {
              const prefs = await loadPreferences()
              if (!prefs.l2Enabled) {
                return { ok: false, error: 'L2 本地 CLI 已在设置中关闭' }
              }
              try {
                const res = await cliRunner.openBotChat(chatId, botName)
                return {
                  ok: true,
                  bot: res.bot,
                  chatId: res.chatId,
                  title: res.title,
                  focused: res.focused !== false
                }
              } catch (error) {
                return {
                  ok: false,
                  error: error instanceof Error ? error.message : String(error)
                }
              }
            },
            listWorkspaces: async () => {
              const res = await orca.host.call('workspace.list', { includeStatus: true })
              return Array.isArray(res?.workspaces) ? (res.workspaces as HostWorkspaceRecord[]) : []
            },
            listTerminals: async (workspaceId) => {
              const res = await orca.host.call('terminal.list', { workspaceId })
              return Array.isArray(res?.terminals) ? res.terminals : []
            },
            focusTerminal: async (terminalId) => orca.host.call('terminal.focus', { terminalId }),
            openWorkspace: async (workspaceId) => orca.host.call('workspace.open', { workspaceId })
          })
          if (result.ok) {
            lastOpenedHint = {
              taskId: typeof input.taskId === 'string' && input.taskId.trim() ? input.taskId.trim() : null,
              sessionId: result.chatId || input.target.chatId || input.target.sessionId || null,
              workspaceId: result.workspaceId || input.target.workspaceId || null,
              at: nowFn()
            }
            scheduleFocusSyncSoon()
          }
          return sanitizeJsonValue(result)
        } catch (error) {
          return sanitizeJsonValue({
            ok: false,
            method: 'none' as const,
            error: error instanceof Error ? error.message : String(error)
          })
        }
      }),

      orca.panels.handle('obsidian.openPlan', async (input) => {
        const prefs = await loadPreferences()
        return sanitizeJsonValue(
          await openConfiguredObsidianPlan(prefs.obsidianPlanPath, input?.path, deps.obsidianOpenerDeps)
        )
      }),

      orca.panels.handle('projectChat.open', async (input) => {
        const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId : null
        const worktreeId = typeof input?.worktreeId === 'string' ? input.worktreeId : null
        const sessionId = typeof input?.sessionId === 'string' ? input.sessionId : null
        const terminalId = typeof input?.terminalId === 'string' ? input.terminalId : null
        try {
          const result = await openProjectWorktreeChat(
            { workspaceId, worktreeId, sessionId, terminalId },
            {
              openWorkspace: async (id) => orca.host.call('workspace.open', { workspaceId: id }),
              listTerminals: async (id) => {
                const res = await orca.host.call('terminal.list', { workspaceId: id })
                return Array.isArray(res?.terminals) ? res.terminals : []
              },
              focusTerminal: async (id) => orca.host.call('terminal.focus', { terminalId: id }),
              activateWorktree: async (id) => cliRunner.activateWorktree(id),
              switchSessionTerminal: async (handle) => cliRunner.switchSessionTerminal(handle),
              revealAgentSession: async (id) => cliRunner.revealAgentSession(id)
            }
          )
          if (result.ok) {
            lastOpenedHint = {
              taskId: typeof input?.taskId === 'string' && input.taskId.trim() ? input.taskId.trim() : null,
              sessionId: result.sessionId || sessionId || null,
              workspaceId: result.workspaceId || workspaceId || worktreeId || null,
              at: nowFn()
            }
            scheduleFocusSyncSoon()
          }
          return sanitizeJsonValue(result)
        } catch (error) {
          return sanitizeJsonValue({
            ok: false,
            method: 'none' as const,
            error: error instanceof Error ? error.message : String(error)
          })
        }
      }),

      orca.panels.handle('projectChat.rename', async (input) => {
        const rawSessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim().replace(/^orca_session_id:/, '') : ''
        const safeName = normalizeChatTitleInput(input?.name)
        if (!isValidAgentSessionId(rawSessionId) && !isValidChatId(rawSessionId)) {
          return sanitizeJsonValue({ ok: false, error: '无效的项目对话会话 ID' })
        }
        if (!safeName) {
          return sanitizeJsonValue({ ok: false, error: '对话名称不能为空' })
        }
        try {
          await cliRunner.renameProjectChat(rawSessionId, safeName)
          cachedL2Cli = null
          cachedL2CliAt = 0
          inFlightSnapshot = null
          const snapshot = await refreshSnapshot({ forceL2: true, broadcast: true })
          return sanitizeJsonValue({ ok: true, sessionId: rawSessionId, title: safeName, snapshot })
        } catch (error) {
          return sanitizeJsonValue({
            ok: false,
            sessionId: rawSessionId,
            error: error instanceof Error ? error.message : String(error)
          })
        }
      }),

      orca.panels.handle('projectChat.generateTitle', async (input) => {
        const rawSessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim().replace(/^orca_session_id:/, '') : ''
        if (!isValidAgentSessionId(rawSessionId) && !isValidChatId(rawSessionId)) {
          return sanitizeJsonValue({ ok: false, error: '无效的项目对话会话 ID' })
        }
        const project = typeof input?.project === 'string' ? input.project : null
        const currentTitle = typeof input?.currentTitle === 'string' ? input.currentTitle : null
        let prompt: string | null = null
        let lastAssistantMessage: string | null = null

        const worktrees = cachedL2Cli?.projectWorktrees || []
        for (const wt of worktrees) {
          if (!wt || !Array.isArray(wt.agents)) continue
          const found = wt.agents.find((ag) => {
            if (!ag) return false
            return ag.orcaSessionId === rawSessionId || ag.paneKey === rawSessionId
          })
          if (found) {
            prompt = typeof found.prompt === 'string' ? found.prompt : null
            lastAssistantMessage = typeof found.lastAssistantMessage === 'string' ? found.lastAssistantMessage : null
            break
          }
        }

        const gen = deps.generateTitleFn ?? generateChineseChatTitle
        const result = await gen({
          project,
          currentTitle,
          prompt,
          lastAssistantMessage
        })
        return sanitizeJsonValue({
          ok: result.ok,
          sessionId: rawSessionId,
          title: result.title,
          model: result.model,
          error: result.error
        })
      }),

      orca.panels.handle('chatTask.setArchived', (input) => queueArchiveChange(async () => {
        const rawId = typeof input?.chatId === 'string' ? input.chatId.trim() : ''
        const previous = latestSnapshot ?? (await refreshSnapshot({ broadcast: false }))
        const task = previous.tasks.find((t) => t.sourceType === 'chat' && t.chatId === rawId)
        const fail = (error: string) =>
          sanitizeJsonValue({ ok: false, archived: Boolean(task?.chatArchived), snapshot: previous, error })
        if (!isSafeChatId(rawId)) return fail('无效的对话 ID')
        const archived = Boolean(input?.archived)
        if (archived && (task?.replyState === 'ai_working' || task?.replyState === 'needs_human')) {
          return fail('对话正在执行或等待确认，暂不能归档')
        }
        if (!(await loadChatArchives())) return fail('无法读取归档记录，请重试')
        const next: ChatArchiveMap = { ...chatArchives }
        if (archived) {
          const now = nowFn()
          const lastActivityAtAtArchive =
            typeof input?.lastActivityAt === 'number' && Number.isFinite(input.lastActivityAt) && input.lastActivityAt > 0
              ? input.lastActivityAt
              : now
          if (task?.chatLastActivityAt && task.chatLastActivityAt > lastActivityAtAtArchive) {
            return fail('对话已有新动态，请查看后再归档')
          }
          next[rawId] = { archivedAt: now, lastActivityAtAtArchive }
        } else {
          delete next[rawId]
        }
        const pruned = pruneChatArchives(next)
        try {
          await orca.storage.set(STORAGE_CHAT_ARCHIVE_KEY, pruned)
        } catch {
          return fail('无法保存对话状态，请重试')
        }
        chatArchives = pruned
        // Never reuse an in-flight view built before the write, but keep the CLI cache.
        inFlightSnapshot = null
        const snapshot = await refreshSnapshot({ broadcast: true })
        if (archived && snapshot.tasks.some((t) => t.chatId === rawId && t.chatArchived === false)) {
          return sanitizeJsonValue({ ok: false, archived: false, snapshot, error: '对话已有新动态，已恢复跟进' })
        }
        return sanitizeJsonValue({ ok: true, archived, snapshot })
      })),

      orca.panels.handle('bot.loadChats', async (input) => {
        if (!input || !isValidBotName(input.botName)) {
          return sanitizeJsonValue({
            ok: false,
            botName: String(input?.botName || ''),
            chats: [],
            error: '无效的 Bot 名称参数'
          })
        }
        const safeBotName = input.botName.trim()
        const prefs = await loadPreferences()
        if (!prefs.l2Enabled) {
          return sanitizeJsonValue({
            ok: false,
            botName: safeBotName,
            chats: [],
            error: 'L2 只读聚合已在设置中关闭'
          })
        }
        try {
          const [rawChats, wsRes, autoRes] = await Promise.all([
            cliRunner.listBotChats(safeBotName),
            orca.host.call('workspace.list', { includeStatus: false }).catch(() => ({ workspaces: [] })),
            orca.host.call('automation.list', {}).catch(() => ({ automations: [] }))
          ])
          const ws = (wsRes.workspaces || []).find((w) => w.name === safeBotName)
          const automationNames = buildNormalizedAutomationNames(
            Array.isArray(autoRes?.automations) ? (autoRes.automations as HostAutomationRecord[]) : []
          )
          const displayChats = selectDisplayChatsForBot(rawChats, automationNames, MAX_RADAR_CHATS_PER_BOT)
          const now = nowFn()
          const chats: RadarChat[] = displayChats.map((ch) => {
            const displayTitle = (ch.title || (ch.home ? 'Home Chat' : ch.id.slice(0, 8)))
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 48)
            return {
              id: ch.id,
              title: displayTitle,
              state: ch.closed ? '已关闭' : ch.home ? 'Home' : '活跃',
              unread: false,
              home: Boolean(ch.home),
              time: ch.lastActivityAt
                ? new Date(ch.lastActivityAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
                : '近期',
              lastActivityAt: ch.lastActivityAt ?? now,
              target: {
                label: `${safeBotName} · ${displayTitle.slice(0, 24)}`,
                workspaceId: ws?.id ?? null,
                workspaceName: ws?.name ?? safeBotName,
                botName: safeBotName,
                chatId: ch.id,
                chatTitle: displayTitle
              }
            }
          })
          return sanitizeJsonValue({ ok: true, botName: safeBotName, chats })
        } catch (error) {
          return sanitizeJsonValue({
            ok: false,
            botName: safeBotName,
            chats: [],
            error: error instanceof Error ? error.message : String(error)
          })
        }
      }),

      orca.panels.handle('todo.list', async () => {
        await queueTodoChange(loadTodos)
        return sanitizeJsonValue({ ok: true, todos: todoItems })
      }),

      orca.panels.handle('todo.create', (input) => queueTodoChange(async () => {
        if (!(await loadTodos())) {
          return sanitizeJsonValue({ ok: false, todos: todoItems, error: '无法读取待办数据，请重试' })
        }
        const created = createTodoFromInput(todoItems, input ?? { title: '' }, nowFn())
        if (!created.ok) {
          return sanitizeJsonValue({ ok: false, todos: todoItems, error: created.error })
        }
        try {
          await orca.storage.set(STORAGE_TODOS_KEY, created.todos)
        } catch {
          return sanitizeJsonValue({ ok: false, todos: todoItems, error: '无法保存待办，请重试' })
        }
        todoItems = created.todos
        broadcastTodos()
        return sanitizeJsonValue({ ok: true, todo: created.todo, todos: todoItems })
      })),

      orca.panels.handle('todo.update', (input) => queueTodoChange(async () => {
        if (!(await loadTodos())) {
          return sanitizeJsonValue({ ok: false, todos: todoItems, error: '无法读取待办数据，请重试' })
        }
        const updated = updateTodoFromInput(todoItems, input ?? { id: '' }, nowFn())
        if (!updated.ok) {
          return sanitizeJsonValue({ ok: false, todos: todoItems, error: updated.error })
        }
        try {
          await orca.storage.set(STORAGE_TODOS_KEY, updated.todos)
        } catch {
          return sanitizeJsonValue({ ok: false, todos: todoItems, error: '无法保存待办改动，请重试' })
        }
        todoItems = updated.todos
        broadcastTodos()
        return sanitizeJsonValue({ ok: true, todo: updated.todo, todos: todoItems })
      })),

      orca.panels.handle('todo.delete', (input) => queueTodoChange(async () => {
        if (!(await loadTodos())) {
          return sanitizeJsonValue({ ok: false, todos: todoItems, error: '无法读取待办数据，请重试' })
        }
        const deleted = deleteTodoById(todoItems, input?.id)
        if (!deleted.ok) {
          return sanitizeJsonValue({ ok: false, todos: todoItems, error: deleted.error })
        }
        try {
          await orca.storage.set(STORAGE_TODOS_KEY, deleted.todos)
        } catch {
          return sanitizeJsonValue({ ok: false, todos: todoItems, error: '无法删除待办，请重试' })
        }
        todoItems = deleted.todos
        broadcastTodos()
        return sanitizeJsonValue({ ok: true, deleted: deleted.deleted, todos: todoItems })
      })),

      orca.panels.handle('todo.restore', (input) => queueTodoChange(async () => {
        if (!(await loadTodos())) {
          return sanitizeJsonValue({ ok: false, todos: todoItems, error: '无法读取待办数据，请重试' })
        }
        const restored = restoreTodoItem(todoItems, input?.todo, nowFn())
        if (!restored.ok) {
          return sanitizeJsonValue({ ok: false, todos: todoItems, error: restored.error })
        }
        try {
          await orca.storage.set(STORAGE_TODOS_KEY, restored.todos)
        } catch {
          return sanitizeJsonValue({ ok: false, todos: todoItems, error: '无法恢复待办，请重试' })
        }
        todoItems = restored.todos
        broadcastTodos()
        return sanitizeJsonValue({ ok: true, todo: restored.todo, todos: todoItems })
      })),

      orca.panels.handle('todo.assignTask', (input) => queueTodoChange(async () => {
        if (!(await loadTodos())) {
          return sanitizeJsonValue({ ok: false, todos: todoItems, error: '无法读取待办数据，请重试' })
        }
        const assigned = assignTaskToTodo(
          todoItems,
          input?.todoId ?? null,
          input?.task ?? { taskId: '', title: '' },
          nowFn()
        )
        if (!assigned.ok) {
          return sanitizeJsonValue({ ok: false, todos: todoItems, error: assigned.error })
        }
        try {
          await orca.storage.set(STORAGE_TODOS_KEY, assigned.todos)
        } catch {
          return sanitizeJsonValue({ ok: false, todos: todoItems, error: '无法保存关联关系，请重试' })
        }
        todoItems = assigned.todos
        broadcastTodos()
        return sanitizeJsonValue({ ok: true, todo: assigned.todo, todos: todoItems })
      })),

      orca.panels.handle('todo.unlinkTask', (input) => queueTodoChange(async () => {
        if (!(await loadTodos())) {
          return sanitizeJsonValue({ ok: false, todos: todoItems, error: '无法读取待办数据，请重试' })
        }
        const unlinked = unlinkTaskFromTodo(todoItems, input?.todoId, input?.taskId, nowFn())
        if (!unlinked.ok) {
          return sanitizeJsonValue({ ok: false, todos: todoItems, error: unlinked.error })
        }
        try {
          await orca.storage.set(STORAGE_TODOS_KEY, unlinked.todos)
        } catch {
          return sanitizeJsonValue({ ok: false, todos: todoItems, error: '无法解除关联，请重试' })
        }
        todoItems = unlinked.todos
        broadcastTodos()
        return sanitizeJsonValue({ ok: true, todo: unlinked.todo, todos: todoItems })
      })),

      orca.panels.handle('agent.installed', async () => {
        try {
          const agents = await cliRunner.listInstalledAgents()
          return sanitizeJsonValue({ ok: true, agents })
        } catch (error) {
          return sanitizeJsonValue({
            ok: false,
            agents: [],
            error: error instanceof Error ? error.message : String(error)
          })
        }
      }),

      orca.panels.handle('todo.launchTask', async (input) => {
        const todoId = typeof input?.todoId === 'string' ? input.todoId.trim() : ''
        const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : ''
        const worktreeId = typeof input?.worktreeId === 'string' && input.worktreeId.trim()
          ? input.worktreeId.trim()
          : workspaceId
        const agent = typeof input?.agent === 'string' ? input.agent.trim() : ''
        if (!todoId || !worktreeId || !agent) {
          return sanitizeJsonValue({ ok: false, todos: todoItems, error: '请选择目标工作区与 Agent' })
        }
        const loaded = await queueTodoChange(loadTodos)
        if (!loaded) {
          return sanitizeJsonValue({ ok: false, todos: todoItems, error: '无法读取待办数据，请重试' })
        }
        const todo = todoItems.find((t) => t.id === todoId)
        if (!todo) {
          return sanitizeJsonValue({ ok: false, todos: todoItems, error: '未找到该待办，可能已被删除' })
        }
        const customPrompt = typeof input?.prompt === 'string' ? input.prompt.trim() : ''
        const promptLines: string[] = []
        if (customPrompt) {
          promptLines.push(customPrompt)
        } else {
          promptLines.push(`待办任务：${todo.title}`)
          if (todo.note) promptLines.push(`备注：${todo.note}`)
          const openSubs = (todo.subtasks || []).filter((s) => !s.done)
          if (openSubs.length > 0) {
            promptLines.push(`待完成子步骤：\n${openSubs.map((s) => `- ${s.title}`).join('\n')}`)
          }
        }
        const taskTitle = (typeof input?.title === 'string' && input.title.trim()) || customPrompt || todo.title

        let launchRes
        try {
          launchRes = await cliRunner.launchAgentChat({
            agent,
            worktreeId,
            prompt: promptLines.join('\n\n'),
            focus: input?.focus !== false
          })
        } catch (error) {
          return sanitizeJsonValue({
            ok: false,
            todos: todoItems,
            error: error instanceof Error ? error.message : String(error)
          })
        }

        if (!launchRes.sessionId) {
          void refreshSnapshot({ forceL2: true, broadcast: true })
          return sanitizeJsonValue({
            ok: true,
            todo,
            todos: todoItems,
            linkedTask: null,
            sessionId: null,
            terminalId: launchRes.terminalId,
            outcomeKind: launchRes.outcomeKind,
            error: '已启动新任务，但未获取到会话 ID，可稍后在任务卡片手动归属到此待办'
          })
        }

        const wsMeta = latestSnapshot?.groupsAndTrees?.find(
          (w) => w.id === workspaceId || w.workspaceId === workspaceId || w.id === worktreeId || w.workspaceId === worktreeId
        )
        const taskId = `task-project-${launchRes.sessionId}`
        const linkedInput = {
          taskId,
          title: taskTitle.slice(0, 160),
          sourceType: 'chat' as const,
          project: todo.project || wsMeta?.name || '',
          owner: agent,
          sessionId: launchRes.sessionId,
          workspaceId,
          worktreeId,
          chatKind: 'project' as const
        }

        const assigned = await queueTodoChange(async () => {
          if (!(await loadTodos())) {
            return { ok: false as const, todos: todoItems, error: '无法读取待办数据' }
          }
          const res = assignTaskToTodo(todoItems, todoId, linkedInput, nowFn())
          if (!res.ok) return res
          try {
            await orca.storage.set(STORAGE_TODOS_KEY, res.todos)
          } catch {
            return { ok: false as const, todos: todoItems, error: '任务已启动，但关联关系保存失败' }
          }
          todoItems = res.todos
          broadcastTodos()
          return res
        })

        void refreshSnapshot({ forceL2: true, broadcast: true })
        if (!assigned.ok) {
          return sanitizeJsonValue({
            ok: false,
            todos: todoItems,
            sessionId: launchRes.sessionId,
            terminalId: launchRes.terminalId,
            outcomeKind: launchRes.outcomeKind,
            error: assigned.error
          })
        }
        const linkedTask = assigned.todo?.linkedTasks?.find((lt) => lt.taskId === taskId) ?? null
        return sanitizeJsonValue({
          ok: true,
          todo: assigned.todo,
          todos: todoItems,
          linkedTask,
          sessionId: launchRes.sessionId,
          terminalId: launchRes.terminalId,
          outcomeKind: launchRes.outcomeKind
        })
      })
    )

    // Register Commands
    runtime.disposables.push(
      orca.commands.register('mission-control.toggle', async () => {
        await orca.host.call('commands.run', { action: 'sidebar.right.toggle' })
        const snap = await refreshSnapshot({ forceL2: false, broadcast: true })
        return `工作与聊天总控：${formatStatusBarPayload(snap).text}`
      }),

      orca.commands.register('mission-control.refresh', async () => {
        const snap = await refreshSnapshot({ forceL2: true, broadcast: true })
        return `已刷新工作总控：${formatStatusBarPayload(snap).text}`
      })
    )

    function reschedulePolling(prefs: PanelPreferences): void {
      if (runtime.pollTimer) {
        clearInterval(runtime.pollTimer)
        runtime.pollTimer = null
      }
      if (runtime.focusPollTimer) {
        clearInterval(runtime.focusPollTimer)
        runtime.focusPollTimer = null
      }
      if (deps.enablePolling === false || runtime.disposed || !prefs.l2Enabled) {
        return
      }
      const intervalMs = Math.max(10000, prefs.l2RefreshIntervalSec * 1000)
      runtime.pollTimer = setInterval(() => {
        if (!runtime.disposed) {
          void refreshSnapshot({ forceL2: false, broadcast: true })
        }
      }, intervalMs)
      if (typeof runtime.pollTimer.unref === 'function') {
        runtime.pollTimer.unref()
      }
      runtime.focusPollTimer = setInterval(() => {
        if (!runtime.disposed) {
          void syncActiveFocusOnly()
        }
      }, 2000)
      if (typeof runtime.focusPollTimer.unref === 'function') {
        runtime.focusPollTimer.unref()
      }
    }

    // Subscribe to L1 Host Events (debounced refresh, zero spam)
    runtime.disposables.push(
      orca.events.on('workspace.created', () => scheduleDebouncedRefresh(false)),
      orca.events.on('workspace.removed', () => scheduleDebouncedRefresh(false)),
      orca.events.on('workspace.changed', () => scheduleDebouncedRefresh(false)),
      orca.events.on('agent.status.changed', () => scheduleDebouncedRefresh(false)),
      orca.settings.onDidChange(() => {
        void loadPreferences().then((prefs) => {
          reschedulePolling(prefs)
          scheduleDebouncedRefresh(true)
        })
      }),
      orca.storage.onDidChange((change) => {
        if (change.key === STORAGE_CHAT_ARCHIVE_KEY) {
          void queueArchiveChange(loadChatArchives).then(() => scheduleDebouncedRefresh(false))
        } else if (change.key === STORAGE_TODOS_KEY) {
          void queueTodoChange(loadTodos).then((ok) => {
            if (ok) broadcastTodos()
          })
        }
      })
    )

    const initialSnapshot = await refreshSnapshot({ forceL2: false, broadcast: true })
    reschedulePolling(initialSnapshot.preferences)
  }
}

function cleanupRuntime(runtime: RuntimeState): void {
  runtime.disposed = true
  if (runtime.pollTimer) {
    clearInterval(runtime.pollTimer)
    runtime.pollTimer = null
  }
  if (runtime.focusPollTimer) {
    clearInterval(runtime.focusPollTimer)
    runtime.focusPollTimer = null
  }
  if (runtime.focusSyncTimer) {
    clearTimeout(runtime.focusSyncTimer)
    runtime.focusSyncTimer = null
  }
  if (runtime.debounceTimer) {
    clearTimeout(runtime.debounceTimer)
    runtime.debounceTimer = null
  }
  for (const d of runtime.disposables) {
    try {
      d.dispose()
    } catch {
      // ignore dispose errors
    }
  }
  runtime.disposables = []
}

const defaultActivate = createWorkerActivation()

export default defaultActivate

export function deactivate(): void {
  if (activeRuntime) {
    cleanupRuntime(activeRuntime)
    activeRuntime = null
  }
}
