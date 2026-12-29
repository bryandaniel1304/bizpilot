// Demo data: `npm run seed` (fresh database) or `npm run seed -- --reset` (replace the existing one).
// History is inserted directly; then one scheduler pass runs so you can see the automations at work.
import fs from 'node:fs';
import { init } from './app.js';
import { all, closeDb, DEFAULT_DB_FILE, get, nextNumber, run, setSetting, tx } from './db.js';
import { hashPassword } from './auth.js';
import { addDays, addMonths, nextOccurrence, round2, stamp, today } from './util.js';
import { tick } from './automation/scheduler.js';
import { settle } from './automation/engine.js';

const file = process.env.DB_PATH || DEFAULT_DB_FILE;
if (fs.existsSync(file)) {
  if (!process.argv.includes('--reset')) {
    console.error(`A database already exists at ${file}.\nRun "npm run seed -- --reset" to replace it with demo data (this deletes the existing data).`);
    process.exit(1);
  }
  for (const f of [file, `${file}-journal`, `${file}-wal`, `${file}-shm`]) fs.rmSync(f, { force: true });
}
init(file);

// Deterministic pseudo-random numbers so the demo looks the same every time.
let seed = 42;
const rand = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648);
const pick = list => list[Math.floor(rand() * list.length)];
const between = (min, max) => Math.round(min + rand() * (max - min));

const T = today();
const monthStart = offset => `${addMonths(`${T.slice(0, 7)}-01`, offset)}`;
const ins = (sql, ...p) => Number(run(sql, ...p).lastInsertRowid);

tx(() => {
  const settings = {
    company_name: 'Northwind Studio',
    company_email: 'hello@northwind.example',
    company_phone: '+1 (555) 010-2030',
    company_address: '200 Harbor Street, Suite 4\nPortland, OR 97204',
    company_tax_id: 'US-84-1234567',
    currency: 'USD',
    tax_rate: '8.5',
    payment_terms_days: '14',
  };
  for (const [k, v] of Object.entries(settings)) setSetting(k, v);

  const pw = hashPassword('demo1234');
  const adminId = ins("INSERT INTO users (name, email, password_hash, role) VALUES ('Jordan Lee', 'admin@example.com', ?, 'admin')", pw);
  const managerId = ins("INSERT INTO users (name, email, password_hash, role) VALUES ('Sam Rivera', 'manager@example.com', ?, 'manager')", pw);
  const staffId = ins("INSERT INTO users (name, email, password_hash, role) VALUES ('Casey Kim', 'staff@example.com', ?, 'staff')", pw);

  // Suppliers & products
  const sup = [
    ins("INSERT INTO suppliers (name, contact_name, email, phone) VALUES ('Brightline Electronics', 'Priya Shah', 'orders@brightline.example', '+1 555 0141')"),
    ins("INSERT INTO suppliers (name, contact_name, email, phone) VALUES ('Acme Paper Co.', 'Tom Becker', 'sales@acmepaper.example', '+1 555 0177')"),
    ins("INSERT INTO suppliers (name, contact_name, email, phone) VALUES ('Harbor Furniture', 'Lena Ortiz', 'trade@harborfurniture.example', '+1 555 0199')"),
  ];
  const products = [
    ['ELEC-001', 'Wireless mouse', 'Hardware', 29, 12, 42, 15, 40, sup[0]],
    ['ELEC-002', 'USB-C hub (7-in-1)', 'Hardware', 59, 27, 18, 10, 25, sup[0]],
    ['ELEC-003', '27" monitor', 'Hardware', 289, 190, 7, 4, 6, sup[0]],
    ['ELEC-004', 'Mechanical keyboard', 'Hardware', 99, 48, 12, 6, 12, sup[0]],
    ['PAPR-001', 'A4 paper (box of 5 reams)', 'Supplies', 32, 18, 9, 10, 30, sup[1]],
    ['PAPR-002', 'Branded notebooks (pack of 10)', 'Supplies', 45, 20, 60, 20, 50, sup[1]],
    ['FURN-001', 'Ergonomic office chair', 'Furniture', 349, 210, 5, 3, 5, sup[2]],
    ['FURN-002', 'Standing desk', 'Furniture', 529, 330, 4, 2, 4, sup[2]],
    ['SRV-001', 'Design consultation (hour)', 'Services', 120, 0, 0, 0, 0, null],
    ['SRV-002', 'Website care plan (monthly)', 'Services', 450, 0, 0, 0, 0, null],
    ['SRV-003', 'Office setup & installation', 'Services', 650, 0, 0, 0, 0, null],
  ];
  const productIds = products.map(([sku, name, category, price, cost, stock, reorder, reorderQty, supplier]) => {
    const isService = category === 'Services';
    const id = ins(
      `INSERT INTO products (sku, name, category, unit_price, cost_price, stock_qty, reorder_level, reorder_qty, track_stock, supplier_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      sku, name, category, price, cost, stock, reorder, reorderQty, isService ? 0 : 1, supplier,
    );
    if (!isService) {
      run("INSERT INTO stock_movements (product_id, qty_change, balance, reason, ref_type, created_at) VALUES (?, ?, ?, 'Opening stock', 'manual', ?)",
        id, stock, stock, `${monthStart(-6)} 09:00:00`);
    }
    return { id, sku, name, price, isService };
  });

  // Customers
  const customers = [
    ['Maya Patel', 'Bluebird Coffee', 'maya@bluebird.example', 'active'],
    ['Daniel Okafor', 'Okafor Legal LLP', 'daniel@okaforlegal.example', 'active'],
    ['Sofia Lindqvist', 'Nordic Yoga Loft', 'sofia@yogaloft.example', 'active'],
    ['Ethan Brooks', 'Brooks & Sons Builders', 'ethan@brooksbuild.example', 'active'],
    ['Aiko Tanaka', 'Tanaka Dental', 'aiko@tanakadental.example', 'active'],
    ['Lucas Moreau', 'Moreau Architects', 'lucas@moreau.example', 'prospect'],
    ['Grace Chen', 'Greenleaf Grocers', 'grace@greenleaf.example', 'active'],
    ['Omar Haddad', 'Haddad Logistics', 'omar@haddadlogistics.example', 'lead'],
  ].map(([name, company, email, status], i) => ins(
    'INSERT INTO customers (name, company, email, phone, status, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    name, company, email, `+1 555 02${String(10 + i)}`, status, `${monthStart(-6)} 10:00:00`,
  ));

  // Invoices across the last six months
  const createInvoice = ({ customer, issue, status, lines, paidDays, recurring = 'none', next = null, notes = null }) => {
    const items = lines.map(([p, qty]) => ({ product: p, qty, total: round2(qty * p.price) }));
    const subtotal = round2(items.reduce((s, i) => s + i.total, 0));
    const tax = round2(subtotal * 0.085);
    const total = round2(subtotal + tax);
    const due = addDays(issue, 14);
    const paid = status === 'paid' ? total : 0;
    const id = ins(
      `INSERT INTO invoices (number, customer_id, issue_date, due_date, status, subtotal, tax_rate, tax_total, total, amount_paid, recurring, next_recur_date,
         stock_applied, sent_at, paid_at, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 8.5, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      nextNumber('invoices', 'INV-'), customer, issue, due, status, subtotal, tax, total, paid, recurring, next,
      status === 'draft' ? 0 : 1, status === 'draft' ? null : `${issue} 09:30:00`, status === 'paid' ? addDays(issue, paidDays) : null, notes, `${issue} 09:00:00`,
    );
    items.forEach((it, pos) => run(
      'INSERT INTO invoice_items (invoice_id, product_id, description, quantity, unit_price, line_total, position) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, it.product.id, it.product.name, it.qty, it.product.price, it.total, pos,
    ));
    if (status === 'paid') {
      run("INSERT INTO payments (invoice_id, amount, method, paid_at, created_at) VALUES (?, ?, ?, ?, ?)",
        id, total, pick(['Bank transfer', 'Card', 'Bank transfer', 'Check']), addDays(issue, paidDays), `${addDays(issue, paidDays)} 12:00:00`);
    }
    return id;
  };

  const goods = productIds.filter(p => !p.isService);
  const services = productIds.filter(p => p.isService);
  const consulting = services.find(s => s.sku === 'SRV-001');
  const setup = services.find(s => s.sku === 'SRV-003');
  for (let m = -5; m <= 0; m++) {
    const count = m === 0 ? 5 : between(8, 11);
    for (let i = 0; i < count; i++) {
      const issue = addDays(monthStart(m), between(0, m === 0 ? Math.max(0, Number(T.slice(8)) - 1) : 26));
      if (issue > T) continue;
      const age = Math.round((Date.parse(T) - Date.parse(issue)) / 86_400_000);
      const lines = [[consulting, between(8, 30)]];
      if (rand() > 0.5) lines.push([setup, between(1, 2)]);
      if (rand() > 0.35) lines.push([pick(goods), between(1, 4)]);
      if (rand() > 0.7) lines.push([pick(goods), between(1, 3)]);
      // Older invoices are mostly paid; some recent ones are unpaid so the overdue automation has work to do.
      const status = age > 45 ? (rand() > 0.04 ? 'paid' : 'sent') : age > 16 ? (rand() > 0.3 ? 'paid' : 'sent') : rand() > 0.8 ? 'draft' : 'sent';
      createInvoice({ customer: pick(customers), issue, status, lines, paidDays: between(3, 20) });
    }
  }
  // A recurring website care plan whose next invoice is due today.
  const carePlan = services.find(s => s.sku === 'SRV-002');
  createInvoice({
    customer: customers[1], issue: addMonths(T, -1), status: 'paid', lines: [[carePlan, 1]], paidDays: 5,
    recurring: 'monthly', next: T, notes: 'Monthly website care plan.',
  });

  // Expenses: rent and software repeat monthly; the rest vary.
  for (let m = -5; m <= 0; m++) {
    const first = monthStart(m);
    if (first > T) continue;
    run("INSERT INTO expenses (date, category, vendor, description, amount, payment_method, source) VALUES (?, 'Rent', 'Harbor Properties', 'Office rent', 2400, 'Bank transfer', 'recurring')", first);
    run("INSERT INTO expenses (date, category, vendor, description, amount, payment_method, source) VALUES (?, 'Software', 'Cloud tools', 'SaaS subscriptions', 186, 'Card', 'recurring')", addDays(first, 2));
    const extra = [
      ['Utilities', 'City Power & Water', 'Electricity and water', between(180, 320)],
      ['Marketing', 'Social ads', 'Online advertising', between(250, 900)],
      ['Travel', 'Metro Taxi', 'Client visits', between(60, 240)],
      ['Office supplies', 'Corner Store', 'Coffee, snacks and cleaning', between(80, 200)],
    ];
    for (const [category, vendor, description, amount] of extra) {
      const date = addDays(first, between(3, 25));
      if (date <= T) run("INSERT INTO expenses (date, category, vendor, description, amount, payment_method) VALUES (?, ?, ?, ?, ?, 'Card')", date, category, vendor, description, amount);
    }
  }
  // Templates that keep the monthly expenses coming automatically.
  const nextFirst = monthStart(1);
  run("INSERT INTO expenses (date, category, vendor, description, amount, payment_method, recurring, next_recur_date) VALUES (?, 'Rent', 'Harbor Properties', 'Office rent (recurring template)', 2400, 'Bank transfer', 'monthly', ?)",
    monthStart(0), nextFirst);
  run("DELETE FROM expenses WHERE date = ? AND category = 'Rent' AND recurring = 'none'", monthStart(0));
  run("INSERT INTO expenses (date, category, vendor, description, amount, payment_method, recurring, next_recur_date) VALUES (?, 'Software', 'Cloud tools', 'SaaS subscriptions (recurring template)', 186, 'Card', 'monthly', ?)",
    addDays(monthStart(0), 2), addDays(nextFirst, 2));
  run("DELETE FROM expenses WHERE date = ? AND category = 'Software' AND recurring = 'none'", addDays(monthStart(0), 2));
  run("DELETE FROM expenses WHERE date > ?", T);

  // Employees and payroll history
  const employees = [
    ['Jordan Lee', 'jordan@northwind.example', 'Managing Director', 'Management', 84_000, adminId],
    ['Sam Rivera', 'sam@northwind.example', 'Operations Manager', 'Operations', 62_000, managerId],
    ['Casey Kim', 'casey@northwind.example', 'Designer', 'Design', 54_000, staffId],
    ['Riley Novak', 'riley@northwind.example', 'Web Developer', 'Design', 58_000, null],
    ['Morgan Diaz', 'morgan@northwind.example', 'Installation Technician', 'Operations', 44_000, null],
    ['Avery Quinn', 'avery@northwind.example', 'Sales Associate', 'Sales', 39_000, null],
  ].map(([name, email, position, department, salary, userId], i) => ins(
    'INSERT INTO employees (name, email, phone, position, department, hire_date, salary, leave_balance, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    name, email, `+1 555 03${10 + i}`, position, department, addMonths(T, -between(8, 40)), salary, between(8, 20), userId,
  ));
  for (let m = -5; m <= -1; m++) {
    const period = monthStart(m).slice(0, 7);
    const runDate = `${period}-28`;
    const slips = all('SELECT id, name, position, salary FROM employees');
    const total = round2(slips.reduce((s, e) => s + round2(e.salary / 12), 0));
    const expenseId = ins("INSERT INTO expenses (date, category, vendor, description, amount, payment_method, source) VALUES (?, 'Payroll', 'Employees', ?, ?, 'Bank transfer', 'payroll')",
      runDate, `Payroll ${period} (${slips.length} employees)`, total);
    const runId = ins('INSERT INTO payroll_runs (period, run_date, total_gross, employee_count, expense_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      period, runDate, total, slips.length, expenseId, adminId, `${runDate} 17:00:00`);
    run('UPDATE expenses SET ref_id = ? WHERE id = ?', runId, expenseId);
    for (const e of slips) run('INSERT INTO payslips (payroll_run_id, employee_id, employee_name, position, gross) VALUES (?, ?, ?, ?, ?)', runId, e.id, e.name, e.position, round2(e.salary / 12));
  }

  // Projects and tasks
  const projects = [
    ['Bluebird Coffee — new café fit-out', customers[0], 'active', addDays(T, -30), addDays(T, 25), 18_000],
    ['Okafor Legal website redesign', customers[1], 'active', addDays(T, -45), addDays(T, 10), 9_500],
    ['Tanaka Dental workstation upgrade', customers[4], 'planning', addDays(T, 7), addDays(T, 40), 6_200],
  ].map(([name, customer, status, start, due, budget]) => ins(
    'INSERT INTO projects (name, customer_id, status, start_date, due_date, budget) VALUES (?, ?, ?, ?, ?, ?)', name, customer, status, start, due, budget,
  ));
  const tasks = [
    ['Confirm furniture layout with Maya', projects[0], employees[2], 'done', 'high', -12],
    ['Order standing desks', projects[0], employees[1], 'in_progress', 'high', 2],
    ['Install workstations', projects[0], employees[4], 'todo', 'medium', 14],
    ['Network cabling quote', projects[0], employees[4], 'todo', 'medium', -2],
    ['Homepage wireframes', projects[1], employees[2], 'done', 'high', -20],
    ['Build contact form & booking flow', projects[1], employees[3], 'in_progress', 'urgent', 3],
    ['Content migration', projects[1], employees[3], 'review', 'medium', 5],
    ['Accessibility audit', projects[1], employees[3], 'todo', 'medium', -1],
    ['Site survey at Tanaka Dental', projects[2], employees[4], 'todo', 'medium', 8],
    ['Prepare equipment quote', projects[2], employees[1], 'todo', 'high', 6],
    ['Send Q3 newsletter', null, employees[5], 'todo', 'low', 9],
    ['Renew business insurance', null, employees[0], 'todo', 'urgent', -3],
  ];
  for (const [title, project, assignee, status, priority, dueIn] of tasks) {
    run('INSERT INTO tasks (title, project_id, assignee_id, status, priority, due_date, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      title, project, assignee, status, priority, addDays(T, dueIn), status === 'done' ? stamp() : null);
  }

  // Leave
  run("INSERT INTO leave_requests (employee_id, type, start_date, end_date, days, reason, status, decided_by, decided_at, created_at) VALUES (?, 'annual', ?, ?, 3, 'Family visit', 'approved', ?, ?, ?)",
    employees[3], addDays(T, -40), addDays(T, -38), adminId, stamp(), stamp());
  run("INSERT INTO leave_requests (employee_id, type, start_date, end_date, days, reason, created_at) VALUES (?, 'annual', ?, ?, 5, 'Summer holiday', ?)",
    employees[2], addDays(T, 21), addDays(T, 27), stamp());
  run("INSERT INTO leave_requests (employee_id, type, start_date, end_date, days, reason, created_at) VALUES (?, 'sick', ?, ?, 1, 'Dentist appointment', ?)",
    employees[5], addDays(T, 3), addDays(T, 3), stamp());

  // A received purchase order from last month
  const poId = ins("INSERT INTO purchase_orders (number, supplier_id, status, order_date, total, received_at, ordered_at) VALUES (?, ?, 'received', ?, ?, ?, ?)",
    nextNumber('purchase_orders', 'PO-'), sup[0], addDays(T, -35), 25 * 12 + 10 * 27, stamp(), stamp());
  run('INSERT INTO purchase_order_items (po_id, product_id, description, quantity, unit_cost, line_total) VALUES (?, ?, ?, 25, 12, 300)', poId, productIds[0].id, productIds[0].name);
  run('INSERT INTO purchase_order_items (po_id, product_id, description, quantity, unit_cost, line_total) VALUES (?, ?, ?, 10, 27, 270)', poId, productIds[1].id, productIds[1].name);
});

console.log('Demo data inserted. Running the automation scheduler once…');
const report = await tick();
await settle();

const count = sql => get(sql).c;
console.log(`
  Automations ran:
    • ${report.overdue?.marked ?? 0} invoice(s) marked overdue, ${report.reminders?.reminders ?? 0} payment reminder(s) emailed
    • ${report.recurring?.invoices ?? 0} recurring invoice(s) generated and sent
    • ${report.low_stock?.alerts ?? 0} low-stock alert(s) → ${count("SELECT COUNT(*) AS c FROM purchase_orders WHERE auto_generated = 1")} purchase order(s) drafted
    • ${report.tasks?.overdue ?? 0} overdue task alert(s)
    • ${count('SELECT COUNT(*) AS c FROM outbox')} email(s) in the outbox, ${count('SELECT COUNT(*) AS c FROM notifications')} notification(s)

  Sign in at http://localhost:3000 with:
    admin@example.com   / demo1234  (admin)
    manager@example.com / demo1234  (manager)
    staff@example.com   / demo1234  (staff)
`);
closeDb();
