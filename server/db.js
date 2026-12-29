// SQLite access through Node's built-in node:sqlite module (no native dependencies).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stamp } from './util.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..');
export const DEFAULT_DB_FILE = path.join(ROOT, 'data', 'bizpilot.db');

/** Settings an admin can edit, with their defaults. Values are stored as text. */
export const DEFAULT_SETTINGS = {
  company_name: 'My Company',
  company_email: '',
  company_phone: '',
  company_address: '',
  company_tax_id: '',
  currency: 'USD',
  tax_rate: '0',
  payment_terms_days: '30',
  invoice_prefix: 'INV-',
  po_prefix: 'PO-',
  invoice_footer: 'Thank you for your business.',
  auto_mark_overdue: '1',
  auto_reminders: '1',
  reminder_interval_days: '7',
  max_reminders: '3',
  auto_recurring: '1',
  recurring_auto_send: '1',
  auto_low_stock: '1',
  auto_task_overdue: '1',
  auto_payroll: '0',
  payroll_day: '28',
  scheduler_interval_sec: '60',
  smtp_host: '',
  smtp_port: '587',
  smtp_secure: '0',
  smtp_user: '',
  smtp_pass: '',
  smtp_from: '',
};

let db = null;
let txDepth = 0;
const statements = new Map();

export function openDb(file = process.env.DB_PATH || DEFAULT_DB_FILE) {
  closeDb();
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(fs.readFileSync(path.join(here, 'schema.sql'), 'utf8'));
  const insert = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) insert.run(key, value);
  return db;
}

export function closeDb() {
  statements.clear();
  if (db) {
    db.close();
    db = null;
  }
}

function prepare(sql) {
  if (!db) openDb();
  let stmt = statements.get(sql);
  if (!stmt) {
    if (statements.size > 500) statements.clear();
    stmt = db.prepare(sql);
    statements.set(sql, stmt);
  }
  return stmt;
}

const bind = params => params.map(v => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v));

export const all = (sql, ...params) => prepare(sql).all(...bind(params));
export const get = (sql, ...params) => prepare(sql).get(...bind(params));
export const run = (sql, ...params) => prepare(sql).run(...bind(params));

/** Runs fn inside a transaction. Nested calls join the outer transaction. fn must be synchronous. */
export function tx(fn) {
  if (!db) openDb();
  if (txDepth > 0) return fn();
  txDepth++;
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    txDepth--;
  }
}

export function getSettings() {
  const out = { ...DEFAULT_SETTINGS };
  for (const row of all('SELECT key, value FROM settings')) out[row.key] = row.value ?? '';
  return out;
}

export function setting(key) {
  return get('SELECT value FROM settings WHERE key = ?', key)?.value ?? DEFAULT_SETTINGS[key] ?? '';
}

export function setSetting(key, value) {
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, String(value ?? ''));
}

/** Next document number for a table, e.g. INV-0042. */
export function nextNumber(table, prefix) {
  let max = 0;
  for (const { number } of all(`SELECT number FROM ${table} WHERE number LIKE ?`, `${prefix}%`)) {
    const n = parseInt(number.slice(prefix.length), 10);
    if (n > max) max = n;
  }
  return prefix + String(max + 1).padStart(4, '0');
}

export function logActivity(user, action, entity, entityId = null, summary = '') {
  run(
    'INSERT INTO activity_log (user_id, user_name, action, entity, entity_id, summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    user?.id ?? null, user?.name ?? 'Automation', action, entity, entityId, String(summary ?? '').slice(0, 300), stamp(),
  );
}
