// Expenses and reports.
import { api, qs } from '../api.js';
import { resourcePage } from '../crud.js';
import {
  barChart, barList, card, dataTable, fill, fmtDate, fmtMonth, h, icon, isManager, money, num, pageHeader, segmented, todayStr,
} from '../ui.js';

const REPEAT = [['none', 'Does not repeat'], ['weekly', 'Every week'], ['monthly', 'Every month'], ['quarterly', 'Every quarter'], ['yearly', 'Every year']];
const COMMON_CATEGORIES = ['Rent', 'Utilities', 'Software', 'Marketing', 'Travel', 'Office supplies', 'Inventory', 'Payroll', 'Insurance', 'Professional fees', 'Equipment', 'Meals', 'Bank fees', 'Taxes'];
const SOURCES = [['manual', 'Entered manually'], ['recurring', 'Recurring'], ['payroll', 'Payroll'], ['purchase order', 'Purchase orders']];

const categories = async () => [...new Set([...COMMON_CATEGORIES, ...(await api.get('/api/expenses/categories'))])].sort();

export const expenses = resourcePage({
  title: 'Expenses',
  subtitle: 'Everything you spend. Payroll, stock purchases and repeating bills are added automatically.',
  resource: 'expenses',
  singular: 'expense',
  canEdit: row => row.source === 'manual' || isManager(),
  canDelete: () => isManager(),
  defaults: () => ({ date: todayStr(), recurring: 'none', payment_method: 'Card' }),
  filters: [
    { key: 'source', label: 'All sources', options: SOURCES },
    { key: 'recurring', label: 'One-off & repeating', options: [['1', 'Repeating templates']] },
  ],
  fields: [
    { name: 'date', label: 'Date', type: 'date', required: true },
    { name: 'amount', label: 'Amount', type: 'number', step: '0.01', min: '0', required: true },
    { name: 'category', label: 'Category', required: true, list: categories },
    { name: 'vendor', label: 'Paid to' },
    { name: 'payment_method', label: 'Payment method', type: 'select', options: ['Card', 'Bank transfer', 'Cash', 'Check', 'Direct debit', 'Other'].map(m => [m, m]) },
    { name: 'recurring', label: 'Repeat', type: 'select', options: REPEAT, required: true, help: 'Future copies are added automatically' },
    { name: 'description', label: 'Description', type: 'textarea', rows: 2 },
  ],
  summary: rows => (rows.length ? h('p', { class: 'muted summary-line' }, `${rows.length} expense${rows.length === 1 ? '' : 's'} · ${money(rows.reduce((s, r) => s + r.amount, 0))}`) : null),
  columns: [
    { key: 'date', label: 'Date', render: r => fmtDate(r.date) },
    { key: 'category', label: 'Category', render: r => h('strong', {}, r.category) },
    { key: 'vendor', label: 'Paid to', render: r => r.vendor || '—' },
    { key: 'description', label: 'Description', render: r => h('span', { class: 'truncate' }, r.description || '—') },
    { key: 'source', label: 'Source', render: r => h('span', { class: 'row-gap' }, r.source === 'manual' ? h('span', { class: 'muted' }, 'Manual') : h('span', { class: 'chip' }, icon('zap'), r.source), r.recurring !== 'none' ? h('span', { class: 'chip', title: `Next: ${fmtDate(r.next_recur_date)}` }, icon('repeat'), r.recurring) : null) },
    { key: 'amount', label: 'Amount', align: 'right', render: r => h('strong', {}, money(r.amount)) },
  ],
});

// --- Reports ----------------------------------------------------------------

const REPORTS = [
  ['profit-loss', 'Profit & loss'],
  ['sales-by-customer', 'By customer'],
  ['sales-by-product', 'By product'],
  ['expenses-by-category', 'Expenses'],
  ['receivables-aging', 'Receivables'],
  ['inventory-value', 'Inventory'],
];

function presetRange(preset) {
  const d = new Date();
  const y = d.getFullYear();
  const m = d.getMonth();
  const iso = dt => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  switch (preset) {
    case 'this-month': return [iso(new Date(y, m, 1)), todayStr()];
    case 'last-month': return [iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0))];
    case 'this-quarter': return [iso(new Date(y, Math.floor(m / 3) * 3, 1)), todayStr()];
    case 'this-year': return [iso(new Date(y, 0, 1)), todayStr()];
    case 'last-year': return [iso(new Date(y - 1, 0, 1)), iso(new Date(y - 1, 11, 31))];
    default: return [iso(new Date(y, m - 11, 1)), todayStr()];
  }
}

const MONEY_KEYS = new Set(['invoiced', 'collected', 'expenses', 'profit', 'paid', 'outstanding', 'revenue', 'total', 'current', 'd30', 'd60', 'd90', 'older', 'cost_price', 'cost_value', 'retail_value']);

export async function reports(root, params, query) {
  const view = { report: query.report || 'profit-loss', preset: 'last-12' };
  [view.from, view.to] = presetRange(view.preset);
  const tabs = h('div');
  const range = h('div', { class: 'toolbar' });
  const body = h('div', { class: 'stack' });

  async function load() {
    tabs.replaceChildren(segmented(REPORTS, view.report, v => { view.report = v; load(); }));
    const data = await api.get(`/api/reports/${view.report}${qs({ from: view.from, to: view.to })}`);
    const csvHref = `/api/reports/${view.report}${qs({ from: view.from, to: view.to, format: 'csv' })}`;
    fill(range,
      data.dated ? [
        h('select', {
          class: 'filter-select', 'aria-label': 'Period', value: view.preset,
          onchange: e => { view.preset = e.target.value; if (view.preset !== 'custom') [view.from, view.to] = presetRange(view.preset); load(); },
        }, [['this-month', 'This month'], ['last-month', 'Last month'], ['this-quarter', 'This quarter'], ['this-year', 'This year'], ['last-year', 'Last year'], ['last-12', 'Last 12 months'], ['custom', 'Custom range']]
          .map(([v, t]) => h('option', { value: v }, t))),
        h('input', { type: 'date', class: 'filter-select', 'aria-label': 'From', value: view.from, onchange: e => { view.from = e.target.value; view.preset = 'custom'; load(); } }),
        h('span', { class: 'muted' }, 'to'),
        h('input', { type: 'date', class: 'filter-select', 'aria-label': 'To', value: view.to, onchange: e => { view.to = e.target.value; view.preset = 'custom'; load(); } }),
      ] : h('span', { class: 'muted' }, `As of ${fmtDate(todayStr())}`),
      h('a', { class: 'btn', href: csvHref, download: '' }, icon('download'), h('span', {}, 'Export CSV')),
    );

    const fmt = (key, v) => (MONEY_KEYS.has(key) ? money(v) : key === 'month' ? fmtMonth(v) : typeof v === 'number' ? num(v) : v ?? '—');
    const columns = data.columns.map((c, i) => ({ key: c.key, label: c.label, align: i === 0 ? null : 'right', render: r => (c.key === 'profit' ? h('strong', { class: r.profit < 0 ? 'text-danger' : '' }, fmt(c.key, r[c.key])) : fmt(c.key, r[c.key])) }));
    const totals = {};
    for (const c of data.columns.slice(1)) {
      if (MONEY_KEYS.has(c.key) && c.key !== 'cost_price') totals[c.key] = money(data.rows.reduce((s, r) => s + (Number(r[c.key]) || 0), 0));
    }
    totals[data.columns[0].key] = 'Total';

    const visuals = [];
    if (view.report === 'profit-loss' && data.rows.length) {
      visuals.push(card(data.title, barChart({
        labels: data.rows.map(r => fmtMonth(r.month).split(' ')[0]),
        series: [{ name: 'Collected', values: data.rows.map(r => r.collected), cls: 'c1' }, { name: 'Expenses', values: data.rows.map(r => r.expenses), cls: 'c2' }],
      })));
    } else if (['expenses-by-category', 'sales-by-customer', 'sales-by-product'].includes(view.report) && data.rows.length) {
      const key = { 'expenses-by-category': 'total', 'sales-by-customer': 'invoiced', 'sales-by-product': 'revenue' }[view.report];
      const labelKey = data.columns[0].key;
      visuals.push(card(data.title, barList(data.rows.slice(0, 10).map(r => ({ label: r[labelKey], value: r[key] })))));
    }
    body.replaceChildren(...visuals, card(visuals.length ? 'Details' : data.title, dataTable({ columns, rows: data.rows, empty: 'No data for this period.', foot: data.rows.length > 1 ? totals : null })));
  }

  root.append(pageHeader('Reports', 'Where the money comes from and where it goes.'), h('div', { class: 'toolbar' }, tabs), range, body);
  await load();
}
