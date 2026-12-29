// Starter automation rules installed on first run. All are editable in the Automations screen.

const notEmpty = field => ({ field, op: 'is_not_empty', value: '' });

export const DEFAULT_RULES = [
  {
    name: 'Email invoices to customers',
    description: 'When an invoice is sent, email the customer the amount, due date and line items.',
    trigger: 'invoice.sent',
    conditions: [notEmpty('customer.email')],
    actions: [{
      type: 'email',
      to: '{{customer.email}}',
      subject: 'Invoice {{invoice.number}} from {{company.name}}',
      body: 'Hi {{customer.name}},\n\nHere is invoice {{invoice.number}} for {{invoice.total|money}}, due on {{invoice.due_date}}.\n\n{{invoice.items_text}}\n\nThank you for your business!\n{{company.name}}',
    }],
  },
  {
    name: 'Payment reminders',
    description: 'Email the customer whenever an overdue invoice is due for a reminder (interval set in Settings).',
    trigger: 'invoice.reminder_due',
    conditions: [notEmpty('customer.email')],
    actions: [{
      type: 'email',
      to: '{{customer.email}}',
      subject: 'Reminder: invoice {{invoice.number}} is overdue',
      body: 'Hi {{customer.name}},\n\nThis is a friendly reminder that invoice {{invoice.number}} ({{invoice.balance|money}} outstanding) was due on {{invoice.due_date}} and is now {{invoice.days_overdue}} days overdue.\n\nIf you have already paid, please ignore this message.\n\nKind regards,\n{{company.name}}',
    }],
  },
  {
    name: 'Alert the team about overdue invoices',
    description: 'Notify managers as soon as an invoice passes its due date.',
    trigger: 'invoice.overdue',
    actions: [{ type: 'notify', to: 'managers', level: 'warning', title: 'Invoice {{invoice.number}} is overdue', body: '{{customer.name}} owes {{invoice.balance|money}} (due {{invoice.due_date}}).' }],
  },
  {
    name: 'Tell the team about payments',
    description: 'Notify managers when an invoice is paid in full.',
    trigger: 'invoice.paid',
    actions: [{ type: 'notify', to: 'managers', level: 'success', title: 'Payment received: {{invoice.number}}', body: '{{customer.name}} paid {{invoice.total|money}}.' }],
  },
  {
    name: 'Thank customers for payment',
    description: 'Email the customer a receipt when an invoice is paid in full.',
    trigger: 'invoice.paid',
    conditions: [notEmpty('customer.email')],
    actions: [{ type: 'email', to: '{{customer.email}}', subject: 'Payment received for {{invoice.number}}', body: 'Hi {{customer.name}},\n\nWe received your payment for invoice {{invoice.number}} ({{invoice.total|money}}). Thank you!\n\n{{company.name}}' }],
  },
  {
    name: 'Activate customers on first payment',
    description: 'Leads and prospects become active customers when they pay an invoice.',
    trigger: 'invoice.paid',
    conditions: [{ field: 'customer.status', op: 'not_equals', value: 'active' }],
    actions: [{ type: 'update_record', entity: 'customer', field: 'status', value: 'active' }],
  },
  {
    name: 'Large invoice alert',
    description: 'Tell admins about any invoice of 5,000 or more.',
    trigger: 'invoice.created',
    conditions: [{ field: 'invoice.total', op: 'gte', value: '5000' }],
    actions: [{ type: 'notify', to: 'admins', level: 'info', title: 'Large invoice {{invoice.number}}', body: '{{invoice.total|money}} invoiced to {{customer.name}}.' }],
  },
  {
    name: 'Follow up with new customers',
    description: 'Create a high-priority follow-up task two days after a customer is added.',
    trigger: 'customer.created',
    actions: [{ type: 'create_task', title: 'Follow up with {{customer.name}}', description: 'New {{customer.status}} added on {{today}}. Contact: {{customer.email}} {{customer.phone}}', priority: 'high', due_in_days: '2' }],
  },
  {
    name: 'Welcome email for new customers',
    description: 'Send a welcome message to new customers who have an email address.',
    trigger: 'customer.created',
    conditions: [notEmpty('customer.email')],
    actions: [{ type: 'email', to: '{{customer.email}}', subject: 'Welcome to {{company.name}}', body: 'Hi {{customer.name}},\n\nThanks for choosing {{company.name}}. We are glad to have you with us — reply to this email any time you need anything.\n\n{{company.name}}' }],
  },
  {
    name: 'Auto-reorder low stock',
    description: 'When a product hits its reorder level, draft a purchase order with its supplier and alert managers.',
    trigger: 'product.low_stock',
    actions: [
      { type: 'create_purchase_order', status: 'draft' },
      { type: 'notify', to: 'managers', level: 'warning', title: 'Low stock: {{product.name}}', body: 'Only {{product.stock_qty}} left (reorder level {{product.reorder_level}}). {{reorder.message}}' },
    ],
  },
  {
    name: 'Email purchase orders to suppliers',
    description: 'When a purchase order is placed, send it to the supplier.',
    trigger: 'po.ordered',
    conditions: [notEmpty('supplier.email')],
    actions: [{ type: 'email', to: '{{supplier.email}}', subject: 'Purchase order {{po.number}} from {{company.name}}', body: 'Hello {{supplier.name}},\n\nPlease supply the following (purchase order {{po.number}}):\n\n{{po.items_text}}\n\nOrder total: {{po.total|money}}\n\nThank you,\n{{company.name}}' }],
  },
  {
    name: 'Overdue task alert',
    description: 'Notify the team when a task passes its due date.',
    trigger: 'task.overdue',
    actions: [{ type: 'notify', to: 'all', level: 'warning', title: 'Task overdue: {{task.title}}', body: 'Was due {{task.due_date}}. Assigned to {{assignee.name}}.' }],
  },
  {
    name: 'Leave request needs approval',
    description: 'Notify managers when someone requests leave.',
    trigger: 'leave.requested',
    actions: [{ type: 'notify', to: 'managers', level: 'info', title: 'Leave request from {{employee.name}}', body: '{{leave.days}} day(s) of {{leave.type}} leave, {{leave.start_date}} to {{leave.end_date}}.' }],
  },
  {
    name: 'Tell employees their leave was approved',
    trigger: 'leave.approved',
    conditions: [notEmpty('employee.email')],
    actions: [{ type: 'email', to: '{{employee.email}}', subject: 'Your leave has been approved', body: 'Hi {{employee.name}},\n\nYour {{leave.type}} leave from {{leave.start_date}} to {{leave.end_date}} ({{leave.days}} days) is approved. Remaining balance: {{employee.leave_balance}} days.\n\n{{company.name}}' }],
  },
  {
    name: 'Tell employees their leave was declined',
    trigger: 'leave.rejected',
    conditions: [notEmpty('employee.email')],
    actions: [{ type: 'email', to: '{{employee.email}}', subject: 'Update on your leave request', body: 'Hi {{employee.name}},\n\nUnfortunately your {{leave.type}} leave request for {{leave.start_date}} to {{leave.end_date}} could not be approved. Please talk to your manager.\n\n{{company.name}}' }],
  },
  {
    name: 'Large expense alert',
    description: 'Tell admins about any single expense of 1,000 or more.',
    trigger: 'expense.created',
    conditions: [{ field: 'expense.amount', op: 'gte', value: '1000' }],
    actions: [{ type: 'notify', to: 'admins', level: 'info', title: 'Large expense: {{expense.amount|money}}', body: '{{expense.category}} — {{expense.vendor}} {{expense.description}}' }],
  },
  {
    name: 'Weekly business summary',
    description: 'Every Monday at 8:00, send managers a snapshot of the business.',
    trigger: 'schedule.weekly',
    config: { hour: 8, weekday: 1 },
    actions: [{
      type: 'notify', to: 'managers', level: 'info', title: 'Weekly summary for {{company.name}}',
      body: 'Collected this month: {{summary.revenue_month|money}} · Expenses: {{summary.expenses_month|money}} · Outstanding: {{summary.outstanding|money}} ({{summary.overdue_count}} overdue) · Low-stock items: {{summary.low_stock_count}} · Open tasks: {{summary.open_tasks}}',
    }],
  },
];
