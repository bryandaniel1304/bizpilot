// Customers, suppliers, products, expenses, employees, projects and tasks (schema-driven CRUD).
import { all, get, run } from '../db.js';
import { crud } from '../crud.js';
import { route } from '../http.js';
import { ROLES } from '../auth.js';
import { HttpError, nextOccurrence, RECURRENCES, stamp, today } from '../util.js';
import { fire } from '../automation/engine.js';
import { adjustStock, checkLowStock } from '../services/inventory.js';
import { customerPayload, expensePayload, projectPayload, taskPayload } from '../services/payloads.js';

const { MANAGERS } = ROLES;

// --- Customers --------------------------------------------------------------

crud('customers', {
  table: 'customers',
  label: 'customer',
  fields: {
    name: { required: true, max: 200 },
    company: { max: 200 },
    email: { type: 'email' },
    phone: { max: 50 },
    address: { max: 500 },
    status: { type: 'enum', values: ['lead', 'prospect', 'active', 'inactive'], default: 'lead' },
    notes: { max: 10_000 },
  },
  select: `SELECT t.*,
    (SELECT COALESCE(SUM(total - amount_paid), 0) FROM invoices WHERE customer_id = t.id AND status IN ('sent', 'overdue')) AS balance,
    (SELECT COALESCE(SUM(amount_paid), 0) FROM invoices WHERE customer_id = t.id) AS lifetime_value,
    (SELECT COUNT(*) FROM invoices WHERE customer_id = t.id) AS invoice_count
    FROM customers t`,
  search: ['t.name', 't.company', 't.email', 't.phone'],
  filters: ['status'],
  orderBy: 't.name COLLATE NOCASE',
  hooks: {
    afterCreate: row => fire('customer.created', customerPayload(row.id)),
    afterUpdate: (row, prev) => {
      if (row.status !== prev.status) fire('customer.status_changed', { ...customerPayload(row.id), previous_status: prev.status });
    },
  },
});

// --- Suppliers --------------------------------------------------------------

crud('suppliers', {
  table: 'suppliers',
  label: 'supplier',
  fields: {
    name: { required: true, max: 200 },
    contact_name: { max: 200 },
    email: { type: 'email' },
    phone: { max: 50 },
    address: { max: 500 },
    notes: { max: 10_000 },
  },
  select: `SELECT t.*, (SELECT COUNT(*) FROM products WHERE supplier_id = t.id) AS product_count,
    (SELECT COUNT(*) FROM purchase_orders WHERE supplier_id = t.id AND status IN ('draft', 'ordered')) AS open_orders
    FROM suppliers t`,
  search: ['t.name', 't.contact_name', 't.email'],
  orderBy: 't.name COLLATE NOCASE',
  roles: { write: MANAGERS },
});

// --- Products ---------------------------------------------------------------

route('GET', '/api/products/categories', () => all("SELECT DISTINCT category FROM products WHERE category IS NOT NULL AND category != '' ORDER BY category").map(r => r.category));

route('POST', '/api/products/:id/adjust', ctx => {
  const qty = Number(ctx.body.qty_change);
  if (!Number.isFinite(qty) || qty === 0) throw new HttpError(400, 'Enter a quantity to add (positive) or remove (negative)');
  const product = get('SELECT * FROM products WHERE id = ?', ctx.params.id);
  if (!product) throw new HttpError(404, 'Product not found');
  if (!product.track_stock) throw new HttpError(400, 'Stock is not tracked for this product');
  const reason = String(ctx.body.reason || '').trim().slice(0, 200) || (qty > 0 ? 'Manual stock increase' : 'Manual stock decrease');
  return adjustStock(product.id, qty, reason, 'manual', null, ctx.user);
}, { roles: MANAGERS });

route('GET', '/api/products/:id/movements', ctx => all(
  `SELECT m.*, u.name AS user_name FROM stock_movements m LEFT JOIN users u ON u.id = m.user_id
   WHERE m.product_id = ? ORDER BY m.id DESC LIMIT 200`,
  ctx.params.id,
));

crud('products', {
  table: 'products',
  label: 'product',
  fields: {
    sku: { max: 64, label: 'SKU' },
    name: { required: true, max: 200 },
    description: { max: 2000 },
    category: { max: 100 },
    unit_price: { type: 'number', min: 0, default: 0, label: 'sale price' },
    cost_price: { type: 'number', min: 0, default: 0, label: 'cost price' },
    stock_qty: { type: 'number', default: 0, createOnly: true, label: 'opening stock' },
    reorder_level: { type: 'number', min: 0, default: 0, label: 'reorder level' },
    reorder_qty: { type: 'number', min: 0, default: 0, label: 'reorder quantity' },
    track_stock: { type: 'bool', default: 1 },
    supplier_id: { type: 'ref', table: 'suppliers', label: 'supplier' },
    active: { type: 'bool', default: 1 },
  },
  select: 'SELECT t.*, s.name AS supplier_name FROM products t LEFT JOIN suppliers s ON s.id = t.supplier_id',
  search: ['t.name', 't.sku', 't.category', 't.description'],
  filters: ['category', 'supplier_id', 'active'],
  where: q => (q.low === '1' ? [['t.track_stock = 1 AND t.reorder_level > 0 AND t.stock_qty <= t.reorder_level']] : []),
  orderBy: 't.active DESC, t.name COLLATE NOCASE',
  roles: { write: MANAGERS },
  hooks: {
    afterCreate: (row, ctx) => {
      if (row.track_stock && row.stock_qty) {
        run(
          "INSERT INTO stock_movements (product_id, qty_change, balance, reason, ref_type, user_id, created_at) VALUES (?, ?, ?, 'Opening stock', 'manual', ?, ?)",
          row.id, row.stock_qty, row.stock_qty, ctx.user.id, stamp(),
        );
      }
      checkLowStock(row.id);
    },
    afterUpdate: row => checkLowStock(row.id),
  },
});

// --- Expenses ---------------------------------------------------------------

route('GET', '/api/expenses/categories', () => all('SELECT DISTINCT category FROM expenses ORDER BY category').map(r => r.category));

const scheduleExpense = (data, prev) => {
  const recurring = data.recurring ?? prev?.recurring ?? 'none';
  const date = data.date ?? prev?.date;
  if (recurring === 'none') data.next_recur_date = null;
  else if (!prev || (data.recurring !== undefined && data.recurring !== prev.recurring) || (data.date !== undefined && data.date !== prev.date)) {
    let next = nextOccurrence(date, recurring);
    while (next <= today()) next = nextOccurrence(next, recurring); // past dates are not back-filled
    data.next_recur_date = next;
  }
  return data;
};

crud('expenses', {
  table: 'expenses',
  label: 'expense',
  titleField: 'category',
  fields: {
    date: { type: 'date', default: () => today() },
    category: { required: true, max: 100 },
    vendor: { max: 200 },
    description: { max: 1000 },
    amount: { type: 'number', min: 0, required: true },
    payment_method: { max: 50 },
    recurring: { type: 'enum', values: RECURRENCES, default: 'none' },
  },
  search: ['t.category', 't.vendor', 't.description'],
  filters: ['category', 'source'],
  where: q => [
    ...(q.from ? [['t.date >= ?', q.from]] : []),
    ...(q.to ? [['t.date <= ?', q.to]] : []),
    ...(q.recurring === '1' ? [["t.recurring != 'none'"]] : []),
  ],
  orderBy: 't.date DESC, t.id DESC',
  hooks: {
    beforeCreate: data => scheduleExpense(data, null),
    afterCreate: row => fire('expense.created', expensePayload(row.id)),
    beforeUpdate: (data, prev) => scheduleExpense(data, prev),
  },
});

// --- Employees --------------------------------------------------------------

crud('employees', {
  table: 'employees',
  label: 'employee',
  fields: {
    name: { required: true, max: 200 },
    email: { type: 'email' },
    phone: { max: 50 },
    position: { max: 100 },
    department: { max: 100 },
    hire_date: { type: 'date', label: 'hire date' },
    salary: { type: 'number', min: 0, default: 0 },
    status: { type: 'enum', values: ['active', 'on_leave', 'terminated'], default: 'active' },
    leave_balance: { type: 'number', default: 20, label: 'leave balance' },
    user_id: { type: 'ref', table: 'users', label: 'user account' },
    notes: { max: 5000 },
  },
  search: ['t.name', 't.email', 't.position', 't.department'],
  filters: ['status', 'department'],
  orderBy: "CASE t.status WHEN 'terminated' THEN 1 ELSE 0 END, t.name COLLATE NOCASE",
  roles: { write: MANAGERS },
  // Staff can see colleagues (for task assignment) but not pay.
  transform: (row, ctx) => {
    if (ctx.user.role === 'staff') delete row.salary;
    return row;
  },
});

// --- Projects ---------------------------------------------------------------

crud('projects', {
  table: 'projects',
  label: 'project',
  fields: {
    name: { required: true, max: 200 },
    customer_id: { type: 'ref', table: 'customers', label: 'customer' },
    status: { type: 'enum', values: ['planning', 'active', 'on_hold', 'completed', 'cancelled'], default: 'active' },
    start_date: { type: 'date', label: 'start date' },
    due_date: { type: 'date', label: 'due date' },
    budget: { type: 'number', min: 0 },
    description: { max: 5000 },
  },
  select: `SELECT t.*, c.name AS customer_name,
    (SELECT COUNT(*) FROM tasks WHERE project_id = t.id) AS task_count,
    (SELECT COUNT(*) FROM tasks WHERE project_id = t.id AND status = 'done') AS tasks_done
    FROM projects t LEFT JOIN customers c ON c.id = t.customer_id`,
  search: ['t.name', 'c.name', 't.description'],
  filters: ['status', 'customer_id'],
  orderBy: "CASE t.status WHEN 'active' THEN 0 WHEN 'planning' THEN 1 WHEN 'on_hold' THEN 2 ELSE 3 END, t.due_date IS NULL, t.due_date",
  hooks: {
    afterUpdate: (row, prev) => {
      if (row.status === 'completed' && prev.status !== 'completed') fire('project.completed', projectPayload(row.id));
    },
  },
});

// --- Tasks ------------------------------------------------------------------

crud('tasks', {
  table: 'tasks',
  label: 'task',
  titleField: 'title',
  fields: {
    title: { required: true, max: 300 },
    description: { max: 10_000 },
    project_id: { type: 'ref', table: 'projects', label: 'project' },
    assignee_id: { type: 'ref', table: 'employees', label: 'assignee' },
    status: { type: 'enum', values: ['todo', 'in_progress', 'review', 'done'], default: 'todo' },
    priority: { type: 'enum', values: ['low', 'medium', 'high', 'urgent'], default: 'medium' },
    due_date: { type: 'date', label: 'due date' },
  },
  select: `SELECT t.*, p.name AS project_name, e.name AS assignee_name FROM tasks t
    LEFT JOIN projects p ON p.id = t.project_id LEFT JOIN employees e ON e.id = t.assignee_id`,
  search: ['t.title', 't.description', 'p.name', 'e.name'],
  filters: ['status', 'project_id', 'assignee_id', 'priority'],
  orderBy: "CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, COALESCE(t.due_date, '9999-12-31'), t.id DESC",
  hooks: {
    beforeCreate: data => {
      if (data.status === 'done') data.completed_at = stamp();
      return data;
    },
    afterCreate: row => fire('task.created', taskPayload(row.id)),
    beforeUpdate: (data, prev) => {
      if (data.status && data.status !== prev.status) data.completed_at = data.status === 'done' ? stamp() : null;
      if (data.due_date !== undefined && data.due_date !== prev.due_date) data.overdue_flag = 0;
      return data;
    },
    afterUpdate: (row, prev) => {
      if (row.status === 'done' && prev.status !== 'done') fire('task.completed', taskPayload(row.id));
    },
  },
});
