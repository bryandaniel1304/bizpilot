// Invoice endpoints.
import { all, get, run } from '../db.js';
import { route } from '../http.js';
import { ROLES } from '../auth.js';
import { HttpError, stamp } from '../util.js';
import { fire } from '../automation/engine.js';
import { invoicePayload } from '../services/payloads.js';
import {
  deleteInvoice, deletePayment, duplicateInvoice, getInvoice, recordPayment, saveInvoice, sendInvoice, setRecurring, voidInvoice,
} from '../services/invoices.js';

const { MANAGERS } = ROLES;

route('GET', '/api/invoices', ({ query }) => {
  const where = [];
  const params = [];
  if (query.status === 'unpaid') where.push("i.status IN ('sent', 'overdue')");
  else if (query.status === 'recurring') where.push("i.recurring != 'none'");
  else if (query.status) {
    where.push('i.status = ?');
    params.push(query.status);
  }
  if (query.customer_id) {
    where.push('i.customer_id = ?');
    params.push(query.customer_id);
  }
  if (query.q) {
    where.push('(i.number LIKE ? OR c.name LIKE ? OR c.company LIKE ?)');
    params.push(`%${query.q}%`, `%${query.q}%`, `%${query.q}%`);
  }
  if (query.from) {
    where.push('i.issue_date >= ?');
    params.push(query.from);
  }
  if (query.to) {
    where.push('i.issue_date <= ?');
    params.push(query.to);
  }
  return all(
    `SELECT i.id, i.number, i.customer_id, i.issue_date, i.due_date, i.status, i.total, i.amount_paid, i.recurring, i.next_recur_date,
            ROUND(i.total - i.amount_paid, 2) AS balance, c.name AS customer_name
     FROM invoices i JOIN customers c ON c.id = i.customer_id
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY i.issue_date DESC, i.id DESC LIMIT 2000`,
    ...params,
  );
});

route('GET', '/api/invoices/:id', ({ params }) => getInvoice(params.id));
route('POST', '/api/invoices', ({ body, user }) => saveInvoice(null, body, user));
route('PUT', '/api/invoices/:id', ({ params, body, user }) => saveInvoice(Number(params.id), body, user));
route('POST', '/api/invoices/:id/send', ({ params, user }) => sendInvoice(Number(params.id), user));
route('POST', '/api/invoices/:id/payments', ({ params, body, user }) => recordPayment(Number(params.id), body, user));
route('DELETE', '/api/invoices/:id/payments/:pid', ({ params, user }) => deletePayment(Number(params.id), Number(params.pid), user), { roles: MANAGERS });
route('POST', '/api/invoices/:id/void', ({ params, user }) => voidInvoice(Number(params.id), user), { roles: MANAGERS });
route('POST', '/api/invoices/:id/duplicate', ({ params, user }) => duplicateInvoice(Number(params.id), user));
route('POST', '/api/invoices/:id/recurring', ({ params, body, user }) => setRecurring(Number(params.id), body.recurring, user));

route('POST', '/api/invoices/:id/remind', ({ params }) => {
  const inv = get('SELECT * FROM invoices WHERE id = ?', params.id);
  if (!inv) throw new HttpError(404, 'That invoice no longer exists');
  if (!['sent', 'overdue'].includes(inv.status)) throw new HttpError(400, 'Only unpaid invoices can be chased');
  run('UPDATE invoices SET reminders_sent = reminders_sent + 1, last_reminder_at = ? WHERE id = ?', stamp(), inv.id);
  fire('invoice.reminder_due', { ...invoicePayload(inv.id), reminder: { number: inv.reminders_sent + 1 } });
  return getInvoice(inv.id);
});

route('DELETE', '/api/invoices/:id', ({ params, user }) => {
  deleteInvoice(Number(params.id), user);
  return { ok: true };
}, { roles: MANAGERS });
