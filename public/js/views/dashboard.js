// Home dashboard: KPIs, cash chart, things that need attention and recent automation activity.
import { api } from '../api.js';
import {
  action, badge, barChart, btn, card, fmtDate, fmtMonth, h, icon, isManager, money, num, pageHeader, refresh, relTime, stat, state, todayStr,
} from '../ui.js';

function greeting() {
  const hour = new Date().getHours();
  return hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
}

function listItem(href, title, meta, trailing) {
  return h('a', { class: 'list-item', href }, h('span', { class: 'list-main' }, h('strong', {}, title), meta ? h('small', {}, meta) : null), trailing);
}

export async function dashboard(root) {
  const d = await api.get('/api/dashboard');
  const s = d.summary;
  const manager = isManager();
  const t = todayStr();

  const kpis = manager
    ? [
      stat('Collected this month', money(s.revenue_month), `${money(s.invoiced_month)} invoiced`),
      stat('Expenses this month', money(s.expenses_month), `${s.month ? fmtMonth(s.month) : ''}`),
      stat('Net this month', money(s.profit_month), s.profit_month >= 0 ? 'Collected minus expenses' : 'Spending more than collected', s.profit_month >= 0 ? 'good' : 'bad'),
      stat('Outstanding', money(s.outstanding), s.overdue_count ? `${s.overdue_count} overdue · ${money(s.overdue_amount)}` : 'Nothing overdue', s.overdue_count ? 'warn' : ''),
    ]
    : [
      stat('Open tasks', num(s.open_tasks), `${s.overdue_tasks} overdue`, s.overdue_tasks ? 'warn' : ''),
      stat('Low-stock items', num(s.low_stock_count), 'At or below reorder level', s.low_stock_count ? 'warn' : ''),
      stat('Pending leave', num(s.pending_leave), 'Awaiting approval'),
      stat('Active customers', num(s.active_customers)),
    ];

  const chart = d.monthly
    ? card('Cash in vs. cash out', barChart({
      labels: d.monthly.map(m => fmtMonth(m.month).split(' ')[0]),
      series: [
        { name: 'Collected', values: d.monthly.map(m => m.collected), cls: 'c1' },
        { name: 'Expenses', values: d.monthly.map(m => m.expenses), cls: 'c2' },
      ],
    }), { actions: [h('a', { class: 'link', href: '#/reports' }, 'Reports')] })
    : null;

  const runs = manager ? card('Automation activity', d.runs.length
    ? h('div', { class: 'run-list' }, d.runs.map(r => h('div', { class: 'run' },
      h('span', { class: `run-dot run-${r.status}` }),
      h('div', {}, h('strong', {}, r.rule_name), h('small', { class: 'muted' }, r.message)),
      h('small', { class: 'muted nowrap' }, relTime(r.created_at)))))
    : h('p', { class: 'muted' }, 'No automation activity yet.'),
  {
    actions: [
      h('small', { class: 'muted' }, `Scheduler ran ${relTime(d.lastTick)}`),
      btn('Run now', action(async () => { await api.post('/api/automations/tick'); refresh(); window.dispatchEvent(new Event('notifications:refresh')); }, 'Automations ran'), { iconName: 'play', small: true }),
    ],
  }) : null;

  const attention = [];
  if (manager && d.overdueInvoices.length) {
    attention.push(card('Overdue invoices', h('div', { class: 'list' }, d.overdueInvoices.map(i => listItem(`#/invoices/${i.id}`, `${i.number} · ${i.customer_name}`, `Due ${fmtDate(i.due_date)}`, h('strong', { class: 'text-danger' }, money(i.balance))))),
      { actions: [h('a', { class: 'link', href: '#/invoices?status=overdue' }, 'View all')] }));
  }
  if (d.lowStock.length) {
    attention.push(card('Low stock', h('div', { class: 'list' }, d.lowStock.map(p => listItem('#/products?low=1', p.name, p.sku || '', h('span', { class: 'nowrap' }, h('strong', { class: 'text-warning' }, num(p.stock_qty)), h('small', { class: 'muted' }, ` / ${num(p.reorder_level)}`))))),
      { actions: [manager ? h('a', { class: 'link', href: '#/purchase-orders' }, 'Purchase orders') : null] }));
  }
  attention.push(card('Upcoming tasks', d.tasks.length
    ? h('div', { class: 'list' }, d.tasks.map(tk => listItem('#/tasks', tk.title, [tk.assignee_name, tk.project_name].filter(Boolean).join(' · '),
      h('span', { class: 'row-gap nowrap' }, tk.due_date ? h('small', { class: tk.due_date < t ? 'text-danger' : 'muted' }, tk.due_date < t ? `Overdue · ${fmtDate(tk.due_date)}` : fmtDate(tk.due_date)) : null, badge(tk.priority)))))
    : h('p', { class: 'muted' }, 'No open tasks.'),
  { actions: [h('a', { class: 'link', href: '#/tasks' }, 'Task board')] }));
  if (d.pendingLeave.length) {
    attention.push(card('Leave requests', h('div', { class: 'list' }, d.pendingLeave.map(l => listItem('#/leave', l.employee_name, `${fmtDate(l.start_date)} – ${fmtDate(l.end_date)} · ${l.days} day(s) ${l.type}`, badge('pending')))),
      { actions: [h('a', { class: 'link', href: '#/leave' }, 'Review')] }));
  }

  root.append(
    pageHeader(`${greeting()}, ${state.user.name.split(' ')[0]}`, `Here's what is happening at ${state.company.name} today.`, [
      h('a', { class: 'btn', href: '#/invoices/new' }, icon('plus'), h('span', {}, 'New invoice')),
    ]),
    h('div', { class: 'kpi-grid' }, kpis),
    chart || runs ? h('div', { class: 'grid-2 wide-left' }, chart, runs) : null,
    h('div', { class: 'grid-auto' }, attention),
  );
}
