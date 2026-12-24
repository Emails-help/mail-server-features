import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { probe } from './probe.js';
import { targets, track } from './track.js';

const FILE = new URL('../data/features.json', import.meta.url);
const SNAPSHOT = new URL('../data/providers.json', import.meta.url);
const read = async (url) => { try { return JSON.parse(await readFile(url, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };

async function dataset() {
  try {
    const r = await fetch('https://emails.help/api/email-providers.json', { signal: AbortSignal.timeout(20_000) });
    const d = await r.json();
    if (r.ok && d.version === 1 && d.providers.length > 40) return d;
    throw new Error(`unexpected answer (${r.status})`);
  } catch (e) {
    process.stderr.write(`The provider list could not be loaded: ${e.message}\n`);
    return null;
  }
}

const before = await read(FILE);
const live = await dataset();
// Without the live list, ask the same servers as last time, so nobody drops out of the file.
const list = live ? targets(live) : before
  ? before.providers.map(({ slug, name, domains, guide, servers }) => ({ slug, name, domains, guide, servers: servers.map(({ protocol, host, port, security }) => ({ protocol, host, port, security })) }))
  : targets(await read(SNAPSHOT));
const jobs = list.flatMap((p) => p.servers.map((server) => ({ slug: p.slug, server })));

// Several providers share a server. Ask each one once.
const asked = new Map();
const ask = (s) => {
  const id = `${s.protocol}:${s.host}:${s.port}:${s.security}`;
  if (!asked.has(id)) asked.set(id, (async () => { const first = await probe(s); return first.ok ? first : new Promise((r) => { setTimeout(async () => r(await probe(s)), 5000); }); })());
  return asked.get(id);
};
const queue = [...jobs];
await Promise.all(Array.from({ length: 6 }, async () => { for (let j = queue.shift(); j; j = queue.shift()) j.answer = await ask(j.server); }));

const answers = list.map((p) => ({ ...p, servers: jobs.filter((j) => j.slug === p.slug).map(({ server, answer }) => ({ server, answer })) }));
const today = new Date().toISOString().slice(0, 10);
const result = track(before, answers, today);
const { answered, servers } = result.totals;

for (const j of jobs) if (!j.answer.ok) process.stdout.write(`no answer  ${j.slug}  ${j.server.protocol} ${j.server.host}:${j.server.port}  ${j.answer.error}\n`);
process.stdout.write(`${answered} of ${servers} servers answered.\n`);

// Most of them failing means the problem is on this side. Keep yesterday's file.
if (answered < servers / 2) { process.stderr.write('Too few answers. Nothing was saved.\n'); process.exit(1); }
await mkdir(new URL('../data/', import.meta.url), { recursive: true });
await writeFile(FILE, `${JSON.stringify(result, null, 1)}\n`);
