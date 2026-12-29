// Background scheduler. Every tick it runs the enabled system jobs, which fire events that rules react to.
import { all, get, getSettings, run, setSetting } from '../db.js';
import { daysBetween, nextOccurrence, stamp, today } from '../util.js';
import { executeRule, fire, logRun, nextRunAt, parseRule, settle } from './engine.js';
import { processOutbox, setAutoFlush } from './mailer.js';
import { expensePayload, invoicePayload, taskPayload } from '../services/payloads.js';
import { createRecurringInvoice } from '../services/invoices.js';
import { checkLowStock } from '../services/inventory.js';
import { runPayroll } from '../services/payroll.js';
import { businessSummary } from '../services/summary.js';

const on = v => v === '1' || v === 1 || v === true;
const intSetting = (v, fallback) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : fallback);
const system = (label, message) => logRun(null, `System: ${label}`, 'system', 'success', message);

function markOverdueInvoices() {
  const rows = all("SELECT id FROM invoices WHERE status = 'sent' AND due_date < ?", today());
  for (const { id } of rows) {
    run("UPDATE invoices SET status = 'overdue', updated_at = ? WHERE id = ?", stamp(), id);
    fire('invoice.overdue', invoicePayload(id));
  }
  if (rows.length) system('Overdue invoices', `${rows.length} invoice(s) marked overdue`);
  return { marked: rows.length };
}

function queuePaymentReminders(s) {
  const interval = Math.max(1, intSetting(s.reminder_interval_days, 7));
  const max = Math.max(0, intSetting(s.max_reminders, 3));
  let count = 0;
  for (const inv of all("SELECT id, last_reminder_at, reminders_sent FROM invoices WHERE status = 'overdue' AND reminders_sent < ?", max)) {
    if (inv.last_reminder_at && daysBetween(inv.last_reminder_at.slice(0, 10), today()) < interval) continue;
    run('UPDATE invoices SET reminders_sent = reminders_sent + 1, last_reminder_at = ? WHERE id = ?', stamp(), inv.id);
    fire('invoice.reminder_due', { ...invoicePayload(inv.id), reminder: { number: inv.reminders_sent + 1 } });
    count++;
  }
  if (count) system('Payment reminders', `${count} reminder(s) due`);
  return { reminders: count };
}

function generateRecurring() {
  const t = today();
  let invoices = 0;
  let expenses = 0;
  for (const inv of all("SELECT * FROM invoices WHERE recurring != 'none' AND next_recur_date IS NOT NULL AND next_recur_date <= ? AND status != 'void'", t)) {
    let next = inv.next_recur_date;
    for (let guard = 0; next && next <= t && guard < 24; guard++) {
      createRecurringInvoice(inv, next);
      invoices++;
      next = nextOccurrence(next, inv.recurring);
    }
    run('UPDATE invoices SET next_recur_date = ? WHERE id = ?', next, inv.id);
  }
  for (const exp of all("SELECT * FROM expenses WHERE recurring != 'none' AND next_recur_date IS NOT NULL AND next_recur_date <= ?", t)) {
    let next = exp.next_recur_date;
    for (let guard = 0; next && next <= t && guard < 24; guard++) {
      const id = Number(run(
        `INSERT INTO expenses (date, category, vendor, description, amount, payment_method, source, ref_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'recurring', ?, ?)`,
        next, exp.category, exp.vendor, exp.description, exp.amount, exp.payment_method, exp.id, stamp(),
      ).lastInsertRowid);
      fire('expense.created', expensePayload(id));
      expenses++;
      next = nextOccurrence(next, exp.recurring);
    }
    run('UPDATE expenses SET next_recur_date = ? WHERE id = ?', next, exp.id);
  }
  if (invoices || expenses) system('Recurring billing', `${invoices} invoice(s) and ${expenses} expense(s) generated`);
  return { invoices, expenses };
}

function checkAllStock() {
  let alerts = 0;
  for (const { id } of all('SELECT id FROM products WHERE active = 1 AND track_stock = 1 AND reorder_level > 0')) {
    if (checkLowStock(id)) alerts++;
  }
  if (alerts) system('Low stock check', `${alerts} product(s) reached their reorder level`);
  return { alerts };
}

function flagOverdueTasks() {
  const rows = all("SELECT id FROM tasks WHERE status != 'done' AND due_date IS NOT NULL AND due_date < ? AND overdue_flag = 0", today());
  for (const { id } of rows) {
    run('UPDATE tasks SET overdue_flag = 1 WHERE id = ?', id);
    fire('task.overdue', taskPayload(id));
  }
  if (rows.length) system('Overdue tasks', `${rows.length} task(s) became overdue`);
  return { overdue: rows.length };
}

function autoPayroll(s) {
  const day = Math.min(28, Math.max(1, intSetting(s.payroll_day, 28)));
  const t = today();
  const period = t.slice(0, 7);
  if (Number(t.slice(8)) < day) return { skipped: 'before payroll day' };
  if (get('SELECT 1 FROM payroll_runs WHERE period = ?', period)) return { skipped: 'already run' };
  if (!get("SELECT 1 FROM employees WHERE status IN ('active', 'on_leave') AND salary > 0")) return { skipped: 'no salaried employees' };
  const result = runPayroll(period, null);
  system('Payroll', `Payroll for ${period} run automatically (${result.employee_count} employees)`);
  return { period, total: result.total_gross };
}

async function runScheduledRules() {
  const nowStamp = stamp();
  let ran = 0;
  for (const row of all("SELECT * FROM automation_rules WHERE enabled = 1 AND trigger LIKE 'schedule.%'")) {
    const rule = parseRule(row);
    const next = nextRunAt(rule.trigger, rule.config);
    if (!row.next_run_at) {
      run('UPDATE automation_rules SET next_run_at = ? WHERE id = ?', next, row.id);
      continue;
    }
    if (row.next_run_at > nowStamp) continue;
    run('UPDATE automation_rules SET next_run_at = ? WHERE id = ?', next, row.id);
    await executeRule(row, { trigger: rule.trigger, summary: businessSummary(), link: '#/dashboard' });
    ran++;
  }
  return { ran };
}

async function sendEmails() {
  await settle(); // deliver what the jobs above just queued
  return processOutbox();
}

function housekeeping() {
  run('DELETE FROM sessions WHERE expires_at < ?', stamp());
  const cutoff = stamp(new Date(Date.now() - 90 * 86_400_000));
  run('DELETE FROM automation_runs WHERE created_at < ?', cutoff);
  run('DELETE FROM notifications WHERE is_read = 1 AND created_at < ?', cutoff);
  return {};
}

export const JOBS = [
  { key: 'overdue', setting: 'auto_mark_overdue', label: 'Mark invoices overdue', run: markOverdueInvoices },
  { key: 'reminders', setting: 'auto_reminders', label: 'Payment reminders', run: queuePaymentReminders },
  { key: 'recurring', setting: 'auto_recurring', label: 'Recurring invoices & expenses', run: generateRecurring },
  { key: 'low_stock', setting: 'auto_low_stock', label: 'Low-stock check', run: checkAllStock },
  { key: 'tasks', setting: 'auto_task_overdue', label: 'Overdue tasks', run: flagOverdueTasks },
  { key: 'payroll', setting: 'auto_payroll', label: 'Monthly payroll', run: autoPayroll },
  { key: 'scheduled', label: 'Scheduled rules', run: runScheduledRules },
  { key: 'email', label: 'Send queued emails', run: sendEmails },
  { key: 'housekeeping', label: 'Housekeeping', run: housekeeping },
];

let running = null;
let timer = null;

/** Runs one scheduler pass. Concurrent calls share the pass already in progress. */
export function tick() {
  if (!running) {
    running = (async () => {
      const s = getSettings();
      const report = {};
      for (const job of JOBS) {
        if (job.setting && !on(s[job.setting])) continue;
        try {
          report[job.key] = await job.run(s);
        } catch (err) {
          report[job.key] = { error: err.message };
          logRun(null, `System: ${job.label}`, 'system', 'error', err.message);
          console.error(`[scheduler] ${job.label}:`, err);
        }
      }
      await settle();
      setSetting('last_tick_at', stamp());
      return report;
    })().finally(() => {
      running = null;
    });
  }
  return running;
}

export function startScheduler() {
  stopScheduler();
  setAutoFlush(true);
  const loop = async () => {
    await tick().catch(err => console.error('[scheduler]', err));
    const seconds = Math.max(10, intSetting(getSettings().scheduler_interval_sec, 60));
    timer = setTimeout(loop, seconds * 1000);
  };
  timer = setTimeout(loop, 1500);
}

export function stopScheduler() {
  clearTimeout(timer);
  timer = null;
  setAutoFlush(false);
}
