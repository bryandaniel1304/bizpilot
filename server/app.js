// Application wiring: database initialisation and the HTTP request handler.
import http from 'node:http';
import path from 'node:path';
import { openDb, ROOT } from './db.js';
import { handleApi, serveStatic } from './http.js';
import { installDefaultRules } from './automation/engine.js';
import './api/auth.js';
import './api/resources.js';
import './api/invoices.js';
import './api/purchasing.js';
import './api/hr.js';
import './api/automation.js';
import './api/system.js';

const PUBLIC_DIR = path.join(ROOT, 'public');

/** Opens (and migrates) the database and installs the starter automation rules on first run. */
export function init(dbFile) {
  openDb(dbFile);
  installDefaultRules();
}

export function createServer() {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) handleApi(req, res, url);
    else serveStatic(req, res, url, PUBLIC_DIR);
  });
}
