import type { TodoCreateInput, TodoItem, TodoPriority, TodoSubtask, TodoUpdateInput } from './protocol'

export const STORAGE_TODOS_KEY = 'mc.todos.v1'
export const MAX_TODOS = 500
export const MAX_SUBTASKS_PER_TODO = 50
export const MAX_TODO_TITLE_LEN = 160
export const MAX_TODO_PROJECT_LEN = 64
export const MAX_TODO_NOTE_LEN = 2000

const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const VALID_PRIORITIES = new Set<TodoPriority>(['high', 'medium', 'low'])
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

let idCounter = 0

export function generateTodoId(prefix: 'todo' | 'sub', now: number): string {
  idCounter = (idCounter + 1) % 46656
  const ts = Math.max(0, Math.floor(now)).toString(36)
  const seq = idCounter.toString(36).padStart(3, '0')
  const rand = Math.floor(Math.random() * 46656)
    .toString(36)
    .padStart(3, '0')
  return `${prefix}_${ts}_${seq}${rand}`
}

export function isSafeTodoId(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const id = value.trim()
  if (!id || id.length > 96 || RESERVED_KEYS.has(id)) return false
  return /^[a-zA-Z0-9_-]+$/.test(id)
}

export function normalizeSingleLine(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return ''
  return value
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
}

export function normalizeNote(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+/g, '')
    .trim()
    .slice(0, MAX_TODO_NOTE_LEN)
}

export function normalizePriority(value: unknown, fallback: TodoPriority = 'medium'): TodoPriority {
  if (typeof value === 'string' && VALID_PRIORITIES.has(value as TodoPriority)) {
    return value as TodoPriority
  }
  return fallback
}

export function normalizeDueDate(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  const match = ISO_DATE_RE.exec(trimmed)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null
  const check = new Date(Date.UTC(year, month - 1, day))
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null
  }
  return trimmed
}

export function normalizeSubtasks(raw: unknown, now: number): TodoSubtask[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: TodoSubtask[] = []
  for (const entry of raw) {
    if (out.length >= MAX_SUBTASKS_PER_TODO) break
    if (!entry || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const title = normalizeSingleLine(rec.title, MAX_TODO_TITLE_LEN)
    if (!title) continue
    let id = isSafeTodoId(rec.id) ? rec.id.trim() : generateTodoId('sub', now)
    while (seen.has(id)) {
      id = generateTodoId('sub', now)
    }
    seen.add(id)
    out.push({
      id,
      title,
      done: Boolean(rec.done)
    })
  }
  return out
}

export function normalizeTodoItem(raw: unknown, now: number): TodoItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  if (!isSafeTodoId(rec.id)) return null
  const title = normalizeSingleLine(rec.title, MAX_TODO_TITLE_LEN)
  if (!title) return null
  const completed = Boolean(rec.completed)
  const createdAt =
    typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) && rec.createdAt > 0
      ? Math.floor(rec.createdAt)
      : now
  const updatedAt =
    typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) && rec.updatedAt > 0
      ? Math.floor(rec.updatedAt)
      : createdAt
  const completedAt = completed
    ? typeof rec.completedAt === 'number' && Number.isFinite(rec.completedAt) && rec.completedAt > 0
      ? Math.floor(rec.completedAt)
      : updatedAt
    : null

  return {
    id: rec.id.trim(),
    title,
    completed,
    priority: normalizePriority(rec.priority),
    dueDate: normalizeDueDate(rec.dueDate),
    project: normalizeSingleLine(rec.project, MAX_TODO_PROJECT_LEN),
    note: normalizeNote(rec.note),
    subtasks: normalizeSubtasks(rec.subtasks, now),
    createdAt,
    updatedAt,
    completedAt
  }
}

export function normalizeTodos(raw: unknown, now = Date.now()): TodoItem[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: TodoItem[] = []
  for (const entry of raw) {
    if (out.length >= MAX_TODOS) break
    const item = normalizeTodoItem(entry, now)
    if (!item || seen.has(item.id)) continue
    seen.add(item.id)
    out.push(item)
  }
  return out
}

const PRIORITY_RANK: Record<TodoPriority, number> = {
  high: 0,
  medium: 1,
  low: 2
}

export function sortTodos(todos: TodoItem[]): TodoItem[] {
  return [...todos].sort((a, b) => {
    if (a.completed !== b.completed) return a.completed ? 1 : -1
    if (a.completed) {
      return (b.completedAt ?? b.updatedAt) - (a.completedAt ?? a.updatedAt)
    }
    const aDue = a.dueDate ?? '9999-99-99'
    const bDue = b.dueDate ?? '9999-99-99'
    if (aDue !== bDue) return aDue < bDue ? -1 : 1
    const prDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
    if (prDiff !== 0) return prDiff
    return b.updatedAt - a.updatedAt
  })
}

export function createTodoFromInput(
  existing: TodoItem[],
  input: TodoCreateInput,
  now: number
): { ok: true; todo: TodoItem; todos: TodoItem[] } | { ok: false; error: string } {
  if (existing.length >= MAX_TODOS) {
    return { ok: false, error: `待办数量已达上限（${MAX_TODOS} 项），请先清理已完成条目` }
  }
  const title = normalizeSingleLine(input?.title, MAX_TODO_TITLE_LEN)
  if (!title) {
    return { ok: false, error: '待办标题不能为空' }
  }
  if (
    input.dueDate !== undefined &&
    input.dueDate !== null &&
    input.dueDate !== '' &&
    normalizeDueDate(input.dueDate) === null
  ) {
    return { ok: false, error: '截止日期格式不正确，请使用有效日期（YYYY-MM-DD）' }
  }

  let id = generateTodoId('todo', now)
  const existingIds = new Set(existing.map((t) => t.id))
  while (existingIds.has(id)) {
    id = generateTodoId('todo', now)
  }

  const todo: TodoItem = {
    id,
    title,
    completed: false,
    priority: normalizePriority(input.priority, 'medium'),
    dueDate: normalizeDueDate(input.dueDate),
    project: normalizeSingleLine(input.project, MAX_TODO_PROJECT_LEN),
    note: normalizeNote(input.note),
    subtasks: normalizeSubtasks(input.subtasks, now),
    createdAt: now,
    updatedAt: now,
    completedAt: null
  }
  return { ok: true, todo, todos: sortTodos([todo, ...existing]) }
}

export function updateTodoFromInput(
  existing: TodoItem[],
  input: TodoUpdateInput,
  now: number
): { ok: true; todo: TodoItem; todos: TodoItem[] } | { ok: false; error: string } {
  if (!isSafeTodoId(input?.id)) {
    return { ok: false, error: '无效的待办 ID' }
  }
  const id = input.id.trim()
  const idx = existing.findIndex((t) => t.id === id)
  if (idx < 0) {
    return { ok: false, error: '未找到该待办，可能已被删除' }
  }

  const current = existing[idx]
  const nextTitle =
    input.title !== undefined ? normalizeSingleLine(input.title, MAX_TODO_TITLE_LEN) : current.title
  if (!nextTitle) {
    return { ok: false, error: '待办标题不能为空' }
  }
  if (
    input.dueDate !== undefined &&
    input.dueDate !== null &&
    input.dueDate !== '' &&
    normalizeDueDate(input.dueDate) === null
  ) {
    return { ok: false, error: '截止日期格式不正确，请使用有效日期（YYYY-MM-DD）' }
  }

  const nextCompleted = input.completed !== undefined ? Boolean(input.completed) : current.completed
  const nextCompletedAt = nextCompleted
    ? current.completed
      ? current.completedAt ?? now
      : now
    : null

  const updated: TodoItem = {
    ...current,
    title: nextTitle,
    completed: nextCompleted,
    priority: input.priority !== undefined ? normalizePriority(input.priority, current.priority) : current.priority,
    dueDate: input.dueDate !== undefined ? normalizeDueDate(input.dueDate) : current.dueDate,
    project: input.project !== undefined ? normalizeSingleLine(input.project, MAX_TODO_PROJECT_LEN) : current.project,
    note: input.note !== undefined ? normalizeNote(input.note) : current.note,
    subtasks: input.subtasks !== undefined ? normalizeSubtasks(input.subtasks, now) : current.subtasks,
    updatedAt: now,
    completedAt: nextCompletedAt
  }

  const nextList = existing.slice()
  nextList[idx] = updated
  return { ok: true, todo: updated, todos: sortTodos(nextList) }
}

export function deleteTodoById(
  existing: TodoItem[],
  rawId: unknown
): { ok: true; deleted: TodoItem; todos: TodoItem[] } | { ok: false; error: string } {
  if (!isSafeTodoId(rawId)) {
    return { ok: false, error: '无效的待办 ID' }
  }
  const id = rawId.trim()
  const idx = existing.findIndex((t) => t.id === id)
  if (idx < 0) {
    return { ok: false, error: '未找到该待办' }
  }
  const deleted = existing[idx]
  const nextList = existing.slice(0, idx).concat(existing.slice(idx + 1))
  return { ok: true, deleted, todos: nextList }
}

export function restoreTodoItem(
  existing: TodoItem[],
  rawTodo: unknown,
  now: number
): { ok: true; todo: TodoItem; todos: TodoItem[] } | { ok: false; error: string } {
  const normalized = normalizeTodoItem(rawTodo, now)
  if (!normalized) {
    return { ok: false, error: '无法恢复：待办数据无效' }
  }
  const already = existing.find((t) => t.id === normalized.id)
  if (already) {
    return { ok: true, todo: already, todos: sortTodos(existing) }
  }
  if (existing.length >= MAX_TODOS) {
    return { ok: false, error: `待办数量已达上限（${MAX_TODOS} 项），无法恢复` }
  }
  return { ok: true, todo: normalized, todos: sortTodos([normalized, ...existing]) }
}
