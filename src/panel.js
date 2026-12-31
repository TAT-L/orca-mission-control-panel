(function () {
  'use strict'

  const appEl = document.getElementById('mcApp')
  const statusStripEl = document.getElementById('statusStrip')
  const taskViewSegEl = document.getElementById('taskViewSeg')
  const toggleComposerBtnEl = document.getElementById('toggleComposerBtn')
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
  const todoComposerEl = document.getElementById('todoComposer')
  const todoAddInputEl = document.getElementById('todoAddInput')
  const todoAddBtnEl = document.getElementById('todoAddBtn')
  const panoOverlayEl = document.getElementById('panoOverlay')
  const panoCanvasEl = document.getElementById('panoCanvas')
  const panoFootEl = document.getElementById('panoFoot')
  const panoTitleEl = document.getElementById('panoTitle')
  const panoSubEl = document.getElementById('panoSub')
  const toastEl = document.getElementById('mcToast')
  const toastMsgEl = document.getElementById('mcToastMsg')
  const toastActionEl = document.getElementById('mcToastAction')

  const state = {
    snapshot: null,
    loading: false,
    activeTab: 'tasks', // tasks | todos | workspaces
    taskFilter: 'all', // all | TaskReplyState
    taskGroupBy: 'todo', // todo | status | project
    userOverrodeGroupBy: false,
    projectFilter: 'all',
    searchOpen: false,
    searchQuery: '',
    imeComposing: false,
    searchByTab: { tasks: '', todos: '', workspaces: '' },
    collapsedSections: new Set(['status:completed', 'todo:done']),
    expandedReplies: false,
    autoCollapsed: true,
    wsFilter: 'all', // all | working | unread | trees
    expandedBotIds: new Set(),
    expandedTreeIds: new Set(),
    loadingBotChats: new Set(),
    projectOpenRegistry: new Map(),
    todos: [],
    todosLoaded: false,
    todoFilter: 'open', // open | today | overdue | high | unassigned | done
    todoGroupBy: 'date', // date | project
    todoProjectFilter: 'all', // all | __inbox__ | <projectName>
    todoComposerOpen: false,
    todoComposerMetaOpen: false,
    todoComposePriority: 'medium',
    todoComposeDueDate: '',
    todoComposeProject: '',
    todoComposeCustomMode: false,
    todoComposeComposing: false,
    todoExpandedId: null,
    todoDraft: null, // { id, title, priority, dueDate, project, customProjectMode, note }
    todoSubtaskInput: '',
    todoSaving: false,
    installedAgents: [],
    installedAgentsLoaded: false,
    todoLinkPickerId: null,
    todoLinkSearch: '',
    todoLaunchId: null,
    todoLaunchWorkspaceId: '',
    todoLaunchAgent: '',
    todoLaunchPrompt: '',
    todoLaunching: false,
    taskTodoPickerId: null,
    taskTodoSearch: '',
    pickerNewTodoTitle: '',
    draggingTaskId: null,
    lastDragEndAt: 0,
    panoOpen: false,
    panoFilter: 'all',
    panoZoom: 100,
    panoSelected: null, // { taskId, stageId }
    editingProjectSessionId: null,
    editingProjectTitle: '',
    editingProjectMode: '', // '' | 'generating' | 'saving'
    toastTimer: null,
    toastAction: null,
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

  function showToast(msg, actionOpts) {
    toastMsgEl.textContent = msg
    if (actionOpts && actionOpts.label && typeof actionOpts.onClick === 'function') {
      state.toastAction = actionOpts.onClick
      toastActionEl.textContent = actionOpts.label
      toastActionEl.hidden = false
    } else {
      state.toastAction = null
      toastActionEl.hidden = true
      toastActionEl.textContent = ''
    }
    toastEl.classList.add('visible')
    if (state.toastTimer) clearTimeout(state.toastTimer)
    const duration = actionOpts && typeof actionOpts.duration === 'number' ? actionOpts.duration : 3200
    state.toastTimer = setTimeout(() => {
      toastEl.classList.remove('visible')
      state.toastAction = null
      toastActionEl.hidden = true
    }, duration)
  }

  toastActionEl.addEventListener('click', () => {
    const fn = state.toastAction
    state.toastAction = null
    toastActionEl.hidden = true
    toastEl.classList.remove('visible')
    if (state.toastTimer) clearTimeout(state.toastTimer)
    if (typeof fn === 'function') void fn()
  })

  // ===== LOCAL TODO HELPERS (Todoist-style, zero external account) =====
  const TODO_NEW_PROJECT_VALUE = '__new_project__'
  const TODO_INBOX_KEY = '__inbox__'
  const TODO_PRIORITY_RANK = { high: 0, medium: 1, low: 2 }

  function formatLocalIsoDate(offsetDays) {
    const d = new Date()
    if (offsetDays) d.setDate(d.getDate() + offsetDays)
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    return `${y}-${m}-${day}`
  }

  function getTodoDueInfo(dueDate, completed) {
    if (!dueDate) return { bucket: 'none', label: '', cls: '' }
    const today = formatLocalIsoDate(0)
    const tomorrow = formatLocalIsoDate(1)
    const short = dueDate.slice(5)
    if (completed) return { bucket: 'done', label: short, cls: 'due-upcoming' }
    if (dueDate < today) return { bucket: 'overdue', label: `逾期 · ${short}`, cls: 'due-overdue' }
    if (dueDate === today) return { bucket: 'today', label: '今天', cls: 'due-today' }
    if (dueDate === tomorrow) return { bucket: 'upcoming', label: '明天', cls: 'due-tomorrow' }
    return { bucket: 'upcoming', label: short, cls: 'due-upcoming' }
  }

  function sortTodoList(list) {
    return list.slice().sort((a, b) => {
      if (Boolean(a.completed) !== Boolean(b.completed)) return a.completed ? 1 : -1
      if (a.completed) return (b.completedAt || b.updatedAt || 0) - (a.completedAt || a.updatedAt || 0)
      const ad = a.dueDate || '9999-99-99'
      const bd = b.dueDate || '9999-99-99'
      if (ad !== bd) return ad < bd ? -1 : 1
      const pd = (TODO_PRIORITY_RANK[a.priority] ?? 1) - (TODO_PRIORITY_RANK[b.priority] ?? 1)
      if (pd !== 0) return pd
      return (b.updatedAt || 0) - (a.updatedAt || 0)
    })
  }

  function collectTodoProjects() {
    const names = new Set()
    const snap = state.snapshot
    if (snap && Array.isArray(snap.tasks)) {
      snap.tasks.forEach((t) => {
        if (t && t.categoryKind === 'project' && t.project && t.project !== '独立提问' && t.project !== '通用任务') {
          names.add(String(t.project).trim())
        }
      })
    }
    if (snap && Array.isArray(snap.groupsAndTrees)) {
      snap.groupsAndTrees.forEach((tr) => {
        const n = tr && tr.name ? String(tr.name).trim() : ''
        if (n) names.add(n)
      })
    }
    state.todos.forEach((t) => {
      if (t && t.project) names.add(String(t.project).trim())
    })
    return Array.from(names).filter(Boolean).sort((a, b) => a.localeCompare(b, 'zh-CN'))
  }

  function syncComposerProjectOptions() {
    if (!todoAddProjectSelectEl) return
    const projects = collectTodoProjects()
    const curVal = state.todoComposeCustomMode ? TODO_NEW_PROJECT_VALUE : (state.todoComposeProject || '')
    const opts = [`<option value="">收件箱（未分类）</option>`]
    projects.forEach((p) => {
      opts.push(`<option value="${esc(p)}">${esc(p)}</option>`)
    })
    opts.push(`<option value="${TODO_NEW_PROJECT_VALUE}">+ 新建分类…</option>`)
    todoAddProjectSelectEl.innerHTML = opts.join('')
    if (curVal && curVal !== TODO_NEW_PROJECT_VALUE && !projects.includes(curVal)) {
      todoAddProjectSelectEl.innerHTML =
        `<option value="">收件箱（未分类）</option>` +
        `<option value="${esc(curVal)}">${esc(curVal)}</option>` +
        projects.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join('') +
        `<option value="${TODO_NEW_PROJECT_VALUE}">+ 新建分类…</option>`
    }
    todoAddProjectSelectEl.value = curVal
    todoAddProjectCustomEl.hidden = !state.todoComposeCustomMode
  }

  function isTodoViewActive() {
    return state.activeTab === 'tasks' && state.taskGroupBy === 'todo'
  }

  function syncComposerMetaUI() {
    if (!todoComposerEl) return
    const show = state.activeTab === 'tasks' && (state.taskGroupBy === 'todo' || state.todoComposerOpen)
    todoComposerEl.style.display = show ? 'flex' : 'none'
    if (toggleComposerBtnEl) {
      toggleComposerBtnEl.setAttribute('aria-expanded', String(show))
      toggleComposerBtnEl.classList.toggle('active', state.todoComposerOpen && state.taskGroupBy !== 'todo')
    }
  }

  function isTodoEditorFocused() {
    const active = document.activeElement
    if (!active || !sbContentEl.contains(active)) return false
    const tag = active.tagName
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
  }

  function applyTodos(list, options) {
    if (!Array.isArray(list)) return
    state.todos = sortTodoList(list)
    state.todosLoaded = true
    if (state.todoExpandedId && !state.todos.some((t) => t.id === state.todoExpandedId)) {
      state.todoExpandedId = null
      state.todoDraft = null
      state.todoSubtaskInput = ''
    }
    if (options && options.skipContentIfEditing && isTodoEditorFocused() && isTodoViewActive()) {
      return
    }
    if (state.snapshot) render()
    else if (isTodoViewActive()) {
      syncComposerMetaUI()
      renderContentOnly()
    }
  }

  async function requestTodos() {
    if (!hasOrcaBridge()) {
      state.todosLoaded = true
      return
    }
    try {
      const res = await window.orca.plugin.request('todo.list', {})
      if (res && res.ok && Array.isArray(res.todos)) {
        applyTodos(res.todos, { skipContentIfEditing: true })
      }
    } catch {
      // Keep existing local state gracefully
    }
  }

  function makeLocalId(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
  }

  async function createTodoFromComposer() {
    const title = String(todoAddInputEl.value || '').replace(/\s+/g, ' ').trim()
    if (!title) {
      todoAddInputEl.focus()
      return
    }
    const payload = { title }
    if (!hasOrcaBridge()) {
      const now = Date.now()
      const item = {
        id: makeLocalId('todo'),
        title: payload.title,
        completed: false,
        priority: 'medium',
        dueDate: null,
        project: '',
        note: '',
        subtasks: [],
        linkedTasks: [],
        createdAt: now,
        updatedAt: now,
        completedAt: null
      }
      todoAddInputEl.value = ''
      applyTodos([item, ...state.todos])
      showToast('已添加待办（预览模式）')
      return
    }
    todoAddBtnEl.disabled = true
    try {
      const res = await window.orca.plugin.request('todo.create', payload)
      if (res && res.ok) {
        todoAddInputEl.value = ''
        applyTodos(res.todos)
        showToast('已添加待办：' + title.slice(0, 24))
        todoAddInputEl.focus()
      } else {
        showToast((res && res.error) || '创建待办失败')
      }
    } catch (err) {
      showToast('创建待办失败：' + (err && err.message ? err.message : String(err)))
    } finally {
      todoAddBtnEl.disabled = false
    }
  }

  async function mutateTodoUpdate(payload, opts) {
    if (!payload || !payload.id) return false
    if (!hasOrcaBridge()) {
      const now = Date.now()
      const next = state.todos.map((t) => {
        if (t.id !== payload.id) return t
        const completed = payload.completed !== undefined ? Boolean(payload.completed) : t.completed
        return {
          ...t,
          ...(payload.title !== undefined ? { title: String(payload.title).trim() || t.title } : {}),
          ...(payload.priority !== undefined ? { priority: payload.priority } : {}),
          ...(payload.dueDate !== undefined ? { dueDate: payload.dueDate || null } : {}),
          ...(payload.project !== undefined ? { project: String(payload.project).trim() } : {}),
          ...(payload.note !== undefined ? { note: String(payload.note) } : {}),
          ...(payload.subtasks !== undefined ? { subtasks: payload.subtasks } : {}),
          completed,
          updatedAt: now,
          completedAt: completed ? (t.completed ? t.completedAt || now : now) : null
        }
      })
      applyTodos(next)
      if (opts && opts.toast) showToast(opts.toast)
      return true
    }
    state.todoSaving = true
    try {
      const res = await window.orca.plugin.request('todo.update', payload)
      if (res && res.ok) {
        if (opts && opts.closeAfter && state.todoExpandedId === payload.id) {
          state.todoExpandedId = null
          state.todoDraft = null
          state.todoSubtaskInput = ''
        }
        applyTodos(res.todos)
        if (opts && opts.toast) showToast(opts.toast)
        return true
      }
      showToast((res && res.error) || '保存待办失败')
      return false
    } catch (err) {
      showToast('保存待办失败：' + (err && err.message ? err.message : String(err)))
      return false
    } finally {
      state.todoSaving = false
    }
  }

  async function deleteTodoItemById(id) {
    const existing = state.todos.find((t) => t.id === id)
    if (!existing) return
    if (!hasOrcaBridge()) {
      const removed = existing
      if (state.todoExpandedId === id) {
        state.todoExpandedId = null
        state.todoDraft = null
        state.todoSubtaskInput = ''
      }
      applyTodos(state.todos.filter((t) => t.id !== id))
      showToast(`已删除「${removed.title.slice(0, 18)}」`, {
        label: '撤销',
        duration: 5000,
        onClick: () => applyTodos([removed, ...state.todos])
      })
      return
    }
    try {
      const res = await window.orca.plugin.request('todo.delete', { id })
      if (res && res.ok) {
        const removed = res.deleted || existing
        if (state.todoExpandedId === id) {
          state.todoExpandedId = null
          state.todoDraft = null
          state.todoSubtaskInput = ''
        }
        applyTodos(res.todos)
        showToast(`已删除「${removed.title.slice(0, 18)}」`, {
          label: '撤销',
          duration: 5500,
          onClick: async () => {
            try {
              const r = await window.orca.plugin.request('todo.restore', { todo: removed })
              if (r && r.ok) {
                applyTodos(r.todos)
                showToast('已恢复待办')
              } else {
                showToast((r && r.error) || '恢复失败')
              }
            } catch {
              showToast('恢复失败')
            }
          }
        })
      } else {
        showToast((res && res.error) || '删除待办失败')
      }
    } catch (err) {
      showToast('删除待办失败：' + (err && err.message ? err.message : String(err)))
    }
  }

  function openTodoDrawer(todo) {
    if (!todo) return
    state.todoExpandedId = todo.id
    state.todoDraft = {
      id: todo.id,
      title: todo.title,
      priority: todo.priority || 'medium',
      dueDate: todo.dueDate || '',
      project: todo.project || '',
      customProjectMode: false,
      note: todo.note || ''
    }
    state.todoSubtaskInput = ''
    state.todoLinkPickerId = null
    state.todoLinkSearch = ''
    state.todoLaunchId = null
    state.todoLaunchPrompt = ''
    renderContentOnly()
  }

  function closeTodoDrawer() {
    state.todoExpandedId = null
    state.todoDraft = null
    state.todoSubtaskInput = ''
    state.todoLinkPickerId = null
    state.todoLinkSearch = ''
    state.todoLaunchId = null
    state.todoLaunchPrompt = ''
    renderContentOnly()
  }

  // ===== Todo <-> Task (1:N) Linking & Launching Helpers =====
  function buildTaskToTodoMap() {
    const map = new Map()
    for (const todo of state.todos || []) {
      const links = Array.isArray(todo.linkedTasks) ? todo.linkedTasks : []
      for (const lt of links) {
        if (lt && lt.taskId && !map.has(lt.taskId)) {
          map.set(lt.taskId, todo)
        }
      }
    }
    return map
  }

  function buildLiveTaskMap() {
    const map = new Map()
    const tasks = state.snapshot && Array.isArray(state.snapshot.tasks) ? state.snapshot.tasks : []
    for (const t of tasks) {
      if (t && t.id) map.set(t.id, t)
    }
    return map
  }

  function buildTodoLinkedTaskInput(task) {
    const target = task.target || {}
    return {
      taskId: task.id,
      title: String(task.title || task.id).slice(0, 160),
      sourceType: task.sourceType || undefined,
      project: task.project || undefined,
      owner: task.owner || undefined,
      chatId: task.chatId || target.chatId || null,
      sessionId: target.sessionId || null,
      workspaceId: target.workspaceId || null,
      worktreeId: target.worktreeId || null,
      botName: target.botName || null,
      chatKind: task.chatKind || (isProjectChatTask(task) ? 'project' : target.chatId ? 'bot' : undefined)
    }
  }

  function linkedTaskStatusMeta(liveTask) {
    if (!liveTask) return { cls: 'offline', label: '历史' }
    const rs = liveTask.replyState || ''
    if (rs === 'needs_human') return { cls: 'decision', label: '待处理' }
    if (rs === 'ai_working') return { cls: 'working', label: '执行中' }
    if (rs === 'replied_unread') return { cls: 'unread', label: '新回复' }
    if (rs === 'interrupted') return { cls: 'decision', label: '中断' }
    if (rs === 'completed') return { cls: 'done', label: '已完成' }
    if (rs === 'replied') return { cls: 'replied', label: '已回复' }
    return { cls: 'waiting', label: '等待中' }
  }

  function openLinkedTaskFromTodo(link) {
    if (!link || !link.taskId) return
    const liveTask = buildLiveTaskMap().get(link.taskId)
    if (liveTask) {
      if (isProjectChatTask(liveTask)) {
        void executeProjectChatOpen({
          workspaceId: liveTask.target && liveTask.target.workspaceId,
          worktreeId: liveTask.target && liveTask.target.worktreeId,
          sessionId: liveTask.target && liveTask.target.sessionId,
          terminalId: liveTask.target && liveTask.target.terminalId,
          taskId: liveTask.id
        })
      } else if (liveTask.target) {
        void executeOrcaJump(liveTask.target, liveTask.id)
      }
      return
    }
    if (link.chatKind === 'project' || (link.sessionId && !link.botName)) {
      if (!link.workspaceId && !link.worktreeId) {
        showToast('此历史任务缺少工作区信息，请先刷新任务列表')
        return
      }
      void executeProjectChatOpen({
        workspaceId: link.workspaceId || null,
        worktreeId: link.worktreeId || link.workspaceId || null,
        sessionId: link.sessionId || null,
        terminalId: link.sessionId ? `orca_session_id:${link.sessionId}` : null,
        taskId: link.taskId
      })
      return
    }
    if (link.chatId || link.workspaceId || link.botName) {
      void executeOrcaJump(
        {
          label: link.title,
          workspaceId: link.workspaceId || null,
          botName: link.botName || null,
          chatId: link.chatId || null,
          chatTitle: link.title
        },
        link.taskId
      )
      return
    }
    showToast('当前列表中未找到该任务，可能已归档或超出显示上限')
  }

  function jumpToTodoFromTask(todoId) {
    const todo = state.todos.find((t) => t.id === todoId)
    if (!todo) return
    state.activeTab = 'tasks'
    state.taskGroupBy = 'todo'
    state.userOverrodeGroupBy = true
    state.todoFilter = todo.completed ? 'done' : 'open'
    if (
      state.todoProjectFilter !== 'all' &&
      ((state.todoProjectFilter === TODO_INBOX_KEY && todo.project) ||
        (state.todoProjectFilter !== TODO_INBOX_KEY && todo.project !== state.todoProjectFilter))
    ) {
      state.todoProjectFilter = 'all'
    }
    openTodoDrawer(todo)
    render()
    const el = sbContentEl.querySelector(`[data-todo-id="${todoId}"]`)
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
  }

  async function createTodoAndAssignTask(rawTitle, task) {
    const title = String(rawTitle || '').replace(/\s+/g, ' ').trim().slice(0, 160)
    if (!title) {
      showToast('请输入新待办名称')
      return false
    }
    const taskInput = task && task.taskId ? task : buildTodoLinkedTaskInput(task)
    if (!taskInput || !taskInput.taskId) return false
    const proj = taskInput.project && !['独立提问', '通用任务'].includes(taskInput.project) ? taskInput.project : ''
    if (!hasOrcaBridge()) {
      const now = Date.now()
      const newTodo = {
        id: makeLocalId('todo'),
        title,
        completed: false,
        priority: 'medium',
        dueDate: null,
        project: proj,
        note: '',
        subtasks: [],
        linkedTasks: [{ ...taskInput, linkedAt: now }],
        createdAt: now,
        updatedAt: now,
        completedAt: null
      }
      const cleaned = state.todos.map((item) => ({
        ...item,
        linkedTasks: (item.linkedTasks || []).filter((lt) => lt.taskId !== taskInput.taskId)
      }))
      state.taskTodoPickerId = null
      state.taskTodoSearch = ''
      state.pickerNewTodoTitle = ''
      applyTodos([newTodo, ...cleaned])
      showToast(`已新建待办「${title.slice(0, 14)}」并归属`)
      return true
    }
    try {
      const res = await window.orca.plugin.request('todo.create', {
        title,
        priority: 'medium',
        project: proj,
        linkedTasks: [taskInput]
      })
      if (res && res.ok) {
        state.taskTodoPickerId = null
        state.taskTodoSearch = ''
        state.pickerNewTodoTitle = ''
        applyTodos(res.todos)
        renderContentOnly()
        showToast(`已新建待办「${title.slice(0, 14)}」并归属`)
        return true
      }
      showToast((res && res.error) || '新建并归属失败')
      return false
    } catch (err) {
      showToast('新建并归属失败：' + (err && err.message ? err.message : String(err)))
      return false
    }
  }

  async function assignTaskToTodoAction(todoId, taskOrInput, opts) {
    const taskInput =
      taskOrInput && taskOrInput.taskId ? taskOrInput : buildTodoLinkedTaskInput(taskOrInput)
    if (!taskInput || !taskInput.taskId) return false
    const prevTodo = buildTaskToTodoMap().get(taskInput.taskId)
    const targetTodo = todoId ? state.todos.find((t) => t.id === todoId) : null

    if (!hasOrcaBridge()) {
      const now = Date.now()
      const next = state.todos.map((item) => {
        const prevLinks = (item.linkedTasks || []).filter((lt) => lt.taskId !== taskInput.taskId)
        if (todoId && item.id === todoId) {
          return {
            ...item,
            linkedTasks: [{ ...taskInput, linkedAt: now }, ...prevLinks],
            updatedAt: now
          }
        }
        return prevLinks.length === (item.linkedTasks || []).length
          ? item
          : { ...item, linkedTasks: prevLinks, updatedAt: now }
      })
      applyTodos(next)
      if (opts && opts.closeTaskPicker) {
        state.taskTodoPickerId = null
        state.taskTodoSearch = ''
      }
      if (opts && opts.closeTodoPicker) {
        state.todoLinkPickerId = null
        state.todoLinkSearch = ''
      }
      renderContentOnly()
      showToast(
        !todoId
          ? '已取消任务归属'
          : prevTodo && prevTodo.id !== todoId
            ? `已迁入「${(targetTodo && targetTodo.title || '').slice(0, 14)}」`
            : `已关联到「${(targetTodo && targetTodo.title || '').slice(0, 14)}」`
      )
      return true
    }

    try {
      const res = await window.orca.plugin.request('todo.assignTask', {
        todoId: todoId || null,
        task: taskInput
      })
      if (res && res.ok) {
        if (opts && opts.closeTaskPicker) {
          state.taskTodoPickerId = null
          state.taskTodoSearch = ''
        }
        if (opts && opts.closeTodoPicker) {
          state.todoLinkPickerId = null
          state.todoLinkSearch = ''
        }
        applyTodos(res.todos)
        renderContentOnly()
        const targetLabel = (res.todo && res.todo.title) || (targetTodo && targetTodo.title) || ''
        showToast(
          !todoId
            ? '已取消任务归属'
            : prevTodo && prevTodo.id !== todoId
              ? `已从「${prevTodo.title.slice(0, 10)}」迁入「${targetLabel.slice(0, 12)}」`
              : `已关联到「${targetLabel.slice(0, 16)}」`
        )
        return true
      }
      showToast((res && res.error) || '关联失败，请重试')
      return false
    } catch (err) {
      showToast('关联失败：' + (err && err.message ? err.message : String(err)))
      return false
    }
  }

  async function unlinkTaskAction(todoId, taskId) {
    if (!todoId || !taskId) return
    if (!hasOrcaBridge()) {
      const next = state.todos.map((item) =>
        item.id === todoId
          ? { ...item, linkedTasks: (item.linkedTasks || []).filter((lt) => lt.taskId !== taskId) }
          : item
      )
      applyTodos(next)
      showToast('已解除关联')
      return
    }
    try {
      const res = await window.orca.plugin.request('todo.unlinkTask', { todoId, taskId })
      if (res && res.ok) {
        applyTodos(res.todos)
        showToast('已解除关联')
      } else {
        showToast((res && res.error) || '解除关联失败')
      }
    } catch (err) {
      showToast('解除关联失败：' + (err && err.message ? err.message : String(err)))
    }
  }

  function getLaunchWorkspaces() {
    const trees = state.snapshot && Array.isArray(state.snapshot.groupsAndTrees)
      ? state.snapshot.groupsAndTrees
      : []
    const out = []
    const seen = new Set()
    for (const w of trees) {
      const id = (w.workspaceId || w.id || '').trim()
      if (!id || seen.has(id)) continue
      seen.add(id)
      const label = w.branch ? `${w.name} (${w.branch})` : w.name
      out.push({ id, name: w.name || id, branch: w.branch || '', label })
    }
    return out
  }

  function pickDefaultLaunchWorkspace(todo) {
    const list = getLaunchWorkspaces()
    if (!list.length) return ''
    if (todo && todo.project) {
      const proj = todo.project.toLowerCase()
      const hit = list.find(
        (w) => w.name.toLowerCase().includes(proj) || proj.includes(w.name.toLowerCase())
      )
      if (hit) return hit.id
    }
    return list[0].id
  }

  async function ensureInstalledAgentsLoaded() {
    if (state.installedAgentsLoaded || !hasOrcaBridge()) return
    try {
      const res = await window.orca.plugin.request('agent.installed', {})
      if (res && res.ok && Array.isArray(res.agents)) {
        state.installedAgents = res.agents
        state.installedAgentsLoaded = true
        if (!state.todoLaunchAgent && res.agents.length > 0) {
          const def = res.agents.find((a) => a.default) || res.agents[0]
          state.todoLaunchAgent = def.id
        }
        if (state.todoLaunchId) renderContentOnly()
      }
    } catch {
      // Leave empty so UI displays honest fallback.
    }
  }

  async function launchTaskFromTodoAction(todoId) {
    if (state.todoLaunching) return
    const todo = state.todos.find((t) => t.id === todoId)
    if (!todo) return
    const workspaceId = state.todoLaunchWorkspaceId || pickDefaultLaunchWorkspace(todo)
    const agent = state.todoLaunchAgent || (state.installedAgents[0] && state.installedAgents[0].id) || ''
    if (!workspaceId) {
      showToast('没有可用的项目工作区')
      return
    }
    if (!agent) {
      showToast('请选择要启动的 Agent')
      return
    }
    if (!hasOrcaBridge()) {
      showToast('预览模式不支持实际启动 Agent')
      return
    }
    state.todoLaunching = true
    renderContentOnly()
    try {
      const res = await window.orca.plugin.request('todo.launchTask', {
        todoId,
        workspaceId,
        worktreeId: workspaceId,
        agent,
        prompt: String(state.todoLaunchPrompt || '').trim() || undefined,
        focus: true
      })
      if (res && res.ok) {
        if (Array.isArray(res.todos)) applyTodos(res.todos)
        state.todoLaunchId = null
        state.todoLaunchPrompt = ''
        renderContentOnly()
        if (res.error) {
          showToast(res.error)
        } else {
          showToast('已发起新任务并自动归属到此待办')
        }
      } else {
        showToast((res && res.error) || '发起新任务失败')
      }
    } catch (err) {
      showToast('发起新任务失败：' + (err && err.message ? err.message : String(err)))
    } finally {
      state.todoLaunching = false
      renderContentOnly()
    }
  }

  async function saveTodoDraft(closeAfter) {
    const draft = state.todoDraft
    if (!draft) return
    const title = String(draft.title || '').replace(/\s+/g, ' ').trim()
    if (!title) {
      showToast('待办标题不能为空')
      return
    }
    const project = String(draft.project || '').replace(/\s+/g, ' ').trim().slice(0, 64)
    const ok = await mutateTodoUpdate(
      {
        id: draft.id,
        title,
        priority: draft.priority,
        dueDate: draft.dueDate || null,
        project,
        note: draft.note || ''
      },
      { closeAfter: Boolean(closeAfter), toast: '已保存待办' }
    )
    if (ok && !closeAfter && state.todoDraft && state.todoDraft.id === draft.id) {
      state.todoDraft.customProjectMode = false
      state.todoDraft.project = project
    }
  }

  function getTodoView() {
    const today = formatLocalIsoDate(0)
    const all = state.todos
    const projects = collectTodoProjects()
    const hasInbox = all.some((t) => !t.project)
    if (
      state.todoProjectFilter !== 'all' &&
      state.todoProjectFilter !== TODO_INBOX_KEY &&
      !projects.includes(state.todoProjectFilter)
    ) {
      state.todoProjectFilter = 'all'
    }
    const q = state.searchQuery.trim().toLowerCase()
    const scoped = all.filter((t) => {
      if (state.todoProjectFilter === TODO_INBOX_KEY && t.project) return false
      if (
        state.todoProjectFilter !== 'all' &&
        state.todoProjectFilter !== TODO_INBOX_KEY &&
        t.project !== state.todoProjectFilter
      ) {
        return false
      }
      if (!q) return true
      const subTxt = (t.subtasks || []).map((s) => s.title).join(' ')
      const linkTxt = (t.linkedTasks || []).map((lt) => lt.title).join(' ')
      return `${t.title} ${t.project || '收件箱'} ${t.note || ''} ${subTxt} ${linkTxt}`.toLowerCase().includes(q)
    })
    const openItems = scoped.filter((t) => !t.completed)
    const doneItems = scoped.filter((t) => t.completed)
    const overdueItems = openItems.filter((t) => t.dueDate && t.dueDate < today)
    const todayItems = openItems.filter((t) => t.dueDate === today)
    const highItems = openItems.filter((t) => t.priority === 'high')
    const filtered =
      state.todoFilter === 'today'
        ? todayItems
        : state.todoFilter === 'overdue'
          ? overdueItems
          : state.todoFilter === 'high'
            ? highItems
            : state.todoFilter === 'done'
              ? doneItems
              : openItems
    return {
      all,
      projects,
      hasInbox,
      scoped,
      openItems,
      doneItems,
      overdueItems,
      todayItems,
      highItems,
      filtered,
      hasScope: Boolean(q || state.todoProjectFilter !== 'all')
    }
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
    if (!state.userOverrodeGroupBy && snap.preferences && snap.preferences.defaultTaskGroupBy === 'project') {
      state.taskGroupBy = 'project'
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
    const todoViewActive = tasksActive && snap.mode === 'full' && state.taskGroupBy === 'todo'
    if (taskViewSegEl) {
      taskViewSegEl.hidden = !tasksActive || snap.mode !== 'full'
      taskViewSegEl.querySelectorAll('[data-group-mode]').forEach((btn) => {
        const active = btn.dataset.groupMode === state.taskGroupBy
        btn.classList.toggle('active', active)
        btn.setAttribute('aria-pressed', String(active))
      })
    }
    if (toggleComposerBtnEl) {
      toggleComposerBtnEl.hidden = !tasksActive || snap.mode !== 'full'
    }
    openPanoBtnEl.hidden = false
    toggleSearchBtnEl.classList.toggle('active', state.searchOpen)
    toggleSearchBtnEl.setAttribute('aria-expanded', String(state.searchOpen))
    const filters = [
      tasksActive && !todoViewActive && snap.mode === 'full' && state.projectFilter !== 'all' ? state.projectFilter : '',
      todoViewActive && state.todoProjectFilter !== 'all'
        ? state.todoProjectFilter === TODO_INBOX_KEY
          ? '收件箱'
          : state.todoProjectFilter
        : '',
      state.searchQuery.trim() ? `“${state.searchQuery.trim()}”` : ''
    ].filter(Boolean)
    filterSummaryEl.hidden = state.searchOpen || !filters.length
    filterSummaryEl.innerHTML = filterSummaryEl.hidden ? '' : `
      <span title="${esc(filters.join(' · '))}">筛选 · ${esc(filters.join(' · '))}</span>
      <button type="button" data-clear-scope>清除 ×</button>`

    // Layer 2: Unified Status Count & Filter Strip
    if (tasksActive) {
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
      } else if (todoViewActive) {
        const tv = getTodoView()
        const claimed = buildTaskToTodoMap()
        const unassignedCount = (snap.tasks || []).filter((t) => !claimed.has(t.id) && taskQueue(t) !== 'completed').length
        const todoQueues = [
          { key: 'open', label: '全部待办', count: tv.openItems.length },
          { key: 'unassigned', label: '未归属', count: unassignedCount },
          { key: 'done', label: '已完成', count: tv.doneItems.length }
        ]
        statusStripEl.innerHTML = `<div class="mc-queues mc-todo-queues" role="group" aria-label="待办视图筛选">${todoQueues
          .map(
            (qItem) => `<button type="button" class="mc-queue ${qItem.count ? 'has-items' : ''}" data-todo-filter="${qItem.key}"
              aria-pressed="${state.todoFilter === qItem.key}" aria-label="${qItem.label}，${qItem.count} 项">
              <span class="mc-queue-num">${qItem.count}</span><span>${qItem.label}</span>
            </button>`
          )
          .join('')}</div>`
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
    searchInputEl.placeholder =
      todoViewActive
        ? '搜索待办、子任务、分类、备注…'
        : tasksActive
          ? '搜索任务、分类、回复状态…'
          : '搜索 Bot、对话、分支…'
    if (!state.imeComposing && searchInputEl.value !== state.searchQuery) {
      searchInputEl.value = state.searchQuery
    }
    searchClearEl.style.display = state.searchQuery ? 'inline-block' : 'none'

    if (state.searchOpen && tasksActive && !todoViewActive && snap.mode === 'full') {
      const catMeta = view.categories
      const projects = ['all', ...getOrderedCategories(Array.from(catMeta.keys()))]
      projChipsWrapEl.style.display = 'flex'
      projChipsWrapEl.innerHTML = projects
        .map((p) => {
          const label = p === 'all' ? '全部分类' : catMeta.get(p) || p
          return `<button type="button" class="mc-chip ${state.projectFilter === p ? 'active' : ''}" aria-pressed="${state.projectFilter === p}" data-proj-filter="${esc(p)}">${esc(label)}</button>`
        })
        .join('')
    } else if (state.searchOpen && todoViewActive) {
      projChipsWrapEl.style.display = 'none'
    } else {
      projChipsWrapEl.style.display = 'none'
    }

    syncComposerMetaUI()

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
  function renderTaskRow(task, opts) {
    const isChat = task.sourceType === 'chat'
    const isProject = isProjectChatTask(task)

    const catKind = task.categoryKind || 'project'
    const catLabel = task.categoryLabel || task.project || '独立提问'
    const categoryName = catKind === 'project' && catLabel === `项目 · ${task.project}` ? task.project : catLabel
    const categoryHtml = opts?.groupLabel === catLabel ? '' : `
      <span class="mc-category kind-${esc(catKind)}" title="${esc(catLabel)}">${renderCategoryIcon(catKind)}<span>${esc(categoryName)}</span></span>`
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

    const linkedTodo = buildTaskToTodoMap().get(task.id) || null
    const todoLinkBtnHtml = `<button type="button" class="mc-icon-action-btn ${linkedTodo ? 'is-linked' : ''}" data-stop-prop="1" data-task-todo-picker="${esc(task.id)}" title="${linkedTodo ? '更改或取消归属待办' : '归属到待办'}" aria-label="${linkedTodo ? '更改或取消归属待办' : '归属到待办'}"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.7 9.3a3 3 0 0 0 4.2 0l2.1-2.1a3 3 0 0 0-4.2-4.2L7.7 4.1"/><path d="M9.3 6.7a3 3 0 0 0-4.2 0L3 8.8A3 3 0 0 0 7.2 13l1.1-1.1"/></svg></button>`
    const todoPillHtml = linkedTodo && !(opts && opts.hideTodoPill)
      ? `<button type="button" class="mc-task-todo-pill" data-stop-prop="1" data-jump-todo="${esc(linkedTodo.id)}" title="归属待办：${esc(linkedTodo.title)}（点击前往待办）"><span class="mc-task-todo-dot" aria-hidden="true"></span><span>${esc(linkedTodo.title.slice(0, 12))}${linkedTodo.title.length > 12 ? '…' : ''}</span></button>`
      : ''

    const rightActionsHtml = todoPillHtml + todoLinkBtnHtml + renameBtnHtml + endBtnHtml

    let taskTodoPickerHtml = ''
    if (state.taskTodoPickerId === task.id) {
      const tq = String(state.taskTodoSearch || '').trim().toLowerCase()
      const candidateTodos = state.todos.filter((t) => {
        if (t.completed && (!linkedTodo || linkedTodo.id !== t.id)) return false
        if (!tq) return true
        return `${t.title} ${t.project || ''}`.toLowerCase().includes(tq)
      })
      const pickerRowsHtml = candidateTodos.length
        ? candidateTodos
            .map((t) => {
              const isCurr = Boolean(linkedTodo && linkedTodo.id === t.id)
              return `
                <button type="button" class="mc-picker-row ${isCurr ? 'is-selected' : ''}" data-stop-prop="1" data-assign-task-to-todo="${esc(t.id)}" data-assign-task-id="${esc(task.id)}">
                  <span class="mc-picker-check" aria-hidden="true">${isCurr ? '✓' : ''}</span>
                  <span class="mc-picker-title">${esc(t.title)}</span>
                  ${t.project ? `<span class="mc-picker-meta">${esc(t.project)}</span>` : ''}
                </button>
              `
            })
            .join('')
        : `<div class="mc-picker-empty">${state.todos.filter((t) => !t.completed).length ? '没有匹配的待办' : '暂无进行中的待办'}</div>`

      taskTodoPickerHtml = `
        <div class="mc-inline-picker" data-stop-prop="1" data-task-picker-box="${esc(task.id)}">
          <div class="mc-picker-head">
            <span>归属到待办</span>
            <button type="button" class="mc-picker-close" data-stop-prop="1" data-close-task-picker="1" aria-label="关闭">×</button>
          </div>
          ${state.todos.length > 5 ? `<input type="text" class="mc-picker-search" data-stop-prop="1" data-task-todo-search="1" placeholder="筛选已有待办…" value="${esc(state.taskTodoSearch)}" />` : ''}
          <div class="mc-picker-list">${pickerRowsHtml}</div>
          <div class="mc-picker-create-row">
            <input type="text" class="mc-picker-create-input" data-stop-prop="1" data-picker-new-todo="${esc(task.id)}" maxlength="160" placeholder="新建待办并归属此任务…" value="${esc(state.pickerNewTodoTitle)}" />
            <button type="button" class="mc-btn-sm primary" data-stop-prop="1" data-create-todo-for-task="${esc(task.id)}">创建</button>
          </div>
          <div class="mc-picker-foot">
            ${linkedTodo ? `<button type="button" class="mc-btn-sm danger" data-stop-prop="1" data-unassign-task-id="${esc(task.id)}">取消归属</button>` : `<span class="mc-meta-tiny">回车可快速新建并归属</span>`}
            <button type="button" class="mc-btn-sm" data-stop-prop="1" data-close-task-picker="1">收起</button>
          </div>
        </div>
      `
    }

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

    const isDraggable = isTodoViewActive()
    return `
      <article class="mc-task-row st-${esc(task.status)} rs-${esc(replyState)} ${isCurrentOpen ? 'is-current-open' : ''} ${isDraggable ? 'is-draggable' : ''}" data-task-id="${esc(task.id)}"${isDraggable ? ' draggable="true"' : ''}>
        <div class="mc-task-main" ${openAttr} title="${esc(openTitle)}">
          <div class="mc-task-heading">
            <button type="button" class="mc-task-title" title="${esc(task.title)}" aria-label="${esc(openTitle + '，' + task.title)}">${esc(task.title)}</button>
            ${replyBadgeHtml}
          </div>
          ${renameBarHtml}
          <div class="mc-task-eyebrow">
            <div class="mc-task-eyebrow-left">
              ${categoryHtml}
              <span class="mc-scope-sub" title="${esc(scopeSub)}">${esc(scopeSub)}</span>
              <span class="mc-src-tag ${task.layer === 'L1' ? 'l1' : 'l2'}">${esc(task.layer)}</span>
            </div>
            <span class="mc-task-time" title="最后更新时间">${esc(task.updated)}</span>
          </div>
          ${cardFlowHtml ? `<div class="mc-card-flow">${cardFlowHtml}</div>` : ''}
          <div class="mc-task-status-line">
            <span class="mc-activity-inline ${nextAction ? 'is-action' : ''}" title="${esc(activityDisplayText)}">${esc(activity)}${nextAction ? ' ↗' : ''}</span>
            ${rightActionsHtml ? `<div class="mc-status-line-right">${rightActionsHtml}</div>` : ''}
          </div>
          ${taskTodoPickerHtml}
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

  // ===== TODO GROUPS (Minimal: Name + Child Tasks) =====
  const sectionChevron = '<svg class="mc-sec-chev" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>'

  function renderTodoCard(todo) {
    const isExpanded = state.todoExpandedId === todo.id
    const linkedTasks = Array.isArray(todo.linkedTasks) ? todo.linkedTasks : []
    const liveTaskMap = buildLiveTaskMap()
    const doneLinkedCount = linkedTasks.filter((lt) => {
      const live = liveTaskMap.get(lt.taskId)
      return live && live.replyState === 'completed'
    }).length
    const statusParts = [
      { key: 'needs_human', label: '待处理' },
      { key: 'replied_unread', label: '新回复' },
      { key: 'ai_working', label: '执行中' }
    ]
      .map((s) => {
        const cnt = linkedTasks.filter((lt) => {
          const live = liveTaskMap.get(lt.taskId)
          return live && live.replyState === s.key
        }).length
        return cnt ? `${cnt} ${s.label}` : ''
      })
      .filter(Boolean)
    const countLabel = doneLinkedCount ? `${doneLinkedCount}/${linkedTasks.length}` : String(linkedTasks.length)
    const countHint = `共 ${linkedTasks.length} 项任务，已完成 ${doneLinkedCount} 项`
    const summaryText = statusParts.join(' · ')
    const draft = isExpanded && state.todoDraft && state.todoDraft.id === todo.id ? state.todoDraft : null
    const sectionKey = `todo-sec:${todo.id}`
    const isCollapsed = !isExpanded && state.collapsedSections.has(sectionKey)

    const checkIcon = todo.completed
      ? `<svg width="9" height="9" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.2 6.3L4.8 8.9L9.8 3.4"/></svg>`
      : ''

    const renderOfflineLinkedRow = (lt) => `
      <article class="mc-task-row rs-replied is-draggable" data-task-id="${esc(lt.taskId)}" draggable="true">
        <div class="mc-task-main" data-stop-prop="1" data-todo-open-task="${esc(todo.id)}" data-task-id="${esc(lt.taskId)}" title="点击直达：${esc(lt.title)}">
          <div class="mc-task-heading">
            <button type="button" class="mc-task-title" title="${esc(lt.title)}">${esc(lt.title)}</button>
            <button type="button" class="mc-todo-sub-del" data-stop-prop="1" data-todo-unlink-task="${esc(todo.id)}" data-task-id="${esc(lt.taskId)}" title="移出此待办" aria-label="移出此待办">×</button>
          </div>
          <div class="mc-task-eyebrow-left">
            <span class="mc-category kind-general">历史对话</span>
            <span class="mc-scope-sub">${esc(lt.project || lt.owner || '')}</span>
          </div>
          <div class="mc-task-status-line">
            <span class="mc-activity-inline">已不在当前活跃列表 · 可尝试直达 ↗</span>
          </div>
        </div>
      </article>
    `

    const childCardsHtml =
      linkedTasks.length > 0
        ? `<div class="mc-card-list">
            ${linkedTasks
              .map((lt) => {
                const live = liveTaskMap.get(lt.taskId)
                return live ? renderTaskRow(live, { hideTodoPill: true }) : renderOfflineLinkedRow(lt)
              })
              .join('')}
          </div>`
        : ''

    let drawerHtml = ''
    if (isExpanded && draft) {
      const linkedListHtml = linkedTasks
        .map((lt) => {
          const live = liveTaskMap.get(lt.taskId)
          const st = linkedTaskStatusMeta(live)
          const label = (live && live.title) || lt.title
          return `
            <div class="mc-todo-linked-item">
              <span class="mc-todo-linked-st st-${esc(st.cls)}">${esc(st.label)}</span>
              <button type="button" class="mc-todo-linked-open" data-todo-open-task="${esc(todo.id)}" data-task-id="${esc(lt.taskId)}" title="点击打开对应任务/对话：${esc(label)}">${esc(label)} ↗</button>
              <button type="button" class="mc-todo-sub-del" data-todo-unlink-task="${esc(todo.id)}" data-task-id="${esc(lt.taskId)}" aria-label="解除关联">×</button>
            </div>
          `
        })
        .join('')

      let todoLinkPickerHtml = ''
      if (state.todoLinkPickerId === todo.id) {
        const allSnapTasks = state.snapshot && Array.isArray(state.snapshot.tasks) ? state.snapshot.tasks : []
        const taskOwnerMap = buildTaskToTodoMap()
        const linkedIds = new Set(linkedTasks.map((lt) => lt.taskId))
        const lq = String(state.todoLinkSearch || '').trim().toLowerCase()
        const candidates = allSnapTasks.filter((t) => {
          if (linkedIds.has(t.id)) return false
          if (!lq) return true
          return `${t.title} ${t.project || ''} ${t.owner || ''}`.toLowerCase().includes(lq)
        })
        const rows = candidates.length
          ? candidates
              .slice(0, 20)
              .map((t) => {
                const otherTodo = taskOwnerMap.get(t.id)
                const st = linkedTaskStatusMeta(t)
                return `
                  <button type="button" class="mc-picker-row" data-todo-link-pick="${esc(todo.id)}" data-task-id="${esc(t.id)}">
                    <span class="mc-todo-linked-st st-${esc(st.cls)}">${esc(st.label)}</span>
                    <span class="mc-picker-title">${esc(t.title)}</span>
                    ${otherTodo ? `<span class="mc-picker-meta">原属:${esc(otherTodo.title.slice(0, 8))}</span>` : t.project ? `<span class="mc-picker-meta">${esc(t.project)}</span>` : ''}
                  </button>
                `
              })
              .join('')
          : `<div class="mc-picker-empty">${allSnapTasks.length ? '没有更多可关联的任务' : '暂无可用任务，请先刷新'}</div>`
        todoLinkPickerHtml = `
          <div class="mc-inline-picker is-embedded">
            <input type="text" class="mc-picker-search" data-todo-link-search="1" placeholder="搜索要关联的任务…" value="${esc(state.todoLinkSearch)}" />
            <div class="mc-picker-list">${rows}</div>
          </div>
        `
      }

      let todoLaunchHtml = ''
      if (state.todoLaunchId === todo.id) {
        const wsOptions = getLaunchWorkspaces()
        const selWs = state.todoLaunchWorkspaceId || pickDefaultLaunchWorkspace(todo)
        const agentOptions = state.installedAgents || []
        const selAgent =
          state.todoLaunchAgent ||
          ((agentOptions.find((a) => a.default) || agentOptions[0])?.id || '')
        const wsSelectHtml = wsOptions.length
          ? `<select class="mc-todo-select is-full" data-todo-launch-ws="1" data-selected="${esc(selWs)}" aria-label="目标项目工作区">
              ${wsOptions.map((w) => `<option value="${esc(w.id)}">${esc(w.label)}</option>`).join('')}
            </select>`
          : `<div class="mc-picker-empty">暂无可选项目工作区，请先刷新</div>`
        const agentSelectHtml = agentOptions.length
          ? `<select class="mc-todo-select is-full" data-todo-launch-agent="1" data-selected="${esc(selAgent)}" aria-label="选择 Agent">
              ${agentOptions.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}${a.default ? '（默认）' : ''}</option>`).join('')}
            </select>`
          : `<div class="mc-picker-empty">${state.installedAgentsLoaded ? '未检测到已安装 Agent' : '正在读取 Agent 列表…'}</div>`
        todoLaunchHtml = `
          <div class="mc-inline-launcher">
            <div class="mc-launcher-grid">
              ${wsSelectHtml}
              ${agentSelectHtml}
            </div>
            <textarea class="mc-todo-note-input mc-launcher-prompt" data-todo-launch-prompt="1" maxlength="2000" placeholder="任务指令（留空默认带上此待办标题与备注）">${esc(state.todoLaunchPrompt)}</textarea>
            <div class="mc-launcher-foot">
              <button type="button" class="mc-btn-sm" data-todo-launch-cancel="1" ${state.todoLaunching ? 'disabled' : ''}>取消</button>
              <button type="button" class="mc-btn-sm primary" data-todo-launch-submit="${esc(todo.id)}" ${state.todoLaunching || !wsOptions.length || !agentOptions.length ? 'disabled' : ''}>${state.todoLaunching ? '发起中…' : '发起并关联'}</button>
            </div>
          </div>
        `
      }

      drawerHtml = `
        <div class="mc-todo-drawer" data-todo-drawer="${esc(todo.id)}">
          <div class="mc-todo-field">
            <span class="mc-todo-field-label">待办名称</span>
            <input type="text" class="mc-todo-title-edit" data-todo-draft-title="${esc(todo.id)}" maxlength="160" value="${esc(draft.title)}" />
          </div>
          <div class="mc-todo-field">
            <span class="mc-todo-field-label">归属子任务（${linkedTasks.length}）</span>
            ${linkedListHtml ? `<div class="mc-todo-linked-list">${linkedListHtml}</div>` : ''}
            <div class="mc-todo-link-actions">
              <button type="button" class="mc-btn-sm ${state.todoLinkPickerId === todo.id ? 'active' : ''}" data-todo-toggle-link-picker="${esc(todo.id)}">+ 关联已有对话</button>
              <button type="button" class="mc-btn-sm ${state.todoLaunchId === todo.id ? 'active' : ''}" data-todo-toggle-launch="${esc(todo.id)}">+ 发起新任务</button>
            </div>
            ${todoLinkPickerHtml}
            ${todoLaunchHtml}
          </div>
          <div class="mc-todo-drawer-foot">
            <button type="button" class="mc-btn-sm danger" data-todo-delete="${esc(todo.id)}">删除</button>
            <div style="display:flex;gap:5px;">
              <button type="button" class="mc-btn-sm" data-todo-close="1">收起</button>
              <button type="button" class="mc-btn-sm primary" data-todo-save="1">保存</button>
            </div>
          </div>
        </div>
      `
    }

    const emptyChildHint =
      !isCollapsed && !isExpanded && linkedTasks.length === 0 && !todo.completed
        ? `<div class="mc-todo-empty-line">拖入任务，或点 ＋ 添加</div>`
        : ''

    return `
      <section class="mc-task-section mc-todo-sec ${todo.completed ? 'is-completed' : ''} ${isExpanded ? 'is-expanded' : ''}" data-todo-id="${esc(todo.id)}"${todo.completed ? '' : ` data-drop-todo="${esc(todo.id)}"`}>
        <div class="mc-section-label mc-todo-sec-head">
          <button type="button" class="mc-todo-check ${todo.completed ? 'is-done' : ''}" data-stop-prop="1" data-todo-toggle-done="${esc(todo.id)}" aria-label="${todo.completed ? '恢复为待办' : '标记为已完成'}">${checkIcon}</button>
          <div class="mc-sec-body">
            <button type="button" class="mc-todo-fold" data-section="${esc(sectionKey)}" aria-expanded="${!isCollapsed}" title="${esc(todo.title)}">
              <span class="mc-sec-title">${esc(todo.title)}</span>
              <span class="mc-sec-count" title="${esc(countHint)}" aria-label="${esc(countHint)}">${esc(countLabel)}</span>
            </button>
            <div class="mc-todo-tools">
              ${summaryText ? `<span class="mc-sec-hint" title="${esc(summaryText)}">${esc(summaryText)}</span>` : ''}
              <span class="mc-todo-sec-actions" data-stop-prop="1">
                <button type="button" class="mc-icon-action-btn" data-stop-prop="1" data-todo-quick-add-task="${esc(todo.id)}" title="关联已有对话或发起新任务" aria-label="添加子任务">
                  <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M8 3.2v9.6M3.2 8h9.6"/></svg>
                </button>
                <button type="button" class="mc-icon-action-btn" data-stop-prop="1" data-todo-edit="${esc(todo.id)}" title="${isExpanded ? '收起' : '改名或管理子任务'}" aria-label="编辑待办名称">
                  <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.5 2.5a1.6 1.6 0 0 1 2.2 2.2L5.6 12.8 2.5 13.5l.7-3.1 8.3-7.9Z"/></svg>
                </button>
                <button type="button" class="mc-icon-action-btn is-danger" data-stop-prop="1" data-todo-delete="${esc(todo.id)}" title="删除待办（可撤销）" aria-label="删除待办">
                  <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.8 4.2h10.4M6 4.2V2.8h4v1.4M4.3 4.2l.6 9h6.2l.6-9"/></svg>
                </button>
                <span class="mc-drop-hint" aria-hidden="true">松开放入</span>
              </span>
            </div>
          </div>
          ${sectionChevron}
        </div>
        ${drawerHtml ? `<div class="mc-todo-sec-drawer">${drawerHtml}</div>` : ''}
        ${isCollapsed ? '' : childCardsHtml}
        ${emptyChildHint}
      </section>
    `
  }

  // The title, count and disclosure stay in the same place in all three views.
  function renderSectionHeading(key, title, count, hint, collapsed, categoryKind) {
    const unassigned = key === 'todo:unassigned'
    const icon = unassigned
      ? '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 9 4 3.5h8L14.5 9v4h-13zM1.5 9h4l1 1.5h3l1-1.5h4"/></svg>'
      : categoryKind ? renderCategoryIcon(categoryKind) : ''
    const label = `
      <span class="mc-sec-icon" aria-hidden="true">${icon}</span>
      <span class="mc-sec-body">
        <span class="mc-sec-name">
          <span class="mc-sec-title" title="${esc(title)}">${esc(title)}</span>
          <span class="mc-sec-count">${count}</span>
        </span>
        ${hint ? `<span class="mc-sec-hint" title="${esc(hint)}">${esc(hint)}</span>` : ''}
        ${unassigned ? '<span class="mc-drop-hint" aria-hidden="true">松开移回未归属</span>' : ''}
      </span>`
    if (collapsed === null) return `<div class="mc-section-label">${label}</div>`
    return `<button type="button" class="mc-section-label" data-section="${esc(key)}" aria-expanded="${!collapsed}">
      ${label}${sectionChevron}
    </button>`
  }

  function renderTodoSection(key, title, rows, hint, forceOpen) {
    if (!rows.length) return ''
    const collapsed = !forceOpen && state.collapsedSections.has(key)
    const heading = renderSectionHeading(key, title, rows.length, hint, forceOpen ? null : collapsed)
    return `<section class="mc-task-section mc-todo-collection" data-group="${esc(key)}">
      ${heading}
      ${collapsed ? '' : rows.map(renderTodoCard).join('')}
    </section>`
  }

  // ===== TAB 1: TASKS (Unified: Status / Todo / Project views) =====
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
    const byProject = key.startsWith('project:')
    const heading = renderSectionHeading(key, title, rows.length, hint, focused ? null : collapsed,
      byProject ? rows[0].categoryKind || 'project' : null)
    const hiddenReplyCount = rows.length - visibleRows.length
    const more = preview && (state.expandedReplies || hiddenReplyCount > 0)
      ? `<button type="button" class="mc-more" data-more-replies aria-expanded="${state.expandedReplies}">
          ${state.expandedReplies ? '仅显示最近 3 项' : `再显示 ${hiddenReplyCount} 项已回复`}
        </button>`
      : ''
    return `<section class="mc-task-section${key === 'todo:unassigned' ? ' mc-unassigned-sec' : ''}" data-group="${esc(key)}"${key === 'todo:unassigned' ? ' data-drop-unassigned="1"' : ''}>
      ${heading}
      ${collapsed ? '' : `<div class="mc-card-list">${visibleRows.map((r) => renderTaskRow(r, byProject ? { groupLabel: title } : null)).join('')}${more}</div>`}
    </section>`
  }

  function renderTodoGroupedTasksTab(snap, view) {
    const tv = getTodoView()
    const claimed = buildTaskToTodoMap()
    const allTasks = snap.tasks || []
    const q = state.searchQuery.trim().toLowerCase()
    const unassignedActive = allTasks.filter((t) => {
      if (claimed.has(t.id)) return false
      if (taskQueue(t) === 'completed') return false
      if (!q) return true
      return `${t.title} ${t.project || ''} ${t.owner || ''} ${t.categoryLabel || ''}`.toLowerCase().includes(q)
    })

    if (state.todoFilter === 'unassigned') {
      if (!unassignedActive.length) {
        return `<div class="mc-todo-empty-hint"><strong style="font-size:12.5px;">所有活跃任务都已归属待办</strong><button type="button" class="mc-btn-sm" id="resetTodoFiltersBtn">回到待办视图</button></div>`
      }
      return renderTaskSection('todo:unassigned', '未归属任务', unassignedActive, '点链条图标归属到待办', view)
    }

    if (state.todoFilter === 'done') {
      if (!tv.doneItems.length) {
        return `<div class="mc-todo-empty-hint"><strong style="font-size:12.5px;">暂无已完成待办</strong><button type="button" class="mc-btn-sm" id="resetTodoFiltersBtn">回到待办视图</button></div>`
      }
      return renderTodoSection('todo:done', '已完成待办', tv.doneItems, '点击圆圈可恢复', true)
    }

    if (state.todoFilter !== 'open') {
      const titles = {
        today: ['今天', '今日到期'],
        overdue: ['已逾期', '请优先处理'],
        high: ['高优先级', '重要待办']
      }
      const [tTitle, tHint] = titles[state.todoFilter] || ['待办', '']
      if (!tv.filtered.length) {
        return `<div class="mc-todo-empty-hint"><strong style="font-size:12.5px;">当前筛选下暂无待办</strong><button type="button" class="mc-btn-sm" id="resetTodoFiltersBtn">回到待办视图</button></div>`
      }
      return renderTodoSection(`todo:${state.todoFilter}`, tTitle, tv.filtered, tHint, true)
    }

    let html = ''
    if (tv.openItems.length > 0) {
      html += tv.openItems.map((t) => renderTodoCard(t)).join('')
    } else if (!tv.hasScope) {
      html += `
        <div class="mc-todo-empty-hint is-compact">
          <strong style="font-size:12px;">还没有待办分类</strong>
          <span style="font-size:11px;color:var(--mc-text-3);">在上方输入名称回车即可创建，再把下方对话放进来。</span>
        </div>
      `
    }

    if (unassignedActive.length > 0) {
      html += renderTaskSection('todo:unassigned', '未归属', unassignedActive, tv.openItems.length ? '可拖入上方待办' : '', view)
    } else if (tv.openItems.length > 0) {
      html += `<section class="mc-task-section mc-unassigned-sec is-empty-drop" data-group="todo:unassigned" data-drop-unassigned="1">
        ${renderSectionHeading('todo:unassigned', '未归属', 0, '', null)}
      </section>`
    }

    if (tv.doneItems.length > 0) {
      html += renderTodoSection('todo:done', '已完成待办', tv.doneItems, '点击圆圈可恢复', false)
    }

    if (!html) {
      html = `<div class="mc-todo-empty-hint"><strong style="font-size:12.5px;">当前筛选下暂无待办或未归属任务</strong><button type="button" class="mc-btn-sm" id="resetTodoFiltersBtn">恢复全部</button></div>`
    }
    return html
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

    if (state.taskGroupBy === 'todo') {
      return renderTodoGroupedTasksTab(snap, view)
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
    sbContentEl.innerHTML =
      state.activeTab === 'tasks' ? renderTasksTab(snap, view || getTaskView(snap)) : renderWorkspacesTab(snap)
    sbContentEl.querySelectorAll('select[data-selected]').forEach((sel) => {
      sel.value = sel.dataset.selected || ''
    })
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
      return
    }
    const todoF = e.target.closest('[data-todo-filter]')
    if (todoF) {
      state.todoFilter = todoF.dataset.todoFilter
      refreshSelection()
    }
  })

  if (taskViewSegEl) {
    taskViewSegEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-group-mode]')
      if (!btn) return
      const mode = btn.dataset.groupMode
      if (mode !== 'status' && mode !== 'todo' && mode !== 'project') return
      state.userOverrodeGroupBy = true
      state.taskGroupBy = mode
      state.taskTodoPickerId = null
      state.taskTodoSearch = ''
      state.pickerNewTodoTitle = ''
      refreshSelection()
    })
  }

  if (toggleComposerBtnEl) {
    toggleComposerBtnEl.addEventListener('click', () => {
      if (state.taskGroupBy === 'todo') {
        if (todoAddInputEl) todoAddInputEl.focus()
        return
      }
      state.todoComposerOpen = !state.todoComposerOpen
      syncComposerMetaUI()
      if (state.todoComposerOpen && todoAddInputEl) {
        todoAddInputEl.focus()
      }
    })
  }

  filterSummaryEl.addEventListener('click', (e) => {
    if (!e.target.closest('[data-clear-scope]')) return
    state.searchQuery = ''
    if (isTodoViewActive()) state.todoProjectFilter = 'all'
    else if (state.activeTab === 'tasks') state.projectFilter = 'all'
    refreshSelection()
  })

  projChipsWrapEl.addEventListener('click', (e) => {
    const pf = e.target.closest('[data-proj-filter]')
    if (pf) {
      state.projectFilter = pf.dataset.projFilter
      refreshSelection()
      return
    }
    const tpf = e.target.closest('[data-todo-proj-filter]')
    if (tpf) {
      state.todoProjectFilter = tpf.dataset.todoProjFilter
      refreshSelection()
    }
  })

  // ===== TODO COMPOSER EVENTS (IME-safe, title only) =====
  todoAddBtnEl.addEventListener('click', () => {
    void createTodoFromComposer()
  })
  todoAddInputEl.addEventListener('compositionstart', () => {
    state.todoComposeComposing = true
  })
  todoAddInputEl.addEventListener('compositionend', () => {
    state.todoComposeComposing = false
  })
  todoAddInputEl.addEventListener('keydown', (e) => {
    if (state.todoComposeComposing || e.isComposing) return
    if (e.key === 'Enter') {
      e.preventDefault()
      void createTodoFromComposer()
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
    if (Date.now() - state.lastDragEndAt < 180) {
      e.stopPropagation()
      return true
    }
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

    const jumpTodo = e.target.closest('[data-jump-todo]')
    if (jumpTodo) {
      e.stopPropagation()
      jumpToTodoFromTask(jumpTodo.dataset.jumpTodo)
      return true
    }

    const taskPickerToggle = e.target.closest('[data-task-todo-picker]')
    if (taskPickerToggle) {
      e.stopPropagation()
      const tid = taskPickerToggle.dataset.taskTodoPicker
      if (state.taskTodoPickerId === tid) {
        state.taskTodoPickerId = null
        state.taskTodoSearch = ''
        state.pickerNewTodoTitle = ''
      } else {
        state.taskTodoPickerId = tid
        state.taskTodoSearch = ''
        state.pickerNewTodoTitle = ''
      }
      renderContentOnly()
      const focusTarget =
        sbContentEl.querySelector('[data-task-todo-search]') ||
        sbContentEl.querySelector('[data-picker-new-todo]')
      focusTarget?.focus()
      return true
    }

    if (e.target.closest('[data-close-task-picker]')) {
      e.stopPropagation()
      state.taskTodoPickerId = null
      state.taskTodoSearch = ''
      state.pickerNewTodoTitle = ''
      renderContentOnly()
      return true
    }

    const createForTaskBtn = e.target.closest('[data-create-todo-for-task]')
    if (createForTaskBtn) {
      e.stopPropagation()
      const taskId = createForTaskBtn.dataset.createTodoForTask
      const task = buildLiveTaskMap().get(taskId)
      const inputEl = sbContentEl.querySelector(`[data-picker-new-todo="${taskId}"]`)
      const val = inputEl ? inputEl.value : state.pickerNewTodoTitle
      if (task) void createTodoAndAssignTask(val, task)
      return true
    }

    const assignBtn = e.target.closest('[data-assign-task-to-todo]')
    if (assignBtn) {
      e.stopPropagation()
      const todoId = assignBtn.dataset.assignTaskToTodo
      const taskId = assignBtn.dataset.assignTaskId
      const task = buildLiveTaskMap().get(taskId)
      if (task) void assignTaskToTodoAction(todoId, task, { closeTaskPicker: true })
      return true
    }

    const unassignBtn = e.target.closest('[data-unassign-task-id]')
    if (unassignBtn) {
      e.stopPropagation()
      const taskId = unassignBtn.dataset.unassignTaskId
      const task = buildLiveTaskMap().get(taskId) || { taskId, title: taskId }
      void assignTaskToTodoAction(null, task, { closeTaskPicker: true })
      return true
    }

    if (e.target.closest('[data-task-picker-box]')) {
      e.stopPropagation()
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
    if (input) {
      state.editingProjectTitle = input.value
      return
    }
    const titleEdit = e.target.closest('[data-todo-draft-title]')
    if (titleEdit && state.todoDraft) {
      state.todoDraft.title = titleEdit.value
      return
    }
    const noteEdit = e.target.closest('[data-todo-draft-note]')
    if (noteEdit && state.todoDraft) {
      state.todoDraft.note = noteEdit.value
      return
    }
    const customProj = e.target.closest('[data-draft-project-custom]')
    if (customProj && state.todoDraft) {
      state.todoDraft.project = customProj.value
      return
    }
    const subInput = e.target.closest('[data-todo-sub-input]')
    if (subInput) {
      state.todoSubtaskInput = subInput.value
      return
    }
    const taskTodoSearch = e.target.closest('[data-task-todo-search]')
    if (taskTodoSearch) {
      state.taskTodoSearch = taskTodoSearch.value
      renderContentOnly()
      const next = sbContentEl.querySelector('[data-task-todo-search]')
      if (next) {
        next.focus()
        next.setSelectionRange(next.value.length, next.value.length)
      }
      return
    }
    const pickerNewTodo = e.target.closest('[data-picker-new-todo]')
    if (pickerNewTodo) {
      state.pickerNewTodoTitle = pickerNewTodo.value
      return
    }
    const todoLinkSearch = e.target.closest('[data-todo-link-search]')
    if (todoLinkSearch) {
      state.todoLinkSearch = todoLinkSearch.value
      renderContentOnly()
      const next = sbContentEl.querySelector('[data-todo-link-search]')
      if (next) {
        next.focus()
        next.setSelectionRange(next.value.length, next.value.length)
      }
      return
    }
    const launchPrompt = e.target.closest('[data-todo-launch-prompt]')
    if (launchPrompt) {
      state.todoLaunchPrompt = launchPrompt.value
    }
  })

  sbContentEl.addEventListener('change', (e) => {
    const launchWs = e.target.closest('[data-todo-launch-ws]')
    if (launchWs) {
      state.todoLaunchWorkspaceId = launchWs.value || ''
      return
    }
    const launchAgent = e.target.closest('[data-todo-launch-agent]')
    if (launchAgent) {
      state.todoLaunchAgent = launchAgent.value || ''
      return
    }
    if (!state.todoDraft) return
    const dateInput = e.target.closest('[data-draft-date-input]')
    if (dateInput) {
      state.todoDraft.dueDate = dateInput.value || ''
      renderContentOnly()
      return
    }
    const projSel = e.target.closest('[data-draft-project-select]')
    if (projSel) {
      if (projSel.value === TODO_NEW_PROJECT_VALUE) {
        state.todoDraft.customProjectMode = true
        state.todoDraft.project = ''
        renderContentOnly()
        sbContentEl.querySelector('[data-draft-project-custom]')?.focus()
      } else {
        state.todoDraft.customProjectMode = false
        state.todoDraft.project = projSel.value || ''
        renderContentOnly()
      }
    }
  })

  async function addSubtaskFromDraft(todoId) {
    const title = String(state.todoSubtaskInput || '').replace(/\s+/g, ' ').trim()
    if (!title) return
    const todo = state.todos.find((t) => t.id === todoId)
    if (!todo) return
    const nextSubs = (todo.subtasks || []).concat({
      id: makeLocalId('sub'),
      title: title.slice(0, 160),
      done: false
    })
    state.todoSubtaskInput = ''
    await mutateTodoUpdate({ id: todoId, subtasks: nextSubs })
    sbContentEl.querySelector(`[data-todo-sub-input="${todoId}"]`)?.focus()
  }

  sbContentEl.addEventListener('keydown', (e) => {
    const input = e.target.closest('[data-rename-input]')
    if (input) {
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
      return
    }
    const subInput = e.target.closest('[data-todo-sub-input]')
    if (subInput && !e.isComposing && e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      void addSubtaskFromDraft(subInput.dataset.todoSubInput)
      return
    }
    const titleEdit = e.target.closest('[data-todo-draft-title]')
    if (titleEdit && !e.isComposing) {
      if (e.key === 'Enter') {
        e.preventDefault()
        void saveTodoDraft(false)
      } else if (e.key === 'Escape') {
        e.preventDefault()
        closeTodoDrawer()
      }
      return
    }
    if (e.target.closest('[data-picker-new-todo]')) {
      if (e.isComposing) return
      if (e.key === 'Enter') {
        e.preventDefault()
        e.stopPropagation()
        const taskId = e.target.dataset.pickerNewTodo
        const task = buildLiveTaskMap().get(taskId)
        if (task) void createTodoAndAssignTask(e.target.value, task)
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        state.taskTodoPickerId = null
        state.taskTodoSearch = ''
        state.pickerNewTodoTitle = ''
        renderContentOnly()
      }
      return
    }
    if (e.target.closest('[data-task-todo-search]') && e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      state.taskTodoPickerId = null
      state.taskTodoSearch = ''
      state.pickerNewTodoTitle = ''
      renderContentOnly()
    }
  })

  // ===== DRAG & DROP: Task -> Todo group / Unassigned =====
  function findLinkedTaskById(taskId) {
    const live = buildLiveTaskMap().get(taskId)
    if (live) return live
    for (const todo of state.todos || []) {
      const hit = (todo.linkedTasks || []).find((lt) => lt.taskId === taskId)
      if (hit) return hit
    }
    return null
  }

  function clearDragVisuals() {
    sbContentEl.classList.remove('is-drag-active')
    sbContentEl.querySelectorAll('.is-dragging, .is-drop-target').forEach((el) => {
      el.classList.remove('is-dragging', 'is-drop-target')
    })
  }

  sbContentEl.addEventListener('dragstart', (e) => {
    if (!isTodoViewActive()) return
    if (e.target.closest('input, textarea, select, [data-task-picker-box], [data-rename-bar]')) {
      e.preventDefault()
      return
    }
    const card = e.target.closest('.mc-task-row[data-task-id][draggable="true"]')
    if (!card) return
    const taskId = card.dataset.taskId
    if (!taskId) return
    state.draggingTaskId = taskId
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move'
      try {
        e.dataTransfer.setData('text/plain', taskId)
      } catch {
        // Ignore browser restriction in preview iframes
      }
    }
    card.classList.add('is-dragging')
    sbContentEl.classList.add('is-drag-active')
  })

  sbContentEl.addEventListener('dragend', () => {
    state.draggingTaskId = null
    state.lastDragEndAt = Date.now()
    clearDragVisuals()
  })

  sbContentEl.addEventListener('dragover', (e) => {
    if (!state.draggingTaskId) return
    const zone = e.target.closest('[data-drop-todo], [data-drop-unassigned]')
    if (!zone) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
    if (!zone.classList.contains('is-drop-target')) {
      sbContentEl.querySelectorAll('.is-drop-target').forEach((el) => el.classList.remove('is-drop-target'))
      zone.classList.add('is-drop-target')
    }
  })

  sbContentEl.addEventListener('dragleave', (e) => {
    const zone = e.target.closest('[data-drop-todo], [data-drop-unassigned]')
    if (!zone) return
    const related = e.relatedTarget
    if (related && zone.contains(related)) return
    zone.classList.remove('is-drop-target')
  })

  sbContentEl.addEventListener('drop', (e) => {
    const taskId =
      state.draggingTaskId ||
      (e.dataTransfer ? e.dataTransfer.getData('text/plain') : '')
    const zone = e.target.closest('[data-drop-todo], [data-drop-unassigned]')
    state.draggingTaskId = null
    state.lastDragEndAt = Date.now()
    clearDragVisuals()
    if (!taskId || !zone) return
    e.preventDefault()
    const targetTodoId = zone.hasAttribute('data-drop-unassigned')
      ? null
      : zone.dataset.dropTodo || null
    const currentTodo = buildTaskToTodoMap().get(taskId)
    const currentTodoId = currentTodo ? currentTodo.id : null
    if (currentTodoId === targetTodoId) return
    const task = findLinkedTaskById(taskId)
    if (!task) return
    void assignTaskToTodoAction(targetTodoId, task, { closeTaskPicker: true, closeTodoPicker: true })
  })

  sbContentEl.addEventListener('click', (e) => {
    if (handleSharedAction(e)) return

    // ===== TODO LINKING & LAUNCHING (inside Todo cards) =====

    const openLinked = e.target.closest('[data-todo-open-task]')
    if (openLinked) {
      e.stopPropagation()
      const todoId = openLinked.dataset.todoOpenTask
      const taskId = openLinked.dataset.taskId
      const todo = state.todos.find((t) => t.id === todoId)
      const link = todo && (todo.linkedTasks || []).find((lt) => lt.taskId === taskId)
      if (link) openLinkedTaskFromTodo(link)
      return
    }

    const unlinkBtn = e.target.closest('[data-todo-unlink-task]')
    if (unlinkBtn) {
      e.stopPropagation()
      void unlinkTaskAction(unlinkBtn.dataset.todoUnlinkTask, unlinkBtn.dataset.taskId)
      return
    }

    const toggleLinkPicker = e.target.closest('[data-todo-toggle-link-picker]')
    if (toggleLinkPicker) {
      e.stopPropagation()
      const tid = toggleLinkPicker.dataset.todoToggleLinkPicker
      state.todoLaunchId = null
      if (state.todoLinkPickerId === tid) {
        state.todoLinkPickerId = null
        state.todoLinkSearch = ''
      } else {
        state.todoLinkPickerId = tid
        state.todoLinkSearch = ''
      }
      renderContentOnly()
      sbContentEl.querySelector('[data-todo-link-search]')?.focus()
      return
    }

    const todoPickTask = e.target.closest('[data-todo-link-pick]')
    if (todoPickTask) {
      e.stopPropagation()
      const todoId = todoPickTask.dataset.todoLinkPick
      const taskId = todoPickTask.dataset.taskId
      const task = buildLiveTaskMap().get(taskId)
      if (task) void assignTaskToTodoAction(todoId, task, { closeTodoPicker: true })
      return
    }

    const toggleLaunch = e.target.closest('[data-todo-toggle-launch]')
    if (toggleLaunch) {
      e.stopPropagation()
      const tid = toggleLaunch.dataset.todoToggleLaunch
      state.todoLinkPickerId = null
      state.todoLinkSearch = ''
      if (state.todoLaunchId === tid) {
        state.todoLaunchId = null
        state.todoLaunchPrompt = ''
      } else {
        const todo = state.todos.find((t) => t.id === tid)
        state.todoLaunchId = tid
        state.todoLaunchWorkspaceId = pickDefaultLaunchWorkspace(todo)
        state.todoLaunchPrompt = ''
        void ensureInstalledAgentsLoaded()
      }
      renderContentOnly()
      return
    }

    if (e.target.closest('[data-todo-launch-cancel]')) {
      e.stopPropagation()
      state.todoLaunchId = null
      state.todoLaunchPrompt = ''
      renderContentOnly()
      return
    }

    const launchSubmit = e.target.closest('[data-todo-launch-submit]')
    if (launchSubmit) {
      e.stopPropagation()
      void launchTaskFromTodoAction(launchSubmit.dataset.todoLaunchSubmit)
      return
    }

    // ===== TODO TAB ACTIONS =====
    const todoCheck = e.target.closest('[data-todo-toggle-done]')
    if (todoCheck) {
      e.stopPropagation()
      const id = todoCheck.dataset.todoToggleDone
      const item = state.todos.find((t) => t.id === id)
      if (item) {
        const nextDone = !item.completed
        void mutateTodoUpdate(
          { id, completed: nextDone },
          { toast: nextDone ? '已完成待办' : '已恢复为待办' }
        )
      }
      return
    }

    const todoDel = e.target.closest('[data-todo-delete]')
    if (todoDel) {
      e.stopPropagation()
      void deleteTodoItemById(todoDel.dataset.todoDelete)
      return
    }

    const todoQuickAddTask = e.target.closest('[data-todo-quick-add-task]')
    if (todoQuickAddTask) {
      e.stopPropagation()
      const tid = todoQuickAddTask.dataset.todoQuickAddTask
      const todo = state.todos.find((t) => t.id === tid)
      if (todo) {
        openTodoDrawer(todo)
        state.todoLinkPickerId = tid
        state.todoLinkSearch = ''
        renderContentOnly()
        sbContentEl.querySelector('[data-todo-link-search]')?.focus()
      }
      return
    }

    const todoEdit = e.target.closest('[data-todo-edit]')
    if (todoEdit) {
      e.stopPropagation()
      const id = todoEdit.dataset.todoEdit
      if (state.todoExpandedId === id) {
        closeTodoDrawer()
      } else {
        openTodoDrawer(state.todos.find((t) => t.id === id))
        sbContentEl.querySelector(`[data-todo-draft-title="${id}"]`)?.focus()
      }
      return
    }

    const todoExpand = e.target.closest('[data-todo-toggle-expand]')
    if (todoExpand) {
      const id = todoExpand.dataset.todoToggleExpand
      if (state.todoExpandedId === id) closeTodoDrawer()
      else openTodoDrawer(state.todos.find((t) => t.id === id))
      return
    }

    const draftPrio = e.target.closest('[data-draft-prio]')
    if (draftPrio && state.todoDraft) {
      state.todoDraft.priority = draftPrio.dataset.draftPrio
      renderContentOnly()
      return
    }

    const draftDate = e.target.closest('[data-draft-date]')
    if (draftDate && state.todoDraft) {
      const kind = draftDate.dataset.draftDate
      if (kind === 'today') state.todoDraft.dueDate = formatLocalIsoDate(0)
      else if (kind === 'tomorrow') state.todoDraft.dueDate = formatLocalIsoDate(1)
      else state.todoDraft.dueDate = ''
      renderContentOnly()
      return
    }

    const subAdd = e.target.closest('[data-todo-sub-add]')
    if (subAdd) {
      void addSubtaskFromDraft(subAdd.dataset.todoSubAdd)
      return
    }

    const subToggle = e.target.closest('[data-todo-sub-toggle]')
    if (subToggle) {
      const todoId = subToggle.dataset.todoSubToggle
      const subId = subToggle.dataset.subId
      const todo = state.todos.find((t) => t.id === todoId)
      if (todo) {
        const nextSubs = (todo.subtasks || []).map((s) =>
          s.id === subId ? { ...s, done: !s.done } : s
        )
        void mutateTodoUpdate({ id: todoId, subtasks: nextSubs })
      }
      return
    }

    const subDel = e.target.closest('[data-todo-sub-del]')
    if (subDel) {
      const todoId = subDel.dataset.todoSubDel
      const subId = subDel.dataset.subId
      const todo = state.todos.find((t) => t.id === todoId)
      if (todo) {
        const nextSubs = (todo.subtasks || []).filter((s) => s.id !== subId)
        void mutateTodoUpdate({ id: todoId, subtasks: nextSubs })
      }
      return
    }

    if (e.target.closest('[data-todo-save]')) {
      void saveTodoDraft(false)
      return
    }
    if (e.target.closest('[data-todo-close]')) {
      closeTodoDrawer()
      return
    }
    if (e.target.closest('#resetTodoFiltersBtn')) {
      state.todoFilter = 'open'
      state.todoProjectFilter = 'all'
      state.searchQuery = ''
      searchInputEl.value = ''
      refreshSelection()
      return
    }

    const section = e.target.closest('[data-section]')
    if (section && !e.target.closest('[data-stop-prop]')) {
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
    window.orca.plugin.on('todos.updated', (todos) => {
      applyTodos(todos, { skipContentIfEditing: true })
    })
    void requestSnapshot({ forceRefresh: false })
    void requestTodos()
  }

  // Deterministic QA inspection hook
  window.__MC_PANEL__ = {
    buildJumpFallbackHint,
    injectSnapshot: function (snap) {
      state.panoOpen = false
      state.panoSelected = null
      applySnapshot(snap)
    },
    injectTodos: function (todos) {
      applyTodos(todos)
    },
    setTab: function (tab) {
      if (tab === 'todos') {
        state.activeTab = 'tasks'
        state.taskGroupBy = 'todo'
        render()
        return
      }
      if (tab === 'tasks' || tab === 'workspaces') {
        state.activeTab = tab
        render()
      }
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
        todoCount: state.todos.length,
        todoOpenCount: state.todos.filter((t) => !t.completed).length,
        panoOpen: state.panoOpen
      }
    }
  }
})()
