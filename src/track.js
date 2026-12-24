// Turns one day's answers into the published file and the change history.
// Providers answer from many machines that do not always agree, so a change
// counts only when two checks in a row show it.
const key = (s) => `${s.protocol}:${s.host}:${s.port}`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function track(before, answers, today) {
  const old = new Map((before?.providers ?? []).flatMap((p) => p.servers.map((s) => [`${p.slug}|${key(s)}`, s])));
  const history = [...(before?.changes ?? [])];

  const providers = answers.map(({ slug, name, domains, guide, servers }) => ({
    slug, name, domains, guide,
    servers: servers.map(({ server, answer }) => {
      const id = `${slug}|${key(server)}`;
      const was = old.get(id);
      const base = { protocol: server.protocol, host: server.host, port: server.port, security: server.security };
      if (!answer.ok) {
        // A failed check keeps the last answer and says so. It never empties a row.
        return { ...base, features: was?.features ?? null, tls: was?.tls ?? null, certificate: was?.certificate ?? null, checked: was?.checked ?? null, last_try: { date: today, error: answer.error }, ...(was?.pending ? { pending: was.pending } : {}) };
      }
      const now = answer.features;
      const row = { ...base, features: now, tls: answer.tls, certificate: answer.certificate, checked: today };
      if (!was?.features || same(was.features, now)) return row;
      if (was.pending && same(was.pending.features, now)) {
        history.unshift({
          date: today, provider: slug, protocol: server.protocol, host: server.host,
          added: now.filter((f) => !was.features.includes(f)), removed: was.features.filter((f) => !now.includes(f)),
        });
        return row;
      }
      return { ...row, features: was.features, pending: { since: today, features: now } };
    }),
  }));

  const servers = providers.flatMap((p) => p.servers);
  return {
    version: 1,
    about: 'What mail servers announce before anyone signs in. Many servers announce more after sign-in, so a missing feature is "not announced", not "not supported".',
    license: 'https://creativecommons.org/licenses/by/4.0/',
    source: 'https://emails.help/mail-server-features',
    checked: today,
    totals: { providers: providers.length, servers: servers.length, answered: servers.filter((s) => s.checked === today).length },
    providers,
    changes: history.slice(0, 1000),
  };
}

/** The servers to ask, from the emails.help settings dataset. */
export function targets(dataset) {
  const secure = (s) => (/start/i.test(s ?? '') ? 'starttls' : 'ssl');
  return dataset.providers.filter((p) => p.client_access).map((p) => {
    const servers = [];
    const add = (protocol, s, port = s?.port, security = s?.security) => {
      if (!s?.host || !port) return;
      // Where a provider does not name the encryption, the port number does: these three start with TLS.
      const mode = security ? secure(security) : [465, 993, 995].includes(port) ? 'ssl' : 'starttls';
      servers.push({ protocol, host: s.host, port, security: mode });
    };
    add('imap', p.incoming?.imap);
    add('pop3', p.incoming?.pop3);
    add('smtp', p.outgoing?.smtp);
    return { slug: p.slug, name: p.name, domains: p.domains, guide: p.guide, servers };
  }).filter((p) => p.servers.length > 0);
}
