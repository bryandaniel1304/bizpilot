// Automation rules (list + visual editor), run history and the email outbox.
import { api, qs } from '../api.js';
import {
  action, backLink, badge, btn, card, confirmDialog, dataTable, fill, fmtDateTime, h, icon, inputFor, isAdmin, navigate, openModal, pageHeader,
  refresh, relTime, segmented, toast,
} from '../ui.js';

let metaCache = null;
const loadMeta = async () => (metaCache ||= await api.get('/api/automations/meta'));

const ACTION_ICONS = { notify: 'bell', email: 'mail', create_task: 'check', create_purchase_order: 'cart', update_record: 'edit', webhook: 'webhook' };
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const hourLabel = hr => `${String(hr).padStart(2, '0')}:00`;

function triggerLabel(meta, id, config = {}) {
  const t = meta.triggers.find(x => x.id === id);
  if (!t) return id;
  if (id === 'schedule.daily') return `Every day at ${hourLabel(config.hour ?? 8)}`;
  if (id === 'schedule.weekly') return `Every ${WEEKDAYS[config.weekday ?? 1]} at ${hourLabel(config.hour ?? 8)}`;
  if (id === 'schedule.monthly') return `Monthly on day ${config.day ?? 1} at ${hourLabel(config.hour ?? 8)}`;
  return t.label;
}

function conditionText(meta, c) {
  const op = meta.operators.find(([k]) => k === c.op)?.[1] || c.op;
  return `${c.field} ${op}${['is_empty', 'is_not_empty'].includes(c.op) ? '' : ` "${c.value}"`}`;
}

// --- Rules list -------------------------------------------------------------

export async function rules(root, params, query) {
  const [meta, list, status] = await Promise.all([loadMeta(), api.get('/api/automations'), api.get('/api/automations/status')]);
  const view = { tab: query.tab || 'rules' };
  const body = h('div');
  const tabs = h('div');

  const ruleCard = rule => {
    const toggle = h('input', {
      type: 'checkbox', class: 'switch', checked: rule.enabled, 'aria-label': `Enable ${rule.name}`,
      onchange: async e => {
        try {
          await api.put(`/api/automations/${rule.id}`, { enabled: e.target.checked });
          rule.enabled = e.target.checked;
          cardEl.classList.toggle('disabled', !rule.enabled);
          toast(rule.enabled ? 'Rule turned on' : 'Rule paused');
        } catch (err) {
          e.target.checked = !e.target.checked;
          toast(err.message, 'error');
        }
      },
    });
    const cardEl = h('article', { class: `rule-card ${rule.enabled ? '' : 'disabled'}` },
      h('div', { class: 'rule-top' },
        h('span', { class: 'chip chip-accent' }, icon(rule.trigger.startsWith('schedule') ? 'clock' : 'zap'), triggerLabel(meta, rule.trigger, rule.config)),
        h('label', { class: 'switch-wrap', title: rule.enabled ? 'On' : 'Off' }, toggle)),
      h('a', { class: 'rule-name', href: `#/automations/${rule.id}` }, rule.name),
      rule.description ? h('p', { class: 'muted rule-desc' }, rule.description) : null,
      rule.conditions.length ? h('p', { class: 'rule-cond' }, h('span', { class: 'muted' }, 'If '), rule.conditions.map(c => conditionText(meta, c)).join(' and ')) : null,
      h('div', { class: 'rule-actions' }, rule.actions.map(a => h('span', { class: 'chip' }, icon(ACTION_ICONS[a.type] || 'zap'), meta.actions.find(x => x.type === a.type)?.label || a.type))),
      h('div', { class: 'rule-foot muted' }, h('small', {}, `Ran ${rule.run_count} time${rule.run_count === 1 ? '' : 's'}`), h('small', {}, rule.last_run_at ? `Last ${relTime(rule.last_run_at)}` : 'Not run yet')));
    return cardEl;
  };

  async function load() {
    tabs.replaceChildren(segmented([['rules', `Rules (${list.length})`], ['history', 'Run history']], view.tab, v => { view.tab = v; load(); }));
    if (view.tab === 'rules') {
      const groups = new Map();
      for (const r of list) {
        const group = meta.triggers.find(t => t.id === r.trigger)?.group || 'Other';
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group).push(r);
      }
      body.replaceChildren(list.length
        ? h('div', { class: 'stack' }, [...groups].map(([group, items]) => h('section', {}, h('h2', { class: 'group-title' }, group), h('div', { class: 'rule-grid' }, items.map(ruleCard)))))
        : h('div', { class: 'empty' }, h('p', {}, 'No rules yet.'), h('a', { class: 'btn btn-primary', href: '#/automations/new' }, 'Create a rule')));
    } else {
      const runs = await api.get('/api/automations/runs');
      body.replaceChildren(card(null, runTable(runs)));
    }
  }

  const jobs = status.jobs.filter(j => j.setting);
  root.append(
    pageHeader('Automation', 'Rules react to events in your business and run on their own. Edit, pause or add your own.', [
      btn('Run scheduler now', action(async () => {
        await api.post('/api/automations/tick');
        window.dispatchEvent(new Event('notifications:refresh'));
        refresh();
      }, 'Automations ran'), { iconName: 'play' }),
      h('a', { class: 'btn btn-primary', href: '#/automations/new' }, icon('plus'), h('span', {}, 'New rule')),
    ]),
    h('div', { class: 'scheduler-strip' },
      h('div', { class: 'row-gap' }, h('span', { class: 'pulse' }), h('strong', {}, 'Scheduler'),
        h('span', { class: 'muted' }, `checks every ${status.interval_sec}s · last run ${relTime(status.last_tick_at)} · ${status.runs_today} rule runs today`)),
      h('div', { class: 'job-chips' }, jobs.map(j => h('span', { class: `chip ${j.enabled ? 'chip-on' : 'chip-off'}`, title: j.enabled ? 'On' : 'Off — change in Settings' }, j.enabled ? icon('check') : icon('x'), j.label)),
        isAdmin() ? h('a', { class: 'link', href: '#/settings' }, 'Configure') : null)),
    h('div', { class: 'toolbar' }, tabs),
    body,
  );
  await load();
}

function runTable(runs) {
  return dataTable({
    rows: runs,
    empty: 'Nothing has run yet.',
    columns: [
      { key: 'created_at', label: 'When', render: r => h('span', { class: 'nowrap' }, fmtDateTime(r.created_at)) },
      {
        key: 'rule_name', label: 'Rule',
        render: r => h('div', { class: 'cell-main' }, r.rule_id ? h('a', { href: `#/automations/${r.rule_id}` }, r.rule_name) : h('span', { class: 'muted' }, r.rule_name), h('small', {}, r.trigger)),
      },
      { key: 'status', label: 'Result', render: r => badge(r.status) },
      { key: 'message', label: 'Details', render: r => h('span', { class: 'run-msg' }, r.message) },
    ],
  });
}

// --- Rule editor ------------------------------------------------------------

export async function ruleEditor(root, params) {
  const editing = params.id && params.id !== 'new';
  const [meta, rule, employees] = await Promise.all([
    loadMeta(),
    editing ? api.get(`/api/automations/${params.id}`) : null,
    api.get('/api/employees?status=active'),
  ]);
  const model = rule
    ? JSON.parse(JSON.stringify(rule))
    : { name: '', description: '', trigger: 'invoice.paid', conditions: [], actions: [{ type: 'notify', to: 'managers', level: 'info', title: '' }], config: { hour: 8, weekday: 1, day: 1 }, enabled: true };
  model.config = { hour: 8, weekday: 1, day: 1, ...model.config };

  const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
  const triggerSection = h('div', { class: 'stack-sm' });
  const conditionsSection = h('div', { class: 'stack-sm' });
  const actionsSection = h('div', { class: 'stack' });
  const fieldsPanel = h('div');
  const triggerMeta = () => meta.triggers.find(t => t.id === model.trigger);

  // Trigger
  function renderTrigger() {
    const groups = [...new Set(meta.triggers.map(t => t.group))];
    const select = h('select', {
      class: 'input', id: 'rule-trigger', value: model.trigger,
      onchange: e => { model.trigger = e.target.value; renderTrigger(); renderConditions(); renderFields(); },
    }, groups.map(g => h('optgroup', { label: g }, meta.triggers.filter(t => t.group === g).map(t => h('option', { value: t.id }, t.label)))));
    select.value = model.trigger;
    const schedule = triggerMeta()?.schedule ? h('div', { class: 'form-grid cols-3' },
      model.trigger === 'schedule.weekly' ? h('div', { class: 'field' }, h('label', {}, 'Day'), h('select', { class: 'input', value: String(model.config.weekday), onchange: e => { model.config.weekday = Number(e.target.value); } }, WEEKDAYS.map((d, i) => h('option', { value: String(i) }, d)))) : null,
      model.trigger === 'schedule.monthly' ? h('div', { class: 'field' }, h('label', {}, 'Day of month'), h('input', { class: 'input', type: 'number', min: '1', max: '28', value: model.config.day, oninput: e => { model.config.day = Number(e.target.value); } })) : null,
      h('div', { class: 'field' }, h('label', {}, 'Time'), h('select', { class: 'input', value: String(model.config.hour), onchange: e => { model.config.hour = Number(e.target.value); } }, Array.from({ length: 24 }, (_, i) => h('option', { value: String(i) }, hourLabel(i)))))) : null;
    fill(triggerSection, h('div', { class: 'field' }, h('label', { for: 'rule-trigger' }, 'When this happens'), select), schedule);
  }

  // Conditions
  function renderConditions() {
    const listId = 'rule-fields';
    const rows = model.conditions.map((c, i) => h('div', { class: 'cond-row' },
      h('input', { class: 'input', list: listId, 'aria-label': 'Field', placeholder: 'e.g. invoice.total', value: c.field, oninput: e => { c.field = e.target.value; } }),
      h('select', { class: 'input', 'aria-label': 'Comparison', value: c.op, onchange: e => { c.op = e.target.value; renderConditions(); } }, meta.operators.map(([v, t]) => h('option', { value: v }, t))),
      ['is_empty', 'is_not_empty'].includes(c.op) ? h('span') : h('input', { class: 'input', 'aria-label': 'Value', placeholder: 'Value', value: c.value, oninput: e => { c.value = e.target.value; } }),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Remove condition', onclick: () => { model.conditions.splice(i, 1); renderConditions(); } }, icon('trash'))));
    fill(conditionsSection,
      h('datalist', { id: listId }, (triggerMeta()?.fields || []).map(f => h('option', { value: f }))),
      rows.length ? rows : h('p', { class: 'muted' }, 'No conditions — the rule runs every time the trigger happens.'),
      h('div', {}, btn('Add condition', () => { model.conditions.push({ field: triggerMeta()?.fields[0] || '', op: 'equals', value: '' }); renderConditions(); }, { kind: 'ghost', iconName: 'plus', small: true })));
  }

  // Actions
  function paramControl(a, p) {
    const id = `act-${Math.random().toString(36).slice(2)}`;
    let control;
    if (p.type === 'employee') {
      control = h('select', { id, class: 'input', value: a[p.name] ? String(a[p.name]) : '', onchange: e => { a[p.name] = e.target.value; } },
        h('option', { value: '' }, 'Nobody'), employees.map(emp => h('option', { value: String(emp.id) }, emp.name)));
    } else if (a.type === 'update_record' && p.name === 'entity') {
      control = h('select', { id, class: 'input', value: a.entity || '', onchange: e => { a.entity = e.target.value; a.field = ''; a.value = ''; renderActions(); } },
        h('option', { value: '' }, 'Choose…'), Object.entries(meta.updatable).map(([k, v]) => h('option', { value: k }, v.label)));
    } else if (a.type === 'update_record' && p.name === 'field') {
      const fields = meta.updatable[a.entity]?.fields || {};
      control = h('select', { id, class: 'input', value: a.field || '', onchange: e => { a.field = e.target.value; a.value = ''; renderActions(); } },
        h('option', { value: '' }, 'Choose…'), Object.keys(fields).map(f => h('option', { value: f }, f)));
    } else if (a.type === 'update_record' && p.name === 'value') {
      const values = meta.updatable[a.entity]?.fields?.[a.field] || [];
      control = h('select', { id, class: 'input', value: a.value || '', onchange: e => { a.value = e.target.value; } },
        h('option', { value: '' }, 'Choose…'), values.map(v => h('option', { value: v }, v.replace(/_/g, ' '))));
    } else {
      control = inputFor({ ...p, name: p.name, required: false }, a[p.name] ?? (p.type === 'select' ? p.options[0][0] : ''), id);
      control.classList?.add('input');
      if (p.type === 'select' && a[p.name] == null) a[p.name] = p.options[0][0];
      control.addEventListener(p.type === 'select' ? 'change' : 'input', e => { a[p.name] = e.target.value; });
      control.addEventListener('focus', () => { lastFocused = control; });
    }
    return h('div', { class: `field ${p.type === 'textarea' ? 'full' : ''}` }, h('label', { for: id }, p.label, p.required ? h('span', { class: 'req' }, ' *') : null), control);
  }

  function renderActions() {
    actionsSection.replaceChildren(
      ...model.actions.map((a, i) => {
        const def = meta.actions.find(d => d.type === a.type);
        return h('div', { class: 'action-card' },
          h('div', { class: 'action-head' },
            h('span', { class: 'step' }, String(i + 1)),
            h('select', {
              class: 'input', 'aria-label': 'Action type', value: a.type,
              onchange: e => { model.actions[i] = { type: e.target.value }; renderActions(); },
            }, meta.actions.map(d => h('option', { value: d.type }, d.label))),
            h('div', { class: 'row-gap' },
              i > 0 ? h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Move up', title: 'Move up', onclick: () => { [model.actions[i - 1], model.actions[i]] = [model.actions[i], model.actions[i - 1]]; renderActions(); } }, '↑') : null,
              h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Remove action', onclick: () => { model.actions.splice(i, 1); renderActions(); } }, icon('trash')))),
          def?.help ? h('p', { class: 'muted small' }, def.help) : null,
          h('div', { class: 'form-grid' }, def ? def.params.map(p => paramControl(a, p)) : null));
      }),
      h('div', {}, btn('Add action', () => { model.actions.push({ type: 'notify' }); renderActions(); }, { kind: 'ghost', iconName: 'plus', small: true })));
  }

  // Placeholder reference
  let lastFocused = null;
  function renderFields() {
    const fields = triggerMeta()?.fields || [];
    fieldsPanel.replaceChildren(
      h('p', { class: 'muted small' }, 'Click to insert into the last text box you used. Add |money for currency formatting.'),
      h('div', { class: 'field-chips' }, fields.map(f => h('button', {
        type: 'button', class: 'chip chip-btn',
        onclick: () => {
          const token = `{{${f}}}`;
          if (lastFocused && lastFocused.isConnected) {
            const el = lastFocused;
            const start = el.selectionStart ?? el.value.length;
            el.value = el.value.slice(0, start) + token + el.value.slice(el.selectionEnd ?? start);
            el.dispatchEvent(new Event('input'));
            el.focus();
            el.setSelectionRange?.(start + token.length, start + token.length);
          } else {
            navigator.clipboard?.writeText(token);
            toast(`Copied ${token}`);
          }
        },
      }, f))));
  }

  const nameInput = h('input', { class: 'input', id: 'rule-name', value: model.name, placeholder: 'e.g. Thank customers for payment', oninput: e => { model.name = e.target.value; } });
  const descInput = h('input', { class: 'input', id: 'rule-desc', value: model.description || '', placeholder: 'What does this rule do? (optional)', oninput: e => { model.description = e.target.value; } });
  const enabledInput = h('input', { type: 'checkbox', class: 'switch', checked: model.enabled, onchange: e => { model.enabled = e.target.checked; } });

  async function save() {
    error.hidden = true;
    const body = {
      name: model.name, description: model.description, trigger: model.trigger, enabled: model.enabled,
      conditions: model.conditions.filter(c => c.field.trim()), actions: model.actions, config: model.config,
    };
    try {
      const saved = editing ? await api.put(`/api/automations/${rule.id}`, body) : await api.post('/api/automations', body);
      toast(editing ? 'Rule saved' : 'Rule created');
      navigate(`automations/${saved.id}`);
      if (editing) refresh();
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  async function testRun() {
    if (!(await confirmDialog({
      title: 'Run this rule now?',
      message: 'The rule runs once against the most recent matching record. Its actions really happen (emails are queued, tasks are created). Save your changes first.',
      confirmLabel: 'Run now',
    }))) return;
    const result = await api.post(`/api/automations/${rule.id}/test`, {});
    openModal({
      title: `Test run · ${result.status}`,
      body: h('div', { class: 'stack-sm' }, badge(result.status), h('ul', { class: 'plain-list' }, result.messages.map(m => h('li', {}, m)))),
    });
  }

  const recentRuns = editing ? await api.get(`/api/automations/runs${qs({ rule_id: rule.id })}`) : [];

  root.append(
    backLink('automations', 'Automation'),
    pageHeader(editing ? rule.name : 'New rule', editing ? `Ran ${rule.run_count} times · last ${relTime(rule.last_run_at)}` : 'When something happens → check conditions → do things.', [
      editing ? btn('Test run', action(testRun), { iconName: 'play' }) : null,
      editing ? btn('', action(async () => {
        if (!(await confirmDialog({ title: 'Delete this rule?', message: 'Its run history is kept.', confirmLabel: 'Delete', danger: true }))) return;
        await api.del(`/api/automations/${rule.id}`);
        toast('Rule deleted');
        navigate('automations');
      }), { kind: 'ghost-danger', iconName: 'trash', title: 'Delete rule' }) : null,
      btn(editing ? 'Save rule' : 'Create rule', action(save), { kind: 'primary' }),
    ]),
    error,
    h('div', { class: 'grid-2 wide-left' },
      h('div', { class: 'stack' },
        card('Rule', h('div', { class: 'form-grid' },
          h('div', { class: 'field' }, h('label', { for: 'rule-name' }, 'Name', h('span', { class: 'req' }, ' *')), nameInput),
          h('div', { class: 'field field-check' }, h('label', {}, enabledInput, h('span', {}, 'Enabled'))),
          h('div', { class: 'field full' }, h('label', { for: 'rule-desc' }, 'Description'), descInput))),
        card('1 · Trigger', triggerSection, { cls: 'step-card' }),
        card('2 · Conditions', conditionsSection, { cls: 'step-card' }),
        card('3 · Actions', actionsSection, { cls: 'step-card' }),
        editing && recentRuns.length ? card('Recent runs', runTable(recentRuns.slice(0, 15))) : null),
      h('div', { class: 'stack sticky-side' }, card('Available data', fieldsPanel))),
  );

  renderTrigger();
  renderConditions();
  renderActions();
  renderFields();
  for (const el of [nameInput, descInput]) el.addEventListener('focus', () => { lastFocused = null; });
}

// --- Outbox -----------------------------------------------------------------

export async function outbox(root, params, query) {
  const filters = { status: query.status || '' };
  const body = h('div');
  const tabs = h('div');
  const banner = h('div');

  async function load() {
    const data = await api.get(`/api/outbox${qs(filters)}`);
    const c = data.counts;
    tabs.replaceChildren(segmented([['', 'All'], ['queued', `Queued (${c.queued || 0})`], ['sent', `Sent (${c.sent || 0})`], ['logged', `Not delivered (${c.logged || 0})`], ['failed', `Failed (${c.failed || 0})`]], filters.status, v => { filters.status = v; load(); }));
    fill(banner, data.smtpConfigured ? null : h('div', { class: 'banner banner-warning' }, icon('alert'),
      h('div', {}, h('strong', {}, 'Email delivery is not set up. '), 'Automations still write every email here so you can see exactly what would be sent. ',
        isAdmin() ? h('a', { href: '#/settings' }, 'Add your SMTP details in Settings') : 'Ask an admin to add SMTP details in Settings', ' to deliver them.')));
    body.replaceChildren(card(null, dataTable({
      rows: data.items,
      empty: 'No emails yet.',
      onRow: showEmail,
      columns: [
        { key: 'created_at', label: 'Created', render: r => h('span', { class: 'nowrap' }, fmtDateTime(r.created_at)) },
        { key: 'subject', label: 'Email', render: r => h('div', { class: 'cell-main' }, h('strong', {}, r.subject), h('small', {}, `To ${r.to_addr}${r.rule_name ? ` · ${r.rule_name}` : ''}`)) },
        { key: 'status', label: 'Status', render: r => badge(r.status, r.status === 'logged' ? 'Not delivered' : null) },
      ],
    })));
  }

  function showEmail(m) {
    const modal = openModal({
      title: m.subject,
      size: 'modal-lg',
      body: h('div', { class: 'stack-sm' },
        h('dl', { class: 'details' }, h('dt', {}, 'To'), h('dd', {}, m.to_addr), h('dt', {}, 'Status'), h('dd', {}, badge(m.status, m.status === 'logged' ? 'Not delivered' : null)),
          h('dt', {}, 'Created'), h('dd', {}, fmtDateTime(m.created_at)), m.sent_at ? [h('dt', {}, 'Processed'), h('dd', {}, fmtDateTime(m.sent_at))] : null,
          m.error ? [h('dt', {}, 'Note'), h('dd', {}, m.error)] : null),
        h('pre', { class: 'email-body' }, m.body)),
      footer: [
        btn('Delete', action(async () => { await api.del(`/api/outbox/${m.id}`); modal.close(); load(); }, 'Email deleted'), { kind: 'ghost-danger', iconName: 'trash' }),
        h('div', { class: 'row-gap' },
          m.status !== 'sent' ? btn('Send again', action(async () => { const r = await api.post(`/api/outbox/${m.id}/retry`); modal.close(); load(); return r; }, r => (r.status === 'sent' ? 'Email sent' : `Status: ${r.status}`)), { iconName: 'send' }) : null,
          btn('Close', () => modal.close())),
      ],
    });
  }

  root.append(
    pageHeader('Email outbox', 'Every email your automations send — invoices, reminders, receipts, purchase orders.', [
      btn('Process queue', action(async () => { const r = await api.post('/api/outbox/process'); load(); return r; }, r => `Sent ${r.sent}, not delivered ${r.logged}, failed ${r.failed}`), { iconName: 'refresh' }),
    ]),
    banner,
    h('div', { class: 'toolbar' }, tabs),
    body,
  );
  await load();
}
