// Rules engine: business events (triggers) → conditions → actions.
import { all, get, getSettings, run, setSetting, setting, tx } from '../db.js';
import { addDays, formatMoney, HttpError, now, stamp, today } from '../util.js';
import { queueEmail } from './mailer.js';
import { createReorderPO } from '../services/purchasing.js';
import { DEFAULT_RULES } from './defaults.js';

const INVOICE = ['invoice.number', 'invoice.total', 'invoice.balance', 'invoice.amount_paid', 'invoice.issue_date', 'invoice.due_date',
  'invoice.status', 'invoice.days_overdue', 'invoice.items_text', 'customer.name', 'customer.email', 'customer.company', 'customer.status'];
const CUSTOMER = ['customer.name', 'customer.email', 'customer.phone', 'customer.company', 'customer.status'];
const PRODUCT = ['product.name', 'product.sku', 'product.stock_qty', 'product.reorder_level', 'product.reorder_qty', 'product.cost_price',
  'supplier.name', 'supplier.email'];
const PO = ['po.number', 'po.total', 'po.status', 'po.order_date', 'po.expected_date', 'po.items_text', 'supplier.name', 'supplier.email', 'supplier.contact_name'];
const TASK = ['task.title', 'task.description', 'task.priority', 'task.status', 'task.due_date', 'assignee.name', 'assignee.email', 'project.name'];
const PROJECT = ['project.name', 'project.status', 'project.due_date', 'project.budget', 'customer.name', 'customer.email'];
const LEAVE = ['leave.type', 'leave.start_date', 'leave.end_date', 'leave.days', 'leave.reason', 'leave.status', 'employee.name', 'employee.email', 'employee.leave_balance'];
const EXPENSE = ['expense.amount', 'expense.category', 'expense.vendor', 'expense.description', 'expense.date', 'expense.source'];
const PAYROLL = ['payroll.period', 'payroll.total_gross', 'payroll.employee_count'];
const SUMMARY = ['summary.revenue_month', 'summary.invoiced_month', 'summary.expenses_month', 'summary.profit_month', 'summary.outstanding',
  'summary.overdue_count', 'summary.overdue_amount', 'summary.low_stock_count', 'summary.open_tasks', 'summary.overdue_tasks', 'summary.pending_leave', 'summary.month'];
export const COMMON_FIELDS = ['company.name', 'company.email', 'company.phone', 'today'];

export const TRIGGERS = [
  { id: 'invoice.created', group: 'Sales', label: 'Invoice created', fields: INVOICE },
  { id: 'invoice.sent', group: 'Sales', label: 'Invoice sent', fields: INVOICE },
  { id: 'invoice.payment_received', group: 'Sales', label: 'Partial payment received', fields: [...INVOICE, 'payment.amount', 'payment.method'] },
  { id: 'invoice.paid', group: 'Sales', label: 'Invoice paid in full', fields: [...INVOICE, 'payment.amount', 'payment.method'] },
  { id: 'invoice.overdue', group: 'Sales', label: 'Invoice became overdue', fields: INVOICE },
  { id: 'invoice.reminder_due', group: 'Sales', label: 'Payment reminder is due', fields: [...INVOICE, 'reminder.number'] },
  { id: 'customer.created', group: 'Customers', label: 'Customer added', fields: CUSTOMER },
  { id: 'customer.status_changed', group: 'Customers', label: 'Customer status changed', fields: [...CUSTOMER, 'previous_status'] },
  { id: 'product.low_stock', group: 'Inventory', label: 'Product stock fell to reorder level', fields: PRODUCT },
  { id: 'po.created', group: 'Inventory', label: 'Purchase order created', fields: PO },
  { id: 'po.ordered', group: 'Inventory', label: 'Purchase order placed', fields: PO },
  { id: 'po.received', group: 'Inventory', label: 'Purchase order received', fields: PO },
  { id: 'expense.created', group: 'Finance', label: 'Expense recorded', fields: EXPENSE },
  { id: 'payroll.completed', group: 'Finance', label: 'Payroll run completed', fields: PAYROLL },
  { id: 'task.created', group: 'Projects', label: 'Task created', fields: TASK },
  { id: 'task.completed', group: 'Projects', label: 'Task completed', fields: TASK },
  { id: 'task.overdue', group: 'Projects', label: 'Task became overdue', fields: TASK },
  { id: 'project.completed', group: 'Projects', label: 'Project completed', fields: PROJECT },
  { id: 'leave.requested', group: 'People', label: 'Leave requested', fields: LEAVE },
  { id: 'leave.approved', group: 'People', label: 'Leave approved', fields: LEAVE },
  { id: 'leave.rejected', group: 'People', label: 'Leave rejected', fields: LEAVE },
  { id: 'schedule.daily', group: 'Schedule', label: 'Every day', fields: SUMMARY, schedule: true },
  { id: 'schedule.weekly', group: 'Schedule', label: 'Every week', fields: SUMMARY, schedule: true },
  { id: 'schedule.monthly', group: 'Schedule', label: 'Every month', fields: SUMMARY, schedule: true },
];

const PRIORITIES = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['urgent', 'Urgent']];

export const ACTIONS = [
  {
    type: 'notify', label: 'Send in-app notification',
    params: [
      { name: 'title', label: 'Title', required: true },
      { name: 'body', label: 'Message', type: 'textarea' },
      { name: 'to', label: 'Who', type: 'select', options: [['managers', 'Managers & admins'], ['all', 'Everyone'], ['admins', 'Admins only']] },
      { name: 'level', label: 'Style', type: 'select', options: [['info', 'Info'], ['success', 'Success'], ['warning', 'Warning'], ['danger', 'Urgent']] },
    ],
  },
  {
    type: 'email', label: 'Send email',
    params: [
      { name: 'to', label: 'To', required: true, placeholder: '{{customer.email}}' },
      { name: 'subject', label: 'Subject', required: true },
      { name: 'body', label: 'Body', type: 'textarea', rows: 7 },
    ],
  },
  {
    type: 'create_task', label: 'Create a task',
    params: [
      { name: 'title', label: 'Task title', required: true },
      { name: 'description', label: 'Details', type: 'textarea' },
      { name: 'priority', label: 'Priority', type: 'select', options: PRIORITIES },
      { name: 'due_in_days', label: 'Due in (days)', type: 'number' },
      { name: 'assignee_id', label: 'Assign to', type: 'employee' },
    ],
  },
  {
    type: 'create_purchase_order', label: 'Create purchase order for the product',
    help: 'Works with the low-stock trigger. Makes {{po.number}} and {{reorder.message}} available to later actions.',
    params: [{ name: 'status', label: 'Save as', type: 'select', options: [['draft', 'Draft (review before ordering)'], ['ordered', 'Ordered (placed immediately)']] }],
  },
  {
    type: 'update_record', label: 'Update a record',
    params: [
      { name: 'entity', label: 'Record', type: 'select', required: true },
      { name: 'field', label: 'Field', type: 'select', required: true },
      { name: 'value', label: 'New value', required: true },
    ],
  },
  {
    type: 'webhook', label: 'Call a webhook',
    help: 'POSTs the event as JSON — connect Slack, Zapier, Make, n8n or your own systems.',
    params: [{ name: 'url', label: 'URL', required: true, placeholder: 'https://hooks.example.com/…' }],
  },
];

export const OPERATORS = [
  ['equals', 'equals'], ['not_equals', 'does not equal'], ['gt', 'is greater than'], ['gte', 'is at least'],
  ['lt', 'is less than'], ['lte', 'is at most'], ['contains', 'contains'], ['not_contains', 'does not contain'],
  ['is_empty', 'is empty'], ['is_not_empty', 'is not empty'],
];

/** Records and fields that the update_record action may change, with allowed values. */
export const UPDATABLE = {
  customer: { table: 'customers', label: 'Customer', fields: { status: ['lead', 'prospect', 'active', 'inactive'] } },
  task: { table: 'tasks', label: 'Task', fields: { status: ['todo', 'in_progress', 'review', 'done'], priority: ['low', 'medium', 'high', 'urgent'] } },
  project: { table: 'projects', label: 'Project', fields: { status: ['planning', 'active', 'on_hold', 'completed', 'cancelled'] } },
};

// ---------------------------------------------------------------------------
// Templates and conditions

export function getPath(obj, path) {
  return String(path).split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

/** Renders {{path}} and {{path|filter}} placeholders. Filters: money, upper, lower. */
export function render(template, data) {
  if (template == null) return '';
  return String(template).replace(/\{\{\s*([\w.]+)\s*(?:\|\s*(\w+)\s*)?\}\}/g, (_, path, filter) => {
    const v = getPath(data, path);
    if (v == null) return '';
    if (filter === 'money') return formatMoney(v, data.company?.currency);
    if (filter === 'upper') return String(v).toUpperCase();
    if (filter === 'lower') return String(v).toLowerCase();
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
  });
}

export function evalCondition({ field, op, value }, data) {
  const actual = getPath(data, field);
  const a = actual == null ? '' : String(actual);
  const b = value == null ? '' : String(value);
  const numeric = a.trim() !== '' && b.trim() !== '' && !Number.isNaN(Number(a)) && !Number.isNaN(Number(b));
  const cmp = numeric ? Number(a) - Number(b) : a.localeCompare(b);
  switch (op) {
    case 'equals': return numeric ? cmp === 0 : a.toLowerCase() === b.toLowerCase();
    case 'not_equals': return numeric ? cmp !== 0 : a.toLowerCase() !== b.toLowerCase();
    case 'gt': return cmp > 0;
    case 'gte': return cmp >= 0;
    case 'lt': return cmp < 0;
    case 'lte': return cmp <= 0;
    case 'contains': return a.toLowerCase().includes(b.toLowerCase());
    case 'not_contains': return !a.toLowerCase().includes(b.toLowerCase());
    case 'is_empty': return a.trim() === '';
    case 'is_not_empty': return a.trim() !== '';
    default: return false;
  }
}

export function baseContext() {
  const s = getSettings();
  return {
    company: { name: s.company_name, email: s.company_email, phone: s.company_phone, address: s.company_address, currency: s.currency },
    today: today(),
  };
}

// ---------------------------------------------------------------------------
// Actions

const ACTION_HANDLERS = {
  notify(p, data) {
    const title = render(p.title, data).trim() || 'Notification';
    const roles = p.to === 'admins' ? ['admin'] : p.to === 'all' ? ['admin', 'manager', 'staff'] : ['admin', 'manager'];
    const users = all(`SELECT id FROM users WHERE active = 1 AND role IN (${roles.map(() => '?').join(', ')})`, ...roles);
    for (const u of users) {
      run(
        'INSERT INTO notifications (user_id, title, body, link, level, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        u.id, title, render(p.body, data), data.link || null, p.level || 'info', stamp(),
      );
    }
    return `Notified ${users.length} user${users.length === 1 ? '' : 's'}`;
  },

  email(p, data, rule) {
    const recipients = render(p.to, data).split(/[,;]/).map(s => s.trim()).filter(Boolean);
    if (!recipients.length) throw new Error('no recipient address (is the email field empty?)');
    const bad = recipients.find(r => !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(r));
    if (bad) throw new Error(`"${bad}" is not a valid email address`);
    queueEmail(recipients.join(', '), render(p.subject, data).replace(/[\r\n]+/g, ' '), render(p.body, data), rule.id);
    return `Emailed ${recipients.join(', ')}`;
  },

  create_task(p, data) {
    const title = render(p.title, data).trim() || 'Follow up';
    const days = Number(p.due_in_days);
    const due = p.due_in_days !== undefined && p.due_in_days !== '' && Number.isFinite(days) ? addDays(today(), Math.round(days)) : null;
    const assignee = p.assignee_id && get('SELECT id FROM employees WHERE id = ?', Number(p.assignee_id)) ? Number(p.assignee_id) : null;
    const priority = ['low', 'medium', 'high', 'urgent'].includes(p.priority) ? p.priority : 'medium';
    const info = run(
      `INSERT INTO tasks (title, description, project_id, assignee_id, priority, due_date, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'automation', datetime('now', 'localtime'))`,
      title, render(p.description, data) || null, data.project?.id ?? null, assignee, priority, due,
    );
    data.created_task = { id: Number(info.lastInsertRowid), title };
    return `Created task "${title}"`;
  },

  create_purchase_order(p, data) {
    if (!data.product?.id) throw new Error('this event has no product');
    const result = createReorderPO(data.product.id, { status: p.status === 'ordered' ? 'ordered' : 'draft' });
    data.reorder = { message: result.message };
    if (result.po) data.po = result.po;
    return result.message;
  },

  update_record(p, data) {
    const entity = UPDATABLE[p.entity];
    const allowed = entity?.fields[p.field];
    if (!allowed) throw new Error('that field cannot be changed by automations');
    const id = data[p.entity]?.id;
    if (!id) throw new Error(`this event has no ${p.entity}`);
    const value = render(p.value, data).trim();
    if (!allowed.includes(value)) throw new Error(`"${value}" is not a valid ${p.field}`);
    if (p.entity === 'task' && p.field === 'status') {
      run('UPDATE tasks SET status = ?, completed_at = ?, updated_at = ? WHERE id = ?', value, value === 'done' ? stamp() : null, stamp(), id);
    } else {
      run(`UPDATE ${entity.table} SET ${p.field} = ?, updated_at = ? WHERE id = ?`, value, stamp(), id);
    }
    data[p.entity][p.field] = value;
    return `Set ${p.entity} ${p.field} to "${value}"`;
  },

  async webhook(p, data, rule) {
    const url = render(p.url, data).trim();
    if (!/^https?:\/\//i.test(url)) throw new Error('webhook URL must start with http:// or https://');
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'BizPilot-Automation/1.0' },
      body: JSON.stringify({ rule: rule.name, trigger: data.trigger, sent_at: new Date().toISOString(), data }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`webhook answered HTTP ${res.status}`);
    return `Webhook delivered (HTTP ${res.status})`;
  },
};

const parseJson = (text, fallback) => {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
};

export function parseRule(row) {
  return row && {
    ...row,
    conditions: parseJson(row.conditions, []),
    actions: parseJson(row.actions, []),
    config: parseJson(row.config, {}),
    enabled: !!row.enabled,
  };
}

export function logRun(ruleId, ruleName, trigger, status, message) {
  run(
    'INSERT INTO automation_runs (rule_id, rule_name, trigger, status, message, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ruleId, ruleName, trigger, status, String(message || '').slice(0, 1000), stamp(),
  );
}

/**
 * Evaluates a rule against event data and runs its actions in order. Each action can add
 * data for the next one (e.g. create_purchase_order exposes po.number).
 */
export async function executeRule(ruleRow, eventData, { force = false } = {}) {
  const rule = parseRule(ruleRow);
  const data = JSON.parse(JSON.stringify({ ...baseContext(), ...eventData, trigger: eventData.trigger || rule.trigger }));
  if (!force && !rule.conditions.every(c => evalCondition(c, data))) {
    return { rule: rule.id, name: rule.name, status: 'skipped', messages: ['Conditions not met'] };
  }
  const messages = [];
  let failed = 0;
  for (const action of rule.actions) {
    const handler = ACTION_HANDLERS[action.type];
    try {
      if (!handler) throw new Error('unknown action');
      messages.push(await handler(action, data, rule));
    } catch (err) {
      failed++;
      messages.push(`${action.type.replace(/_/g, ' ')} failed: ${err.message}`);
    }
  }
  const status = failed ? 'error' : 'success';
  run('UPDATE automation_rules SET last_run_at = ?, run_count = run_count + 1 WHERE id = ?', stamp(), rule.id);
  logRun(rule.id, rule.name, data.trigger, status, messages.join(' · ') || 'No actions configured');
  return { rule: rule.id, name: rule.name, status, messages };
}

/** Runs every enabled rule listening to a trigger. */
export async function emit(trigger, payload = {}) {
  await null; // let the caller's synchronous work (and transaction) finish first
  const rules = all('SELECT * FROM automation_rules WHERE enabled = 1 AND trigger = ? ORDER BY id', trigger);
  const results = [];
  for (const rule of rules) results.push(await executeRule(rule, { ...payload, trigger }));
  return results;
}

const pending = new Set();

/** Fire-and-forget emit used by request handlers and jobs. */
export function fire(trigger, payload) {
  const p = emit(trigger, payload)
    .catch(err => console.error(`[automation] ${trigger}:`, err))
    .finally(() => pending.delete(p));
  pending.add(p);
}

/** Resolves once every fired event (including ones fired while waiting) has finished. */
export async function settle() {
  while (pending.size) await Promise.all([...pending]);
}

// ---------------------------------------------------------------------------
// Scheduled rules and rule validation

const clampInt = (v, min, max, fallback) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/** Next run time for schedule.* triggers; config: { hour, weekday (0=Sun), day (1–28) }. */
export function nextRunAt(trigger, config = {}, from = now()) {
  const hour = clampInt(config.hour, 0, 23, 8);
  const d = new Date(from);
  d.setHours(hour, 0, 0, 0);
  if (trigger === 'schedule.daily') {
    if (d <= from) d.setDate(d.getDate() + 1);
  } else if (trigger === 'schedule.weekly') {
    const weekday = clampInt(config.weekday, 0, 6, 1);
    d.setDate(d.getDate() + ((weekday - d.getDay() + 7) % 7));
    if (d <= from) d.setDate(d.getDate() + 7);
  } else if (trigger === 'schedule.monthly') {
    const day = clampInt(config.day, 1, 28, 1);
    d.setDate(day);
    if (d <= from) {
      d.setDate(1);
      d.setMonth(d.getMonth() + 1);
      d.setDate(day);
    }
  } else {
    return null;
  }
  return stamp(d);
}

function cleanAction(a) {
  const def = ACTIONS.find(d => d.type === a?.type);
  if (!def) throw new HttpError(400, 'One of the actions has an unknown type');
  const out = { type: a.type };
  for (const p of def.params) {
    const v = a[p.name];
    const empty = v == null || String(v).trim() === '';
    if (p.required && empty) throw new HttpError(400, `${def.label}: ${p.label} is required`);
    if (!empty) out[p.name] = String(v).slice(0, 20_000);
  }
  if (a.type === 'update_record' && !UPDATABLE[out.entity]?.fields[out.field]) {
    throw new HttpError(400, 'Update a record: choose a record type and field');
  }
  return out;
}

export function validateRule(body, { partial = false } = {}) {
  const out = {};
  if (!partial || 'name' in body) {
    const name = String(body.name ?? '').trim();
    if (!name) throw new HttpError(400, 'Give the rule a name');
    out.name = name.slice(0, 200);
  }
  if ('description' in body) out.description = String(body.description ?? '').trim().slice(0, 1000) || null;
  if (!partial || 'trigger' in body) {
    if (!TRIGGERS.some(t => t.id === body.trigger)) throw new HttpError(400, 'Choose what should trigger this rule');
    out.trigger = body.trigger;
  }
  if (!partial || 'conditions' in body) {
    const list = body.conditions ?? [];
    if (!Array.isArray(list)) throw new HttpError(400, 'Conditions must be a list');
    out.conditions = JSON.stringify(list.map(c => {
      if (!c || typeof c.field !== 'string' || !c.field.trim()) throw new HttpError(400, 'Each condition needs a field');
      if (!OPERATORS.some(([op]) => op === c.op)) throw new HttpError(400, 'A condition has an unknown comparison');
      return { field: c.field.trim(), op: c.op, value: String(c.value ?? '') };
    }));
  }
  if (!partial || 'actions' in body) {
    const list = body.actions ?? [];
    if (!Array.isArray(list) || !list.length) throw new HttpError(400, 'Add at least one action');
    out.actions = JSON.stringify(list.map(cleanAction));
  }
  if ('config' in body) {
    const c = body.config || {};
    out.config = JSON.stringify({ hour: clampInt(c.hour, 0, 23, 8), weekday: clampInt(c.weekday, 0, 6, 1), day: clampInt(c.day, 1, 28, 1) });
  }
  if ('enabled' in body) out.enabled = body.enabled ? 1 : 0;
  return out;
}

/** Installs the starter rules once, on first start. Users can edit or delete them afterwards. */
export function installDefaultRules() {
  if (setting('default_rules_installed') === '1') return;
  tx(() => {
    for (const r of DEFAULT_RULES) {
      run(
        `INSERT INTO automation_rules (name, description, trigger, conditions, actions, config, enabled, next_run_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        r.name, r.description, r.trigger, JSON.stringify(r.conditions || []), JSON.stringify(r.actions),
        JSON.stringify(r.config || {}), r.enabled === false ? 0 : 1, nextRunAt(r.trigger, r.config || {}), stamp(),
      );
    }
    setSetting('default_rules_installed', '1');
  });
}
