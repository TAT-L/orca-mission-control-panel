import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import vm from 'node:vm'
import { assert, describe, test } from 'orca/testing'
import { openProjectWorktreeChat, routeJumpTarget, type HostWorkspaceRecord, type NavigationHost, type ProjectChatOpenHost } from './navigation'

const WORKSPACES: HostWorkspaceRecord[] = [
  {
    id: 'folder:bot-assistant',
    kind: 'folder',
    name: '个人助理Bot',
    path: '/Users/demo/.orca/bots/bot-3',
    branch: null,
    hostId: 'local'
  },
  {
    id: 'repo:starshop-v2',
    kind: 'worktree',
    name: 'starshop-v2-redesign',
    path: '/Users/demo/orca/workspaces/starshop-web/starshop-v2-redesign',
    branch: 'refs/heads/feat/starshop-v2-redesign',
    hostId: 'local'
  }
]

describe('navigation', () => {
  test('prefers terminal.focus when chatId matches terminal list', async () => {
    const focused: string[] = []
    const opened: string[] = []
    const host: NavigationHost = {
      listWorkspaces: async () => WORKSPACES,
      listTerminals: async () => [
        { id: 'orca_session_id:122e6f88-8bf1', title: '总控面板插件' }
      ],
      focusTerminal: async (id) => {
        focused.push(id)
        return { focused: true }
      },
      openWorkspace: async (id) => {
        opened.push(id)
        return { opened: true }
      }
    }

    const res = await routeJumpTarget(
      {
        label: '个人助理Bot · 总控面板',
        botName: '个人助理Bot',
        chatId: '122e6f88-8bf1'
      },
      host
    )

    assert.equal(res.ok, true)
    assert.equal(res.method, 'terminal.focus')
    assert.deepEqual(focused, ['orca_session_id:122e6f88-8bf1'])
    assert.deepEqual(opened, [])
  })

  test('falls back safely to workspace.open when bot folder has no PTY terminals', async () => {
    const opened: string[] = []
    const host: NavigationHost = {
      listWorkspaces: async () => WORKSPACES,
      listTerminals: async () => [],
      focusTerminal: async () => ({ focused: false }),
      openWorkspace: async (id) => {
        opened.push(id)
        return { opened: true }
      }
    }

    const res = await routeJumpTarget(
      {
        label: '个人助理Bot · 方案拍板',
        botName: '个人助理Bot',
        chatId: 'missing-pty-chat'
      },
      host
    )

    assert.equal(res.ok, true)
    assert.equal(res.method, 'workspace.open')
    assert.equal(res.workspaceId, 'folder:bot-assistant')
    assert.ok(res.fallbackReason && res.fallbackReason.includes('结构化对话'))
    assert.deepEqual(opened, ['folder:bot-assistant'])
  })

  test('matches worktree by branch name and returns graceful error when unknown', async () => {
    const opened: string[] = []
    const host: NavigationHost = {
      listWorkspaces: async () => WORKSPACES,
      listTerminals: async () => [],
      focusTerminal: async () => ({ focused: false }),
      openWorkspace: async (id) => {
        opened.push(id)
        return { opened: true }
      }
    }

    const byBranch = await routeJumpTarget(
      { label: '商城分支', branch: 'feat/starshop-v2-redesign' },
      host
    )
    assert.equal(byBranch.ok, true)
    assert.equal(byBranch.workspaceId, 'repo:starshop-v2')

    const missing = await routeJumpTarget({ label: '不存在的工作区' }, host)
    assert.equal(missing.ok, false)
    assert.equal(missing.method, 'none')
  })

  test('prefers bot.chats.open when chatId + botName exist and falls back honestly on failure', async () => {
    const openChatCalls: Array<{ chatId: string; botName: string }> = []
    const openedWorkspaces: string[] = []
    let shouldFail = false

    const host: NavigationHost = {
      openBotChat: async (chatId, botName) => {
        openChatCalls.push({ chatId, botName })
        if (shouldFail) {
          return { ok: false, error: '个人助理Bot has no chat dead-chat' }
        }
        return {
          ok: true,
          bot: botName,
          chatId,
          title: '精准直达测试对话',
          focused: true
        }
      },
      listWorkspaces: async () => WORKSPACES,
      listTerminals: async () => [],
      focusTerminal: async () => ({ focused: false }),
      openWorkspace: async (id) => {
        openedWorkspaces.push(id)
        return { opened: true }
      }
    }

    // 1. Success path: focuses exact chat without falling back to workspace.open
    const exact = await routeJumpTarget(
      {
        label: '个人助理Bot · 精准直达测试对话',
        botName: '个人助理Bot',
        chatId: '122e6f88-8bf1-4868-9b8f-f5d1c9db57ef',
        chatTitle: '精准直达测试对话'
      },
      host
    )
    assert.equal(exact.ok, true)
    assert.equal(exact.method, 'bot.chats.open')
    assert.equal(exact.botName, '个人助理Bot')
    assert.equal(exact.chatId, '122e6f88-8bf1-4868-9b8f-f5d1c9db57ef')
    assert.equal(exact.chatTitle, '精准直达测试对话')
    assert.equal(exact.fallbackReason, undefined)
    assert.deepEqual(openedWorkspaces, [])

    // 2. Failure path: safely falls back to workspace.open with honest fallbackReason
    shouldFail = true
    const fallback = await routeJumpTarget(
      {
        label: '个人助理Bot · 失效对话',
        botName: '个人助理Bot',
        chatId: 'dead-chat'
      },
      host
    )
    assert.equal(fallback.ok, true)
    assert.equal(fallback.method, 'workspace.open')
    assert.equal(fallback.workspaceId, 'folder:bot-assistant')
    assert.ok(fallback.fallbackReason && fallback.fallbackReason.includes('具体对话切换回退'))
    assert.ok(fallback.fallbackReason && fallback.fallbackReason.includes('has no chat dead-chat'))
    assert.deepEqual(openedWorkspaces, ['folder:bot-assistant'])

    // 3. Pure workspace (no chatId) skips openBotChat completely
    const callsBefore = openChatCalls.length
    const pureWs = await routeJumpTarget({ label: '商城分支', branch: 'feat/starshop-v2-redesign' }, host)
    assert.equal(pureWs.ok, true)
    assert.equal(pureWs.method, 'workspace.open')
    assert.equal(openChatCalls.length, callsBefore)
  })

  test('returns strictly JSON-valid objects with zero undefined own-properties across all jump paths (v0.2.4)', async () => {
    const assertStrictJson = (val: unknown, path = '$'): void => {
      if (val === null) return
      const t = typeof val
      if (t === 'string' || t === 'boolean') return
      if (t === 'number') {
        assert.equal(Number.isFinite(val), true, `non-finite number at ${path}`)
        return
      }
      assert.equal(t, 'object', `non-JSON type ${t} at ${path}`)
      if (Array.isArray(val)) {
        val.forEach((el, idx) => assertStrictJson(el, `${path}[${idx}]`))
        return
      }
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        assert.notEqual(v, undefined, `undefined own-property ${path}.${k} violates Orca z.json()`)
        assertStrictJson(v, `${path}.${k}`)
      }
    }

    const host: NavigationHost = {
      openBotChat: async (chatId, botName) => ({
        ok: true,
        bot: botName,
        chatId,
        focused: true
      }),
      listWorkspaces: async () => WORKSPACES,
      listTerminals: async () => [],
      focusTerminal: async () => ({ focused: true }),
      openWorkspace: async () => ({ opened: true })
    }

    // 1. Exact screenshot repro: workspace.open with botName only (no chatId, no chatTitle, no fallbackReason)
    const wsOnly = await routeJumpTarget(
      { label: '个人助理Bot · 协办推进', botName: '个人助理Bot', workspaceName: '个人助理Bot' },
      host
    )
    assert.equal(wsOnly.ok, true)
    assert.equal(wsOnly.method, 'workspace.open')
    assertStrictJson(wsOnly)
    assert.equal('chatId' in wsOnly, false)
    assert.equal('chatTitle' in wsOnly, false)
    assert.equal('fallbackReason' in wsOnly, false)

    // 2. bot.chats.open with null workspaceId & missing title
    const chatOpen = await routeJumpTarget(
      { label: '个人助理Bot', workspaceId: null, botName: '个人助理Bot', chatId: 'chat-123' },
      host
    )
    assert.equal(chatOpen.ok, true)
    assert.equal(chatOpen.method, 'bot.chats.open')
    assertStrictJson(chatOpen)
    assert.equal('workspaceId' in chatOpen, false)
    assert.equal('chatTitle' in chatOpen, false)

    // 3. terminal.focus with null workspaceId
    const termFocus = await routeJumpTarget(
      { label: '个人助理Bot', workspaceId: null, terminalId: 'term-1' },
      host
    )
    assert.equal(termFocus.ok, true)
    assert.equal(termFocus.method, 'terminal.focus')
    assertStrictJson(termFocus)
    assert.equal('workspaceId' in termFocus, false)

    // 4. Error / malformed target path
    const invalid = await routeJumpTarget(null as unknown as Parameters<typeof routeJumpTarget>[0], host)
    assert.equal(invalid.ok, false)
    assert.equal(invalid.method, 'none')
    assertStrictJson(invalid)
  })

  test('opens a project worktree chat via L1 focus or CLI activate+switch and never calls bot chats open (v0.2.5)', async () => {
    const calls: string[] = []
    const host = (terminals: { id: string; title?: string }[]): ProjectChatOpenHost => ({
      openWorkspace: async (id) => {
        calls.push(`open:${id}`)
        return { opened: true }
      },
      listTerminals: async () => terminals,
      focusTerminal: async (id) => {
        calls.push(`focus:${id}`)
        return { focused: true }
      },
      activateWorktree: async (id) => {
        calls.push(`activate:${id}`)
        return { ok: true, worktreeId: id }
      },
      switchSessionTerminal: async (handle) => {
        calls.push(`switch:${handle}`)
        return { ok: true, terminal: handle }
      }
    })

    calls.length = 0
    const focused = await openProjectWorktreeChat(
      {
        workspaceId: 'wt:setup',
        worktreeId: 'repo::/tmp/runner',
        sessionId: '7b15236b-459d-4f8e-b265-bc46b8c4ea73',
        terminalId: 'orca_session_id:7b15236b-459d-4f8e-b265-bc46b8c4ea73'
      },
      host([{ id: 'orca_session_id:7b15236b-459d-4f8e-b265-bc46b8c4ea73', title: 'github 提需求' }])
    )
    assert.equal(focused.ok, true)
    assert.equal(focused.method, 'terminal.focus')
    assert.equal(calls.some((c) => c.startsWith('activate:') || c.startsWith('switch:')), false)
    assert.deepEqual(calls, ['open:wt:setup', 'focus:orca_session_id:7b15236b-459d-4f8e-b265-bc46b8c4ea73'])

    calls.length = 0
    const switched = await openProjectWorktreeChat(
      {
        workspaceId: 'wt:setup',
        worktreeId: 'repo::/tmp/runner',
        sessionId: '7c641ca3-23a7-4ff9-89d3-9b545d033832'
      },
      host([])
    )
    assert.equal(switched.ok, true)
    assert.equal(switched.method, 'worktree.activate')
    assert.equal(switched.terminalId, 'orca_session_id:7c641ca3-23a7-4ff9-89d3-9b545d033832')
    assert.deepEqual(calls, [
      'open:wt:setup',
      'activate:repo::/tmp/runner',
      'switch:orca_session_id:7c641ca3-23a7-4ff9-89d3-9b545d033832'
    ])
    assert.equal(JSON.stringify(switched).includes('navigate.jump'), false)

    calls.length = 0
    const nonPtyHost: ProjectChatOpenHost = {
      ...host([]),
      switchSessionTerminal: async (handle) => {
        calls.push(`switch:${handle}`)
        throw new Error('terminal_unsupported_for_agent_session')
      }
    }
    const activatedFallback = await openProjectWorktreeChat(
      {
        workspaceId: 'wt:setup',
        worktreeId: 'repo::/tmp/runner',
        sessionId: '7c641ca3-23a7-4ff9-89d3-9b545d033832'
      },
      nonPtyHost
    )
    assert.equal(activatedFallback.ok, true)
    assert.equal(activatedFallback.method, 'worktree.activate')
    assert.equal(activatedFallback.focused, false)
    assert.equal(activatedFallback.sessionId, '7c641ca3-23a7-4ff9-89d3-9b545d033832')
    assert.equal(JSON.stringify(activatedFallback).includes('navigate.jump'), false)

    const wsOnlyHost: ProjectChatOpenHost = {
      ...host([]),
      activateWorktree: async () => {
        throw new Error('worktree activate failed')
      },
      switchSessionTerminal: async () => {
        throw new Error('terminal_unsupported_for_agent_session')
      }
    }
    const wsFallback = await openProjectWorktreeChat(
      {
        workspaceId: 'wt:setup',
        worktreeId: 'repo::/tmp/runner',
        sessionId: '7c641ca3-23a7-4ff9-89d3-9b545d033832'
      },
      wsOnlyHost
    )
    assert.equal(wsFallback.ok, true)
    assert.equal(wsFallback.method, 'workspace.open')
    assert.equal(wsFallback.focused, false)

    calls.length = 0
    const chatHost: ProjectChatOpenHost = {
      ...host([]),
      switchSessionTerminal: async (handle) => {
        calls.push(`switch:${handle}`)
        throw new Error('terminal_unsupported_for_agent_session')
      },
      revealAgentSession: async (id) => {
        calls.push(`reveal:${id}`)
        return {
          ok: true,
          sessionId: id,
          workspaceId: 'repo::/tmp/runner',
          agent: 'codex',
          readable: true
        }
      }
    }
    const revealed = await openProjectWorktreeChat(
      {
        workspaceId: 'wt:setup',
        worktreeId: 'repo::/tmp/runner',
        sessionId: '7c641ca3-23a7-4ff9-89d3-9b545d033832'
      },
      chatHost
    )
    assert.equal(revealed.ok, true)
    assert.equal(revealed.method, 'agentSession.reveal')
    assert.equal(revealed.focused, true)
    assert.equal(revealed.sessionId, '7c641ca3-23a7-4ff9-89d3-9b545d033832')
    assert.equal(calls.includes('reveal:7c641ca3-23a7-4ff9-89d3-9b545d033832'), true)
    assert.equal(JSON.stringify(revealed).includes('navigate.jump'), false)

    const unfocusedHost: ProjectChatOpenHost = {
      ...host([]),
      switchSessionTerminal: async () => {
        throw new Error('terminal_unsupported_for_agent_session')
      },
      revealAgentSession: async (id) => ({
        ok: true,
        sessionId: id,
        workspaceId: 'repo::/tmp/runner',
        agent: 'codex',
        focused: false
      })
    }
    const unfocused = await openProjectWorktreeChat(
      {
        workspaceId: 'wt:setup',
        worktreeId: 'repo::/tmp/runner',
        sessionId: '7c641ca3-23a7-4ff9-89d3-9b545d033832'
      },
      unfocusedHost
    )
    assert.equal(unfocused.ok, true)
    assert.equal(unfocused.method, 'agentSession.reveal')
    assert.equal(unfocused.focused, false)
  })

  test('buildJumpFallbackHint quotes and sanitizes both chatId and botName safely (P2-1)', () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const panelSrc = readFileSync(join(here, 'panel.js'), 'utf8')
    const makeEl = () => ({
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      dataset: {},
      style: {},
      addEventListener() {},
      setAttribute() {},
      focus() {},
      textContent: '',
      innerHTML: '',
      value: ''
    })
    const doc = {
      documentElement: makeEl(),
      getElementById: () => makeEl(),
      querySelectorAll: () => [],
      addEventListener() {}
    }
    const win: Record<string, unknown> = {}
    const sandbox = { window: win, document: doc, navigator: {}, setTimeout, clearTimeout }
    vm.runInNewContext(panelSrc, sandbox)
    const hook = win.__MC_PANEL__ as { buildJumpFallbackHint: (t: unknown) => string }
    assert.equal(panelSrc.includes("request('projectChat.open'"), true)
    assert.equal(panelSrc.includes('笔记 ↗'), false)
    assert.equal(panelSrc.includes('Obsidian P0'), false)
    assert.equal(panelSrc.includes('Obsidian 主线'), false)
    assert.equal(typeof hook.buildJumpFallbackHint, 'function')

    assert.equal(
      hook.buildJumpFallbackHint({ chatId: '8a499ca3-31a3', botName: '编程Bot' }),
      "orca bot chats open '8a499ca3-31a3' --bot '编程Bot' --focus"
    )
    assert.equal(
      hook.buildJumpFallbackHint({
        chatId: "  chat id'123\n\t ",
        botName: "  个人'助理\tBot  "
      }),
      "orca bot chats open 'chatid'\\''123' --bot '个人'\\''助理 Bot' --focus"
    )
  })
})
