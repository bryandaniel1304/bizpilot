// Invoices: totals, numbering, stock effects, payments and recurring billing.
import { all, get, getSettings, logActivity, nextNumber, run, setting, tx } from '../db.js';
import { cleanInput } from '../crud.js';
import { addDays, daysBetween, HttpError, nextOccurrence, RECURRENCES, round2, stamp, today } from '../util.js';
import { fire } from '../automation/engine.js';
import { adjustStock } from './inventory.js';
import { invoicePayload } from './payloads.js';

const FIELDS = {
  customer_id: { type: 'ref', table: 'customers', label: 'customer', required: true },
  issue_date: { type: 'date', label: 'issue date' },
  due_date: { type: 'date', label: 'due date' },
  tax_rate: { type: 'number', min: 0, label: 'tax rate' },
  recurring: { type: 'enum', values: RECURRENCES, default: 'none' },
  notes: { max: 5000 },
};

export function invoiceTotals(items, taxRate) {
  const lines = items.map((it, position) => {
    const quantity = round2(it.quantity);
    const unit_price = round2(it.unit_price);
    return { ...it, quantity, unit_price, line_total: round2(quantity * unit_price), position };
  });
  const subtotal = round2(lines.reduce((sum, l) => sum + l.line_total, 0));
  const tax_total = round2((subtotal * (Number(taxRate) || 0)) / 100);
  return { lines, subtotal, tax_total, total: round2(subtotal + tax_total) };
}

export function cleanItems(items) {
  if (!Array.isArray(items) || !items.length) throw new HttpError(400, 'Add at least one line item');
  return items.map((it, i) => {
    const productId = it.product_id ? Number(it.product_id) : null;
    const product = productId ? get('SELECT * FROM products WHERE id = ?', productId) : null;
    if (productId && !product) throw new HttpError(400, `Line ${i + 1}: product not found`);
    const description = String(it.description ?? '').trim() || product?.name || '';
    if (!description) throw new HttpError(400, `Line ${i + 1}: add a description`);
    const quantity = Number(it.quantity);
    if (!(quantity > 0)) throw new HttpError(400, `Line ${i + 1}: quantity must be more than zero`);
    const unit_price = it.unit_price === '' || it.unit_price == null ? product?.unit_price ?? 0 : Number(it.unit_price);
    if (!Number.isFinite(unit_price) || unit_price < 0) throw new HttpError(400, `Line ${i + 1}: price must be zero or more`);
    return { product_id: product?.id ?? null, description: description.slice(0, 500), quantity, unit_price };
  });
}

/** Removes (sign = -1) or restores (sign = +1) stock for tracked products on the invoice. */
function applyStock(invoiceId, sign, user) {
  const inv = get('SELECT number FROM invoices WHERE id = ?', invoiceId);
  for (const item of all('SELECT product_id, quantity FROM invoice_items WHERE invoice_id = ? AND product_id IS NOT NULL', invoiceId)) {
    adjustStock(item.product_id, sign * item.quantity, sign < 0 ? `Sold on ${inv.number}` : `Returned from ${inv.number}`, 'invoice', invoiceId, user);
  }
  run('UPDATE invoices SET stock_applied = ? WHERE id = ?', sign < 0 ? 1 : 0, invoiceId);
}

function insertItems(invoiceId, lines) {
  for (const l of lines) {
    run(
      'INSERT INTO invoice_items (invoice_id, product_id, description, quantity, unit_price, line_total, position) VALUES (?, ?, ?, ?, ?, ?, ?)',
      invoiceId, l.product_id, l.description, l.quantity, l.unit_price, l.line_total, l.position,
    );
  }
}

export function getInvoice(id) {
  const invoice = get(
    `SELECT i.*, c.name AS customer_name, c.company AS customer_company, c.email AS customer_email, c.phone AS customer_phone,
            c.address AS customer_address, p.number AS parent_number
     FROM invoices i JOIN customers c ON c.id = i.customer_id LEFT JOIN invoices p ON p.id = i.parent_id WHERE i.id = ?`,
    id,
  );
  if (!invoice) throw new HttpError(404, 'That invoice no longer exists');
  return {
    ...invoice,
    balance: round2(invoice.total - invoice.amount_paid),
    items: all('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY position, id', id),
    payments: all('SELECT * FROM payments WHERE invoice_id = ? ORDER BY paid_at, id', id),
    generated: all('SELECT id, number, issue_date, status, total FROM invoices WHERE parent_id = ? ORDER BY issue_date DESC', id),
  };
}

/** Creates (id = null) or updates an invoice. body.status === 'sent' sends a new invoice straight away. */
export function saveInvoice(id, body, user) {
  const existing = id ? get('SELECT * FROM invoices WHERE id = ?', id) : null;
  if (id && !existing) throw new HttpError(404, 'That invoice no longer exists');
  if (existing && ['paid', 'void'].includes(existing.status)) throw new HttpError(400, 'Paid and void invoices cannot be edited');

  const s = getSettings();
  const input = cleanInput(FIELDS, body, { partial: !!existing });
  const merged = { ...existing, ...input };
  merged.issue_date ||= today();
  merged.due_date ||= addDays(merged.issue_date, Number(s.payment_terms_days) || 0);
  if (merged.tax_rate == null) merged.tax_rate = Number(s.tax_rate) || 0;
  if (merged.due_date < merged.issue_date) throw new HttpError(400, 'Due date cannot be before the issue date');

  const items = body.items !== undefined
    ? cleanItems(body.items)
    : all('SELECT product_id, description, quantity, unit_price FROM invoice_items WHERE invoice_id = ? ORDER BY position', id);
  const { lines, subtotal, tax_total, total } = invoiceTotals(items, merged.tax_rate);
  if (existing && total < existing.amount_paid) throw new HttpError(400, 'The new total is less than what has already been paid');

  let nextRecur = merged.recurring === 'none' ? null : existing?.next_recur_date;
  if (merged.recurring !== 'none' && (!existing || existing.recurring !== merged.recurring || !nextRecur)) {
    nextRecur = nextOccurrence(merged.issue_date, merged.recurring);
  }
  let status = existing?.status ?? 'draft';
  if (status === 'overdue' && merged.due_date >= today()) status = 'sent';

  const invoiceId = tx(() => {
    let rowId = id;
    if (existing) {
      if (existing.stock_applied) applyStock(id, +1, user);
      run(
        `UPDATE invoices SET customer_id = ?, issue_date = ?, due_date = ?, tax_rate = ?, recurring = ?, next_recur_date = ?, notes = ?,
         subtotal = ?, tax_total = ?, total = ?, status = ?, updated_at = ? WHERE id = ?`,
        merged.customer_id, merged.issue_date, merged.due_date, merged.tax_rate, merged.recurring, nextRecur, merged.notes,
        subtotal, tax_total, total, status, stamp(), id,
      );
      run('DELETE FROM invoice_items WHERE invoice_id = ?', id);
    } else {
      rowId = Number(run(
        `INSERT INTO invoices (number, customer_id, issue_date, due_date, tax_rate, recurring, next_recur_date, notes, subtotal, tax_total, total, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        nextNumber('invoices', s.invoice_prefix || 'INV-'), merged.customer_id, merged.issue_date, merged.due_date, merged.tax_rate,
        merged.recurring, nextRecur, merged.notes ?? null, subtotal, tax_total, total, stamp(),
      ).lastInsertRowid);
    }
    insertItems(rowId, lines);
    if (existing?.stock_applied) applyStock(rowId, -1, user);
    return rowId;
  });

  const number = get('SELECT number FROM invoices WHERE id = ?', invoiceId).number;
  logActivity(user, existing ? 'updated' : 'created', 'invoice', invoiceId, number);
  if (!existing) {
    fire('invoice.created', invoicePayload(invoiceId));
    if (body.status === 'sent') return sendInvoice(invoiceId, user);
  }
  return getInvoice(invoiceId);
}

/** Marks an invoice as sent (taking stock out on first send) and fires invoice.sent. Also used to re-send. */
export function sendInvoice(id, user) {
  const inv = get('SELECT * FROM invoices WHERE id = ?', id);
  if (!inv) throw new HttpError(404, 'That invoice no longer exists');
  if (['paid', 'void'].includes(inv.status)) throw new HttpError(400, `This invoice is ${inv.status}`);
  tx(() => {
    if (inv.status === 'draft') {
      run("UPDATE invoices SET status = ?, sent_at = ?, updated_at = ? WHERE id = ?", inv.due_date < today() ? 'overdue' : 'sent', stamp(), stamp(), id);
      if (!inv.stock_applied) applyStock(id, -1, user);
    } else {
      run('UPDATE invoices SET sent_at = ? WHERE id = ?', stamp(), id);
    }
  });
  logActivity(user, inv.status === 'draft' ? 'sent' : 're-sent', 'invoice', id, inv.number);
  fire('invoice.sent', invoicePayload(id));
  return getInvoice(id);
}

export function recordPayment(id, body, user) {
  const inv = get('SELECT * FROM invoices WHERE id = ?', id);
  if (!inv) throw new HttpError(404, 'That invoice no longer exists');
  if (inv.status === 'void') throw new HttpError(400, 'This invoice is void');
  if (inv.status === 'paid') throw new HttpError(400, 'This invoice is already paid');
  const balance = round2(inv.total - inv.amount_paid);
  const amount = round2(body.amount === undefined || body.amount === '' ? balance : Number(body.amount));
  if (!(amount > 0)) throw new HttpError(400, 'Payment amount must be more than zero');
  if (amount > balance + 0.001) throw new HttpError(400, `Payment is more than the balance due (${balance})`);
  const paidAt = body.paid_at || today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidAt)) throw new HttpError(400, 'Payment date is invalid');

  const newPaid = round2(inv.amount_paid + amount);
  const fullyPaid = newPaid >= inv.total - 0.005;
  tx(() => {
    run(
      'INSERT INTO payments (invoice_id, amount, method, reference, paid_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      id, amount, String(body.method || 'Bank transfer').slice(0, 50), String(body.reference || '').slice(0, 200) || null, paidAt, stamp(),
    );
    if (!inv.stock_applied) applyStock(id, -1, user);
    const status = fullyPaid ? 'paid' : inv.status === 'draft' ? (inv.due_date < today() ? 'overdue' : 'sent') : inv.status;
    run(
      'UPDATE invoices SET amount_paid = ?, status = ?, paid_at = ?, sent_at = COALESCE(sent_at, ?), updated_at = ? WHERE id = ?',
      newPaid, status, fullyPaid ? paidAt : null, stamp(), stamp(), id,
    );
  });
  logActivity(user, 'recorded payment', 'invoice', id, `${inv.number}: ${amount}`);
  const payload = { ...invoicePayload(id), payment: { amount, method: body.method || 'Bank transfer', paid_at: paidAt } };
  fire(fullyPaid ? 'invoice.paid' : 'invoice.payment_received', payload);
  return getInvoice(id);
}

export function deletePayment(invoiceId, paymentId, user) {
  const pay = get('SELECT * FROM payments WHERE id = ? AND invoice_id = ?', paymentId, invoiceId);
  if (!pay) throw new HttpError(404, 'Payment not found');
  const inv = get('SELECT * FROM invoices WHERE id = ?', invoiceId);
  const newPaid = round2(inv.amount_paid - pay.amount);
  const status = inv.status === 'paid' ? (inv.due_date < today() ? 'overdue' : 'sent') : inv.status;
  tx(() => {
    run('DELETE FROM payments WHERE id = ?', paymentId);
    run('UPDATE invoices SET amount_paid = ?, status = ?, paid_at = NULL, updated_at = ? WHERE id = ?', newPaid, status, stamp(), invoiceId);
  });
  logActivity(user, 'removed payment', 'invoice', invoiceId, `${inv.number}: ${pay.amount}`);
  return getInvoice(invoiceId);
}

export function voidInvoice(id, user) {
  const inv = get('SELECT * FROM invoices WHERE id = ?', id);
  if (!inv) throw new HttpError(404, 'That invoice no longer exists');
  if (inv.amount_paid > 0) throw new HttpError(400, 'Remove the payments on this invoice before voiding it');
  if (inv.status === 'void') return getInvoice(id);
  tx(() => {
    if (inv.stock_applied) applyStock(id, +1, user);
    run("UPDATE invoices SET status = 'void', recurring = 'none', next_recur_date = NULL, updated_at = ? WHERE id = ?", stamp(), id);
  });
  logActivity(user, 'voided', 'invoice', id, inv.number);
  return getInvoice(id);
}

export function deleteInvoice(id, user) {
  const inv = get('SELECT * FROM invoices WHERE id = ?', id);
  if (!inv) throw new HttpError(404, 'That invoice no longer exists');
  if (!['draft', 'void'].includes(inv.status)) throw new HttpError(400, 'Only draft or void invoices can be deleted. Void it first.');
  tx(() => {
    if (inv.stock_applied) applyStock(id, +1, user);
    run('DELETE FROM invoices WHERE id = ?', id);
  });
  logActivity(user, 'deleted', 'invoice', id, inv.number);
}

export function setRecurring(id, recurring, user) {
  const inv = get('SELECT * FROM invoices WHERE id = ?', id);
  if (!inv) throw new HttpError(404, 'That invoice no longer exists');
  if (!RECURRENCES.includes(recurring)) throw new HttpError(400, 'Unknown repeat interval');
  if (inv.status === 'void' && recurring !== 'none') throw new HttpError(400, 'Void invoices cannot repeat');
  let next = null;
  if (recurring !== 'none') {
    next = nextOccurrence(inv.issue_date, recurring);
    while (next < today()) next = nextOccurrence(next, recurring);
  }
  run('UPDATE invoices SET recurring = ?, next_recur_date = ?, updated_at = ? WHERE id = ?', recurring, next, stamp(), id);
  logActivity(user, recurring === 'none' ? 'stopped repeating' : `set to repeat ${recurring}`, 'invoice', id, inv.number);
  return getInvoice(id);
}

export function duplicateInvoice(id, user) {
  const inv = getInvoice(id);
  return saveInvoice(null, {
    customer_id: inv.customer_id,
    tax_rate: inv.tax_rate,
    notes: inv.notes,
    items: inv.items.map(({ product_id, description, quantity, unit_price }) => ({ product_id, description, quantity, unit_price })),
  }, user);
}

/** Creates the next invoice in a recurring series. Used by the scheduler. */
export function createRecurringInvoice(template, issueDate) {
  const terms = Math.max(0, daysBetween(template.issue_date, template.due_date));
  const items = all('SELECT product_id, description, quantity, unit_price FROM invoice_items WHERE invoice_id = ? ORDER BY position', template.id);
  const { lines, subtotal, tax_total, total } = invoiceTotals(items, template.tax_rate);
  const id = tx(() => {
    const newId = Number(run(
      `INSERT INTO invoices (number, customer_id, issue_date, due_date, tax_rate, notes, subtotal, tax_total, total, parent_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      nextNumber('invoices', setting('invoice_prefix') || 'INV-'), template.customer_id, issueDate, addDays(issueDate, terms),
      template.tax_rate, template.notes, subtotal, tax_total, total, template.id, stamp(),
    ).lastInsertRowid);
    insertItems(newId, lines);
    return newId;
  });
  logActivity(null, 'generated recurring', 'invoice', id, `from ${template.number}`);
  fire('invoice.created', invoicePayload(id));
  if (setting('recurring_auto_send') === '1') sendInvoice(id, null);
  return id;
}
