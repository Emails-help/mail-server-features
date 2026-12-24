import assert from 'node:assert/strict';
import net from 'node:net';
import { test } from 'node:test';
import { normalise, probe } from '../src/probe.js';
import { targets, track } from '../src/track.js';

/** A plain server that answers from a script: [pattern, reply]. */
const scripted = (greeting, script) => new Promise((resolve) => {
  const heard = [];
  const open = new Set();
  const server = net.createServer((s) => {
    open.add(s);
    s.on('error', () => {});
    s.write(greeting);
    s.on('data', (d) => { for (const l of d.toString().split('\r\n').filter(Boolean)) { heard.push(l); const hit = script.find(([p]) => p.test(l)); if (hit) s.write(hit[1]); } });
  });
  server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, heard, close: () => { for (const x of open) x.destroy(); server.close(); } }));
});

test('reads capability lists and never signs in', async (t) => {
  // security "none" exists only here, to read the conversation without TLS.
  const i = await scripted('* OK hi\r\n', [[/CAPABILITY/, '* CAPABILITY IMAP4rev1 idle AUTH=PLAIN\r\na2 OK\r\n']]);
  t.after(i.close);
  const r = await probe({ protocol: 'imap', host: '127.0.0.1', port: i.port, security: 'none' });
  await new Promise((done) => { setTimeout(done, 100); });
  assert.equal(r.ok, false); // no TLS session, so there is nothing to publish
  assert.deepEqual(i.heard, ['a2 CAPABILITY', 'a3 LOGOUT']);
});

test('failures are answers too', async () => {
  const s = await scripted('* BYE too busy\r\n', []);
  assert.deepEqual(await probe({ protocol: 'imap', host: '127.0.0.1', port: s.port, security: 'none' }), { ok: false, error: 'refused' });
  s.close();
  assert.equal((await probe({ protocol: 'smtp', host: '127.0.0.1', port: 1, security: 'ssl' })).error, 'ECONNREFUSED');
});

test('sign-in methods get one form in all three protocols', () => {
  assert.deepEqual(normalise('smtp', ['SIZE 100', 'AUTH LOGIN PLAIN XOAUTH2', 'AUTH LOGIN PLAIN']), ['AUTH=LOGIN', 'AUTH=PLAIN', 'AUTH=XOAUTH2', 'SIZE 100']);
  assert.deepEqual(normalise('pop3', ['SASL PLAIN', 'UIDL']), ['AUTH=PLAIN', 'UIDL']);
  assert.deepEqual(normalise('imap', ['IDLE', 'AUTH=PLAIN']), ['AUTH=PLAIN', 'IDLE']);
});

const server = { protocol: 'imap', host: 'imap.example.com', port: 993, security: 'ssl' };
const day = (features, error) => [{ slug: 'x', name: 'X', domains: ['example.com'], guide: null, servers: [{ server, answer: error ? { ok: false, error } : { ok: true, features, tls: 'TLSv1.3', certificate: { valid: true } } }] }];

test('a change counts after two checks in a row', () => {
  let f = track(null, day(['IDLE']), '2026-01-01');
  assert.deepEqual([f.providers[0].servers[0].features, f.changes], [['IDLE'], []]);
  f = track(f, day(['IDLE', 'MOVE']), '2026-01-02');
  assert.deepEqual([f.providers[0].servers[0].features, f.changes], [['IDLE'], []]);
  f = track(f, day(['IDLE', 'MOVE']), '2026-01-03');
  assert.deepEqual(f.providers[0].servers[0].features, ['IDLE', 'MOVE']);
  assert.deepEqual(f.changes, [{ date: '2026-01-03', provider: 'x', protocol: 'imap', host: 'imap.example.com', added: ['MOVE'], removed: [] }]);
});

test('one odd answer leaves no trace, and a failure keeps the last answer', () => {
  let f = track(null, day(['IDLE']), '2026-01-01');
  f = track(f, day(['MOVE']), '2026-01-02');
  f = track(f, day([], 'timeout'), '2026-01-03');
  assert.deepEqual(f.providers[0].servers[0].last_try, { date: '2026-01-03', error: 'timeout' });
  assert.deepEqual([f.providers[0].servers[0].features, f.providers[0].servers[0].checked, f.totals.answered], [['IDLE'], '2026-01-02', 0]);
  f = track(f, day(['IDLE']), '2026-01-04');
  assert.deepEqual([f.providers[0].servers[0].features, f.providers[0].servers[0].pending, f.changes], [['IDLE'], undefined, []]);
});

test('targets come from the settings dataset', () => {
  const t = targets({ providers: [
    { slug: 'a', name: 'A', domains: [], client_access: true, incoming: { imap: { host: 'i', port: 993, security: 'SSL/TLS' } }, outgoing: { smtp: { host: 's', port: 587, security: null } } },
    { slug: 'b', name: 'B', domains: [], client_access: false },
  ] });
  assert.deepEqual(t.map((p) => p.servers), [[{ protocol: 'imap', host: 'i', port: 993, security: 'ssl' }, { protocol: 'smtp', host: 's', port: 587, security: 'starttls' }]]);
});
