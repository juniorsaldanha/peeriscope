// History of ICE: every candidate and every pair that was tried. Browsers forget failed pairs, so this keeps them.

const LIMIT = 300;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v) => (typeof v === 'string' ? v.slice(0, 300) : null);

const cleanCandidate = (c) => ({
  id: str(c?.id), side: c?.side === 'remote' ? 'remote' : 'local', type: str(c?.type), address: str(c?.address), port: num(c?.port), protocol: str(c?.protocol),
  relayProtocol: str(c?.relayProtocol), url: str(c?.url), networkType: str(c?.networkType), priority: num(c?.priority), firstSeen: num(c?.firstSeen),
});
const cleanPair = (p) => ({
  id: str(p?.id), localId: str(p?.localId), remoteId: str(p?.remoteId), state: str(p?.state) ?? 'unknown', selected: p?.selected === true, wasSelected: p?.wasSelected === true,
  nominated: p?.nominated === true, gone: p?.gone === true, rttMs: num(p?.rttMs), checksSent: num(p?.checksSent), answers: num(p?.answers), checksReceived: num(p?.checksReceived),
  bytesSent: num(p?.bytesSent), bytesReceived: num(p?.bytesReceived),
  history: (Array.isArray(p?.history) ? p.history : []).filter((h) => h && Number.isFinite(h.t)).slice(-50).map((h) => ({ t: h.t, state: str(h.state) ?? '' })),
});
export const cleanIce = (ice) => ({
  candidates: (Array.isArray(ice?.candidates) ? ice.candidates : []).slice(-LIMIT).map(cleanCandidate),
  pairs: (Array.isArray(ice?.pairs) ? ice.pairs : []).slice(-LIMIT).map(cleanPair),
});

/** Adds one getStats() snapshot. Returns true when something other than counters changed. */
export function updateIce(ice, stats, t) {
  let changed = false;
  const find = (list, id) => list.find((x) => x.id === id);
  const push = (list, item) => { list.push(item); if (list.length > LIMIT) list.shift(); changed = true; return item; };

  for (const s of stats) {
    if (s?.type !== 'local-candidate' && s?.type !== 'remote-candidate') continue;
    const next = cleanCandidate({ ...s, side: s.type.split('-')[0], type: s.candidateType, address: s.address ?? s.ip, firstSeen: t });
    const known = find(ice.candidates, next.id);
    if (known) Object.assign(known, next, { firstSeen: known.firstSeen }); else push(ice.candidates, next);
  }
  const selectedIds = new Set(stats.filter((s) => s?.type === 'transport').map((s) => s.selectedCandidatePairId).filter(Boolean));
  const seen = new Set();
  for (const s of stats) {
    if (s?.type !== 'candidate-pair') continue;
    const id = str(s.id);
    seen.add(id);
    const pair = find(ice.pairs, id) ?? push(ice.pairs, cleanPair({ id, state: '' }));
    const selected = selectedIds.size ? selectedIds.has(id) : s.selected === true || (s.nominated === true && s.state === 'succeeded');
    const state = str(s.state) ?? 'unknown';
    const label = selected ? 'connected' : state;
    if (pair.history.at(-1)?.state !== label) {
      pair.history.push({ t, state: label });
      if (pair.history.length > 50) pair.history.shift();
      changed = true;
    }
    Object.assign(pair, {
      localId: str(s.localCandidateId), remoteId: str(s.remoteCandidateId), state, selected, wasSelected: pair.wasSelected || selected, nominated: s.nominated === true, gone: false,
      rttMs: num(s.currentRoundTripTime) === null ? pair.rttMs : s.currentRoundTripTime * 1000,
      checksSent: num(s.requestsSent), answers: num(s.responsesReceived), checksReceived: num(s.requestsReceived), bytesSent: num(s.bytesSent), bytesReceived: num(s.bytesReceived),
    });
  }
  for (const pair of ice.pairs) {
    if (seen.has(pair.id) || pair.gone) continue;
    Object.assign(pair, { gone: true, selected: false });
    pair.history.push({ t, state: 'dropped' });
    changed = true;
  }
  return changed;
}

/** Data moved since the connection opened, over all paths it used. key: 'bytesSent' | 'bytesReceived' */
export function totalBytes(ice, key) {
  const known = ice.pairs.map((p) => p[key]).filter(Number.isFinite);
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
}

/** One word for the user, its colour level, and the order in lists. */
export function pairStatus(p, connectionOver = false) {
  if (p.selected) return connectionOver ? { label: 'Was connected', level: '', order: 0 } : { label: 'Connected', level: 'good', order: 0 };
  if (p.wasSelected) return { label: 'Was connected', level: '', order: 1 };
  if (p.state === 'succeeded') return { label: p.gone ? 'Worked, not used' : 'Works, on standby', level: '', order: 2 };
  if (p.state === 'failed' || (p.gone && p.checksSent > 0)) return { label: 'Failed', level: 'critical', order: 5 };
  if (p.gone || connectionOver) return { label: 'Not tried', level: '', order: 6 };
  if (p.state === 'in-progress') return { label: 'Checking', level: 'warning', order: 3 };
  return { label: 'Waiting', level: '', order: 4 };
}

/** What became of a candidate, judged by the best pair it took part in. */
export function candidateStatus(ice, candidate, connectionOver) {
  const key = candidate.side === 'local' ? 'localId' : 'remoteId';
  const pairs = ice.pairs.filter((p) => p[key] === candidate.id).map((p) => pairStatus(p, connectionOver)).sort((a, b) => a.order - b.order);
  return { ...(pairs[0] ?? { label: 'Not tried', level: '', order: 6 }), tries: pairs.length };
}
