// HTTP-level tests: setup, sessions, permissions and a full invoice flow through the API.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, init } from '../server/app.js';
import { settle } from '../server/automation/engine.js';

let server;
let base;

before(async () => {
  init(':memory:');
  server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

function client() {
  let cookie = '';
  return async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, data: type.includes('json') ? await res.json() : await res.text(), headers: res.headers };
  };
}

const admin = client();
const staff = client();

test('first run requires setup, then creates the admin session', async () => {
  let r = await admin('GET', '/api/auth/status');
  assert.equal(r.data.needsSetup, true);
  r = await admin('GET', '/api/customers');
  assert.equal(r.status, 401);
  r = await admin('POST', '/api/auth/setup', { company_name: 'Acme', name: 'Ann', email: 'ann@example.com', password: 'short' });
  assert.equal(r.status, 400);
  r = await admin('POST', '/api/auth/setup', { company_name: 'Acme', name: 'Ann', email: 'ann@example.com', password: 'longpassword', currency: 'EUR' });
  assert.equal(r.status, 200);
  assert.equal(r.data.company.currency, 'EUR');
  r = await admin('POST', '/api/auth/setup', { company_name: 'Again', name: 'X', email: 'x@example.com', password: 'longpassword' });
  assert.equal(r.status, 409, 'setup only runs once');
});

test('mutations must be JSON (blocks cross-site form posts)', async () => {
  const r = await admin('POST', '/api/customers', undefined, { 'Content-Type': 'application/x-www-form-urlencoded' });
  assert.equal(r.status, 415);
});

test('roles limit what staff can do', async () => {
  let r = await admin('POST', '/api/users', { name: 'Sam', email: 'sam@example.com', role: 'staff', password: 'password123' });
  assert.equal(r.status, 200);
  r = await staff('POST', '/api/auth/login', { email: 'sam@example.com', password: 'wrong-password' });
  assert.equal(r.status, 401);
  r = await staff('POST', '/api/auth/login', { email: 'SAM@example.com', password: 'password123' });
  assert.equal(r.status, 200);
  assert.equal((await staff('GET', '/api/settings')).status, 403);
  assert.equal((await staff('GET', '/api/automations')).status, 403);
  assert.equal((await staff('GET', '/api/reports/profit-loss')).status, 403);
  assert.equal((await staff('POST', '/api/customers', { name: 'Walk-in' })).status, 200, 'staff can add customers');
  await admin('POST', '/api/employees', { name: 'Paid Person', salary: 50000 });
  const emps = (await staff('GET', '/api/employees')).data;
  assert.equal(emps[0].salary, undefined, 'staff cannot see salaries');
});

test('validation errors are friendly', async () => {
  let r = await admin('POST', '/api/customers', { name: '' });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Name is required/);
  r = await admin('POST', '/api/customers', { name: 'X', email: 'not-an-email' });
  assert.match(r.data.error, /valid email/);
  r = await admin('POST', '/api/products', { name: 'A', sku: 'DUP' });
  r = await admin('POST', '/api/products', { name: 'B', sku: 'DUP' });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /SKU is already in use/);
});

test('invoice flow through the API fires automations', async () => {
  const c = (await admin('POST', '/api/customers', { name: 'Bea', email: 'bea@example.com' })).data;
  let r = await admin('POST', '/api/invoices', { customer_id: c.id, status: 'sent', items: [{ description: 'Consulting', quantity: 2, unit_price: 150 }] });
  assert.equal(r.status, 200);
  const inv = r.data;
  assert.equal(inv.status, 'sent');
  assert.equal(inv.total, 300);
  r = await admin('POST', `/api/invoices/${inv.id}/payments`, { amount: 300, method: 'Card' });
  assert.equal(r.data.status, 'paid');
  await settle();
  const outbox = (await admin('GET', '/api/outbox')).data;
  const subjects = outbox.items.map(m => m.subject);
  assert.ok(subjects.includes(`Invoice ${inv.number} from Acme`));
  assert.ok(subjects.includes(`Payment received for ${inv.number}`));
  assert.ok(subjects.includes('Welcome to Acme'));
  const notes = (await admin('GET', '/api/notifications')).data;
  assert.ok(notes.items.some(n => n.title === `Payment received: ${inv.number}`));
  const csv = await admin('GET', '/api/reports/sales-by-customer?format=csv');
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.match(csv.data, /Bea,1,300,300,0/);
});

test('automation rules can be created, validated and test-run', async () => {
  let r = await admin('POST', '/api/automations', { name: 'Bad', trigger: 'nope', actions: [] });
  assert.equal(r.status, 400);
  r = await admin('POST', '/api/automations', {
    name: 'VIP alert', trigger: 'invoice.paid',
    conditions: [{ field: 'invoice.total', op: 'gte', value: '100' }],
    actions: [{ type: 'notify', title: 'VIP paid {{invoice.number}}', to: 'admins' }],
  });
  assert.equal(r.status, 200);
  r = await admin('POST', `/api/automations/${r.data.id}/test`, {});
  assert.equal(r.data.status, 'success');
  assert.deepEqual(r.data.messages, ['Notified 1 user']);
});

test('static files are served with a SPA fallback and security headers', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  assert.match(await (await fetch(`${base}/invoices/42`)).text(), /<div id="app">/, 'unknown paths get the app shell');
  const traversal = await fetch(`${base}/%2e%2e/server/db.js`);
  assert.equal(traversal.status, 404, 'encoded ../ cannot escape the public folder');
  assert.doesNotMatch(await traversal.text(), /DatabaseSync/);
});
