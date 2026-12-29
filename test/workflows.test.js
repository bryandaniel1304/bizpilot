// End-to-end business workflows against an in-memory database, including the automations they trigger.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { init } from '../server/app.js';
import { all, get, run, setSetting } from '../server/db.js';
import { settle } from '../server/automation/engine.js';
import { tick } from '../server/automation/scheduler.js';
import { recordPayment, saveInvoice, sendInvoice } from '../server/services/invoices.js';
import { receivePurchaseOrder } from '../server/services/purchasing.js';
import { runPayroll } from '../server/services/payroll.js';
import { addDays, setNow, today } from '../server/util.js';

let admin;
let customer;
let product;
let supplier;

before(() => {
  setNow('2026-10-15T10:00:00');
  init(':memory:');
  setSetting('tax_rate', '10');
  admin = { id: Number(run("INSERT INTO users (name, email, password_hash, role) VALUES ('Admin', 'a@example.com', 'x', 'admin')").lastInsertRowid), name: 'Admin', role: 'admin' };
  supplier = Number(run("INSERT INTO suppliers (name, email) VALUES ('Parts Co', 'parts@example.com')").lastInsertRowid);
  customer = Number(run("INSERT INTO customers (name, email, status) VALUES ('Ada', 'ada@example.com', 'lead')").lastInsertRowid);
  product = Number(run(
    'INSERT INTO products (name, unit_price, cost_price, stock_qty, reorder_level, reorder_qty, supplier_id) VALUES (?, 50, 20, 12, 5, 30, ?)',
    'Widget', supplier,
  ).lastInsertRowid);
});

test('invoice totals, numbering and stock on send', async () => {
  const inv = saveInvoice(null, {
    customer_id: customer,
    items: [{ product_id: product, quantity: 3 }, { description: 'Setup', quantity: 1, unit_price: 99.99 }],
  }, admin);
  assert.equal(inv.number, 'INV-0001');
  assert.equal(inv.status, 'draft');
  assert.equal(inv.subtotal, 249.99);
  assert.equal(inv.tax_total, 25);
  assert.equal(inv.total, 274.99);
  assert.equal(inv.due_date, addDays(today(), 30));
  assert.equal(get('SELECT stock_qty FROM products WHERE id = ?', product).stock_qty, 12, 'drafts do not move stock');

  sendInvoice(inv.id, admin);
  assert.equal(get('SELECT stock_qty FROM products WHERE id = ?', product).stock_qty, 9);
  await settle();
  const email = get("SELECT * FROM outbox WHERE subject LIKE 'Invoice INV-0001%'");
  assert.ok(email, 'the "Email invoices to customers" rule queued an email');
  assert.equal(email.to_addr, 'ada@example.com');
  assert.match(email.body, /Widget — 3 × \$50\.00/);
});

test('low stock drafts a purchase order once, and receiving it restocks', async () => {
  const inv = saveInvoice(null, { customer_id: customer, status: 'sent', items: [{ product_id: product, quantity: 5 }] }, admin);
  assert.equal(inv.status, 'sent');
  await settle();
  assert.equal(get('SELECT stock_qty FROM products WHERE id = ?', product).stock_qty, 4);
  const pos = all('SELECT * FROM purchase_orders');
  assert.equal(pos.length, 1);
  assert.equal(pos[0].auto_generated, 1);
  assert.equal(get('SELECT quantity FROM purchase_order_items WHERE po_id = ?', pos[0].id).quantity, 30);
  assert.ok(get("SELECT 1 FROM notifications WHERE title = 'Low stock: Widget'"));

  // Selling more while the order is open must not create a duplicate order.
  saveInvoice(null, { customer_id: customer, status: 'sent', items: [{ product_id: product, quantity: 1 }] }, admin);
  await tick();
  assert.equal(all('SELECT * FROM purchase_orders').length, 1);

  receivePurchaseOrder(pos[0].id, admin);
  await settle();
  assert.equal(get('SELECT stock_qty FROM products WHERE id = ?', product).stock_qty, 33);
  assert.equal(get('SELECT low_stock_flag FROM products WHERE id = ?', product).low_stock_flag, 0);
  assert.ok(get("SELECT 1 FROM expenses WHERE category = 'Inventory' AND amount = 600"), 'receipt books the cost');
});

test('payment marks the invoice paid and activates the customer', async () => {
  const inv = get("SELECT * FROM invoices WHERE number = 'INV-0001'");
  recordPayment(inv.id, { amount: 100 }, admin);
  assert.equal(get('SELECT status FROM invoices WHERE id = ?', inv.id).status, 'sent');
  assert.throws(() => recordPayment(inv.id, { amount: 1000 }, admin), /more than the balance/);
  const paid = recordPayment(inv.id, {}, admin);
  assert.equal(paid.status, 'paid');
  assert.equal(paid.balance, 0);
  await settle();
  assert.equal(get('SELECT status FROM customers WHERE id = ?', customer).status, 'active');
  assert.ok(get("SELECT 1 FROM outbox WHERE subject = 'Payment received for INV-0001'"));
});

test('scheduler marks overdue invoices and sends reminders on an interval', async () => {
  const inv = get("SELECT * FROM invoices WHERE number = 'INV-0002'");
  setNow(`${addDays(inv.due_date, 1)}T09:00:00`);
  await tick();
  assert.equal(get('SELECT status FROM invoices WHERE id = ?', inv.id).status, 'overdue');
  const reminders = () => all("SELECT * FROM outbox WHERE subject = 'Reminder: invoice INV-0002 is overdue'").length;
  assert.equal(reminders(), 1);
  assert.ok(get("SELECT 1 FROM notifications WHERE title = 'Invoice INV-0002 is overdue'"));

  await tick();
  assert.equal(reminders(), 1, 'no second reminder before the interval');
  setNow(`${addDays(inv.due_date, 8)}T09:00:00`);
  await tick();
  assert.equal(reminders(), 2);
  setNow('2026-10-15T10:00:00');
});

test('recurring invoices generate on schedule and are sent automatically', async () => {
  const template = saveInvoice(null, {
    customer_id: customer, issue_date: '2026-09-15', due_date: '2026-09-29', recurring: 'monthly',
    items: [{ description: 'Support plan', quantity: 1, unit_price: 200 }],
  }, admin);
  assert.equal(template.next_recur_date, '2026-10-15');
  await tick();
  const child = get('SELECT * FROM invoices WHERE parent_id = ?', template.id);
  assert.ok(child, 'a copy was generated');
  assert.equal(child.issue_date, '2026-10-15');
  assert.equal(child.due_date, '2026-10-29');
  assert.equal(child.status, 'sent');
  assert.equal(child.total, 220);
  assert.equal(get('SELECT next_recur_date FROM invoices WHERE id = ?', template.id).next_recur_date, '2026-11-15');
  await tick();
  assert.equal(all('SELECT * FROM invoices WHERE parent_id = ?', template.id).length, 1, 'not generated twice');
});

test('payroll books one expense and refuses to run twice', async () => {
  run("INSERT INTO employees (name, salary, status) VALUES ('Bo', 60000, 'active'), ('Cy', 48000, 'active'), ('Ex', 90000, 'terminated')");
  const result = runPayroll('2026-10', admin);
  assert.equal(result.employee_count, 2);
  assert.equal(result.total_gross, 9000);
  assert.ok(get("SELECT 1 FROM expenses WHERE source = 'payroll' AND amount = 9000"));
  assert.throws(() => runPayroll('2026-10', admin), /already been run/);
});

test('rule failures are logged without stopping other actions', async () => {
  run(`INSERT INTO automation_rules (name, trigger, conditions, actions) VALUES ('Broken', 'customer.created', '[]', ?)`,
    JSON.stringify([{ type: 'email', to: '{{customer.email}}', subject: 'x' }, { type: 'notify', title: 'Still runs' }]));
  const { fire } = await import('../server/automation/engine.js');
  const id = Number(run("INSERT INTO customers (name) VALUES ('No Email')").lastInsertRowid);
  const { customerPayload } = await import('../server/services/payloads.js');
  fire('customer.created', customerPayload(id));
  await settle();
  const runRow = get("SELECT * FROM automation_runs WHERE rule_name = 'Broken'");
  assert.equal(runRow.status, 'error');
  assert.match(runRow.message, /no recipient/);
  assert.ok(get("SELECT 1 FROM notifications WHERE title = 'Still runs'"));
  assert.ok(get("SELECT 1 FROM tasks WHERE title = 'Follow up with No Email' AND source = 'automation'"), 'default follow-up rule created a task');
});
