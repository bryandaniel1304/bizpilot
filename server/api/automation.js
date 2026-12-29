// Automation rules, run history and the scheduler controls.
import { all, get, getSettings, logActivity, run, setting } from '../db.js';
import { route } from '../http.js';
import { ROLES } from '../auth.js';
import { HttpError, stamp } from '../util.js';
import {
  ACTIONS, COMMON_FIELDS, executeRule, nextRunAt, OPERATORS, parseRule, settle, TRIGGERS, UPDATABLE, validateRule,
} from '../automation/engine.js';
import { JOBS, tick } from '../automation/scheduler.js';
import { processOutbox } from '../automation/mailer.js';
import { samplePayload } from '../services/payloads.js';

const opts = { roles: ROLES.MANAGERS };

const loadRule = id => {
  const row = get('SELECT * FROM automation_rules WHERE id = ?', id);
  if (!row) throw new HttpError(404, 'That rule no longer exists');
  return row;
};

route('GET', '/api/automations/meta', () => ({
  triggers: TRIGGERS.map(t => ({ ...t, fields: [...t.fields, ...COMMON_FIELDS] })),
  actions: ACTIONS,
  operators: OPERATORS,
  updatable: UPDATABLE,
}), opts);

route('GET', '/api/automations/status', () => {
  const s = getSettings();
  return {
    last_tick_at: setting('last_tick_at') || null,
    interval_sec: Number(s.scheduler_interval_sec) || 60,
    jobs: JOBS.map(j => ({ key: j.key, label: j.label, setting: j.setting || null, enabled: j.setting ? s[j.setting] === '1' : true })),
    rules: get('SELECT COUNT(*) AS total, SUM(enabled) AS enabled FROM automation_rules'),
    runs_today: get("SELECT COUNT(*) AS c FROM automation_runs WHERE created_at >= date('now', 'localtime')").c,
  };
}, opts);

route('GET', '/api/automations/runs', ({ query }) => {
  const where = [];
  const params = [];
  if (query.rule_id) {
    where.push('rule_id = ?');
    params.push(query.rule_id);
  }
  if (query.status) {
    where.push('status = ?');
    params.push(query.status);
  }
  return all(`SELECT * FROM automation_runs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT 300`, ...params);
}, opts);

route('POST', '/api/automations/tick', async ({ user }) => {
  const report = await tick();
  await settle();
  await processOutbox();
  logActivity(user, 'ran automations', 'scheduler', null, 'manual run');
  return report;
}, opts);

route('GET', '/api/automations', () => all('SELECT * FROM automation_rules ORDER BY enabled DESC, name COLLATE NOCASE').map(parseRule), opts);

route('GET', '/api/automations/:id', ({ params }) => parseRule(loadRule(params.id)), opts);

route('POST', '/api/automations', ({ body, user }) => {
  const data = validateRule(body);
  const config = JSON.parse(data.config || '{}');
  const id = Number(run(
    `INSERT INTO automation_rules (name, description, trigger, conditions, actions, config, enabled, next_run_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    data.name, data.description ?? null, data.trigger, data.conditions, data.actions, data.config || '{}',
    data.enabled ?? 1, nextRunAt(data.trigger, config), stamp(),
  ).lastInsertRowid);
  logActivity(user, 'created', 'automation rule', id, data.name);
  return parseRule(loadRule(id));
}, opts);

route('PUT', '/api/automations/:id', ({ params, body, user }) => {
  const prev = loadRule(params.id);
  const data = validateRule(body, { partial: true });
  const trigger = data.trigger || prev.trigger;
  const config = JSON.parse(data.config || prev.config || '{}');
  if (data.trigger || data.config) data.next_run_at = nextRunAt(trigger, config);
  data.updated_at = stamp();
  const cols = Object.keys(data);
  run(`UPDATE automation_rules SET ${cols.map(c => `${c} = ?`).join(', ')} WHERE id = ?`, ...cols.map(c => data[c]), prev.id);
  logActivity(user, 'updated', 'automation rule', prev.id, data.name || prev.name);
  return parseRule(loadRule(prev.id));
}, opts);

route('DELETE', '/api/automations/:id', ({ params, user }) => {
  const prev = loadRule(params.id);
  run('DELETE FROM automation_rules WHERE id = ?', prev.id);
  logActivity(user, 'deleted', 'automation rule', prev.id, prev.name);
  return { ok: true };
}, opts);

/** Runs a rule right now against the most recent matching record. Actions really happen. */
route('POST', '/api/automations/:id/test', async ({ params, body, user }) => {
  const rule = loadRule(params.id);
  const sample = samplePayload(rule.trigger);
  if (!sample) throw new HttpError(400, 'There is no matching record to test this rule with yet');
  const result = await executeRule(rule, sample, { force: !!body.ignore_conditions });
  await settle();
  await processOutbox();
  logActivity(user, 'test-ran', 'automation rule', rule.id, rule.name);
  return result;
}, opts);
