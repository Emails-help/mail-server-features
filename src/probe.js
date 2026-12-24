// Asks one mail server what it supports, without signing in: connect, read the
// greeting, ask for the capability list, say goodbye. One connection per server.
import net from 'node:net';
import tls from 'node:tls';

const NAME = 'features.emails.help';
const MAX = 65_536;

class Line {
  constructor(socket, timeout) { this.timeout = timeout; this.attach(socket); }
  attach(socket) {
    this.socket = socket; this.buffer = ''; this.waiting = null; this.error = null;
    socket.setTimeout(this.timeout);
    this.handlers = {
      data: (d) => { this.buffer += d.toString('latin1'); if (this.buffer.length > MAX) this.fail(new Error('reply too long')); this.wake(); },
      error: (e) => this.fail(e), timeout: () => this.fail(new Error('timeout')), close: () => this.fail(new Error('closed')),
    };
    for (const [e, f] of Object.entries(this.handlers)) socket.on(e, f);
  }
  detach() { for (const [e, f] of Object.entries(this.handlers)) this.socket.off(e, f); this.socket.setTimeout(0); this.socket.on('error', () => {}); return this.socket; }
  fail(e) { this.error ??= e; this.wake(); }
  wake() { const w = this.waiting; this.waiting = null; w?.(); }
  async line() {
    for (;;) {
      const i = this.buffer.indexOf('\n');
      if (i >= 0) { const l = this.buffer.slice(0, i).replace(/\r$/, ''); this.buffer = this.buffer.slice(i + 1); return l; }
      if (this.error) throw this.error;
      await new Promise((r) => { this.waiting = r; });
    }
  }
  send(t) { this.socket.write(`${t}\r\n`); }
}

function connect({ host, port, security, timeout }) {
  return new Promise((resolve, reject) => {
    const s = security === 'ssl' ? tls.connect({ host, port, servername: host, rejectUnauthorized: false }) : net.connect({ host, port });
    const timer = setTimeout(() => { s.destroy(); reject(new Error('timeout')); }, timeout);
    s.once(security === 'ssl' ? 'secureConnect' : 'connect', () => { clearTimeout(timer); s.off('error', reject); resolve(s); });
    s.once('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

function upgrade(socket, host, timeout) {
  return new Promise((resolve, reject) => {
    const s = tls.connect({ socket, servername: host, rejectUnauthorized: false });
    const timer = setTimeout(() => { s.destroy(); reject(new Error('timeout')); }, timeout);
    s.once('secureConnect', () => { clearTimeout(timer); s.off('error', reject); resolve(s); });
    s.once('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

const smtpReply = async (w) => { const out = []; for (;;) { const l = await w.line(); out.push(l.slice(4)); if (l[3] !== '-') return { code: Number(l.slice(0, 3)), lines: out }; } };
const expect = (ok, what) => { if (!ok) throw new Error(what); };

const TALK = {
  async imap(w, server, start) {
    expect(/^\* (OK|PREAUTH)/i.test(await w.line()), 'refused');
    const ask = async (tag, command, untagged) => { w.send(`${tag} ${command}`); let found = null; for (;;) { const l = await w.line(); const m = untagged?.exec(l); if (m) found = m[1]; if (l.startsWith(`${tag} `)) { expect(/^\S+ OK/i.test(l), `${command} refused`); return found; } } };
    if (server.security === 'starttls') { await ask('a1', 'STARTTLS'); await start(); }
    const list = await ask('a2', 'CAPABILITY', /^\* CAPABILITY (.*)$/i);
    expect(list, 'no capability list');
    w.send('a3 LOGOUT');
    return list.trim().split(/\s+/).map((x) => x.toUpperCase());
  },
  async smtp(w, server, start) {
    expect((await smtpReply(w)).code === 220, 'refused');
    w.send(`EHLO ${NAME}`);
    let r = await smtpReply(w);
    expect(r.code === 250, 'EHLO refused');
    if (server.security === 'starttls') { w.send('STARTTLS'); expect((await smtpReply(w)).code === 220, 'STARTTLS refused'); await start(); w.send(`EHLO ${NAME}`); r = await smtpReply(w); expect(r.code === 250, 'EHLO refused'); }
    w.send('QUIT');
    // "AUTH=LOGIN PLAIN" is an old spelling of the AUTH line.
    return r.lines.slice(1).map((l) => l.trim().toUpperCase().replace(/^AUTH=/, 'AUTH ')).filter(Boolean);
  },
  async pop3(w, server, start) {
    const ok = async () => expect((await w.line()).toUpperCase().startsWith('+OK'), 'refused');
    await ok();
    if (server.security === 'starttls') { w.send('STLS'); await ok(); await start(); }
    w.send('CAPA');
    await ok();
    const out = [];
    for (;;) { const l = await w.line(); if (l === '.') break; out.push(l.trim().toUpperCase()); }
    w.send('QUIT');
    return out;
  },
};

/** One form for lists that servers send in any order. SMTP and POP3 sign-in methods become one entry each. */
export function normalise(protocol, raw) {
  const out = new Set();
  for (const item of raw) {
    const [head, ...rest] = item.split(/\s+/);
    if ((protocol === 'smtp' && head === 'AUTH') || (protocol === 'pop3' && head === 'SASL')) for (const m of rest) out.add(`AUTH=${m}`);
    else out.add(item);
  }
  return [...out].sort();
}

/**
 * @param {{protocol: 'imap'|'smtp'|'pop3', host: string, port: number, security: 'ssl'|'starttls'}} server
 * @returns {Promise<object>} { ok: true, features, tls, certificate } or { ok: false, error }
 */
export async function probe(server, { timeout = 15_000 } = {}) {
  let wire;
  try {
    const first = await connect({ ...server, timeout });
    wire = new Line(first, timeout);
    const start = async () => { const plain = wire.detach(); wire.attach(await upgrade(plain, server.host, timeout)); };
    const raw = await TALK[server.protocol](wire, server, start);
    const s = wire.socket;
    const c = s.getPeerCertificate();
    return {
      ok: true,
      features: normalise(server.protocol, raw),
      tls: s.getProtocol(),
      certificate: { valid: s.authorized, problem: s.authorized ? null : String(s.authorizationError), issuer: c?.issuer?.O ?? c?.issuer?.CN ?? null, expires: c?.valid_to ? new Date(c.valid_to).toISOString().slice(0, 10) : null },
    };
  } catch (e) {
    return { ok: false, error: e.code ?? e.message };
  } finally {
    const s = wire?.socket;
    if (s) { s.end(); setTimeout(() => s.destroy(), 500).unref(); }
  }
}
