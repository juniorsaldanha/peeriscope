// The session model shared by live view, recordings and imported files.
import { derive } from './derive.js';
import { sampleScore } from './quality.js';

const FORMAT = 'peeriscope';
const VERSION = 1;
const LIVE_SAMPLES = 600; // 10 minutes at 1 Hz
const MAX_EVENTS = 2000;

export const newSession = (page = {}) => ({
  format: FORMAT, version: VERSION, startedAt: Date.now(),
  page: { url: String(page.url ?? ''), title: String(page.title ?? '') },
  userAgent: globalThis.navigator?.userAgent ?? '', peers: [],
});

const text = (v, n = 100_000) => String(v ?? '').slice(0, n);

function cleanEvents(events) {
  return (Array.isArray(events) ? events : []).filter((e) => e && Number.isFinite(e.seq) && Number.isFinite(e.t))
    .map((e) => ({ seq: e.seq, t: e.t, type: text(e.type, 100), data: text(e.data) }));
}

/** Adds one message from the page. `keepAll` is true while recording. */
export function ingest(session, msg, frameId, keepAll) {
  for (const p of Array.isArray(msg.peers) ? msg.peers.slice(0, 200) : []) {
    const id = `${frameId}-${text(p.id, 60)}`;
    let peer = session.peers.find((x) => x.id === id);
    if (!peer) {
      peer = { id, url: text(msg.page?.url, 2000), createdAt: Number(p.createdAt) || Date.now(), config: p.config ?? {}, state: 'new', events: [], samples: [], lastStats: null };
      session.peers.push(peer);
    }
    peer.state = text(p.state, 30);
    peer.seenAt = Date.now();
    const lastSeq = peer.events.at(-1)?.seq ?? 0;
    peer.events.push(...cleanEvents(p.events).filter((e) => e.seq > lastSeq));
    if (Array.isArray(p.stats)) {
      const sample = derive(peer.lastStats, p.stats, msg.t);
      if (sample) peer.samples.push({ ...sample, score: sampleScore(sample) });
      peer.lastStats = p.stats;
    }
    if (!keepAll) {
      peer.samples.splice(0, peer.samples.length - LIVE_SAMPLES);
      peer.events.splice(0, peer.events.length - MAX_EVENTS);
    }
  }
}

/** Frames that navigate away or are removed never say goodbye; silence means closed. */
export function closeSilent(session, now = Date.now()) {
  for (const p of session.peers) if (now - p.seenAt > 15_000) p.state = 'closed';
}

/** Copy holding only samples since `from`. Events are kept whole: setup explains later failures. */
export function slice(session, from) {
  const copy = structuredClone(session);
  copy.startedAt = from;
  copy.peers = copy.peers
    .map((p) => ({ ...p, samples: p.samples.filter((s) => s.t >= from) }))
    .filter((p) => p.samples.length || p.events.some((e) => e.t >= from));
  return copy;
}

const IPV4 = /\b(\d{1,3}\.\d{1,3})\.\d{1,3}\.\d{1,3}\b/g;
const IPV6 = /(?<![0-9a-z:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![0-9a-z:])/gi;
/** Hides the host part of IP addresses everywhere inside a value. */
export function maskIps(value) {
  if (typeof value === 'string') return value.replace(IPV4, '$1.x.x').replace(IPV6, (m) => `${m.split(':')[0]}:x::x`);
  if (Array.isArray(value)) return value.map(maskIps);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskIps(v)]));
  return value;
}

export const masked = (session) => ({ ...session, page: maskIps(session.page), peers: maskIps(session.peers) });

/** Parses an exported file. Throws an Error with a message fit for the user. */
export function parseSession(json) {
  let s;
  try { s = JSON.parse(json); } catch { throw new Error('This file is not valid JSON.'); }
  if (s?.format !== FORMAT) throw new Error('This is not a Peeriscope recording.');
  if (s.version !== VERSION) throw new Error(`This file uses format version ${s.version}; this Peeriscope reads version ${VERSION}.`);
  if (!Array.isArray(s.peers) || !Number.isFinite(s.startedAt)) throw new Error('The recording is damaged: peers or start time are missing.');
  const okSample = (x) => x && Number.isFinite(x.t) && Array.isArray(x.streams) && x.streams.every((y) => y && typeof y === 'object');
  // Every metric is a number or null, so the UI can format without checking types again.
  const numbers = (o, keep) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, keep.includes(k) ? v : Number.isFinite(v) ? v : null]));
  const strings = ['id', 'dir', 'kind', 'codec', 'rid', 'limitedBy', 'implementation'];
  return {
    ...newSession(s.page), startedAt: s.startedAt, userAgent: text(s.userAgent, 500),
    peers: s.peers.filter((p) => p && typeof p === 'object').map((p) => ({
      id: text(p.id, 100), url: text(p.url, 2000), createdAt: Number(p.createdAt) || s.startedAt, config: p.config ?? {},
      state: text(p.state, 30), events: cleanEvents(p.events), lastStats: Array.isArray(p.lastStats) ? p.lastStats : null,
      samples: (Array.isArray(p.samples) ? p.samples : []).filter(okSample)
        .map((x) => ({ ...numbers(x, ['path', 'streams']), streams: x.streams.map((y) => numbers(y, strings)) })),
    })),
  };
}
