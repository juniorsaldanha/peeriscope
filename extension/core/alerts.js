// Alert rules. The same check drives notifications while live and the marks on graphs, also in recordings.

const worstLoss = (s) => { const v = [s.inLossPct, s.outLossPct].filter(Number.isFinite); return v.length ? Math.max(...v) : null; };
export const RULES = {
  loss: { label: 'Packet loss above', unit: '%', value: 5, seconds: 10, read: worstLoss, bad: (v, limit) => v > limit },
  rtt: { label: 'Round-trip time above', unit: 'ms', value: 300, seconds: 10, read: (s) => s.rttMs, bad: (v, limit) => v > limit },
  score: { label: 'Quality score below', unit: 'of 5', value: 3, seconds: 10, read: (s) => s.score, bad: (v, limit) => v < limit },
  lost: { label: 'Connection lost', seconds: 3 }, // judged by state, not by samples
};

/** Stored settings: { enabled, rules: { loss: { on, value, seconds }, … } }. Missing or bad values get the defaults. */
export const cleanAlerts = (a) => ({
  enabled: a?.enabled === true,
  rules: Object.fromEntries(Object.entries(RULES).map(([key, d]) => {
    const r = a?.rules?.[key];
    const positive = (v, fallback) => (Number.isFinite(v) && v >= 0 ? v : fallback);
    return [key, { on: r?.on !== false, value: positive(r?.value, d.value), seconds: positive(r?.seconds, d.seconds) }];
  })),
});

export const alertLabel = (key, rule) => (key === 'lost' ? `Connection lost for ${rule.seconds} s` : `${RULES[key].label} ${rule.value}${RULES[key].unit === '%' ? '%' : ` ${RULES[key].unit}`} for ${rule.seconds} s`);

/** Times when a rule was broken long enough: { key, label, t, end }. `t` is when the problem began. */
export function episodes(samples, alerts) {
  if (!alerts?.enabled) return [];
  const out = [];
  for (const [key, rule] of Object.entries(alerts.rules)) {
    const { read, bad } = RULES[key];
    if (!rule.on || !read) continue;
    let from = null; let last = null;
    const close = () => {
      if (from !== null && last - from >= rule.seconds * 1000) out.push({ key, label: alertLabel(key, rule), t: from, end: last });
      from = null;
    };
    for (const s of samples) {
      const v = read(s);
      const broken = Number.isFinite(v) && bad(v, rule.value);
      if (!broken || (from !== null && s.t - last > 5000)) close();
      if (broken) { from ??= s.t; last = s.t; }
    }
    close();
  }
  return out;
}

/** Since when a connection has been down, or null while it is fine. Closing it on purpose is not a loss. */
export function lostSince(peer) {
  if (!['disconnected', 'failed'].includes(peer.state)) return null;
  const changes = peer.events.filter((e) => e.type === 'connectionstatechange');
  return changes.slice(changes.findLastIndex((e) => e.data === 'connected') + 1).find((e) => ['disconnected', 'failed'].includes(e.data))?.t ?? null;
}

/** Rules broken right now: { key, label }. */
export function activeAlerts(peer, alerts, now = Date.now()) {
  if (!alerts?.enabled || peer.state === 'closed') return [];
  const newest = peer.samples.at(-1)?.t;
  const longest = Math.max(...Object.values(alerts.rules).map((r) => r.seconds));
  const recent = newest === undefined || now - newest > 5000 ? [] : peer.samples.slice(peer.samples.findLastIndex((s) => s.t < newest - (longest + 5) * 1000) + 1);
  const found = episodes(recent, alerts).filter((e) => e.end === newest);
  const { lost } = alerts.rules;
  const since = lostSince(peer);
  if (lost.on && since !== null && now - since >= lost.seconds * 1000) found.push({ key: 'lost', label: alertLabel('lost', lost) });
  return found;
}
