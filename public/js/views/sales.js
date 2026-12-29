// Customers and invoices.
import { api, qs } from '../api.js';
import { resourcePage } from '../crud.js';
import { lineEditor } from '../lines.js';
import {
  action, addDaysStr, backLink, badge, btn, card, confirmDialog, dataTable, fmtDate, formModal, h, icon, inputFor, isManager, money, navigate,
  pageHeader, relTime, searchBox, segmented, selectFilter, stat, state, toast, todayStr,
} from '../ui.js';

const CUSTOMER_STATUS = [['lead', 'Lead'], ['prospect', 'Prospect'], ['active', 'Active'], ['inactive', 'Inactive']];
const REPEAT = [['none', 'Does not repeat'], ['weekly', 'Every week'], ['monthly', 'Every month'], ['quarterly', 'Every quarter'], ['yearly', 'Every year']];
const PAY_METHODS = ['Bank transfer', 'Card', 'Cash', 'Check', 'PayPal', 'Other'];

const customerFields = [
  { name: 'name', label: 'Contact name', required: true },
  { name: 'company', label: 'Company' },
  { name: 'email', label: 'Email', type: 'email' },
  { name: 'phone', label: 'Phone', type: 'tel' },
  { name: 'status', label: 'Status', type: 'select', options: CUSTOMER_STATUS, required: true },
  { name: 'address', label: 'Address', type: 'textarea', rows: 2 },
  { name: 'notes', label: 'Notes', type: 'textarea' },
];

// --- Customers --------------------------------------------------------------

export const customers = resourcePage({
  title: 'Customers',
  subtitle: 'Everyone you sell to, from first contact to loyal client.',
  resource: 'customers',
  singular: 'customer',
  fields: customerFields,
  defaults: () => ({ status: 'lead' }),
  filters: [{ key: 'status', label: 'All statuses', options: CUSTOMER_STATUS }],
  canDelete: () => isManager(),
  onRow: row => navigate(`customers/${row.id}`),
  columns: [
    { key: 'name', label: 'Name', render: r => h('div', { class: 'cell-main' }, h('strong', {}, r.name), r.company ? h('small', {}, r.company) : null) },
    { key: 'email', label: 'Email', render: r => r.email || '—' },
    { key: 'phone', label: 'Phone', render: r => r.phone || '—' },
    { key: 'status', label: 'Status', render: r => badge(r.status) },
    { key: 'balance', label: 'Owes you', align: 'right', render: r => (r.balance > 0 ? money(r.balance) : '—') },
    { key: 'lifetime_value', label: 'Lifetime paid', align: 'right', render: r => money(r.lifetime_value) },
  ],
});

export async function customerDetail(root, { id }) {
  const [c, invoiceRows, projectRows] = await Promise.all([
    api.get(`/api/customers/${id}`),
    api.get(`/api/invoices?customer_id=${id}`),
    api.get(`/api/projects?customer_id=${id}`),
  ]);
  const edit = () => formModal({
    title: 'Edit customer',
    fields: customerFields,
    values: c,
    onSubmit: async data => {
      await api.put(`/api/customers/${id}`, data);
      toast('Customer updated');
      navigate(`customers/${id}`);
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    },
    onDelete: isManager() ? async () => {
      await api.del(`/api/customers/${id}`);
      toast('Customer deleted');
      navigate('customers');
    } : null,
  });

  root.append(
    backLink('customers', 'Customers'),
    pageHeader(c.name, c.company || 'Customer', [
      btn('Edit', edit, { iconName: 'edit' }),
      h('a', { class: 'btn btn-primary', href: `#/invoices/new?customer=${id}` }, icon('plus'), h('span', {}, 'New invoice')),
    ]),
    h('div', { class: 'kpi-grid' },
      stat('Status', badge(c.status)),
      stat('Owes you', money(c.balance), `${c.invoice_count} invoice(s) in total`, c.balance > 0 ? 'warn' : ''),
      stat('Lifetime paid', money(c.lifetime_value)),
      stat('Customer since', fmtDate(c.created_at))),
    h('div', { class: 'grid-2 wide-right' },
      card('Contact', h('dl', { class: 'details' },
        h('dt', {}, 'Email'), h('dd', {}, c.email ? h('a', { href: `mailto:${c.email}` }, c.email) : '—'),
        h('dt', {}, 'Phone'), h('dd', {}, c.phone || '—'),
        h('dt', {}, 'Address'), h('dd', { class: 'pre' }, c.address || '—'),
        h('dt', {}, 'Notes'), h('dd', { class: 'pre' }, c.notes || '—'))),
      h('div', { class: 'stack' },
        card('Invoices', dataTable({
          rows: invoiceRows,
          empty: 'No invoices for this customer yet.',
          onRow: r => navigate(`invoices/${r.id}`),
          columns: [
            { key: 'number', label: 'Number', render: r => h('strong', {}, r.number) },
            { key: 'issue_date', label: 'Issued', render: r => fmtDate(r.issue_date) },
            { key: 'status', label: 'Status', render: r => badge(r.status) },
            { key: 'total', label: 'Total', align: 'right', render: r => money(r.total) },
            { key: 'balance', label: 'Balance', align: 'right', render: r => (r.balance > 0 ? money(r.balance) : '—') },
          ],
        })),
        projectRows.length ? card('Projects', dataTable({
          rows: projectRows,
          onRow: r => navigate(`tasks?project_id=${r.id}`),
          columns: [
            { key: 'name', label: 'Project', render: r => h('strong', {}, r.name) },
            { key: 'status', label: 'Status', render: r => badge(r.status) },
            { key: 'due_date', label: 'Due', render: r => fmtDate(r.due_date) },
          ],
        })) : null)),
  );
}

// --- Invoice list -----------------------------------------------------------

const STATUS_TABS = [['', 'All'], ['draft', 'Drafts'], ['unpaid', 'Unpaid'], ['overdue', 'Overdue'], ['paid', 'Paid'], ['recurring', 'Repeating'], ['void', 'Void']];

export async function invoices(root, params, query) {
  const filters = { status: query.status || '', q: query.q || '', customer_id: query.customer_id || '' };
  const customerOptions = (await api.get('/api/customers')).map(c => [c.id, c.name]);
  const tabs = h('div');
  const body = h('div');

  async function load() {
    tabs.replaceChildren(segmented(STATUS_TABS, filters.status, v => { filters.status = v; load(); }));
    const rows = await api.get(`/api/invoices${qs(filters)}`);
    const total = rows.reduce((s, r) => s + r.total, 0);
    const balance = rows.reduce((s, r) => s + (['sent', 'overdue'].includes(r.status) ? r.balance : 0), 0);
    body.replaceChildren(dataTable({
      rows,
      empty: filters.status || filters.q || filters.customer_id ? 'No invoices match.' : 'No invoices yet. Create your first one to start getting paid.',
      emptyActions: filters.status || filters.q ? [] : [h('a', { class: 'btn btn-primary', href: '#/invoices/new' }, 'Create invoice')],
      onRow: r => navigate(`invoices/${r.id}`),
      columns: [
        { key: 'number', label: 'Number', render: r => h('span', { class: 'row-gap' }, h('strong', {}, r.number), r.recurring !== 'none' ? h('span', { title: `Repeats ${r.recurring}` }, icon('repeat', 'muted')) : null) },
        { key: 'customer_name', label: 'Customer' },
        { key: 'issue_date', label: 'Issued', render: r => fmtDate(r.issue_date) },
        { key: 'due_date', label: 'Due', render: r => h('span', { class: r.status === 'overdue' ? 'text-danger' : '' }, fmtDate(r.due_date)) },
        { key: 'status', label: 'Status', render: r => badge(r.status) },
        { key: 'total', label: 'Total', align: 'right', render: r => money(r.total) },
        { key: 'balance', label: 'Balance due', align: 'right', render: r => (['sent', 'overdue'].includes(r.status) ? h('strong', {}, money(r.balance)) : '—') },
      ],
      foot: rows.length ? { number: `${rows.length} invoice${rows.length === 1 ? '' : 's'}`, total: money(total), balance: money(balance) } : null,
    }));
  }

  root.append(
    pageHeader('Invoices', 'Create, send and track invoices. Reminders and repeat billing run automatically.', [
      h('a', { class: 'btn btn-primary', href: '#/invoices/new' }, icon('plus'), h('span', {}, 'New invoice')),
    ]),
    h('div', { class: 'toolbar' },
      tabs,
      searchBox(filters.q, v => { filters.q = v; load(); }, 'Search number or customer…'),
      selectFilter('All customers', customerOptions, filters.customer_id, v => { filters.customer_id = v; load(); })),
    body,
  );
  await load();
}

// --- Invoice editor ---------------------------------------------------------

export async function invoiceEditor(root, params, query) {
  const editing = !!params.id;
  const [inv, customerList, productList] = await Promise.all([
    editing ? api.get(`/api/invoices/${params.id}`) : null,
    api.get('/api/customers'),
    api.get('/api/products?active=1'),
  ]);
  if (inv && ['paid', 'void'].includes(inv.status)) {
    toast('Paid and void invoices cannot be edited', 'error');
    navigate(`invoices/${inv.id}`);
    return;
  }
  const values = inv || {
    customer_id: query.customer || '',
    issue_date: todayStr(),
    due_date: addDaysStr(todayStr(), state.company.payment_terms_days),
    tax_rate: state.company.tax_rate,
    recurring: 'none',
  };
  if (!customerList.length) {
    root.append(backLink('invoices', 'Invoices'), pageHeader('New invoice'),
      card(null, h('div', { class: 'empty' }, h('p', {}, 'Add a customer before creating an invoice.'), h('a', { class: 'btn btn-primary', href: '#/customers' }, 'Go to customers'))));
    return;
  }

  const fields = {
    customer_id: { name: 'customer_id', type: 'select', required: true, emptyLabel: 'Choose a customer…', noEmpty: false, options: customerList.map(c => [c.id, c.company ? `${c.name} (${c.company})` : c.name]) },
    issue_date: { name: 'issue_date', type: 'date', required: true },
    due_date: { name: 'due_date', type: 'date', required: true },
    tax_rate: { name: 'tax_rate', type: 'number', step: '0.01', min: '0' },
    recurring: { name: 'recurring', type: 'select', options: REPEAT, required: true },
    notes: { name: 'notes', type: 'textarea', rows: 3, placeholder: 'Payment instructions, thank-you note…' },
  };
  const inputs = Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, inputFor(f, values[k], `inv-${k}`)]));
  const lines = lineEditor({
    items: inv?.items || [],
    products: productList,
    priceKey: 'unit_price',
    productPrice: 'unit_price',
    taxRate: () => Number(inputs.tax_rate.value) || 0,
  });
  inputs.tax_rate.addEventListener('input', lines.recalc);
  let dueTouched = editing;
  inputs.due_date.addEventListener('input', () => { dueTouched = true; });
  inputs.issue_date.addEventListener('input', () => {
    if (!dueTouched && inputs.issue_date.value) inputs.due_date.value = addDaysStr(inputs.issue_date.value, state.company.payment_terms_days);
  });

  const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
  const fieldBox = (text, key, cls = '') => h('div', { class: `field ${cls}` }, h('label', { for: `inv-${key}` }, text), inputs[key]);

  async function save(send) {
    error.hidden = true;
    const body = {
      customer_id: inputs.customer_id.value,
      issue_date: inputs.issue_date.value,
      due_date: inputs.due_date.value,
      tax_rate: inputs.tax_rate.value,
      recurring: inputs.recurring.value,
      notes: inputs.notes.value,
      items: lines.items(),
    };
    try {
      let saved;
      if (editing) {
        saved = await api.put(`/api/invoices/${inv.id}`, body);
        if (send && saved.status === 'draft') saved = await api.post(`/api/invoices/${inv.id}/send`);
      } else {
        saved = await api.post('/api/invoices', { ...body, status: send ? 'sent' : 'draft' });
      }
      toast(send ? `Invoice ${saved.number} sent` : `Invoice ${saved.number} saved`);
      navigate(`invoices/${saved.id}`);
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  const canSend = !inv || inv.status === 'draft';
  root.append(
    backLink(editing ? `invoices/${inv.id}` : 'invoices', editing ? inv.number : 'Invoices'),
    pageHeader(editing ? `Edit ${inv.number}` : 'New invoice', editing ? null : 'Stock for tracked products is deducted when the invoice is sent.'),
    error,
    card(null, h('div', { class: 'form-grid cols-3' },
      fieldBox('Customer', 'customer_id', 'span-2'),
      fieldBox('Repeat', 'recurring'),
      fieldBox('Issue date', 'issue_date'),
      fieldBox('Due date', 'due_date'),
      fieldBox('Tax rate (%)', 'tax_rate'))),
    card('Items', lines.el),
    card('Notes', h('div', { class: 'field' }, inputs.notes)),
    h('div', { class: 'sticky-actions' },
      h('a', { class: 'btn', href: editing ? `#/invoices/${inv.id}` : '#/invoices' }, 'Cancel'),
      btn(canSend ? 'Save draft' : 'Save changes', action(() => save(false)), { kind: canSend ? '' : 'primary' }),
      canSend ? btn('Save & send', action(() => save(true)), { kind: 'primary', iconName: 'send' }) : null),
  );
}

// --- Invoice detail ---------------------------------------------------------

export async function invoiceDetail(root, { id }) {
  const inv = await api.get(`/api/invoices/${id}`);
  const reload = () => window.dispatchEvent(new HashChangeEvent('hashchange'));
  const unpaid = ['sent', 'overdue'].includes(inv.status);
  const manager = isManager();

  const recordPayment = () => formModal({
    title: `Record payment · ${inv.number}`,
    submitLabel: 'Record payment',
    fields: [
      { name: 'amount', label: 'Amount', type: 'number', step: '0.01', min: '0.01', required: true, help: `Balance due: ${money(inv.balance)}` },
      { name: 'paid_at', label: 'Date received', type: 'date', required: true },
      { name: 'method', label: 'Method', type: 'select', options: PAY_METHODS.map(m => [m, m]), required: true },
      { name: 'reference', label: 'Reference', placeholder: 'Transaction ID, check number…' },
    ],
    values: { amount: inv.balance, paid_at: todayStr(), method: 'Bank transfer' },
    onSubmit: async data => {
      const res = await api.post(`/api/invoices/${id}/payments`, data);
      toast(res.status === 'paid' ? 'Invoice paid in full' : 'Payment recorded');
      reload();
    },
  });

  const actions = [];
  if (['draft', 'sent', 'overdue'].includes(inv.status)) actions.push(h('a', { class: 'btn', href: `#/invoices/${id}/edit` }, icon('edit'), h('span', {}, 'Edit')));
  if (inv.status === 'draft') actions.push(btn('Send invoice', action(async () => { await api.post(`/api/invoices/${id}/send`); reload(); }, 'Invoice sent — the customer email is in the outbox'), { kind: 'primary', iconName: 'send' }));
  if (inv.status !== 'void' && inv.status !== 'paid') actions.push(btn('Record payment', recordPayment, { kind: inv.status === 'draft' ? '' : 'primary', iconName: 'dollar' }));
  actions.push(btn('Print / PDF', () => window.print(), { iconName: 'printer' }));

  const more = [];
  if (unpaid) more.push(btn('Re-send', action(async () => { await api.post(`/api/invoices/${id}/send`); reload(); }, 'Invoice re-sent'), { kind: 'ghost', iconName: 'send' }));
  if (unpaid) more.push(btn('Send reminder now', action(async () => { await api.post(`/api/invoices/${id}/remind`); reload(); }, 'Reminder sent'), { kind: 'ghost', iconName: 'bell' }));
  more.push(btn('Duplicate', action(async () => { const copy = await api.post(`/api/invoices/${id}/duplicate`); navigate(`invoices/${copy.id}/edit`); }, 'Copied as a new draft'), { kind: 'ghost', iconName: 'copy' }));
  if (manager && inv.status !== 'void' && inv.amount_paid === 0 && inv.status !== 'draft') {
    more.push(btn('Void invoice', action(async () => {
      if (!(await confirmDialog({ title: 'Void this invoice?', message: 'It stays on record but no longer counts as owed. Stock is returned.', confirmLabel: 'Void invoice', danger: true }))) return;
      await api.post(`/api/invoices/${id}/void`);
      reload();
    }), { kind: 'ghost-danger', iconName: 'x' }));
  }
  if (manager && ['draft', 'void'].includes(inv.status)) {
    more.push(btn('Delete', action(async () => {
      if (!(await confirmDialog({ title: 'Delete this invoice?', message: 'This permanently removes it.', confirmLabel: 'Delete', danger: true }))) return;
      await api.del(`/api/invoices/${id}`);
      toast('Invoice deleted');
      navigate('invoices');
    }), { kind: 'ghost-danger', iconName: 'trash' }));
  }

  const repeat = h('select', {
    class: 'input', 'aria-label': 'Repeat', value: inv.recurring, disabled: inv.status === 'void',
    onchange: action(async e => {
      await api.post(`/api/invoices/${id}/recurring`, { recurring: e.target.value });
      reload();
    }, 'Repeat schedule updated'),
  }, REPEAT.map(([v, t]) => h('option', { value: v }, t)));

  const doc = h('article', { class: 'invoice-doc' },
    h('div', { class: 'doc-head' },
      h('div', {}, h('h2', {}, state.company.name), h('p', { class: 'muted' }, 'Invoice')),
      h('div', { class: 'doc-meta' }, h('div', { class: 'doc-number' }, inv.number), badge(inv.status))),
    h('div', { class: 'doc-parties' },
      h('div', {}, h('small', { class: 'muted' }, 'Bill to'), h('strong', {}, inv.customer_name), inv.customer_company ? h('div', {}, inv.customer_company) : null,
        inv.customer_address ? h('div', { class: 'pre' }, inv.customer_address) : null, inv.customer_email ? h('div', {}, inv.customer_email) : null),
      h('dl', { class: 'doc-dates' }, h('dt', {}, 'Issued'), h('dd', {}, fmtDate(inv.issue_date)), h('dt', {}, 'Due'), h('dd', {}, fmtDate(inv.due_date)),
        inv.parent_number ? [h('dt', {}, 'Series'), h('dd', {}, inv.parent_number)] : null)),
    h('table', { class: 'table doc-items' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Description'), h('th', { class: 'ta-right' }, 'Qty'), h('th', { class: 'ta-right' }, 'Price'), h('th', { class: 'ta-right' }, 'Amount'))),
      h('tbody', {}, inv.items.map(i => h('tr', {}, h('td', {}, i.description), h('td', { class: 'ta-right' }, i.quantity), h('td', { class: 'ta-right' }, money(i.unit_price)), h('td', { class: 'ta-right' }, money(i.line_total)))))),
    h('div', { class: 'doc-totals' },
      h('div', {}, h('span', {}, 'Subtotal'), h('span', {}, money(inv.subtotal))),
      h('div', {}, h('span', {}, `Tax (${inv.tax_rate}%)`), h('span', {}, money(inv.tax_total))),
      h('div', { class: 'grand' }, h('span', {}, 'Total'), h('span', {}, money(inv.total))),
      inv.amount_paid > 0 ? h('div', {}, h('span', {}, 'Paid'), h('span', {}, `− ${money(inv.amount_paid)}`)) : null,
      h('div', { class: 'grand' }, h('span', {}, 'Balance due'), h('span', {}, money(inv.balance)))),
    inv.notes ? h('div', { class: 'doc-notes pre' }, inv.notes) : null);

  const side = h('div', { class: 'stack' },
    card('Status', h('div', { class: 'stack-sm' },
      h('div', { class: 'big-number' }, money(inv.balance), h('small', { class: 'muted' }, ' due')),
      h('div', { class: 'muted' }, inv.status === 'paid' ? `Paid on ${fmtDate(inv.paid_at)}` : inv.status === 'overdue' ? `Overdue since ${fmtDate(inv.due_date)}` : `Due ${fmtDate(inv.due_date)}`),
      inv.sent_at ? h('small', { class: 'muted' }, `Sent ${relTime(inv.sent_at)}`) : null,
      inv.reminders_sent ? h('small', { class: 'muted' }, `${inv.reminders_sent} reminder(s) sent, last ${relTime(inv.last_reminder_at)}`) : null,
      more.length ? h('div', { class: 'action-list' }, more) : null)),
    card('Repeat billing', h('div', { class: 'stack-sm' }, repeat,
      inv.recurring !== 'none' && inv.next_recur_date ? h('small', { class: 'muted' }, `Next invoice will be created on ${fmtDate(inv.next_recur_date)}.`) : h('small', { class: 'muted' }, 'Turn this into a subscription — copies are created and sent automatically.'),
      inv.generated.length ? h('div', { class: 'list compact' }, inv.generated.slice(0, 6).map(g => h('a', { class: 'list-item', href: `#/invoices/${g.id}` }, h('span', {}, g.number, h('small', { class: 'muted' }, ` ${fmtDate(g.issue_date)}`)), badge(g.status)))) : null)),
    card('Payments', inv.payments.length
      ? h('div', { class: 'list compact' }, inv.payments.map(p => h('div', { class: 'list-item' },
        h('span', { class: 'list-main' }, h('strong', {}, money(p.amount)), h('small', {}, `${fmtDate(p.paid_at)} · ${p.method || ''}${p.reference ? ` · ${p.reference}` : ''}`)),
        manager ? h('button', {
          class: 'icon-btn', type: 'button', 'aria-label': 'Remove payment',
          onclick: action(async () => {
            if (!(await confirmDialog({ title: 'Remove this payment?', message: `${money(p.amount)} on ${fmtDate(p.paid_at)} will be removed and the balance restored.`, confirmLabel: 'Remove', danger: true }))) return;
            await api.del(`/api/invoices/${id}/payments/${p.id}`);
            reload();
          }),
        }, icon('trash')) : null)))
      : h('p', { class: 'muted' }, 'No payments yet.')));

  root.append(
    backLink('invoices', 'Invoices'),
    pageHeader(inv.number, `${inv.customer_name} · ${money(inv.total)}`, actions),
    h('div', { class: 'grid-2 wide-left' }, doc, side),
  );
}
