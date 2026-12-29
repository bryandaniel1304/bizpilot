// Generic list/get/create/update/delete endpoints driven by a field schema.
import { all, get, logActivity, run } from './db.js';
import { route } from './http.js';
import { ROLES } from './auth.js';
import { HttpError, isDate, stamp } from './util.js';

const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
export const isEmail = v => EMAIL_RE.test(String(v));

const resolveDefault = d => (typeof d === 'function' ? d() : d);

/**
 * Validates and coerces request input against a field schema.
 * Field options: type (text|email|number|int|bool|date|enum|ref), label, required, default,
 * values (enum), table (ref), min, max (text length), createOnly.
 */
export function cleanInput(fields, body, { partial = false } = {}) {
  const out = {};
  for (const [key, f] of Object.entries(fields)) {
    const label = f.label || key.replace(/_/g, ' ');
    if (!Object.prototype.hasOwnProperty.call(body, key)) {
      if (partial) continue;
      if (f.default !== undefined) out[key] = resolveDefault(f.default);
      else if (f.required) throw new HttpError(400, `${cap(label)} is required`);
      continue;
    }
    let v = body[key];
    if (typeof v === 'string') v = v.trim();
    if (v === '' || v === null || v === undefined) {
      if (f.required) throw new HttpError(400, `${cap(label)} is required`);
      out[key] = f.default !== undefined ? resolveDefault(f.default) : null;
      continue;
    }
    switch (f.type) {
      case 'number':
      case 'int': {
        const n = Number(v);
        if (!Number.isFinite(n)) throw new HttpError(400, `${cap(label)} must be a number`);
        if (f.min !== undefined && n < f.min) throw new HttpError(400, `${cap(label)} must be at least ${f.min}`);
        v = f.type === 'int' ? Math.trunc(n) : n;
        break;
      }
      case 'bool':
        v = v === true || v === 1 || v === '1' || v === 'true' || v === 'on' ? 1 : 0;
        break;
      case 'date':
        if (!isDate(String(v))) throw new HttpError(400, `${cap(label)} must be a valid date`);
        v = String(v);
        break;
      case 'email':
        v = String(v);
        if (!isEmail(v)) throw new HttpError(400, `${cap(label)} must be a valid email address`);
        break;
      case 'enum':
        if (!f.values.includes(v)) throw new HttpError(400, `${cap(label)} must be one of: ${f.values.join(', ')}`);
        break;
      case 'ref': {
        const id = Number(v);
        if (!Number.isInteger(id) || !get(`SELECT 1 FROM ${f.table} WHERE id = ?`, id)) {
          throw new HttpError(400, `Selected ${label} was not found`);
        }
        v = id;
        break;
      }
      default:
        v = String(v);
        if (v.length > (f.max || 5000)) throw new HttpError(400, `${cap(label)} is too long`);
    }
    out[key] = v;
  }
  return out;
}

const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Registers REST endpoints for a table.
 * def: { table, fields, label, titleField, select, search, filters, where(query), orderBy,
 *        roles: { read, write, delete }, hooks: { beforeCreate, afterCreate, beforeUpdate, afterUpdate, beforeDelete },
 *        transform(row, ctx) }
 */
export function crud(name, def) {
  const { table, fields, hooks = {}, search = [], filters = [], orderBy = 't.id DESC' } = def;
  const label = def.label || name;
  const titleField = def.titleField || 'name';
  const roles = { read: ROLES.ALL, write: ROLES.ALL, delete: ROLES.MANAGERS, ...def.roles };
  const select = def.select || `SELECT t.* FROM ${table} t`;
  const transform = def.transform || (row => row);
  const fetchOne = id => get(`${select} WHERE t.id = ?`, id);

  route('GET', `/api/${name}`, ctx => {
    const where = [];
    const params = [];
    const q = (ctx.query.q || '').trim();
    if (q && search.length) {
      where.push(`(${search.map(c => `${c} LIKE ?`).join(' OR ')})`);
      search.forEach(() => params.push(`%${q}%`));
    }
    for (const f of filters) {
      if (ctx.query[f] !== undefined && ctx.query[f] !== '') {
        where.push(`t.${f} = ?`);
        params.push(ctx.query[f]);
      }
    }
    for (const [clause, ...p] of def.where?.(ctx.query) || []) {
      where.push(clause);
      params.push(...p);
    }
    const limit = Math.min(Math.max(Number(ctx.query.limit) || 1000, 1), 5000);
    const sql = `${select}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY ${orderBy} LIMIT ${limit}`;
    return all(sql, ...params).map(r => transform({ ...r }, ctx));
  }, { roles: roles.read });

  route('GET', `/api/${name}/:id`, ctx => {
    const row = fetchOne(ctx.params.id);
    if (!row) throw new HttpError(404, `That ${label} no longer exists`);
    return transform({ ...row }, ctx);
  }, { roles: roles.read });

  route('POST', `/api/${name}`, async ctx => {
    let data = cleanInput(fields, ctx.body);
    if (hooks.beforeCreate) data = (await hooks.beforeCreate(data, ctx)) || data;
    const cols = Object.keys(data);
    const info = run(
      `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
      ...cols.map(c => data[c]),
    );
    const row = { ...fetchOne(info.lastInsertRowid) };
    logActivity(ctx.user, 'created', label, row.id, row[titleField]);
    if (hooks.afterCreate) await hooks.afterCreate(row, ctx);
    return transform({ ...fetchOne(row.id) }, ctx);
  }, { roles: roles.write });

  route('PUT', `/api/${name}/:id`, async ctx => {
    const prev = get(`SELECT * FROM ${table} WHERE id = ?`, ctx.params.id);
    if (!prev) throw new HttpError(404, `That ${label} no longer exists`);
    let data = cleanInput(fields, ctx.body, { partial: true });
    for (const [key, f] of Object.entries(fields)) if (f.createOnly) delete data[key];
    if (hooks.beforeUpdate) data = (await hooks.beforeUpdate(data, { ...prev }, ctx)) || data;
    if (def.timestamps !== false) data.updated_at = stamp();
    const cols = Object.keys(data);
    if (cols.length) {
      run(`UPDATE ${table} SET ${cols.map(c => `${c} = ?`).join(', ')} WHERE id = ?`, ...cols.map(c => data[c]), prev.id);
    }
    const row = { ...fetchOne(prev.id) };
    logActivity(ctx.user, 'updated', label, row.id, row[titleField]);
    if (hooks.afterUpdate) await hooks.afterUpdate(row, { ...prev }, ctx);
    return transform({ ...fetchOne(prev.id) }, ctx);
  }, { roles: roles.write });

  route('DELETE', `/api/${name}/:id`, async ctx => {
    const prev = get(`SELECT * FROM ${table} WHERE id = ?`, ctx.params.id);
    if (!prev) throw new HttpError(404, `That ${label} no longer exists`);
    if (hooks.beforeDelete) await hooks.beforeDelete({ ...prev }, ctx);
    run(`DELETE FROM ${table} WHERE id = ?`, prev.id);
    logActivity(ctx.user, 'deleted', label, prev.id, prev[titleField]);
    return { ok: true };
  }, { roles: roles.delete });
}
