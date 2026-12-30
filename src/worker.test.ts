import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, describe, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import { OrcaCliReadOnlyRunner } from './cli-runner'
import { ObsidianReadOnlyReader } from './obsidian-parser'
import { createWorkerActivation, deactivate, parsePreferences, sanitizeJsonValue } from './worker'

let worker: TestWorker | undefined

afterEach(async () => {
  if (worker) {
    await worker.deactivate()
    worker = undefined
  }
})

function createMockWorkspaces() {
  return {
    workspaces: [
      {
        id: 'folder:assistant',
        kind: 'folder',
        name: '个人助理Bot',
        path: '/Users/demo/.orca/bots/bot-3',
        branch: null,
        hostId: 'local',
        status: { state: 'done', unread: true, terminalCount: 1, lastActivityAt: 1000 }
      },
      {
        id: 'folder:coder',
        kind: 'folder',
        name: '编程Bot',
        path: '/Users/demo/.orca/bots/bot-4',
        branch: null,
        hostId: 'local',
        status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: 1200 }
      }
    ],
    truncated: false
  }
}

async function mountArchiveWorker(): Promise<TestWorker> {
  const cliRunner = new OrcaCliReadOnlyRunner({ binaryPath: '/mock/orca' })
  cliRunner.collectAll = async () => ({
    ok: true,
    latencyMs: 0,
    bots: [{ id: 'b1', name: '个人助理Bot', agent: 'codex', paused: false }],
    items: [],
    chatsByBot: {
      个人助理Bot: ['a', 'b', 'working', 'permission'].map((id) => ({
        id, title: `对话 ${id}`, lastAsked: '进度如何', lastSaid: '已回复', lastActivityAt: 1000
      }))
    },
    projectWorktrees: [{
      bot: true,
      agents: ['working', 'permission'].map((state) => ({ orcaSessionId: state, state }))
    }]
  })
  worker = await mountWorker({
    default: createWorkerActivation({ cliRunner, now: () => 2000, enablePolling: false }),
    deactivate
  })
  return worker
}

function assertStrictJson(val: unknown, path = '$'): void {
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

describe('worker integration (v0.2.0)', () => {
  test('aggregates single-source tasks, handles obsidian.openPlan allowlist, routes jumps, and updates statusBar with zero refusals', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-worker-obs-'))
    const planFile = join(dir, '工作与生活待办计划.md')
    await writeFile(planFile, '## 本周聚焦\n- [ ] **内容工坊**：敲定发布时间\n', 'utf8')

    try {
      const cliRunner = new OrcaCliReadOnlyRunner({
        binaryPath: '/mock/orca',
        execImpl: async (_file, args) => {
          if (args[1] === 'list') {
            return {
              stdout: JSON.stringify({
                ok: true,
                result: {
                  bots: [
                    { id: 'b1', name: '个人助理Bot', agent: 'antigravity', paused: false, chats: { count: 1 } },
                    { id: 'b2', name: '编程Bot', agent: 'antigravity', paused: false, chats: { count: 1 } }
                  ]
                }
              }),
              stderr: ''
            }
          }
          if (args[1] === 'item' && args[2] === 'list') {
            const isAssistant = args[4] === '个人助理Bot'
            return {
              stdout: JSON.stringify({
                ok: true,
                result: {
                  items: isAssistant
                    ? [
                        {
                          number: 2,
                          status: 'needs_you',
                          title: '商城登录页方向拍板',
                          owner: { name: '个人助理Bot' },
                          chat: { id: 'chat-starshop', title: '商城拍板' },
                          question: { text: '请选择最终登录页方案' },
                          lastActivityAt: 1500
                        }
                      ]
                    : []
                }
              }),
              stderr: ''
            }
          }
          if (args[1] === 'item' && args[2] === 'show') {
            return {
              stdout: JSON.stringify({
                ok: true,
                result: {
                  item: { number: 2, status: 'needs_you', title: '商城登录页方向拍板' },
                  events: [
                    { id: 'e1', kind: 'made', at: 1000 },
                    { id: 'e2', kind: 'status', data: { to: 'needs_you' }, at: 1500 }
                  ]
                }
              }),
              stderr: ''
            }
          }
          if (args[1] === 'chats' && args[2] === 'open') {
            return {
              stdout: JSON.stringify({
                ok: true,
                result: {
                  bot: args[5],
                  chatId: args[3],
                  sessionId: args[3],
                  title: '商城拍板',
                  focused: true
                }
              }),
              stderr: ''
            }
          }
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                bot: args[3],
                chats: [{ id: 'chat-starshop', title: '商城拍板', lastActivityAt: 1500, home: false }]
              }
            }),
            stderr: ''
          }
        }
      })

      const openedUris: string[] = []
      const host = mockHost({
        settings: { obsidianPlanPath: planFile },
        results: {
          'workspace.list': createMockWorkspaces(),
          'project.list': { projects: [], truncated: false },
          'automation.list': { automations: [], truncated: false },
          'workspace.readContext': null,
          'terminal.list': { terminals: [{ id: 'orca_session_id:chat-starshop', title: '商城拍板' }], truncated: false },
          'terminal.focus': { focused: true },
          'workspace.open': { opened: true },
          'commands.run': { ran: true }
        }
      })

      worker = await mountWorker(
        {
          default: createWorkerActivation({
            cliRunner,
            obsidianOpenerDeps: {
              platform: 'darwin',
              execOpen: async (_bin, args) => {
                openedUris.push(args[0])
              }
            },
            now: () => 2000,
            enablePolling: false
          }),
          deactivate
        },
        { host }
      )

      const snap = await worker.request('snapshot.get', {})
      assert.equal(snap.mode, 'full')
      assert.equal(snap.metrics.total, 1)
      assert.equal(snap.metrics.decision, 1)
      assert.equal(snap.tasks.some((t) => t.sourceType === 'obsidian'), false)
      assert.equal(snap.metrics.wsRunning, 1)
      assert.equal(snap.metrics.wsUnread, 1)
      assert.ok(host.callsOf('statusBar.update').length >= 1)

      // Obsidian RPC opens allowlisted file and blocks arbitrary path
      const obsOk = await worker.request('obsidian.openPlan', { path: planFile })
      assert.equal(obsOk.ok, true)
      assert.equal(obsOk.method, 'obsidian-uri')
      assert.equal(openedUris.length, 1)
      assert.ok(openedUris[0].startsWith('obsidian://open?path='))

      const obsBlocked = await worker.request('obsidian.openPlan', { path: '/etc/hosts' })
      assert.equal(obsBlocked.ok, false)

      // Secondary button routes cleanly to 个人助理Bot workspace
      const asstJump = await worker.request('navigate.jump', { target: snap.assistantTarget })
      assert.equal(asstJump.ok, true)
      assert.equal(asstJump.workspaceId, 'folder:assistant')

      // Precise bot.chats.open routing for Orca task with chatId + botName
      const jumpRes = await worker.request('navigate.jump', {
        target: { label: '商城拍板', botName: '个人助理Bot', chatId: 'chat-starshop', chatTitle: '商城拍板' }
      })
      assert.equal(jumpRes.ok, true)
      assert.equal(jumpRes.method, 'bot.chats.open')
      assert.equal(jumpRes.botName, '个人助理Bot')
      assert.equal(jumpRes.chatId, 'chat-starshop')

      // Command toggles right sidebar
      const cmdText = await worker.command('mission-control.toggle')
      assert.equal(typeof cmdText, 'string')
      assert.equal(host.callsOf('commands.run').length, 1)

      await worker.emit('agent.status.changed', {
        workspaceId: 'folder:coder',
        paneKey: 'pane-1',
        state: 'done',
        receivedAt: 2100
      })

      assert.deepEqual(worker.refusals, [])
    } finally {
      await rm(planFile, { force: true })
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('skips Obsidian when path cleared, honors L2 disable, and validates bot.loadChats', async () => {
    assert.equal(parsePreferences({ obsidianPlanPath: '' }).obsidianPlanPath, '')
    assert.equal(parsePreferences(undefined).obsidianPlanPath, '')
    assert.equal(parsePreferences(undefined).projectAliasRules, '')
    assert.equal(parsePreferences({ l2RefreshIntervalSec: 10 }).l2RefreshIntervalSec, 10)
    assert.equal(parsePreferences(undefined).showSourceBadges, false)

    const readPaths: string[] = []
    const obsidianReader = new ObsidianReadOnlyReader()
    const origRead = obsidianReader.readPlan.bind(obsidianReader)
    obsidianReader.readPlan = async (p: string) => {
      readPaths.push(p)
      return origRead(p)
    }

    const cliRunner = new OrcaCliReadOnlyRunner({
      binaryPath: '/mock/orca',
      execImpl: async () => ({ stdout: JSON.stringify({ ok: true, result: { bots: [], items: [], chats: [] } }), stderr: '' })
    })

    const host = mockHost({
      settings: { obsidianPlanPath: '', l2Enabled: true },
      results: {
        'workspace.list': createMockWorkspaces(),
        'project.list': { projects: [], truncated: false },
        'automation.list': { automations: [], truncated: false },
        'workspace.readContext': null,
        'terminal.list': { terminals: [] },
        'workspace.open': { opened: true }
      }
    })

    worker = await mountWorker(
      {
        default: createWorkerActivation({
          cliRunner,
          obsidianReader,
          now: () => 2000,
          enablePolling: false
        }),
        deactivate
      },
      { host }
    )

    const snap = await worker.request('snapshot.get', {})
    assert.equal(snap.preferences.obsidianPlanPath, '')
    assert.equal(snap.l2Status.obsidianAvailable, false)
    assert.equal(readPaths.length, 0)
    assert.equal(snap.tasks.some((t) => t.sourceType === 'obsidian'), false)

    const badFlag = await worker.request('bot.loadChats', { botName: '--all' })
    assert.equal(badFlag.ok, false)
    assert.deepEqual(worker.refusals, [])
  })

  test('persists chatTask.setArchived to storage:own and supports restore + auto-reactivation', async () => {
    const now = 1_800_000_000_000
    let chatLastAt = now - 60_000
    const cliRunner = new OrcaCliReadOnlyRunner({
      binaryPath: '/mock/orca',
      execImpl: async (_file, args) => {
        if (args[1] === 'list') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: { bots: [{ id: 'b1', name: '个人助理Bot', agent: 'antigravity', paused: false }] }
            }),
            stderr: ''
          }
        }
        if (args[1] === 'item' && args[2] === 'list') {
          return { stdout: JSON.stringify({ ok: true, result: { items: [] } }), stderr: '' }
        }
        if (args[1] === 'chats' && args[2] === 'open') {
          return {
            stdout: JSON.stringify({
              ok: false,
              error: { code: 'invalid_argument', message: '个人助理Bot has no chat ' + args[3] }
            }),
            stderr: ''
          }
        }
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              bot: '个人助理Bot',
              chats: [
                {
                  id: 'chat-short-sound',
                  title: '现在的orca没有提示音，看看什么原因',
                  lastAsked: '看看什么原因',
                  lastSaid: '检查系统提醒音量',
                  lastActivityAt: chatLastAt,
                  home: false,
                  closed: false
                }
              ]
            }
          }),
          stderr: ''
        }
      }
    })

    const host = mockHost({
      settings: { obsidianPlanPath: '', l2Enabled: true },
      results: {
        'workspace.list': createMockWorkspaces(),
        'project.list': { projects: [], truncated: false },
        'automation.list': { automations: [], truncated: false },
        'workspace.readContext': null,
        'terminal.list': { terminals: [] },
        'workspace.open': { opened: true }
      }
    })

    worker = await mountWorker(
      {
        default: createWorkerActivation({
          cliRunner,
          now: () => now,
          enablePolling: false
        }),
        deactivate
      },
      { host }
    )

    const initial = await worker.request('snapshot.get', {})
    const chatTask = initial.tasks.find((t) => t.sourceType === 'chat' && t.chatId === 'chat-short-sound')
    assert.ok(chatTask)
    assert.equal(chatTask.status, 'running')
    assert.equal(initial.metrics.running, 1)

    // Archive via RPC (persists to storage:own)
    const archivedRes = await worker.request('chatTask.setArchived', {
      chatId: 'chat-short-sound',
      archived: true,
      lastActivityAt: chatLastAt
    })
    assert.equal(archivedRes.ok, true)
    assert.equal(archivedRes.snapshot.metrics.done, 1)
    assert.equal(archivedRes.snapshot.metrics.running, 0)
    assert.ok(host.callsOf('storage.set').length >= 1)

    // Restore via RPC
    const restoredRes = await worker.request('chatTask.setArchived', {
      chatId: 'chat-short-sound',
      archived: false
    })
    assert.equal(restoredRes.ok, true)
    assert.equal(restoredRes.snapshot.metrics.running, 1)

    // Invalid chatId rejected gracefully
    const badRes = await worker.request('chatTask.setArchived', { chatId: '   ', archived: true })
    assert.equal(badRes.ok, false)

    // When bot chats open fails, navigate.jump falls back safely to workspace.open with honest reason
    const failJump = await worker.request('navigate.jump', {
      target: { label: '个人助理Bot · 失效对话', botName: '个人助理Bot', chatId: 'missing-chat' }
    })
    assert.equal(failJump.ok, true)
    assert.equal(failJump.method, 'workspace.open')
    assert.ok(failJump.fallbackReason && failJump.fallbackReason.includes('具体对话切换回退'))

    // bot.loadChats applies the same v0.2.3 subchat dedup & cap
    const loadedChats = await worker.request('bot.loadChats', { botName: '个人助理Bot' })
    assert.equal(loadedChats.ok, true)
    assert.equal(loadedChats.chats.length, 1)
    assert.equal(loadedChats.chats[0]?.id, 'chat-short-sound')
    assert.deepEqual(worker.refusals, [])
  })

  test('archive only reports success after a confirmed save and preserves active conversations', async () => {
    const instance = await mountArchiveWorker()
    for (const chatId of ['working', 'permission']) {
      const result = await instance.request('chatTask.setArchived', { chatId, archived: true })
      assert.equal(result.ok, false)
      assert.equal(result.archived, false)
    }
    const stale = await instance.request('chatTask.setArchived', { chatId: 'a', archived: true, lastActivityAt: 999 })
    assert.equal(stale.ok, false)
    assert.ok(stale.error?.includes('新动态'))
    assert.equal(instance.host.callsOf('storage.set').length, 0)
    await instance.request('chatTask.setArchived', { chatId: 'a', archived: true })
    instance.host.respond('storage.set', () => { throw new Error('save failed') })
    const failed = await instance.request('chatTask.setArchived', { chatId: 'a', archived: false })
    assert.equal(failed.ok, false)
    assert.ok(failed.error?.includes('无法保存'))
    assert.equal(failed.archived, true)
    assert.equal(failed.snapshot.metrics.done, 1)
    assert.equal((await instance.request('snapshot.get', {})).metrics.done, 1)
    instance.host.respond('storage.get', () => { throw new Error('read failed') })
    const rejected = await instance.request('chatTask.setArchived', { chatId: 'b', archived: true })
    assert.equal(rejected.ok, false)
    assert.ok(rejected.error?.includes('无法读取'))
    assert.equal(rejected.snapshot.metrics.done, 1)
    assert.equal(instance.host.callsOf('storage.set').length, 2)
  })

  test('rapid archive and restore requests retain both updates even during an older refresh', async () => {
    const instance = await mountArchiveWorker()
    // Hold the first refresh after it built its view, before it returns to the panel.
    let release!: () => void
    let ready!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    const started = new Promise<void>((resolve) => { ready = resolve })
    let updates = 0
    instance.host.respond('statusBar.update', async () => {
      updates += 1
      if (updates === 1) {
        ready()
        await blocked
      } else if (updates === 4) {
        // The mock host waits for all pending calls before resolving any request.
        release()
      }
      return { ok: true }
    })
    const timeout = setTimeout(() => { ready(); release() }, 1000)
    const earlier = instance.request('snapshot.get', {})
    await started
    try {
      const [first, second, third] = await Promise.all([
        instance.request('chatTask.setArchived', { chatId: 'a', archived: true }),
        instance.request('chatTask.setArchived', { chatId: 'b', archived: true }),
        instance.request('chatTask.setArchived', { chatId: 'a', archived: false })
      ])
      assert.deepEqual([first, second, third].map((r) => r.snapshot.metrics.done), [1, 2, 1])
      assert.deepEqual(instance.host.data().storage['mc.chatArchive.v1'], {
        b: { archivedAt: 2000, lastActivityAtAtArchive: 2000 }
      })
    } finally {
      clearTimeout(timeout)
      release()
    }
    const lateResponse = await earlier
    assert.equal(lateResponse.tasks.find((t) => t.chatId === 'b')?.chatArchived, true)
    assert.equal(lateResponse.tasks.find((t) => t.chatId === 'a')?.chatArchived, false)
  })

  test('enforces strict JSON-safe RPC outputs across all handlers and preserves merged handoff chatId jump (v0.2.4)', async () => {
    // Direct sanitizer checks (undefined stripped, NaN/Infinity -> null, circular safe)
    const circ: Record<string, unknown> = { ok: true, undef: undefined, badNum: Number.NaN, inf: Number.POSITIVE_INFINITY }
    circ.self = circ
    const cleaned = sanitizeJsonValue(circ)
    assertStrictJson(cleaned)
    assert.equal('undef' in cleaned, false)
    assert.equal(cleaned.badNum, null)
    assert.equal(cleaned.inf, null)
    assert.equal(cleaned.self, null)

    const now = 1_800_000_000_000
    const openChatCalls: Array<{ chatId: string; botName: string }> = []
    const cliRunner = new OrcaCliReadOnlyRunner({
      binaryPath: '/mock/orca',
      execImpl: async (_file, args) => {
        if (args[1] === 'list') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                bots: [
                  { id: 'b1', name: '个人助理Bot', agent: 'antigravity', paused: false },
                  { id: 'b2', name: '编程Bot', agent: 'antigravity', paused: false }
                ]
              }
            }),
            stderr: ''
          }
        }
        if (args[1] === 'item' && args[2] === 'list') {
          const isAssistant = args[4] === '个人助理Bot'
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                items: isAssistant
                  ? [
                      {
                        number: 131,
                        status: 'waiting',
                        title: '总控插件 v0.2.4 修复',
                        owner: { name: '个人助理Bot' },
                        chat: { id: 'chat-131', title: '重复卡问题' },
                        wait: { text: '已派单编程Bot（handoff msg_05529dc0b631）处理', at: now - 3000 },
                        lastActivityAt: now - 3000
                      }
                    ]
                  : [
                      {
                        number: 133,
                        status: 'in_progress',
                        title: '总控插件 v0.2.4 修复',
                        owner: { name: '编程Bot' },
                        chat: { id: 'chat-133', title: '个人助理Bot: 总控插件 v0.2.4 修复' },
                        description: '承接个人助理Bot（handoff msg_05529dc0b631 / item:131）',
                        lastActivityAt: now - 1000
                      }
                    ]
              }
            }),
            stderr: ''
          }
        }
        if (args[1] === 'item' && args[2] === 'show') {
          return { stdout: JSON.stringify({ ok: true, result: { item: { number: Number(args[3]) }, events: [] } }), stderr: '' }
        }
        if (args[1] === 'chats' && args[2] === 'open') {
          openChatCalls.push({ chatId: args[3], botName: args[5] })
          return {
            stdout: JSON.stringify({
              ok: true,
              result: { bot: args[5], chatId: args[3], title: '个人助理Bot: 总控插件 v0.2.4 修复', focused: true }
            }),
            stderr: ''
          }
        }
        return { stdout: JSON.stringify({ ok: true, result: { bot: args[3], chats: [] } }), stderr: '' }
      }
    })

    const host = mockHost({
      settings: { obsidianPlanPath: '', l2Enabled: true },
      results: {
        'workspace.list': createMockWorkspaces(),
        'project.list': { projects: [], truncated: false },
        'automation.list': { automations: [], truncated: false },
        'workspace.readContext': { displayName: '编程Bot', branch: 'main', terminals: [] },
        'terminal.list': { terminals: [] },
        'workspace.open': { opened: true }
      }
    })

    worker = await mountWorker(
      {
        default: createWorkerActivation({
          cliRunner,
          now: () => now,
          enablePolling: false
        }),
        deactivate
      },
      { host }
    )

    // 1. snapshot.get strictly JSON-valid + merged handoff card keeps receiver chatId
    const snap = await worker.request('snapshot.get', {})
    assertStrictJson(snap)
    assert.equal(snap.tasks.length, 1)
    assert.equal(snap.tasks[0]?.itemNumber, 133)
    assert.equal(snap.tasks[0]?.target.chatId, 'chat-133')
    assert.equal(snap.tasks[0]?.target.botName, '编程Bot')
    assert.equal(snap.tasks[0]?.handoffSummary, '由 个人助理Bot item:131 交接')
    assert.equal(snap.tasks[0]?.categoryKind, 'project')
    assert.equal(snap.tasks[0]?.categoryLabel, '项目 · Orca 插件')
    assert.equal(typeof snap.tasks[0]?.replyState, 'string')
    assert.equal(typeof snap.tasks[0]?.replyLabel, 'string')
    assert.equal(typeof snap.tasks[0]?.activitySummary, 'string')
    assert.equal(typeof snap.tasks[0]?.responseLabel, 'string')

    // 2. navigate.jump on merged card routes straight via bot.chats.open and is strictly JSON-valid
    const exactJump = await worker.request('navigate.jump', { target: snap.tasks[0]!.target })
    assertStrictJson(exactJump)
    assert.equal(exactJump.ok, true)
    assert.equal(exactJump.method, 'bot.chats.open')
    assert.equal(openChatCalls.length, 1)
    assert.deepEqual(openChatCalls[0], { chatId: 'chat-133', botName: '编程Bot' })

    // 3. navigate.jump on workspace-only target (exact v0.2.3 bug repro!) is strictly JSON-valid
    const wsJump = await worker.request('navigate.jump', {
      target: { label: '编程Bot', botName: '编程Bot', workspaceName: '编程Bot' }
    })
    assertStrictJson(wsJump)
    assert.equal(wsJump.ok, true)
    assert.equal(wsJump.method, 'workspace.open')

    // 4. All other RPC handlers return strictly JSON-valid objects
    assertStrictJson(await worker.request('obsidian.openPlan', {}))
    assertStrictJson(await worker.request('chatTask.setArchived', { chatId: '', archived: true }))
    assertStrictJson(await worker.request('bot.loadChats', { botName: '编程Bot' }))

    // 5. Project-worktree chats open through projectChat.open, never navigate.jump / bot chats open
    const projectOpen = await worker.request('projectChat.open', {
      workspaceId: 'wt:setup',
      worktreeId: '2fa387a9-3827-4dc0-9de4-991b70cd00dd::/Users/demo/orca/workspaces/starshop-web/runner',
      sessionId: '7b15236b-459d-4f8e-b265-bc46b8c4ea73',
      terminalId: 'orca_session_id:7b15236b-459d-4f8e-b265-bc46b8c4ea73'
    })
    assertStrictJson(projectOpen)
    assert.equal(projectOpen.ok, true)
    assert.equal(projectOpen.method, 'worktree.activate')
    assert.equal(JSON.stringify(projectOpen).includes('navigate.jump'), false)
    assert.equal(openChatCalls.length, 1)
    assert.deepEqual(worker.refusals, [])
  })

  test('reports currentOpen from readActiveViewImpl and applies lastOpenedHint on shared chat jumps with strict JSON output', async () => {
    const now = 1797600000000
    let activeFocus = {
      workspaceId: 'folder:assistant',
      activeTabId: 'agent-session:shared-nexus',
      activeTabType: 'agent-session',
      activeTabTitle: '网关开发',
      activeSessionId: 'shared-nexus',
      activeTerminalId: null
    }
    const cliRunner = new OrcaCliReadOnlyRunner({
      binaryPath: '/mock/orca',
      readActiveViewImpl: async () => activeFocus,
      execImpl: async (_file, args) => {
        if (args[1] === 'list') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                bots: [{ id: 'b1', name: '个人助理Bot', agent: 'antigravity', paused: false }]
              }
            }),
            stderr: ''
          }
        }
        if (args[1] === 'item' && args[2] === 'list') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                items: [
                  {
                    number: 182,
                    status: 'in_progress',
                    title: '云枢网关精简',
                    owner: { name: '个人助理Bot' },
                    chat: { id: 'shared-nexus', kind: 'chat', title: '网关开发' },
                    lastActivityAt: now - 1000
                  },
                  {
                    number: 183,
                    status: 'waiting',
                    title: '商城工具延后',
                    owner: { name: '个人助理Bot' },
                    chat: { id: 'shared-nexus', kind: 'chat', title: '网关开发' },
                    lastActivityAt: now - 2000
                  }
                ]
              }
            }),
            stderr: ''
          }
        }
        if (args[1] === 'item' && args[2] === 'show') {
          return { stdout: JSON.stringify({ ok: true, result: { events: [] } }), stderr: '' }
        }
        if (args[1] === 'chats' && args[2] === 'open') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: { bot: args[5], chatId: args[3], title: '网关开发', focused: true }
            }),
            stderr: ''
          }
        }
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              bot: args[3],
              chats: [{ id: 'shared-nexus', title: '网关开发', lastActivityAt: now - 1000 }]
            }
          }),
          stderr: ''
        }
      }
    })

    const host = mockHost({
      settings: { obsidianPlanPath: '', l2Enabled: true },
      results: {
        'workspace.list': createMockWorkspaces(),
        'project.list': { projects: [], truncated: false },
        'automation.list': { automations: [], truncated: false },
        'workspace.readContext': { workspaceId: 'folder:assistant', displayName: '个人助理Bot', branch: '', terminals: [] },
        'terminal.list': { terminals: [] },
        'workspace.open': { opened: true }
      }
    })

    worker = await mountWorker(
      {
        default: createWorkerActivation({
          cliRunner,
          now: () => now,
          enablePolling: false
        }),
        deactivate
      },
      { host }
    )

    const initial = await worker.request('snapshot.get', {})
    assertStrictJson(initial)
    assert.equal(initial.currentOpen?.kind, 'task')
    assert.equal(initial.currentOpen?.taskId, 'task-item-182')
    assert.equal(initial.currentOpen?.subLabel, '共 2 项关联')

    const jumpRes = await worker.request('navigate.jump', {
      taskId: 'task-item-183',
      target: {
        label: '个人助理Bot · 网关开发',
        workspaceId: 'folder:assistant',
        botName: '个人助理Bot',
        chatId: 'shared-nexus',
        chatTitle: '网关开发'
      }
    })
    assertStrictJson(jumpRes)
    assert.equal(jumpRes.ok, true)

    const afterHint = await worker.request('snapshot.get', {})
    assertStrictJson(afterHint)
    assert.equal(afterHint.currentOpen?.kind, 'task')
    assert.equal(afterHint.currentOpen?.taskId, 'task-item-183')
    assert.deepEqual(worker.refusals, [])
  })

  test('persists local todos across serialized CRUD + restore RPCs without polluting snapshot.tasks', async () => {
    const cliRunner = new OrcaCliReadOnlyRunner({ binaryPath: '/mock/orca' })
    cliRunner.collectAll = async () => ({
      ok: true,
      latencyMs: 0,
      bots: [],
      items: [],
      chatsByBot: {}
    })
    const host = mockHost({
      settings: { obsidianPlanPath: '', l2Enabled: false },
      results: {
        'workspace.list': createMockWorkspaces(),
        'project.list': { projects: [], truncated: false },
        'automation.list': { automations: [], truncated: false },
        'workspace.readContext': null
      }
    })

    worker = await mountWorker(
      {
        default: createWorkerActivation({
          cliRunner,
          now: () => 1798000000000,
          enablePolling: false
        }),
        deactivate
      },
      { host }
    )

    const initialList = await worker.request('todo.list', {})
    assertStrictJson(initialList)
    assert.equal(initialList.ok, true)
    assert.equal(initialList.todos.length, 0)

    const [r1, r2] = await Promise.all([
      worker.request('todo.create', {
        title: '整理月度复盘',
        priority: 'high',
        dueDate: '2026-12-28',
        project: 'WB',
        subtasks: [{ title: '核对广告费' }]
      }),
      worker.request('todo.create', {
        title: '买咖啡豆',
        priority: 'low'
      })
    ])
    assertStrictJson(r1)
    assertStrictJson(r2)
    assert.equal(r1.ok, true)
    assert.equal(r2.ok, true)

    const afterCreate = await worker.request('todo.list', {})
    assert.equal(afterCreate.todos.length, 2)
    assert.equal(afterCreate.todos[0].title, '整理月度复盘')

    const snap = await worker.request('snapshot.get', {})
    assert.equal(snap.tasks.length, 0)

    const firstId = r1.todo!.id
    const upd = await worker.request('todo.update', {
      id: firstId,
      completed: true,
      note: '已完成初稿'
    })
    assertStrictJson(upd)
    assert.equal(upd.ok, true)
    assert.equal(upd.todo?.completed, true)
    assert.equal(upd.todo?.note, '已完成初稿')

    const del = await worker.request('todo.delete', { id: firstId })
    assertStrictJson(del)
    assert.equal(del.ok, true)
    assert.equal(del.todos.length, 1)

    const restored = await worker.request('todo.restore', { todo: del.deleted! })
    assertStrictJson(restored)
    assert.equal(restored.ok, true)
    assert.equal(restored.todos.length, 2)
    assert.deepEqual(worker.refusals, [])
  })

  test('supports 1:N todo task linking, agent.installed, and todo.launchTask auto-association', async () => {
    const cliRunner = new OrcaCliReadOnlyRunner({ binaryPath: '/mock/orca' })
    cliRunner.collectAll = async () => ({
      ok: true,
      latencyMs: 0,
      bots: [],
      items: [],
      chatsByBot: {}
    })
    cliRunner.listInstalledAgents = async () => [
      { id: 'antigravity', name: 'Antigravity', default: true }
    ]
    cliRunner.launchAgentChat = async () => ({
      sessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      terminalId: null,
      outcomeKind: 'chat',
      raw: {}
    })

    const host = mockHost({
      settings: { obsidianPlanPath: '', l2Enabled: false },
      results: {
        'workspace.list': createMockWorkspaces(),
        'project.list': { projects: [], truncated: false },
        'automation.list': { automations: [], truncated: false },
        'workspace.readContext': null
      }
    })

    worker = await mountWorker(
      {
        default: createWorkerActivation({
          cliRunner,
          now: () => 1798000000000,
          enablePolling: false
        }),
        deactivate
      },
      { host }
    )

    const tA = await worker.request('todo.create', { title: '待办 A', project: 'dudan-v1' })
    const tB = await worker.request('todo.create', { title: '待办 B', project: 'WB' })
    assert.equal(tA.ok, true)
    assert.equal(tB.ok, true)

    const agentsRes = await worker.request('agent.installed', {})
    assertStrictJson(agentsRes)
    assert.equal(agentsRes.ok, true)
    assert.equal(agentsRes.agents[0].id, 'antigravity')

    const launched = await worker.request('todo.launchTask', {
      todoId: tA.todo!.id,
      workspaceId: 'repo::/tmp/dudan-v1',
      agent: 'antigravity',
      prompt: '排查同步异常'
    })
    assertStrictJson(launched)
    assert.equal(launched.ok, true)
    assert.equal(launched.sessionId, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')
    assert.equal(launched.todo?.linkedTasks.length, 1)
    assert.equal(launched.todo?.linkedTasks[0].taskId, 'task-project-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')

    // Move launched task to todo B (1:N invariant)
    const moved = await worker.request('todo.assignTask', {
      todoId: tB.todo!.id,
      task: {
        taskId: 'task-project-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
        title: '排查同步异常',
        sessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
      }
    })
    assertStrictJson(moved)
    assert.equal(moved.ok, true)
    assert.equal(moved.todos.find((t) => t.id === tA.todo!.id)?.linkedTasks.length, 0)
    assert.equal(moved.todos.find((t) => t.id === tB.todo!.id)?.linkedTasks.length, 1)

    const unlinked = await worker.request('todo.unlinkTask', {
      todoId: tB.todo!.id,
      taskId: 'task-project-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    })
    assertStrictJson(unlinked)
    assert.equal(unlinked.ok, true)
    assert.equal(unlinked.todo?.linkedTasks.length, 0)
    assert.deepEqual(worker.refusals, [])
  })
})
