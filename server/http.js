// Minimal HTTP layer: a JSON API router and a static file server.
import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from './util.js';
import { userFromRequest } from './auth.js';

const staticRoutes = [];
const paramRoutes = [];

/**
 * Registers an API route. Paths may contain :params. Static paths always win over
 * parameterised ones, so `/api/x/meta` never gets captured by `/api/x/:id`.
 * options.auth === false allows anonymous access; options.roles limits access by role.
 */
export function route(method, pattern, handler, options = {}) {
  const keys = [];
  const source = pattern.replace(/:(\w+)/g, (_, key) => {
    keys.push(key);
    return '([^/]+)';
  });
  const entry = { method, regex: new RegExp(`^${source}/?$`), keys, handler, options };
  (keys.length ? paramRoutes : staticRoutes).push(entry);
}

/** Return this from a handler to send a non-JSON body (e.g. CSV). */
export class RawResponse {
  constructor(body, contentType, headers = {}) {
    this.body = body;
    this.contentType = contentType;
    this.headers = headers;
  }
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
};

const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2_000_000) throw new HttpError(413, 'Request body is too large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Request body is not valid JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Request body must be a JSON object');
  return body;
}

/** Turns SQLite constraint failures into friendly 4xx errors. */
function constraintError(err) {
  const msg = String(err?.message || '');
  if (msg.includes('UNIQUE constraint failed')) {
    const field = msg.split('.').pop().replace(/_/g, ' ');
    return new HttpError(409, `That ${field === 'sku' ? 'SKU' : field} is already in use`);
  }
  if (msg.includes('FOREIGN KEY constraint failed')) {
    return new HttpError(409, 'This record is linked to other records, so it cannot be removed. Archive or reassign it instead.');
  }
  if (msg.includes('CHECK constraint failed')) return new HttpError(400, 'One of the values is not allowed');
  return null;
}

function findRoute(method, pathname) {
  for (const list of [staticRoutes, paramRoutes]) {
    for (const r of list) {
      if (r.method !== method) continue;
      const m = r.regex.exec(pathname);
      if (!m) continue;
      const params = {};
      r.keys.forEach((key, i) => {
        params[key] = decodeURIComponent(m[i + 1]);
      });
      return { route: r, params };
    }
  }
  return null;
}

export async function handleApi(req, res, url) {
  let cookie;
  const json = (status, data) => send(res, status, JSON.stringify(data), {
    'Content-Type': 'application/json; charset=utf-8',
    ...(cookie ? { 'Set-Cookie': cookie } : {}),
  });
  try {
    const found = findRoute(req.method, url.pathname);
    if (!found) throw new HttpError(404, 'Not found');
    const { route: r, params } = found;
    const ctx = {
      req,
      url,
      params,
      query: Object.fromEntries(url.searchParams),
      body: {},
      user: userFromRequest(req),
      setCookie: value => { cookie = value; },
    };
    if (r.options.auth !== false && !ctx.user) throw new HttpError(401, 'Please sign in to continue');
    if (r.options.roles && !r.options.roles.includes(ctx.user?.role)) throw new HttpError(403, "You don't have permission to do that");
    if (req.method !== 'GET' && req.method !== 'DELETE') {
      // Requiring JSON blocks cross-site form posts (they cannot send application/json without CORS preflight).
      if (!String(req.headers['content-type'] || '').includes('application/json')) {
        throw new HttpError(415, 'Requests must be sent as JSON');
      }
      ctx.body = await readJson(req);
    }
    const result = await r.handler(ctx);
    if (result instanceof RawResponse) {
      return send(res, 200, result.body, { 'Content-Type': result.contentType, ...result.headers });
    }
    json(200, result ?? { ok: true });
  } catch (err) {
    const known = err instanceof HttpError ? err : constraintError(err);
    if (!known) console.error('[api]', req.method, url.pathname, err);
    json(known?.status || 500, { error: known?.message || 'Something went wrong on the server' });
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

function statFile(file) {
  try {
    const s = fs.statSync(file);
    return s.isFile() ? s : null;
  } catch {
    return null;
  }
}

export function serveStatic(req, res, url, dir) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
  let rel;
  try {
    rel = decodeURIComponent(url.pathname);
  } catch {
    return send(res, 400, 'Bad request');
  }
  let file = path.join(dir, path.normalize(rel));
  if (file !== dir && !file.startsWith(dir + path.sep)) return send(res, 403, 'Forbidden');
  if (rel.endsWith('/')) file = path.join(file, 'index.html');
  let stat = statFile(file);
  if (!stat) {
    if (path.extname(rel)) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
    file = path.join(dir, 'index.html');
    stat = statFile(file);
  }
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
    'Content-Security-Policy': CSP,
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}
