import type { JumpResult, JumpTarget, ProjectChatOpenResult } from './protocol'

export type HostWorkspaceRecord = {
  id: string
  kind: 'worktree' | 'folder'
  name: string
  project?: string | null
  projectId?: string | null
  path: string
  branch: string | null
  hostId: string | null
  status?: {
    state: 'working' | 'permission' | 'done' | 'active' | 'inactive'
    unread: boolean
    terminalCount: number
    lastActivityAt: number | null
  }
}

export type HostTerminalRecord = {
  id: string
  title?: string
}

export type OpenBotChatResult = {
  ok: boolean
  bot?: string
  chatId?: string
  title?: string
  focused?: boolean
  error?: string
}

export type NavigationHost = {
  listWorkspaces(): Promise<HostWorkspaceRecord[]>
  listTerminals(workspaceId: string): Promise<HostTerminalRecord[]>
  focusTerminal(terminalId: string): Promise<{ focused: boolean }>
  openWorkspace(workspaceId: string): Promise<{ opened: true }>
  openBotChat?(chatId: string, botName: string): Promise<OpenBotChatResult>
}

export type ProjectChatOpenHost = {
  openWorkspace(workspaceId: string): Promise<{ opened: true }>
  listTerminals(workspaceId: string): Promise<HostTerminalRecord[]>
  focusTerminal(terminalId: string): Promise<{ focused: boolean }>
  activateWorktree(worktreeId: string): Promise<unknown>
  switchSessionTerminal(sessionHandle: string): Promise<unknown>
  revealAgentSession?(sessionId: string): Promise<unknown>
}

export type ProjectChatOpenInput = {
  workspaceId?: string | null
  worktreeId?: string | null
  sessionId?: string | null
  terminalId?: string | null
}

function norm(value: string | null | undefined): string {
  return (value || '').trim().toLowerCase()
}

function stripRefsPrefix(branch: string | null | undefined): string {
  return norm(branch).replace(/^refs\/heads\//, '')
}

export function matchWorkspaceForTarget(
  target: JumpTarget,
  workspaces: readonly HostWorkspaceRecord[]
): HostWorkspaceRecord | null {
  if (workspaces.length === 0) return null

  if (target.workspaceId) {
    const exactId = workspaces.find((w) => w.id === target.workspaceId)
    if (exactId) return exactId
  }

  const candidateNames = [target.botName, target.workspaceName, target.label]
    .map(norm)
    .filter(Boolean)

  for (const name of candidateNames) {
    const exactName = workspaces.find((w) => norm(w.name) === name)
    if (exactName) return exactName
  }

  if (target.branch) {
    const wantBranch = stripRefsPrefix(target.branch)
    if (wantBranch) {
      const byBranch = workspaces.find(
        (w) => stripRefsPrefix(w.branch) === wantBranch || norm(w.name) === wantBranch
      )
      if (byBranch) return byBranch
    }
  }

  // Fuzzy prefix/substring match (e.g. "个人助理Bot · 方案拍板" -> workspace "个人助理Bot")
  for (const name of candidateNames) {
    const byContained = workspaces.find((w) => {
      const wn = norm(w.name)
      return wn.length >= 2 && (name.includes(wn) || wn.includes(name))
    })
    if (byContained) return byContained
  }

  // Fallback to 个人助理Bot if target mentions 主人/助理
  if (candidateNames.some((n) => n.includes('主人') || n.includes('助理'))) {
    const assistant = workspaces.find((w) => norm(w.name).includes('个人助理'))
    if (assistant) return assistant
  }

  return null
}

export function matchTerminalForTarget(
  target: JumpTarget,
  terminals: readonly HostTerminalRecord[]
): HostTerminalRecord | null {
  if (terminals.length === 0) return null

  if (target.terminalId) {
    const exact = terminals.find((t) => t.id === target.terminalId)
    if (exact) return exact
  }

  if (target.chatId) {
    const cid = norm(target.chatId)
    const exactSession = terminals.find((t) => {
      const tid = norm(t.id)
      return tid === cid || tid === `orca_session_id:${cid}` || tid.includes(cid)
    })
    if (exactSession) return exactSession
  }

  if (target.chatTitle) {
    const wantTitle = norm(target.chatTitle)
    if (wantTitle.length >= 2) {
      const exactTitle = terminals.find((t) => norm(t.title) === wantTitle)
      if (exactTitle) return exactTitle

      const fuzzyTitle = terminals.find((t) => {
        const tt = norm(t.title)
        return tt.length >= 2 && (tt.includes(wantTitle) || wantTitle.includes(tt))
      })
      if (fuzzyTitle) return fuzzyTitle
    }
  }

  return null
}

function formatFallbackError(raw: string | null | undefined): string {
  const cleaned = (raw || '').replace(/\s+/g, ' ').trim()
  if (!cleaned) return '无法聚焦指定对话'
  return cleaned.length > 90 ? `${cleaned.slice(0, 89)}…` : cleaned
}

function buildJumpResult(fields: {
  ok: boolean
  method: JumpResult['method']
  workspaceId?: string | null
  workspaceName?: string | null
  botName?: string | null
  chatId?: string | null
  chatTitle?: string | null
  terminalId?: string | null
  fallbackReason?: string | null
  error?: string | null
}): JumpResult {
  const out: JumpResult = {
    ok: Boolean(fields.ok),
    method: fields.method
  }
  if (typeof fields.workspaceId === 'string' && fields.workspaceId.trim()) {
    out.workspaceId = fields.workspaceId.trim()
  }
  if (typeof fields.workspaceName === 'string' && fields.workspaceName.trim()) {
    out.workspaceName = fields.workspaceName.trim()
  }
  if (typeof fields.botName === 'string' && fields.botName.trim()) {
    out.botName = fields.botName.trim()
  }
  if (typeof fields.chatId === 'string' && fields.chatId.trim()) {
    out.chatId = fields.chatId.trim()
  }
  if (typeof fields.chatTitle === 'string' && fields.chatTitle.trim()) {
    out.chatTitle = fields.chatTitle.trim()
  }
  if (typeof fields.terminalId === 'string' && fields.terminalId.trim()) {
    out.terminalId = fields.terminalId.trim()
  }
  if (typeof fields.fallbackReason === 'string' && fields.fallbackReason.trim()) {
    out.fallbackReason = fields.fallbackReason.trim()
  }
  if (typeof fields.error === 'string' && fields.error.trim()) {
    out.error = fields.error.trim()
  }
  return out
}

function cleanId(value: string | null | undefined): string {
  return (value || '').trim()
}

function errorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error || '')
  return raw.replace(/\s+/g, ' ').trim().slice(0, 180)
}

function sessionHandleFor(input: ProjectChatOpenInput): string {
  const explicit = cleanId(input.terminalId)
  if (/^orca_session_id:[A-Za-z0-9][A-Za-z0-9-]{7,80}$/.test(explicit)) return explicit
  const sessionId = cleanId(input.sessionId)
  if (/^[A-Za-z0-9][A-Za-z0-9-]{7,80}$/.test(sessionId)) return `orca_session_id:${sessionId}`
  return ''
}

function bareAgentSessionId(input: ProjectChatOpenInput): string {
  const raw = cleanId(input.sessionId) || cleanId(input.terminalId).replace(/^orca_session_id:/, '')
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw) ? raw : ''
}

function revealFocused(value: unknown): boolean {
  if (!value || typeof value !== 'object') return true
  const record = value as { focused?: unknown; result?: { focused?: unknown } }
  if (typeof record.focused === 'boolean') return record.focused
  if (typeof record.result?.focused === 'boolean') return record.result.focused
  return true
}

function revealSucceeded(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const record = value as { ok?: unknown; sessionId?: unknown; result?: { ok?: unknown; sessionId?: unknown } }
  if (record.ok === true && typeof record.sessionId === 'string') return true
  return record.ok === true && record.result?.ok === true && typeof record.result.sessionId === 'string'
}

/**
 * Open a project-worktree owner conversation.
 * Never calls `navigate.jump` or `orca bot chats open`.
 * Prefers L1 workspace.open + terminal.focus. Structured project chats have no
 * PTY, so `terminal switch` cannot address them. When revealAgentSession is
 * provided, falls through to `agentSession.reveal` to open the exact chat tab.
 */
export async function openProjectWorktreeChat(
  input: ProjectChatOpenInput,
  host: ProjectChatOpenHost
): Promise<ProjectChatOpenResult> {
  const workspaceId = cleanId(input?.workspaceId)
  const worktreeId = cleanId(input?.worktreeId)
  const sessionId = cleanId(input?.sessionId)
  const sessionHandle = sessionHandleFor(input || {})

  if (!workspaceId && !worktreeId) {
    return { ok: false, method: 'none', error: '缺少项目工作树标识' }
  }
  if (!sessionHandle) {
    return { ok: false, method: 'none', error: '缺少项目对话会话标识', ...(workspaceId ? { workspaceId } : {}), ...(worktreeId ? { worktreeId } : {}) }
  }

  let l1Opened = false
  if (workspaceId) {
    try {
      await host.openWorkspace(workspaceId)
      l1Opened = true
      const listed = await host.listTerminals(workspaceId)
      const matched = matchTerminalForTarget(
        { label: sessionHandle, chatId: sessionId || null, terminalId: sessionHandle },
        Array.isArray(listed) ? listed : []
      )
      if (matched) {
        const focusRes = await host.focusTerminal(matched.id)
        if (focusRes?.focused) {
          return {
            ok: true,
            method: 'terminal.focus',
            workspaceId,
            ...(worktreeId ? { worktreeId } : {}),
            ...(sessionId ? { sessionId } : {}),
            terminalId: matched.id,
            focused: true
          }
        }
      }
    } catch {
      // Structured agent tabs often have no PTY handle; fall through to CLI.
    }
  }

  let activate: unknown = null
  let switched: unknown = null
  const errors: string[] = []
  if (worktreeId) {
    try {
      activate = await host.activateWorktree(worktreeId)
    } catch (error) {
      errors.push(errorText(error) || 'worktree activate 失败')
    }
  }
  try {
    switched = await host.switchSessionTerminal(sessionHandle)
  } catch (error) {
    errors.push(errorText(error) || 'terminal switch 失败')
  }

  if (switched !== null && errors.length === 0) {
    return {
      ok: true,
      method: 'worktree.activate',
      ...(workspaceId ? { workspaceId } : {}),
      ...(worktreeId ? { worktreeId } : {}),
      ...(sessionId ? { sessionId } : {}),
      terminalId: sessionHandle,
      focused: true,
      activate,
      switched,
      ...(l1Opened ? {} : { fallbackReason: 'L1 终端列表无此结构化对话，已改走 worktree activate + terminal switch' })
    }
  }

  const bareSession = bareAgentSessionId(input || {})
  if (host.revealAgentSession && bareSession) {
    try {
      const revealed = await host.revealAgentSession(bareSession)
      if (revealSucceeded(revealed)) {
        const focused = revealFocused(revealed)
        return {
          ok: true,
          method: 'agentSession.reveal',
          ...(workspaceId ? { workspaceId } : {}),
          ...(worktreeId ? { worktreeId } : {}),
          sessionId: bareSession,
          terminalId: sessionHandle,
          focused,
          activate,
          switched,
          revealed,
          fallbackReason: focused
            ? '项目对话是结构化聊天标签，已切换并聚焦到目标对话'
            : '已重新打开项目对话标签，但未确认桌面端已切换到该标签'
        }
      }
      errors.push('agentSession.reveal 未打开该对话')
    } catch (error) {
      errors.push(errorText(error) || 'agentSession.reveal 失败')
    }
  }

  if ((activate !== null || l1Opened) && !switched) {
    return {
      ok: true,
      method: activate !== null ? 'worktree.activate' : 'workspace.open',
      ...(workspaceId ? { workspaceId } : {}),
      ...(worktreeId ? { worktreeId } : {}),
      ...(sessionId ? { sessionId } : {}),
      terminalId: sessionHandle,
      focused: false,
      activate,
      switched,
      fallbackReason: errors[0] || '已打开项目工作树，但未能切换到具体对话标签',
      error: errors[0]
    }
  }

  return {
    ok: false,
    method: 'none',
    ...(workspaceId ? { workspaceId } : {}),
    ...(worktreeId ? { worktreeId } : {}),
    ...(sessionId ? { sessionId } : {}),
    terminalId: sessionHandle,
    activate,
    switched,
    error: errors.join('；') || '未能打开项目工作树对话'
  }
}

export async function routeJumpTarget(
  target: JumpTarget,
  host: NavigationHost
): Promise<JumpResult> {
  if (!target || typeof target !== 'object') {
    return buildJumpResult({
      ok: false,
      method: 'none',
      error: '缺少有效的跳转目标参数'
    })
  }

  // 1. Prefer native `orca bot chats open <chatId> --bot <botName> --focus` when chatId + botName exist
  let chatOpenFallback: string | undefined
  const safeChatId = typeof target.chatId === 'string' ? target.chatId.trim() : ''
  const safeBotName = typeof target.botName === 'string' ? target.botName.trim() : ''
  if (safeChatId && safeBotName && typeof host.openBotChat === 'function') {
    try {
      const openRes = await host.openBotChat(safeChatId, safeBotName)
      if (openRes && openRes.ok && openRes.focused !== false) {
        return buildJumpResult({
          ok: true,
          method: 'bot.chats.open',
          workspaceId: target.workspaceId,
          workspaceName: openRes.bot || target.workspaceName || safeBotName,
          botName: openRes.bot || safeBotName,
          chatId: openRes.chatId || safeChatId,
          chatTitle: openRes.title || target.chatTitle
        })
      }
      chatOpenFallback = `具体对话切换回退：${formatFallbackError(
        openRes?.error || (openRes?.focused === false ? '目标对话标签未获得焦点' : '对话打开未成功')
      )}`
    } catch (error) {
      chatOpenFallback = `具体对话切换回退：${formatFallbackError(
        error instanceof Error ? error.message : String(error)
      )}`
    }
  }

  // 2. Direct terminalId attempt if provided and no workspace lookup needed first
  if (target.terminalId) {
    try {
      const focusRes = await host.focusTerminal(target.terminalId)
      if (focusRes?.focused) {
        return buildJumpResult({
          ok: true,
          method: 'terminal.focus',
          terminalId: target.terminalId,
          workspaceId: target.workspaceId,
          workspaceName: target.workspaceName ?? target.botName ?? target.label
        })
      }
    } catch {
      // Fall through to workspace lookup & safe fallback
    }
  }

  // 3. Resolve workspace via L1 workspace.list
  let workspaces: HostWorkspaceRecord[] = []
  try {
    const listed = await host.listWorkspaces()
    workspaces = Array.isArray(listed) ? listed : []
  } catch (error) {
    return buildJumpResult({
      ok: false,
      method: 'none',
      error: error instanceof Error ? error.message : String(error)
    })
  }

  const ws = matchWorkspaceForTarget(target, workspaces)
  if (!ws) {
    return buildJumpResult({
      ok: false,
      method: 'none',
      error: chatOpenFallback
        ? `未找到对应工作区（${chatOpenFallback}）`
        : `未在当前 Orca 工作区中找到「${target.label || target.botName || target.workspaceName || '目标'}」`
    })
  }

  // 4. Try precise terminal.focus when chat/terminal hints are present
  let fallbackReason: string | undefined = chatOpenFallback
  if (target.chatId || target.chatTitle || target.terminalId) {
    try {
      const terminals = await host.listTerminals(ws.id)
      const matched = matchTerminalForTarget(target, Array.isArray(terminals) ? terminals : [])
      if (matched) {
        const focusRes = await host.focusTerminal(matched.id)
        if (focusRes?.focused) {
          return buildJumpResult({
            ok: true,
            method: 'terminal.focus',
            workspaceId: ws.id,
            workspaceName: ws.name,
            terminalId: matched.id
          })
        }
        if (!fallbackReason) {
          fallbackReason = '目标终端未获得焦点，已回退至 workspace.open'
        }
      } else if (!fallbackReason) {
        fallbackReason =
          !Array.isArray(terminals) || terminals.length === 0
            ? '当前工作区为结构化对话（无独立 PTY 终端句柄），已定位至工作区'
            : '未匹配到指定子终端，已安全回退至工作区'
      }
    } catch {
      if (!fallbackReason) {
        fallbackReason = '查询终端列表失败，已安全回退至工作区'
      }
    }
  }

  // 5. Safe fallback to workspace.open
  try {
    await host.openWorkspace(ws.id)
    return buildJumpResult({
      ok: true,
      method: 'workspace.open',
      workspaceId: ws.id,
      workspaceName: ws.name,
      botName: target.botName,
      chatId: target.chatId,
      chatTitle: target.chatTitle,
      fallbackReason
    })
  } catch (error) {
    return buildJumpResult({
      ok: false,
      method: 'none',
      workspaceId: ws.id,
      workspaceName: ws.name,
      error: error instanceof Error ? error.message : String(error)
    })
  }
}
