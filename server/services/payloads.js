// Builds the data objects that automation rules see for each kind of event.
import { all, get, setting } from '../db.js';
import { daysBetween, formatMoney, round2, today } from '../util.js';
import { businessSummary } from './summary.js';

const plain = row => (row ? { ...row } : null);

export function invoicePayload(id) {
  const invoice = plain(get('SELECT * FROM invoices WHERE id = ?', id));
  if (!invoice) return {};
  const currency = setting('currency');
  const items = all('SELECT description, quantity, unit_price, line_total FROM invoice_items WHERE invoice_id = ? ORDER BY position, id', id);
  invoice.balance = round2(invoice.total - invoice.amount_paid);
  invoice.days_overdue = invoice.due_date < today() ? daysBetween(invoice.due_date, today()) : 0;
  invoice.items_text = items
    .map(i => `• ${i.description} — ${i.quantity} × ${formatMoney(i.unit_price, currency)} = ${formatMoney(i.line_total, currency)}`)
    .join('\n');
  return { invoice, customer: plain(get('SELECT * FROM customers WHERE id = ?', invoice.customer_id)), link: `#/invoices/${id}` };
}

export function customerPayload(id) {
  return { customer: plain(get('SELECT * FROM customers WHERE id = ?', id)), link: `#/customers/${id}` };
}

export function productPayload(id) {
  const product = plain(get('SELECT * FROM products WHERE id = ?', id));
  const supplier = product?.supplier_id ? plain(get('SELECT * FROM suppliers WHERE id = ?', product.supplier_id)) : null;
  return { product, supplier, link: '#/products?low=1' };
}

export function poPayload(id) {
  const po = plain(get('SELECT * FROM purchase_orders WHERE id = ?', id));
  if (!po) return {};
  const currency = setting('currency');
  const items = all('SELECT description, quantity, unit_cost, line_total FROM purchase_order_items WHERE po_id = ? ORDER BY id', id);
  po.items_text = items.map(i => `• ${i.description} — ${i.quantity} × ${formatMoney(i.unit_cost, currency)}`).join('\n');
  return { po, supplier: plain(get('SELECT * FROM suppliers WHERE id = ?', po.supplier_id)), link: `#/purchase-orders/${id}` };
}

export function taskPayload(id) {
  const task = plain(get('SELECT * FROM tasks WHERE id = ?', id));
  if (!task) return {};
  return {
    task,
    assignee: task.assignee_id ? plain(get('SELECT * FROM employees WHERE id = ?', task.assignee_id)) : null,
    project: task.project_id ? plain(get('SELECT * FROM projects WHERE id = ?', task.project_id)) : null,
    link: task.project_id ? `#/tasks?project_id=${task.project_id}` : '#/tasks',
  };
}

export function projectPayload(id) {
  const project = plain(get('SELECT * FROM projects WHERE id = ?', id));
  if (!project) return {};
  return {
    project,
    customer: project.customer_id ? plain(get('SELECT * FROM customers WHERE id = ?', project.customer_id)) : null,
    link: `#/tasks?project_id=${id}`,
  };
}

export function leavePayload(id) {
  const leave = plain(get('SELECT * FROM leave_requests WHERE id = ?', id));
  if (!leave) return {};
  return { leave, employee: plain(get('SELECT * FROM employees WHERE id = ?', leave.employee_id)), link: '#/leave' };
}

export function expensePayload(id) {
  return { expense: plain(get('SELECT * FROM expenses WHERE id = ?', id)), link: '#/expenses' };
}

/** Example data for "test run" of a rule: the most recent matching record. */
export function samplePayload(trigger) {
  const latest = table => get(`SELECT id FROM ${table} ORDER BY id DESC LIMIT 1`)?.id;
  const [kind] = trigger.split('.');
  switch (kind) {
    case 'invoice': {
      const id = latest('invoices');
      if (!id) return null;
      const data = invoicePayload(id);
      return { ...data, payment: { amount: data.invoice.amount_paid || data.invoice.total, method: 'Bank transfer' }, reminder: { number: 1 } };
    }
    case 'customer': {
      const id = latest('customers');
      return id ? { ...customerPayload(id), previous_status: 'lead' } : null;
    }
    case 'product': {
      const id = get('SELECT id FROM products WHERE low_stock_flag = 1 ORDER BY id DESC LIMIT 1')?.id ?? latest('products');
      return id ? productPayload(id) : null;
    }
    case 'po': {
      const id = latest('purchase_orders');
      return id ? poPayload(id) : null;
    }
    case 'task': {
      const id = latest('tasks');
      return id ? taskPayload(id) : null;
    }
    case 'project': {
      const id = latest('projects');
      return id ? projectPayload(id) : null;
    }
    case 'leave': {
      const id = latest('leave_requests');
      return id ? leavePayload(id) : null;
    }
    case 'expense': {
      const id = latest('expenses');
      return id ? expensePayload(id) : null;
    }
    case 'payroll': {
      const run = get('SELECT * FROM payroll_runs ORDER BY id DESC LIMIT 1');
      return run ? { payroll: { ...run }, link: '#/payroll' } : null;
    }
    case 'schedule':
      return { summary: businessSummary(), link: '#/dashboard' };
    default:
      return null;
  }
}
