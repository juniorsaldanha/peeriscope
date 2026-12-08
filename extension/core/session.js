// The session model shared by live view, recordings and imported files.
import { cleanCaptures, mergeCaptures } from './capture.js';
import { derive } from './derive.js';
import { cleanIce, updateIce } from './ice.js';
import { cleanIdentity, mergeIdentity } from './identity.js';
import { sampleScore } from './quality.js';

const FORMAT = 'peeriscope';
const VERSION = 1;
const LIVE_SAMPLES = 7200; // 2 hours at 1 Hz, held in memory
const MAX_EVENTS = 2000;

export const newSession = (page = {}) => ({
  format: FORMAT, version: VERSION, startedAt: Date.now(),
  page: { url: String(page.url ?? ''), title: String(page.title ?? '') },
  userAgent: globalThis.navigator?.userAgent ?? '', peers: [], captures: [],
  removed: new Set(), // ids the user took off the list; the page keeps reporting them
});

const text = (v, n = 100_000) => String(v ?? '').slice(0, n);

function cleanEvents(events) {
  return (Array.isArray(events) ? events : []).filter((e) => e && Number.isFinite(e.seq) && Number.isFinite(e.t))
    .map((e) => ({ seq: e.seq, t: e.t, type: text(e.type, 100), data: text(e.data) }));
}

/** Adds one message from the page. Old samples are dropped; recordings move them out with takeChunk first. */
export function ingest(session, msg, frameId) {
  if (msg.captures) session.captures = mergeCaptures(session.captures, cleanCaptures(msg.captures).map((c) => ({ ...c, id: `${frameId}-${c.id}` })));
  for (const p of Array.isArray(msg.peers) ? msg.peers.slice(0, 200) : []) {
    const id = `${frameId}-${text(p.id, 60)}`;
    let peer = session.peers.find((x) => x.id === id);
    if (!peer) {
      if (session.removed.has(id) && p.state !== 'connected') continue;
      session.removed.delete(id); // it came back to life, for example after an ICE restart
      peer = { id, url: text(msg.page?.url, 2000), createdAt: Number(p.createdAt) || Date.now(), config: p.config ?? {}, identity: cleanIdentity(), ice: cleanIce(), state: 'new', events: [], samples: [], lastStats: null };
      session.peers.push(peer);
    }
    peer.state = text(p.state, 30);
    peer.seenAt = Date.now();
    if (p.identity) {
      peer.identity = mergeIdentity(peer.identity, cleanIdentity(p.identity));
      peer.identityChanged = true;
    }
    const lastSeq = peer.events.at(-1)?.seq ?? 0;
    peer.events.push(...cleanEvents(p.events).filter((e) => e.seq > lastSeq));
    // A window that just loaded the history may see a message that is already part of it.
    if (Array.isArray(p.stats) && !(peer.statsAt >= msg.t)) {
      peer.statsAt = msg.t;
      const sample = derive(peer.lastStats, p.stats, msg.t);
      if (sample) peer.samples.push({ ...sample, score: sampleScore(sample) });
      if (updateIce(peer.ice, p.stats, Number(msg.t) || Date.now())) peer.iceChanged = true;
      peer.lastStats = p.stats;
    }
    peer.samples.splice(0, Math.max(0, peer.samples.length - LIVE_SAMPLES));
    peer.events.splice(0, Math.max(0, peer.events.length - MAX_EVENTS));
  }
}

/** Takes connections off the list for good, unless one of them connects again. */
export function forget(session, ids) {
  for (const id of ids) session.removed.add(id);
  session.peers = session.peers.filter((p) => !session.removed.has(p.id));
}

/** Frames that navigate away or are removed never say goodbye; silence means closed. */
export function closeSilent(session, now = Date.now()) {
  for (const p of session.peers) if (now - p.seenAt > 15_000) p.state = 'closed';
}

/** How long a connection has been (or was) up, drops included. Null if it never connected. */
export function connectionTime(peer, now) {
  const changes = peer.events.filter((e) => e.type === 'connectionstatechange');
  const since = changes.find((e) => e.data === 'connected')?.t
    ?? (peer.samples.length && ['connected', 'disconnected'].includes(peer.state) ? peer.createdAt : null); // long calls outgrow the event log
  if (since === null) return null;
  const ended = ['closed', 'failed'].includes(peer.state);
  const end = ended ? peer.events.findLast((e) => e.type === 'close' || e.data === 'failed')?.t ?? peer.samples.at(-1)?.t ?? since : now;
  return { since, ms: Math.max(0, end - since), drops: changes.filter((e) => e.data === 'disconnected').length };
}

/** A frame loaded a new document, so the connections of the old one are gone. Frame 0 is the whole page. */
export function closeFrame(session, frameId) {
  for (const c of session.captures) if (c.state === 'waiting' && (frameId === 0 || c.id.startsWith(`${frameId}-`))) c.state = 'abandoned';
  for (const p of session.peers) if (frameId === 0 || p.id.startsWith(`${frameId}-`)) p.state = 'closed';
}

/** Moves new samples and events out of a session, to be stored and later joined with mergeChunk. */
export function takeChunk(session, final = false) {
  return session.peers.filter((p) => final || p.samples.length || p.events.length > 1).map((p) => {
    const { identityChanged, iceChanged, ...chunk } = { ...p, lastStats: final ? p.lastStats : null };
    if (!final && !identityChanged) delete chunk.identity;
    if (!final && !iceChanged) delete chunk.ice;
    p.identityChanged = p.iceChanged = false;
    p.samples = [];
    p.events = p.events.slice(-1); // ingest() needs the last one to spot repeats; mergeChunk drops the copy
    return chunk;
  });
}

/** Splits a session into pieces small enough to send to a window, for mergeChunk. */
export function* historyChunks(session, size = 200) {
  for (const { samples, ...peer } of session.peers) {
    yield [{ ...peer, samples: samples.slice(0, size) }];
    for (let i = size; i < samples.length; i += size) yield [{ id: peer.id, events: [], samples: samples.slice(i, i + size) }];
  }
}

export function mergeChunk(session, peers) {
  for (const { samples, events, lastStats, ...rest } of peers) {
    let peer = session.peers.find((p) => p.id === rest.id);
    if (!peer) session.peers.push(peer = { identity: cleanIdentity(), ice: cleanIce(), samples: [], events: [], lastStats: null });
    Object.assign(peer, rest, { lastStats: lastStats ?? peer.lastStats });
    peer.samples.push(...samples);
    const lastSeq = peer.events.at(-1)?.seq ?? 0;
    peer.events.push(...events.filter((e) => e.seq > lastSeq));
  }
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

export const masked = (session) => ({ ...session, page: maskIps(session.page), peers: maskIps(session.peers), captures: maskIps(session.captures) });

/** Checks the contents of an exported file. Throws an Error with a message fit for the user. */
export function parseSession(s) {
  if (s?.format !== FORMAT) throw new Error('This is not a Peeriscope recording.');
  if (s.version !== VERSION) throw new Error(`This file uses format version ${s.version}; this Peeriscope reads version ${VERSION}.`);
  if (!Array.isArray(s.peers) || !Number.isFinite(s.startedAt)) throw new Error('The recording is damaged: peers or start time are missing.');
  const okSample = (x) => x && Number.isFinite(x.t) && Array.isArray(x.streams) && x.streams.every((y) => y && typeof y === 'object');
  // Every metric is a number or null, so the UI can format without checking types again.
  const numbers = (o, keep) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, keep.includes(k) ? v : Number.isFinite(v) ? v : null]));
  const strings = ['id', 'dir', 'kind', 'codec', 'rid', 'limitedBy', 'implementation', 'mid', 'trackId', 'scalabilityMode'];
  return {
    ...newSession(s.page), startedAt: s.startedAt, userAgent: text(s.userAgent, 500), captures: cleanCaptures(s.captures),
    peers: s.peers.filter((p) => p && typeof p === 'object').map((p) => ({
      id: text(p.id, 100), url: text(p.url, 2000), createdAt: Number(p.createdAt) || s.startedAt, config: p.config ?? {},
      identity: cleanIdentity(p.identity), ice: cleanIce(p.ice), state: text(p.state, 30), events: cleanEvents(p.events), lastStats: Array.isArray(p.lastStats) ? p.lastStats : null,
      samples: (Array.isArray(p.samples) ? p.samples : []).filter(okSample).map((x) => ({
        ...numbers(x, ['path', 'streams', 'channels']), streams: x.streams.map((y) => numbers(y, strings)),
        channels: (Array.isArray(x.channels) ? x.channels : []).filter(Boolean).map((y) => numbers(y, ['label', 'protocol', 'state'])),
      })),
    })),
  };
}
