// Employees, leave and payroll.
import { api, qs } from '../api.js';
import { resourcePage } from '../crud.js';
import {
  action, badge, btn, card, confirmDialog, dataTable, fmtDate, fmtMonth, formModal, h, isAdmin, isManager, money, num, openModal, pageHeader,
  segmented, toast, todayStr,
} from '../ui.js';

const EMP_STATUS = [['active', 'Active'], ['on_leave', 'On leave'], ['terminated', 'Former']];
const LEAVE_TYPES = [['annual', 'Annual'], ['sick', 'Sick'], ['unpaid', 'Unpaid'], ['parental', 'Parental'], ['other', 'Other']];
const userOptions = async () => (await api.get('/api/users/options')).map(u => [u.id, `${u.name} (${u.email})`]);

export const employees = resourcePage({
  title: 'Employees',
  subtitle: 'Your team, their roles, pay and leave balances.',
  resource: 'employees',
  singular: 'employee',
  canCreate: isManager,
  canEdit: isManager,
  canDelete: isManager,
  filters: [{ key: 'status', label: 'All statuses', options: EMP_STATUS, default: 'active' }],
  defaults: () => ({ status: 'active', leave_balance: 20, hire_date: todayStr() }),
  fields: () => [
    { name: 'name', label: 'Full name', required: true },
    { name: 'email', label: 'Email', type: 'email' },
    { name: 'phone', label: 'Phone', type: 'tel' },
    { name: 'position', label: 'Job title' },
    { name: 'department', label: 'Department' },
    { name: 'hire_date', label: 'Hire date', type: 'date' },
    { name: 'salary', label: 'Annual salary', type: 'number', step: '0.01', min: '0', help: 'Payroll pays 1/12 each month' },
    { name: 'leave_balance', label: 'Leave balance (days)', type: 'number', step: '0.5' },
    { name: 'status', label: 'Status', type: 'select', options: EMP_STATUS, required: true },
    isAdmin() ? { name: 'user_id', label: 'Linked user account', type: 'select', options: userOptions } : null,
    { name: 'notes', label: 'Notes', type: 'textarea', rows: 2 },
  ].filter(Boolean),
  columns: [
    { key: 'name', label: 'Name', render: r => h('div', { class: 'cell-main' }, h('strong', {}, r.name), r.email ? h('small', {}, r.email) : null) },
    { key: 'position', label: 'Role', render: r => h('div', { class: 'cell-main' }, h('span', {}, r.position || '—'), r.department ? h('small', {}, r.department) : null) },
    { key: 'status', label: 'Status', render: r => badge(r.status, r.status === 'terminated' ? 'Former' : null) },
    { key: 'leave_balance', label: 'Leave left', align: 'right', render: r => `${num(r.leave_balance)} d` },
    { key: 'salary', label: 'Salary', align: 'right', render: r => (r.salary == null ? '—' : money(r.salary)) },
  ],
});

// --- Leave ------------------------------------------------------------------

export async function leave(root, params, query) {
  const filters = { status: query.status ?? 'pending' };
  const body = h('div');
  const tabs = h('div');
  const manager = isManager();
  const employeeList = await api.get('/api/employees?status=active');

  const request = () => formModal({
    title: 'Request leave',
    submitLabel: 'Submit request',
    intro: h('p', { class: 'muted' }, 'Working days are counted automatically (weekends excluded). Managers are notified straight away.'),
    fields: [
      { name: 'employee_id', label: 'Employee', type: 'select', required: true, options: employeeList.map(e => [e.id, e.name]) },
      { name: 'type', label: 'Type', type: 'select', required: true, options: LEAVE_TYPES },
      { name: 'start_date', label: 'From', type: 'date', required: true },
      { name: 'end_date', label: 'To', type: 'date', required: true },
      { name: 'reason', label: 'Reason', type: 'textarea', rows: 2 },
    ],
    values: { type: 'annual', start_date: todayStr(), end_date: todayStr() },
    onSubmit: async data => {
      await api.post('/api/leave', data);
      toast('Leave request submitted');
      filters.status = 'pending';
      load();
    },
  });

  async function load() {
    tabs.replaceChildren(segmented([['pending', 'Pending'], ['approved', 'Approved'], ['rejected', 'Declined'], ['', 'All']], filters.status, v => { filters.status = v; load(); }));
    const rows = await api.get(`/api/leave${qs(filters)}`);
    body.replaceChildren(dataTable({
      rows,
      empty: filters.status === 'pending' ? 'No requests waiting for approval.' : 'No leave requests.',
      columns: [
        { key: 'employee_name', label: 'Employee', render: r => h('div', { class: 'cell-main' }, h('strong', {}, r.employee_name), h('small', {}, `${num(r.leave_balance)} days left`)) },
        { key: 'type', label: 'Type', render: r => h('span', { class: 'chip' }, r.type) },
        { key: 'dates', label: 'Dates', render: r => `${fmtDate(r.start_date)} – ${fmtDate(r.end_date)}` },
        { key: 'days', label: 'Days', align: 'right', render: r => num(r.days) },
        { key: 'reason', label: 'Reason', render: r => h('span', { class: 'truncate' }, r.reason || '—') },
        { key: 'status', label: 'Status', render: r => h('div', { class: 'cell-main' }, badge(r.status, r.status === 'rejected' ? 'Declined' : null), r.decided_by_name ? h('small', {}, `by ${r.decided_by_name}`) : null) },
        {
          key: 'actions', label: '', align: 'right',
          render: r => (manager ? h('div', { class: 'row-gap end' },
            r.status === 'pending' ? btn('Approve', action(async () => { await api.post(`/api/leave/${r.id}/approve`); load(); }, 'Leave approved'), { kind: 'primary', small: true }) : null,
            r.status === 'pending' ? btn('Decline', action(async () => { await api.post(`/api/leave/${r.id}/reject`); load(); }, 'Leave declined'), { small: true }) : null,
            btn('', action(async () => {
              if (!(await confirmDialog({ title: 'Delete this request?', message: r.status === 'approved' ? 'Approved annual leave days will be returned to the balance.' : 'This cannot be undone.', confirmLabel: 'Delete', danger: true }))) return;
              await api.del(`/api/leave/${r.id}`);
              load();
            }), { kind: 'ghost', iconName: 'trash', title: 'Delete', small: true })) : ''),
        },
      ],
    }));
  }

  root.append(pageHeader('Leave', 'Requests, approvals and balances. Employees are emailed when a decision is made.', [btn('Request leave', request, { kind: 'primary', iconName: 'plus' })]),
    h('div', { class: 'toolbar' }, tabs), body);
  await load();
}

// --- Payroll ----------------------------------------------------------------

export async function payroll(root) {
  const runs = await api.get('/api/payroll');
  const reload = () => window.dispatchEvent(new HashChangeEvent('hashchange'));

  async function showRun(row) {
    const run = await api.get(`/api/payroll/${row.id}`);
    const m = openModal({
      title: `Payroll · ${fmtMonth(run.period)}`,
      size: 'modal-lg',
      body: [
        h('p', { class: 'muted' }, `Run on ${fmtDate(run.run_date)} by ${run.created_by_name || 'automation'} · booked as a Payroll expense.`),
        dataTable({
          rows: run.slips,
          columns: [
            { key: 'employee_name', label: 'Employee', render: s => h('strong', {}, s.employee_name) },
            { key: 'position', label: 'Role', render: s => s.position || '—' },
            { key: 'gross', label: 'Gross pay', align: 'right', render: s => money(s.gross) },
          ],
          foot: { employee_name: 'Total', gross: money(run.total_gross) },
        }),
      ],
      footer: [
        isAdmin() ? btn('Delete run', action(async () => {
          if (!(await confirmDialog({ title: 'Delete this payroll run?', message: 'The payslips and the matching expense will be removed.', confirmLabel: 'Delete', danger: true }))) return;
          await api.del(`/api/payroll/${run.id}`);
          m.close();
          reload();
        }, 'Payroll run deleted'), { kind: 'ghost-danger', iconName: 'trash' }) : h('span'),
        btn('Close', () => m.close()),
      ],
    });
  }

  async function runNow() {
    const period = h('input', { type: 'month', class: 'input', value: todayStr().slice(0, 7), 'aria-label': 'Month' });
    const preview = h('div');
    const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
    const confirmBtn = btn('Run payroll', null, { kind: 'primary' });
    const refreshPreview = async () => {
      error.hidden = true;
      try {
        const p = await api.get(`/api/payroll/preview?period=${period.value}`);
        confirmBtn.disabled = p.exists || !p.slips.length;
        preview.replaceChildren(p.exists
          ? h('p', { class: 'form-error' }, `Payroll for ${fmtMonth(p.period)} has already been run.`)
          : dataTable({
            rows: p.slips,
            empty: 'No active employees with a salary.',
            columns: [{ key: 'employee_name', label: 'Employee' }, { key: 'gross', label: 'Gross pay', align: 'right', render: s => money(s.gross) }],
            foot: { employee_name: 'Total', gross: money(p.total) },
          }));
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
      }
    };
    period.addEventListener('change', refreshPreview);
    const m = openModal({
      title: 'Run payroll',
      body: [h('p', { class: 'muted' }, 'Creates a payslip for every active employee (annual salary ÷ 12) and books the total as an expense.'), error,
        h('div', { class: 'field' }, h('label', {}, 'Month'), period), preview],
      footer: [h('span'), h('div', { class: 'row-gap' }, btn('Cancel', () => m.close()), confirmBtn)],
    });
    confirmBtn.addEventListener('click', action(async () => {
      await api.post('/api/payroll', { period: period.value });
      m.close();
      reload();
    }, 'Payroll completed'));
    refreshPreview();
  }

  root.append(
    pageHeader('Payroll', 'Monthly pay runs. Turn on automatic payroll in Settings to run it on a set day each month.', [btn('Run payroll', runNow, { kind: 'primary', iconName: 'play' })]),
    card(null, dataTable({
      rows: runs,
      empty: 'No payroll runs yet.',
      onRow: showRun,
      columns: [
        { key: 'period', label: 'Month', render: r => h('strong', {}, fmtMonth(r.period)) },
        { key: 'run_date', label: 'Run on', render: r => fmtDate(r.run_date) },
        { key: 'created_by_name', label: 'By', render: r => r.created_by_name || badge('info', 'Automation') },
        { key: 'employee_count', label: 'Employees', align: 'right' },
        { key: 'total_gross', label: 'Total gross', align: 'right', render: r => h('strong', {}, money(r.total_gross)) },
      ],
    })),
  );
}
