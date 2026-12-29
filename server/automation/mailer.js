// Email outbox plus a small dependency-free SMTP client (STARTTLS / implicit TLS, AUTH PLAIN/LOGIN).
import net from 'node:net';
import tls from 'node:tls';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { all, getSettings, run } from '../db.js';
import { stamp } from '../util.js';

let autoFlush = false;
let flushTimer = null;
let sending = null;

/** When enabled (by the running server), queued emails are delivered within about a second. */
export function setAutoFlush(enabled) {
  autoFlush = enabled;
}

export function queueEmail(to, subject, body, ruleId = null) {
  const info = run(
    "INSERT INTO outbox (to_addr, subject, body, status, rule_id, created_at) VALUES (?, ?, ?, 'queued', ?, ?)",
    to, subject || '(no subject)', body || '', ruleId, stamp(),
  );
  if (autoFlush && !flushTimer) {
    flushTimer = setTimeout(() => {
      flushTimer = null;
      processOutbox().catch(err => console.error('[mail]', err));
    }, 1000);
  }
  return Number(info.lastInsertRowid);
}

export function smtpConfig(s = getSettings()) {
  if (!s.smtp_host) return null;
  return {
    host: s.smtp_host,
    port: Number(s.smtp_port) || 587,
    secure: s.smtp_secure === '1',
    user: s.smtp_user,
    pass: s.smtp_pass,
    from: s.smtp_from || s.company_email || s.smtp_user,
    fromName: s.company_name,
  };
}

/**
 * Delivers queued emails. Without SMTP settings, messages are marked "logged" so they stay
 * readable in the outbox. Failed sends are retried up to three times.
 */
export function processOutbox({ limit = 25 } = {}) {
  if (!sending) {
    sending = deliver(limit).finally(() => {
      sending = null;
    });
  }
  return sending;
}

async function deliver(limit) {
  const result = { sent: 0, failed: 0, logged: 0 };
  const queued = all("SELECT * FROM outbox WHERE status = 'queued' ORDER BY id LIMIT ?", limit);
  if (!queued.length) return result;
  const cfg = smtpConfig();
  for (const m of queued) {
    if (!cfg || !cfg.from) {
      run("UPDATE outbox SET status = 'logged', error = ?, sent_at = ? WHERE id = ?",
        'Email delivery is not configured (Settings → Email), so this message was recorded but not sent.', stamp(), m.id);
      result.logged++;
      continue;
    }
    try {
      await sendMail(cfg, { to: m.to_addr, subject: m.subject, text: m.body });
      run("UPDATE outbox SET status = 'sent', error = NULL, sent_at = ?, attempts = attempts + 1 WHERE id = ?", stamp(), m.id);
      result.sent++;
    } catch (err) {
      const attempts = m.attempts + 1;
      run('UPDATE outbox SET status = ?, error = ?, attempts = ? WHERE id = ?', attempts >= 3 ? 'failed' : 'queued', err.message, attempts, m.id);
      result.failed++;
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// SMTP client

class SmtpConnection {
  constructor(socket) {
    this.buffer = '';
    this.waiter = null;
    this.error = null;
    this.onData = chunk => {
      this.buffer += chunk.toString('utf8');
      this.flush();
    };
    this.onError = err => this.fail(err);
    this.onClose = () => this.fail(new Error('SMTP server closed the connection'));
    this.attach(socket);
  }

  attach(socket) {
    this.socket = socket;
    socket.setTimeout(20_000, () => socket.destroy(new Error('SMTP server timed out')));
    socket.on('data', this.onData);
    socket.on('error', this.onError);
    socket.on('close', this.onClose);
  }

  detach() {
    this.socket.off('data', this.onData);
    this.socket.off('error', this.onError);
    this.socket.off('close', this.onClose);
    this.socket.setTimeout(0);
  }

  fail(err) {
    if (this.waiter) {
      const w = this.waiter;
      this.waiter = null;
      w.reject(err);
    } else {
      this.error = err;
    }
  }

  flush() {
    if (!this.waiter) return;
    const lines = this.buffer.split('\r\n');
    for (let i = 0; i < lines.length - 1; i++) {
      if (/^\d{3}(?: |$)/.test(lines[i])) {
        this.buffer = lines.slice(i + 1).join('\r\n');
        const w = this.waiter;
        this.waiter = null;
        w.resolve({ code: Number(lines[i].slice(0, 3)), text: lines.slice(0, i + 1).join('\n') });
        return;
      }
    }
  }

  read() {
    return new Promise((resolve, reject) => {
      if (this.error) return reject(this.error);
      this.waiter = { resolve, reject };
      this.flush();
    });
  }

  async command(line, expected, label = line?.split(' ')[0]) {
    if (line != null) this.socket.write(`${line}\r\n`);
    const reply = await this.read();
    const ok = Array.isArray(expected) ? expected.includes(reply.code) : reply.code === expected;
    if (!ok) throw new Error(`SMTP ${label || 'greeting'} failed: ${reply.text.replace(/\n/g, ' ')}`);
    return reply;
  }

  upgrade(host) {
    return new Promise((resolve, reject) => {
      const raw = this.socket;
      this.detach();
      const secure = tls.connect({ socket: raw, servername: host }, resolve);
      secure.once('error', reject);
      this.attach(secure);
    });
  }

  close() {
    this.detach();
    this.socket.destroy();
  }
}

function connect(cfg) {
  return new Promise((resolve, reject) => {
    const socket = cfg.secure
      ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host })
      : net.connect({ host: cfg.host, port: cfg.port });
    const conn = new SmtpConnection(socket);
    socket.once(cfg.secure ? 'secureConnect' : 'connect', () => resolve(conn));
    socket.once('error', reject);
  });
}

const headerSafe = v => String(v ?? '').replace(/[\r\n]+/g, ' ').trim();
const encodeHeader = v => {
  const s = headerSafe(v);
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`;
};

function buildMessage(cfg, recipients, msg) {
  const domain = String(cfg.from).split('@')[1] || 'localhost';
  const from = cfg.fromName ? `${encodeHeader(cfg.fromName)} <${cfg.from}>` : cfg.from;
  const body = Buffer.from(msg.text || '', 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  return [
    `From: ${from}`,
    `To: ${recipients.join(', ')}`,
    `Subject: ${encodeHeader(msg.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${randomUUID()}@${domain}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    body,
  ].join('\r\n');
}

export async function sendMail(cfg, msg) {
  const recipients = String(msg.to).split(/[,;]/).map(headerSafe).filter(Boolean);
  if (!recipients.length) throw new Error('No recipients');
  const conn = await connect(cfg);
  try {
    const name = os.hostname() || 'localhost';
    await conn.command(null, 220);
    let ehlo = await conn.command(`EHLO ${name}`, 250);
    if (!cfg.secure && /\bSTARTTLS\b/i.test(ehlo.text)) {
      await conn.command('STARTTLS', 220);
      await conn.upgrade(cfg.host);
      ehlo = await conn.command(`EHLO ${name}`, 250);
    }
    if (cfg.user) {
      if (/AUTH[ =][^\n]*\bPLAIN\b/i.test(ehlo.text)) {
        await conn.command(`AUTH PLAIN ${Buffer.from(`\0${cfg.user}\0${cfg.pass}`).toString('base64')}`, 235, 'AUTH');
      } else {
        await conn.command('AUTH LOGIN', 334, 'AUTH');
        await conn.command(Buffer.from(cfg.user).toString('base64'), 334, 'AUTH');
        await conn.command(Buffer.from(cfg.pass || '').toString('base64'), 235, 'AUTH');
      }
    }
    await conn.command(`MAIL FROM:<${headerSafe(cfg.from)}>`, 250);
    for (const r of recipients) await conn.command(`RCPT TO:<${r}>`, [250, 251]);
    await conn.command('DATA', 354);
    await conn.command(`${buildMessage(cfg, recipients, msg)}\r\n.`, 250, 'DATA');
    await conn.command('QUIT', 221).catch(() => {});
  } finally {
    conn.close();
  }
}
