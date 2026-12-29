// Sign-in, first-run setup and the signed-in user's own profile.
import { get, getSettings, logActivity, run, setSetting, tx } from '../db.js';
import { route } from '../http.js';
import { isEmail } from '../crud.js';
import {
  checkThrottle, clearFailures, createSession, hashPassword, publicUser, recordFailure,
  sessionCookie, sessionToken, validatePassword, verifyPassword,
} from '../auth.js';
import { HttpError } from '../util.js';

export function companyInfo() {
  const s = getSettings();
  return {
    name: s.company_name,
    currency: s.currency,
    tax_rate: Number(s.tax_rate) || 0,
    payment_terms_days: Number(s.payment_terms_days) || 0,
  };
}

route('GET', '/api/auth/status', ctx => ({
  needsSetup: !get('SELECT 1 FROM users LIMIT 1'),
  user: publicUser(ctx.user),
  company: companyInfo(),
}), { auth: false });

route('POST', '/api/auth/setup', ctx => {
  if (get('SELECT 1 FROM users LIMIT 1')) throw new HttpError(409, 'Setup has already been completed');
  const { company_name, name, email, password, currency } = ctx.body;
  if (!String(company_name || '').trim()) throw new HttpError(400, 'Enter your company name');
  if (!String(name || '').trim()) throw new HttpError(400, 'Enter your name');
  if (!isEmail(email)) throw new HttpError(400, 'Enter a valid email address');
  validatePassword(password);
  const id = tx(() => {
    setSetting('company_name', String(company_name).trim().slice(0, 200));
    setSetting('company_email', String(email).trim());
    if (/^[A-Z]{3}$/.test(String(currency || ''))) setSetting('currency', currency);
    return Number(run(
      "INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, 'admin')",
      String(name).trim(), String(email).trim(), hashPassword(password),
    ).lastInsertRowid);
  });
  ctx.setCookie(sessionCookie(createSession(id)));
  const user = get('SELECT * FROM users WHERE id = ?', id);
  logActivity(user, 'completed setup', 'company', null, company_name);
  return { user: publicUser(user), company: companyInfo() };
}, { auth: false });

route('POST', '/api/auth/login', ctx => {
  const email = String(ctx.body.email || '').trim().toLowerCase();
  const key = `${email}|${ctx.req.socket.remoteAddress}`;
  checkThrottle(key);
  const user = get('SELECT * FROM users WHERE email = ? COLLATE NOCASE', email);
  if (!user || !verifyPassword(ctx.body.password, user.password_hash)) {
    recordFailure(key);
    throw new HttpError(401, 'Email or password is incorrect');
  }
  if (!user.active) throw new HttpError(403, 'This account has been deactivated');
  clearFailures(key);
  ctx.setCookie(sessionCookie(createSession(user.id)));
  return { user: publicUser(user), company: companyInfo() };
}, { auth: false });

route('POST', '/api/auth/logout', ctx => {
  const token = sessionToken(ctx.req);
  if (token) run('DELETE FROM sessions WHERE token = ?', token);
  ctx.setCookie(sessionCookie(null));
  return { ok: true };
}, { auth: false });

route('PUT', '/api/auth/profile', ctx => {
  const name = String(ctx.body.name || '').trim();
  const email = String(ctx.body.email || '').trim();
  if (!name) throw new HttpError(400, 'Enter your name');
  if (!isEmail(email)) throw new HttpError(400, 'Enter a valid email address');
  run('UPDATE users SET name = ?, email = ? WHERE id = ?', name, email, ctx.user.id);
  return { user: publicUser(get('SELECT * FROM users WHERE id = ?', ctx.user.id)) };
});

route('POST', '/api/auth/password', ctx => {
  const user = get('SELECT * FROM users WHERE id = ?', ctx.user.id);
  if (!verifyPassword(ctx.body.current_password, user.password_hash)) throw new HttpError(400, 'Your current password is incorrect');
  validatePassword(ctx.body.new_password);
  const token = sessionToken(ctx.req);
  run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(ctx.body.new_password), user.id);
  run('DELETE FROM sessions WHERE user_id = ? AND token != ?', user.id, token);
  logActivity(ctx.user, 'changed password', 'user', user.id, user.email);
  return { ok: true };
});
