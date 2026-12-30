import { assert, describe, test } from 'orca/testing'
import {
  assignTaskToTodo,
  createTodoFromInput,
  deleteTodoById,
  MAX_TODOS,
  normalizeDueDate,
  normalizeTodos,
  restoreTodoItem,
  sortTodos,
  unlinkTaskFromTodo,
  updateTodoFromInput
} from './todos'

describe('todos domain helpers', () => {
  test('validates due dates strictly including real calendar dates', () => {
    assert.equal(normalizeDueDate('2026-12-28'), '2026-12-28')
    assert.equal(normalizeDueDate(''), null)
    assert.equal(normalizeDueDate(null), null)
    assert.equal(normalizeDueDate('2026-02-29'), null)
    assert.equal(normalizeDueDate('2024-02-29'), '2024-02-29')
    assert.equal(normalizeDueDate('2026-13-01'), null)
    assert.equal(normalizeDueDate('12/28/2026'), null)
  })

  test('creates, updates, toggles complete, deletes and restores todos safely', () => {
    const t0 = 1798000000000
    const bad = createTodoFromInput([], { title: '   ' }, t0)
    assert.equal(bad.ok, false)

    const badDate = createTodoFromInput([], { title: '测试', dueDate: '2026-02-30' }, t0)
    assert.equal(badDate.ok, false)

    const c1 = createTodoFromInput(
      [],
      {
        title: '核对本周发货账单',
        priority: 'high',
        dueDate: '2026-12-28',
        project: '电商后台',
        note: '先确认头程与操作费',
        subtasks: [{ title: '导出账单', done: false }]
      },
      t0
    )
    assert.equal(c1.ok, true)
    if (!c1.ok) return
    assert.equal(c1.todo.priority, 'high')
    assert.equal(c1.todo.dueDate, '2026-12-28')
    assert.equal(c1.todo.project, '电商后台')
    assert.equal(c1.todo.subtasks.length, 1)

    const u1 = updateTodoFromInput(
      c1.todos,
      {
        id: c1.todo.id,
        completed: true,
        subtasks: [{ id: c1.todo.subtasks[0].id, title: '导出账单', done: true }]
      },
      t0 + 1000
    )
    assert.equal(u1.ok, true)
    if (!u1.ok) return
    assert.equal(u1.todo.completed, true)
    assert.equal(u1.todo.completedAt, t0 + 1000)
    assert.equal(u1.todo.subtasks[0].done, true)

    const u2 = updateTodoFromInput(u1.todos, { id: c1.todo.id, completed: false }, t0 + 2000)
    assert.equal(u2.ok, true)
    if (!u2.ok) return
    assert.equal(u2.todo.completed, false)
    assert.equal(u2.todo.completedAt, null)

    const del = deleteTodoById(u2.todos, c1.todo.id)
    assert.equal(del.ok, true)
    if (!del.ok) return
    assert.equal(del.todos.length, 0)

    const rest = restoreTodoItem(del.todos, del.deleted, t0 + 3000)
    assert.equal(rest.ok, true)
    if (!rest.ok) return
    assert.equal(rest.todos.length, 1)
    assert.equal(rest.todo.id, c1.todo.id)
    assert.equal(rest.todo.note, '先确认头程与操作费')
  })

  test('sorts overdue/earliest date first, then priority, with completed items last', () => {
    const t0 = 1798000000000
    const list = normalizeTodos(
      [
        { id: 'done1', title: 'Done', completed: true, priority: 'high', dueDate: '2026-01-01', createdAt: t0, updatedAt: t0, completedAt: t0 + 50 },
        { id: 'none1', title: 'No date low', completed: false, priority: 'low', dueDate: null, createdAt: t0, updatedAt: t0 },
        { id: 'none2', title: 'No date high', completed: false, priority: 'high', dueDate: null, createdAt: t0, updatedAt: t0 },
        { id: 'd2', title: 'Tomorrow', completed: false, priority: 'high', dueDate: '2026-12-29', createdAt: t0, updatedAt: t0 },
        { id: 'd1m', title: 'Today med', completed: false, priority: 'medium', dueDate: '2026-12-28', createdAt: t0, updatedAt: t0 },
        { id: 'd1h', title: 'Today high', completed: false, priority: 'high', dueDate: '2026-12-28', createdAt: t0, updatedAt: t0 }
      ],
      t0
    )
    const sorted = sortTodos(list).map((t) => t.id)
    assert.deepEqual(sorted, ['d1h', 'd1m', 'd2', 'none2', 'none1', 'done1'])
  })

  test('rejects invalid ids and enforces max todo cap without silently deleting items', () => {
    assert.equal(deleteTodoById([], '__proto__').ok, false)
    assert.equal(updateTodoFromInput([], { id: '../bad', title: 'x' }, 1000).ok, false)
    const full = Array.from({ length: MAX_TODOS }, (_, i) => ({
      id: `todo_${i}`,
      title: `任务 ${i}`,
      completed: false,
      priority: 'medium' as const,
      dueDate: null,
      project: '',
      note: '',
      subtasks: [],
      linkedTasks: [],
      createdAt: 1000 + i,
      updatedAt: 1000 + i,
      completedAt: null
    }))
    const capped = createTodoFromInput(full, { title: '溢出任务' }, 999999)
    assert.equal(capped.ok, false)
  })

  test('enforces 1:N linking between todos and tasks across assign, move, unlink, normalize and restore', () => {
    const t0 = 1798000000000
    const a = createTodoFromInput([], { title: '待办 A' }, t0)
    assert.equal(a.ok, true)
    if (!a.ok) return
    const b = createTodoFromInput(a.todos, { title: '待办 B' }, t0 + 10)
    assert.equal(b.ok, true)
    if (!b.ok) return

    const idA = a.todo.id
    const idB = b.todo.id

    // One todo holds multiple tasks
    const l1 = assignTaskToTodo(b.todos, idA, { taskId: 'task-project-s1', title: '对话 1', sessionId: 's1' }, t0 + 20)
    assert.equal(l1.ok, true)
    if (!l1.ok) return
    const l2 = assignTaskToTodo(l1.todos, idA, { taskId: 'task-item-42', title: '事项 42' }, t0 + 30)
    assert.equal(l2.ok, true)
    if (!l2.ok) return
    assert.equal(l2.todos.find((t) => t.id === idA)!.linkedTasks.length, 2)

    // Updating title/note without linkedTasks preserves existing links
    const upd = updateTodoFromInput(l2.todos, { id: idA, note: '新备注' }, t0 + 40)
    assert.equal(upd.ok, true)
    if (!upd.ok) return
    assert.equal(upd.todo.linkedTasks.length, 2)

    // Assigning task-project-s1 to B atomically moves it away from A (1:N invariant)
    const moved = assignTaskToTodo(upd.todos, idB, { taskId: 'task-project-s1', title: '对话 1', sessionId: 's1' }, t0 + 50)
    assert.equal(moved.ok, true)
    if (!moved.ok) return
    assert.deepEqual(
      moved.todos.find((t) => t.id === idA)!.linkedTasks.map((x) => x.taskId),
      ['task-item-42']
    )
    assert.deepEqual(
      moved.todos.find((t) => t.id === idB)!.linkedTasks.map((x) => x.taskId),
      ['task-project-s1']
    )

    // Deleting A, reassigning task-item-42 to B, then restoring A must NOT duplicate task-item-42
    const delA = deleteTodoById(moved.todos, idA)
    assert.equal(delA.ok, true)
    if (!delA.ok) return
    const reassign = assignTaskToTodo(delA.todos, idB, { taskId: 'task-item-42', title: '事项 42' }, t0 + 60)
    assert.equal(reassign.ok, true)
    if (!reassign.ok) return
    const restA = restoreTodoItem(reassign.todos, delA.deleted, t0 + 70)
    assert.equal(restA.ok, true)
    if (!restA.ok) return
    assert.equal(restA.todo.linkedTasks.length, 0)
    assert.equal(restA.todos.find((t) => t.id === idB)!.linkedTasks.length, 2)

    // Unlink single task vs global unlink (todoId = null)
    const un1 = unlinkTaskFromTodo(restA.todos, idB, 'task-project-s1', t0 + 80)
    assert.equal(un1.ok, true)
    if (!un1.ok) return
    assert.deepEqual(un1.todo.linkedTasks.map((x) => x.taskId), ['task-item-42'])

    const unAll = assignTaskToTodo(un1.todos, null, { taskId: 'task-item-42', title: '事项 42' }, t0 + 90)
    assert.equal(unAll.ok, true)
    if (!unAll.ok) return
    assert.equal(unAll.todos.find((t) => t.id === idB)!.linkedTasks.length, 0)

    // normalizeTodos strips duplicate claims of the same taskId
    const deduped = normalizeTodos(
      [
        { id: 't1', title: 'One', linkedTasks: [{ taskId: 'dup', title: 'Dup' }] },
        { id: 't2', title: 'Two', linkedTasks: [{ taskId: 'dup', title: 'Dup' }, { taskId: 'only2', title: 'Two' }] }
      ],
      t0
    )
    assert.deepEqual(deduped[0].linkedTasks.map((x) => x.taskId), ['dup'])
    assert.deepEqual(deduped[1].linkedTasks.map((x) => x.taskId), ['only2'])

    // Creating a new todo with an already-assigned task atomically moves it (1:N invariant)
    const createdWithLink = createTodoFromInput(
      deduped,
      { title: 'New parent', linkedTasks: [{ taskId: 'dup', title: 'Dup' }] },
      t0 + 100
    )
    assert.equal(createdWithLink.ok, true)
    if (!createdWithLink.ok) return
    assert.equal(createdWithLink.todo.linkedTasks.length, 1)
    assert.equal(createdWithLink.todos.find((t) => t.id === 't1')!.linkedTasks.length, 0)
  })
})
