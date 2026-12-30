import { assert, describe, test } from 'orca/testing'
import {
  buildMissionControlSnapshot,
  buildNormalizedAutomationNames,
  CHAT_TASK_WINDOW_MS,
  deriveStagesFromItem,
  describeToolActivity,
  extractScheduledWaitInfo,
  extractEndedScheduledWaitInfo,
  formatRelativeTime,
  formatStatusBarPayload,
  inferProjectLabel,
  matchKnownProject,
  isAutomationRunChat,
  isHistoricalHomeTitle,
  isStandaloneShortTermChat,
  MAX_ACTIVE_CHAT_TASKS,
  MAX_ARCHIVED_CHAT_TASKS,
  MAX_RADAR_CHATS_PER_BOT,
  mergeHandoffItems,
  resolveCurrentOpenStatus,
  selectDisplayChatsForBot
} from './flow-builder'
import type { L2CliCollection } from './cli-runner'
import { parseProjectAliasRules } from './project-chats'
import type { HostWorkspaceRecord } from './navigation'
import type { ChatArchiveMap, PanelPreferences } from './protocol'

const DEMO_ALIAS_RULES = '星海商城 = starshop-web, starshop, 星海\n云枢网关 = nexus-api, nexus, 云枢\n内容工坊 = creator-hub, 内容工坊, 短视频'

const PREFS: PanelPreferences = {
  obsidianPlanPath: '',
  projectAliasRules: DEMO_ALIAS_RULES,
  l2Enabled: true,
  l2RefreshIntervalSec: 25,
  showSourceBadges: false,
  defaultTaskGroupBy: 'status'
}

const SAMPLE_WORKSPACES: HostWorkspaceRecord[] = [
  {
    id: 'folder:assistant',
    kind: 'folder',
    name: '个人助理Bot',
    path: '/Users/demo/.orca/bots/bot-3',
    branch: null,
    hostId: 'local',
    status: { state: 'done', unread: true, terminalCount: 2, lastActivityAt: 1000 }
  },
  {
    id: 'folder:coder',
    kind: 'folder',
    name: '编程Bot',
    path: '/Users/demo/.orca/bots/bot-4',
    branch: null,
    hostId: 'local',
    status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: 1050 }
  },
  {
    id: 'wt:starshop',
    kind: 'worktree',
    name: 'starshop-v2-redesign',
    project: 'starshop-web',
    path: '/Users/demo/orca/workspaces/starshop-web/starshop-v2-redesign',
    branch: 'refs/heads/feat/starshop-v2-redesign',
    hostId: 'local',
    status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: 900 }
  }
]

describe('flow-builder', () => {
  const nowForQueues = new Date(2026, 11, 19, 8).getTime()
  function queueSnapshot(
    cli: Partial<L2CliCollection>,
    chatArchives: ChatArchiveMap = {},
    workspaces = SAMPLE_WORKSPACES
  ) {
    return buildMissionControlSnapshot({
      now: nowForQueues,
      workspaces,
      projects: [],
      automations: [],
      activeContext: null,
      l2Cli: { ok: true, latencyMs: 1, bots: [], chatsByBot: {}, items: [], ...cli },
      obsidian: null,
      preferences: PREFS,
      chatArchives,
      lastL2SuccessAt: null
    })
  }

  test('selects high-priority chats before capping and separates interrupted replies from completed answers', () => {
    const now = nowForQueues
    const older = now - 1000
    const base = { state: 'done', updatedAt: older, prompt: '提问', lastAssistantMessage: '上一轮回复' }
    const agents = [
      ...Array.from({ length: 35 }, (_, i) => ({
        ...base, orcaSessionId: `normal-${i}`, updatedAt: now - i, lastAssistantMessage: i === 0 ? '新回复' : null
      })),
      { ...base, orcaSessionId: 'working', state: 'working', interrupted: true },
      { ...base, orcaSessionId: 'stopped', interrupted: true, activity: { unread: true } },
      { ...base, orcaSessionId: 'unread', activity: { unread: true } },
      { ...base, orcaSessionId: 'permission', state: 'permission' }
    ]
    const archive = { archivedAt: now, lastActivityAtAtArchive: older }
    const snap = queueSnapshot({
      projectWorktrees: [{ worktreeId: 'wt:starshop', repo: 'starshop-web', agents }]
    }, { working: archive, permission: archive })
    assert.equal(snap.tasks.length, MAX_ACTIVE_CHAT_TASKS)
    assert.deepEqual(snap.tasks.slice(0, 4).map((t) => t.chatId), ['permission', 'unread', 'stopped', 'working'])
    assert.equal(snap.tasks[2].replyState, 'interrupted')
    assert.equal(snap.tasks[2].responseNeed, 'optional')
    assert.equal(snap.tasks[2].unreadReply, true)
    assert.equal(snap.tasks[2].replyLabel, '回复已中断 · 未读')
    assert.equal(snap.tasks[2].stages[1].short, '已中断')
    assert.equal(snap.tasks[4].replyState, 'waiting_ai')
    assert.equal(snap.tasks.at(-1)?.chatId, 'normal-0')
    const bar = formatStatusBarPayload(snap)
    assert.equal(bar.text, '1 需处理 · 1 新回复 · 1 中断 · 1 执行中')
    assert.ok(bar.tooltip.includes('25 等待中 · 1 已回复'))
  })

  test('protects decisions, interrupted work and unread item updates before the 14-item cap', () => {
    const now = nowForQueues
    const item = (number: number, status: string) => ({
      number, status, title: `任务 ${number}`, lastActivityAt: now - number,
      chat: { id: `linked-${number}` }, owner: { name: '个人助理Bot' }
    })
    const snap = queueSnapshot({
      items: [
        ...Array.from({ length: 15 }, (_, i) => item(i + 1, 'planned')),
        item(16, 'in_progress'), item(17, 'in_progress'), item(18, 'needs_you')
      ],
      projectWorktrees: [{ bot: true, agents: [
        { orcaSessionId: 'linked-16', lastAssistantMessage: '上一轮回复', interrupted: true },
        { orcaSessionId: 'linked-17', lastAssistantMessage: '新进展', activity: { unread: true } }
      ] }]
    })
    assert.equal(snap.tasks.length, 14)
    assert.deepEqual(snap.tasks.slice(0, 3).map((t) => t.itemNumber), [18, 17, 16])
    assert.equal(snap.tasks[2].stages[1].short, '已中断')
    assert.equal(snap.tasks[2].responseNeed, 'optional')
    assert.equal(snap.metrics.running, 13)
    assert.equal(formatStatusBarPayload(snap).text, '1 需处理 · 1 新回复 · 1 中断')
  })

  test('retains the most recently archived chats and reactivates live Bot permissions before timestamp updates', () => {
    const now = nowForQueues
    const chats = Array.from({ length: 9 }, (_, i) => ({
      id: `chat-${i}`, title: `问题 ${i}`, lastAsked: '提问', lastSaid: '回复', lastActivityAt: now - 1000 - i
    }))
    const archives = Object.fromEntries(chats.map((c, i) => [
      c.id, { archivedAt: now - 100 + i, lastActivityAtAtArchive: c.lastActivityAt }
    ]))
    const snap = queueSnapshot({
      bots: [{ name: '个人助理Bot', id: 'b1', agent: 'test', paused: false }],
      chatsByBot: { 个人助理Bot: chats },
      projectWorktrees: [{ bot: true, agents: [{ orcaSessionId: 'chat-0', state: 'permission' }] }]
    }, archives)
    assert.equal(snap.tasks[0].replyState, 'needs_human')
    assert.equal(snap.tasks[0].chatArchived, false)
    assert.equal(snap.metrics.done, MAX_ARCHIVED_CHAT_TASKS)
    assert.equal(snap.tasks[1].chatId, 'chat-8')
    assert.equal(snap.tasks.at(-1)?.chatId, 'chat-3')
  })

  test('selects the next active wake time, flags elapsed times without inferring failure or borrowing workspace activity', () => {
    const now = nowForQueues
    const wake = (day: number, active = true) => ({
      kind: 'automation', active, wakesAt: new Date(2026, 11, day, 9, 30).getTime()
    })
    const item = { number: 1, title: '定时核实', status: 'waiting', owner: { name: '编程Bot' } }
    const snap = queueSnapshot({
      items: [
        { ...item, links: [wake(18), wake(25), wake(19, false), wake(21)] },
        { ...item, number: 2, links: [wake(17), wake(18), wake(20, false)] }
      ],
      projectWorktrees: [{ bot: true, agents: [{ orcaSessionId: 'different', state: 'working' }] }]
    })
    const upcoming = snap.tasks.find((t) => t.itemNumber === 1)!
    const elapsed = snap.tasks.find((t) => t.itemNumber === 2)!
    assert.equal(upcoming.activitySummary, '等待 12-21 09:30 定时唤醒')
    assert.equal(elapsed.activitySummary, '12-18 09:30 计划时间已过，待核实')
    assert.equal(elapsed.responseNeed, 'optional')
    assert.equal(elapsed.stages[1].note, elapsed.activitySummary)
    assert.equal(formatStatusBarPayload(snap).text, '2 等待中')
    const parse = (text: string) => extractScheduledWaitInfo({ ...item, wait: { text } }, now)
    assert.equal(parse('定时 2026-12-18 11:30 和 2026-12-21 07:15')?.dateTime, '12-21 07:15')
    assert.equal(parse('定时 2026-12-18 11:30 和 2026-12-19')?.dateTime, '12-19')
    assert.equal(parse('定时 2026-12-18')?.pastDue, true)
    assert.equal(parse('定时 12-18 11:30')?.pastDue, undefined)
    assert.equal(formatRelativeTime(now - 59_000, now), '刚刚')
    assert.equal(formatRelativeTime(now - 60_000, now), '1m 前')
  })

  test('keeps unavailable task data distinguishable from an empty task list', () => {
    const unavailable = queueSnapshot({ ok: false }, {}, [])
    assert.equal(unavailable.mode, 'l1')
    assert.equal(formatStatusBarPayload(unavailable).tone, 'warning')
    assert.equal(queueSnapshot({}, {}, []).mode, 'empty')
  })

  test('falls back cleanly to standard 3-stage flow with concise labels when item has no multi-stage events', () => {
    const wsMap = new Map(SAMPLE_WORKSPACES.map((w) => [w.name, w]))
    const res = deriveStagesFromItem(
      {
        number: 32,
        title: '新建总控插件',
        status: 'planned',
        owner: { name: '编程Bot' }
      },
      wsMap,
      2000
    )

    assert.equal(res.stages.length, 3)
    assert.deepEqual(
      res.stages.map((s) => s.short),
      ['立项', '待推', '完成']
    )
    assert.deepEqual(
      res.stages.map((s) => s.status),
      ['pending', 'pending', 'pending']
    )
  })

  test('enforces single source of truth metrics across tasks and status bar capsule and ignores obsidian note payloads', () => {
    const snap = buildMissionControlSnapshot({
      now: 2000,
      workspaces: SAMPLE_WORKSPACES,
      projects: [],
      automations: [],
      activeContext: null,
      l2Cli: {
        ok: true,
        latencyMs: 220,
        bots: [
          { id: 'b1', name: '个人助理Bot', agent: 'antigravity', paused: false },
          { id: 'b2', name: '编程Bot', agent: 'antigravity', paused: false }
        ],
        items: [
          {
            number: 45,
            title: 'Orca 总控面板 v3 改版',
            status: 'in_progress',
            owner: { name: '编程Bot' },
            lastActivityAt: 1900
          },
          {
            number: 18,
            title: '云枢网关历史链接补绑',
            status: 'done',
            owner: { name: '个人助理Bot' },
            lastActivityAt: 1500
          }
        ],
        chatsByBot: {}
      },
      obsidian: {
        ok: true,
        filePath: PREFS.obsidianPlanPath,
        mtimeMs: 1800,
        error: null,
        p0Items: [
          { id: 'obs-p0-1', tag: '内容工坊', text: '敲定 12 月「一键安全填表演示」发布时间', checked: false }
        ],
        tracks: [],
        blockers: [],
        archivedCount: 1
      },
      preferences: PREFS,
      lastL2SuccessAt: 2000
    })

    // Single source of truth invariant. Note todos in the obsidian payload are not tasks.
    assert.equal(snap.metrics.decision, 0)
    assert.equal(snap.metrics.running, 1)
    assert.equal(snap.metrics.done, 1)
    assert.equal(snap.metrics.total, snap.tasks.length)
    assert.equal(snap.metrics.total, snap.metrics.decision + snap.metrics.running + snap.metrics.done)
    assert.equal(snap.tasks.some((t) => t.sourceType === 'obsidian'), false)
    assert.equal(snap.tasks.some((t) => t.owner === 'Obsidian P0' || t.owner === 'Obsidian 主线'), false)
    assert.equal(snap.l2Status.obsidianAvailable, false)

    const orcaTask = snap.tasks.find((t) => t.itemNumber === 45)
    assert.ok(orcaTask)
    assert.equal(orcaTask.sourceType, 'orca')

    // Only task replies contribute to the full-mode status bar.
    const cap = formatStatusBarPayload(snap)
    assert.equal(cap.text.includes('待拍板'), false)
    assert.equal(cap.text, '1 执行中')
    assert.equal(snap.metrics.wsUnread, 1)
  })

  test('degrades 100% honestly to L1 mode with zero fabricated tasks when L2 fails', () => {
    const snap = buildMissionControlSnapshot({
      now: 2000,
      workspaces: SAMPLE_WORKSPACES,
      projects: [],
      automations: [
        {
          id: 'a1',
          name: '每日巡检',
          agent: 'antigravity',
          prompt: 'check',
          projectId: null,
          hostId: 'local',
          workspaceId: null,
          workspaceMode: 'existing',
          schedule: '0 18 * * *',
          timezone: 'Asia/Shanghai',
          enabled: true,
          nextRunAt: 5000,
          lastRunAt: 1000,
          createdByThisPlugin: false
        }
      ],
      activeContext: null,
      l2Cli: { ok: false, latencyMs: 6000, error: 'CLI timeout', bots: [], items: [], chatsByBot: {} },
      obsidian: {
        ok: false,
        filePath: '/missing.md',
        mtimeMs: null,
        error: '文件不存在',
        p0Items: [],
        tracks: [],
        blockers: [],
        archivedCount: 0
      },
      preferences: PREFS,
      lastL2SuccessAt: null
    })

    assert.equal(snap.mode, 'l1')
    assert.equal(snap.tasks.length, 0)
    assert.equal(snap.metrics.wsRunning, 1)
    assert.equal(snap.metrics.wsUnread, 1)
    assert.equal(snap.automations.length, 1)
    assert.ok(snap.l2Status.degradedReason?.includes('CLI timeout'))

    const cap = formatStatusBarPayload(snap)
    assert.ok(cap.text.includes('1 运行'))
    assert.ok(cap.text.includes('1 未读'))
    assert.ok(cap.text.includes('L1'))
  })

  test('prioritizes Orca plugin keywords over custom alias rules and classifies short-term chats naturally', () => {
    const aliasRules = parseProjectAliasRules(DEMO_ALIAS_RULES)
    assert.equal(
      matchKnownProject(
        'Orca 右侧边栏「工作与聊天总控面板」插件设计与落地',
        ['请勿触碰 云枢网关、星海商城 及 Obsidian 业务文件'],
        [],
        aliasRules
      ),
      'Orca 插件'
    )
    assert.equal(
      matchKnownProject('「工作与聊天总控」插件重设计（极简去重、微缩流程图与修复内容工坊直达）', [], [], aliasRules),
      'Orca 插件'
    )
    assert.equal(
      matchKnownProject('v0.2.0 改版落地：按 v3 极简原型重构、12px 微缩流程轨与内容工坊直达修复', [], [], aliasRules),
      'Orca 插件'
    )
    assert.equal(matchKnownProject('星海商城（starshop-web）登录页精修', ['不要动 云枢网关'], [], aliasRules), '星海商城')
    assert.equal(
      matchKnownProject(
        'v0.2.1 增量升级：自动追踪未立项短期对话（sourceType: chat）与收口 2 项 P2',
        ['个人助理Bot: 开发并验收 Orca 右侧边栏「工作与聊天总控面板」插件', '请勿触碰 云枢网关/星海商城/Obsidian'],
        [],
        aliasRules
      ),
      'Orca 插件'
    )
    assert.equal(matchKnownProject('帮我调研一下，短视频内容工坊作为副业的可行性', [], [], aliasRules), '内容工坊')
    assert.equal(inferProjectLabel('现在的orca没有提示音，看看什么原因'), '独立提问')

    const wsMap = new Map(SAMPLE_WORKSPACES.map((w) => [w.name, w]))
    const res = deriveStagesFromItem(
      {
        number: 99,
        title: '测试动态交接匹配',
        status: 'waiting',
        owner: { name: '个人助理Bot' },
        wait: { text: '原型Bot 交付后已交接 审查Bot 独立验收', at: 1500 },
        events: [
          { id: 'e1', kind: 'made', at: 1000 },
          { id: 'e2', kind: 'status', data: { to: 'waiting', note: '原型Bot 交付后已交接 审查Bot 独立验收' }, at: 1500 }
        ]
      },
      wsMap,
      2000,
      ['原型Bot', '个人助理Bot', '审查Bot']
    )
    assert.equal(res.stages.some((s) => s.bot === '审查Bot'), true)
  })

  test('tracks unlinked standalone short-term chats, excludes noise/items/handoffs, and supports archive + auto-reactivation', () => {
    const now = 1_800_000_000_000
    const recent = now - 30 * 60 * 1000
    const old8Days = now - CHAT_TASK_WINDOW_MS - 3600_000
    const knownBots = ['个人助理Bot', '运维Bot', '编程Bot']
    const bound = new Set(['chat-bound-open', 'chat-bound-done'])

    // Positive: owner standalone chat
    assert.equal(
      isStandaloneShortTermChat(
        { id: 'c-ok', title: '现在的orca没有提示音，看看什么原因', lastAsked: '看看什么原因', lastSaid: '主因是提醒音量', lastActivityAt: recent, home: false, closed: false },
        knownBots,
        bound,
        now
      ),
      true
    )

    // Direct human <-> Bot Home chats are included; empty / setup / mail Home chats are excluded
    assert.equal(isStandaloneShortTermChat({ id: 'c-home', title: 'Home', lastAsked: '推荐个咖啡机', lastActivityAt: recent, home: true }, knownBots, bound, now), true)
    assert.equal(isStandaloneShortTermChat({ id: 'c-home-empty', title: 'Home', lastAsked: '', lastSaid: '', lastActivityAt: recent, home: true }, knownBots, bound, now), false)
    assert.equal(isStandaloneShortTermChat({ id: 'c-home-setup', title: 'Home', lastAsked: 'Getting set up', lastSaid: '你好', lastActivityAt: recent, home: true }, knownBots, bound, now), false)
    assert.equal(isStandaloneShortTermChat({ id: 'c-home-mail', title: 'Home', lastAsked: '──── From: ORCA:ITEMS', lastSaid: '收到', lastActivityAt: recent, home: true }, knownBots, bound, now), false)
    // Exclusions
    assert.equal(isStandaloneShortTermChat({ id: 'c-closed', title: '旧问题', lastAsked: 'hi', lastActivityAt: recent, closed: true }, knownBots, bound, now), false)
    assert.equal(isStandaloneShortTermChat({ id: 'bot-group-member-123', title: '网关开发', lastAsked: 'hi', lastActivityAt: recent }, knownBots, bound, now), false)
    assert.equal(isStandaloneShortTermChat({ id: 'c-empty', title: '空会话', lastAsked: '', lastSaid: '', lastActivityAt: recent }, knownBots, bound, now), false)
    assert.equal(isStandaloneShortTermChat({ id: 'chat-bound-open', title: '已绑活跃项', lastAsked: 'hi', lastActivityAt: recent }, knownBots, bound, now), false)
    assert.equal(isStandaloneShortTermChat({ id: 'chat-bound-done', title: '已绑完成项', lastAsked: 'hi', lastActivityAt: recent }, knownBots, bound, now), false)
    assert.equal(isStandaloneShortTermChat({ id: 'c-handoff-title', title: '个人助理Bot: 只读核查腾讯云', lastAsked: '──── From: ORCA_SESSION_ID:xxx', lastActivityAt: recent }, knownBots, bound, now), false)
    assert.equal(isStandaloneShortTermChat({ id: 'c-handoff-mail', title: '内部交接', lastAsked: '──── From: STRUCTWORKER_xxx', lastSaid: '', lastActivityAt: recent }, knownBots, bound, now), false)
    // v0.2.2 P2 closure: even when a renamed agent-mail chat has replies, `──── From:` is still excluded
    assert.equal(isStandaloneShortTermChat({ id: 'c-handoff-mail-replied', title: '重命名的内部交接', lastAsked: '──── From: STRUCTWORKER_xxx', lastSaid: '已收到并开始处理', lastActivityAt: recent }, knownBots, bound, now), false)
    // v0.2.4: Orca dispatched worker sub-session chats are not human standalone chats
    assert.equal(
      isStandaloneShortTermChat(
        {
          id: 'c-worker-dispatch',
          title: '「工作与聊天总控」插件 v0.2.4：合并交接重复任务卡',
          lastAsked: 'You are working inside Orca, a multi-agent IDE. Your task ID is: task_e3dd5ee5dc09 === TASK ===',
          lastSaid: null,
          lastActivityAt: recent
        },
        knownBots,
        bound,
        now
      ),
      false
    )
    assert.equal(isStandaloneShortTermChat({ id: 'c-old', title: '8天前对话', lastAsked: 'hi', lastActivityAt: old8Days }, knownBots, bound, now), false)

    // Build snapshot with archived chat + auto-reactivated chat
    const baseCli = {
      ok: true,
      latencyMs: 180,
      bots: [{ id: 'b1', name: '个人助理Bot', agent: 'antigravity', paused: false }],
      items: [
        { number: 55, title: '总控插件升级', status: 'in_progress', owner: { name: '个人助理Bot' }, chat: { id: 'chat-bound-open' }, lastActivityAt: recent }
      ],
      chatsByBot: {
        个人助理Bot: [
          { id: 'chat-bound-open', title: '总控讨论', lastAsked: '升级一下', lastActivityAt: recent, home: false, closed: false },
          { id: 'chat-short-1', title: '帮我调研一下，短视频内容工坊作为副业的可行性', lastAsked: '固定框架故事号', lastSaid: '这种形态可行', lastActivityAt: recent, home: false, closed: false },
          { id: 'chat-short-2', title: '现在的orca没有提示音，看看什么原因', lastAsked: '没有提示音', lastSaid: '提醒音量静音', lastActivityAt: recent - 1000, home: false, closed: false }
        ]
      }
    }

    const snapArchived = buildMissionControlSnapshot({
      now,
      workspaces: SAMPLE_WORKSPACES,
      projects: [],
      automations: [],
      activeContext: null,
      l2Cli: baseCli,
      obsidian: null,
      preferences: PREFS,
      chatArchives: {
        'chat-short-2': { archivedAt: recent, lastActivityAtAtArchive: recent - 1000 }
      },
      lastL2SuccessAt: now
    })

    const chatTasks = snapArchived.tasks.filter((t) => t.sourceType === 'chat')
    assert.equal(chatTasks.length, 2)
    const activeChat = chatTasks.find((t) => t.chatId === 'chat-short-1')
    const endedChat = chatTasks.find((t) => t.chatId === 'chat-short-2')
    assert.equal(activeChat?.status, 'running')
    assert.equal(activeChat?.project, '内容工坊')
    assert.equal(activeChat?.apiMethod, 'bot.chats.open')
    assert.equal(activeChat?.target.chatId, 'chat-short-1')
    assert.equal(activeChat?.target.botName, '个人助理Bot')
    assert.deepEqual(activeChat?.stages.map((s) => s.short), ['提问', '已回复', '待收尾'])
    assert.equal(activeChat?.replyState, 'replied')
    assert.equal(endedChat?.status, 'done')
    assert.equal(endedChat?.chatArchived, true)
    assert.equal(snapArchived.metrics.total, snapArchived.metrics.decision + snapArchived.metrics.running + snapArchived.metrics.done)

    // Auto-reactivation: new message arrives with higher lastActivityAt
    const snapReactivated = buildMissionControlSnapshot({
      now: now + 5000,
      workspaces: SAMPLE_WORKSPACES,
      projects: [],
      automations: [],
      activeContext: null,
      l2Cli: {
        ...baseCli,
        chatsByBot: {
          个人助理Bot: [
            ...baseCli.chatsByBot.个人助理Bot.slice(0, 2),
            { id: 'chat-short-2', title: '现在的orca没有提示音，看看什么原因', lastAsked: '还是没声音', lastSaid: '再看系统设置', lastActivityAt: now + 2000, home: false, closed: false }
          ]
        }
      },
      obsidian: null,
      preferences: PREFS,
      chatArchives: {
        'chat-short-2': { archivedAt: recent, lastActivityAtAtArchive: recent - 1000 }
      },
      lastL2SuccessAt: now + 5000
    })

    const reactivated = snapReactivated.tasks.find((t) => t.chatId === 'chat-short-2')
    assert.equal(reactivated?.status, 'running')
    assert.equal(reactivated?.chatArchived, false)
  })

  test('filters scheduled automation run N chats & historical rotated Home chats while preserving human chats, formal items, and snapshot caps (v0.2.3)', () => {
    const now = 1_800_000_000_000
    const recent = now - 60_000
    const knownBots = ['个人助理Bot', '运维Bot']
    const bound = new Set<string>()
    const autoNames = buildNormalizedAutomationNames([
      { name: 'starshop-saas 线上巡检（整点档）' },
      { name: '每日数据早报（消息推送）' }
    ])

    // 1. Direct automation name match + generic `\s+run\s+\d+$` fallback
    assert.equal(isAutomationRunChat('starshop-saas 线上巡检（整点档） run 5', autoNames), true)
    assert.equal(isAutomationRunChat('  STARSHOP-SAAS 线上巡检（整点档）   RUN 12  ', autoNames), true)
    assert.equal(isAutomationRunChat('已删除旧自动化任务 run 3', autoNames), true)
    assert.equal(isAutomationRunChat('帮我查一下 run 1 报错原因', autoNames), false)
    assert.equal(isAutomationRunChat('看看我现在电脑电池的健康度', autoNames), false)

    // 2. Historical rotated Home titles
    assert.equal(isHistoricalHomeTitle('Home'), true)
    assert.equal(isHistoricalHomeTitle('  home chat '), true)
    assert.equal(isHistoricalHomeTitle('Home 页面改版讨论'), false)

    // 3. Standalone short-term chat filter rejects run N & rotated Home, preserves real human chats (even empty title)
    assert.equal(
      isStandaloneShortTermChat(
        { id: 'run-1', title: 'starshop-saas 线上巡检（整点档） run 5', lastAsked: '巡检', lastSaid: '正常', lastActivityAt: recent, home: false, closed: false },
        knownBots,
        bound,
        now,
        CHAT_TASK_WINDOW_MS,
        autoNames
      ),
      false
    )
    assert.equal(
      isStandaloneShortTermChat(
        { id: 'old-home-1', title: 'Home', lastAsked: '旧消息', lastSaid: '旧回复', lastActivityAt: recent, home: false, closed: false },
        knownBots,
        bound,
        now,
        CHAT_TASK_WINDOW_MS,
        autoNames
      ),
      false
    )
    assert.equal(
      isStandaloneShortTermChat(
        { id: 'old-home-2', title: 'Home Chat', lastAsked: '旧消息', lastSaid: '旧回复', lastActivityAt: recent, home: false, closed: false },
        knownBots,
        bound,
        now,
        CHAT_TASK_WINDOW_MS,
        autoNames
      ),
      false
    )
    assert.equal(
      isStandaloneShortTermChat(
        { id: 'human-empty-title', title: '', lastAsked: '新的日报还是有问题，一定要实际审查一遍真实日报', lastSaid: '我来核实', lastActivityAt: recent, home: false, closed: false },
        knownBots,
        bound,
        now,
        CHAT_TASK_WINDOW_MS,
        autoNames
      ),
      true
    )

    // 4. Snapshot test: formal Orca Item titled `... run 1` is untouched; caps enforced on active/archived chat tasks & radar subchats
    const manyActiveChats = Array.from({ length: 34 }, (_, i) => ({
      id: `human-active-${i + 1}`,
      title: `主人手动单开问题 ${i + 1}`,
      lastAsked: `问题内容 ${i + 1}`,
      lastSaid: `回复内容 ${i + 1}`,
      lastActivityAt: recent - (34 - i) * 1000,
      home: false,
      closed: false
    }))
    const manyArchivedChats = Array.from({ length: 9 }, (_, i) => ({
      id: `human-arch-${i + 1}`,
      title: `已结束短期问题 ${i + 1}`,
      lastAsked: `旧问题 ${i + 1}`,
      lastSaid: `已解决 ${i + 1}`,
      lastActivityAt: recent - 100_000 - (9 - i) * 1000,
      home: false,
      closed: false
    }))
    const chatArchives = Object.fromEntries(
      manyArchivedChats.map((c) => [c.id, { archivedAt: recent, lastActivityAtAtArchive: c.lastActivityAt }])
    )
    const noisyAutomationRuns = Array.from({ length: 6 }, (_, i) => ({
      id: `patrol-${i + 1}`,
      title: `starshop-saas 线上巡检（整点档） run ${i + 1}`,
      lastAsked: '自动巡检',
      lastSaid: '全部 200 OK',
      lastActivityAt: recent + i * 100,
      home: false,
      closed: false
    }))

    const snap = buildMissionControlSnapshot({
      now,
      workspaces: SAMPLE_WORKSPACES,
      projects: [],
      automations: [
        {
          id: 'auto-1',
          name: 'starshop-saas 线上巡检（整点档）',
          agent: 'antigravity',
          prompt: '巡检',
          projectId: null,
          hostId: null,
          workspaceId: null,
          workspaceMode: 'new-per-run',
          schedule: '0 * * * *',
          timezone: 'Asia/Shanghai',
          enabled: true,
          nextRunAt: null,
          lastRunAt: recent,
          createdByThisPlugin: false
        }
      ],
      activeContext: null,
      l2Cli: {
        ok: true,
        latencyMs: 120,
        bots: [{ id: 'b1', name: '个人助理Bot', agent: 'antigravity', paused: false }],
        items: [
          // Formal Orca Item with `run 1` in title MUST stay in tasks!
          {
            number: 88,
            title: '俄罗斯电商每日早报 run 1 异常复盘',
            status: 'in_progress',
            owner: { name: '个人助理Bot' },
            chat: { id: 'item-chat-88', title: '早报复盘' },
            lastActivityAt: recent
          }
        ],
        chatsByBot: {
          个人助理Bot: [
            { id: 'real-home', title: 'Home', lastAsked: 'hi', lastSaid: 'hello', lastActivityAt: recent + 5000, home: true, closed: false },
            { id: 'rotated-home', title: 'Home', lastAsked: 'old', lastSaid: 'old', lastActivityAt: recent + 4000, home: false, closed: false },
            ...noisyAutomationRuns,
            ...manyActiveChats,
            ...manyArchivedChats
          ]
        }
      },
      obsidian: null,
      preferences: PREFS,
      chatArchives,
      lastL2SuccessAt: now
    })

    // Formal Item preserved
    assert.ok(snap.tasks.some((t) => t.sourceType === 'orca' && t.itemNumber === 88))
    // No automation run or rotated Home leaked into short-term chat tasks
    const chatTasks = snap.tasks.filter((t) => t.sourceType === 'chat')
    assert.equal(chatTasks.some((t) => /run \d+$/i.test(t.title)), false)
    assert.equal(chatTasks.some((t) => t.title.toLowerCase() === 'home'), false)
    // Caps enforced & sorted newest first
    const activeChats = chatTasks.filter((t) => t.status === 'running')
    const archivedChats = chatTasks.filter((t) => t.status === 'done')
    assert.equal(activeChats.length, MAX_ACTIVE_CHAT_TASKS)
    assert.equal(archivedChats.length, MAX_ARCHIVED_CHAT_TASKS)
    assert.equal(activeChats[0]?.chatId, 'real-home')
    assert.equal(activeChats[0]?.title, 'hi')
    assert.equal(activeChats[1]?.chatId, 'human-active-34')
    assert.equal(archivedChats[0]?.chatId, 'human-arch-9')
    // Single source of truth metrics hold
    assert.equal(snap.metrics.total, snap.metrics.decision + snap.metrics.running + snap.metrics.done)

    // Workspaces subchat dedup + cap: <= 10 chats, excludes rotated Home, keeps real Home + human chats prioritized
    const botRadar = snap.bots.find((b) => b.name === '个人助理Bot')
    assert.ok(botRadar)
    assert.ok(botRadar.chats.length <= MAX_RADAR_CHATS_PER_BOT)
    assert.equal(botRadar.chats.some((c) => c.id === 'rotated-home'), false)
    assert.equal(botRadar.chats.some((c) => c.id === 'real-home'), true)

    // selectDisplayChatsForBot keeps at most 1 latest run per automation prefix when room remains
    const smallMixed = selectDisplayChatsForBot(
      [
        { id: 'human-1', title: '电池健康度', lastActivityAt: 1000, home: false, closed: false },
        ...noisyAutomationRuns
      ],
      autoNames,
      10
    )
    assert.equal(smallMixed.length, 2)
    assert.equal(smallMixed.some((c) => c.id === 'human-1'), true)
    assert.equal(smallMixed.some((c) => c.id === 'patrol-6'), true)
  })

  test('merges cross-bot handoff duplicates cleanly across msg_id, item:N, 3-hop chains, lifecycle boundaries, and anti-false-merge guards (v0.2.4)', () => {
    const now = 1_800_000_000_000
    const knownBots = ['个人助理Bot', '编程Bot', '审查Bot', '运维Bot', '原型Bot']

    // 1. Shared msg_<id> (different titles): 131 (Waiting) -> 133 (In progress)
    const msgMerged = mergeHandoffItems(
      [
        {
          number: 131,
          status: 'waiting',
          title: '「工作与聊天总控」插件：合并交接产生的重复任务卡、修复直达工作区报错',
          owner: { name: '个人助理Bot' },
          chat: { id: 'chat-131', title: '为什么这里会显示两个一样的' },
          wait: { text: '已派单编程Bot（handoff msg_05529dc0b631）修复两处问题', at: now - 5000 },
          createdAt: now - 10000,
          lastActivityAt: now - 5000
        },
        {
          number: 133,
          status: 'in_progress',
          title: '「工作与聊天总控」插件 v0.2.4：合并交接重复任务卡与修复直达工作区报错',
          owner: { name: '编程Bot' },
          chat: { id: 'chat-133', title: '个人助理Bot: 总控面板插件修复（个人助理Bot item:131）' },
          description: '承接个人助理Bot（handoff msg_05529dc0b631 / item:131）任务',
          createdAt: now - 4000,
          lastActivityAt: now - 1000
        }
      ],
      knownBots
    )
    assert.equal(msgMerged.length, 1)
    assert.equal(msgMerged[0].primaryItem.number, 133)
    assert.equal(msgMerged[0].handoffSummary, '由 个人助理Bot item:131 交接')
    assert.equal(msgMerged[0].foldedItems[0]?.chatId, 'chat-131')

    // 2. 3-hop chain A -> B -> C (126 Waiting -> 127 Waiting -> 132 In progress)
    const chainMerged = mergeHandoffItems(
      [
        {
          number: 126,
          status: 'waiting',
          title: '星海商城全站数据表格补齐滚动条与吸顶表头设计规范改造',
          owner: { name: '个人助理Bot' },
          chat: { id: 'chat-126', title: '推单失败排查' },
          wait: { text: '已派单编程Bot（handoff msg_9e6d6775b30a）改造表格', at: now - 8000 },
          createdAt: now - 12000,
          lastActivityAt: now - 8000
        },
        {
          number: 127,
          status: 'waiting',
          title: '星海商城全站数据表格补齐滚动条与吸顶表头设计规范改造',
          owner: { name: '编程Bot' },
          chat: { id: 'chat-127', title: '个人助理Bot: 星海商城表格规范改造' },
          description: '关联个人助理Bot item:126，reply msg_9e6d6775b30a。',
          wait: { text: '等待审查Bot回复 Round 1 独立只读审查结论（已发 question msg_bd48e21d413e）', at: now - 3000 },
          createdAt: now - 7000,
          lastActivityAt: now - 3000
        },
        {
          number: 132,
          status: 'in_progress',
          title: 'Round 1 独立只读审查：星海商城全站数据表格滚动条与吸顶表头规范改造（fb4304e）',
          owner: { name: '审查Bot' },
          chat: { id: 'chat-132', title: '编程Bot: Round 1 独立只读审查：星海商城表格' },
          description: '审查提交 fb4304e。关联个人助理Bot item:126 / 编程Bot item:127。',
          createdAt: now - 2000,
          lastActivityAt: now - 500
        }
      ],
      knownBots
    )
    assert.equal(chainMerged.length, 1)
    assert.equal(chainMerged[0].primaryItem.number, 132)
    assert.equal(chainMerged[0].handoffSummary, '由 个人助理Bot item:126 → 编程Bot item:127 交接')
    assert.deepEqual(
      chainMerged[0].foldedItems.map((e) => e.itemNumber),
      [126, 127]
    )

    // 3. Synthetic mutual reference cycle breaks safely without infinite recursion
    const cyclicMerged = mergeHandoffItems(
      [
        {
          number: 201,
          status: 'waiting',
          title: '双向互引测试',
          owner: { name: '个人助理Bot' },
          description: '关联编程Bot item:202',
          wait: { text: '已交接编程Bot（msg_cycle001）' },
          createdAt: now - 2000
        },
        {
          number: 202,
          status: 'in_progress',
          title: '双向互引测试',
          owner: { name: '编程Bot' },
          description: '关联个人助理Bot item:201（msg_cycle001）',
          createdAt: now - 1000
        }
      ],
      knownBots
    )
    assert.equal(cyclicMerged.length, 1)
    assert.equal(cyclicMerged[0].primaryItem.number, 202)

    // 4. Controlled fallback: exact normalized title + Waiting handoff semantics (no msg_id / item:N)
    const fallbackMerged = mergeHandoffItems(
      [
        {
          number: 301,
          status: 'waiting',
          title: '  云枢网关日报自动对账优化  ',
          owner: { name: '个人助理Bot' },
          wait: { text: '已交接给编程Bot处理，待完成后回传' },
          createdAt: now - 5000
        },
        {
          number: 302,
          status: 'in_progress',
          title: '云枢网关日报自动对账优化',
          owner: { name: '编程Bot' },
          createdAt: now - 4000
        }
      ],
      knownBots
    )
    assert.equal(fallbackMerged.length, 1)
    assert.equal(fallbackMerged[0].primaryItem.number, 302)
    assert.equal(fallbackMerged[0].handoffSummary, '由 个人助理Bot item:301 交接')

    // 5. Lifecycle boundary: Receiver Done + Sender Needs you MUST NEVER swallow Needs you!
    const needsYouProtected = mergeHandoffItems(
      [
        {
          number: 124,
          status: 'needs_you',
          title: '星海商城推单自愈补齐物流批次详情页惰性回刷兜底',
          owner: { name: '个人助理Bot' },
          chat: { id: 'chat-124', title: '推单失败排查' },
          question: { text: '物流批次详情页惰性回刷改造已过审，请选择上线方式？' },
          events: [
            { id: 'e1', kind: 'made', at: now - 9000 },
            { id: 'e2', kind: 'status', data: { to: 'waiting', note: '已派单编程Bot（handoff msg_3209fea5daac）' }, at: now - 8000 },
            { id: 'e3', kind: 'status', data: { to: 'needs_you' }, at: now - 1000 }
          ],
          createdAt: now - 9000,
          lastActivityAt: now - 1000
        },
        {
          number: 125,
          status: 'done',
          title: '星海商城推单自愈补齐物流批次详情页惰性回刷兜底',
          owner: { name: '编程Bot' },
          chat: { id: 'chat-125', title: '个人助理Bot: 星海商城推单自愈补齐物流批次详情页惰性回刷兜底' },
          description: '关联个人助理Bot item:124。基于 starshop-web main 开发。',
          events: [
            { id: 'e4', kind: 'status', data: { to: 'waiting', note: '等待 审查Bot 独立审查并回复 msg_77deda411e02' }, at: now - 5000 }
          ],
          createdAt: now - 7000,
          lastActivityAt: now - 2000
        },
        {
          number: 130,
          status: 'done',
          title: '独立只读审查：星海商城推单自愈补齐物流批次详情页惰性回刷兜底（f0a397e）',
          owner: { name: '审查Bot' },
          description: '回应编程Bot 提问（msg_77deda411e02，关联个人助理Bot item:124 / 编程Bot item:125）',
          createdAt: now - 4000,
          lastActivityAt: now - 2500
        }
      ],
      knownBots
    )
    assert.equal(needsYouProtected.length, 1)
    assert.equal(needsYouProtected[0].primaryItem.number, 124)
    assert.equal(needsYouProtected[0].primaryItem.status, 'needs_you')
    assert.equal(needsYouProtected[0].handoffSummary, '协办已完结：编程Bot item:125 → 审查Bot item:130')

    // 6. Both Done -> merged into 1 single Done card (origin primary)
    const bothDone = mergeHandoffItems(
      [
        {
          number: 113,
          status: 'done',
          title: '星海商城推单全链路自愈与自动重试机制改造',
          owner: { name: '个人助理Bot' },
          createdAt: now - 50000,
          lastActivityAt: now - 20000
        },
        {
          number: 114,
          status: 'done',
          title: '星海商城推单全链路自愈与自动重试机制改造',
          owner: { name: '编程Bot' },
          chat: { id: 'chat-114', title: '个人助理Bot: 星海商城推单全链路自愈' },
          description: '承接个人助理Bot 交接（关联 item:113）。',
          createdAt: now - 45000,
          lastActivityAt: now - 21000
        }
      ],
      knownBots
    )
    assert.equal(bothDone.length, 1)
    assert.equal(bothDone[0].primaryItem.number, 113)
    assert.equal(bothDone[0].handoffSummary, '协办已完结：编程Bot item:114')

    // 7. Anti-false-merge negative cases
    const nonMerged = mergeHandoffItems(
      [
        // 7a. Same bot, identical title -> MUST NOT merge
        { number: 401, status: 'waiting', title: '同名同Bot独立任务', owner: { name: '编程Bot' }, wait: { text: '交接等待中' } },
        { number: 402, status: 'in_progress', title: '同名同Bot独立任务', owner: { name: '编程Bot' } },
        // 7b. Different bots, identical title, NEITHER waiting/handoff nor structural ref -> MUST NOT merge
        { number: 403, status: 'in_progress', title: '每周例行复盘整理', owner: { name: '个人助理Bot' } },
        { number: 404, status: 'in_progress', title: '每周例行复盘整理', owner: { name: '运维Bot' } },
        // 7c. Different bots, mentions another bot name in text but different title & no structural ref -> MUST NOT merge
        { number: 405, status: 'in_progress', title: '检查腾讯云磁盘空间', owner: { name: '运维Bot' }, description: '稍后同步给个人助理Bot' },
        { number: 406, status: 'in_progress', title: '更新 Obsidian 总控周报', owner: { name: '个人助理Bot' } },
        // 7d. Waiting targeting 运维Bot MUST NOT fallback-merge with same-titled item of 原型Bot
        { number: 407, status: 'waiting', title: '服务器监控看板改造', owner: { name: '个人助理Bot' }, wait: { text: '已派单运维Bot排查指标' } },
        { number: 408, status: 'in_progress', title: '服务器监控看板改造', owner: { name: '原型Bot' } },
        // 7e. Real-world regression: bug report #131 citing #125 as screenshot example MUST NOT merge with #125!
        {
          number: 501,
          status: 'waiting',
          title: '「工作与聊天总控」插件：合并交接产生的重复任务卡',
          owner: { name: '个人助理Bot' },
          chat: { id: 'c-501', title: '为什么这里会显示两个一样的' },
          description: '主人截图：「星海商城推单自愈」显示两张卡（个人助理Bot item:500 Waiting 已交接 + 编程Bot item:502 接手）',
          wait: { text: '已派单编程Bot（handoff msg_unique501）修复插件' }
        },
        {
          number: 502,
          status: 'done',
          title: '星海商城推单自愈补齐物流批次详情页惰性回刷兜底',
          owner: { name: '编程Bot' },
          description: '关联个人助理Bot item:500。',
          events: [{ id: 'ev-502', kind: 'status', data: { to: 'waiting', note: '等待审查Bot回复 msg_rev502' } }]
        }
      ],
      knownBots
    )
    assert.equal(nonMerged.length, 10)

    // 8. End-to-end snapshot check: CanonicalMetrics consistency + primary chatId preserved + sourceOwner accurate
    const snap = buildMissionControlSnapshot({
      now,
      workspaces: [
        ...SAMPLE_WORKSPACES,
        {
          id: 'folder:reviewer',
          kind: 'folder',
          name: '审查Bot',
          path: '/Users/demo/.orca/bots/bot-5',
          branch: null,
          hostId: 'local',
          status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: now }
        }
      ],
      projects: [],
      automations: [],
      activeContext: null,
      l2Cli: {
        ok: true,
        latencyMs: 110,
        bots: [
          { id: 'b1', name: '个人助理Bot', agent: 'antigravity', paused: false },
          { id: 'b2', name: '编程Bot', agent: 'antigravity', paused: false },
          { id: 'b3', name: '审查Bot', agent: 'antigravity', paused: false }
        ],
        items: [
          // Merged pair: 131 (waiting) + 133 (in_progress) => 1 running card (133)
          {
            number: 131,
            status: 'waiting',
            title: '总控面板插件修复',
            owner: { name: '个人助理Bot' },
            chat: { id: 'chat-131', title: '为什么这里会显示两个一样的' },
            wait: { text: '已派单编程Bot（handoff msg_05529dc0b631）修复', at: now - 5000 },
            lastActivityAt: now - 5000
          },
          {
            number: 133,
            status: 'in_progress',
            title: '「工作与聊天总控」插件 v0.2.4 修复',
            owner: { name: '编程Bot' },
            chat: { id: 'chat-133', title: '个人助理Bot: 总控修复' },
            description: '承接个人助理Bot（handoff msg_05529dc0b631 / item:131）',
            lastActivityAt: now - 1000
          },
          // Lifecycle boundary: 124 (needs_you) + 125 (done) => 1 decision card (124)
          {
            number: 124,
            status: 'needs_you',
            title: '星海商城推单自愈改造',
            owner: { name: '个人助理Bot' },
            chat: { id: 'chat-124', title: '推单失败排查' },
            question: { text: '请选择上线方式？' },
            lastActivityAt: now - 1500
          },
          {
            number: 125,
            status: 'done',
            title: '星海商城推单自愈改造',
            owner: { name: '编程Bot' },
            chat: { id: 'chat-125', title: '个人助理Bot: 星海商城推单自愈改造' },
            description: '关联个人助理Bot item:124。',
            lastActivityAt: now - 2000
          },
          // Unmerged waiting item: verifies sourceOwner stays 个人助理Bot & resolves handoff chatId via chatsByBot!
          {
            number: 140,
            status: 'waiting',
            title: '独立待承接任务验证',
            owner: { name: '个人助理Bot' },
            chat: { id: 'chat-140', title: '待承接讨论' },
            wait: { text: '已派单编程Bot跟进（item:140）', at: now - 3000 },
            events: [
              { id: 'e140-1', kind: 'made', at: now - 4000 },
              { id: 'e140-2', kind: 'status', data: { to: 'waiting', note: '已派单编程Bot跟进（item:140）' }, at: now - 3000 }
            ],
            lastActivityAt: now - 3000
          }
        ],
        chatsByBot: {
          个人助理Bot: [
            { id: 'chat-131', title: '为什么这里会显示两个一样的', lastAsked: 'hi', lastActivityAt: now - 5000, home: false }
          ],
          编程Bot: [
            { id: 'chat-140-coder', title: '个人助理Bot: 独立待承接任务验证（item:140）', lastAsked: 'handoff', lastActivityAt: now - 2500, home: false }
          ]
        }
      },
      obsidian: null,
      preferences: PREFS,
      lastL2SuccessAt: now
    })

    // 5 raw items collapsed to 3 cards: #124 (decision), #133 (running), #140 (running); folded chat-131 does NOT leak as chat task
    assert.equal(snap.tasks.length, 3)
    assert.equal(snap.metrics.total, 3)
    assert.equal(snap.metrics.decision, 1)
    assert.equal(snap.metrics.running, 2)
    assert.equal(snap.metrics.done, 0)
    assert.equal(snap.metrics.total, snap.metrics.decision + snap.metrics.running + snap.metrics.done)

    const card133 = snap.tasks.find((t) => t.itemNumber === 133)
    assert.ok(card133)
    assert.equal(card133.owner, '编程Bot')
    assert.equal(card133.sourceOwner, '编程Bot')
    assert.equal(card133.target.chatId, 'chat-133')
    assert.equal(card133.apiMethod, 'bot.chats.open')
    assert.equal(card133.handoffSummary, '由 个人助理Bot item:131 交接')

    const card124 = snap.tasks.find((t) => t.itemNumber === 124)
    assert.ok(card124)
    assert.equal(card124.status, 'decision')
    assert.equal(card124.sourceOwner, '个人助理Bot')
    assert.equal(card124.target.chatId, 'chat-124')
    assert.equal(card124.handoffSummary, '协办已完结：编程Bot item:125')

    const card140 = snap.tasks.find((t) => t.itemNumber === 140)
    assert.ok(card140)
    assert.equal(card140.sourceOwner, '个人助理Bot')
    assert.equal(card140.target.botName, '编程Bot')
    assert.equal(card140.target.chatId, 'chat-140-coder')
    assert.equal(card140.apiMethod, 'bot.chats.open')
  })

  test('preserves independent parent tasks across multi-root fan-in shared children without cross-parent merging (v0.2.4 Round 2 P1-1)', () => {
    const now = 1_800_000_000_000
    const knownBots = ['个人助理Bot', '编程Bot', '审查Bot']

    // Case 1: A1(waiting) + A2(waiting) -> B(done)
    // Both A1 and A2 stay independent running cards; B folds as completed sub-work without creating a 3rd card or swallowing A1.
    const snap1 = buildMissionControlSnapshot({
      now,
      workspaces: SAMPLE_WORKSPACES,
      projects: [],
      automations: [],
      activeContext: null,
      l2Cli: {
        ok: true,
        latencyMs: 90,
        bots: [
          { id: 'b1', name: '个人助理Bot', agent: 'antigravity', paused: false },
          { id: 'b2', name: '编程Bot', agent: 'antigravity', paused: false }
        ],
        items: [
          {
            number: 124,
            status: 'waiting',
            title: '星海商城推单自愈补齐物流批次详情页惰性回刷兜底',
            owner: { name: '个人助理Bot' },
            chat: { id: 'chat-124', title: '推单失败排查' },
            wait: { text: '已派单编程Bot（handoff msg_batch134）合入 main', at: now - 3000 },
            createdAt: now - 10000,
            lastActivityAt: now - 3000
          },
          {
            number: 126,
            status: 'waiting',
            title: '星海商城全站数据表格补齐滚动条与吸顶表头设计规范改造',
            owner: { name: '个人助理Bot' },
            chat: { id: 'chat-126', title: '推单失败排查' },
            wait: { text: '已派单编程Bot（handoff msg_batch134）合入 main', at: now - 2000 },
            createdAt: now - 9000,
            lastActivityAt: now - 2000
          },
          {
            number: 134,
            status: 'done',
            title: '合入 f0a397e 与 fb4304e 至 starshop-web 本地 main 并全量回归',
            owner: { name: '编程Bot' },
            chat: { id: 'chat-134', title: '个人助理Bot: 批量合入 main' },
            description: '承接个人助理Bot handoff msg_batch134，关联 item:124 / item:126 批量合入。',
            createdAt: now - 2500,
            lastActivityAt: now - 1000
          }
        ],
        chatsByBot: {}
      },
      obsidian: null,
      preferences: PREFS,
      lastL2SuccessAt: now
    })
    assert.equal(snap1.tasks.length, 2)
    assert.equal(snap1.metrics.total, 2)
    assert.equal(snap1.metrics.running, 2)
    assert.equal(snap1.metrics.done, 0)
    const c1_124 = snap1.tasks.find((t) => t.itemNumber === 124)
    const c1_126 = snap1.tasks.find((t) => t.itemNumber === 126)
    assert.ok(c1_124 && c1_126)
    assert.equal(c1_124.handoffSummary, '协办已完结：编程Bot item:134')
    assert.equal(c1_126.handoffSummary, '协办已完结：编程Bot item:134')
    assert.equal(c1_126.handoffSummary?.includes('由 个人助理Bot item:124'), false)

    // Case 2: A1(needs_you) + A2(waiting) -> B(done)
    // A1 in decision, A2 in running; A2 MUST NOT be swallowed into A1!
    const snap2 = buildMissionControlSnapshot({
      now,
      workspaces: SAMPLE_WORKSPACES,
      projects: [],
      automations: [],
      activeContext: null,
      l2Cli: {
        ok: true,
        latencyMs: 90,
        bots: [
          { id: 'b1', name: '个人助理Bot', agent: 'antigravity', paused: false },
          { id: 'b2', name: '编程Bot', agent: 'antigravity', paused: false }
        ],
        items: [
          {
            number: 124,
            status: 'needs_you',
            title: '星海商城推单自愈补齐物流批次详情页惰性回刷兜底',
            owner: { name: '个人助理Bot' },
            chat: { id: 'chat-124', title: '推单失败排查' },
            question: { text: '请选择上线方式？' },
            createdAt: now - 10000,
            lastActivityAt: now - 1000
          },
          {
            number: 126,
            status: 'waiting',
            title: '星海商城全站数据表格补齐滚动条与吸顶表头设计规范改造',
            owner: { name: '个人助理Bot' },
            chat: { id: 'chat-126', title: '推单失败排查' },
            wait: { text: '已派单编程Bot（handoff msg_batch134）改造表格', at: now - 2000 },
            createdAt: now - 9000,
            lastActivityAt: now - 2000
          },
          {
            number: 134,
            status: 'done',
            title: '合入 f0a397e 与 fb4304e 至 starshop-web 本地 main 并全量回归',
            owner: { name: '编程Bot' },
            chat: { id: 'chat-134', title: '个人助理Bot: 批量合入 main' },
            description: '关联个人助理Bot item:124 / item:126，handoff msg_batch134。',
            createdAt: now - 2500,
            lastActivityAt: now - 1500
          }
        ],
        chatsByBot: {}
      },
      obsidian: null,
      preferences: PREFS,
      lastL2SuccessAt: now
    })
    assert.equal(snap2.tasks.length, 2)
    assert.equal(snap2.metrics.total, 2)
    assert.equal(snap2.metrics.decision, 1)
    assert.equal(snap2.metrics.running, 1)
    assert.equal(snap2.metrics.done, 0)
    assert.equal(snap2.tasks.find((t) => t.itemNumber === 124)?.status, 'decision')
    assert.equal(snap2.tasks.find((t) => t.itemNumber === 126)?.status, 'running')

    // Case 3: A1(waiting) + A2(waiting) -> B(in_progress)
    // Both A1 and A2 stay independent running cards (zero 3rd duplicate card, zero fake A1 -> A2 arrow),
    // and both reuse active shared B's exact chatId/botName for direct jump!
    const snap3 = buildMissionControlSnapshot({
      now,
      workspaces: SAMPLE_WORKSPACES,
      projects: [],
      automations: [],
      activeContext: null,
      l2Cli: {
        ok: true,
        latencyMs: 90,
        bots: [
          { id: 'b1', name: '个人助理Bot', agent: 'antigravity', paused: false },
          { id: 'b2', name: '编程Bot', agent: 'antigravity', paused: false }
        ],
        items: [
          {
            number: 124,
            status: 'waiting',
            title: '星海商城推单自愈补齐物流批次详情页惰性回刷兜底',
            owner: { name: '个人助理Bot' },
            chat: { id: 'chat-124', title: '推单失败排查' },
            wait: { text: '已派单编程Bot（handoff msg_live134）合入 main', at: now - 3000 },
            createdAt: now - 10000,
            lastActivityAt: now - 3000
          },
          {
            number: 126,
            status: 'waiting',
            title: '星海商城全站数据表格补齐滚动条与吸顶表头设计规范改造',
            owner: { name: '个人助理Bot' },
            chat: { id: 'chat-126', title: '推单失败排查' },
            wait: { text: '已派单编程Bot（handoff msg_live134）合入 main', at: now - 2500 },
            createdAt: now - 9000,
            lastActivityAt: now - 2500
          },
          {
            number: 134,
            status: 'in_progress',
            title: '合入 f0a397e 与 fb4304e 至 starshop-web 本地 main 并全量回归',
            owner: { name: '编程Bot' },
            chat: { id: 'chat-134-live', title: '个人助理Bot: 批量合入 main' },
            description: '承接个人助理Bot handoff msg_live134，关联 item:124 / item:126 批量合入。',
            createdAt: now - 2000,
            lastActivityAt: now - 500
          }
        ],
        chatsByBot: {}
      },
      obsidian: null,
      preferences: PREFS,
      lastL2SuccessAt: now
    })
    assert.equal(snap3.tasks.length, 2)
    assert.equal(snap3.metrics.total, 2)
    assert.equal(snap3.metrics.running, 2)
    assert.equal(snap3.tasks.some((t) => t.itemNumber === 134), false)
    const c3_124 = snap3.tasks.find((t) => t.itemNumber === 124)
    const c3_126 = snap3.tasks.find((t) => t.itemNumber === 126)
    assert.ok(c3_124 && c3_126)
    assert.equal(c3_124.sourceOwner, '个人助理Bot')
    assert.equal(c3_126.sourceOwner, '个人助理Bot')
    assert.equal(c3_124.handoffSummary, '协办中：编程Bot item:134')
    assert.equal(c3_126.handoffSummary, '协办中：编程Bot item:134')
    assert.equal(c3_124.handoffSummary?.includes('→'), false)
    assert.equal(c3_124.target.chatId, 'chat-134-live')
    assert.equal(c3_124.target.botName, '编程Bot')
    assert.equal(c3_124.apiMethod, 'bot.chats.open')
    assert.equal(c3_126.target.chatId, 'chat-134-live')
    assert.equal(c3_126.apiMethod, 'bot.chats.open')

    // Case 4: A1(done) + A2(done) + A3(done) -> shared B(done) / C(done) (real #4/#6/#9 -> #10/#12 repro)
    const doneFanIn = mergeHandoffItems(
      [
        { number: 4, status: 'done', title: '补齐 云枢网关 正向运费自动提取', owner: { name: '个人助理Bot' }, createdAt: now - 9000 },
        { number: 6, status: 'done', title: '补齐 云枢网关 退货两项费用自动提取', owner: { name: '个人助理Bot' }, createdAt: now - 8000 },
        { number: 9, status: 'done', title: '补齐 云枢网关 转化率自动提取', owner: { name: '个人助理Bot' }, createdAt: now - 7000 },
        {
          number: 10,
          status: 'done',
          title: '补齐 云枢网关 转化率自动提取',
          owner: { name: '编程Bot' },
          chat: { id: 'c10', title: '个人助理Bot: 转化率自动提取' },
          description: '来自个人助理Bot 顺接交接（关联 item:9）',
          createdAt: now - 6000
        },
        {
          number: 12,
          status: 'done',
          title: '审查 云枢网关 第 1–3 项自动提取改动',
          owner: { name: '审查Bot' },
          chat: { id: 'c12', title: '个人助理Bot: 审查自动提取' },
          description: '来自个人助理Bot 移交（关联 item:4 / item:6 / item:9）',
          createdAt: now - 5000
        }
      ],
      knownBots
    )
    assert.equal(doneFanIn.length, 3)
    assert.deepEqual(
      doneFanIn.map((g) => g.primaryItem.number).sort((a, b) => a - b),
      [4, 6, 9]
    )
    const g4 = doneFanIn.find((g) => g.primaryItem.number === 4)!
    const g6 = doneFanIn.find((g) => g.primaryItem.number === 6)!
    const g9 = doneFanIn.find((g) => g.primaryItem.number === 9)!
    assert.equal(g4.handoffSummary, '协办已完结：审查Bot item:12')
    assert.equal(g6.handoffSummary, '协办已完结：审查Bot item:12')
    // Parallel siblings #10 and #12 have NO directed path between them -> MUST use '、', NOT '→'
    assert.equal(g9.handoffSummary, '协办已完结：编程Bot item:10、审查Bot item:12')

    // Case 5: Multi-root shared node in `needs_you` is NOT swallowed, and formats parallel roots with '、' (not '→')
    const sharedNeedsYou = mergeHandoffItems(
      [
        { number: 601, status: 'waiting', title: '任务甲', owner: { name: '个人助理Bot' }, wait: { text: '已派单编程Bot（msg_s603）' }, createdAt: now - 3000 },
        { number: 602, status: 'waiting', title: '任务乙', owner: { name: '个人助理Bot' }, wait: { text: '已派单编程Bot（msg_s603）' }, createdAt: now - 2000 },
        { number: 603, status: 'needs_you', title: '合并方案确认', owner: { name: '编程Bot' }, description: '承接 msg_s603（关联 item:601 / item:602）', createdAt: now - 1000 }
      ],
      knownBots
    )
    assert.equal(sharedNeedsYou.length, 3)
    const g603 = sharedNeedsYou.find((g) => g.primaryItem.number === 603)!
    assert.equal(g603.handoffSummary, '由 个人助理Bot item:601、个人助理Bot item:602 交接')
  })

  test('stops counting Obsidian note todos in aggregation: no obsidian sourceType, Obsidian P0, or Obsidian 主线 (v0.2.5)', () => {
    const now = 1_800_000_000_000
    const snap = buildMissionControlSnapshot({
      now,
      workspaces: SAMPLE_WORKSPACES,
      projects: [],
      automations: [],
      activeContext: null,
      l2Cli: {
        ok: true,
        latencyMs: 40,
        bots: [{ id: 'b1', name: '个人助理Bot', agent: 'antigravity', paused: false }],
        items: [],
        chatsByBot: {}
      },
      obsidian: {
        ok: true,
        filePath: PREFS.obsidianPlanPath,
        mtimeMs: now,
        error: null,
        p0Items: [
          { id: 'obs-p0-1', tag: '内容工坊', text: '敲定发布时间', checked: false },
          { id: 'obs-p0-2', tag: '云枢网关', text: '核对物流账单', checked: false }
        ],
        tracks: [
          {
            id: 'track-eff',
            index: 1,
            pathHint: '',
            blockers: [],
            name: '个人效率',
            stage: '推进中',
            summaryLines: ['效率主线'],
            todos: ['整理本周待办']
          }
        ],
        blockers: [],
        archivedCount: 0
      },
      preferences: PREFS,
      lastL2SuccessAt: now
    })

    assert.equal(snap.tasks.some((t) => t.sourceType === 'obsidian'), false)
    assert.equal(snap.tasks.some((t) => /Obsidian P0|Obsidian 主线|笔记/.test(t.owner)), false)
    assert.equal(snap.metrics.total, 0)
    assert.equal(snap.metrics.total, snap.metrics.decision + snap.metrics.running + snap.metrics.done)
    assert.equal(snap.l2Status.obsidianAvailable, false)
    assert.equal(snap.l2Status.obsidianReason, '笔记待办不再计入')
    const cap = formatStatusBarPayload(snap)
    assert.equal(cap.text.includes('Obsidian'), false)
    assert.equal(cap.tooltip.includes('Obsidian P0'), false)
  })

  test('includes owner project-worktree chats, dedups workers, caps merged short chats at 30, and keeps snapshot far below 256KiB (v0.2.5)', () => {
    const now = 1_800_000_000_000
    const recent = now - 60_000
    const longPrompt = '帮我直接操作一些'.padEnd(4000, '。')
    const workspaces = [
      ...SAMPLE_WORKSPACES,
      {
        id: 'wt:setup',
        kind: 'worktree' as const,
        name: 'Setup github issue templates',
        project: 'starshop-web',
        path: '/Users/demo/orca/workspaces/starshop-web/runner',
        branch: 'refs/heads/feat/runner',
        hostId: 'local',
        status: { state: 'inactive' as const, unread: false, terminalCount: 0, lastActivityAt: recent }
      },
      {
        id: 'wt:ai',
        kind: 'worktree' as const,
        name: 'AI 能力',
        project: 'starshop-web',
        path: '/Users/demo/orca/workspaces/starshop-web/AI-能力',
        branch: 'refs/heads/feat/ai',
        hostId: 'local',
        status: { state: 'permission' as const, unread: false, terminalCount: 0, lastActivityAt: recent - 1000 }
      },
      {
        id: 'wt:nexus',
        kind: 'worktree' as const,
        name: 'nexus-api',
        project: 'nexus-api',
        path: '/Users/demo/code/nexus-api',
        branch: 'refs/heads/main',
        hostId: 'local',
        status: { state: 'inactive' as const, unread: false, terminalCount: 0, lastActivityAt: recent - 2000 }
      }
    ]
    const agent = (
      id: string,
      extra: Record<string, unknown> = {}
    ) => ({
      orcaSessionId: id,
      paneKey: `pane-${id}`,
      conversationName: extra.conversationName as string | undefined,
      prompt: (extra.prompt as string | undefined) ?? '普通提问',
      lastAssistantMessage: (extra.lastAssistantMessage as string | undefined) ?? '普通回复',
      state: (extra.state as string | undefined) ?? 'done',
      updatedAt: (extra.updatedAt as number | undefined) ?? recent,
      activity: {
        listed: true,
        title: extra.title as string | undefined,
        sortAt: extra.sortAt as number | undefined,
        ...(extra.activity as object | undefined)
      },
      parentPaneKey: extra.parentPaneKey as string | undefined
    })

    const snap = buildMissionControlSnapshot({
      now,
      workspaces,
      projects: [],
      automations: [{ id: 'a1', name: '日报巡检', agent: 'grok', prompt: 'x', projectId: null, hostId: null, workspaceId: null, workspaceMode: 'existing', schedule: null, timezone: 'Asia/Shanghai', enabled: true, nextRunAt: null, lastRunAt: null, createdByThisPlugin: false }],
      activeContext: null,
      l2Cli: {
        ok: true,
        latencyMs: 30,
        bots: [{ id: 'b1', name: '个人助理Bot', agent: 'antigravity', paused: false }],
        items: [
          { number: 9, title: '已立项', status: 'in_progress', owner: { name: '个人助理Bot' }, chat: { id: 'bound-session' }, lastActivityAt: recent }
        ],
        chatsByBot: {
          个人助理Bot: [
            { id: 'bot-short-1', title: '电池健康度', lastAsked: '看看电池', lastSaid: '正常', lastActivityAt: recent + 5000, home: false, closed: false }
          ]
        },
        projectWorktrees: [
          {
            worktreeId: 'wt-setup',
            workspaceKind: 'git',
            repo: 'starshop-web',
            path: '/Users/demo/orca/workspaces/starshop-web/runner',
            displayName: 'Setup github issue templates',
            isArchived: false,
            botHome: false,
            bot: null,
            linkedItems: [],
            agents: [
              agent('sess-setup-a', { conversationName: '我想要的朋友给我的项目在github提需求', title: '我想要的朋友给我的项目在github提需求', prompt: longPrompt, updatedAt: recent, sortAt: recent }),
              agent('sess-setup-b', { conversationName: '系统功能优化与问题修复', title: '系统功能优化与问题修复', prompt: '启动本地我先看看效果', updatedAt: recent - 1000, sortAt: recent - 1000 })
            ]
          },
          {
            worktreeId: 'wt-ai',
            workspaceKind: 'git',
            repo: 'starshop-web',
            path: '/Users/demo/orca/workspaces/starshop-web/AI-能力',
            displayName: 'AI 能力',
            isArchived: false,
            agents: [agent('sess-ai', { conversationName: 'Adding MCP Features to Starshop', state: 'permission', updatedAt: recent - 2000, sortAt: recent - 500 })]
          },
          {
            worktreeId: 'wt-nexus',
            workspaceKind: 'git',
            repo: 'nexus-api',
            path: '/Users/demo/code/nexus-api',
            displayName: '云枢网关',
            isArchived: false,
            agents: [agent('sess-nexus', { conversationName: '新闻摘要任务', updatedAt: recent - 3000 })]
          },
          {
            worktreeId: 'wt-bot-child',
            workspaceKind: 'git',
            repo: 'starshop-web',
            path: '/tmp/child',
            displayName: 'feat-dispatch-self-healing',
            bot: '编程Bot',
            workspaceLineage: { parentWorkspaceKey: 'folder:coder' },
            linkedItems: [],
            agents: [agent('sess-child', { conversationName: '子 Worker', prompt: 'You are working inside Orca, a multi-agent IDE. Your task ID is: task_x' })]
          },
          {
            worktreeId: 'wt-linked',
            workspaceKind: 'git',
            repo: 'nexus-api',
            path: '/tmp/linked',
            displayName: 'linked',
            linkedItems: [{ number: 1 }],
            agents: [agent('sess-linked', { conversationName: '已绑 Item 的工作树' })]
          },
          {
            worktreeId: 'wt-folder',
            workspaceKind: 'folder-workspace',
            repo: 'Bots',
            path: '/tmp/bots',
            displayName: '商城开发',
            botHome: true,
            agents: [agent('bot-group-member-abc', { conversationName: '个人助理Bot', prompt: '──── From: ORCA' })]
          },
          {
            worktreeId: 'wt-noise',
            workspaceKind: 'git',
            repo: 'starshop-web',
            path: '/tmp/noise',
            displayName: 'noise',
            agents: [
              agent('sess-hidden', { conversationName: '隐藏会话', activity: { listed: false } }),
              agent('sess-folded', { conversationName: '折叠子面板', parentPaneKey: 'parent-pane', activity: { foldedChild: true, childOf: 'parent-pane' } }),
              agent('sess-setup', { conversationName: '初始化', prompt: 'Getting set up' }),
              agent('sess-run', { conversationName: '日报巡检 run 4', prompt: '自动' }),
              agent('bound-session', { conversationName: '与 Bot Item 重复', prompt: '重复' }),
              agent('bot-short-1', { conversationName: '与短期对话重复', prompt: '重复' })
            ]
          },
          {
            worktreeId: 'wt-archived-tree',
            workspaceKind: 'git',
            repo: 'nexus-api',
            path: '/tmp/archived',
            displayName: 'old',
            isArchived: true,
            agents: [agent('sess-archived-tree', { conversationName: '归档工作树' })]
          }
        ]
      },
      obsidian: null,
      preferences: PREFS,
      chatArchives: {
        'sess-nexus': { archivedAt: recent - 4000, lastActivityAtAtArchive: recent - 3000 }
      },
      lastL2SuccessAt: now
    })

    const projectTasks = snap.tasks.filter((t) => t.chatKind === 'project')
    assert.equal(projectTasks.length, 4)
    const setupTasks = projectTasks.filter((t) => t.owner.includes('Setup github issue templates'))
    assert.equal(setupTasks.length, 2)
    assert.equal(setupTasks[0]?.owner, '项目对话 · 星海商城 (Setup github issue templates)')
    assert.deepEqual(setupTasks[0]?.stages.map((s) => s.short), ['提问', '已回复', '待收尾'])
    assert.equal(setupTasks[0]?.apiMethod, 'terminal.focus')
    assert.equal(setupTasks[0]?.target.botName, undefined)
    assert.equal(setupTasks[0]?.target.worktreeId, 'wt-setup')
    assert.equal(setupTasks[0]?.target.terminalId, 'orca_session_id:sess-setup-a')
    assert.equal('chatAskedPreview' in setupTasks[0]!, false)
    assert.equal('chatSaidPreview' in setupTasks[0]!, false)

    const ai = projectTasks.find((t) => t.chatId === 'sess-ai')
    assert.equal(ai?.status, 'decision')
    assert.equal(ai?.owner, '项目对话 · 星海商城 (AI 能力)')
    assert.equal(ai?.target.workspaceId, 'wt:ai')

    const nexus = snap.tasks.find((t) => t.chatId === 'sess-nexus')
    assert.equal(nexus?.status, 'done')
    assert.equal(nexus?.chatArchived, true)
    assert.equal(nexus?.owner, '项目对话 · 云枢网关')

    assert.equal(snap.tasks.some((t) => t.chatId === 'sess-child' || t.chatId === 'sess-linked' || t.chatId === 'sess-hidden' || t.chatId === 'sess-folded' || t.chatId === 'sess-setup' || t.chatId === 'sess-run' || t.chatId === 'bound-session' && t.chatKind === 'project'), false)
    assert.equal(snap.metrics.total, snap.metrics.decision + snap.metrics.running + snap.metrics.done)

    const setupTree = snap.groupsAndTrees.find((t) => t.name === 'Setup github issue templates')
    const aiTree = snap.groupsAndTrees.find((t) => t.name === 'AI 能力')
    assert.equal(setupTree?.chatCount, 2)
    assert.equal(setupTree?.chats.length, 2)
    assert.equal(setupTree?.chats[0]?.openMode, 'project')
    assert.equal(aiTree?.chatCount, 1)

    const reactivated = buildMissionControlSnapshot({
      now: now + 10_000,
      workspaces,
      projects: [],
      automations: [],
      activeContext: null,
      l2Cli: {
        ok: true,
        latencyMs: 10,
        bots: [],
        items: [],
        chatsByBot: {},
        projectWorktrees: [
          {
            worktreeId: 'wt-nexus',
            workspaceKind: 'git',
            repo: 'nexus-api',
            path: '/Users/demo/code/nexus-api',
            displayName: 'nexus-api',
            agents: [agent('sess-nexus', { conversationName: '新闻摘要任务', updatedAt: recent - 3000, sortAt: now + 1000 })]
          }
        ]
      },
      obsidian: null,
      preferences: PREFS,
      chatArchives: {
        'sess-nexus': { archivedAt: recent - 4000, lastActivityAtAtArchive: recent - 3000 }
      },
      lastL2SuccessAt: now
    })
    assert.equal(reactivated.tasks.find((t) => t.chatId === 'sess-nexus')?.status, 'running')

    const filler = Array.from({ length: 40 }, (_, i) =>
      agent(`fill-${i}`, { conversationName: `填充对话 ${i}`, updatedAt: recent - i, prompt: 'x'.repeat(3000), lastAssistantMessage: 'y'.repeat(3000) })
    )
    const bulky = buildMissionControlSnapshot({
      now,
      workspaces,
      projects: [],
      automations: [],
      activeContext: null,
      l2Cli: {
        ok: true,
        latencyMs: 10,
        bots: [{ id: 'b1', name: '个人助理Bot', agent: 'antigravity', paused: false }],
        items: [],
        chatsByBot: {
          个人助理Bot: Array.from({ length: 20 }, (_, i) => ({
            id: `bot-cap-${i}`,
            title: `Bot 短期 ${i}`,
            lastAsked: '问',
            lastSaid: '答',
            lastActivityAt: recent + 10_000 - i,
            home: false,
            closed: false
          }))
        },
        projectWorktrees: [
          {
            worktreeId: 'wt-fill',
            workspaceKind: 'git',
            repo: 'starshop-web',
            path: '/tmp/fill',
            displayName: 'fill',
            agents: filler
          }
        ]
      },
      obsidian: null,
      preferences: PREFS,
      lastL2SuccessAt: now
    })
    const activeShort = bulky.tasks.filter((t) => t.sourceType === 'chat' && t.status !== 'done')
    assert.equal(activeShort.length, MAX_ACTIVE_CHAT_TASKS)
    assert.equal(activeShort[0]?.chatId, 'bot-cap-0')
    const bytes = Buffer.byteLength(JSON.stringify(bulky), 'utf8')
    assert.ok(bytes < 64 * 1024, `snapshot is ${bytes} bytes, expected far below 256 KiB`)
    assert.ok(bytes < 256 * 1024)
  })

  test('classifies project vs independent question vs general item accurately and exposes zero-text reply telemetry (v0.2.6)', () => {
    const now = 1_800_000_000_000
    const recent = now - 30_000
    const longAsk = '长提问原文_SECRET_ASK_'.padEnd(260, 'A')
    const longReply = '长回复原文_SECRET_REPLY_'.padEnd(260, 'B')
    const longDesc = '长描述原文_SECRET_DESC_包含多项目_starshop-web_云枢网关_mission-control-panel_'.padEnd(260, 'C')
    const longQuestion = '长拍板原文_SECRET_QUESTION_'.padEnd(260, 'D')

    assert.equal(describeToolActivity('execute', 'AI'), 'AI 正在执行终端命令')
    assert.equal(describeToolActivity('edit_file', 'AI'), 'AI 正在编写修改代码')
    assert.equal(describeToolActivity(null, '个人助理Bot'), '个人助理Bot 正在思考生成回复')
    assert.equal(describeToolActivity('execute', ''), '正在执行终端命令')

    const snap = buildMissionControlSnapshot({
      now,
      workspaces: SAMPLE_WORKSPACES,
      projects: [
        { id: 'proj-alpha', name: 'my-crm-app', kind: 'git', hostId: 'local', path: '/Users/demo/code/my-crm-app' }
      ],
      automations: [],
      activeContext: null,
      l2Cli: {
        ok: true,
        latencyMs: 50,
        bots: [
          { id: 'b1', name: '个人助理Bot', agent: 'antigravity', paused: false },
          { id: 'b2', name: '运维Bot', agent: 'antigravity', paused: false }
        ],
        items: [
          {
            number: 158,
            status: 'needs_you',
            title: '建立每日夜间全量工作复盘与自进化闭环',
            description: longDesc,
            question: { text: longQuestion },
            owner: { name: '运维Bot' },
            chat: { id: 'item-chat-158', title: '夜间复盘闭环' },
            lastActivityAt: recent
          },
          {
            number: 159,
            status: 'in_progress',
            title: 'my-crm-app 客户同步性能调优',
            description: longDesc,
            owner: { name: '个人助理Bot' },
            chat: { id: 'item-chat-159', title: '客户同步调优' },
            lastActivityAt: recent - 500
          }
        ],
        chatsByBot: {
          个人助理Bot: [
            // Unread AI reply with disclaimer mentioning 云枢网关/星海商城 in lastSaid -> MUST stay 独立提问!
            {
              id: 'chat-battery',
              title: '看看我现在电脑电池的健康度',
              lastAsked: longAsk,
              lastSaid: '健康度 91%（注：本次未触碰 云枢网关 与星海商城项目）',
              lastActivityAt: recent - 1000,
              home: false,
              closed: false
            },
            // Currently working even though historical lastSaid exists -> MUST show ai_working!
            {
              id: 'chat-xhs-working',
              title: '内容工坊短视频封面选题讨论',
              lastAsked: '再帮我改一版标题',
              lastSaid: '上一轮旧回复',
              lastActivityAt: recent - 2000,
              home: false,
              closed: false
            },
            // Listed=false stale unread in worktree ps MUST NOT mark replied_unread!
            {
              id: 'chat-hidden-unread',
              title: 'macOS 快捷指令配置方法',
              lastAsked: '怎么配置',
              lastSaid: '打开快捷指令 App',
              lastActivityAt: recent - 3000,
              home: false,
              closed: false
            },
            // Waiting for AI reply (interrupted)
            {
              id: 'chat-interrupted',
              title: '为什么终端字体发虚',
              lastAsked: '帮我查下原因',
              lastSaid: '',
              lastActivityAt: recent - 4000,
              home: false,
              closed: false
            }
          ]
        },
        projectWorktrees: [
          {
            worktreeId: 'folder:assistant',
            workspaceKind: 'folder-workspace',
            repo: 'Bots',
            displayName: '个人助理Bot',
            bot: true,
            agents: [
              {
                orcaSessionId: 'chat-battery',
                state: 'done',
                lastAssistantMessage: longReply,
                updatedAt: recent - 1000,
                activity: { listed: true, unread: true, status: 'done' }
              },
              {
                orcaSessionId: 'chat-xhs-working',
                state: 'working',
                toolName: 'execute',
                lastAssistantMessage: '上一轮旧回复',
                updatedAt: recent - 2000,
                activity: { listed: true, unread: false, status: 'working' }
              },
              {
                orcaSessionId: 'chat-hidden-unread',
                state: 'done',
                lastAssistantMessage: '打开快捷指令 App',
                updatedAt: recent - 3000,
                activity: { listed: false, unread: true, status: 'done' }
              },
              {
                orcaSessionId: 'chat-interrupted',
                state: 'done',
                interrupted: true,
                lastAssistantMessage: null,
                updatedAt: recent - 4000,
                activity: { listed: true, unread: false, status: 'done' }
              }
            ]
          },
          {
            worktreeId: 'wt-starshop',
            workspaceKind: 'git',
            repo: 'starshop-web',
            path: '/Users/demo/orca/workspaces/starshop-web/starshop-v2-redesign',
            displayName: 'starshop-v2-redesign',
            isArchived: false,
            agents: [
              {
                orcaSessionId: 'proj-sess-1',
                conversationName: '星海商城支付流程优化',
                prompt: longAsk,
                lastAssistantMessage: null,
                state: 'permission',
                updatedAt: recent - 500,
                activity: { listed: true, unread: false, status: 'permission' }
              }
            ]
          }
        ]
      },
      obsidian: null,
      preferences: PREFS,
      lastL2SuccessAt: now
    })

    // 1. General formal item without specific project -> 通用任务 + 待你拍板
    const item158 = snap.tasks.find((t) => t.itemNumber === 158)!
    assert.equal(item158.categoryKind, 'general')
    assert.equal(item158.project, '通用任务')
    assert.equal(item158.categoryLabel, '通用任务')
    assert.equal(item158.scopeSubLabel, '#158 · 运维Bot')
    assert.equal(item158.replyState, 'needs_human')
    assert.equal(item158.replyLabel, '待你拍板')
    assert.equal(item158.currentStageLabel, '2/3 等待拍板')
    assert.equal(item158.activitySummary, '已提交方案，等待你拍板决策')
    assert.equal(item158.responseNeed, 'required')

    // 2. Dynamic git project matched from inputs.projects
    const item159 = snap.tasks.find((t) => t.itemNumber === 159)!
    assert.equal(item159.categoryKind, 'project')
    assert.equal(item159.project, 'my-crm-app')
    assert.equal(item159.categoryLabel, '项目 · my-crm-app')

    // 3. Independent question with unread AI reply (despite 云枢网关/星海商城 in lastSaid!)
    const battery = snap.tasks.find((t) => t.chatId === 'chat-battery')!
    assert.equal(battery.categoryKind, 'question')
    assert.equal(battery.project, '独立提问')
    assert.equal(battery.categoryLabel, '独立提问')
    assert.equal(battery.scopeSubLabel, '个人助理Bot')
    assert.equal(battery.replyState, 'replied_unread')
    assert.equal(battery.replyLabel, 'AI 已回复 · 未读')
    assert.equal(battery.currentStageLabel, '2/3 待查看')
    assert.equal(battery.activitySummary, '有未读新回复，点击直接查看')
    assert.equal(battery.unreadReply, true)
    assert.equal(battery.responseNeed, 'check_reply')
    assert.deepEqual(battery.stages.map((s) => s.short), ['提问', '已回复', '待收尾'])

    // 4. Working state overrides historical lastSaid -> AI 回复中…
    const xhsWorking = snap.tasks.find((t) => t.chatId === 'chat-xhs-working')!
    assert.equal(xhsWorking.categoryKind, 'project')
    assert.equal(xhsWorking.categoryLabel, '项目 · 内容工坊')
    assert.equal(xhsWorking.scopeSubLabel, 'AI 问答 · 个人助理Bot')
    assert.equal(xhsWorking.replyState, 'ai_working')
    assert.equal(xhsWorking.replyLabel, 'AI 回复中…')
    assert.equal(xhsWorking.currentStageLabel, '2/3 AI 作答')
    assert.equal(xhsWorking.activitySummary, '正在执行终端命令 · 无需响应')
    assert.equal(xhsWorking.responseNeed, 'none')

    // 5. Listed=false stale unread is ignored -> normal replied (read)
    const hiddenUnread = snap.tasks.find((t) => t.chatId === 'chat-hidden-unread')!
    assert.equal(hiddenUnread.categoryKind, 'question')
    assert.equal(hiddenUnread.replyState, 'replied')
    assert.equal(hiddenUnread.replyLabel, 'AI 已回复')
    assert.equal(hiddenUnread.currentStageLabel, '2/3 待收尾')
    assert.equal(hiddenUnread.activitySummary, '已回答完毕 · 无需响应')
    assert.equal(hiddenUnread.unreadReply, false)
    assert.equal(hiddenUnread.responseNeed, 'optional')

    // 6. Interrupted without reply -> 回复已中断
    const interrupted = snap.tasks.find((t) => t.chatId === 'chat-interrupted')!
    assert.equal(interrupted.replyState, 'interrupted')
    assert.equal(interrupted.replyLabel, '回复已中断')
    assert.equal(interrupted.currentStageLabel, '2/3 已中断')
    assert.equal(interrupted.stages[1].short, '已中断')
    assert.equal(interrupted.responseNeed, 'optional')

    // 7. Project conversation awaiting permission -> 项目 · 星海商城 + 待你授权
    const projPerm = snap.tasks.find((t) => t.chatId === 'proj-sess-1')!
    assert.equal(projPerm.categoryKind, 'project')
    assert.equal(projPerm.categoryLabel, '项目 · 星海商城')
    assert.equal(projPerm.scopeSubLabel, '项目对话 · starshop-v2-redesign')
    assert.equal(projPerm.replyState, 'needs_human')
    assert.equal(projPerm.replyLabel, '待你授权')
    assert.equal(projPerm.currentStageLabel, '2/3 待授权')
    assert.equal(projPerm.responseNeed, 'required')

    // 8. Zero raw prompt/reply/description leaks across all task telemetry & stages, and compact 1-line summaries
    for (const t of snap.tasks) {
      assert.equal('chatAskedPreview' in t, false)
      assert.equal('chatSaidPreview' in t, false)
      assert.ok(t.activitySummary.length <= 24, `activitySummary too long (${t.activitySummary.length}): ${t.activitySummary}`)
      const blob = [t.activitySummary, t.responseLabel, ...t.stages.map((s) => s.note)].join('\n')
      assert.equal(blob.includes('SECRET_ASK'), false)
      assert.equal(blob.includes('SECRET_REPLY'), false)
      assert.equal(blob.includes('SECRET_DESC'), false)
      assert.equal(blob.includes('SECRET_QUESTION'), false)
    }

    // 9. Workspaces radar subchats also omit raw text and reflect live reply state
    const asstBot = snap.bots.find((b) => b.name === '个人助理Bot')!
    const batterySub = asstBot.chats.find((c) => c.id === 'chat-battery')!
    assert.equal(batterySub.state, '已回复 · 未读')
    assert.equal(batterySub.unread, true)
    assert.equal('lastAsked' in batterySub, false)
    assert.equal('lastSaid' in batterySub, false)
    const xhsSub = asstBot.chats.find((c) => c.id === 'chat-xhs-working')!
    assert.equal(xhsSub.state, 'AI 回复中')
  })

  test('renders complete end-to-end pipeline stages, isolates per-chat L1 working state, and identifies scheduled waiting items (v0.2.8)', () => {
    const now = new Date(2026, 11, 17, 7, 35, 0).getTime()
    const wakesAt = new Date(2026, 11, 21, 7, 35, 0).getTime()

    // Fallback scheduled wait parsing (no automation link) and non-scheduled wait rejection
    assert.deepEqual(
      extractScheduledWaitInfo({
        number: 81,
        title: '早报核对',
        status: 'waiting',
        wait: { text: '等 2026-12-18 07:15 核对早报；到点提醒会唤醒', at: now }
      }, now),
      { shortDate: '12-18', dateTime: '12-18 07:15' }
    )
    assert.equal(
      extractScheduledWaitInfo({
        number: 82,
        title: '普通等待',
        status: 'waiting',
        wait: { text: '已派单编程Bot（item:82）推进中', at: now }
      }),
      null
    )

    const snap = buildMissionControlSnapshot({
      now,
      workspaces: [
        {
          id: 'folder:assistant',
          kind: 'folder',
          name: '个人助理Bot',
          path: '/Users/demo/.orca/bots/bot-3',
          branch: null,
          hostId: 'local',
          // Another chat inside 个人助理Bot is actively working!
          status: { state: 'working', unread: false, terminalCount: 2, lastActivityAt: now }
        },
        {
          id: 'folder:coder',
          kind: 'folder',
          name: '编程Bot',
          path: '/Users/demo/.orca/bots/bot-4',
          branch: null,
          hostId: 'local',
          status: { state: 'done', unread: false, terminalCount: 0, lastActivityAt: now - 5000 }
        },
        {
          id: 'folder:reviewer',
          kind: 'folder',
          name: '审查Bot',
          path: '/Users/demo/.orca/bots/bot-5',
          branch: null,
          hostId: 'local',
          status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: now - 8000 }
        },
        {
          id: 'folder:ops',
          kind: 'folder',
          name: '运维Bot',
          path: '/Users/demo/.orca/bots/bot-6',
          branch: null,
          hostId: 'local',
          status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: now - 9000 }
        }
      ],
      projects: [],
      automations: [],
      activeContext: null,
      l2Cli: {
        ok: true,
        latencyMs: 65,
        bots: [
          { id: 'b1', name: '个人助理Bot', agent: 'antigravity', paused: false },
          { id: 'b2', name: '编程Bot', agent: 'antigravity', paused: false },
          { id: 'b3', name: '审查Bot', agent: 'antigravity', paused: false },
          { id: 'b4', name: '运维Bot', agent: 'antigravity', paused: false }
        ],
        items: [
          // Case A: #73 sleeping scheduled wait with automation link + multi-stage events
          {
            number: 73,
            status: 'waiting',
            title: '启动 云枢网关 Milestone 1 连续 7 天实跑验收',
            owner: { name: '个人助理Bot' },
            chat: { id: 'chat-73', title: '看看云枢网关的工作进度' },
            wait: {
              text: 'Day 2/7 已全绿通关；等待运行至 Day 7 SECRET_WAIT_TEXT',
              at: now - 2000
            },
            links: [
              {
                kind: 'automation',
                ref: 'auto-day7',
                name: '云枢网关 M1 7天实跑 Day 7 终验',
                active: true,
                wakesAt
              }
            ],
            events: [
              { id: 'e73-1', kind: 'made', at: now - 200_000 },
              { id: 'e73-2', kind: 'status', data: { to: 'needs_you' }, at: now - 150_000 },
              {
                id: 'e73-3',
                kind: 'status',
                data: { to: 'waiting', note: '已派 运维Bot 执行 Day 2 只读留档核验' },
                at: now - 100_000
              }
            ],
            lastActivityAt: now - 2000
          },
          // Case B: #200 + #201 cross-bot handoff chain with completed dispatch review
          {
            number: 200,
            status: 'needs_you',
            title: '总控面板全流程直显方案拍板',
            owner: { name: '个人助理Bot' },
            chat: { id: 'chat-200', title: '总控全流程方案' },
            question: { text: '是否确认发布上线？' },
            links: [
              {
                kind: 'dispatch',
                ref: 'ctx_rev200',
                title: '独立只读审查：总控面板全流程改版',
                state: 'completed'
              }
            ],
            events: [{ id: 'e200-1', kind: 'made', at: now - 50_000 }],
            createdAt: now - 50_000,
            lastActivityAt: now - 1000
          },
          {
            number: 201,
            status: 'done',
            title: '总控面板全流程直显方案拍板',
            owner: { name: '编程Bot' },
            chat: { id: 'chat-201', title: '个人助理Bot: 总控全流程改版' },
            description: '承接个人助理Bot item:200 开发实现。',
            createdAt: now - 40_000,
            lastActivityAt: now - 10_000
          }
        ],
        chatsByBot: {
          个人助理Bot: [
            {
              id: 'chat-other-busy',
              title: '另一个正在执行中的问答',
              lastAsked: '跑一下构建',
              lastSaid: '',
              lastActivityAt: now - 500,
              home: false,
              closed: false
            }
          ]
        },
        projectWorktrees: [
          {
            worktreeId: 'folder:assistant',
            workspaceKind: 'folder-workspace',
            repo: 'Bots',
            displayName: '个人助理Bot',
            bot: true,
            agents: [
              {
                orcaSessionId: 'chat-other-busy',
                state: 'working',
                toolName: 'execute',
                updatedAt: now - 500,
                activity: { listed: true, unread: false, status: 'working' }
              }
            ]
          }
        ]
      },
      obsidian: null,
      preferences: PREFS,
      lastL2SuccessAt: now
    })

    // Verify Case A (#73): NO cross-session working bleed, scheduled waiting badge + full 5-stage pipeline
    const card73 = snap.tasks.find((t) => t.itemNumber === 73)!
    assert.ok(card73)
    assert.equal(card73.replyState, 'waiting_ai')
    assert.equal(card73.replyLabel, '定时等待 · 12-21')
    assert.equal(card73.activitySummary, '等待 12-21 07:35 定时唤醒')
    assert.ok(card73.activitySummary.length <= 24)
    assert.deepEqual(
      card73.stages.map((s) => s.short),
      ['立项', '评审', '运维', '定时', '闭环']
    )
    assert.deepEqual(
      card73.stages.map((s) => s.status),
      ['done', 'done', 'done', 'running', 'pending']
    )
    const stageNotes73 = [card73.activitySummary, card73.responseLabel, ...card73.stages.map((s) => s.note)].join('\n')
    assert.equal(stageNotes73.includes('SECRET_WAIT_TEXT'), false)

    // Verify Case B (#200 merged with #201 + dispatch review): full cross-bot stages & per-stage jump targets
    const card200 = snap.tasks.find((t) => t.itemNumber === 200)!
    assert.ok(card200)
    assert.equal(snap.tasks.some((t) => t.itemNumber === 201), false)
    assert.deepEqual(
      card200.stages.map((s) => s.short),
      ['立项', '编程', '审查', '拍板', '闭环']
    )
    assert.deepEqual(
      card200.stages.map((s) => s.status),
      ['done', 'done', 'done', 'decision', 'pending']
    )
    const coderStage = card200.stages.find((s) => s.short === '编程')!
    assert.equal(coderStage.target?.botName, '编程Bot')
    assert.equal(coderStage.target?.chatId, 'chat-201')
    const reviewStage = card200.stages.find((s) => s.short === '审查')!
    assert.equal(reviewStage.target?.botName, '审查Bot')
    const decisionStage = card200.stages.find((s) => s.short === '拍板')!
    assert.equal(decisionStage.target, undefined)

    // Unrelated working chat inside 个人助理Bot still shows ai_working properly
    const busyChat = snap.tasks.find((t) => t.chatId === 'chat-other-busy')!
    assert.equal(busyChat.replyState, 'ai_working')
  })

  test('shared or reused working chats only mark the actually in_progress item as 执行中', () => {
    const now = new Date(2026, 11, 19, 22, 11, 0).getTime()
    const sharedChatId = 'bot-group-member-nexus-dev'
    const directChatId = 'direct-nexus-dev'
    const items = [
      {
        number: 81,
        status: 'waiting',
        title: '云枢网关每日报告改接新数据底座',
        owner: { name: '个人助理Bot' },
        chat: { id: sharedChatId, title: '网关开发' },
        wait: { text: '等待回传', at: now - 2000 },
        lastActivityAt: now - 2000
      },
      {
        number: 182,
        status: 'in_progress',
        title: '云枢网关工作台精简',
        owner: { name: '个人助理Bot' },
        chat: { id: sharedChatId, title: '网关开发' },
        lastActivityAt: now - 1000
      },
      {
        number: 183,
        status: 'planned',
        title: '星海商城店铺工具（延后实施）',
        owner: { name: '个人助理Bot' },
        chat: { id: directChatId, title: '网关开发' },
        lastActivityAt: now - 500
      }
    ]
    const makeSnap = (state: string) =>
      buildMissionControlSnapshot({
        now,
        workspaces: SAMPLE_WORKSPACES,
        projects: [],
        automations: [],
        activeContext: null,
        l2Cli: {
          ok: true,
          latencyMs: 1,
          bots: [{ id: 'b1', name: '个人助理Bot', agent: 'dsh', paused: false }],
          items,
          chatsByBot: {
            个人助理Bot: [
              { id: sharedChatId, title: '网关开发', lastAsked: '调整范围', lastSaid: '已处理', lastActivityAt: now },
              { id: directChatId, title: '网关开发', lastAsked: '调整范围', lastSaid: '已处理', lastActivityAt: now }
            ]
          },
          projectWorktrees: [sharedChatId, directChatId].map((sid) => ({
            workspaceKind: 'folder',
            worktreeId: `w-${sid}`,
            repo: 'Bots',
            bot: '个人助理Bot',
            path: '/Users/demo/.orca/bots/bot-3',
            agents: [
              {
                orcaSessionId: sid,
                state,
                lastAssistantMessage: '已处理',
                updatedAt: now,
                activity: { listed: true, status: state, unread: true, title: '网关开发' }
              }
            ]
          }))
        },
        obsidian: null,
        preferences: PREFS,
        chatArchives: {},
        lastL2SuccessAt: now
      })

    const working = makeSnap('working')
    const card81 = working.tasks.find((t) => t.itemNumber === 81)!
    const card182 = working.tasks.find((t) => t.itemNumber === 182)!
    const card183 = working.tasks.find((t) => t.itemNumber === 183)!
    assert.equal(card182.replyState, 'ai_working')
    assert.equal(card81.replyState, 'waiting_ai')
    assert.equal(card81.replyLabel, '等待回传')
    assert.equal(card183.replyState, 'waiting_ai')
    assert.equal(card183.replyLabel, '排队待推')
    assert.equal(working.tasks.filter((t) => t.sourceType === 'orca' && t.replyState === 'ai_working').length, 1)

    // Unread replies in a shared/reused chat also belong to that chat, not to
    // waiting/planned items that merely point at it.
    const idleUnread = makeSnap('done')
    assert.equal(idleUnread.tasks.find((t) => t.itemNumber === 81)!.replyState, 'waiting_ai')
    assert.equal(idleUnread.tasks.find((t) => t.itemNumber === 183)!.replyState, 'waiting_ai')
    assert.equal(idleUnread.tasks.find((t) => t.itemNumber === 182)!.replyState, 'replied_unread')
  })

  test('marks an in_progress item as 执行中 while its linked dispatch worker or child session is still running', () => {
    const now = new Date(2026, 11, 19, 23, 30, 0).getTime()
    const chatId = 'bot-group-member-714e6497-f3b8-4811-b000-b981a52fbc1f'
    const parentPaneKey = `structured-agent-session-${chatId}:173b26b4-f845-4789-a6f8-659da1de58de`
    const activeLink = {
      kind: 'dispatch',
      ref: 'ctx_3cdb243d16da',
      title: '独立审查 FAIL：修复共同业务日默认逻辑与回归断言后复审',
      state: 'working',
      agent: 'dsh',
      startedAt: now - 3000,
      settledAt: null
    }
    const baseItems = [
      {
        number: 182,
        status: 'in_progress',
        title: '云枢网关工作台精简：只展示数据底座中的运营参考数据',
        owner: { name: '个人助理Bot' },
        chat: { id: chatId, title: '网关开发' },
        links: [activeLink],
        lastActivityAt: now - 1000
      },
      {
        number: 81,
        status: 'waiting',
        title: '云枢网关每日报告改接新数据底座',
        owner: { name: '个人助理Bot' },
        chat: { id: chatId, title: '网关开发' },
        wait: { text: '等待回传', at: now - 2000 },
        lastActivityAt: now - 2000
      }
    ]
    const baseCli = {
      bots: [{ id: 'b1', name: '个人助理Bot', agent: 'dsh', paused: false }],
      items: baseItems,
      chatsByBot: {
        个人助理Bot: [
          {
            id: chatId,
            title: '网关开发',
            lastAsked: '继续',
            lastSaid: '我先用 Orca CLI 核对一下',
            lastActivityAt: now
          }
        ]
      }
    }
    const idleWorktree = {
      workspaceKind: 'folder',
      worktreeId: 'w-bot',
      repo: 'Bots',
      bot: '个人助理Bot',
      path: '/Users/demo/.orca/bots/bot-3',
      agents: [
        {
          orcaSessionId: chatId,
          state: 'done',
          lastAssistantMessage: '我先用 Orca CLI 核对一下',
          updatedAt: now,
          activity: { listed: true, status: 'done', unread: true, title: '网关开发' }
        }
      ]
    }
    const childWorktree = {
      workspaceKind: 'git',
      worktreeId: 'nexus-ops-data-v4',
      repo: 'nexus-api',
      bot: '个人助理Bot',
      path: '/Users/demo/orca/workspaces/nexus-api/nexus-ops-data-v4',
      agents: [
        {
          orcaSessionId: 'b3b4ae3a-3edc-477e-8642-a0c5af9b2af8',
          paneKey: 'structured-agent-session-b3b4ae3a:3d8c313f',
          parentPaneKey,
          state: 'working',
          toolName: 'bash',
          taskTitle: activeLink.title,
          updatedAt: now,
          activity: {
            listed: true,
            status: 'working',
            unread: true,
            title: '云枢网关运营数据面板精简规划（只读）',
            childOf: parentPaneKey
          }
        }
      ]
    }

    const withChild = queueSnapshot({
      ...baseCli,
      projectWorktrees: [idleWorktree, childWorktree]
    })
    const task182 = withChild.tasks.find((t) => t.itemNumber === 182)!
    const task81 = withChild.tasks.find((t) => t.itemNumber === 81)!
    assert.equal(task182.replyState, 'ai_working')
    assert.equal(task182.replyLabel, 'AI 执行中…')
    assert.ok(task182.activitySummary.includes('正在执行终端命令'))
    assert.equal(task81.replyState, 'waiting_ai')
    assert.equal(withChild.tasks.filter((t) => t.itemNumber !== 81 && t.replyState === 'ai_working').length, 1)

    // Dispatch link alone is enough when worktree child telemetry is unavailable.
    const dispatchOnly = queueSnapshot({
      ...baseCli,
      projectWorktrees: [idleWorktree]
    })
    const task182Dispatch = dispatchOnly.tasks.find((t) => t.itemNumber === 182)!
    assert.equal(task182Dispatch.replyState, 'ai_working')
    assert.ok(task182Dispatch.activitySummary.includes('dsh 执行中'))

    // Once the dispatch is settled and no child worker is running, the same
    // idle unread chat is reported as a reply instead of 执行中.
    const settled = queueSnapshot({
      ...baseCli,
      items: [
        { ...baseItems[0], links: [{ ...activeLink, state: 'completed', settledAt: now }] },
        baseItems[1]
      ],
      projectWorktrees: [idleWorktree]
    })
    const task182Settled = settled.tasks.find((t) => t.itemNumber === 182)!
    assert.equal(task182Settled.replyState, 'replied_unread')
  })

  test('excludes canceled items regardless of whether Orca spells the status canceled or cancelled', () => {
    const now = nowForQueues
    const snap = queueSnapshot({
      items: [
        { number: 73, status: 'canceled', title: '已取消事项', owner: { name: '个人助理Bot' }, lastActivityAt: now - 100 },
        { number: 74, status: 'cancelled', title: '别名拼写取消事项', owner: { name: '个人助理Bot' }, lastActivityAt: now - 200 },
        { number: 75, status: 'planned', title: '仍在排期的事项', owner: { name: '个人助理Bot' }, lastActivityAt: now - 300 }
      ]
    })
    assert.deepEqual(snap.tasks.map((t) => t.itemNumber), [75])
    assert.equal(snap.tasks.some((t) => t.itemNumber === 73 || t.itemNumber === 74), false)
    assert.equal(snap.metrics.running, 1)
    assert.equal(snap.metrics.done, 0)
  })

  test('resolves current open task accurately across project chat, stage chat, shared group chat, Home chat, and non-task tabs', () => {
    const now = nowForQueues
    const nexusWorktree: HostWorkspaceRecord = {
      id: 'repo::/Users/demo/code/nexus-api',
      kind: 'worktree',
      name: 'feat/nexus-milestone-1',
      project: 'nexus-api',
      path: '/Users/demo/code/nexus-api',
      branch: 'refs/heads/feat/nexus-milestone-1',
      hostId: 'local',
      status: { state: 'done', unread: false, terminalCount: 0, lastActivityAt: now - 1000 }
    }
    const assistantWs: HostWorkspaceRecord = {
      id: 'folder:assistant',
      kind: 'folder',
      name: '个人助理Bot',
      path: '/Users/demo/.orca/bots/bot-3',
      branch: null,
      hostId: 'local',
      status: { state: 'done', unread: false, terminalCount: 1, lastActivityAt: now - 2000 }
    }
    const coderWs: HostWorkspaceRecord = {
      id: 'folder:coder',
      kind: 'folder',
      name: '编程Bot',
      path: '/Users/demo/.orca/bots/bot-4',
      branch: null,
      hostId: 'local',
      status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: now - 500 }
    }

    const baseCli: L2CliCollection = {
      ok: true,
      latencyMs: 5,
      bots: [
        { id: 'b1', name: '个人助理Bot', agent: 'antigravity', paused: false },
        { id: 'b2', name: '编程Bot', agent: 'codex', paused: false }
      ],
      items: [
        {
          number: 182,
          status: 'in_progress',
          title: '云枢网关工作台精简',
          owner: { name: '个人助理Bot' },
          chat: { id: 'group-nexus', kind: 'chat', title: '网关开发' },
          lastActivityAt: now - 1000,
          events: [
            { id: 'e1', kind: 'made', at: now - 5000 },
            { id: 'e2', kind: 'status', data: { to: 'in_progress', note: '已交接 编程Bot' }, at: now - 3000 }
          ]
        },
        {
          number: 81,
          status: 'done',
          title: '云枢网关日报旧事项',
          owner: { name: '个人助理Bot' },
          chat: { id: 'group-nexus', kind: 'chat', title: '网关开发' },
          lastActivityAt: now - 2000
        },
        {
          number: 183,
          status: 'waiting',
          title: '星海商城店铺工具延后',
          owner: { name: '个人助理Bot' },
          chat: { id: 'group-nexus', kind: 'chat', title: '网关开发' },
          lastActivityAt: now - 1500
        },
        {
          number: 190,
          status: 'done',
          title: '历史在 Home 完结的旧事项',
          owner: { name: '个人助理Bot' },
          chat: { id: 'home-assistant', kind: 'home', title: 'Home' },
          lastActivityAt: now - 50000
        },
        {
          number: 201,
          status: 'in_progress',
          title: '跨 Bot 协同任务',
          owner: { name: '个人助理Bot' },
          chat: { id: 'chat-main-201', kind: 'chat', title: '协同主对话' },
          lastActivityAt: now - 800,
          links: [{ kind: 'item', botName: '编程Bot', itemNumber: 202 }]
        },
        {
          number: 202,
          status: 'in_progress',
          title: '协同子阶段：实现 API',
          owner: { name: '编程Bot' },
          chat: { id: 'chat-sub-202', kind: 'chat', title: '编程Bot 实现 API' },
          lastActivityAt: now - 600
        }
      ],
      chatsByBot: {
        个人助理Bot: [
          { id: 'home-assistant', title: 'Home', home: true, lastActivityAt: now - 1000 },
          { id: 'group-nexus', title: '网关开发', lastActivityAt: now - 1000 },
          { id: 'chat-main-201', title: '协同主对话', lastActivityAt: now - 800 }
        ],
        编程Bot: [
          { id: 'chat-sub-202', title: '编程Bot 实现 API', lastActivityAt: now - 600 }
        ]
      },
      projectWorktrees: [
        {
          worktreeId: nexusWorktree.id,
          repo: 'nexus-api',
          path: nexusWorktree.path,
          displayName: nexusWorktree.name,
          agents: [
            {
              orcaSessionId: '3c9e3a45-cf50-4b55-b51e-532b2a6b49f2',
              conversationName: '云枢网关盘点自动化',
              state: 'working',
              toolName: 'bash',
              updatedAt: now - 300,
              activity: { listed: true, status: 'working', unread: false, sortAt: now - 300 }
            }
          ]
        }
      ]
    }

    const buildWithFocus = (
      activeFocus: {
        workspaceId?: string | null
        activeTabId?: string | null
        activeTabType?: string | null
        activeTabTitle?: string | null
        activeSessionId?: string | null
        activeTerminalId?: string | null
      } | null,
      lastOpenedHint?: { taskId?: string | null; sessionId?: string | null; workspaceId?: string | null; at?: number } | null
    ) =>
      buildMissionControlSnapshot({
        now,
        workspaces: [nexusWorktree, assistantWs, coderWs],
        projects: [],
        automations: [],
        activeContext: { workspaceId: nexusWorktree.id, displayName: nexusWorktree.name, branch: 'feat/nexus-milestone-1', terminals: [] },
        activeFocus,
        lastOpenedHint,
        l2Cli: baseCli,
        obsidian: null,
        preferences: PREFS,
        lastL2SuccessAt: now
      })

    // 1. Project worktree chat matches 1:1 by activeSessionId
    const projSnap = buildWithFocus({
      workspaceId: `id:${nexusWorktree.id}`,
      activeTabId: 'agent-session:3c9e3a45-cf50-4b55-b51e-532b2a6b49f2',
      activeTabType: 'agent-session',
      activeSessionId: '3c9e3a45-cf50-4b55-b51e-532b2a6b49f2'
    })
    assert.equal(projSnap.currentOpen?.kind, 'task')
    assert.equal(projSnap.currentOpen?.taskId, 'task-project-3c9e3a45-cf50-4b55-b51e-532b2a6b49f2')
    assert.equal(projSnap.currentOpen?.scopeLabel, '云枢网关')
    assert.equal(projSnap.currentOpen?.tone, 'working')

    // 2. Shared group chat prioritizes non-done high-priority item (#182 over #183 and done #81) and shows count
    const sharedSnap = buildWithFocus({
      workspaceId: assistantWs.id,
      activeTabType: 'agent-session',
      activeSessionId: 'chat:orca_session_id:group-nexus'
    })
    assert.equal(sharedSnap.currentOpen?.kind, 'task')
    assert.equal(sharedSnap.currentOpen?.itemNumber, 182)
    assert.equal(sharedSnap.currentOpen?.scopeLabel, '云枢网关 #182')
    assert.equal(sharedSnap.currentOpen?.subLabel, '共 2 项关联')

    // 2b. lastOpenedHint disambiguates shared group chat to #183
    const hintedSnap = buildWithFocus(
      {
        workspaceId: assistantWs.id,
        activeTabType: 'agent-session',
        activeSessionId: 'group-nexus'
      },
      { taskId: 'task-item-183', sessionId: 'group-nexus', workspaceId: assistantWs.id, at: now }
    )
    assert.equal(hintedSnap.currentOpen?.itemNumber, 183)
    assert.equal(hintedSnap.currentOpen?.subLabel, '共 2 项关联')

    // 3. Cross-bot handoff stage chat matches parent task with stage subLabel
    const stageTask = projSnap.tasks.find((t) => t.itemNumber === 201 || t.itemNumber === 202)
    assert.ok(stageTask)
    const handoffOpen = resolveCurrentOpenStatus({
      mode: 'full',
      tasks: [
        {
          ...stageTask!,
          id: 'task-item-201',
          itemNumber: 201,
          title: '跨 Bot 协同任务',
          sourceType: 'orca',
          chatId: 'chat-main-201',
          target: { label: '协同主对话', chatId: 'chat-main-201', botName: '个人助理Bot' },
          stages: [
            {
              id: 'st-202',
              short: '编程',
              full: '编程实现',
              bot: '编程Bot',
              status: 'running',
              ref: 'item:202',
              time: '刚刚',
              layer: 'L2',
              note: '',
              preferredMethod: 'bot.chats.open',
              target: { label: '编程Bot 实现 API', chatId: 'chat-sub-202', botName: '编程Bot' }
            }
          ]
        }
      ],
      workspaces: [assistantWs, coderWs],
      cliBotNames: new Set(['个人助理Bot', '编程Bot']),
      chatsByBot: baseCli.chatsByBot,
      cliItems: baseCli.items,
      activeContext: null,
      activeFocus: {
        workspaceId: coderWs.id,
        activeTabType: 'agent-session',
        activeSessionId: 'chat-sub-202'
      }
    })
    assert.equal(handoffOpen?.kind, 'task')
    assert.equal(handoffOpen?.taskId, 'task-item-201')
    assert.equal(handoffOpen?.subLabel, '编程Bot · 编程')

    // 4. Bot Home chat ignores done historical item and honestly falls back to context
    const homeSnap = buildWithFocus({
      workspaceId: assistantWs.id,
      activeTabType: 'agent-session',
      activeTabTitle: 'Home',
      activeSessionId: 'home-assistant'
    })
    assert.equal(homeSnap.currentOpen?.kind, 'context')
    assert.equal(homeSnap.currentOpen?.taskId, null)
    assert.equal(homeSnap.currentOpen?.title, '主对话 (Home)')
    assert.equal(homeSnap.currentOpen?.stateLabel, '未绑任务')

    // 5. Non-agent-session tabs report honest context labels
    const termSnap = buildWithFocus({
      workspaceId: nexusWorktree.id,
      activeTabType: 'terminal',
      activeTabTitle: 'zsh',
      activeTerminalId: 'term-1'
    })
    assert.equal(termSnap.currentOpen?.kind, 'context')
    assert.equal(termSnap.currentOpen?.title, 'zsh')
    assert.equal(termSnap.currentOpen?.stateLabel, '终端页')

    const editorSnap = buildWithFocus({
      workspaceId: nexusWorktree.id,
      activeTabType: 'editor',
      activeTabTitle: 'README.md'
    })
    assert.equal(editorSnap.currentOpen?.kind, 'context')
    assert.equal(editorSnap.currentOpen?.title, 'README.md')
    assert.equal(editorSnap.currentOpen?.stateLabel, '非任务页')
  })

  test('parses projectAliasRules flexibly and auto-classifies real Git repos when rules are empty (v0.3.0)', () => {
    const parsed = parseProjectAliasRules(`
      # 注释行忽略
      // 双斜杠注释也忽略
      电商后台 = shop-api, erp, 订单；移动端：mobile-app | ios
      无效行没有分隔符
    `)
    assert.deepEqual(parsed, [
      { label: '电商后台', keywords: ['shop-api', 'erp', '订单'] },
      { label: '移动端', keywords: ['mobile-app', 'ios'] }
    ])

    const now = nowForQueues
    const emptyRulePrefs: PanelPreferences = {
      obsidianPlanPath: '',
      projectAliasRules: '',
      l2Enabled: true,
      l2RefreshIntervalSec: 25,
      showSourceBadges: false,
      defaultTaskGroupBy: 'status'
    }
    const snap = buildMissionControlSnapshot({
      now,
      workspaces: [],
      projects: [
        { id: 'p1', name: 'acme-billing', kind: 'git', hostId: 'local', path: '/Users/demo/code/acme-billing' }
      ],
      automations: [],
      activeContext: null,
      l2Cli: {
        ok: true,
        latencyMs: 5,
        bots: [{ id: 'b1', name: '个人助理Bot', agent: 'antigravity', paused: false }],
        items: [
          {
            number: 301,
            status: 'in_progress',
            title: '修复 acme-billing 发票导出超时',
            owner: { name: '个人助理Bot' },
            chat: { id: 'chat-301', title: '发票导出超时' },
            lastActivityAt: now - 1000
          }
        ],
        chatsByBot: {},
        projectWorktrees: [
          {
            worktreeId: 'wt-alpha',
            workspaceKind: 'git',
            repo: 'delta-web',
            path: '/Users/demo/code/delta-web',
            displayName: 'delta-web',
            isArchived: false,
            agents: [
              {
                orcaSessionId: 'sess-delta-1',
                conversationName: '调整导航栏间距',
                state: 'done',
                updatedAt: now - 500,
                activity: { listed: true, unread: false, status: 'done' }
              }
            ]
          }
        ]
      },
      obsidian: null,
      preferences: emptyRulePrefs,
      lastL2SuccessAt: now
    })

    const item301 = snap.tasks.find((t) => t.itemNumber === 301)
    assert.equal(item301?.categoryKind, 'project')
    assert.equal(item301?.project, 'acme-billing')
    assert.equal(item301?.categoryLabel, '项目 · acme-billing')

    const deltaChat = snap.tasks.find((t) => t.chatId === 'sess-delta-1')
    assert.equal(deltaChat?.categoryKind, 'project')
    assert.equal(deltaChat?.project, 'delta-web')
    assert.equal(deltaChat?.categoryLabel, '项目 · delta-web')
  })

  test('highlights active task via public activeContext and lastOpenedHint when activeFocus is null (v0.3.1)', () => {
    const now = nowForQueues
    const wt: HostWorkspaceRecord = {
      id: 'wt:delta',
      kind: 'worktree',
      name: 'delta-web',
      project: 'delta-web',
      path: '/Users/demo/code/delta-web',
      branch: 'refs/heads/main',
      hostId: 'local',
      status: { state: 'working', unread: false, terminalCount: 0, lastActivityAt: now - 100 }
    }
    const botWs: HostWorkspaceRecord = {
      id: 'folder:assistant',
      kind: 'folder',
      name: '个人助理Bot',
      path: '/Users/demo/.orca/bots/assistant',
      branch: null,
      hostId: 'local',
      status: { state: 'done', unread: false, terminalCount: 1, lastActivityAt: now - 200 }
    }
    const baseCli: L2CliCollection = {
      ok: true,
      latencyMs: 5,
      bots: [{ id: 'b1', name: '个人助理Bot', agent: 'antigravity', paused: false }],
      items: [
        {
          number: 401,
          status: 'in_progress',
          title: 'Bot 任务 A',
          owner: { name: '个人助理Bot' },
          chat: { id: 'chat-401', title: '对话 A' },
          lastActivityAt: now - 300
        },
        {
          number: 402,
          status: 'waiting',
          title: 'Bot 任务 B',
          owner: { name: '个人助理Bot' },
          chat: { id: 'chat-402', title: '对话 B' },
          lastActivityAt: now - 400
        }
      ],
      chatsByBot: {
        个人助理Bot: [
          { id: 'chat-401', title: '对话 A', lastActivityAt: now - 300 },
          { id: 'chat-402', title: '对话 B', lastActivityAt: now - 400 }
        ]
      },
      projectWorktrees: [
        {
          worktreeId: wt.id,
          workspaceKind: 'git',
          repo: 'delta-web',
          path: wt.path,
          displayName: 'delta-web',
          agents: [
            {
              orcaSessionId: 'sess-single',
              conversationName: '唯一活跃项目对话',
              state: 'working',
              updatedAt: now - 100,
              activity: { listed: true, status: 'working', unread: false, sortAt: now - 100 }
            }
          ]
        }
      ]
    }
    const build = (
      activeContext: { workspaceId?: string; displayName: string; branch: string; terminals: { id: string }[] },
      lastOpenedHint?: { taskId?: string | null; sessionId?: string | null; workspaceId?: string | null; at?: number } | null
    ) =>
      buildMissionControlSnapshot({
        now,
        workspaces: [wt, botWs],
        projects: [],
        automations: [],
        activeContext,
        activeFocus: null,
        lastOpenedHint,
        l2Cli: baseCli,
        obsidian: null,
        preferences: { ...PREFS, projectAliasRules: '' },
        lastL2SuccessAt: now
      })

    // 1. Single active project chat in worktree highlights automatically
    const wtSnap = build({ workspaceId: wt.id, displayName: wt.name, branch: 'main', terminals: [] })
    assert.equal(wtSnap.currentOpen?.kind, 'task')
    assert.equal(wtSnap.currentOpen?.taskId, 'task-project-sess-single')

    // 2. Multi-task Bot workspace without hint falls back honestly to context
    const botNoHint = build({ workspaceId: botWs.id, displayName: botWs.name, branch: '', terminals: [] })
    assert.equal(botNoHint.currentOpen?.kind, 'context')

    // 3. Multi-task Bot workspace with lastOpenedHint highlights hinted task
    const botWithHint = build(
      { workspaceId: botWs.id, displayName: botWs.name, branch: '', terminals: [] },
      { taskId: 'task-item-402', workspaceId: botWs.id, at: now }
    )
    assert.equal(botWithHint.currentOpen?.kind, 'task')
    assert.equal(botWithHint.currentOpen?.itemNumber, 402)
  })

  test('does not resurrect deleted/cancelled automation reminders from stale wait.text', () => {
    const now = new Date(2026, 11, 27, 22, 6, 0).getTime()
    const waitAt = new Date(2026, 11, 27, 21, 14, 0).getTime()
    const endedAt = new Date(2026, 11, 27, 22, 0, 0).getTime()

    const cancelledItem = {
      number: 218,
      title: '跟进渡单缺货订单补推',
      status: 'waiting',
      owner: { name: '个人助理Bot' },
      wait: {
        text: '已设一次性复查提醒（明天 2026-12-28 09:30，在当前对话运行并把结果回写到本卡片）',
        at: waitAt
      },
      links: [
        { kind: 'automation', ref: '341cdaa9-7ee8-44a3-878f-e97fe66c88c2', name: null, active: false }
      ],
      events: [
        { id: 'e1', kind: 'made', at: waitAt - 60_000, data: { status: 'planned' } },
        { id: 'e2', kind: 'status', at: waitAt - 30_000, data: { from: 'planned', to: 'needs_you' } },
        { id: 'e3', kind: 'status', at: waitAt, data: { from: 'in_progress', to: 'waiting' } },
        {
          id: 'e4',
          kind: 'wait_ended',
          at: endedAt,
          data: {
            id: '341cdaa9-7ee8-44a3-878f-e97fe66c88c2',
            ending: { kind: 'cancelled', at: endedAt - 6 }
          }
        }
      ],
      lastActivityAt: waitAt
    }

    // 1. Deleted/cancelled automation link + wait_ended event
    assert.equal(extractScheduledWaitInfo(cancelledItem, now), null)
    assert.deepEqual(extractEndedScheduledWaitInfo(cancelledItem), { kind: 'cancelled', at: endedAt })

    // 2. Inactive automation link without events loaded (list summary fallback)
    const summaryOnly = {
      ...cancelledItem,
      events: undefined
    }
    assert.equal(extractScheduledWaitInfo(summaryOnly, now), null)
    assert.deepEqual(extractEndedScheduledWaitInfo(summaryOnly), { kind: 'ended' })

    // 3. New reminder written after an older ended wait is still respected
    const restarted = {
      ...cancelledItem,
      wait: {
        text: '已重新设置提醒 2026-12-29 10:00 自动唤醒复查',
        at: endedAt + 60_000
      }
    }
    assert.deepEqual(extractScheduledWaitInfo(restarted, now), {
      shortDate: '12-29',
      dateTime: '12-29 10:00'
    })
    assert.equal(extractEndedScheduledWaitInfo(restarted), null)

    // 4. Snapshot card displays cancelled state cleanly instead of stale 12-28 wake time
    const snap = buildMissionControlSnapshot({
      now,
      workspaces: [{ id: 'folder:assistant', kind: 'folder', name: '个人助理Bot' }],
      projects: [],
      automations: [],
      activeContext: null,
      l2Cli: {
        ok: true,
        latencyMs: 100,
        bots: [{ id: 'b1', name: '个人助理Bot', agent: 'antigravity', paused: false }],
        items: [cancelledItem],
        chatsByBot: { 个人助理Bot: [] }
      },
      obsidian: null,
      preferences: PREFS,
      lastL2SuccessAt: now
    })
    const card = snap.tasks.find((t) => t.itemNumber === 218)!
    assert.equal(card.replyState, 'waiting_ai')
    assert.equal(card.replyLabel, '定时已取消')
    assert.equal(card.currentStageLabel, '3/4 定时已取消')
    assert.equal(card.activitySummary, '定时任务已取消，待确认后续处理')
    assert.equal(card.responseNeed, 'optional')
    assert.deepEqual(
      card.stages.map((s) => s.short),
      ['立项', '评审', '已取消', '闭环']
    )
    assert.equal(card.stages[2].status, 'pending')
    assert.equal(card.stages[2].time, '6m 前')

    // 5. Summary-only card (without events) displays 定时已结束 instead of stale 12-28
    const summarySnap = buildMissionControlSnapshot({
      now,
      workspaces: [{ id: 'folder:assistant', kind: 'folder', name: '个人助理Bot' }],
      projects: [],
      automations: [],
      activeContext: null,
      l2Cli: {
        ok: true,
        latencyMs: 100,
        bots: [{ id: 'b1', name: '个人助理Bot', agent: 'antigravity', paused: false }],
        items: [summaryOnly],
        chatsByBot: { 个人助理Bot: [] }
      },
      obsidian: null,
      preferences: PREFS,
      lastL2SuccessAt: now
    })
    const summaryCard = summarySnap.tasks.find((t) => t.itemNumber === 218)!
    assert.equal(summaryCard.replyLabel, '定时已结束')
    assert.equal(summaryCard.activitySummary, '定时唤醒已结束，待核实后续处理')
  })
})
