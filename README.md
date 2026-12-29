# BizPilot — automated management for small companies

One self-hosted web app that runs the day-to-day of a small business — customers, invoicing, stock,
purchasing, expenses, people, payroll and projects — with a **rules engine and background scheduler**
that do the repetitive work for you.

- **Zero dependencies.** Plain Node.js (22.13+) with its built-in SQLite. No `npm install`, no build step.
- **One file of data.** Everything lives in `data/bizpilot.db`. Back it up by copying it.
- **Works on desktop and phone**, light and dark mode.

## Quick start

```bash
npm start
```

Open http://localhost:3000 and create your company and admin account.

To explore with realistic demo data instead (a design studio with six months of history):

```bash
npm run seed
npm start
```

Sign in as `admin@example.com` / `demo1234` (also `manager@…` and `staff@…`, same password).
`npm run seed -- --reset` replaces an existing database with fresh demo data — it deletes what is there.

## What it does

| Area | Features |
| --- | --- |
| **Dashboard** | Cash collected vs. spent (6 months), outstanding and overdue money, low stock, upcoming tasks, pending leave, live automation feed |
| **Customers** | Contacts with lead → prospect → active pipeline, balance owed, lifetime value, invoice and project history |
| **Invoices** | Line items from your product list, tax, payment terms, partial payments, re-send, duplicate, void, print/PDF, **repeating invoices** (weekly → yearly) |
| **Products & stock** | Stock moves automatically when invoices are sent and purchase orders received; manual adjustments with full history; reorder levels |
| **Purchase orders** | Draft → ordered → received; receiving adds stock, updates cost and books the expense |
| **Expenses** | Categories, vendors, repeating expenses; payroll and stock purchases are added automatically |
| **Reports** | Profit & loss by month, sales by customer and product, expenses by category, receivables aging, inventory value — all exportable to CSV |
| **People** | Employees, leave requests with approval and working-day counting, balances, monthly payroll with payslips |
| **Projects & tasks** | Projects with progress, drag-and-drop task board, priorities, due dates |
| **Admin** | Users with roles (admin / manager / staff), company settings, SMTP email, activity log, global search (press `/`) |

## Automation

Two layers work together:

**1. Background jobs** (Settings → Automation jobs) run every minute and turn time into events:

| Job | Fires |
| --- | --- |
| Mark invoices overdue after the due date | `invoice.overdue` |
| Payment reminders every *N* days, up to a maximum | `invoice.reminder_due` |
| Create repeating invoices and expenses | `invoice.created`, `invoice.sent`, `expense.created` |
| Watch stock against reorder levels | `product.low_stock` |
| Flag overdue tasks | `task.overdue` |
| Run payroll on a set day each month (off by default) | `payroll.completed` |
| Scheduled rules (daily / weekly / monthly) | `schedule.*` |
| Deliver queued email | — |

Everyday actions fire events too: invoice sent/paid, customer added, leave requested/approved, PO placed/received, and more.

**2. Rules** (Automation → Rules) react to those events: *when* a trigger happens, *if* conditions match,
*then* run actions in order. Actions:

- **Send email** — templated, e.g. `Hi {{customer.name}}, invoice {{invoice.number}} for {{invoice.total|money}}…`
- **In-app notification** — to everyone, managers or admins
- **Create a task** — with priority, assignee and due date
- **Create a purchase order** — for a low-stock product, with its supplier
- **Update a record** — e.g. set a customer to *active*
- **Call a webhook** — POSTs the event as JSON to Slack, Zapier, Make, n8n or your own systems

17 starter rules are installed on first run, including: email invoices when sent, payment reminders,
thank-you receipts, auto-activate paying customers, welcome emails and follow-up tasks for new customers,
auto-reorder low stock, email purchase orders to suppliers, leave approval alerts and decisions,
large invoice/expense alerts, and a weekly business summary. Edit, pause or delete any of them.
Every run is recorded in **Run history**; *Test run* executes a rule against the latest matching record.

## Email

Without SMTP settings every automated email is still written to **Automation → Email outbox**
(marked *Not delivered*) so you can see exactly what would go out. To deliver for real, add your
provider in **Settings → Email delivery** and use *Send test email*. Port 587 with STARTTLS and
port 465 with TLS are both supported (Gmail/Google Workspace with an app password, Microsoft 365,
Mailgun, SendGrid, Postmark, Amazon SES…).

## Roles

| | Admin | Manager | Staff |
| --- | :-: | :-: | :-: |
| Customers, invoices, tasks, projects, expenses, leave requests | ✓ | ✓ | ✓ |
| Products, suppliers, purchase orders, employees (incl. salaries) | ✓ | ✓ | view only (no salaries) |
| Reports, payroll, automation rules, outbox, activity log, approvals | ✓ | ✓ | |
| Settings and users | ✓ | | |

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `HOST` | `127.0.0.1` | Use `0.0.0.0` to allow other devices on your network |
| `DB_PATH` | `data/bizpilot.db` | Database file location |
| `COOKIE_SECURE` | — | Set to `1` when serving over HTTPS |

Everything else is configured in the app under **Settings**.

### Running it for a team

- Put it behind HTTPS (e.g. Caddy or nginx) and set `COOKIE_SECURE=1` and `HOST=127.0.0.1`.
- Keep it running with a process manager (`pm2 start server/index.js`, a systemd unit, or Docker).
- Back up by copying the database file (stop the app first, or use `sqlite3 data/bizpilot.db ".backup backup.db"`).
- This folder is inside iCloud Drive. That is fine for the code, but a live database being synced can
  get corrupted — for real use, point `DB_PATH` at a folder outside iCloud, e.g. `DB_PATH=~/bizpilot/bizpilot.db npm start`.

## Development

```bash
npm run dev   # restarts on server changes
npm test      # 23 tests: workflows, automations, API permissions, SMTP client
```

```
server/
  index.js              entry point (HTTP server + scheduler)
  app.js                wiring; registers API modules
  db.js, schema.sql     SQLite access, migrations, settings
  http.js, crud.js      router, static files, schema-driven CRUD endpoints
  auth.js               scrypt passwords, sessions, roles
  api/                  REST endpoints per area
  services/             business logic (invoices, stock, purchasing, payroll, event payloads)
  automation/           rules engine, starter rules, scheduler jobs, SMTP mailer
  seed.js               demo data
public/                 single-page app (vanilla JS modules, no build)
test/                   node:test suites
```

Security notes: passwords are hashed with scrypt; sessions are HttpOnly SameSite cookies; every
state-changing request must be JSON (which blocks cross-site form posts); sign-in attempts are
throttled; responses carry a strict Content-Security-Policy; all user content is rendered as text.
