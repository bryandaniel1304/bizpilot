// App shell: authentication, navigation, routing, notifications and global search.
import { api } from './api.js';
import { debounce, emptyState, h, icon, initials, isAdmin, isManager, loading, relTime, state, toast } from './ui.js';
import { loginView, setupView } from './views/auth.js';
import { dashboard } from './views/dashboard.js';
import * as sales from './views/sales.js';
import * as inventory from './views/inventory.js';
import * as work from './views/work.js';
import * as finance from './views/finance.js';
import * as people from './views/people.js';
import * as automation from './views/automation.js';
import * as admin from './views/admin.js';

const NAV = [
  { items: [['dashboard', 'Dashboard', 'home']] },
  { title: 'Sales', items: [['customers', 'Customers', 'users'], ['invoices', 'Invoices', 'file']] },
  { title: 'Operations', items: [['products', 'Products & stock', 'box'], ['suppliers', 'Suppliers', 'truck', 'manager'], ['purchase-orders', 'Purchase orders', 'cart', 'manager'], ['projects', 'Projects', 'layers'], ['tasks', 'Tasks', 'check']] },
  { title: 'Finance', items: [['expenses', 'Expenses', 'card'], ['reports', 'Reports', 'chart', 'manager']] },
  { title: 'People', items: [['employees', 'Employees', 'user'], ['leave', 'Leave', 'calendar'], ['payroll', 'Payroll', 'dollar', 'manager']] },
  { title: 'Automation', role: 'manager', items: [['automations', 'Rules', 'zap'], ['outbox', 'Email outbox', 'mail'], ['activity', 'Activity log', 'activity']] },
  { title: 'Admin', role: 'admin', items: [['settings', 'Settings', 'sliders'], ['users', 'Users & access', 'shield']] },
];

const ROUTES = [
  ['dashboard', dashboard],
  ['customers', sales.customers], ['customers/:id', sales.customerDetail],
  ['invoices', sales.invoices], ['invoices/new', sales.invoiceEditor], ['invoices/:id/edit', sales.invoiceEditor], ['invoices/:id', sales.invoiceDetail],
  ['products', inventory.products], ['suppliers', inventory.suppliers, 'manager'],
  ['purchase-orders', inventory.purchaseOrders, 'manager'], ['purchase-orders/new', inventory.poEditor, 'manager'],
  ['purchase-orders/:id/edit', inventory.poEditor, 'manager'], ['purchase-orders/:id', inventory.poDetail, 'manager'],
  ['projects', work.projects], ['tasks', work.tasks],
  ['expenses', finance.expenses], ['reports', finance.reports, 'manager'],
  ['employees', people.employees], ['leave', people.leave], ['payroll', people.payroll, 'manager'],
  ['automations', automation.rules, 'manager'], ['automations/new', automation.ruleEditor, 'manager'], ['automations/:id', automation.ruleEditor, 'manager'],
  ['outbox', automation.outbox, 'manager'], ['activity', admin.activity, 'manager'],
  ['settings', admin.settings, 'admin'], ['users', admin.users, 'admin'], ['profile', admin.profile],
];

const allowed = role => !role || (role === 'admin' ? isAdmin() : isManager());

function matchRoute(pattern, path) {
  const a = pattern.split('/');
  const b = path.split('/');
  if (a.length !== b.length) return null;
  const params = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(':')) params[a[i].slice(1)] = decodeURIComponent(b[i]);
    else if (a[i] !== b[i]) return null;
  }
  return params;
}

let renderToken = 0;

async function render() {
  const main = document.getElementById('main');
  if (!main) return;
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, query] = raw.split('?');
  const route = path || 'dashboard';
  const queryObj = Object.fromEntries(new URLSearchParams(query || ''));
  document.querySelectorAll('.nav a').forEach(a => a.classList.toggle('active', route === a.dataset.path || route.startsWith(`${a.dataset.path}/`)));
  document.body.classList.remove('nav-open');

  for (const [pattern, view, role] of ROUTES) {
    const params = matchRoute(pattern, route);
    if (!params) continue;
    const token = ++renderToken;
    if (!allowed(role)) {
      main.replaceChildren(emptyState("You don't have access to this page."));
      return;
    }
    const page = h('div', { class: 'page' });
    const slow = setTimeout(() => token === renderToken && main.replaceChildren(loading()), 150);
    try {
      await view(page, params, queryObj);
      clearTimeout(slow);
      if (token === renderToken) {
        main.replaceChildren(page);
        main.focus({ preventScroll: true });
        window.scrollTo(0, 0);
      }
    } catch (err) {
      clearTimeout(slow);
      if (token === renderToken && err.status !== 401) {
        main.replaceChildren(h('div', { class: 'page' }, emptyState(err.message || 'Something went wrong.', h('a', { class: 'btn', href: '#/dashboard' }, 'Back to dashboard'))));
      }
    }
    return;
  }
  main.replaceChildren(h('div', { class: 'page' }, emptyState('Page not found.', h('a', { class: 'btn', href: '#/dashboard' }, 'Back to dashboard'))));
}

// --- Notifications ----------------------------------------------------------

let notifTimer = null;

async function refreshNotifications() {
  const badgeEl = document.querySelector('.notif-count');
  if (!badgeEl) return;
  try {
    const { unread } = await api.get('/api/notifications');
    badgeEl.textContent = unread > 99 ? '99+' : String(unread);
    badgeEl.hidden = !unread;
  } catch {
    // ignore transient errors
  }
}

async function openNotifications(anchor) {
  const existing = document.querySelector('.popover.notifications');
  if (existing) return existing.remove();
  const panel = h('div', { class: 'popover notifications', role: 'dialog', 'aria-label': 'Notifications' }, loading());
  anchor.parentElement.append(panel);
  const close = e => {
    if (!panel.contains(e.target) && !anchor.contains(e.target)) {
      panel.remove();
      document.removeEventListener('mousedown', close);
    }
  };
  document.addEventListener('mousedown', close);
  const { items } = await api.get('/api/notifications');
  panel.replaceChildren(
    h('div', { class: 'popover-head' }, h('strong', {}, 'Notifications'),
      h('button', { class: 'link-btn', type: 'button', onclick: async () => { await api.post('/api/notifications/read-all'); panel.remove(); refreshNotifications(); } }, 'Mark all as read')),
    items.length
      ? h('div', { class: 'notif-list' }, items.map(n => h('button', {
        type: 'button', class: `notif ${n.is_read ? '' : 'unread'} notif-${n.level}`,
        onclick: async () => {
          if (!n.is_read) await api.post(`/api/notifications/${n.id}/read`);
          panel.remove();
          refreshNotifications();
          if (n.link) location.hash = n.link;
        },
      }, h('span', { class: 'notif-dot' }), h('span', { class: 'notif-text' }, h('strong', {}, n.title), n.body ? h('span', {}, n.body) : null, h('small', {}, relTime(n.created_at))))))
      : h('p', { class: 'muted pad' }, "You're all caught up."),
  );
}

// --- Global search ----------------------------------------------------------

function globalSearch() {
  const results = h('div', { class: 'popover search-results', hidden: true });
  const input = h('input', { type: 'search', placeholder: 'Search customers, invoices, products…', 'aria-label': 'Search everything' });
  const run = debounce(async () => {
    const q = input.value.trim();
    if (q.length < 2) {
      results.hidden = true;
      return;
    }
    const rows = await api.get(`/api/search?q=${encodeURIComponent(q)}`);
    results.replaceChildren(rows.length
      ? h('div', {}, rows.map(r => h('a', { class: 'search-hit', href: r.link, onclick: () => { results.hidden = true; input.value = ''; } },
        h('span', { class: 'search-type' }, r.type), h('strong', {}, r.title), r.subtitle ? h('span', { class: 'muted' }, ` ${r.subtitle}`) : null)))
      : h('p', { class: 'muted pad' }, 'No results'));
    results.hidden = false;
  }, 200);
  input.addEventListener('input', run);
  input.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      results.hidden = true;
      input.blur();
    }
    if (e.key === 'Enter') results.querySelector('a')?.click();
  });
  document.addEventListener('mousedown', e => {
    if (!results.contains(e.target) && e.target !== input) results.hidden = true;
  });
  document.addEventListener('keydown', e => {
    if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
      e.preventDefault();
      input.focus();
    }
  });
  return h('div', { class: 'global-search' }, h('label', { class: 'search-box' }, icon('search'), input), results);
}

// --- Shell ------------------------------------------------------------------

function shell() {
  const nav = h('nav', { class: 'nav', 'aria-label': 'Main' }, NAV.filter(g => allowed(g.role)).map(group => h('div', { class: 'nav-group' },
    group.title ? h('div', { class: 'nav-title' }, group.title) : null,
    group.items.filter(([, , , role]) => allowed(role)).map(([path, text, ic]) => h('a', { href: `#/${path}`, dataset: { path } }, icon(ic), h('span', {}, text))))));

  const userMenu = h('div', { class: 'sidebar-user' },
    h('a', { href: '#/profile', class: 'user-chip', title: 'Your profile' }, h('span', { class: 'avatar' }, initials(state.user.name)),
      h('span', { class: 'user-meta' }, h('strong', {}, state.user.name), h('small', {}, state.user.role))),
    h('button', { class: 'icon-btn', type: 'button', title: 'Sign out', 'aria-label': 'Sign out', onclick: logout }, icon('logout')));

  const bell = h('button', { class: 'icon-btn bell', type: 'button', 'aria-label': 'Notifications', onclick: e => openNotifications(e.currentTarget) },
    icon('bell'), h('span', { class: 'notif-count', hidden: true }, '0'));

  return h('div', { class: 'shell' },
    h('aside', { class: 'sidebar' },
      h('a', { class: 'brand', href: '#/dashboard' }, h('span', { class: 'brand-mark' }, icon('zap')), h('span', { class: 'brand-text' }, h('strong', {}, 'BizPilot'), h('small', {}, state.company.name))),
      nav,
      userMenu),
    h('div', { class: 'scrim', onclick: () => document.body.classList.remove('nav-open') }),
    h('div', { class: 'main-col' },
      h('header', { class: 'topbar' },
        h('button', { class: 'icon-btn menu-btn', type: 'button', 'aria-label': 'Open menu', onclick: () => document.body.classList.toggle('nav-open') }, icon('menu')),
        globalSearch(),
        h('div', { class: 'topbar-actions' }, h('div', { class: 'popover-anchor' }, bell))),
      h('main', { id: 'main', tabindex: '-1' })));
}

async function logout() {
  await api.post('/api/auth/logout').catch(() => {});
  state.user = null;
  clearInterval(notifTimer);
  start();
}

function enterApp(user, company) {
  state.user = user;
  if (company) Object.assign(state.company, company);
  document.getElementById('app').replaceChildren(shell());
  if (!location.hash) location.hash = '#/dashboard';
  render();
  refreshNotifications();
  clearInterval(notifTimer);
  notifTimer = setInterval(refreshNotifications, 30_000);
}

async function start() {
  const app = document.getElementById('app');
  try {
    const status = await api.get('/api/auth/status');
    Object.assign(state.company, status.company);
    document.title = `${status.company.name} · BizPilot`;
    if (status.needsSetup) app.replaceChildren(setupView(enterApp));
    else if (!status.user) app.replaceChildren(loginView(enterApp));
    else enterApp(status.user);
  } catch (err) {
    app.replaceChildren(h('div', { class: 'boot' }, `Could not reach the server: ${err.message}`));
  }
}

window.addEventListener('hashchange', () => state.user && render());
window.addEventListener('auth:expired', () => {
  if (!state.user) return;
  state.user = null;
  toast('Your session has ended. Please sign in again.', 'error');
  start();
});
window.addEventListener('notifications:refresh', refreshNotifications);

start();
