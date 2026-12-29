// Dashboard, search, reports, notifications, outbox, settings, users and the activity log.
import { all, DEFAULT_SETTINGS, get, getSettings, logActivity, run, setting, tx } from '../db.js';
import { route, RawResponse } from '../http.js';
import { hashPassword, publicUser, ROLES, validatePassword } from '../auth.js';
import { isEmail } from '../crud.js';
import { addMonths, daysBetween, HttpError, isDate, round2, stamp, toCsv, today } from '../util.js';
import { businessSummary } from '../services/summary.js';
import { processOutbox, queueEmail, smtpConfig } from '../automation/mailer.js';
import { companyInfo } from './auth.js';

const { MANAGERS, ADMIN } = ROLES;

// --- Dashboard --------------------------------------------------------------

route('GET', '/api/dashboard', ({ user }) => {
  const t = today();
  const isStaff = user.role === 'staff';
  const summary = businessSummary();
  const months = [];
  for (let i = 5; i >= 0; i--) months.push(addMonths(`${t.slice(0, 7)}-01`, -i).slice(0, 7));
  const since = `${months[0]}-01`;
  const byMonth = rows => Object.fromEntries(rows.map(r => [r.m, r.v]));
  const collected = byMonth(all('SELECT substr(paid_at, 1, 7) AS m, SUM(amount) AS v FROM payments WHERE paid_at BETWEEN ? AND ? GROUP BY m', since, t));
  const spent = byMonth(all('SELECT substr(date, 1, 7) AS m, SUM(amount) AS v FROM expenses WHERE date BETWEEN ? AND ? GROUP BY m', since, t));
  const monthly = months.map(m => ({ month: m, collected: round2(collected[m] || 0), expenses: round2(spent[m] || 0) }));

  if (isStaff) {
    for (const k of ['revenue_month', 'invoiced_month', 'expenses_month', 'profit_month', 'outstanding', 'overdue_amount']) delete summary[k];
  }
  return {
    summary,
    monthly: isStaff ? null : monthly,
    overdueInvoices: isStaff ? [] : all(
      `SELECT i.id, i.number, i.due_date, ROUND(i.total - i.amount_paid, 2) AS balance, c.name AS customer_name
       FROM invoices i JOIN customers c ON c.id = i.customer_id WHERE i.status = 'overdue' ORDER BY i.due_date LIMIT 6`,
    ),
    lowStock: all(
      `SELECT id, name, sku, stock_qty, reorder_level FROM products
       WHERE active = 1 AND track_stock = 1 AND reorder_level > 0 AND stock_qty <= reorder_level ORDER BY stock_qty - reorder_level LIMIT 6`,
    ),
    tasks: all(
      `SELECT t.id, t.title, t.due_date, t.priority, t.status, e.name AS assignee_name, p.name AS project_name
       FROM tasks t LEFT JOIN employees e ON e.id = t.assignee_id LEFT JOIN projects p ON p.id = t.project_id
       WHERE t.status != 'done' ORDER BY t.due_date IS NULL, t.due_date, t.id LIMIT 7`,
    ),
    pendingLeave: all(
      `SELECT l.id, l.type, l.start_date, l.end_date, l.days, e.name AS employee_name
       FROM leave_requests l JOIN employees e ON e.id = l.employee_id WHERE l.status = 'pending' ORDER BY l.start_date LIMIT 5`,
    ),
    runs: isStaff ? [] : all('SELECT * FROM automation_runs ORDER BY id DESC LIMIT 8'),
    lastTick: setting('last_tick_at') || null,
  };
});

// --- Global search ----------------------------------------------------------

route('GET', '/api/search', ({ query, user }) => {
  const q = String(query.q || '').trim();
  if (q.length < 2) return [];
  const like = `%${q}%`;
  const results = [
    ...all('SELECT id, name AS title, company AS subtitle FROM customers WHERE name LIKE ? OR company LIKE ? OR email LIKE ? LIMIT 5', like, like, like)
      .map(r => ({ ...r, type: 'Customer', link: `#/customers/${r.id}` })),
    ...all('SELECT i.id, i.number AS title, c.name AS subtitle FROM invoices i JOIN customers c ON c.id = i.customer_id WHERE i.number LIKE ? OR c.name LIKE ? ORDER BY i.id DESC LIMIT 5', like, like)
      .map(r => ({ ...r, type: 'Invoice', link: `#/invoices/${r.id}` })),
    ...all('SELECT id, name AS title, sku AS subtitle FROM products WHERE name LIKE ? OR sku LIKE ? LIMIT 5', like, like)
      .map(r => ({ ...r, type: 'Product', link: `#/products?q=${encodeURIComponent(r.title)}` })),
    ...all('SELECT id, title, status AS subtitle FROM tasks WHERE title LIKE ? ORDER BY id DESC LIMIT 5', like)
      .map(r => ({ ...r, type: 'Task', link: '#/tasks' })),
    ...all('SELECT id, name AS title, position AS subtitle FROM employees WHERE name LIKE ? OR email LIKE ? LIMIT 5', like, like)
      .map(r => ({ ...r, type: 'Employee', link: `#/employees?q=${encodeURIComponent(r.title)}` })),
    ...all('SELECT id, name AS title, status AS subtitle FROM projects WHERE name LIKE ? LIMIT 5', like)
      .map(r => ({ ...r, type: 'Project', link: `#/tasks?project_id=${r.id}` })),
  ];
  if (user.role !== 'staff') {
    results.push(...all('SELECT po.id, po.number AS title, s.name AS subtitle FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id WHERE po.number LIKE ? OR s.name LIKE ? LIMIT 5', like, like)
      .map(r => ({ ...r, type: 'Purchase order', link: `#/purchase-orders/${r.id}` })));
  }
  return results;
});

// --- Reports ----------------------------------------------------------------

function period(query) {
  const t = today();
  const from = isDate(query.from) ? query.from : `${addMonths(t, -11).slice(0, 7)}-01`;
  const to = isDate(query.to) ? query.to : t;
  if (to < from) throw new HttpError(400, 'The end date is before the start date');
  return { from, to };
}

const REPORTS = {
  'profit-loss': {
    title: 'Profit & loss',
    columns: [
      { key: 'month', label: 'Month' }, { key: 'invoiced', label: 'Invoiced (excl. tax)' }, { key: 'collected', label: 'Collected' },
      { key: 'expenses', label: 'Expenses' }, { key: 'profit', label: 'Net (collected − expenses)' },
    ],
    rows({ from, to }) {
      const map = rows => Object.fromEntries(rows.map(r => [r.m, r.v]));
      const invoiced = map(all("SELECT substr(issue_date, 1, 7) AS m, SUM(subtotal) AS v FROM invoices WHERE status NOT IN ('draft', 'void') AND issue_date BETWEEN ? AND ? GROUP BY m", from, to));
      const collected = map(all('SELECT substr(paid_at, 1, 7) AS m, SUM(amount) AS v FROM payments WHERE paid_at BETWEEN ? AND ? GROUP BY m', from, to));
      const expenses = map(all('SELECT substr(date, 1, 7) AS m, SUM(amount) AS v FROM expenses WHERE date BETWEEN ? AND ? GROUP BY m', from, to));
      const rows = [];
      for (let m = `${from.slice(0, 7)}-01`; m.slice(0, 7) <= to.slice(0, 7); m = addMonths(m, 1)) {
        const key = m.slice(0, 7);
        const c = round2(collected[key] || 0);
        const e = round2(expenses[key] || 0);
        rows.push({ month: key, invoiced: round2(invoiced[key] || 0), collected: c, expenses: e, profit: round2(c - e) });
      }
      return rows;
    },
  },
  'sales-by-customer': {
    title: 'Sales by customer',
    columns: [
      { key: 'customer', label: 'Customer' }, { key: 'invoices', label: 'Invoices' }, { key: 'invoiced', label: 'Invoiced' },
      { key: 'paid', label: 'Paid' }, { key: 'outstanding', label: 'Outstanding' },
    ],
    rows: ({ from, to }) => all(
      `SELECT c.name AS customer, COUNT(i.id) AS invoices, ROUND(SUM(i.total), 2) AS invoiced, ROUND(SUM(i.amount_paid), 2) AS paid,
              ROUND(SUM(i.total - i.amount_paid), 2) AS outstanding
       FROM invoices i JOIN customers c ON c.id = i.customer_id
       WHERE i.status NOT IN ('draft', 'void') AND i.issue_date BETWEEN ? AND ?
       GROUP BY c.id ORDER BY invoiced DESC`,
      from, to,
    ),
  },
  'sales-by-product': {
    title: 'Sales by product',
    columns: [{ key: 'item', label: 'Product / service' }, { key: 'quantity', label: 'Quantity' }, { key: 'revenue', label: 'Revenue (excl. tax)' }],
    rows: ({ from, to }) => all(
      `SELECT COALESCE(p.name, ii.description) AS item, ROUND(SUM(ii.quantity), 2) AS quantity, ROUND(SUM(ii.line_total), 2) AS revenue
       FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id LEFT JOIN products p ON p.id = ii.product_id
       WHERE i.status NOT IN ('draft', 'void') AND i.issue_date BETWEEN ? AND ?
       GROUP BY COALESCE(CAST(ii.product_id AS TEXT), ii.description) ORDER BY revenue DESC`,
      from, to,
    ),
  },
  'expenses-by-category': {
    title: 'Expenses by category',
    columns: [{ key: 'category', label: 'Category' }, { key: 'count', label: 'Entries' }, { key: 'total', label: 'Total' }],
    rows: ({ from, to }) => all(
      'SELECT category, COUNT(*) AS count, ROUND(SUM(amount), 2) AS total FROM expenses WHERE date BETWEEN ? AND ? GROUP BY category ORDER BY total DESC',
      from, to,
    ),
  },
  'receivables-aging': {
    title: 'Receivables aging',
    dated: false,
    columns: [
      { key: 'customer', label: 'Customer' }, { key: 'current', label: 'Not yet due' }, { key: 'd30', label: '1–30 days' },
      { key: 'd60', label: '31–60 days' }, { key: 'd90', label: '61–90 days' }, { key: 'older', label: '90+ days' }, { key: 'total', label: 'Total' },
    ],
    rows() {
      const t = today();
      const byCustomer = new Map();
      for (const inv of all(
        `SELECT c.name AS customer, i.due_date, i.total - i.amount_paid AS balance FROM invoices i JOIN customers c ON c.id = i.customer_id
         WHERE i.status IN ('sent', 'overdue')`,
      )) {
        const row = byCustomer.get(inv.customer) || { customer: inv.customer, current: 0, d30: 0, d60: 0, d90: 0, older: 0, total: 0 };
        const late = daysBetween(inv.due_date, t);
        const bucket = late <= 0 ? 'current' : late <= 30 ? 'd30' : late <= 60 ? 'd60' : late <= 90 ? 'd90' : 'older';
        row[bucket] = round2(row[bucket] + inv.balance);
        row.total = round2(row.total + inv.balance);
        byCustomer.set(inv.customer, row);
      }
      return [...byCustomer.values()].sort((a, b) => b.total - a.total);
    },
  },
  'inventory-value': {
    title: 'Inventory value',
    dated: false,
    columns: [
      { key: 'sku', label: 'SKU' }, { key: 'name', label: 'Product' }, { key: 'stock_qty', label: 'In stock' },
      { key: 'cost_price', label: 'Unit cost' }, { key: 'cost_value', label: 'Value at cost' }, { key: 'retail_value', label: 'Value at sale price' },
    ],
    rows: () => all(
      `SELECT sku, name, stock_qty, cost_price, ROUND(stock_qty * cost_price, 2) AS cost_value, ROUND(stock_qty * unit_price, 2) AS retail_value
       FROM products WHERE track_stock = 1 AND active = 1 ORDER BY cost_value DESC`,
    ),
  },
};

route('GET', '/api/reports/:name', ({ params, query }) => {
  const report = REPORTS[params.name];
  if (!report) throw new HttpError(404, 'Unknown report');
  const range = period(query);
  const rows = report.rows(range);
  if (query.format === 'csv') {
    const filename = `${params.name}${report.dated === false ? `-${today()}` : `-${range.from}-to-${range.to}`}.csv`;
    return new RawResponse(toCsv(rows, report.columns), 'text/csv; charset=utf-8', { 'Content-Disposition': `attachment; filename="${filename}"` });
  }
  return { title: report.title, columns: report.columns, rows, ...range, dated: report.dated !== false };
}, { roles: MANAGERS });

// --- Notifications ----------------------------------------------------------

route('GET', '/api/notifications', ({ user }) => ({
  unread: get('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND is_read = 0', user.id).c,
  items: all('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 40', user.id),
}));

route('POST', '/api/notifications/read-all', ({ user }) => {
  run('UPDATE notifications SET is_read = 1 WHERE user_id = ?', user.id);
  return { ok: true };
});

route('POST', '/api/notifications/:id/read', ({ params, user }) => {
  run('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?', params.id, user.id);
  return { ok: true };
});

// --- Email outbox -----------------------------------------------------------

route('GET', '/api/outbox', ({ query }) => ({
  smtpConfigured: !!smtpConfig(),
  counts: Object.fromEntries(all('SELECT status, COUNT(*) AS c FROM outbox GROUP BY status').map(r => [r.status, r.c])),
  items: all(
    `SELECT o.*, r.name AS rule_name FROM outbox o LEFT JOIN automation_rules r ON r.id = o.rule_id
     ${query.status ? 'WHERE o.status = ?' : ''} ORDER BY o.id DESC LIMIT 300`,
    ...(query.status ? [query.status] : []),
  ),
}), { roles: MANAGERS });

route('POST', '/api/outbox/process', () => processOutbox({ limit: 100 }), { roles: MANAGERS });

route('POST', '/api/outbox/:id/retry', async ({ params }) => {
  const msg = get('SELECT * FROM outbox WHERE id = ?', params.id);
  if (!msg) throw new HttpError(404, 'Email not found');
  run("UPDATE outbox SET status = 'queued', attempts = 0, error = NULL WHERE id = ?", msg.id);
  await processOutbox();
  return get('SELECT * FROM outbox WHERE id = ?', msg.id);
}, { roles: MANAGERS });

route('DELETE', '/api/outbox/:id', ({ params }) => {
  run('DELETE FROM outbox WHERE id = ?', params.id);
  return { ok: true };
}, { roles: MANAGERS });

// --- Settings ---------------------------------------------------------------

const PASSWORD_MASK = '••••••••';
const NUMERIC_SETTINGS = ['tax_rate', 'payment_terms_days', 'reminder_interval_days', 'max_reminders', 'payroll_day', 'scheduler_interval_sec', 'smtp_port'];

route('GET', '/api/settings', () => {
  const s = getSettings();
  const out = Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map(k => [k, s[k]]));
  out.smtp_pass = s.smtp_pass ? PASSWORD_MASK : '';
  return out;
}, { roles: ADMIN });

route('PUT', '/api/settings', ({ body, user }) => {
  const changes = {};
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (!(key in body)) continue;
    let v = body[key];
    if (typeof v === 'boolean') v = v ? '1' : '0';
    v = String(v ?? '').trim();
    if (key === 'smtp_pass' && v === PASSWORD_MASK) continue;
    if (NUMERIC_SETTINGS.includes(key) && v !== '' && (!Number.isFinite(Number(v)) || Number(v) < 0)) {
      throw new HttpError(400, `${key.replace(/_/g, ' ')} must be a positive number`);
    }
    if (key === 'currency' && !/^[A-Z]{3}$/.test(v)) throw new HttpError(400, 'Currency must be a 3-letter code such as USD or EUR');
    if (['company_email', 'smtp_from'].includes(key) && v && !isEmail(v)) throw new HttpError(400, `${key.replace(/_/g, ' ')} must be a valid email`);
    if (key === 'scheduler_interval_sec' && v && Number(v) < 10) throw new HttpError(400, 'The scheduler interval must be at least 10 seconds');
    changes[key] = v.slice(0, 5000);
  }
  tx(() => {
    for (const [k, v] of Object.entries(changes)) {
      run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, v);
    }
  });
  logActivity(user, 'updated', 'settings', null, Object.keys(changes).join(', '));
  return { ok: true, company: companyInfo() };
}, { roles: ADMIN });

route('POST', '/api/settings/test-email', async ({ body, user }) => {
  const to = String(body.to || user.email).trim();
  if (!isEmail(to)) throw new HttpError(400, 'Enter a valid email address');
  const id = queueEmail(to, `Test email from ${setting('company_name')}`, 'If you can read this, email delivery from BizPilot is working.');
  await processOutbox();
  return get('SELECT * FROM outbox WHERE id = ?', id);
}, { roles: ADMIN });

// --- Users ------------------------------------------------------------------

const activeAdmins = () => get("SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND active = 1").c;

route('GET', '/api/users', () => all(
  `SELECT u.id, u.name, u.email, u.role, u.active, u.last_login_at, u.created_at, e.id AS employee_id
   FROM users u LEFT JOIN employees e ON e.user_id = u.id ORDER BY u.active DESC, u.name COLLATE NOCASE`,
), { roles: ADMIN });

route('GET', '/api/users/options', () => all('SELECT id, name, email FROM users WHERE active = 1 ORDER BY name COLLATE NOCASE'), { roles: MANAGERS });

function cleanUser(body, partial) {
  const out = {};
  if (!partial || 'name' in body) {
    out.name = String(body.name || '').trim();
    if (!out.name) throw new HttpError(400, 'Enter a name');
  }
  if (!partial || 'email' in body) {
    out.email = String(body.email || '').trim();
    if (!isEmail(out.email)) throw new HttpError(400, 'Enter a valid email address');
  }
  if (!partial || 'role' in body) {
    if (!ROLES.ALL.includes(body.role)) throw new HttpError(400, 'Choose a role');
    out.role = body.role;
  }
  if ('active' in body) out.active = body.active === true || body.active === 1 || body.active === '1' ? 1 : 0;
  if (body.password) {
    validatePassword(body.password);
    out.password_hash = hashPassword(body.password);
  } else if (!partial) {
    throw new HttpError(400, 'Set a password (at least 8 characters)');
  }
  return out;
}

route('POST', '/api/users', ({ body, user }) => {
  const data = cleanUser(body, false);
  const id = Number(run('INSERT INTO users (name, email, role, password_hash, active) VALUES (?, ?, ?, ?, ?)',
    data.name, data.email, data.role, data.password_hash, data.active ?? 1).lastInsertRowid);
  logActivity(user, 'created', 'user', id, `${data.email} (${data.role})`);
  return publicUser(get('SELECT * FROM users WHERE id = ?', id));
}, { roles: ADMIN });

route('PUT', '/api/users/:id', ({ params, body, user }) => {
  const target = get('SELECT * FROM users WHERE id = ?', params.id);
  if (!target) throw new HttpError(404, 'User not found');
  const data = cleanUser(body, true);
  const losesAdmin = target.role === 'admin' && target.active && ((data.role && data.role !== 'admin') || data.active === 0);
  if (losesAdmin && activeAdmins() <= 1) throw new HttpError(400, 'There must always be at least one active admin');
  if (target.id === user.id && data.active === 0) throw new HttpError(400, 'You cannot deactivate your own account');
  const cols = Object.keys(data);
  if (cols.length) run(`UPDATE users SET ${cols.map(c => `${c} = ?`).join(', ')} WHERE id = ?`, ...cols.map(c => data[c]), target.id);
  if (data.active === 0 || data.password_hash) run('DELETE FROM sessions WHERE user_id = ? AND user_id != ?', target.id, user.id);
  logActivity(user, 'updated', 'user', target.id, target.email);
  return publicUser(get('SELECT * FROM users WHERE id = ?', target.id));
}, { roles: ADMIN });

route('DELETE', '/api/users/:id', ({ params, user }) => {
  const target = get('SELECT * FROM users WHERE id = ?', params.id);
  if (!target) throw new HttpError(404, 'User not found');
  if (target.id === user.id) throw new HttpError(400, 'You cannot delete your own account');
  if (target.role === 'admin' && target.active && activeAdmins() <= 1) throw new HttpError(400, 'There must always be at least one active admin');
  run('DELETE FROM users WHERE id = ?', target.id);
  logActivity(user, 'deleted', 'user', target.id, target.email);
  return { ok: true };
}, { roles: ADMIN });

// --- Activity log -----------------------------------------------------------

route('GET', '/api/activity', ({ query }) => all(
  `SELECT * FROM activity_log ${query.entity ? 'WHERE entity = ?' : ''} ORDER BY id DESC LIMIT ?`,
  ...(query.entity ? [query.entity] : []), Math.min(Number(query.limit) || 300, 2000),
), { roles: MANAGERS });

route('GET', '/api/health', () => ({ ok: true, time: stamp() }), { auth: false });
