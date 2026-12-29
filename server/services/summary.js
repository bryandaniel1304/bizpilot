// Business-wide numbers used by the dashboard and scheduled summary rules.
import { get } from '../db.js';
import { round2, today } from '../util.js';

export function businessSummary() {
  const t = today();
  const monthStart = `${t.slice(0, 7)}-01`;
  const one = (sql, ...p) => get(sql, ...p);
  const collected = one('SELECT COALESCE(SUM(amount), 0) AS v FROM payments WHERE paid_at BETWEEN ? AND ?', monthStart, t).v;
  const invoiced = one("SELECT COALESCE(SUM(total), 0) AS v FROM invoices WHERE status NOT IN ('draft', 'void') AND issue_date BETWEEN ? AND ?", monthStart, t).v;
  const expenses = one('SELECT COALESCE(SUM(amount), 0) AS v FROM expenses WHERE date BETWEEN ? AND ?', monthStart, t).v;
  const outstanding = one("SELECT COALESCE(SUM(total - amount_paid), 0) AS v, COUNT(*) AS c FROM invoices WHERE status IN ('sent', 'overdue')");
  const overdue = one("SELECT COALESCE(SUM(total - amount_paid), 0) AS v, COUNT(*) AS c FROM invoices WHERE status = 'overdue'");
  return {
    month: t.slice(0, 7),
    revenue_month: round2(collected),
    invoiced_month: round2(invoiced),
    expenses_month: round2(expenses),
    profit_month: round2(collected - expenses),
    outstanding: round2(outstanding.v),
    outstanding_count: outstanding.c,
    overdue_amount: round2(overdue.v),
    overdue_count: overdue.c,
    low_stock_count: one('SELECT COUNT(*) AS c FROM products WHERE active = 1 AND track_stock = 1 AND reorder_level > 0 AND stock_qty <= reorder_level').c,
    open_tasks: one("SELECT COUNT(*) AS c FROM tasks WHERE status != 'done'").c,
    overdue_tasks: one("SELECT COUNT(*) AS c FROM tasks WHERE status != 'done' AND due_date < ?", t).c,
    pending_leave: one("SELECT COUNT(*) AS c FROM leave_requests WHERE status = 'pending'").c,
    active_customers: one("SELECT COUNT(*) AS c FROM customers WHERE status = 'active'").c,
    draft_pos: one("SELECT COUNT(*) AS c FROM purchase_orders WHERE status = 'draft'").c,
  };
}
