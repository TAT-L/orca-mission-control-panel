(function () {
  'use strict'

  const appEl = document.getElementById('mcApp')
  const statusStripEl = document.getElementById('statusStrip')
  const groupToggleEl = document.getElementById('toggleGroupBtn')
  const groupLabelEl = document.getElementById('groupLabel')
  const filterSummaryEl = document.getElementById('filterSummary')
  const panoStatusFiltersEl = document.getElementById('panoStatusFilters')
  const filterDrawerEl = document.getElementById('filterDrawer')
  const searchInputEl = document.getElementById('sbSearchInput')
  const searchClearEl = document.getElementById('sbSearchClr')
  const projChipsWrapEl = document.getElementById('projChipsWrap')
  const degradedStripEl = document.getElementById('degradedStrip')
  const degradedTextEl = document.getElementById('degradedText')
  const sbContentEl = document.getElementById('sbContent')
  const healthDotEl = document.getElementById('healthDot')
  const healthDotBtnEl = document.getElementById('healthDotBtn')
  const toggleSearchBtnEl = document.getElementById('toggleSearchBtn')
  const openPanoBtnEl = document.getElementById('openPanoBtn')
  const closePanoBtnEl = document.getElementById('closePanoBtn')
  const refreshBtnEl = document.getElementById('refreshBtn')
  const retryL2BtnEl = document.getElementById('retryL2Btn')
  const navCountTasksEl = document.getElementById('navCountTasks')
  const navCountWsEl = document.getElementById('navCountWs')
  const panoOverlayEl = document.getElementById('panoOverlay')
  const panoCanvasEl = document.getElementById('panoCanvas')
  const panoFootEl = document.getElementById('panoFoot')
  const panoTitleEl = document.getElementById('panoTitle')
  const panoSubEl = document.getElementById('panoSub')
  const toastEl = document.getElementById('mcToast')
  const toastMsgEl = document.getElementById('mcToastMsg')

  const state = {
    snapshot: null,
    loading: false,
    activeTab: 'tasks', // tasks | workspaces
    taskFilter: 'all', // all | TaskReplyState
    taskGroupBy: 'status', // status | project
    userOverrodeGroupBy: false,
    projectFilter: 'all',
    searchOpen: false,
    searchQuery: '',
    imeComposing: false,
    searchByTab: { tasks: '', workspaces: '' },
    collapsedSections: new Set(['status:completed']),
    expandedReplies: false,
    autoCollapsed: true,
    wsFilter: 'all', // all | working | unread | trees
    expandedBotIds: new Set(),
    expandedTreeIds: new Set(),
    loadingBotChats: new Set(),
    projectOpenRegistry: new Map(),
    panoOpen: false,
    panoFilter: 'all',
    panoZoom: 100,
    panoSelected: null, // { taskId, stageId }
    editingProjectSessionId: null,
    editingProjectTitle: '',
    editingProjectMode: '', // '' | 'generating' | 'saving'
    toastTimer: null,
    jumpRegistry: new Map()
  }

  function hasOrcaBridge() {
    return (
      typeof window !== 'undefined' &&
      window.orca &&
      window.orca.plugin &&
      typeof window.orca.plugin.request === 'function'
    )
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  function showToast(msg) {
    toastMsgEl.textContent = msg
    toastEl.classList.add('visible')
    if (state.toastTimer) clearTimeout(state.toastTimer)
    state.toastTimer = setTimeout(() => {
      toastEl.classList.remove('visible')
    }, 3200)
  }

  function registerJumpTarget(target, taskId) {
    const key = 'j_' + state.jumpRegistry.size
    state.jumpRegistry.set(key, { target, taskId: taskId || null })
    return key
  }

  function registerProjectOpen(target, taskId) {
    if (!target) return ''
    const key = 'p_' + state.projectOpenRegistry.size
    state.projectOpenRegistry.set(key, {
      workspaceId: target.workspaceId || null,
      worktreeId: target.worktreeId || null,
      sessionId: target.sessionId || target.chatId || null,
      terminalId: target.terminalId || null,
      taskId: taskId || null
    })
    return key
  }

  function isProjectChatTask(task) {
    return Boolean(task && task.sourceType === 'chat' && task.chatKind === 'project')
  }

  function isCurrentRenameFocused() {
    if (!state.editingProjectSessionId) return false
    const active = document.activeElement
    return Boolean(active && active.classList && active.classList.contains('mc-rename-input'))
  }

  function applySnapshot(snap) {
    if (!snap || typeof snap !== 'object') return
    state.snapshot = snap
    if (!state.userOverrodeGroupBy && snap.preferences) {
      state.taskGroupBy = snap.preferences.defaultTaskGroupBy === 'project' ? 'project' : 'status'
    }
    if (isCurrentRenameFocused()) {
      const view = state.activeTab === 'tasks' ? getTaskView(snap) : null
      renderChrome(snap, view)
      return
    }
    render()
  }

  async function requestSnapshot(opts) {
    if (!hasOrcaBridge()) return
    state.loading = true
    refreshBtnEl.classList.add('spinning')
    try {
      const snap = await window.orca.plugin.request('snapshot.get', opts || {})
      applySnapshot(snap)
      if (opts && opts.retryL2) {
        if (snap.l2Status && snap.l2Status.available && !snap.l2Status.degradedReason) {
          showToast('L1 + L2 全源已恢复')
        } else {
          showToast((snap.l2Status && snap.l2Status.degradedReason) || 'L2 暂不可用，继续使用 L1 实时态')
        }
      } else if (opts && opts.forceRefresh) {
        showToast('已刷新实时状态')
      }
    } catch (err) {
      showToast('刷新失败：' + (err && err.message ? err.message : String(err)))
    } finally {
      state.loading = false
      refreshBtnEl.classList.remove('spinning')
    }
  }

  function buildJumpFallbackHint(target) {
    if (!target || typeof target !== 'object') return ''
    const chatId =
      typeof target.chatId === 'string'
        ? target.chatId.replace(/[\x00-\x1f\x7f\s]+/g, '').trim()
        : ''
    const botName =
      typeof target.botName === 'string'
        ? target.botName.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim()
        : ''
    if (chatId && botName) {
      const safeChatId = chatId.replace(/'/g, "'\\''")
      const safeBot = botName.replace(/'/g, "'\\''")
      return `orca bot chats open '${safeChatId}' --bot '${safeBot}' --focus`
    }
    if (typeof target.branch === 'string' && target.branch.trim()) {
      return `${target.workspaceName || target.label || '工作区'} (${target.branch.trim()})`
    }
    return String(target.workspaceName || target.botName || target.label || '').trim()
  }

  function formatFriendlyJumpError(rawErr) {
    const msg = String(rawErr || '').replace(/\s+/g, ' ').trim()
    if (!msg) return '目标暂不可直达'
    if (/non-json|invalid json|json/i.test(msg)) {
      return '宿主插件桥接返回异常，请手动切换目标窗口'
    }
    if (/unavailable|no worker|exited|disconnected/i.test(msg)) {
      return '插件后台暂未就绪，请稍后刷新重试'
    }
    if (/timeout|timed out/i.test(msg)) {
      return '跳转响应超时，请稍后重试'
    }
    return msg.length > 88 ? msg.slice(0, 87) + '…' : msg
  }

  function syncOptimisticCurrentOpen(taskId) {
    if (!taskId || !state.snapshot) return
    const task = (state.snapshot.tasks || []).find((t) => t.id === taskId)
    if (!task) return
    const toneMap = {
      needs_human: 'decision',
      interrupted: 'decision',
      replied_unread: 'unread',
      ai_working: 'working',
      replied: 'replied',
      completed: 'done'
    }
    const scopeLabel =
      typeof task.itemNumber === 'number'
        ? task.categoryKind === 'project'
          ? `${task.project} #${task.itemNumber}`
          : `#${task.itemNumber}`
        : task.categoryKind === 'project'
          ? task.project
          : task.scopeSubLabel || task.categoryLabel
    state.snapshot.currentOpen = {
      kind: 'task',
      taskId: task.id,
      title: task.title,
      scopeLabel,
      subLabel: null,
      stateLabel: task.replyLabel || '推进中',
      tone: toneMap[task.replyState] || (task.status === 'done' ? 'done' : 'waiting'),
      workspaceId: task.target && task.target.workspaceId ? task.target.workspaceId : null,
      sessionId: (task.target && (task.target.sessionId || task.target.chatId)) || task.chatId || null,
      ...(typeof task.itemNumber === 'number' ? { itemNumber: task.itemNumber } : {})
    }
    render()
  }

  async function executeProjectChatOpen(payload) {
    if (!payload) return
    const taskId = payload.taskId || null
    const label = payload.sessionId || payload.worktreeId || '项目对话'
    if (!hasOrcaBridge()) {
      syncOptimisticCurrentOpen(taskId)
      showToast('预览直达项目对话：' + label)
      return
    }
    try {
      const res = await window.orca.plugin.request('projectChat.open', payload)
      if (!res || typeof res !== 'object') {
        showToast('打开项目对话未返回有效结果，请在左侧栏手动切换')
        return
      }
      if (res.ok) {
        syncOptimisticCurrentOpen(taskId)
        const where = res.terminalId || res.sessionId || label
        showToast(res.focused === false ? '已打开项目工作树，但未切到具体对话' : '已打开项目对话 ' + where)
      } else {
        showToast(formatFriendlyJumpError(res.error || '未能打开项目对话'))
      }
    } catch (err) {
      showToast('打开项目对话失败：' + formatFriendlyJumpError(err && err.message ? err.message : String(err)))
    }
  }

  function focusRenameInput() {
    const input = sbContentEl.querySelector('.mc-rename-input')
    if (input) {
      input.focus()
      const len = input.value.length
      try {
        input.setSelectionRange(len, len)
      } catch {
        // ignore selection errors
      }
    }
  }

  function openProjectRenameEditor(sessionId, currentTitle) {
    if (!sessionId) return
    state.editingProjectSessionId = sessionId
    state.editingProjectTitle = currentTitle || ''
    state.editingProjectMode = ''
    renderContentOnly()
    focusRenameInput()
  }

  function closeProjectRenameEditor() {
    state.editingProjectSessionId = null
    state.editingProjectTitle = ''
    state.editingProjectMode = ''
    renderContentOnly()
  }

  async function saveProjectChatRename(sessionId, rawName) {
    const safeName = String(rawName || '').replace(/[\r\n]+/g, ' ').trim()
    if (!sessionId) return
    if (!safeName) {
      showToast('对话名称不能为空')
      focusRenameInput()
      return
    }
    if (!hasOrcaBridge()) {
      const snap = state.snapshot
      if (snap) {
        const found = (snap.tasks || []).find((t) => t.target && t.target.sessionId === sessionId)
        if (found) found.title = safeName
      }
      closeProjectRenameEditor()
      render()
      showToast('预览模式已修改标题：' + safeName)
      return
    }
    state.editingProjectTitle = safeName
    state.editingProjectMode = 'saving'
    renderContentOnly()
    try {
      const res = await window.orca.plugin.request('projectChat.rename', {
        sessionId,
        name: safeName
      })
      if (res && res.ok) {
        state.editingProjectSessionId = null
        state.editingProjectTitle = ''
        state.editingProjectMode = ''
        if (res.snapshot) {
          applySnapshot(res.snapshot)
        } else {
          renderContentOnly()
        }
        showToast('已更新对话名称：' + (res.title || safeName))
      } else {
        state.editingProjectMode = ''
        renderContentOnly()
        focusRenameInput()
        showToast((res && res.error) || '修改对话名称失败')
      }
    } catch (err) {
      state.editingProjectMode = ''
      renderContentOnly()
      focusRenameInput()
      showToast('修改失败：' + (err && err.message ? err.message : String(err)))
    }
  }

  async function generateProjectChatTitle(sessionId, currentTitle, project) {
    if (!sessionId) return
    state.editingProjectSessionId = sessionId
    state.editingProjectTitle = currentTitle || state.editingProjectTitle || ''
    state.editingProjectMode = 'generating'
    renderContentOnly()
    if (!hasOrcaBridge()) {
      state.editingProjectMode = ''
      state.editingProjectTitle = '预览中文标题'
      renderContentOnly()
      focusRenameInput()
      showToast('预览模式已生成标题')
      return
    }
    try {
      const res = await window.orca.plugin.request('projectChat.generateTitle', {
        sessionId,
        currentTitle: currentTitle || null,
        project: project || null
      })
      if (res && res.ok && res.title) {
        state.editingProjectSessionId = sessionId
        state.editingProjectTitle = res.title
        state.editingProjectMode = ''
        renderContentOnly()
        focusRenameInput()
        showToast('AI 已生成建议标题，确认后点「保存」')
      } else {
        state.editingProjectMode = ''
        renderContentOnly()
        focusRenameInput()
        showToast((res && res.error) || 'AI 生成标题失败')
      }
    } catch (err) {
      state.editingProjectMode = ''
      renderContentOnly()
      focusRenameInput()
      showToast('AI 生成失败：' + (err && err.message ? err.message : String(err)))
    }
  }

  async function executeOrcaJump(target, taskId) {
    if (!target) return
    if (!hasOrcaBridge()) {
      syncOptimisticCurrentOpen(taskId || null)
      showToast('预览直达：' + (target.label || target.workspaceName || '工作区'))
      return
    }
    const targetName = target.botName || target.workspaceName || target.label || '目标工作区'
    try {
      const reqPayload = taskId ? { target, taskId } : { target }
      const res = await window.orca.plugin.request('navigate.jump', reqPayload)
      if (!res || typeof res !== 'object') {
        const copied = await copyTextBestEffort(buildJumpFallbackHint(target))
        showToast(
          copied
            ? `直达「${targetName}」未返回有效结果（已复制定位命令，可手动切换）`
            : `直达「${targetName}」未返回有效结果，请在左侧栏手动切换`
        )
        return
      }
      if (res.ok) {
        syncOptimisticCurrentOpen(taskId || null)
        if (res.method === 'bot.chats.open') {
          const botLabel = res.botName || res.workspaceName || target.botName || target.label || 'Bot'
          const rawTitle = String(res.chatTitle || target.chatTitle || '').trim()
          const shortTitle = rawTitle.length > 24 ? rawTitle.slice(0, 23) + '…' : rawTitle
          showToast(shortTitle ? '已直达 ' + botLabel + ' ·「' + shortTitle + '」' : '已直达 ' + botLabel + ' 对话')
        } else if (res.fallbackReason) {
          showToast(
            '已定位到 ' + (res.workspaceName || target.botName || target.label) + ' 工作区（' + res.fallbackReason + '）'
          )
        } else {
          showToast('已直达：' + (res.workspaceName || target.label) + '（' + (res.method || 'workspace.open') + '）')
        }
      } else {
        const copied = await copyTextBestEffort(buildJumpFallbackHint(target))
        const reason = formatFriendlyJumpError(res.error || '未找到对应工作区')
        showToast(copied ? `${reason}（已复制定位信息）` : reason)
      }
    } catch (err) {
      const copied = await copyTextBestEffort(buildJumpFallbackHint(target))
      const friendly = formatFriendlyJumpError(err && err.message ? err.message : String(err))
      showToast(copied ? `直达降级：${friendly}（已复制定位信息）` : `直达降级：${friendly}`)
    }
  }

  async function copyTextBestEffort(text) {
    if (!text) return false
    try {
      if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text)
        return true
      }
    } catch {
      // Clipboard may be unavailable in restricted frame
    }
    return false
  }

  async function executeObsidianOpen(obsidianPath) {
    const snap = state.snapshot
    const targetPath = obsidianPath || (snap && snap.obsidianPlanPath) || ''
    if (!hasOrcaBridge()) {
      showToast('预览模式：将在 Obsidian 打开 ' + (targetPath.split('/').pop() || '总控计划.md'))
      return
    }
    try {
      const res = await window.orca.plugin.request('obsidian.openPlan', { path: targetPath })
      if (res && res.ok) {
        const fileName = (res.resolvedPath || targetPath).split('/').pop() || '总控计划.md'
        showToast('已在 Obsidian 打开：' + fileName)
        return
      }
      const copied = await copyTextBestEffort((res && res.resolvedPath) || targetPath)
      const baseErr = (res && res.error) || '无法唤起 Obsidian'
      showToast(copied ? baseErr + '（已复制文件路径，也可转个人助理推进）' : baseErr)
    } catch (err) {
      const copied = await copyTextBestEffort(targetPath)
      showToast('唤起 Obsidian 异常' + (copied ? '（已复制路径）' : '：' + (err && err.message ? err.message : String(err))))
    }
  }

  async function setChatTaskArchived(chatId, archived, lastActivityAt) {
    if (!chatId) return
    if (!hasOrcaBridge()) {
      const snap = state.snapshot
      if (!snap) return
      const task = (snap.tasks || []).find((t) => t.sourceType === 'chat' && t.chatId === chatId)
      if (!task) return
      task.chatArchived = archived
      task.status = archived ? 'done' : 'running'
      task.unreadReply = false
      if (archived) {
        task.replyState = 'completed'
        task.replyLabel = '已结束'
        task.currentStageLabel = '3/3 已归档'
        task.activitySummary = '对话已归档（新消息自动恢复）'
        task.responseNeed = 'none'
        task.responseLabel = '无需响应 · 已归档结束'
      } else {
        const hasReplyStage = Array.isArray(task.stages) && task.stages[1] && task.stages[1].short === '已回复'
        if (hasReplyStage) {
          task.replyState = 'replied'
          task.replyLabel = 'AI 已回复'
          task.currentStageLabel = '2/3 待收尾'
          task.activitySummary = '已回答完毕 · 无需响应'
          task.responseNeed = 'optional'
          task.responseLabel = '暂无需响应 · 已回复（阅后可归档）'
        } else {
          task.replyState = 'waiting_ai'
          task.replyLabel = '待 AI 回复'
          task.currentStageLabel = '2/3 待回复'
          task.activitySummary = '提问已发出，等待 AI 回复'
          task.responseNeed = 'none'
          task.responseLabel = '无需响应 · 等待 AI 回复'
        }
      }
      if (Array.isArray(task.stages) && task.stages.length >= 3) {
        const hasReplyStage = task.stages[1].short === '已回复'
        task.stages[1].status = archived || hasReplyStage ? 'done' : 'running'
        task.stages[2].short = archived ? '已结束' : hasReplyStage ? '待收尾' : '结束'
        task.stages[2].status = archived ? 'done' : hasReplyStage ? 'running' : 'pending'
      }
      snap.metrics.decision = snap.tasks.filter((t) => t.status === 'decision').length
      snap.metrics.running = snap.tasks.filter((t) => t.status === 'running').length
      snap.metrics.done = snap.tasks.filter((t) => t.status === 'done').length
      snap.metrics.total = snap.tasks.length
      render()
      showToast(archived ? '对话已归档，新消息将自动恢复' : '已恢复跟进')
      return
    }
    try {
      const res = await window.orca.plugin.request('chatTask.setArchived', {
        chatId,
        archived,
        lastActivityAt
      })
      if (res && res.snapshot) {
        applySnapshot(res.snapshot)
      }
      if (res && res.ok && res.snapshot) {
        showToast(archived ? '对话已归档，新消息将自动恢复' : '已恢复跟进')
      } else {
        showToast((res && res.error) || '更新对话状态失败')
      }
    } catch (err) {
      showToast('更新失败：' + (err && err.message ? err.message : String(err)))
    }
  }

  async function lazyLoadBotChats(bot) {
    if (!bot || !hasOrcaBridge() || state.loadingBotChats.has(bot.id)) return
    if (!state.snapshot || !state.snapshot.l2Status || !state.snapshot.l2Status.cliAvailable) return
    state.loadingBotChats.add(bot.id)
    renderContentOnly()
    try {
      const res = await window.orca.plugin.request('bot.loadChats', { botName: bot.name })
      if (res && res.ok && state.snapshot) {
        const targetBot = (state.snapshot.bots || []).find((b) => b.id === bot.id)
        if (targetBot) {
          targetBot.chats = res.chats || []
          targetBot.chatsLoaded = true
          targetBot.chatCount = targetBot.chats.length
        }
      }
    } catch {
      // keep existing UI gracefully
    } finally {
      state.loadingBotChats.delete(bot.id)
      renderContentOnly()
    }
  }

  function getTaskTone(task) {
    const rs = (task && task.replyState) || 'waiting_ai'
    if (rs === 'needs_human' || rs === 'interrupted') return 'decision'
    if (rs === 'replied_unread') return 'unread'
    if (rs === 'replied') return 'replied'
    if (rs === 'ai_working') return 'working'
    if (rs === 'completed') return 'done'
    return 'waiting'
  }

  // ===== FIXED 12px MICRO-PIPELINE RENDERER (FULL END-TO-END FLOW) =====
  function renderMicroNodeIcon(st, nodeTone) {
    if (st.status === 'done') {
      return `<span class="mc-mf-node done"><svg width="8" height="8" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.2 6.3L4.8 8.9L9.8 3.4"/></svg></span>`
    }
    if (st.status === 'running') {
      const toneCls = nodeTone ? `tone-${esc(nodeTone)}` : 'tone-working'
      return `<span class="mc-mf-node running ${toneCls}"></span>`
    }
    if (st.status === 'decision') {
      return `<span class="mc-mf-node decision"><svg width="8" height="8" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 2.8v3.6M6 8.8v.4"/></svg></span>`
    }
    return `<span class="mc-mf-node pending"></span>`
  }

  function renderMicroFlowHtml(task, forPano) {
    const list = (task.stages || []).map((s) => Object.assign({}, s))
    if (list.length === 0) return ''

    const nodeTone = getTaskTone(task)
    const currentIdx =
      task.status !== 'done'
        ? list.findIndex((s) => s.status === 'decision' || s.status === 'running')
        : -1
    const activeStageId =
      forPano && state.panoSelected && state.panoSelected.taskId === task.id
        ? state.panoSelected.stageId
        : null
    const allowStageJump = !forPano && !isProjectChatTask(task)

    const inline = !forPano && list.length <= 4
    let out = `<div class="mc-micro-flow ${inline ? 'is-inline' : ''}">`
    list.forEach((s, idx) => {
      const isCurrent = idx === currentIdx
      const selCls = activeStageId === s.id ? 'is-selected' : ''
      const curCls = isCurrent ? `is-current tone-${esc(nodeTone)}` : ''
      const canStageJump = allowStageJump && Boolean(s.target)
      const stageJumpKey = canStageJump ? registerJumpTarget(s.target, task.id) : ''
      const jumpCls = canStageJump ? 'has-stage-jump' : ''
      const clickAttr = forPano
        ? `data-pano-node="${esc(task.id)}" data-pano-stage="${esc(s.id)}"`
        : canStageJump
          ? `data-stop-prop="1" data-stage-jump="${esc(stageJumpKey)}"`
          : ''

      const tag = canStageJump || forPano ? 'button' : 'span'
      const displayShort =
        task.sourceType === 'chat' &&
        task.replyState === 'replied_unread' &&
        isCurrent &&
        s.short === '待收尾'
          ? '待查看'
          : task.sourceType === 'chat' && s.short === '结束' ? '归档' : s.short

      const baseTip = s.bot ? `${s.full || s.short} · ${s.bot}` : s.full || s.short
      const tipText = canStageJump ? `${baseTip} · 点击直达该阶段对话` : baseTip

      out += `
        <${tag} ${tag === 'button' ? 'type="button"' : ''} class="mc-mf-step st-${esc(s.status)} ${curCls} ${selCls} ${jumpCls}" ${clickAttr} title="${esc(tipText)}">
          ${renderMicroNodeIcon(s, isCurrent ? nodeTone : '')}
          <span class="mc-mf-label">${esc(displayShort)}</span>
        </${tag}>
      `

      if (idx < list.length - 1) {
        const next = list[idx + 1]
        let edgeCls = 'pending'
        if (s.status === 'done' && next.status === 'done') {
          edgeCls = 'done'
        } else if (s.status === 'done' && next.status === 'decision') {
          edgeCls = 'decision'
        } else if (s.status === 'done' && next.status === 'running') {
          edgeCls =
            nodeTone === 'decision'
              ? 'decision'
              : nodeTone === 'waiting'
              ? 'waiting'
              : nodeTone === 'unread' || nodeTone === 'replied'
                ? nodeTone
                : 'running'
        }
        out += `<span class="mc-mf-edge ${edgeCls}" aria-hidden="true"></span>`
      }
    })
    out += '</div>'
    return out
  }

  function renderCardFlowHtml(task) {
    return renderMicroFlowHtml(task, false)
  }

  // Each task belongs to one queue. The legacy status groups several different reply states.
  const queues = [
    { key: 'needs_human', label: '需处理', title: '需要你处理', hint: '拍板或授权' },
    { key: 'replied_unread', label: '新回复', title: '新回复', hint: '未读' },
    { key: 'interrupted', label: '中断', title: '回复中断', hint: '可打开重试' },
    { key: 'ai_working', label: '执行中', title: 'AI 执行中', hint: '无需操作' },
    { key: 'waiting_ai', label: '等待中', title: '等待中', hint: '' },
    { key: 'replied', label: '已回复', title: '已回复', hint: '可继续追问' },
    { key: 'completed', label: '已结束', title: '已结束', hint: '已完成或已归档' }
  ]
  const allQueues = [{ key: 'all', label: '全部' }, ...queues]

  function taskQueue(t) {
    if (t.status === 'done') return 'completed'
    if (t.status === 'decision') return 'needs_human'
    return t.replyState || 'waiting_ai'
  }

  function getTaskView(snap) {
    const tasks = (snap.tasks || []).filter((t) => t.sourceType !== 'obsidian')
    const categories = new Map(tasks.map((t) => [t.project, t.categoryLabel || t.project]))
    if (snap.mode === 'full' && !categories.has(state.projectFilter)) state.projectFilter = 'all'
    const q = state.searchQuery.trim().toLowerCase()
    const scoped = tasks.filter((t) => {
      if (state.projectFilter !== 'all' && t.project !== state.projectFilter) return false
      if (!q) return true
      const stages = (t.stages || []).map((s) => [s.short, s.full, s.bot].join(' ')).join(' ')
      const handoffs = (t.handoffChain || []).map((h) => `${h.botName} #${h.itemNumber} item:${h.itemNumber}`).join(' ')
      return [
        t.title, t.categoryLabel, t.scopeSubLabel, t.replyLabel, t.activitySummary, t.responseLabel,
        t.project, t.owner, t.sourceOwner, t.handoffSummary, stages, handoffs,
        queues.find((g) => g.key === taskQueue(t))?.label
      ].join(' ').toLowerCase().includes(q)
    })
    const grouped = new Map(queues.map(({ key }) => [key, []]))
    for (const t of scoped) grouped.get(taskQueue(t)).push(t)
    const rows = state.taskFilter === 'all' ? [...grouped.values()].flat() : grouped.get(state.taskFilter)
    return { tasks, categories, scoped, grouped, rows, hasScope: Boolean(q || state.projectFilter !== 'all') }
  }

  function renderQueueFilters(view) {
    // Keep the selected interruption filter visible even when the last interruption resolves.
    const visible = allQueues.filter(({ key }) =>
      key !== 'interrupted' || state.taskFilter === key || view.tasks.some((t) => taskQueue(t) === key)
    )
    const buttons = visible.map(({ key, label }) => {
      const count = key === 'all' ? view.scoped.length : view.grouped.get(key).length
      return `<button type="button" class="mc-queue ${count ? 'has-items' : ''}" data-task-filter="${key}"
          aria-pressed="${state.taskFilter === key}" aria-label="${label}，${count} 项">
          <span class="mc-queue-num">${count}</span><span>${label}</span>
        </button>`
    })
    return `<div class="mc-queues" role="group" aria-label="任务状态筛选">${buttons.join('')}</div>`
  }

  // ===== RENDER HEADER & FILTER DRAWER (NEVER DESTROYS #sbSearchInput!) =====
  function renderChrome(snap, view) {
    const m = snap.metrics
    const isPartialDegraded = snap.mode === 'full' && Boolean(snap.l2Status && snap.l2Status.degradedReason)

    appEl.dataset.mode = snap.mode
    appEl.dataset.showSources = String(snap.preferences ? snap.preferences.showSourceBadges : false)

    // Health dot (green = full ok, amber = L1 or partial degraded, slate = empty)
    const dotCls =
      snap.mode === 'empty'
        ? 'slate'
        : snap.mode === 'l1' || isPartialDegraded
          ? 'amber'
          : 'green'
    healthDotEl.className = 'mc-dot ' + dotCls
    healthDotBtnEl.title =
      snap.mode === 'empty'
        ? '全部静默'
        : snap.mode === 'l1'
          ? '仅 L1 原生降级态'
          : isPartialDegraded
            ? '部分降级：' + snap.l2Status.degradedReason
            : 'L1 + L2 全源在线'

    // Segmented nav counts (Single Source of Truth!)
    navCountTasksEl.textContent = snap.mode === 'l1' ? '—' : String(m.total)
    navCountWsEl.textContent = String(m.wsTotal)

    document.querySelectorAll('.mc-seg-btn').forEach((btn) => {
      const active = btn.dataset.tab === state.activeTab
      btn.classList.toggle('active', active)
      btn.setAttribute('aria-selected', String(active))
    })
    const tasksActive = state.activeTab === 'tasks'
    groupToggleEl.hidden = !tasksActive || snap.mode !== 'full'
    groupLabelEl.textContent = state.taskGroupBy === 'status' ? '按状态' : '按分类'
    groupToggleEl.title = state.taskGroupBy === 'status' ? '切换为按分类分组' : '切换为按状态分组'
    groupToggleEl.classList.toggle('is-project', state.taskGroupBy === 'project')
    toggleSearchBtnEl.classList.toggle('active', state.searchOpen)
    toggleSearchBtnEl.setAttribute('aria-expanded', String(state.searchOpen))
    const filters = [tasksActive && snap.mode === 'full' && state.projectFilter !== 'all' ? state.projectFilter : '',
      state.searchQuery.trim() ? `“${state.searchQuery.trim()}”` : ''].filter(Boolean)
    filterSummaryEl.hidden = state.searchOpen || !filters.length
    filterSummaryEl.innerHTML = filterSummaryEl.hidden ? '' : `
      <span title="${esc(filters.join(' · '))}">筛选 · ${esc(filters.join(' · '))}</span>
      <button type="button" data-clear-scope>清除 ×</button>`

    // Layer 2: Unified Status Count & Filter Strip
    if (state.activeTab === 'tasks') {
      if (snap.mode === 'l1') {
        statusStripEl.innerHTML = `
          <div class="mc-status-tabs">
            ${m.wsPermission > 0 ? `<span class="mc-st-pill"><span class="mc-dot amber"></span>待授权 <span class="mc-n">${m.wsPermission}</span></span>` : ''}
            <span class="mc-st-pill active"><span class="mc-dot blue"></span>运行中 <span class="mc-n">${m.wsRunning}</span></span>
            <span class="mc-st-pill"><span class="mc-dot green"></span>未读 <span class="mc-n">${m.wsUnread}</span></span>
            <span class="mc-st-pill">工作区 <span class="mc-n">${m.wsTotal}</span></span>
          </div>
          <span class="mc-meta-tiny" style="font-family:var(--mc-mono);">L1 实时</span>
        `
      } else {
        statusStripEl.innerHTML = renderQueueFilters(view)
      }
    } else {
      statusStripEl.innerHTML = `
        <div class="mc-status-tabs" role="group" aria-label="工作区筛选">
          <button type="button" class="mc-st-pill ${state.wsFilter === 'all' ? 'active' : ''}" data-ws-filter="all">全部 <span class="mc-n">${m.wsTotal}</span></button>
          <button type="button" class="mc-st-pill ${state.wsFilter === 'working' ? 'active' : ''}" data-ws-filter="working" title="运行中或待授权的工作区"><span class="mc-dot blue"></span>活跃 <span class="mc-n">${m.wsRunning + m.wsPermission}</span></button>
          <button type="button" class="mc-st-pill ${state.wsFilter === 'unread' ? 'active' : ''}" data-ws-filter="unread"><span class="mc-dot green"></span>未读 <span class="mc-n">${m.wsUnread}</span></button>
          <button type="button" class="mc-st-pill ${state.wsFilter === 'trees' ? 'active' : ''}" data-ws-filter="trees">群/代码树 <span class="mc-n">${m.wsTrees}</span></button>
        </div>
        <span class="mc-meta-tiny">${m.wsBots} Bot</span>
      `
    }

    // Update persistent Filter Drawer (NEVER recreates #sbSearchInput!)
    filterDrawerEl.style.display = state.searchOpen ? 'flex' : 'none'
    searchInputEl.placeholder = state.activeTab === 'tasks' ? '搜索任务、分类、回复状态…' : '搜索 Bot、对话、分支…'
    if (!state.imeComposing && searchInputEl.value !== state.searchQuery) {
      searchInputEl.value = state.searchQuery
    }
    searchClearEl.style.display = state.searchQuery ? 'inline-block' : 'none'

    if (state.searchOpen && state.activeTab === 'tasks' && snap.mode === 'full') {
      const catMeta = view.categories
      const projects = ['all', ...getOrderedCategories(Array.from(catMeta.keys()))]
      projChipsWrapEl.style.display = 'flex'
      projChipsWrapEl.innerHTML = projects
        .map((p) => {
          const label = p === 'all' ? '全部分类' : catMeta.get(p) || p
          return `<button type="button" class="mc-chip ${state.projectFilter === p ? 'active' : ''}" aria-pressed="${state.projectFilter === p}" data-proj-filter="${esc(p)}">${esc(label)}</button>`
        })
        .join('')
    } else {
      projChipsWrapEl.style.display = 'none'
    }

    // Degraded 1-line strip (shown for L1-only OR partial degradation)
    if (snap.mode === 'l1' || isPartialDegraded) {
      degradedStripEl.style.display = 'flex'
      degradedTextEl.textContent =
        (snap.l2Status && snap.l2Status.degradedReason) || '仅 L1 原生实时态（无 L2 流程连线）'
    } else {
      degradedStripEl.style.display = 'none'
    }
  }

  function getOrderedCategories(keys) {
    const trailingSpecial = ['独立提问', '通用任务']
    const out = []
    keys.forEach((p) => {
      if (p && !trailingSpecial.includes(p) && !out.includes(p)) {
        out.push(p)
      }
    })
    trailingSpecial.forEach((p) => {
      if (keys.includes(p) && !out.includes(p)) out.push(p)
    })
    return out
  }

  function renderReplyBadgeHtml(task) {
    const rs = task.replyState || 'waiting_ai'
    const label = task.replyLabel || '推进中'
    if (rs === 'needs_human') {
      return `<span class="mc-reply-badge rs-needs_human"><span class="mc-dot amber"></span>${esc(label)}</span>`
    }
    if (rs === 'replied_unread') {
      return `<span class="mc-reply-badge rs-replied_unread"><span class="mc-dot green"></span>${esc(label)}</span>`
    }
    if (rs === 'replied') {
      return `<span class="mc-reply-badge rs-replied"><svg width="9" height="9" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.2 6.3L4.8 8.9L9.8 3.4"/></svg>${esc(label)}</span>`
    }
    if (rs === 'ai_working') {
      return `<span class="mc-reply-badge rs-ai_working"><span class="mc-dot blue mc-pulse"></span>${esc(label)}</span>`
    }
    return `<span class="mc-reply-badge rs-${esc(rs)}">${esc(label)}</span>`
  }

  function canArchiveChat(task) {
    return task.sourceType === 'chat' && task.chatId && !['ai_working', 'needs_human'].includes(taskQueue(task))
  }

  function renderCategoryIcon(kind) {
    const path = kind === 'question'
      ? 'M3 2.5h10a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H7l-4 2.5v-2.5H2v-8a1 1 0 0 1 1-1ZM5 6h6M5 8.5h4'
      : kind === 'general'
        ? 'M3 2h10v12H3zM6 6h4M6 9h4'
        : 'M2 4a1 1 0 0 1 1-1h3l1.8 2H13a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1ZM2 7h12'
    return `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`
  }

  // ===== Direct-jump task card =====
  function renderTaskRow(task) {
    const isChat = task.sourceType === 'chat'
    const isProject = isProjectChatTask(task)

    const catKind = task.categoryKind || 'project'
    const catLabel = task.categoryLabel || task.project || '独立提问'
    const scopeSub = task.scopeSubLabel || task.owner || ''
    const replyState = task.replyState || 'waiting_ai'
    const replyBadgeHtml = renderReplyBadgeHtml(task)

    const projectKey = isProject ? registerProjectOpen(task.target, task.id) : ''
    const orcaJumpKey = !isProject ? registerJumpTarget(task.target, task.id) : ''
    const isCurrentOpen = Boolean(
      state.snapshot &&
        state.snapshot.currentOpen &&
        state.snapshot.currentOpen.kind === 'task' &&
        state.snapshot.currentOpen.taskId === task.id
    )
    const hasExactChat = Boolean(task.target && task.target.chatId && task.target.botName)
    const openAttr = isProject
      ? `data-open-project="${esc(projectKey)}"`
      : `data-jump-key="${esc(orcaJumpKey)}"`
    const openTitle = isProject || isChat || hasExactChat ? '点击直接打开对应对话' : '点击打开对应工作区'

    const cardFlowHtml = renderCardFlowHtml(task)
    const activityDisplayText = task.activitySummary || task.responseLabel || '暂无动态'
    const nextAction = replyState === 'needs_human' ? '打开确认'
      : replyState === 'replied_unread' ? '查看回复'
      : replyState === 'interrupted' ? '打开对话重试' : ''
    const activity = nextAction || (replyState === 'replied' && isChat ? '可继续追问或归档' : activityDisplayText)

    const sessionId = isProject && task.target && task.target.sessionId ? String(task.target.sessionId) : ''
    const isEditingThis = Boolean(sessionId && state.editingProjectSessionId === sessionId)
    const renameBusy = isEditingThis && Boolean(state.editingProjectMode)
    const renameBtnHtml =
      sessionId && !isEditingThis
        ? `<button type="button" class="mc-icon-action-btn" data-stop-prop="1" data-rename-project="${esc(sessionId)}" data-rename-title="${esc(task.title)}" title="改名（支持 AI 起名）" aria-label="修改对话名称"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.5 2.5a1.6 1.6 0 0 1 2.2 2.2L5.6 12.8 2.5 13.5l.7-3.1 8.3-7.9Z"/></svg></button>`
        : ''

    const endBtnHtml = canArchiveChat(task)
      ? `<button type="button" class="mc-inline-end-btn" data-stop-prop="1" data-toggle-chat-archive="${esc(task.chatId || '')}" data-chat-archived="${task.chatArchived ? '1' : '0'}" data-chat-last-at="${esc(String(task.chatLastActivityAt || 0))}" title="${task.chatArchived ? '恢复跟进' : '仅归档此对话，新消息会自动恢复'}">${task.chatArchived ? '恢复' : '归档'}</button>`
      : ''

    const rightActionsHtml = renameBtnHtml + endBtnHtml

    const isGenerating = state.editingProjectMode === 'generating'
    const isSaving = state.editingProjectMode === 'saving'
    const renameBarHtml = isEditingThis
      ? `
        <div class="mc-rename-bar" data-stop-prop="1" data-rename-bar="${esc(sessionId)}">
          <div class="mc-rename-input-wrap">
            <input type="text" class="mc-rename-input" data-stop-prop="1" data-rename-input="${esc(sessionId)}" maxlength="80" value="${esc(state.editingProjectTitle)}" placeholder="${isGenerating ? 'AI 正在生成…' : '输入新名称'}" ${renameBusy ? 'disabled' : ''} />
            <button type="button" class="mc-rename-ai-inline ${isGenerating ? 'is-loading' : ''}" data-stop-prop="1" data-ai-title-project="${esc(sessionId)}" data-ai-title-current="${esc(task.title)}" data-ai-title-proj="${esc(task.project || '')}" title="AI 生成中文标题" aria-label="AI 生成中文标题" ${renameBusy ? 'disabled' : ''}><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.8 9.4 5.9 13.5 7.3 9.4 8.7 8 12.8 6.6 8.7 2.5 7.3 6.6 5.9 8 1.8Z"/><path d="M12.7 11.4 13.3 13 14.9 13.6 13.3 14.2 12.7 15.8 12.1 14.2 10.5 13.6 12.1 13 12.7 11.4Z"/></svg></button>
          </div>
          <button type="button" class="mc-rename-icon-btn is-save" data-stop-prop="1" data-rename-save="${esc(sessionId)}" title="保存（Enter）" aria-label="保存" ${renameBusy ? 'disabled' : ''}><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8.4 6.3 11.7 13 4.5"/></svg></button>
          <button type="button" class="mc-rename-icon-btn" data-stop-prop="1" data-rename-cancel="1" title="取消（Esc）" aria-label="取消" ${isSaving ? 'disabled' : ''}><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg></button>
        </div>
      `
      : ''

    const foldedChain = !isChat && Array.isArray(task.handoffChain) ? task.handoffChain : []
    const handoffLinksHtml = foldedChain
      .slice(0, 2)
      .map((entry) => {
        const entryTarget = {
          label: `${entry.botName} · item:${entry.itemNumber}`,
          botName: entry.botName,
          workspaceName: entry.botName,
          chatId: entry.chatId || null,
          chatTitle: entry.chatTitle || null
        }
        const entryKey = registerJumpTarget(entryTarget, task.id)
        const tip = entry.chatId ? `直达 ${entry.botName} 对话` : `打开 ${entry.botName} 工作区`
        return `<button type="button" class="mc-handoff-chip" data-stop-prop="1" data-jump-key="${esc(entryKey)}" title="${esc(tip)}">#${esc(entry.itemNumber)} ↗</button>`
      })
      .join('')

    const handoffRowHtml =
      !isChat && task.handoffSummary
        ? `
          <div class="mc-handoff-inline">
            <span class="mc-handoff-inline-txt" title="${esc(task.handoffSummary)}">${esc(task.handoffSummary)}</span>
            ${handoffLinksHtml ? `<span class="mc-handoff-links">${handoffLinksHtml}</span>` : ''}
          </div>
        `
        : ''

    return `
      <article class="mc-task-row st-${esc(task.status)} rs-${esc(replyState)} ${isCurrentOpen ? 'is-current-open' : ''}" data-task-id="${esc(task.id)}">
        <div class="mc-task-main" ${openAttr} title="${esc(openTitle)}">
          <div class="mc-task-eyebrow">
            <div class="mc-task-eyebrow-left">
              <span class="mc-category kind-${esc(catKind)}" title="${esc(catLabel)}">${renderCategoryIcon(catKind)}<span>${esc(catLabel)}</span></span>
              <span class="mc-scope-sub" title="${esc(scopeSub)}">${esc(scopeSub)}</span>
              <span class="mc-src-tag ${task.layer === 'L1' ? 'l1' : 'l2'}">${esc(task.layer)}</span>
            </div>
            <div class="mc-task-eyebrow-right">
              <span class="mc-task-time" title="最后更新时间">${esc(task.updated)}</span>
              ${replyBadgeHtml}
            </div>
          </div>
          <button type="button" class="mc-task-title" title="${esc(task.title)}" aria-label="${esc(openTitle + '，' + task.title)}">${esc(task.title)}</button>
          ${renameBarHtml}
          ${cardFlowHtml ? `<div class="mc-card-flow">${cardFlowHtml}</div>` : ''}
          <div class="mc-task-status-line">
            <span class="mc-activity-inline ${nextAction ? 'is-action' : ''}" title="${esc(activityDisplayText)}">${esc(activity)}${nextAction ? ' ↗' : ''}</span>
            ${rightActionsHtml ? `<div class="mc-status-line-right">${rightActionsHtml}</div>` : ''}
          </div>
        </div>
        ${handoffRowHtml}
      </article>
    `
  }

  // ===== COMPACT L1 WORKSPACE STATUS ROWS (Honest Degraded View — Zero Fake Lines) =====
  function renderCompactL1Rows(snap, headerNote) {
    const bots = snap.bots || []
    const trees = snap.groupsAndTrees || []
    const curOpen = snap.currentOpen || null
    const curWsId = curOpen && curOpen.workspaceId ? String(curOpen.workspaceId).replace(/^id:/i, '') : ''
    if (bots.length === 0 && trees.length === 0) {
      return `
        <div class="mc-sec-bar"><span>${esc(headerNote || 'L1 原生 Bot 实时状态（无 L2 流程连线）')}</span><span>workspace.list</span></div>
        <div class="mc-empty-box">
          <strong style="font-size:12.5px;">暂无工作区实时数据</strong>
          <span style="font-size:11.5px;color:var(--mc-text-3);">可点击顶部刷新重试；本地 CLI 恢复后会继续补齐任务流程。</span>
        </div>
      `
    }
    return `
      <div class="mc-sec-bar"><span>${esc(headerNote || 'L1 原生 Bot 实时状态（无 L2 流程连线）')}</span><span>workspace.list</span></div>
      ${bots
        .map((b) => {
          const stCls = b.status === 'permission' ? 'amber' : b.status === 'working' ? 'blue' : b.unread ? 'green' : 'slate'
          const stTxt = b.status === 'permission' ? 'permission' : b.status === 'working' ? 'working' : b.unread ? 'unread' : b.status
          const nodeCls = b.status === 'permission' ? 'decision' : b.status === 'working' ? 'running' : b.unread ? 'done' : 'pending'
          const jumpKey = registerJumpTarget(b.target)
          const isCurBot = Boolean(curWsId && b.workspaceId && String(b.workspaceId).replace(/^id:/i, '') === curWsId)
          return `
            <div class="mc-ws-row">
              <div class="mc-ws-head ${isCurBot ? 'is-current-open' : ''}" data-jump-key="${esc(jumpKey)}">
                <div class="mc-ws-left">
                  <span class="mc-mf-node ${nodeCls}"></span>
                  <div class="mc-ws-info">
                    <div class="mc-ws-name-line">
                      <span class="mc-ws-name">${esc(b.name)}</span>
                      <span class="mc-pill-tiny ${stCls}">${esc(stTxt)}</span>
                      <span class="mc-src-tag l1">L1</span>
                    </div>
                    <div class="mc-ws-sub">${b.terminals} 终端 · ${esc(b.lastActive)}</div>
                  </div>
                </div>
                <button type="button" class="mc-ghost-jump" data-stop-prop="1" data-jump-key="${esc(jumpKey)}">↗</button>
              </div>
            </div>
          `
        })
        .join('')}
      ${trees.length > 0
        ? `
          <div class="mc-sec-bar"><span>项目群与代码工作树</span><span>${trees.length} 项</span></div>
          ${trees
            .map((tr) => {
              const jumpKey = registerJumpTarget(tr.target)
              const dotCls = tr.status === 'permission' ? 'amber' : tr.status === 'working' ? 'blue' : tr.unread ? 'green' : 'slate'
              const isCurTree = Boolean(curWsId && tr.workspaceId && String(tr.workspaceId).replace(/^id:/i, '') === curWsId)
              return `
                <div class="mc-ws-row">
                  <div class="mc-ws-head ${isCurTree ? 'is-current-open' : ''}" data-jump-key="${esc(jumpKey)}">
                    <div class="mc-ws-left">
                      <span class="mc-dot ${dotCls}"></span>
                      <div class="mc-ws-info">
                        <div class="mc-ws-name-line">
                          <span class="mc-ws-name">${esc(tr.name)}</span>
                          <span class="mc-mono-inline">${esc(tr.branch)}</span>
                        </div>
                      </div>
                    </div>
                    <button type="button" class="mc-ghost-jump" data-stop-prop="1" data-jump-key="${esc(jumpKey)}">↗</button>
                  </div>
                </div>
              `
            })
            .join('')}
        `
        : ''}
    `
  }

  // ===== TAB 1: TASKS =====
  function renderTaskSection(key, title, rows, hint, view) {
    if (!rows.length) return ''
    const focused = state.taskFilter !== 'all' || view.hasScope
    const collapsed = !focused && state.collapsedSections.has(key)
    const preview = !focused && key === 'status:replied' && rows.length > 3
    let visibleRows = preview && !state.expandedReplies ? rows.slice(0, 3) : rows
    if (preview && !state.expandedReplies) {
      const curTaskId =
        state.snapshot && state.snapshot.currentOpen && state.snapshot.currentOpen.kind === 'task'
          ? state.snapshot.currentOpen.taskId
          : null
      if (curTaskId) {
        const curExtra = rows.slice(3).find((r) => r.id === curTaskId)
        if (curExtra) visibleRows = [...visibleRows, curExtra]
      }
    }
    const label = `<span class="mc-sec-title">${esc(title)}</span>
      <span class="mc-sec-count">${rows.length}</span>
      <span class="mc-sec-hint">${esc(hint)}</span>`
    const heading = focused
      ? `<div class="mc-section-label">${label}</div>`
      : `<button type="button" class="mc-section-label" data-section="${esc(key)}" aria-expanded="${!collapsed}">
          ${label}<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
        </button>`
    const hiddenReplyCount = rows.length - visibleRows.length
    const more = preview && (state.expandedReplies || hiddenReplyCount > 0)
      ? `<button type="button" class="mc-more" data-more-replies aria-expanded="${state.expandedReplies}">
          ${state.expandedReplies ? '仅显示最近 3 项' : `再显示 ${hiddenReplyCount} 项已回复`}
        </button>`
      : ''
    return `<section class="mc-task-section" data-group="${esc(key)}">
      ${heading}
      ${collapsed ? '' : `<div class="mc-card-list">${visibleRows.map(renderTaskRow).join('')}${more}</div>`}
    </section>`
  }

  function renderTasksTab(snap, view) {
    if (snap.mode === 'empty') {
      const asstKey = registerJumpTarget(snap.assistantTarget)
      return `
        <div class="mc-empty-box">
          <strong style="font-size:13px;">暂无任务或工作区</strong>
          <span style="font-size:11.5px;color:var(--mc-text-3);">可以前往个人助理Bot 发起新任务。</span>
          <div style="display:flex;gap:6px;margin-top:4px;flex-wrap:wrap;justify-content:center;">
            <button type="button" class="mc-btn-sm" data-jump-key="${esc(asstKey)}">打开个人助理Bot ↗</button>
          </div>
        </div>
      `
    }

    if (snap.mode === 'l1') {
      return renderCompactL1Rows(snap, 'L1 原生 Bot 实时状态（无 L2 流程连线）')
    }

    const { tasks, rows: list, grouped } = view
    const isCliOfflinePartial = Boolean(snap.l2Status && !snap.l2Status.cliAvailable)

    if (list.length === 0) {
      let emptyHtml = `
        <div class="mc-empty-box">
          <strong style="font-size:12.5px;">${tasks.length === 0 ? '暂无 L2 任务记录' : '当前筛选无匹配任务'}</strong>
          ${tasks.length > 0 ? '<button type="button" class="mc-btn-sm" id="resetTaskFiltersBtn">恢复全部任务</button>' : ''}
        </div>
      `
      if (isCliOfflinePartial) {
        emptyHtml += renderCompactL1Rows(snap, 'L1 原生工作区实时态（本地 CLI 暂不可用）')
      }
      return emptyHtml
    }

    let html = ''
    if (state.taskGroupBy === 'project') {
      // Insertion order follows the highest-priority task of each project.
      const byProject = new Map()
      for (const task of list) {
        if (!byProject.has(task.project)) byProject.set(task.project, [])
        byProject.get(task.project).push(task)
      }
      for (const [project, rows] of byProject) {
        const summary = queues.slice(0, 4).map(({ key, label }) => {
          const count = rows.filter((t) => taskQueue(t) === key).length
          return count ? `${count} ${label}` : ''
        }).filter(Boolean).join(' · ')
        html += renderTaskSection('project:' + project, rows[0].categoryLabel || project, rows, summary, view)
      }
    } else {
      for (const { key, title, hint } of queues) {
        if (state.taskFilter !== 'all' && state.taskFilter !== key) continue
        html += renderTaskSection('status:' + key, title, grouped.get(key), hint, view)
      }
    }

    if (isCliOfflinePartial) {
      html += renderCompactL1Rows(snap, 'L1 实时工作区（本地 CLI 暂不可用）')
    }

    return html
  }

  // ===== TAB 2: WORKSPACES (Zero Task Duplication + Collapsed Automations) =====
  function renderWorkspacesTab(snap) {
    const q = state.searchQuery.trim().toLowerCase()
    const cliReady = Boolean(snap.l2Status && snap.l2Status.cliAvailable)
    const showBots = state.wsFilter !== 'trees'
    const showTrees = state.wsFilter === 'all' || state.wsFilter === 'trees'

    const allBots = snap.bots || []
    const curOpen = snap.currentOpen || null
    const curWsId = curOpen && curOpen.workspaceId ? String(curOpen.workspaceId).replace(/^id:/i, '') : ''
    const curSessionId = curOpen && curOpen.sessionId ? String(curOpen.sessionId) : ''
    const bots = allBots.filter((b) => {
      if (state.wsFilter === 'working' && b.status !== 'working' && b.status !== 'permission') return false
      if (state.wsFilter === 'unread' && !b.unread) return false
      if (!q) return true
      const chatTitles = (b.chats || []).map((c) => c.title).join(' ')
      return (b.name + ' ' + b.role + ' ' + b.signal + ' ' + chatTitles).toLowerCase().includes(q)
    })

    const trees = (snap.groupsAndTrees || []).filter((tr) => {
      if (state.wsFilter === 'working' && tr.status !== 'working' && tr.status !== 'permission') return false
      if (state.wsFilter === 'unread' && !tr.unread) return false
      if (!q) return true
      const chatTitles = (tr.chats || []).map((c) => c.title).join(' ')
      return (tr.name + ' ' + tr.type + ' ' + tr.branch + ' ' + chatTitles).toLowerCase().includes(q)
    })

    // P2-2: Keep matching code worktrees visible under working/unread filters too!
    const shouldRenderTrees =
      showTrees || ((state.wsFilter === 'working' || state.wsFilter === 'unread') && trees.length > 0)

    let html = ''
    if (showBots) {
      html += `<div class="mc-sec-bar"><span>专职 Bot（点击展开对话）</span><span>${bots.length} / ${allBots.length}</span></div>`
      html += bots
        .map((b) => {
          const exp = state.expandedBotIds.has(b.id)
          const isLoadingChats = state.loadingBotChats.has(b.id)
          const isCurBot = Boolean(curWsId && b.workspaceId && String(b.workspaceId).replace(/^id:/i, '') === curWsId)
          const dotCls = b.status === 'permission' ? 'amber' : b.status === 'working' ? 'blue' : b.unread ? 'green' : 'slate'
          const pill =
            b.status === 'permission'
              ? '<span class="mc-pill-tiny amber">待授权</span>'
              : b.status === 'working'
                ? '<span class="mc-pill-tiny blue">运行中</span>'
                : b.unread
                  ? '<span class="mc-pill-tiny green">未读</span>'
                  : ''
          const botJumpKey = registerJumpTarget(b.target)

          return `
            <div class="mc-ws-row">
              <div class="mc-ws-head ${isCurBot ? 'is-current-open' : ''}" data-toggle-bot="${esc(b.id)}">
                <div class="mc-ws-left">
                  <span class="mc-dot ${dotCls} ${b.status === 'working' ? 'mc-pulse' : ''}"></span>
                  <div class="mc-ws-info">
                    <div class="mc-ws-name-line">
                      <span class="mc-ws-name">${esc(b.name)}</span>
                      ${pill}
                      <span class="mc-meta-tiny">${b.terminals} 终端 · ${esc(b.lastActive)}</span>
                    </div>
                    <div class="mc-ws-sub">${esc(cliReady ? b.signal : 'L1 工作区在线（子对话摘要需 L2）')}</div>
                  </div>
                </div>
                <button type="button" class="mc-ghost-jump" data-stop-prop="1" data-jump-key="${esc(botJumpKey)}" title="打开此 Bot 工作区">↗</button>
              </div>
              ${exp
                ? `
                  <div class="mc-ws-subchats">
                    ${!cliReady
                      ? `<div class="mc-meta-tiny" style="padding:3px 4px;">子对话列表需 L2 本地 CLI，点击右侧 ↗ 直接进入 ${esc(b.name)}。</div>`
                      : isLoadingChats
                        ? `<div class="mc-meta-tiny" style="padding:3px 4px;">正在读取子对话列表…</div>`
                        : (b.chats || []).length === 0
                          ? `<div class="mc-meta-tiny" style="padding:3px 4px;">暂无活跃子对话</div>`
                          : (b.chats || [])
                              .map((ch) => {
                                const chKey = registerJumpTarget(ch.target)
                                const isCurChat = Boolean(curSessionId && ch.id === curSessionId)
                                return `
                                  <div class="mc-subchat-item ${isCurChat ? 'is-current-open' : ''}" data-jump-key="${esc(chKey)}">
                                    <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(ch.title)}</span>
                                    <span class="mc-meta-tiny">${esc(ch.state)} ↗</span>
                                  </div>
                                `
                              })
                              .join('')}
                  </div>
                `
                : ''}
            </div>
          `
        })
        .join('')
    }

    if (shouldRenderTrees) {
      html += `<div class="mc-sec-bar"><span>项目群与代码工作树</span><span>${trees.length}</span></div>`
      html +=
        trees.length === 0
          ? `<div class="mc-empty-box" style="padding:14px;"><span class="mc-meta-tiny">无匹配的项目群或代码工作树</span></div>`
          : trees
              .map((tr) => {
                const trKey = registerJumpTarget(tr.target)
                const dotCls = tr.status === 'permission' ? 'amber' : tr.status === 'working' ? 'blue' : tr.unread ? 'green' : 'slate'
                const chatCount = typeof tr.chatCount === 'number' ? tr.chatCount : (tr.chats || []).length
                const exp = state.expandedTreeIds.has(tr.id)
                const isCurTree = Boolean(curWsId && tr.workspaceId && String(tr.workspaceId).replace(/^id:/i, '') === curWsId)
                const headAttr = chatCount > 0 ? `data-toggle-tree="${esc(tr.id)}"` : `data-jump-key="${esc(trKey)}"`
                const chatList = (tr.chats || [])
                  .map((ch) => {
                    const chKey = ch.openMode === 'project' ? registerProjectOpen(ch.target) : ''
                    const jumpKey = ch.openMode === 'project' ? '' : registerJumpTarget(ch.target)
                    const isCurTreeChat = Boolean(curSessionId && ch.id === curSessionId)
                    const openAttr = ch.openMode === 'project' ? `data-open-project="${esc(chKey)}"` : `data-jump-key="${esc(jumpKey)}"`
                    return `
                      <div class="mc-subchat-item ${isCurTreeChat ? 'is-current-open' : ''}" ${openAttr}>
                        <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(ch.title)}</span>
                        <span class="mc-meta-tiny">${esc(ch.state)} ↗</span>
                      </div>
                    `
                  })
                  .join('')
                return `
                  <div class="mc-ws-row">
                    <div class="mc-ws-head ${isCurTree ? 'is-current-open' : ''}" ${headAttr}>
                      <div class="mc-ws-left">
                        <span class="mc-dot ${dotCls}"></span>
                        <div class="mc-ws-info">
                          <div class="mc-ws-name-line">
                            <span class="mc-ws-name">${esc(tr.name)}</span>
                            <span class="mc-pill-tiny slate">${esc(tr.type)}</span>
                            ${chatCount > 0 ? `<span class="mc-pill-tiny blue">${chatCount} 对话</span>` : ''}
                          </div>
                          <div class="mc-mono-inline">${esc(tr.branch)} · ${esc(tr.lastActive)}</div>
                        </div>
                      </div>
                      <button type="button" class="mc-ghost-jump" data-stop-prop="1" data-jump-key="${esc(trKey)}" title="打开此项目工作树">↗</button>
                    </div>
                    ${exp && chatCount > 0
                      ? `<div class="mc-ws-subchats">${chatList || '<div class="mc-meta-tiny" style="padding:3px 4px;">暂无项目对话</div>'}</div>`
                      : ''}
                  </div>
                `
              })
              .join('')
    }

    // Bottom Collapsed Automations (L1 automation.list — 1 clean row by default)
    const autos = snap.automations || []
    const enabledAuto = snap.metrics.autoEnabled
    html += `
      <button type="button" class="mc-sec-bar-btn" id="toggleAutoBtn">
        <span>自动化守望 (${enabledAuto}/${autos.length} 启用)</span>
        <span>${state.autoCollapsed ? '▸' : '▾'}</span>
      </button>
    `
    if (!state.autoCollapsed) {
      if (autos.length === 0) {
        html += `<div class="mc-ws-row"><div class="mc-ws-head" style="cursor:default;"><span class="mc-meta-tiny">当前无已配置的 Orca 自动化守望</span></div></div>`
      } else {
        html += autos
          .map(
            (a) => `
          <div class="mc-ws-row">
            <div class="mc-ws-head" style="cursor:default;padding:6px 12px;">
              <div class="mc-ws-left">
                <span class="mc-dot ${a.enabled ? 'green' : 'slate'}"></span>
                <div class="mc-ws-info">
                  <div class="mc-ws-name" style="font-size:12px;font-weight:550;">${esc(a.name)}</div>
                  <div class="mc-ws-sub">${esc(a.schedule)}</div>
                </div>
              </div>
              <span class="mc-pill-tiny ${a.enabled ? 'green' : 'slate'}">${a.enabled ? '启用' : '暂停'}</span>
            </div>
          </div>
        `
          )
          .join('')
      }
    }

    return html
  }

  // ===== PANORAMA MULTI-SWIMLANE OVERLAY (Fixed 12px Nodes + Split Orca/Obsidian) =====
  function renderPanorama(snap) {
    panoOverlayEl.classList.toggle('open', state.panoOpen)
    if (!state.panoOpen) {
      panoCanvasEl.innerHTML = ''
      panoFootEl.innerHTML = ''
      return
    }

    const showL1Pano = snap.mode === 'l1'
    const allTasks = (snap.tasks || []).filter((t) => t.sourceType !== 'obsidian')
    const options = showL1Pano
      ? [{ key: 'all', label: '全部' }, { key: 'decision', label: '待授权' },
          { key: 'running', label: '运行中' }, { key: 'done', label: '已完成' }]
      : allQueues.filter(({ key }) => key !== 'interrupted' || allTasks.some((t) => taskQueue(t) === key))
    if (!options.some(({ key }) => key === state.panoFilter)) state.panoFilter = 'all'
    panoStatusFiltersEl.innerHTML = options.map(({ key, label }) => `
      <button type="button" class="mc-ctrl-btn ${state.panoFilter === key ? 'active' : ''}"
        data-pano-filter="${key}" aria-pressed="${state.panoFilter === key}">${label}</button>`).join('')
    document.querySelectorAll('[data-pano-zoom]').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.panoZoom) === state.panoZoom)
    })

    if (showL1Pano) {
      panoTitleEl.textContent = '全局 L1 实时工作区总览（降级态）'
      panoSubEl.textContent = '仅展示 L1 workspace.list 实时态，无伪造连线'

      const mapBotStatus = (b) =>
        b.status === 'permission' ? 'decision' : b.status === 'working' ? 'running' : b.unread || b.status === 'done' ? 'done' : 'pending'
      const filteredBots = (snap.bots || []).filter(
        (b) => state.panoFilter === 'all' || mapBotStatus(b) === state.panoFilter
      )

      if (filteredBots.length === 0) {
        panoCanvasEl.innerHTML = `<div class="mc-empty-box"><span class="mc-meta-tiny">当前状态筛选下无匹配的 L1 工作区</span></div>`
      } else {
        panoCanvasEl.innerHTML = `
          <div class="mc-pano-lane-list" style="width:${Math.round((760 * state.panoZoom) / 100)}px;">
            <div class="mc-pano-lane">
              <div class="mc-pano-lane-head"><span>${filteredBots.length} 个专职 Bot（L1 实时）</span><span>workspace.list</span></div>
              ${filteredBots
                .map((b) => {
                  const key = registerJumpTarget(b.target)
                  const st = mapBotStatus(b)
                  return `
                    <div class="mc-pano-row">
                      <div class="mc-pano-row-meta">
                        <strong style="font-size:12px;">${esc(b.name)}</strong>
                        <span class="mc-meta-tiny">${b.terminals} 终端 · ${esc(b.lastActive)}</span>
                      </div>
                      <div style="display:flex;align-items:center;gap:8px;">
                        <span class="mc-mf-node ${st}"></span>
                        <span style="font-size:11.5px;color:var(--mc-text-2);">${esc(b.status)}${b.unread ? ' · unread' : ''}</span>
                      </div>
                      <button type="button" class="mc-btn-sm" data-jump-key="${esc(key)}">直达 ↗</button>
                    </div>
                  `
                })
                .join('')}
            </div>
          </div>
        `
      }
      panoFootEl.innerHTML = `<span class="mc-meta-tiny">当前为 L1 实时态，恢复 L2 后可查看多泳道阶段全景。</span><button type="button" class="mc-btn-sm" id="panoRetryL2Btn">重试 L2</button>`
      return
    }

    const filtered = allTasks.filter((t) => state.panoFilter === 'all' || taskQueue(t) === state.panoFilter)
    panoTitleEl.textContent = '项目任务全景'
    panoSubEl.textContent = `${filtered.length} / ${allTasks.length} 项任务`

    if (filtered.length === 0) {
      panoCanvasEl.innerHTML = `<div class="mc-empty-box"><span class="mc-meta-tiny">当前状态筛选下无任务泳道</span></div>`
    } else {
      const presentKeys = Array.from(new Set(filtered.map((t) => t.project).filter(Boolean)))
      const projOrder = getOrderedCategories(presentKeys)

      const lanesHtml = projOrder
        .map((proj) => {
          const rows = filtered.filter((t) => t.project === proj)
          if (!rows.length) return ''
          const laneTitle = rows[0].categoryLabel || proj
          return `
            <div class="mc-pano-lane">
              <div class="mc-pano-lane-head">
                <span>${esc(laneTitle)}</span>
                <span>${rows.length} 项任务</span>
              </div>
              ${rows
                .map((t) => {
                  const isChat = t.sourceType === 'chat'
                  const isProject = isProjectChatTask(t)
                  const orcaKey = isProject ? '' : registerJumpTarget(t.target, t.id)
                  const projectKey = isProject ? registerProjectOpen(t.target, t.id) : ''
                  const isCurPano = Boolean(
                    snap.currentOpen &&
                      snap.currentOpen.kind === 'task' &&
                      snap.currentOpen.taskId === t.id
                  )
                  const openBtn = isProject
                    ? `<button type="button" class="mc-btn-sm" data-open-project="${esc(projectKey)}">打开 ↗</button>`
                    : `<button type="button" class="mc-btn-sm" data-jump-key="${esc(orcaKey)}">${isChat ? '打开 ↗' : '直达 ↗'}</button>`
                  return `
                    <div class="mc-pano-row ${isCurPano ? 'is-current-open' : ''}">
                      <div class="mc-pano-row-meta">
                        <div style="font-size:12px;font-weight:560;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${esc(t.title)}">${esc(t.title)}</div>
                        <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                          ${renderReplyBadgeHtml(t)}
                          <span class="mc-meta-tiny">${esc(t.scopeSubLabel || t.owner)}</span>
                          <span class="mc-task-time" title="最后更新时间">${esc(t.updated)}</span>
                        </div>
                      </div>
                      <div>${renderMicroFlowHtml(t, true)}</div>
                      ${openBtn}
                    </div>
                  `
                })
                .join('')}
            </div>
          `
        })
        .join('')

      panoCanvasEl.innerHTML = `<div class="mc-pano-lane-list" style="width:${Math.round((860 * state.panoZoom) / 100)}px;">${lanesHtml}</div>`
    }

    if (state.panoSelected) {
      const t = filtered.find((x) => x.id === state.panoSelected.taskId)
      const s = t && (t.stages || []).find((x) => x.id === state.panoSelected.stageId)
      if (t && s) {
        const isChat = t.sourceType === 'chat'
        const isProject = isProjectChatTask(t)
        const resolvedPanoTarget = s.target || t.target
        const orcaKey = isProject ? '' : registerJumpTarget(resolvedPanoTarget, t.id)
        const projectKey = isProject ? registerProjectOpen(t.target, t.id) : ''
        const panoHasExactChat = Boolean(resolvedPanoTarget && resolvedPanoTarget.chatId && resolvedPanoTarget.botName)
        const panoOpenBtn = isProject
          ? `<button type="button" class="mc-btn-sm primary" data-open-project="${esc(projectKey)}">打开对话 ↗</button>`
          : `<button type="button" class="mc-btn-sm primary" data-jump-key="${esc(orcaKey)}">${isChat ? '打开对话 ↗' : panoHasExactChat ? '直达对话 ↗' : '直达工作区 ↗'}</button>`
        panoFootEl.innerHTML = `
          <div style="min-width:0;display:flex;align-items:center;gap:6px;overflow:hidden;flex:1 1 auto;">
            <span class="mc-cat-badge kind-${esc(t.categoryKind || 'project')}">${esc(t.categoryLabel || t.project)}</span>
            <strong style="white-space:nowrap;">${esc(s.full)}（${esc(s.bot)}）</strong>
            <span style="color:var(--mc-text-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(t.activitySummary || '')} · ${esc(t.responseLabel || '')}</span>
          </div>
          <div style="display:flex;gap:5px;flex-shrink:0;">
            ${canArchiveChat(t)
              ? `<button type="button" class="mc-btn-sm" data-toggle-chat-archive="${esc(t.chatId || '')}" data-chat-archived="${t.chatArchived ? '1' : '0'}" data-chat-last-at="${esc(String(t.chatLastActivityAt || 0))}">${t.chatArchived ? '恢复跟进' : '归档'}</button>${panoOpenBtn}`
              : panoOpenBtn}
          </div>
        `
        return
      }
    }

    panoFootEl.innerHTML = `<span class="mc-meta-tiny">选择任一阶段查看详情</span><span class="mc-mono-inline">ESC 关闭</span>`
  }

  function renderContentOnly(view) {
    const snap = state.snapshot
    if (!snap) return
    state.jumpRegistry.clear()
    state.projectOpenRegistry.clear()
    sbContentEl.innerHTML = state.activeTab === 'tasks' ? renderTasksTab(snap, view || getTaskView(snap)) : renderWorkspacesTab(snap)
    renderPanorama(snap)
  }

  function render() {
    const snap = state.snapshot
    if (!snap) return
    const view = state.activeTab === 'tasks' ? getTaskView(snap) : null
    renderChrome(snap, view)
    renderContentOnly(view)
  }

  function refreshSelection() {
    sbContentEl.scrollTop = 0
    render()
  }

  // ===== EVENTS =====
  document.querySelectorAll('.mc-seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.activeTab === btn.dataset.tab) return
      state.searchByTab[state.activeTab] = state.searchQuery
      state.activeTab = btn.dataset.tab
      state.searchQuery = state.searchByTab[state.activeTab]
      refreshSelection()
    })
  })

  toggleSearchBtnEl.addEventListener('click', () => {
    state.searchOpen = !state.searchOpen
    render()
    if (state.searchOpen) {
      searchInputEl.focus()
    }
  })

  openPanoBtnEl.addEventListener('click', () => {
    state.panoOpen = true
    state.panoFilter = state.activeTab === 'tasks' ? state.taskFilter : 'all'
    state.panoSelected = null
    render()
  })

  closePanoBtnEl.addEventListener('click', () => {
    state.panoOpen = false
    render()
  })

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.panoOpen) {
      state.panoOpen = false
      render()
    }
  })

  healthDotBtnEl.addEventListener('click', () => {
    const snap = state.snapshot
    if (!snap) return
    if (snap.mode === 'empty') {
      showToast('当前全部静默')
    } else if (snap.mode === 'l1') {
      showToast('仅 L1 实时态：' + ((snap.l2Status && snap.l2Status.degradedReason) || '无 L2 流程连线'))
    } else if (snap.l2Status && snap.l2Status.degradedReason) {
      showToast('部分降级：' + snap.l2Status.degradedReason)
    } else {
      const lat = snap.l2Status && snap.l2Status.cliLatencyMs != null ? `（CLI ${snap.l2Status.cliLatencyMs}ms）` : ''
      showToast(`L1 + L2 在线${lat} · ${snap.metrics.total} 任务 / ${snap.l2Status.chatCount} 对话`)
    }
  })

  refreshBtnEl.addEventListener('click', () => {
    void requestSnapshot({ forceRefresh: true })
  })

  retryL2BtnEl.addEventListener('click', () => {
    void requestSnapshot({ forceRefresh: true, retryL2: true })
  })

  statusStripEl.addEventListener('click', (e) => {
    const tf = e.target.closest('[data-task-filter]')
    if (tf) {
      state.taskFilter = state.taskFilter === tf.dataset.taskFilter ? 'all' : tf.dataset.taskFilter
      refreshSelection()
      statusStripEl.querySelector(`[data-task-filter="${state.taskFilter}"]`)?.focus({ preventScroll: true })
      return
    }
    const wf = e.target.closest('[data-ws-filter]')
    if (wf) {
      state.wsFilter = wf.dataset.wsFilter
      refreshSelection()
    }
  })

  groupToggleEl.addEventListener('click', () => {
    state.userOverrodeGroupBy = true
    state.taskGroupBy = state.taskGroupBy === 'status' ? 'project' : 'status'
    refreshSelection()
  })

  filterSummaryEl.addEventListener('click', (e) => {
    if (!e.target.closest('[data-clear-scope]')) return
    state.searchQuery = ''
    if (state.activeTab === 'tasks') state.projectFilter = 'all'
    refreshSelection()
  })

  projChipsWrapEl.addEventListener('click', (e) => {
    const pf = e.target.closest('[data-proj-filter]')
    if (pf) {
      state.projectFilter = pf.dataset.projFilter
      refreshSelection()
    }
  })

  searchClearEl.addEventListener('click', () => {
    state.searchQuery = ''
    searchInputEl.value = ''
    searchClearEl.style.display = 'none'
    searchInputEl.focus()
    refreshSelection()
  })

  // macOS IME-safe search listeners (never destroys #sbSearchInput!)
  searchInputEl.addEventListener('compositionstart', () => {
    state.imeComposing = true
  })

  searchInputEl.addEventListener('compositionend', (e) => {
    state.imeComposing = false
    state.searchQuery = e.target.value
    refreshSelection()
  })

  searchInputEl.addEventListener('input', (e) => {
    if (state.imeComposing || e.isComposing) return
    state.searchQuery = e.target.value
    refreshSelection()
  })

  function handleSharedAction(e) {
    // Child actions MUST be matched before card-level jump targets so inline rename, [归档], or handoff chips
    // never fall through to the parent card's [data-open-project] / [data-jump-key].
    const renameOpenBtn = e.target.closest('[data-rename-project]')
    if (renameOpenBtn) {
      e.stopPropagation()
      openProjectRenameEditor(renameOpenBtn.dataset.renameProject, renameOpenBtn.dataset.renameTitle || '')
      return true
    }

    const aiTitleBtn = e.target.closest('[data-ai-title-project]')
    if (aiTitleBtn) {
      e.stopPropagation()
      void generateProjectChatTitle(
        aiTitleBtn.dataset.aiTitleProject,
        aiTitleBtn.dataset.aiTitleCurrent || '',
        aiTitleBtn.dataset.aiTitleProj || ''
      )
      return true
    }

    const renameSaveBtn = e.target.closest('[data-rename-save]')
    if (renameSaveBtn) {
      e.stopPropagation()
      const sid = renameSaveBtn.dataset.renameSave
      const inputEl = sbContentEl.querySelector('.mc-rename-input')
      const val = inputEl ? inputEl.value : state.editingProjectTitle
      void saveProjectChatRename(sid, val)
      return true
    }

    const renameCancelBtn = e.target.closest('[data-rename-cancel]')
    if (renameCancelBtn) {
      e.stopPropagation()
      closeProjectRenameEditor()
      return true
    }

    if (e.target.closest('[data-rename-bar]')) {
      e.stopPropagation()
      return true
    }

    const archBtn = e.target.closest('[data-toggle-chat-archive]')
    if (archBtn) {
      e.stopPropagation()
      const chatId = archBtn.dataset.toggleChatArchive
      const currentlyArchived = archBtn.dataset.chatArchived === '1'
      const lastAt = Number(archBtn.dataset.chatLastAt || 0)
      void setChatTaskArchived(chatId, !currentlyArchived, lastAt > 0 ? lastAt : undefined)
      return true
    }

    const chipJump = e.target.closest('.mc-handoff-chip[data-jump-key]')
    if (chipJump) {
      e.stopPropagation()
      const entry = state.jumpRegistry.get(chipJump.dataset.jumpKey)
      if (entry && entry.target) void executeOrcaJump(entry.target, entry.taskId)
      return true
    }

    const stageJump = e.target.closest('[data-stage-jump]')
    if (stageJump) {
      e.stopPropagation()
      const entry = state.jumpRegistry.get(stageJump.dataset.stageJump)
      if (entry && entry.target) void executeOrcaJump(entry.target, entry.taskId)
      return true
    }

    const projectBtn = e.target.closest('[data-open-project]')
    if (projectBtn) {
      if (projectBtn.dataset.stopProp) e.stopPropagation()
      const payload = state.projectOpenRegistry.get(projectBtn.dataset.openProject)
      if (payload) void executeProjectChatOpen(payload)
      return true
    }

    const jumpBtn = e.target.closest('[data-jump-key]')
    if (jumpBtn) {
      if (jumpBtn.dataset.stopProp) e.stopPropagation()
      const entry = state.jumpRegistry.get(jumpBtn.dataset.jumpKey)
      if (entry && entry.target) void executeOrcaJump(entry.target, entry.taskId)
      return true
    }

    return false
  }

  sbContentEl.addEventListener('input', (e) => {
    const input = e.target.closest('[data-rename-input]')
    if (!input) return
    state.editingProjectTitle = input.value
  })

  sbContentEl.addEventListener('keydown', (e) => {
    const input = e.target.closest('[data-rename-input]')
    if (!input) return
    if (e.isComposing) return
    if (e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      void saveProjectChatRename(input.dataset.renameInput, input.value)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      closeProjectRenameEditor()
    }
  })

  sbContentEl.addEventListener('click', (e) => {
    if (handleSharedAction(e)) return

    const section = e.target.closest('[data-section]')
    if (section) {
      const key = section.dataset.section
      if (state.collapsedSections.has(key)) state.collapsedSections.delete(key)
      else state.collapsedSections.add(key)
      renderContentOnly()
      const next = Array.from(sbContentEl.querySelectorAll('[data-section]')).find((el) => el.dataset.section === key)
      next?.focus({ preventScroll: true })
      return
    }
    if (e.target.closest('[data-more-replies]')) {
      state.expandedReplies = !state.expandedReplies
      renderContentOnly()
      if (!state.expandedReplies) sbContentEl.querySelector('[data-section="status:replied"]')?.scrollIntoView({ block: 'start' })
      return
    }

    if (e.target.closest('#toggleAutoBtn')) {
      state.autoCollapsed = !state.autoCollapsed
      renderContentOnly()
      return
    }

    if (e.target.closest('#resetTaskFiltersBtn')) {
      state.taskFilter = 'all'
      state.projectFilter = 'all'
      state.searchQuery = ''
      searchInputEl.value = ''
      refreshSelection()
      return
    }

    const treeToggle = e.target.closest('[data-toggle-tree]')
    if (treeToggle) {
      const id = treeToggle.dataset.toggleTree
      if (state.expandedTreeIds.has(id)) state.expandedTreeIds.delete(id)
      else state.expandedTreeIds.add(id)
      renderContentOnly()
      return
    }

    const botToggle = e.target.closest('[data-toggle-bot]')
    if (botToggle) {
      const id = botToggle.dataset.toggleBot
      if (state.expandedBotIds.has(id)) {
        state.expandedBotIds.delete(id)
        renderContentOnly()
      } else {
        state.expandedBotIds.add(id)
        renderContentOnly()
        const bot = state.snapshot && (state.snapshot.bots || []).find((b) => b.id === id)
        if (bot && !bot.chatsLoaded) {
          void lazyLoadBotChats(bot)
        }
      }
    }
  })

  panoOverlayEl.addEventListener('click', (e) => {
    if (handleSharedAction(e)) return
    const pn = e.target.closest('[data-pano-node]')
    if (pn) {
      state.panoSelected = { taskId: pn.dataset.panoNode, stageId: pn.dataset.panoStage }
      renderContentOnly()
      return
    }
    const pf = e.target.closest('[data-pano-filter]')
    if (pf) {
      state.panoFilter = pf.dataset.panoFilter
      state.panoSelected = null
      panoCanvasEl.scrollTop = 0
      renderContentOnly()
      return
    }
    const pz = e.target.closest('[data-pano-zoom]')
    if (pz) {
      state.panoZoom = Number(pz.dataset.panoZoom)
      renderContentOnly()
      return
    }
    if (e.target.closest('#panoRetryL2Btn')) {
      void requestSnapshot({ forceRefresh: true, retryL2: true })
    }
  })

  // ===== Orca Frame Theme & Bridge =====
  function syncThemeFromDocument() {
    const isDark = document.documentElement.classList.contains('dark')
    appEl.dataset.theme = isDark ? 'dark' : 'light'
  }
  syncThemeFromDocument()

  if (hasOrcaBridge()) {
    window.orca.on('theme', (t) => {
      appEl.dataset.theme = t && t.colorScheme === 'dark' ? 'dark' : 'light'
    })
    window.orca.plugin.on('snapshot.updated', (snap) => {
      applySnapshot(snap)
    })
    void requestSnapshot({ forceRefresh: false })
  }

  // Deterministic QA inspection hook
  window.__MC_PANEL__ = {
    buildJumpFallbackHint,
    injectSnapshot: function (snap) {
      state.panoOpen = false
      state.panoSelected = null
      applySnapshot(snap)
    },
    setTheme: function (theme) {
      document.documentElement.classList.toggle('dark', theme === 'dark')
      appEl.dataset.theme = theme === 'dark' ? 'dark' : 'light'
    },
    getState: function () {
      return {
        activeTab: state.activeTab,
        mode: state.snapshot ? state.snapshot.mode : null,
        taskGroupBy: state.taskGroupBy,
        panoOpen: state.panoOpen
      }
    }
  }
})()
