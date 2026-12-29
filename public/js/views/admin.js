// Settings, users, activity log and the signed-in user's profile.
import { api } from '../api.js';
import {
  action, badge, btn, buildForm, card, dataTable, fmtDateTime, formModal, h, isAdmin, pageHeader, readForm, relTime, state, toast,
} from '../ui.js';

const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'NZD', 'CHF', 'JPY', 'CNY', 'INR', 'SGD', 'HKD', 'ZAR', 'BRL', 'MXN', 'AED', 'SEK', 'NOK', 'DKK', 'PLN'];
const ROLE_HELP = { admin: 'Everything, including settings and users', manager: 'Everything except settings and users', staff: 'Day-to-day work; no reports, payroll or automation' };

const SECTIONS = [
  {
    title: 'Company',
    fields: [
      { name: 'company_name', label: 'Company name', required: true },
      { name: 'company_email', label: 'Company email', type: 'email', help: 'Used as the sender address if SMTP "from" is blank' },
      { name: 'company_phone', label: 'Phone' },
      { name: 'company_tax_id', label: 'Tax / registration number' },
      { name: 'company_address', label: 'Address', type: 'textarea', rows: 2 },
    ],
  },
  {
    title: 'Invoicing',
    fields: [
      { name: 'currency', label: 'Currency', type: 'select', required: true, options: CURRENCIES.map(c => [c, c]) },
      { name: 'tax_rate', label: 'Default tax rate (%)', type: 'number', step: '0.01', min: '0' },
      { name: 'payment_terms_days', label: 'Payment terms (days)', type: 'number', min: '0' },
      { name: 'invoice_prefix', label: 'Invoice number prefix' },
      { name: 'po_prefix', label: 'Purchase order prefix' },
      { name: 'invoice_footer', label: 'Invoice footer', type: 'textarea', rows: 2 },
    ],
  },
  {
    title: 'Automation jobs',
    intro: 'Background jobs the scheduler runs. Each one fires events that your automation rules react to.',
    fields: [
      { name: 'auto_mark_overdue', label: 'Mark unpaid invoices as overdue after their due date', type: 'checkbox', full: true },
      { name: 'auto_reminders', label: 'Send payment reminders for overdue invoices', type: 'checkbox', full: true },
      { name: 'reminder_interval_days', label: 'Days between reminders', type: 'number', min: '1' },
      { name: 'max_reminders', label: 'Maximum reminders per invoice', type: 'number', min: '0' },
      { name: 'auto_recurring', label: 'Create repeating invoices and expenses on schedule', type: 'checkbox', full: true },
      { name: 'recurring_auto_send', label: 'Send repeating invoices automatically (otherwise save as draft)', type: 'checkbox', full: true },
      { name: 'auto_low_stock', label: 'Watch stock levels and raise low-stock events', type: 'checkbox', full: true },
      { name: 'auto_task_overdue', label: 'Raise alerts for overdue tasks', type: 'checkbox', full: true },
      { name: 'auto_payroll', label: 'Run payroll automatically each month', type: 'checkbox', full: true },
      { name: 'payroll_day', label: 'Payroll day of month (1–28)', type: 'number', min: '1', max: '28' },
      { name: 'scheduler_interval_sec', label: 'Scheduler interval (seconds)', type: 'number', min: '10' },
    ],
  },
  {
    title: 'Email delivery (SMTP)',
    intro: 'Without SMTP, emails are kept in the outbox but not delivered. Most providers work: Gmail/Google Workspace (app password), Microsoft 365, Mailgun, SendGrid, Postmark, Amazon SES.',
    fields: [
      { name: 'smtp_host', label: 'SMTP host', placeholder: 'smtp.example.com' },
      { name: 'smtp_port', label: 'Port', type: 'number', placeholder: '587' },
      { name: 'smtp_user', label: 'Username', autocomplete: 'off' },
      { name: 'smtp_pass', label: 'Password', type: 'password', autocomplete: 'new-password' },
      { name: 'smtp_from', label: 'From address', type: 'email', placeholder: 'billing@yourcompany.com' },
      { name: 'smtp_secure', label: 'Use TLS from the start (port 465). Leave off for STARTTLS on 587.', type: 'checkbox', full: true },
    ],
  },
];

export async function settings(root) {
  const values = await api.get('/api/settings');
  const allFields = SECTIONS.flatMap(s => s.fields);
  const forms = SECTIONS.map(s => buildForm(s.fields, values));
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true });

  const save = action(async () => {
    error.hidden = true;
    const data = {};
    forms.forEach((form, i) => Object.assign(data, readForm(form, SECTIONS[i].fields)));
    for (const f of allFields) if (f.type === 'checkbox') data[f.name] = data[f.name] ? '1' : '0';
    try {
      const res = await api.put('/api/settings', data);
      Object.assign(state.company, res.company);
      const brand = document.querySelector('.brand-text small');
      if (brand) brand.textContent = res.company.name;
      toast('Settings saved');
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });

  const testEmail = action(async () => {
    const res = await api.post('/api/settings/test-email', { to: state.user.email });
    if (res.status === 'sent') toast(`Test email sent to ${res.to_addr}`);
    else toast(res.error || `Email status: ${res.status}`, 'error');
  });

  root.append(
    pageHeader('Settings', 'Company details, invoicing defaults, automation and email.'),
    error,
    h('div', { class: 'stack' }, SECTIONS.map((s, i) => card(s.title, [s.intro ? h('p', { class: 'muted small' }, s.intro) : null, forms[i]],
      { actions: s.title.startsWith('Email') ? [btn('Send test email', testEmail, { iconName: 'send', small: true })] : null }))),
    h('div', { class: 'sticky-actions' }, btn('Save settings', save, { kind: 'primary' })),
  );
}

// --- Users ------------------------------------------------------------------

export async function users(root) {
  const body = h('div');
  const userFields = editing => [
    { name: 'name', label: 'Name', required: true },
    { name: 'email', label: 'Email', type: 'email', required: true },
    { name: 'role', label: 'Role', type: 'select', required: true, options: Object.keys(ROLE_HELP).map(r => [r, `${r[0].toUpperCase()}${r.slice(1)} — ${ROLE_HELP[r]}`]), full: true },
    { name: 'password', label: editing ? 'New password (leave blank to keep)' : 'Password', type: 'password', required: !editing, autocomplete: 'new-password', help: 'At least 8 characters' },
    editing ? { name: 'active', label: 'Active (can sign in)', type: 'checkbox' } : null,
  ].filter(Boolean);

  const edit = row => formModal({
    title: row ? `Edit ${row.name}` : 'Invite a user',
    submitLabel: row ? 'Save' : 'Create user',
    fields: userFields(!!row),
    values: row || { role: 'staff' },
    intro: row ? null : h('p', { class: 'muted' }, 'Share the email and password with them; they can change the password from their profile.'),
    onSubmit: async data => {
      if (!data.password) delete data.password;
      if (row) await api.put(`/api/users/${row.id}`, data);
      else await api.post('/api/users', data);
      toast(row ? 'User updated' : 'User created');
      load();
    },
    onDelete: row && row.id !== state.user.id ? async () => { await api.del(`/api/users/${row.id}`); toast('User deleted'); load(); } : null,
  });

  async function load() {
    const rows = await api.get('/api/users');
    body.replaceChildren(card(null, dataTable({
      rows,
      onRow: edit,
      columns: [
        { key: 'name', label: 'Name', render: r => h('div', { class: 'cell-main' }, h('strong', {}, r.name, r.id === state.user.id ? h('span', { class: 'muted' }, ' (you)') : null), h('small', {}, r.email)) },
        { key: 'role', label: 'Role', render: r => badge(r.role === 'admin' ? 'active' : r.role === 'manager' ? 'sent' : 'draft', r.role) },
        { key: 'active', label: 'Status', render: r => (r.active ? badge('active') : badge('inactive', 'Deactivated')) },
        { key: 'last_login_at', label: 'Last sign-in', render: r => relTime(r.last_login_at) },
      ],
    })));
  }

  root.append(pageHeader('Users & access', 'Who can sign in and what they can do.', [btn('Invite user', () => edit(null), { kind: 'primary', iconName: 'plus' })]), body);
  await load();
}

// --- Activity log -----------------------------------------------------------

export async function activity(root) {
  const rows = await api.get('/api/activity');
  root.append(
    pageHeader('Activity log', 'A record of changes made by people and automations.'),
    card(null, dataTable({
      rows,
      empty: 'No activity yet.',
      columns: [
        { key: 'created_at', label: 'When', render: r => h('span', { class: 'nowrap' }, fmtDateTime(r.created_at)) },
        { key: 'user_name', label: 'Who', render: r => (r.user_id ? r.user_name : h('span', { class: 'chip' }, 'Automation')) },
        { key: 'action', label: 'Action', render: r => h('span', {}, `${r.action} ${r.entity}`) },
        { key: 'summary', label: 'Details', render: r => h('span', { class: 'truncate' }, r.summary || '—') },
      ],
    })),
  );
}

// --- Profile ----------------------------------------------------------------

export async function profile(root) {
  const profileFields = [
    { name: 'name', label: 'Name', required: true },
    { name: 'email', label: 'Email', type: 'email', required: true },
  ];
  const passwordFields = [
    { name: 'current_password', label: 'Current password', type: 'password', required: true, autocomplete: 'current-password' },
    { name: 'new_password', label: 'New password', type: 'password', required: true, autocomplete: 'new-password', help: 'At least 8 characters' },
  ];
  const pForm = buildForm(profileFields, state.user);
  const pwForm = buildForm(passwordFields, {});

  pForm.addEventListener('submit', action(async e => {
    e.preventDefault();
    const res = await api.put('/api/auth/profile', readForm(pForm, profileFields));
    Object.assign(state.user, res.user);
    document.querySelector('.user-meta strong').textContent = res.user.name;
  }, 'Profile updated'));
  pwForm.addEventListener('submit', action(async e => {
    e.preventDefault();
    await api.post('/api/auth/password', readForm(pwForm, passwordFields));
    pwForm.reset();
  }, 'Password changed. Other sessions were signed out.'));

  root.append(
    pageHeader('Your profile', `Signed in as ${state.user.role}${isAdmin() ? ' — you can manage settings and users' : ''}.`),
    h('div', { class: 'grid-2' },
      card('Details', [pForm, h('div', { class: 'form-actions' }, h('button', { class: 'btn btn-primary', type: 'submit', form: pForm.id }, 'Save'))]),
      card('Change password', [pwForm, h('div', { class: 'form-actions' }, h('button', { class: 'btn btn-primary', type: 'submit', form: pwForm.id }, 'Change password'))])),
  );
}
