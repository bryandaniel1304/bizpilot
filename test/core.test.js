import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addMonths, businessDays, nextOccurrence, round2, toCsv } from '../server/util.js';
import { evalCondition, nextRunAt, render } from '../server/automation/engine.js';
import { hashPassword, verifyPassword } from '../server/auth.js';

test('addMonths clamps to the end of shorter months', () => {
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2024-01-31', 1), '2024-02-29');
  assert.equal(addMonths('2026-11-15', 3), '2027-02-15');
  assert.equal(nextOccurrence('2026-03-31', 'quarterly'), '2026-06-30');
  assert.equal(nextOccurrence('2026-03-31', 'none'), null);
});

test('round2 and business days', () => {
  assert.equal(round2(1.005), 1.01);
  assert.equal(round2(0.1 + 0.2), 0.3);
  assert.equal(businessDays('2026-11-02', '2026-11-08'), 5); // Mon–Sun
  assert.equal(businessDays('2026-11-07', '2026-11-08'), 0); // weekend only
});

test('CSV escapes quotes and neutralises formulas', () => {
  const csv = toCsv([{ a: 'Say "hi", ok', b: '=SUM(A1)', c: -5 }], [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }, { key: 'c', label: 'C' }]);
  assert.equal(csv, 'A,B,C\r\n"Say ""hi"", ok",\'=SUM(A1),-5\r\n');
});

test('templates render paths and filters', () => {
  const data = { customer: { name: 'Ada' }, invoice: { total: 1234.5 }, company: { currency: 'USD' } };
  assert.equal(render('Hi {{customer.name}}, you owe {{ invoice.total | money }}.', data), 'Hi Ada, you owe $1,234.50.');
  assert.equal(render('{{missing.value}}|{{customer.name|upper}}', data), '|ADA');
});

test('conditions compare numbers, text and dates', () => {
  const data = { invoice: { total: 5000, due_date: '2026-10-01' }, customer: { status: 'Lead', email: '' } };
  assert.ok(evalCondition({ field: 'invoice.total', op: 'gte', value: '5000' }, data));
  assert.ok(!evalCondition({ field: 'invoice.total', op: 'gt', value: '5000' }, data));
  assert.ok(evalCondition({ field: 'invoice.total', op: 'gt', value: '999' }, data)); // numeric, not string, comparison
  assert.ok(evalCondition({ field: 'customer.status', op: 'equals', value: 'lead' }, data));
  assert.ok(evalCondition({ field: 'customer.email', op: 'is_empty' }, data));
  assert.ok(evalCondition({ field: 'invoice.due_date', op: 'lt', value: '2026-10-15' }, data));
});

test('scheduled rules compute their next run', () => {
  const from = new Date(2026, 9, 31, 9, 30); // Sat 31 Oct 2026 09:30
  assert.equal(nextRunAt('schedule.daily', { hour: 8 }, from), '2026-11-01 08:00:00');
  assert.equal(nextRunAt('schedule.daily', { hour: 17 }, from), '2026-10-31 17:00:00');
  assert.equal(nextRunAt('schedule.weekly', { hour: 8, weekday: 1 }, from), '2026-11-02 08:00:00');
  assert.equal(nextRunAt('schedule.monthly', { hour: 8, day: 1 }, from), '2026-11-01 08:00:00');
  assert.equal(nextRunAt('invoice.paid', {}, from), null);
});

test('password hashing round-trips', () => {
  const hash = hashPassword('correct horse');
  assert.ok(verifyPassword('correct horse', hash));
  assert.ok(!verifyPassword('wrong', hash));
  assert.ok(!verifyPassword('x', 'garbage'));
});
