// Monthly payroll: one payslip per active employee (annual salary / 12), booked as an expense.
import { all, get, logActivity, run, tx } from '../db.js';
import { HttpError, round2, stamp, today } from '../util.js';
import { fire } from '../automation/engine.js';

export function payrollPreview(period) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(period))) throw new HttpError(400, 'Choose a month (YYYY-MM)');
  const employees = all("SELECT id, name, position, salary FROM employees WHERE status IN ('active', 'on_leave') AND salary > 0 ORDER BY name");
  const slips = employees.map(e => ({ employee_id: e.id, employee_name: e.name, position: e.position, gross: round2(e.salary / 12) }));
  return {
    period,
    slips,
    total: round2(slips.reduce((sum, s) => sum + s.gross, 0)),
    exists: !!get('SELECT 1 FROM payroll_runs WHERE period = ?', period),
  };
}

export function getPayrollRun(id) {
  const runRow = get('SELECT r.*, u.name AS created_by_name FROM payroll_runs r LEFT JOIN users u ON u.id = r.created_by WHERE r.id = ?', id);
  if (!runRow) throw new HttpError(404, 'Payroll run not found');
  return { ...runRow, slips: all('SELECT * FROM payslips WHERE payroll_run_id = ? ORDER BY employee_name', id) };
}

export function runPayroll(period, user) {
  const preview = payrollPreview(period);
  if (preview.exists) throw new HttpError(409, `Payroll for ${period} has already been run`);
  if (!preview.slips.length) throw new HttpError(400, 'There are no active employees with a salary');
  const id = tx(() => {
    const expenseId = Number(run(
      `INSERT INTO expenses (date, category, vendor, description, amount, payment_method, source, created_at)
       VALUES (?, 'Payroll', 'Employees', ?, ?, 'Bank transfer', 'payroll', ?)`,
      today(), `Payroll ${period} (${preview.slips.length} employees)`, preview.total, stamp(),
    ).lastInsertRowid);
    const runId = Number(run(
      'INSERT INTO payroll_runs (period, run_date, total_gross, employee_count, expense_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      period, today(), preview.total, preview.slips.length, expenseId, user?.id ?? null, stamp(),
    ).lastInsertRowid);
    run('UPDATE expenses SET ref_id = ? WHERE id = ?', runId, expenseId);
    for (const s of preview.slips) {
      run('INSERT INTO payslips (payroll_run_id, employee_id, employee_name, position, gross) VALUES (?, ?, ?, ?, ?)',
        runId, s.employee_id, s.employee_name, s.position, s.gross);
    }
    return runId;
  });
  logActivity(user, 'ran payroll', 'payroll', id, `${period}: ${preview.total}`);
  fire('payroll.completed', { payroll: { id, period, total_gross: preview.total, employee_count: preview.slips.length }, link: '#/payroll' });
  return getPayrollRun(id);
}

export function deletePayrollRun(id, user) {
  const runRow = get('SELECT * FROM payroll_runs WHERE id = ?', id);
  if (!runRow) throw new HttpError(404, 'Payroll run not found');
  tx(() => {
    run('DELETE FROM payroll_runs WHERE id = ?', id);
    if (runRow.expense_id) run('DELETE FROM expenses WHERE id = ?', runRow.expense_id);
  });
  logActivity(user, 'deleted', 'payroll', id, runRow.period);
}
