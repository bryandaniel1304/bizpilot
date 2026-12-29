// Line-item editor shared by invoices (unit_price) and purchase orders (unit_cost).
import { fill, h, icon, money } from './ui.js';

const round2 = n => Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;

/**
 * opts: { items, products, priceKey: 'unit_price' | 'unit_cost', productPrice: 'unit_price' | 'cost_price',
 *         taxRate(): number | null, onChange() }
 */
export function lineEditor({ items, products, priceKey, productPrice, taxRate = () => null, priceLabel = 'Price' }) {
  const lines = items.length ? items.map(i => ({ ...i })) : [{ product_id: '', description: '', quantity: 1, [priceKey]: '' }];
  const tbody = h('tbody');
  const totals = h('div', { class: 'totals' });

  function recalc() {
    const subtotal = round2(lines.reduce((s, l) => s + round2((Number(l.quantity) || 0) * (Number(l[priceKey]) || 0)), 0));
    const rate = taxRate();
    const tax = rate == null ? null : round2((subtotal * rate) / 100);
    fill(totals,
      h('div', {}, h('span', {}, 'Subtotal'), h('strong', {}, money(subtotal))),
      tax == null ? null : h('div', {}, h('span', {}, `Tax (${rate}%)`), h('strong', {}, money(tax))),
      h('div', { class: 'grand' }, h('span', {}, 'Total'), h('strong', {}, money(subtotal + (tax || 0)))),
    );
    for (const l of lines) l._cell && (l._cell.textContent = money((Number(l.quantity) || 0) * (Number(l[priceKey]) || 0)));
  }

  function row(line) {
    const desc = h('input', { class: 'input', 'aria-label': 'Description', placeholder: 'Description', value: line.description || '', oninput: e => { line.description = e.target.value; } });
    const qty = h('input', { class: 'input num', type: 'number', min: '0', step: 'any', 'aria-label': 'Quantity', value: line.quantity ?? 1, oninput: e => { line.quantity = e.target.value; recalc(); } });
    const price = h('input', { class: 'input num', type: 'number', min: '0', step: '0.01', 'aria-label': priceLabel, value: line[priceKey] ?? '', oninput: e => { line[priceKey] = e.target.value; recalc(); } });
    const product = h('select', {
      class: 'input', 'aria-label': 'Product',
      value: line.product_id ? String(line.product_id) : '',
      onchange: e => {
        const p = products.find(x => String(x.id) === e.target.value);
        line.product_id = p ? p.id : '';
        if (p) {
          line.description = p.name;
          line[priceKey] = p[productPrice];
          desc.value = p.name;
          price.value = p[productPrice];
        }
        recalc();
      },
    }, h('option', { value: '' }, 'Custom item'), products.map(p => h('option', { value: String(p.id) }, `${p.name}${p.sku ? ` · ${p.sku}` : ''}${p.track_stock ? ` (${p.stock_qty} in stock)` : ''}`)));
    line._cell = h('td', { class: 'ta-right line-total' });
    return h('tr', {},
      h('td', { class: 'line-item' }, product, desc),
      h('td', { class: 'line-qty' }, qty),
      h('td', { class: 'line-price' }, price),
      line._cell,
      h('td', { class: 'line-remove' }, h('button', {
        type: 'button', class: 'icon-btn', 'aria-label': 'Remove line',
        onclick: () => {
          if (lines.length === 1) return;
          lines.splice(lines.indexOf(line), 1);
          render();
        },
      }, icon('trash'))));
  }

  function render() {
    tbody.replaceChildren(...lines.map(row));
    recalc();
  }

  const el = h('div', { class: 'lines' },
    h('div', { class: 'table-wrap' }, h('table', { class: 'table lines-table' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Item'), h('th', {}, 'Qty'), h('th', {}, priceLabel), h('th', { class: 'ta-right' }, 'Amount'), h('th', {}))),
      tbody)),
    h('div', { class: 'lines-foot' },
      h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => { lines.push({ product_id: '', description: '', quantity: 1, [priceKey]: '' }); render(); tbody.lastElementChild?.querySelector('select')?.focus(); } }, icon('plus'), h('span', {}, 'Add line')),
      totals));
  render();

  return {
    el,
    recalc,
    items: () => lines.map(l => ({ product_id: l.product_id || null, description: l.description, quantity: l.quantity, [priceKey]: l[priceKey] })),
  };
}
