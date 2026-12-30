import { assert, describe, test } from 'orca/testing'
import {
  buildCleanCliEnv,
  isAllowedReadOnlyArgs,
  isValidBotName,
  isValidChatId,
  isValidItemNumber,
  isValidSessionTerminalHandle,
  isValidWorktreeSelector,
  OrcaCliReadOnlyRunner,
  parseCliJsonEnvelope,
  resolveOrcaBinary
} from './cli-runner'

describe('cli-runner', () => {
  test('enforces strict read-only CLI allowlist', () => {
    assert.equal(isAllowedReadOnlyArgs(['bot', 'list', '--json']), true)
    assert.equal(isAllowedReadOnlyArgs(['bot', 'item', 'list', '--bot', '编程Bot', '--json']), true)
    assert.equal(isAllowedReadOnlyArgs(['bot', 'item', 'show', '23', '--json']), true)
    assert.equal(isAllowedReadOnlyArgs(['bot', 'chats', '--bot', '编程Bot', '--json']), true)
    assert.equal(isAllowedReadOnlyArgs(['worktree', 'ps', '--json']), true)
    assert.equal(
      isAllowedReadOnlyArgs([
        'worktree',
        'activate',
        '--worktree',
        '2fa387a9-3827-4dc0-9de4-991b70cd00dd::/Users/demo/orca/workspaces/starshop-web/runner',
        '--json'
      ]),
      true
    )
    assert.equal(
      isAllowedReadOnlyArgs([
        'terminal',
        'switch',
        '--terminal',
        'orca_session_id:7b15236b-459d-4f8e-b265-bc46b8c4ea73',
        '--json'
      ]),
      true
    )
    assert.equal(isValidWorktreeSelector('2fa387a9::/tmp/AI-能力'), true)
    assert.equal(isValidSessionTerminalHandle('orca_session_id:7b15236b-459d-4f8e-b265-bc46b8c4ea73'), true)

    assert.equal(isAllowedReadOnlyArgs(['plugin', 'install', '--approve']), false)
    assert.equal(isAllowedReadOnlyArgs(['worktree', 'rm', '--json']), false)
    assert.equal(isAllowedReadOnlyArgs(['terminal', 'switch', '--terminal', 'term_abc', '--json']), false)
    assert.equal(isAllowedReadOnlyArgs(['bot', 'item', 'add', '--title', 'x']), false)
    assert.equal(isAllowedReadOnlyArgs(['terminal', 'send', '--text', 'ls']), false)
    assert.equal(isAllowedReadOnlyArgs(['orchestration', 'send']), false)
  })

  test('readActiveView returns null by default without accessing internal modules and honors injected readActiveViewImpl', async () => {
    const defaultRunner = new OrcaCliReadOnlyRunner({
      binaryPath: '/Applications/Orca.app/Contents/Resources/bin/orca'
    })
    assert.equal(await defaultRunner.readActiveView(), null)

    const injectedFocus = {
      workspaceId: 'folder:assistant',
      activeTabId: 'agent-session:test-id',
      activeTabType: 'agent-session',
      activeSessionId: 'test-id'
    }
    const injectedRunner = new OrcaCliReadOnlyRunner({
      binaryPath: '/mock/orca',
      readActiveViewImpl: async () => injectedFocus
    })
    assert.deepEqual(await injectedRunner.readActiveView(), injectedFocus)
  })

  test('resolves ORCA_CLI_COMMAND and strips bot-bound env vars', () => {
    const resolved = resolveOrcaBinary({ ORCA_CLI_COMMAND: '/custom/bin/orca' })
    assert.equal(resolved, '/custom/bin/orca')

    const clean = buildCleanCliEnv({
      PATH: '/usr/bin',
      HOME: '/Users/test',
      ORCA_AGENT_SESSION_ID: 'secret-session',
      ORCA_BOT_TOOLS_TOKEN: 'secret-token'
    })
    assert.equal(clean.HOME, '/Users/test')
    assert.equal('ORCA_AGENT_SESSION_ID' in clean, false)
    assert.equal('ORCA_BOT_TOOLS_TOKEN' in clean, false)
  })

  test('collectAll aggregates bots, items, open item details, and chats with bounded concurrency', async () => {
    const calls: string[] = []
    const runner = new OrcaCliReadOnlyRunner({
      binaryPath: '/mock/orca',
      concurrency: 2,
      maxDetailItems: 4,
      execImpl: async (_file, args) => {
        calls.push(args.join(' '))
        if (args[0] === 'bot' && args[1] === 'list') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                bots: [
                  { id: 'b1', name: '个人助理Bot', agent: 'antigravity', paused: false, chats: { count: 2 } },
                  { id: 'b2', name: '编程Bot', agent: 'antigravity', paused: false, chats: { count: 1 } }
                ]
              }
            }),
            stderr: ''
          }
        }
        if (args[1] === 'item' && args[2] === 'list') {
          const botName = args[4]
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                items:
                  botName === '个人助理Bot'
                    ? [{ number: 23, status: 'waiting', title: '总控面板', owner: { name: '个人助理Bot' }, lastActivityAt: 200 }]
                    : [
                        { number: 18, status: 'done', title: '网关合并', owner: { name: '编程Bot' }, lastActivityAt: 100 },
                        { number: 73, status: 'canceled', title: '已取消验收', owner: { name: '编程Bot' }, lastActivityAt: 90 }
                      ]
              }
            }),
            stderr: ''
          }
        }
        if (args[1] === 'item' && args[2] === 'show' && args[3] === '23') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                item: { number: 23, status: 'waiting', title: '总控面板', wait: { text: '等待编程Bot 完成' } },
                events: [
                  { id: 'e1', kind: 'made', at: 100 },
                  { id: 'e2', kind: 'status', data: { to: 'waiting', note: '已交接 编程Bot' }, at: 150 }
                ]
              }
            }),
            stderr: ''
          }
        }
        if (args[1] === 'chats') {
          const botName = args[3]
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                bot: botName,
                chats: [{ id: `chat-${botName}`, title: `${botName} 主对话`, lastActivityAt: 200, home: true }]
              }
            }),
            stderr: ''
          }
        }
        throw new Error(`Unexpected call: ${args.join(' ')}`)
      }
    })

    const res = await runner.collectAll()
    assert.equal(res.ok, true)
    assert.equal(res.bots.length, 2)
    assert.equal(res.items.length, 3)
    const item23 = res.items.find((i) => i.number === 23)
    assert.ok(item23)
    assert.equal(item23.events?.length, 2)
    // Done item #18 should not trigger item show
    assert.equal(calls.some((c) => c.includes('item show 18')), false)
    // Canceled item #73 (Orca spelling) should not trigger item show either
    assert.equal(calls.some((c) => c.includes('item show 73')), false)
    assert.equal(res.chatsByBot['个人助理Bot']?.length, 1)
  })

  test('blocks non-allowlisted command at runtime and parses CLI errors cleanly', async () => {
    const runner = new OrcaCliReadOnlyRunner({
      binaryPath: '/mock/orca',
      execImpl: async () => ({ stdout: '{}', stderr: '' })
    })
    let blocked = false
    try {
      await runner.runJson(['plugin', 'install', '.'])
    } catch (err) {
      blocked = err instanceof Error && err.message.includes('Blocked non-allowlisted')
    }
    assert.equal(blocked, true)

    assert.throws(() => parseCliJsonEnvelope(JSON.stringify({ ok: false, error: { code: 'boom', message: 'failed' } })))
  })

  test('returns ok=false when listBots succeeds but all per-bot item/chat calls fail (P1-3a)', async () => {
    const runner = new OrcaCliReadOnlyRunner({
      binaryPath: '/mock/orca',
      concurrency: 2,
      execImpl: async (_file, args) => {
        if (args[0] === 'bot' && args[1] === 'list') {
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
        throw new Error('CLI subprocess timed out')
      }
    })

    const res = await runner.collectAll()
    assert.equal(res.ok, false)
    assert.ok(res.error && res.error.includes('timed out'))
  })

  test('enforces single unified concurrency cap across items and chats (P2-2) and validates args (P2-1)', async () => {
    let inFlight = 0
    let maxInFlight = 0
    const runner = new OrcaCliReadOnlyRunner({
      binaryPath: '/mock/orca',
      concurrency: 2,
      execImpl: async (_file, args) => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((r) => setTimeout(r, 8))
        inFlight -= 1
        if (args[1] === 'list') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                bots: [
                  { id: 'b1', name: 'BotA', agent: 'antigravity', paused: false },
                  { id: 'b2', name: 'BotB', agent: 'antigravity', paused: false },
                  { id: 'b3', name: 'BotC', agent: 'antigravity', paused: false }
                ]
              }
            }),
            stderr: ''
          }
        }
        return { stdout: JSON.stringify({ ok: true, result: { items: [], chats: [] } }), stderr: '' }
      }
    })

    const res = await runner.collectAll()
    assert.equal(res.ok, true)
    assert.ok(maxInFlight <= 2, `Expected peak concurrency <= 2, got ${maxInFlight}`)

    assert.equal(isValidBotName('编程Bot'), true)
    assert.equal(isValidBotName('--all'), false)
    assert.equal(isValidBotName('   '), false)
    assert.equal(isValidItemNumber(23), true)
    assert.equal(isValidItemNumber(0), false)
    assert.equal(isValidItemNumber(-1), false)
    assert.equal(isValidItemNumber(1.5), false)
  })

  test('validates bot chats open allowlist, blocks flag injection, and extracts JSON error on failure', async () => {
    assert.equal(
      isAllowedReadOnlyArgs([
        'bot',
        'chats',
        'open',
        '122e6f88-8bf1-4868-9b8f-f5d1c9db57ef',
        '--bot',
        '个人助理Bot',
        '--focus',
        '--json'
      ]),
      true
    )
    assert.equal(
      isAllowedReadOnlyArgs([
        'bot',
        'chats',
        'open',
        'bot-group-member-714e6497-f3b8-4811-b000-b981a52fbc1f',
        '--bot',
        '个人助理Bot',
        '--focus',
        '--json'
      ]),
      true
    )

    // Strict allowlist blocks flag injection, unexpected subcommands, or extra arguments
    assert.equal(isAllowedReadOnlyArgs(['bot', 'chats', 'delete', '122e6f88', '--json']), false)
    assert.equal(isAllowedReadOnlyArgs(['bot', 'chats', 'open', '--all', '--bot', '个人助理Bot', '--focus', '--json']), false)
    assert.equal(isAllowedReadOnlyArgs(['bot', 'chats', 'open', '122e6f88', '--bot', '--evil', '--focus', '--json']), false)
    assert.equal(isAllowedReadOnlyArgs(['bot', 'chats', 'open', '122e6f88', '--bot', '个人助理Bot', '--focus']), false)

    assert.equal(isValidChatId('122e6f88-8bf1-4868-9b8f-f5d1c9db57ef'), true)
    assert.equal(isValidChatId('chat:orca_session_id:2f9e'), true)
    assert.equal(isValidChatId('--focus'), false)
    assert.equal(isValidChatId('id; rm -rf /'), false)
    assert.equal(isValidChatId(''), false)

    const invoked: string[][] = []
    const runner = new OrcaCliReadOnlyRunner({
      binaryPath: '/mock/orca',
      execImpl: async (_file, args) => {
        invoked.push([...args])
        if (args[3] === 'missing-chat') {
          const err = Object.assign(new Error('Command failed'), {
            stdout: JSON.stringify({
              ok: false,
              error: { code: 'invalid_argument', message: '个人助理Bot has no chat missing-chat' }
            })
          })
          throw err
        }
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              bot: args[5],
              chatId: args[3],
              sessionId: args[3],
              title: '工作与聊天总控',
              focused: true
            }
          }),
          stderr: ''
        }
      }
    })

    const opened = await runner.openBotChat('122e6f88-8bf1-4868-9b8f-f5d1c9db57ef', '个人助理Bot')
    assert.equal(opened.focused, true)
    assert.equal(opened.bot, '个人助理Bot')
    assert.equal(opened.title, '工作与聊天总控')
    assert.deepEqual(invoked[0], [
      'bot',
      'chats',
      'open',
      '122e6f88-8bf1-4868-9b8f-f5d1c9db57ef',
      '--bot',
      '个人助理Bot',
      '--focus',
      '--json'
    ])

    let cleanErrMsg = ''
    try {
      await runner.openBotChat('missing-chat', '个人助理Bot')
    } catch (err) {
      cleanErrMsg = err instanceof Error ? err.message : String(err)
    }
    assert.ok(cleanErrMsg.includes('has no chat missing-chat'))

    await assert.rejects(() => runner.openBotChat('--bad', '个人助理Bot'))
    await assert.rejects(() => runner.openBotChat('122e6f88', '--bad-bot'))
  })

  test('validates agent installed/launch allowlist and parses launched chat sessionId', async () => {
    const calls: string[][] = []
    const runner = new OrcaCliReadOnlyRunner({
      binaryPath: '/mock/orca',
      execImpl: async (_file, args) => {
        calls.push([...args])
        if (args[0] === 'agent' && args[1] === 'installed') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                agents: [
                  { id: 'antigravity', name: 'Antigravity', default: true },
                  { id: 'codex', name: 'Codex', default: false }
                ]
              }
            }),
            stderr: ''
          }
        }
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              outcome: { kind: 'chat', sessionId: 'orca_session_id:11111111-2222-3333-4444-555555555555' }
            }
          }),
          stderr: ''
        }
      }
    })

    const agents = await runner.listInstalledAgents()
    assert.equal(agents.length, 2)
    assert.equal(agents[0].default, true)

    const launched = await runner.launchAgentChat({
      agent: 'antigravity',
      worktreeId: 'repo::/tmp/dudan-v1',
      prompt: '检查退货同步日志',
      focus: true
    })
    assert.equal(launched.sessionId, '11111111-2222-3333-4444-555555555555')
    assert.equal(launched.outcomeKind, 'chat')
    assert.deepEqual(calls[1], [
      'agent',
      'launch',
      '--agent',
      'antigravity',
      '--worktree',
      'id:repo::/tmp/dudan-v1',
      '--surface',
      'chat',
      '--prompt',
      '检查退货同步日志',
      '--focus',
      '--json'
    ])

    await assert.rejects(() =>
      runner.launchAgentChat({ agent: '--bad', worktreeId: 'repo::/tmp/x' })
    )
    assert.equal(
      isAllowedReadOnlyArgs(['agent', 'launch', '--agent', 'codex', '--worktree', 'id:x', '--evil', '1', '--json']),
      false
    )
  })
})
