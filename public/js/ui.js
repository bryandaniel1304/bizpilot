// DOM helpers, formatting and shared UI components. All text goes through textContent (no HTML injection).
import { ICONS } from './icons.js';

export const state = {
  user: null,
  company: { name: 'BizPilot', currency: 'USD', tax_rate: 0, payment_terms_days: 30 },
};

export const isManager = () => ['admin', 'manager'].includes(state.user?.role);
export const isAdmin = () => state.user?.role === 'admin';

// --- DOM --------------------------------------------------------------------

export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  let value;
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k === 'value') value = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  if (value !== undefined) el.value = value;
  return el;
}

/** Replaces an element's children; like replaceChildren but skips null/false and flattens arrays. */
export function fill(el, ...children) {
  el.replaceChildren();
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function icon(name, cls = '') {
  const span = document.createElement('span');
  span.className = `icon ${cls}`;
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ''}</svg>`;
  return span;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
export function svg(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  for (const c of children.flat(Infinity)) if (c != null) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

export function btn(label, onclick, { kind = '', iconName, type = 'button', title, disabled, small } = {}) {
  return h('button', {
    type, class: `btn ${kind ? `btn-${kind}` : ''} ${small ? 'btn-sm' : ''} ${label ? '' : 'btn-icon'}`.trim(),
    onclick, title: title || (label ? null : undefined), 'aria-label': label ? null : title, disabled,
  }, iconName ? icon(iconName) : null, label ? h('span', {}, label) : null);
}

export const navigate = path => {
  location.hash = `#/${path.replace(/^#?\/?/, '')}`;
};
export const refresh = () => window.dispatchEvent(new HashChangeEvent('hashchange'));

export function debounce(fn, ms = 250) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

// --- Formatting -------------------------------------------------------------

const moneyFormats = new Map();
export function money(v, { compact = false } = {}) {
  const key = `${state.company.currency}|${compact}`;
  let fmt = moneyFormats.get(key);
  if (!fmt) {
    try {
      fmt = new Intl.NumberFormat(undefined, {
        style: 'currency', currency: state.company.currency || 'USD',
        ...(compact ? { notation: 'compact', maximumFractionDigits: 1 } : {}),
      });
    } catch {
      fmt = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    moneyFormats.set(key, fmt);
  }
  return fmt.format(Number(v) || 0);
}

export const num = v => new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(Number(v) || 0);

const toDate = s => new Date(String(s).length === 10 ? `${s}T00:00:00` : String(s).replace(' ', 'T'));

export function fmtDate(s) {
  if (!s) return '—';
  const d = toDate(s);
  return Number.isNaN(d.getTime()) ? s : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function fmtDateTime(s) {
  if (!s) return '—';
  const d = toDate(s);
  return Number.isNaN(d.getTime()) ? s : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function fmtMonth(ym) {
  const d = new Date(`${ym}-01T00:00:00`);
  return d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
}

export function relTime(s) {
  if (!s) return 'never';
  const diff = (Date.now() - toDate(s).getTime()) / 1000;
  if (diff < 45) return 'just now';
  if (diff < 3600) return `${Math.round(diff / 60)} min ago`;
  if (diff < 86_400) return `${Math.round(diff / 3600)} h ago`;
  if (diff < 86_400 * 7) return `${Math.round(diff / 86_400)} d ago`;
  return fmtDate(s);
}

export function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function addDaysStr(s, n) {
  const d = toDate(s);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const label = s => String(s ?? '').replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
export const initials = name => String(name || '?').split(/\s+/).map(p => p[0]).slice(0, 2).join('').toUpperCase();

const TONES = {
  paid: 'success', active: 'success', approved: 'success', success: 'success', received: 'success', done: 'success', completed: 'success', sent: 'info',
  overdue: 'danger', failed: 'danger', error: 'danger', rejected: 'danger', urgent: 'danger', terminated: 'neutral',
  draft: 'neutral', void: 'neutral', cancelled: 'neutral', inactive: 'neutral', low: 'neutral', logged: 'neutral', skipped: 'neutral',
  pending: 'warning', queued: 'warning', high: 'warning', on_hold: 'warning', on_leave: 'warning', review: 'warning', prospect: 'warning',
  ordered: 'info', in_progress: 'info', lead: 'info', planning: 'info', medium: 'info', todo: 'neutral',
};

export function badge(value, text) {
  return h('span', { class: `badge badge-${TONES[value] || 'neutral'}` }, text ?? label(value));
}

// --- Feedback ---------------------------------------------------------------

export function toast(message, type = 'success') {
  let host = document.querySelector('.toasts');
  if (!host) host = document.body.appendChild(h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }));
  const t = h('div', { class: `toast toast-${type}` }, icon(type === 'error' ? 'alert' : 'check'), h('span', {}, message));
  host.append(t);
  setTimeout(() => {
    t.classList.add('out');
    setTimeout(() => t.remove(), 250);
  }, type === 'error' ? 6000 : 3500);
}

/** Wraps an async click handler: disables the button and reports errors as toasts. */
export function action(fn, successMessage) {
  return async event => {
    const button = event?.currentTarget;
    if (button) button.disabled = true;
    try {
      const result = await fn(event);
      if (successMessage) toast(typeof successMessage === 'function' ? successMessage(result) : successMessage);
      return result;
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      if (button?.isConnected) button.disabled = false;
    }
  };
}

export const emptyState = (text, ...actions) => h('div', { class: 'empty' }, h('div', { class: 'empty-art' }, icon('layers')), h('p', {}, text), actions.length ? h('div', { class: 'row-gap' }, actions) : null);
export const loading = () => h('div', { class: 'loading' }, h('span', { class: 'spinner' }), 'Loading…');

export function pageHeader(title, subtitle, actions = []) {
  return h('header', { class: 'page-head' },
    h('div', { class: 'page-title' }, h('h1', {}, title), subtitle ? h('p', { class: 'muted' }, subtitle) : null),
    h('div', { class: 'page-actions' }, actions));
}

export function backLink(path, text) {
  return h('a', { class: 'back-link', href: `#/${path}` }, icon('arrowLeft'), text);
}

export function card(title, body, { actions, cls = '' } = {}) {
  return h('section', { class: `card ${cls}` },
    title ? h('div', { class: 'card-head' }, h('h2', {}, title), actions ? h('div', { class: 'row-gap' }, actions) : null) : null,
    h('div', { class: 'card-body' }, body));
}

// --- Modals -----------------------------------------------------------------

export function openModal({ title, body, footer, size = '', onClose }) {
  const previouslyFocused = document.activeElement;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    overlay.remove();
    document.removeEventListener('keydown', onKey);
    previouslyFocused?.focus?.();
    onClose?.();
  };
  const onKey = e => {
    const top = [...document.querySelectorAll('.modal-overlay')].pop();
    if (e.key === 'Escape' && top === overlay) close();
  };
  const overlay = h('div', { class: 'modal-overlay', onmousedown: e => { if (e.target === overlay) close(); } },
    h('div', { class: `modal ${size}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'modal-head' }, h('h2', {}, title), h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: close }, icon('x'))),
      h('div', { class: 'modal-body' }, body),
      footer ? h('div', { class: 'modal-foot' }, footer) : null));
  document.body.append(overlay);
  document.addEventListener('keydown', onKey);
  requestAnimationFrame(() => overlay.querySelector('.modal-body input:not([type=hidden]):not([type=checkbox]), .modal-body select, .modal-body textarea, .modal-foot .btn-primary')?.focus());
  return { close, overlay };
}

export function confirmDialog({ title = 'Are you sure?', message, confirmLabel = 'Confirm', danger = false }) {
  return new Promise(resolve => {
    let answered = false;
    const answer = v => {
      answered = true;
      m.close();
      resolve(v);
    };
    const m = openModal({
      title,
      body: h('p', { class: 'confirm-text' }, message),
      footer: [btn('Cancel', () => answer(false)), btn(confirmLabel, () => answer(true), { kind: danger ? 'danger' : 'primary' })],
      size: 'modal-sm',
      onClose: () => { if (!answered) resolve(false); },
    });
  });
}

// --- Forms ------------------------------------------------------------------

let formSeq = 0;

/** Resolves async `options` / `list` (datalist suggestions) functions so fields can be rendered synchronously. */
export async function resolveFields(fields) {
  return Promise.all(fields.map(async f => ({
    ...f,
    options: typeof f.options === 'function' ? await f.options() : f.options,
    list: typeof f.list === 'function' ? await f.list() : f.list,
  })));
}

const optValue = o => (Array.isArray(o) ? o[0] : o?.value ?? o);
const optLabel = o => (Array.isArray(o) ? o[1] : o?.label ?? o);

export function inputFor(f, value, id = `f${++formSeq}`) {
  const common = { id, name: f.name, required: f.required, disabled: f.disabled, placeholder: f.placeholder };
  const v = value ?? f.default ?? '';
  switch (f.type) {
    case 'textarea':
      return h('textarea', { ...common, rows: f.rows || 3, value: v });
    case 'select':
      return h('select', { ...common, value: v === null ? '' : String(v) },
        f.required && f.noEmpty !== false ? null : h('option', { value: '' }, f.emptyLabel || '—'),
        (f.options || []).map(o => h('option', { value: optValue(o) }, optLabel(o))));
    case 'checkbox':
      return h('input', { ...common, type: 'checkbox', checked: v === true || v === 1 || v === '1' });
    default: {
      const input = h('input', { ...common, type: f.type || 'text', step: f.step, min: f.min, max: f.max, list: f.list ? `${id}-list` : null, autocomplete: f.autocomplete || 'off', value: v });
      if (!f.list) return input;
      return [input, h('datalist', { id: `${id}-list` }, f.list.map(o => h('option', { value: o })))];
    }
  }
}

export function buildForm(fields, values = {}) {
  const form = h('form', { class: 'form-grid', id: `form${++formSeq}` });
  for (const f of fields) {
    if (f.type === 'section') {
      form.append(h('h3', { class: 'form-section full' }, f.label));
      continue;
    }
    const id = `${form.id}-${f.name}`;
    const control = inputFor(f, values[f.name], id);
    const wide = f.full || f.type === 'textarea';
    if (f.type === 'checkbox') {
      form.append(h('div', { class: `field field-check ${wide ? 'full' : ''}` }, h('label', { for: id }, control, h('span', {}, f.label)), f.help ? h('small', { class: 'help' }, f.help) : null));
    } else {
      form.append(h('div', { class: `field ${wide ? 'full' : ''}` },
        h('label', { for: id }, f.label, f.required ? h('span', { class: 'req', 'aria-hidden': 'true' }, ' *') : null),
        control,
        f.help ? h('small', { class: 'help' }, f.help) : null));
    }
  }
  return form;
}

export function readForm(form, fields) {
  const out = {};
  for (const f of fields) {
    if (f.type === 'section') continue;
    const el = form.elements[f.name];
    if (!el) continue;
    out[f.name] = f.type === 'checkbox' ? el.checked : el.value;
  }
  return out;
}

/**
 * A modal form. onSubmit(data) may throw to show an error inline.
 * extra: [{ label, onClick(close), kind }] buttons on the left of the footer.
 */
export async function formModal({ title, fields, values = {}, submitLabel = 'Save', onSubmit, onDelete, deleteLabel = 'Delete', extra = [], size = '', readOnly = false, intro }) {
  const resolved = await resolveFields(fields);
  const form = buildForm(resolved, values);
  if (readOnly) form.querySelectorAll('input, select, textarea').forEach(el => { el.disabled = true; });
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
  const saveBtn = h('button', { class: 'btn btn-primary', type: 'submit', form: form.id }, submitLabel);
  const left = h('div', { class: 'row-gap foot-left' });
  if (onDelete && !readOnly) {
    left.append(btn(deleteLabel, async () => {
      if (!(await confirmDialog({ title: `${deleteLabel}?`, message: 'This cannot be undone.', confirmLabel: deleteLabel, danger: true }))) return;
      try {
        await onDelete();
        m.close();
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
      }
    }, { kind: 'ghost-danger', iconName: 'trash' }));
  }
  for (const x of extra) left.append(btn(x.label, () => x.onClick(m.close), { kind: x.kind || 'ghost', iconName: x.icon }));
  const m = openModal({
    title,
    size,
    body: [intro || null, error, form],
    footer: [left, h('div', { class: 'row-gap' }, btn(readOnly ? 'Close' : 'Cancel', () => m.close()), readOnly ? null : saveBtn)],
  });
  form.addEventListener('submit', async e => {
    e.preventDefault();
    saveBtn.disabled = true;
    error.hidden = true;
    try {
      await onSubmit(readForm(form, resolved), form);
      m.close();
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      m.overlay.querySelector('.modal-body').scrollTop = 0;
    } finally {
      saveBtn.disabled = false;
    }
  });
  return m;
}

// --- Tables -----------------------------------------------------------------

/** columns: [{ key, label, render(row), align: 'right', cls }] */
export function dataTable({ columns, rows, onRow, empty = 'Nothing here yet.', foot, emptyActions = [] }) {
  if (!rows.length) return emptyState(empty, ...emptyActions);
  const cell = (tag, c, content) => h(tag, { class: [c.align === 'right' ? 'ta-right' : '', c.cls || ''].join(' ').trim() || null }, content);
  return h('div', { class: 'table-wrap' },
    h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, columns.map(c => cell('th', c, c.label)))),
      h('tbody', {}, rows.map(r => h('tr', {
        class: onRow ? 'clickable' : null,
        tabindex: onRow ? '0' : null,
        onclick: onRow ? e => { if (!e.target.closest('button, a, input, select')) onRow(r); } : null,
        onkeydown: onRow ? e => { if (e.key === 'Enter' && e.target === e.currentTarget) onRow(r); } : null,
      }, columns.map(c => cell('td', c, c.render ? c.render(r) : r[c.key] ?? '—'))))),
      foot ? h('tfoot', {}, h('tr', {}, columns.map(c => cell('td', c, foot[c.key] ?? '')))) : null));
}

export function segmented(options, value, onChange) {
  const wrap = h('div', { class: 'segmented', role: 'tablist' });
  for (const [v, text] of options) {
    wrap.append(h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(v === value), class: v === value ? 'active' : null,
      onclick: () => onChange(v),
    }, text));
  }
  return wrap;
}

export function searchBox(value, onInput, placeholder = 'Search…') {
  return h('label', { class: 'search-box' }, icon('search'),
    h('input', { type: 'search', placeholder, value, 'aria-label': placeholder, oninput: debounce(e => onInput(e.target.value.trim()), 250) }));
}

export function selectFilter(labelText, options, value, onChange) {
  return h('select', { class: 'filter-select', 'aria-label': labelText, value: value ?? '', onchange: e => onChange(e.target.value) },
    h('option', { value: '' }, labelText),
    options.map(o => h('option', { value: optValue(o) }, optLabel(o))));
}

export function stat(labelText, value, sub, tone = '') {
  return h('div', { class: `kpi ${tone ? `kpi-${tone}` : ''}` },
    h('div', { class: 'kpi-label' }, labelText),
    h('div', { class: 'kpi-value' }, value),
    sub ? h('div', { class: 'kpi-sub' }, sub) : null);
}

export function progress(done, total) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return h('div', { class: 'progress', title: `${done} of ${total} done` },
    h('div', { class: 'progress-bar' }, h('span', { style: `width:${pct}%` })), h('small', {}, `${done}/${total}`));
}

// --- Charts -----------------------------------------------------------------

function niceMax(v) {
  if (v <= 0) return 1;
  const exp = 10 ** Math.floor(Math.log10(v));
  const f = v / exp;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * exp;
}

/** Grouped vertical bar chart. series: [{ name, values, cls }] where cls is c1|c2|c3. */
export function barChart({ labels, series, height = 240, format = v => money(v, { compact: true }) }) {
  const W = 640;
  const H = height;
  const pad = { l: 56, r: 8, t: 12, b: 28 };
  const max = niceMax(Math.max(0, ...series.flatMap(s => s.values)));
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;
  const groupW = plotW / labels.length;
  const barW = Math.min(26, (groupW * 0.62) / series.length);
  const y = v => pad.t + plotH - (v / max) * plotH;
  const grid = [0, 0.25, 0.5, 0.75, 1].map(f => [
    svg('line', { x1: pad.l, x2: W - pad.r, y1: y(max * f), y2: y(max * f), class: f === 0 ? 'axis' : 'grid' }),
    svg('text', { x: pad.l - 8, y: y(max * f) + 4, 'text-anchor': 'end', class: 'tick' }, format(max * f)),
  ]);
  const bars = labels.map((lab, i) => {
    const cx = pad.l + groupW * i + groupW / 2;
    const start = cx - (barW * series.length + 4 * (series.length - 1)) / 2;
    return [
      ...series.map((s, j) => {
        const v = s.values[i] || 0;
        const top = y(v);
        return svg('rect', { x: start + j * (barW + 4), y: top, width: barW, height: Math.max(0, pad.t + plotH - top), rx: 4, class: `bar ${s.cls}` },
          svg('title', {}, `${s.name}, ${lab}: ${money(v)}`));
      }),
      svg('text', { x: cx, y: H - 8, 'text-anchor': 'middle', class: 'tick' }, lab),
    ];
  });
  return h('div', { class: 'chart' },
    h('div', { class: 'legend' }, series.map(s => h('span', {}, h('i', { class: `swatch ${s.cls}` }), s.name))),
    svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': series.map(s => s.name).join(' and ') }, grid, bars));
}

/** Horizontal bars for ranked lists. rows: [{ label, value }] */
export function barList(rows, format = money) {
  const max = Math.max(1, ...rows.map(r => r.value));
  return h('div', { class: 'bar-list' }, rows.map(r => h('div', { class: 'bar-row' },
    h('div', { class: 'bar-row-label' }, h('span', {}, r.label), h('strong', {}, format(r.value))),
    h('div', { class: 'bar-track' }, h('span', { style: `width:${Math.max(2, (r.value / max) * 100)}%` })))));
}
