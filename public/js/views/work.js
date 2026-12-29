// Projects and the task board.
import { api, qs } from '../api.js';
import { resourcePage } from '../crud.js';
import {
  badge, btn, fmtDate, formModal, h, icon, initials, isManager, money, navigate, pageHeader, progress, searchBox, selectFilter, toast, todayStr,
} from '../ui.js';

const PROJECT_STATUS = [['planning', 'Planning'], ['active', 'Active'], ['on_hold', 'On hold'], ['completed', 'Completed'], ['cancelled', 'Cancelled']];
const TASK_STATUS = [['todo', 'To do'], ['in_progress', 'In progress'], ['review', 'Review'], ['done', 'Done']];
const PRIORITY = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['urgent', 'Urgent']];

const customerOptions = async () => (await api.get('/api/customers')).map(c => [c.id, c.name]);
const projectOptions = async () => (await api.get('/api/projects')).map(p => [p.id, p.name]);
const employeeOptions = async () => (await api.get('/api/employees?status=active')).map(e => [e.id, e.name]);

export const projects = resourcePage({
  title: 'Projects',
  subtitle: 'Client work and internal initiatives, with progress from their tasks.',
  resource: 'projects',
  singular: 'project',
  canDelete: isManager,
  filters: [{ key: 'status', label: 'All statuses', options: PROJECT_STATUS }],
  defaults: () => ({ status: 'active', start_date: todayStr() }),
  fields: [
    { name: 'name', label: 'Project name', required: true, full: true },
    { name: 'customer_id', label: 'Customer', type: 'select', options: customerOptions },
    { name: 'status', label: 'Status', type: 'select', options: PROJECT_STATUS, required: true },
    { name: 'start_date', label: 'Start date', type: 'date' },
    { name: 'due_date', label: 'Due date', type: 'date' },
    { name: 'budget', label: 'Budget', type: 'number', step: '0.01', min: '0' },
    { name: 'description', label: 'Description', type: 'textarea' },
  ],
  extraActions: row => [{ label: 'Task board', icon: 'check', onClick: close => { close(); navigate(`tasks?project_id=${row.id}`); } }],
  columns: [
    { key: 'name', label: 'Project', render: r => h('div', { class: 'cell-main' }, h('strong', {}, r.name), r.customer_name ? h('small', {}, r.customer_name) : null) },
    { key: 'status', label: 'Status', render: r => badge(r.status) },
    { key: 'due_date', label: 'Due', render: r => h('span', { class: r.due_date && r.due_date < todayStr() && !['completed', 'cancelled'].includes(r.status) ? 'text-danger' : '' }, fmtDate(r.due_date)) },
    { key: 'budget', label: 'Budget', align: 'right', render: r => (r.budget ? money(r.budget) : '—') },
    { key: 'progress', label: 'Progress', render: r => progress(r.tasks_done, r.task_count) },
  ],
});

// --- Task board -------------------------------------------------------------

function taskFields() {
  return [
    { name: 'title', label: 'Title', required: true, full: true },
    { name: 'project_id', label: 'Project', type: 'select', options: projectOptions },
    { name: 'assignee_id', label: 'Assignee', type: 'select', options: employeeOptions },
    { name: 'status', label: 'Status', type: 'select', options: TASK_STATUS, required: true },
    { name: 'priority', label: 'Priority', type: 'select', options: PRIORITY, required: true },
    { name: 'due_date', label: 'Due date', type: 'date' },
    { name: 'description', label: 'Details', type: 'textarea', rows: 4 },
  ];
}

export async function tasks(root, params, query) {
  const filters = { project_id: query.project_id || '', assignee_id: query.assignee_id || '', q: '' };
  const [projectList, employeeList] = await Promise.all([api.get('/api/projects'), api.get('/api/employees?status=active')]);
  const board = h('div', { class: 'board' });
  const t = todayStr();

  const openTask = task => formModal({
    title: task ? 'Edit task' : 'New task',
    fields: taskFields(),
    values: task || { status: 'todo', priority: 'medium', project_id: filters.project_id, assignee_id: filters.assignee_id },
    onSubmit: async data => {
      if (task) await api.put(`/api/tasks/${task.id}`, data);
      else await api.post('/api/tasks', data);
      toast(task ? 'Task updated' : 'Task created');
      load();
    },
    onDelete: task && isManager() ? async () => { await api.del(`/api/tasks/${task.id}`); toast('Task deleted'); load(); } : null,
  });

  async function move(taskId, status) {
    try {
      await api.put(`/api/tasks/${taskId}`, { status });
      if (status === 'done') toast('Task completed');
      load();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function taskCard(task) {
    const overdue = task.due_date && task.due_date < t && task.status !== 'done';
    return h('div', {
      class: `task-card prio-${task.priority}`, draggable: 'true', tabindex: '0', role: 'button', 'aria-label': `${task.title}, ${task.priority} priority`,
      ondragstart: e => { e.dataTransfer.setData('text/plain', String(task.id)); e.currentTarget.classList.add('dragging'); },
      ondragend: e => e.currentTarget.classList.remove('dragging'),
      onclick: () => openTask(task),
      onkeydown: e => { if (e.key === 'Enter') openTask(task); },
    },
    h('div', { class: 'task-title' }, task.title),
    task.project_name ? h('div', { class: 'task-project' }, task.project_name) : null,
    h('div', { class: 'task-meta' },
      badge(task.priority),
      task.source === 'automation' ? h('span', { class: 'chip', title: 'Created by automation' }, icon('zap')) : null,
      task.due_date ? h('small', { class: overdue ? 'text-danger' : 'muted' }, icon('clock'), ` ${fmtDate(task.due_date)}`) : null,
      task.assignee_name ? h('span', { class: 'avatar sm', title: task.assignee_name }, initials(task.assignee_name)) : null));
  }

  async function load() {
    const rows = await api.get(`/api/tasks${qs(filters)}`);
    board.replaceChildren(...TASK_STATUS.map(([status, title]) => {
      const items = rows.filter(r => r.status === status);
      const col = h('section', {
        class: 'board-col', dataset: { status },
        ondragover: e => { e.preventDefault(); col.classList.add('drop'); },
        ondragleave: () => col.classList.remove('drop'),
        ondrop: e => {
          e.preventDefault();
          col.classList.remove('drop');
          const id = e.dataTransfer.getData('text/plain');
          const task = rows.find(r => String(r.id) === id);
          if (task && task.status !== status) move(id, status);
        },
      },
      h('header', {}, h('h2', {}, title), h('span', { class: 'count' }, String(items.length))),
      h('div', { class: 'board-list' }, items.length ? items.map(taskCard) : h('p', { class: 'board-empty' }, 'Drop tasks here')));
      return col;
    }));
  }

  const projectName = projectList.find(p => String(p.id) === filters.project_id)?.name;
  root.append(
    pageHeader(projectName ? `Tasks · ${projectName}` : 'Tasks', 'Drag cards between columns. Overdue tasks trigger alerts automatically.', [
      btn('New task', () => openTask(null), { kind: 'primary', iconName: 'plus' }),
    ]),
    h('div', { class: 'toolbar' },
      searchBox('', v => { filters.q = v; load(); }, 'Search tasks…'),
      selectFilter('All projects', projectList.map(p => [p.id, p.name]), filters.project_id, v => { filters.project_id = v; load(); }),
      selectFilter('Everyone', employeeList.map(e => [e.id, e.name]), filters.assignee_id, v => { filters.assignee_id = v; load(); })),
    board,
  );
  await load();
}
