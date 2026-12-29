// Talks to a tiny fake SMTP server to check the client speaks the protocol correctly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { sendMail } from '../server/automation/mailer.js';

function fakeSmtp() {
  const received = { commands: [], data: '' };
  const server = net.createServer(socket => {
    let inData = false;
    let buffer = '';
    socket.write('220 fake.test ESMTP ready\r\n');
    socket.on('data', chunk => {
      buffer += chunk.toString();
      let idx;
      while ((idx = buffer.indexOf('\r\n')) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            socket.write('250 2.0.0 queued\r\n');
          } else {
            received.data += `${line}\n`;
          }
          continue;
        }
        received.commands.push(line);
        if (line.startsWith('EHLO')) socket.write('250-fake.test\r\n250-AUTH PLAIN LOGIN\r\n250 OK\r\n');
        else if (line.startsWith('AUTH PLAIN')) socket.write('235 2.7.0 Authentication successful\r\n');
        else if (line.startsWith('MAIL FROM') || line.startsWith('RCPT TO')) socket.write('250 OK\r\n');
        else if (line === 'DATA') {
          inData = true;
          socket.write('354 go ahead\r\n');
        } else if (line === 'QUIT') {
          socket.end('221 bye\r\n');
        } else socket.write('500 unknown\r\n');
      }
    });
  });
  return { server, received };
}

test('sends a message with AUTH PLAIN and base64 body', async () => {
  const { server, received } = fakeSmtp();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    await sendMail(
      { host: '127.0.0.1', port: server.address().port, secure: false, user: 'me', pass: 'secret', from: 'billing@acme.test', fromName: 'Acme Ltd' },
      { to: 'a@x.test, b@x.test', subject: 'Héllo\r\nBcc: evil@x.test', text: 'Line one\n.\nLine three' },
    );
  } finally {
    server.close();
  }
  assert.deepEqual(received.commands.filter(c => c.startsWith('RCPT')), ['RCPT TO:<a@x.test>', 'RCPT TO:<b@x.test>']);
  assert.equal(received.commands.find(c => c.startsWith('AUTH')), `AUTH PLAIN ${Buffer.from('\0me\0secret').toString('base64')}`);
  assert.match(received.data, /^From: Acme Ltd <billing@acme\.test>$/m);
  assert.match(received.data, /^Subject: =\?UTF-8\?B\?/m, 'non-ASCII subject is encoded');
  assert.doesNotMatch(received.data, /^Bcc:/m, 'header injection is neutralised');
  const body = received.data.split('\n\n').slice(1).join('').replace(/\n/g, '');
  assert.equal(Buffer.from(body, 'base64').toString(), 'Line one\n.\nLine three');
});

test('reports server rejections clearly', async () => {
  const server = net.createServer(socket => {
    socket.write('220 hi\r\n');
    socket.on('data', () => socket.write('550 5.7.1 Relay denied\r\n'));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    await assert.rejects(
      sendMail({ host: '127.0.0.1', port: server.address().port, secure: false, from: 'a@b.test' }, { to: 'c@d.test', subject: 's', text: 't' }),
      /EHLO failed: 550/,
    );
  } finally {
    server.close();
  }
});
