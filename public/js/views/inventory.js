// Products & stock, suppliers and purchase orders.
import { api, qs } from '../api.js';
import { resourcePage } from '../crud.js';
import { lineEditor } from '../lines.js';
import {
  action, backLink, badge, btn, card, confirmDialog, dataTable, fmtDate, fmtDateTime, formModal, h, icon, inputFor, isManager, money, navigate,
  num, openModal, pageHeader, searchBox, segmented, toast, todayStr,
} from '../ui.js';

const supplierOptions = async () => (await api.get('/api/suppliers')).map(s => [s.id, s.name]);
const categoryList = async () => api.get('/api/products/categories');

// --- Products ---------------------------------------------------------------

async function adjustStock(row, done) {
  await formModal({
    title: `Adjust stock · ${row.name}`,
    submitLabel: 'Adjust stock',
    intro: h('p', { class: 'muted' }, `Currently ${num(row.stock_qty)} in stock. Use a negative number to remove stock (damage, samples, stock-take).`),
    fields: [
      { name: 'qty_change', label: 'Change', type: 'number', step: 'any', required: true, placeholder: 'e.g. 10 or -2' },
      { name: 'reason', label: 'Reason', placeholder: 'Stock count, damaged, returned…' },
    ],
    onSubmit: async data => {
      await api.post(`/api/products/${row.id}/adjust`, data);
      toast('Stock updated');
      done();
    },
  });
}

async function stockHistory(row) {
  const moves = await api.get(`/api/products/${row.id}/movements`);
  openModal({
    title: `Stock history · ${row.name}`,
    size: 'modal-lg',
    body: dataTable({
      rows: moves,
      empty: 'No stock movements yet.',
      columns: [
        { key: 'created_at', label: 'When', render: m => fmtDateTime(m.created_at) },
        { key: 'reason', label: 'Reason', render: m => m.reason || '—' },
        { key: 'qty_change', label: 'Change', align: 'right', render: m => h('strong', { class: m.qty_change < 0 ? 'text-danger' : 'text-success' }, `${m.qty_change > 0 ? '+' : ''}${num(m.qty_change)}`) },
        { key: 'balance', label: 'Balance', align: 'right', render: m => num(m.balance) },
        { key: 'user_name', label: 'By', render: m => m.user_name || 'Automation' },
      ],
    }),
  });
}

export const products = resourcePage({
  title: 'Products & stock',
  subtitle: 'What you sell. Stock moves automatically with invoices and purchase orders.',
  resource: 'products',
  singular: 'product',
  canCreate: isManager,
  canEdit: isManager,
  canDelete: isManager,
  modalSize: 'modal-lg',
  filters: [
    { key: 'low', label: 'All stock levels', options: [['1', 'Low stock only']] },
    { key: 'active', label: 'Active & archived', options: [['1', 'Active'], ['0', 'Archived']], default: '1' },
  ],
  defaults: () => ({ track_stock: 1, active: 1, unit_price: 0, cost_price: 0, stock_qty: 0, reorder_level: 0, reorder_qty: 0 }),
  fields: row => [
    { name: 'name', label: 'Name', required: true },
    { name: 'sku', label: 'SKU', placeholder: 'Optional code' },
    { name: 'category', label: 'Category', list: categoryList, placeholder: 'e.g. Hardware' },
    { name: 'supplier_id', label: 'Supplier', type: 'select', options: supplierOptions, help: 'Needed for automatic reordering' },
    { name: 'unit_price', label: 'Sale price', type: 'number', step: '0.01', min: '0', required: true },
    { name: 'cost_price', label: 'Cost price', type: 'number', step: '0.01', min: '0' },
    { name: 'track_stock', label: 'Track stock for this item', type: 'checkbox', help: 'Turn off for services' },
    { name: 'active', label: 'Active (available on new invoices)', type: 'checkbox' },
    { type: 'section', label: 'Stock & reordering' },
    row ? null : { name: 'stock_qty', label: 'Opening stock', type: 'number', step: 'any' },
    { name: 'reorder_level', label: 'Reorder when stock reaches', type: 'number', step: 'any', min: '0', help: '0 turns off low-stock alerts' },
    { name: 'reorder_qty', label: 'Reorder quantity', type: 'number', step: 'any', min: '0', help: 'How many to order automatically' },
    { name: 'description', label: 'Description', type: 'textarea', rows: 2 },
  ].filter(Boolean),
  extraActions: (row, ctx) => (row.track_stock ? [
    { label: 'History', icon: 'clock', onClick: () => stockHistory(row) },
    isManager() ? { label: 'Adjust stock', icon: 'package', onClick: close => { close(); adjustStock(row, ctx.load); } } : null,
  ].filter(Boolean) : []),
  columns: [
    { key: 'name', label: 'Product', render: r => h('div', { class: 'cell-main' }, h('strong', {}, r.name, r.active ? null : h('span', { class: 'muted' }, ' (archived)')), h('small', {}, [r.sku, r.category].filter(Boolean).join(' · ') || '—')) },
    { key: 'supplier_name', label: 'Supplier', render: r => r.supplier_name || '—' },
    { key: 'unit_price', label: 'Price', align: 'right', render: r => money(r.unit_price) },
    { key: 'cost_price', label: 'Cost', align: 'right', render: r => money(r.cost_price) },
    {
      key: 'stock_qty', label: 'In stock', align: 'right',
      render: r => (r.track_stock ? h('span', { class: 'row-gap end' }, r.reorder_level > 0 && r.stock_qty <= r.reorder_level ? badge('overdue', 'Low') : null, h('strong', {}, num(r.stock_qty))) : h('span', { class: 'muted' }, 'Service')),
    },
    { key: 'reorder_level', label: 'Reorder at', align: 'right', render: r => (r.track_stock && r.reorder_level ? num(r.reorder_level) : '—') },
  ],
});

// --- Suppliers --------------------------------------------------------------

export const suppliers = resourcePage({
  title: 'Suppliers',
  subtitle: 'Who you buy from. Low-stock items are reordered from the product’s supplier.',
  resource: 'suppliers',
  singular: 'supplier',
  canDelete: isManager,
  fields: [
    { name: 'name', label: 'Company name', required: true },
    { name: 'contact_name', label: 'Contact person' },
    { name: 'email', label: 'Email', type: 'email', help: 'Purchase orders are emailed here when placed' },
    { name: 'phone', label: 'Phone', type: 'tel' },
    { name: 'address', label: 'Address', type: 'textarea', rows: 2 },
    { name: 'notes', label: 'Notes', type: 'textarea', rows: 2 },
  ],
  extraActions: row => [{ label: 'Purchase orders', icon: 'cart', onClick: close => { close(); navigate(`purchase-orders?supplier_id=${row.id}`); } }],
  columns: [
    { key: 'name', label: 'Supplier', render: r => h('div', { class: 'cell-main' }, h('strong', {}, r.name), r.contact_name ? h('small', {}, r.contact_name) : null) },
    { key: 'email', label: 'Email', render: r => r.email || '—' },
    { key: 'phone', label: 'Phone', render: r => r.phone || '—' },
    { key: 'product_count', label: 'Products', align: 'right' },
    { key: 'open_orders', label: 'Open orders', align: 'right', render: r => (r.open_orders ? badge('ordered', String(r.open_orders)) : '—') },
  ],
});

// --- Purchase orders --------------------------------------------------------

export async function purchaseOrders(root, params, query) {
  const filters = { status: query.status || 'open', q: '', supplier_id: query.supplier_id || '' };
  const tabs = h('div');
  const body = h('div');
  async function load() {
    tabs.replaceChildren(segmented([['open', 'Open'], ['draft', 'Drafts'], ['ordered', 'Ordered'], ['received', 'Received'], ['cancelled', 'Cancelled'], ['', 'All']], filters.status, v => { filters.status = v; load(); }));
    const rows = await api.get(`/api/purchase-orders${qs(filters)}`);
    body.replaceChildren(dataTable({
      rows,
      empty: 'No purchase orders here. Low-stock products get draft orders automatically.',
      onRow: r => navigate(`purchase-orders/${r.id}`),
      columns: [
        { key: 'number', label: 'Number', render: r => h('span', { class: 'row-gap' }, h('strong', {}, r.number), r.auto_generated ? h('span', { class: 'chip', title: 'Created by automation' }, icon('zap'), 'Auto') : null) },
        { key: 'supplier_name', label: 'Supplier' },
        { key: 'order_date', label: 'Ordered', render: r => fmtDate(r.order_date) },
        { key: 'expected_date', label: 'Expected', render: r => fmtDate(r.expected_date) },
        { key: 'status', label: 'Status', render: r => badge(r.status) },
        { key: 'total', label: 'Total', align: 'right', render: r => money(r.total) },
      ],
    }));
  }
  root.append(
    pageHeader('Purchase orders', 'Order stock from suppliers. Receiving an order updates stock and books the expense.', [
      h('a', { class: 'btn btn-primary', href: '#/purchase-orders/new' }, icon('plus'), h('span', {}, 'New purchase order')),
    ]),
    h('div', { class: 'toolbar' }, tabs, searchBox('', v => { filters.q = v; load(); }, 'Search number or supplier…')),
    body,
  );
  await load();
}

export async function poEditor(root, params) {
  const editing = !!params.id;
  const [po, supplierList, productList] = await Promise.all([
    editing ? api.get(`/api/purchase-orders/${params.id}`) : null,
    api.get('/api/suppliers'),
    api.get('/api/products?active=1'),
  ]);
  if (!supplierList.length) {
    root.append(backLink('purchase-orders', 'Purchase orders'), pageHeader('New purchase order'),
      card(null, h('div', { class: 'empty' }, h('p', {}, 'Add a supplier first.'), h('a', { class: 'btn btn-primary', href: '#/suppliers' }, 'Go to suppliers'))));
    return;
  }
  const values = po || { order_date: todayStr() };
  const inputs = {
    supplier_id: inputFor({ name: 'supplier_id', type: 'select', required: true, noEmpty: false, emptyLabel: 'Choose a supplier…', options: supplierList.map(s => [s.id, s.name]) }, values.supplier_id, 'po-supplier'),
    order_date: inputFor({ name: 'order_date', type: 'date', required: true }, values.order_date, 'po-order'),
    expected_date: inputFor({ name: 'expected_date', type: 'date' }, values.expected_date, 'po-expected'),
    notes: inputFor({ name: 'notes', type: 'textarea', rows: 3 }, values.notes, 'po-notes'),
  };
  const lines = lineEditor({ items: po?.items || [], products: productList.filter(p => p.track_stock), priceKey: 'unit_cost', productPrice: 'cost_price', priceLabel: 'Unit cost' });
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true });

  async function save(placeOrder) {
    error.hidden = true;
    const body = {
      supplier_id: inputs.supplier_id.value,
      order_date: inputs.order_date.value,
      expected_date: inputs.expected_date.value,
      notes: inputs.notes.value,
      items: lines.items(),
    };
    try {
      let saved = editing ? await api.put(`/api/purchase-orders/${po.id}`, body) : await api.post('/api/purchase-orders', body);
      if (placeOrder && saved.status === 'draft') saved = await api.post(`/api/purchase-orders/${saved.id}/order`);
      toast(placeOrder ? `Order ${saved.number} placed` : `Order ${saved.number} saved`);
      navigate(`purchase-orders/${saved.id}`);
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  const fieldBox = (text, key, cls = '') => h('div', { class: `field ${cls}` }, h('label', { for: inputs[key].id }, text), inputs[key]);
  const isDraft = !po || po.status === 'draft';
  root.append(
    backLink(editing ? `purchase-orders/${po.id}` : 'purchase-orders', editing ? po.number : 'Purchase orders'),
    pageHeader(editing ? `Edit ${po.number}` : 'New purchase order'),
    error,
    card(null, h('div', { class: 'form-grid cols-3' }, fieldBox('Supplier', 'supplier_id'), fieldBox('Order date', 'order_date'), fieldBox('Expected delivery', 'expected_date'))),
    card('Items', lines.el),
    card('Notes', h('div', { class: 'field' }, inputs.notes)),
    h('div', { class: 'sticky-actions' },
      h('a', { class: 'btn', href: editing ? `#/purchase-orders/${po.id}` : '#/purchase-orders' }, 'Cancel'),
      btn(isDraft ? 'Save draft' : 'Save changes', action(() => save(false)), { kind: isDraft ? '' : 'primary' }),
      isDraft ? btn('Save & place order', action(() => save(true)), { kind: 'primary', iconName: 'send' }) : null),
  );
}

export async function poDetail(root, { id }) {
  const po = await api.get(`/api/purchase-orders/${id}`);
  const reload = () => window.dispatchEvent(new HashChangeEvent('hashchange'));
  const open = ['draft', 'ordered'].includes(po.status);
  const actions = [];
  if (open) actions.push(h('a', { class: 'btn', href: `#/purchase-orders/${id}/edit` }, icon('edit'), h('span', {}, 'Edit')));
  if (po.status === 'draft') actions.push(btn('Place order', action(async () => { await api.post(`/api/purchase-orders/${id}/order`); reload(); }, 'Order placed — the supplier email is in the outbox'), { kind: 'primary', iconName: 'send' }));
  if (open) {
    actions.push(btn('Mark received', action(async () => {
      if (!(await confirmDialog({ title: 'Receive this order?', message: 'Stock will be added for every item and the cost booked as an Inventory expense.', confirmLabel: 'Receive' }))) return;
      await api.post(`/api/purchase-orders/${id}/receive`);
      reload();
    }, 'Stock received'), { kind: po.status === 'ordered' ? 'primary' : '', iconName: 'package' }));
  }
  actions.push(btn('Print', () => window.print(), { iconName: 'printer' }));
  if (open) actions.push(btn('Cancel order', action(async () => { await api.post(`/api/purchase-orders/${id}/cancel`); reload(); }, 'Order cancelled'), { kind: 'ghost-danger' }));
  if (['draft', 'cancelled'].includes(po.status)) {
    actions.push(btn('', action(async () => {
      if (!(await confirmDialog({ title: 'Delete this purchase order?', message: 'This cannot be undone.', confirmLabel: 'Delete', danger: true }))) return;
      await api.del(`/api/purchase-orders/${id}`);
      toast('Purchase order deleted');
      navigate('purchase-orders');
    }), { kind: 'ghost-danger', iconName: 'trash', title: 'Delete' }));
  }

  root.append(
    backLink('purchase-orders', 'Purchase orders'),
    pageHeader(po.number, `${po.supplier_name} · ${money(po.total)}`, actions),
    h('article', { class: 'invoice-doc' },
      h('div', { class: 'doc-head' },
        h('div', {}, h('h2', {}, 'Purchase order'), po.auto_generated ? h('span', { class: 'chip' }, icon('zap'), 'Created by automation') : null),
        h('div', { class: 'doc-meta' }, h('div', { class: 'doc-number' }, po.number), badge(po.status))),
      h('div', { class: 'doc-parties' },
        h('div', {}, h('small', { class: 'muted' }, 'Supplier'), h('strong', {}, po.supplier_name), po.supplier_contact ? h('div', {}, po.supplier_contact) : null,
          po.supplier_email ? h('div', {}, po.supplier_email) : null, po.supplier_address ? h('div', { class: 'pre' }, po.supplier_address) : null),
        h('dl', { class: 'doc-dates' }, h('dt', {}, 'Order date'), h('dd', {}, fmtDate(po.order_date)), h('dt', {}, 'Expected'), h('dd', {}, fmtDate(po.expected_date)),
          po.received_at ? [h('dt', {}, 'Received'), h('dd', {}, fmtDate(po.received_at))] : null)),
      h('table', { class: 'table doc-items' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Item'), h('th', { class: 'ta-right' }, 'Qty'), h('th', { class: 'ta-right' }, 'Unit cost'), h('th', { class: 'ta-right' }, 'Amount'))),
        h('tbody', {}, po.items.map(i => h('tr', {}, h('td', {}, i.description, i.sku ? h('small', { class: 'muted' }, ` · ${i.sku}`) : null), h('td', { class: 'ta-right' }, num(i.quantity)), h('td', { class: 'ta-right' }, money(i.unit_cost)), h('td', { class: 'ta-right' }, money(i.line_total)))))),
      h('div', { class: 'doc-totals' }, h('div', { class: 'grand' }, h('span', {}, 'Total'), h('span', {}, money(po.total)))),
      po.notes ? h('div', { class: 'doc-notes pre' }, po.notes) : null),
  );
}
