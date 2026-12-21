'use strict'

const path = require('node:path')

const sessionId = process.argv[2]
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId || '')) {
  process.stdout.write(JSON.stringify({ ok: false, error: 'Invalid session id' }) + '\n')
  process.exit(2)
}

const clientPath = path.join(
  path.dirname(process.execPath),
  '../Resources/app.asar.unpacked/out/cli/runtime/client.js'
)
const { RuntimeClient } = require(clientPath)

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function findSessionTabId(client, worktree, sessionId) {
  const listed = await client.call('session.tabs.list', { worktree })
  const result = listed && listed.result
  const tabs = Array.isArray(result && result.tabs) ? result.tabs : []
  const match = tabs.find((t) => t && t.type === 'agent-session' && t.sessionId === sessionId)
  return {
    tabId: match && typeof match.id === 'string' ? match.id : null,
    activeTabId: result && typeof result.activeTabId === 'string' ? result.activeTabId : null
  }
}

;(async () => {
  const client = new RuntimeClient()
  const response = await client.call('agentSession.reveal', { sessionId })
  const revealed = response && response.result
  if (!response || response.ok !== true || !revealed || revealed.ok !== true) {
    process.stdout.write(JSON.stringify(response) + '\n')
    return
  }

  const workspaceId = typeof revealed.workspaceId === 'string' ? revealed.workspaceId.trim() : ''
  const agent = typeof revealed.agent === 'string' ? revealed.agent.trim() : ''
  if (!workspaceId) {
    process.stdout.write(JSON.stringify({ ok: true, result: { ...revealed, focused: false } }) + '\n')
    return
  }

  const worktree = workspaceId.startsWith('id:') || workspaceId.startsWith('folder:')
    ? workspaceId
    : `id:${workspaceId}`
  const defaultTabId = `agent-session:${sessionId}`

  // Ensure the desktop tab bar includes the session (closed tabs are not reopened by agentSession.reveal alone).
  if (agent) {
    try {
      await client.call('layout.apply', {
        command: {
          type: 'openAgentSessionTab',
          workspace: workspaceId,
          tabId: defaultTabId,
          sessionId,
          agent
        }
      })
    } catch {
      // Fall through to tab lookup; the tab may already be open under an existing id.
    }
  }

  // Activate the host worktree before focusing the tab: ui:focusEditorTab without userInitiated
  // only switches an agent-session tab when activeWorktreeId already matches the target worktree.
  await client.call('worktree.activate', { worktree, navigation: 'host' }).catch(() => null)
  await delay(120)

  let found = await findSessionTabId(client, worktree, sessionId)
  if (!found.tabId) {
    await delay(150)
    found = await findSessionTabId(client, worktree, sessionId)
  }

  const targetTabId = found.tabId || defaultTabId
  let activatedActiveTabId = found.activeTabId
  let activateError = null
  try {
    const activated = await client.call('session.tabs.activate', {
      worktree,
      tabId: targetTabId,
      navigation: 'host'
    })
    activatedActiveTabId =
      activated && activated.result && typeof activated.result.activeTabId === 'string'
        ? activated.result.activeTabId
        : activatedActiveTabId
  } catch (error) {
    activateError = error && error.message ? String(error.message) : String(error)
  }

  // session.tabs.activate updates the renderer asynchronously; confirm focus briefly.
  let focused = activatedActiveTabId === targetTabId
  if (!focused && !activateError) {
    for (let i = 0; i < 3; i += 1) {
      await delay(120)
      const check = await findSessionTabId(client, worktree, sessionId).catch(() => null)
      if (check && check.activeTabId === targetTabId) {
        focused = true
        break
      }
    }
  }

  process.stdout.write(
    JSON.stringify({
      ok: true,
      result: {
        ...revealed,
        tabId: targetTabId,
        focused,
        ...(activateError ? { activateError } : {})
      }
    }) + '\n'
  )
})().catch((error) => {
  process.stdout.write(
    JSON.stringify({
      ok: false,
      error: error && error.message ? String(error.message) : String(error),
      code: error && error.code ? String(error.code) : undefined
    }) + '\n'
  )
  process.exit(1)
})
