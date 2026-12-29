// Small shared helpers: errors, dates, money and CSV.

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

let frozenNow = null;

/** Pin the clock (used by tests). Pass null to release it. */
export function setNow(value) {
  frozenNow = value ? new Date(value) : null;
}

export function now() {
  return frozenNow ? new Date(frozenNow) : new Date();
}

const pad = n => String(n).padStart(2, '0');

export const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const today = () => ymd(now());
export const stamp = (d = now()) => `${ymd(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
export const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(parseYmd(s).getTime());

export function parseYmd(s) {
  const [y, m, d] = String(s).slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(s, n) {
  const d = parseYmd(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
}

/** Adds months, clamping to the last day of the target month (Jan 31 + 1 month = Feb 28/29). */
export function addMonths(s, n) {
  const d = parseYmd(s);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, last));
  return ymd(d);
}

export const daysBetween = (a, b) => Math.round((parseYmd(b) - parseYmd(a)) / 86_400_000);

export const round2 = n => Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;

export const RECURRENCES = ['none', 'weekly', 'monthly', 'quarterly', 'yearly'];

export function nextOccurrence(date, every) {
  switch (every) {
    case 'weekly': return addDays(date, 7);
    case 'monthly': return addMonths(date, 1);
    case 'quarterly': return addMonths(date, 3);
    case 'yearly': return addMonths(date, 12);
    default: return null;
  }
}

/** Counts Monday–Friday days in an inclusive date range. */
export function businessDays(start, end) {
  let count = 0;
  for (let d = start, guard = 0; d <= end && guard < 400; d = addDays(d, 1), guard++) {
    const wd = parseYmd(d).getDay();
    if (wd !== 0 && wd !== 6) count++;
  }
  return count;
}

const moneyFormats = new Map();
export function formatMoney(value, currency = 'USD') {
  let fmt = moneyFormats.get(currency);
  if (!fmt) {
    try {
      fmt = new Intl.NumberFormat('en-US', { style: 'currency', currency });
    } catch {
      fmt = { format: v => `${currency} ${Number(v).toFixed(2)}` };
    }
    moneyFormats.set(currency, fmt);
  }
  return fmt.format(Number(value) || 0);
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      // ignore malformed cookie values
    }
  }
  return out;
}

/** Builds a CSV document. Text that a spreadsheet would treat as a formula is neutralised. */
export function toCsv(rows, columns) {
  const cell = v => {
    if (v == null) return '';
    let s = String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s) && Number.isNaN(Number(s))) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.map(c => cell(c.label)).join(',')];
  for (const row of rows) lines.push(columns.map(c => cell(row[c.key])).join(','));
  return lines.join('\r\n') + '\r\n';
}
