// Leave requests and payroll.
import { all, get, logActivity, run, tx } from '../db.js';
import { route } from '../http.js';
import { ROLES } from '../auth.js';
import { businessDays, HttpError, isDate, stamp, today } from '../util.js';
import { fire } from '../automation/engine.js';
import { leavePayload } from '../services/payloads.js';
import { deletePayrollRun, getPayrollRun, payrollPreview, runPayroll } from '../services/payroll.js';

const { MANAGERS, ADMIN } = ROLES;
const LEAVE_TYPES = ['annual', 'sick', 'unpaid', 'parental', 'other'];

route('GET', '/api/leave', ({ query }) => {
  const where = [];
  const params = [];
  if (query.status) {
    where.push('l.status = ?');
    params.push(query.status);
  }
  if (query.employee_id) {
    where.push('l.employee_id = ?');
    params.push(query.employee_id);
  }
  return all(
    `SELECT l.*, e.name AS employee_name, e.leave_balance, u.name AS decided_by_name
     FROM leave_requests l JOIN employees e ON e.id = l.employee_id LEFT JOIN users u ON u.id = l.decided_by
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY CASE l.status WHEN 'pending' THEN 0 ELSE 1 END, l.start_date DESC LIMIT 1000`,
    ...params,
  );
});

route('POST', '/api/leave', ({ body, user }) => {
  const employee = get('SELECT * FROM employees WHERE id = ?', Number(body.employee_id));
  if (!employee) throw new HttpError(400, 'Choose an employee');
  const type = LEAVE_TYPES.includes(body.type) ? body.type : 'annual';
  if (!isDate(body.start_date) || !isDate(body.end_date)) throw new HttpError(400, 'Choose start and end dates');
  if (body.end_date < body.start_date) throw new HttpError(400, 'End date cannot be before the start date');
  const days = businessDays(body.start_date, body.end_date);
  if (!days) throw new HttpError(400, 'The selected dates contain no working days');
  const id = Number(run(
    'INSERT INTO leave_requests (employee_id, type, start_date, end_date, days, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    employee.id, type, body.start_date, body.end_date, days, String(body.reason || '').slice(0, 1000) || null, stamp(),
  ).lastInsertRowid);
  logActivity(user, 'requested leave', 'leave', id, `${employee.name}: ${days} day(s)`);
  fire('leave.requested', leavePayload(id));
  return get('SELECT * FROM leave_requests WHERE id = ?', id);
});

function decide(id, approve, user) {
  const leave = get('SELECT * FROM leave_requests WHERE id = ?', id);
  if (!leave) throw new HttpError(404, 'Leave request not found');
  if (leave.status !== 'pending') throw new HttpError(400, `This request was already ${leave.status}`);
  tx(() => {
    run('UPDATE leave_requests SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?', approve ? 'approved' : 'rejected', user.id, stamp(), id);
    if (approve && leave.type === 'annual') run('UPDATE employees SET leave_balance = leave_balance - ? WHERE id = ?', leave.days, leave.employee_id);
  });
  logActivity(user, approve ? 'approved' : 'rejected', 'leave', id, `${leave.days} day(s)`);
  fire(approve ? 'leave.approved' : 'leave.rejected', leavePayload(id));
  return get('SELECT * FROM leave_requests WHERE id = ?', id);
}

route('POST', '/api/leave/:id/approve', ({ params, user }) => decide(Number(params.id), true, user), { roles: MANAGERS });
route('POST', '/api/leave/:id/reject', ({ params, user }) => decide(Number(params.id), false, user), { roles: MANAGERS });

route('DELETE', '/api/leave/:id', ({ params, user }) => {
  const leave = get('SELECT * FROM leave_requests WHERE id = ?', params.id);
  if (!leave) throw new HttpError(404, 'Leave request not found');
  tx(() => {
    if (leave.status === 'approved' && leave.type === 'annual') {
      run('UPDATE employees SET leave_balance = leave_balance + ? WHERE id = ?', leave.days, leave.employee_id);
    }
    run('DELETE FROM leave_requests WHERE id = ?', leave.id);
  });
  logActivity(user, 'deleted', 'leave', leave.id, `${leave.days} day(s)`);
  return { ok: true };
}, { roles: MANAGERS });

route('GET', '/api/payroll', () => all(
  'SELECT r.*, u.name AS created_by_name FROM payroll_runs r LEFT JOIN users u ON u.id = r.created_by ORDER BY r.period DESC',
), { roles: MANAGERS });
route('GET', '/api/payroll/preview', ({ query }) => payrollPreview(query.period || today().slice(0, 7)), { roles: MANAGERS });
route('GET', '/api/payroll/:id', ({ params }) => getPayrollRun(params.id), { roles: MANAGERS });
route('POST', '/api/payroll', ({ body, user }) => runPayroll(body.period, user), { roles: MANAGERS });
route('DELETE', '/api/payroll/:id', ({ params, user }) => {
  deletePayrollRun(Number(params.id), user);
  return { ok: true };
}, { roles: ADMIN });
