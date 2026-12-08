// Opens files: Peeriscope recordings and dumps from chrome://webrtc-internals, which are replayed like a live call.
import { cleanCaptures } from './capture.js';
import { ingest, newSession, parseSession } from './session.js';

const json = (v) => { try { return JSON.parse(v); } catch { return v; } };
const address = (url) => { try { const u = new URL(url); return u.origin + u.pathname; } catch { return ''; } }; // like live capture: no query or hash
const cleanSdp = (sdp) => String(sdp ?? '').replace(/^(a=ice-pwd:|a=crypto:).*$/gm, '$1[removed]');
const list = (v) => (Array.isArray(v) ? v : []);

/** Series of values per attribute become one getStats()-like list per poll. */
function* snapshots(stats) {
  const reports = new Map();
  for (const [name, series] of Object.entries(stats ?? {})) {
    const cut = name.lastIndexOf('-');
    const values = typeof series?.values === 'string' ? json(series.values) : series?.values;
    if (cut < 1 || name.endsWith(']') || !Array.isArray(values)) continue; // [brackets] are values Chrome computed itself
    const id = name.slice(0, cut);
    if (!reports.has(id)) reports.set(id, { id, type: series.statsType, attributes: [] });
    reports.get(id).attributes.push({ key: name.slice(cut + 1), values, from: Date.parse(series.startTime) });
  }
  const clocks = [...reports.values()].filter((r) => r.type !== 'certificate')
    .map((r) => ({ own: r.type === 'peer-connection', ticks: r.attributes.find((a) => a.key === 'timestamp')?.values ?? [] }));
  const ticks = (clocks.find((c) => c.own && c.ticks.length) ?? clocks.sort((a, b) => b.ticks.length - a.ticks.length)[0])?.ticks ?? [];
  // A series starts at the first poll after its start time. Reports from the other side carry an older time than the poll that found them.
  for (const r of reports.values()) for (const a of r.attributes) a.offset = Number.isFinite(a.from) ? ticks.findIndex((t) => t >= a.from) : 0;
  for (let i = 0; i < ticks.length; i++) {
    const found = [];
    for (const r of reports.values()) {
      const at = r.attributes.filter((a) => a.offset >= 0 && i >= a.offset && i - a.offset < a.values.length);
      if (r.type !== 'certificate' && at.length) found.push({ ...Object.fromEntries(at.map((a) => [a.key, a.values[i - a.offset]])), id: r.id, type: r.type });
    }
    yield [ticks[i], found];
  }
}

/** Chrome's log entries under the names Peeriscope uses. */
function events(log) {
  const out = []; const pending = {};
  const add = (t, type, data) => out.push({ seq: out.length + 1, t, type, data: String(data ?? '') });
  const description = (v) => {
    const d = json(v);
    const [, type, sdp] = typeof d === 'string' ? d.match(/^type: (\w+), sdp: ([\s\S]*)$/) ?? [] : [null, d?.type, d?.sdp];
    return sdp ? `${type}\n${cleanSdp(sdp)}` : '';
  };
  for (const e of list(log)) {
    const t = Number(e?.timestamp) || Date.parse(e?.time) || out.at(-1)?.t;
    if (!t || typeof e.type !== 'string') continue;
    const value = json(e.value);
    const set = e.type.match(/^(set(?:Local|Remote)Description)(OnSuccess|OnFailure)?$/);
    if (set) {
      // The text is in the call or, if the browser wrote it, in the result.
      if (!set[2]) pending[set[1]] = e.value;
      else if (set[2] === 'OnFailure') add(t, `${set[1]} failed`, value);
      else add(t, set[1], description(e.value) || description(pending[set[1]]));
    } else if (/candidateerror$/.test(e.type)) {
      add(t, 'icecandidateerror', typeof value === 'object' ? `${value?.error_code ?? value?.errorCode ?? ''} ${value?.error_text ?? value?.errorText ?? ''} (${value?.url ?? ''})` : value);
    } else if (/icecandidate$/i.test(e.type)) {
      add(t, e.type.replace(/^on/, ''), (typeof value === 'object' ? value?.candidate : value) || 'end of candidates');
    } else if (/^on.*statechange$/.test(e.type)) add(t, e.type.slice(2), value);
    else if (/^create(Offer|Answer)/.test(e.type)) { if (e.type.endsWith('OnFailure')) add(t, `${e.type.slice(0, -9)} failed`, value); }
    else add(t, e.type, typeof value === 'object' ? value?.label ?? JSON.stringify(value) : value);
  }
  return out;
}

function identity(stats) {
  const tracks = new Map(); const channels = new Map();
  for (const s of stats.flat()) {
    if (s.type === 'data-channel') channels.set(s.id, { key: s.id, id: s.dataChannelIdentifier, label: s.label, protocol: s.protocol, state: s.state });
    if (s.type !== 'inbound-rtp' && s.type !== 'outbound-rtp') continue;
    const dir = s.type === 'inbound-rtp' ? 'in' : 'out';
    const trackId = s.trackIdentifier ?? stats.flat().find((m) => m.id === s.mediaSourceId)?.trackIdentifier;
    if (trackId) tracks.set(`${dir} ${trackId}`, { key: `${dir} ${trackId}`, dir, kind: s.kind, mid: s.mid, trackId });
  }
  return { tracks: [...tracks.values()], channels: [...channels.values()] };
}

function captures(log) {
  const out = new Map();
  for (const e of list(log)) {
    const id = `${e?.pid}-${e?.rid}-${e?.request_id}`;
    const t = Number(e?.timestamp);
    const known = out.get(id);
    if (!known) {
      const [audio, video] = ['audio', 'video'].map((k) => (e?.[k] === undefined ? undefined : json(e[k]) || true));
      const screen = e?.request_type === 'getDisplayMedia';
      const what = screen ? 'screen' : [video && 'camera', audio && 'microphone'].filter(Boolean).join(' and ');
      out.set(id, { id, t, what, constraints: JSON.stringify({ audio, video }, (k, v) => (/^(device|group)Id$/.test(k) ? '[set]' : v)), state: 'waiting', tracks: [] });
    } else if (e.error) Object.assign(known, { state: 'failed', ms: t - known.t, error: e.error, message: e.error_message });
    else Object.assign(known, { state: 'ok', ms: t - known.t, tracks: ['audio', 'video'].map((kind) => [kind, json(e[`${kind}_track_info`])]).filter(([, i]) => i).map(([kind, i]) => ({ kind, label: i.label })) });
  }
  return cleanCaptures([...out.values()]);
}

export function fromInternals(dump) {
  const session = newSession();
  session.userAgent = String(dump.UserAgent ?? '').slice(0, 500);
  for (const [id, pc] of Object.entries(dump.PeerConnections)) {
    if (!pc || typeof pc !== 'object') continue;
    const polls = [...snapshots(pc.stats)];
    const log = events(pc.updateLog);
    const url = address(pc.url);
    const config = json(pc.rtcConfiguration);
    const state = log.findLast((e) => e.type === 'connectionstatechange')?.data ?? 'new';
    const createdAt = log[0]?.t ?? polls[0]?.[0] ?? session.startedAt;
    const peer = { id, createdAt, state, events: log, identity: identity([polls[0]?.[1] ?? [], polls.at(-1)?.[1] ?? []]),
      config: { iceServers: list(config?.iceServers).map((s) => ({ urls: [s?.urls ?? []].flat().map(String) })), iceTransportPolicy: config?.iceTransportPolicy } };
    ingest(session, { t: createdAt, page: { url }, peers: [peer] }, 0);
    for (const [t, stats] of polls) ingest(session, { t, peers: [{ id, state, stats }] }, 0);
    session.page.url ||= url;
  }
  session.captures = captures(dump.getUserMedia);
  if (!session.peers.length && !session.captures.length) throw new Error('This dump has no connections in it. Open chrome://webrtc-internals before the call starts.');
  session.startedAt = Math.min(...session.peers.map((p) => p.createdAt), ...session.captures.map((c) => c.t));
  return session;
}

/** @param {Blob} file. Throws an Error with a message fit for the user. */
export async function readFile(file) {
  const start = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  const zipped = start[0] === 0x1f && start[1] === 0x8b;
  let text;
  try { text = await (zipped ? new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))) : file).text(); } catch { throw new Error('The compressed file is damaged.'); }
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('This file is not valid JSON.'); }
  return data?.PeerConnections && typeof data.PeerConnections === 'object' ? fromInternals(data) : parseSession(data);
}
