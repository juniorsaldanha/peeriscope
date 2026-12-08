// Everything apps use to tell connections, tracks and channels apart. Input is untrusted page data.

const LIMIT = 500;
const text = (v) => (v === null || v === undefined ? '' : String(v).slice(0, 300));
const list = (v) => (Array.isArray(v) ? v.slice(0, LIMIT) : []);
const tags = (o) => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).slice(0, 30).map(([k, v]) => [text(k), text(v)]));

export const cleanIdentity = (i) => ({
  tags: tags(i?.tags),
  tracks: list(i?.tracks).filter(Boolean).map((t) => ({
    key: text(t.key), dir: t.dir === 'in' ? 'in' : 'out', kind: t.kind === 'audio' ? 'audio' : 'video', mid: text(t.mid), trackId: text(t.trackId),
    label: text(t.label), contentHint: text(t.contentHint), state: text(t.state),
    streams: list(t.streams).map((s) => ({ id: text(s?.id), tags: tags(s?.tags) })), tags: tags(t.tags), elements: list(t.elements).map(tags),
  })),
  channels: list(i?.channels).filter(Boolean).map((c) => ({
    key: text(c.key), id: Number.isFinite(c.id) ? c.id : null, label: text(c.label), protocol: text(c.protocol), state: text(c.state), delivery: text(c.delivery), tags: tags(c.tags),
  })),
});

/** Keeps tracks and channels that are gone: a recording must still explain them. */
export function mergeIdentity(old, next) {
  if (!old) return next;
  const join = (before, now, gone) => {
    const keys = new Set(now.map((x) => x.key));
    return [...before.filter((x) => !keys.has(x.key)).map((x) => ({ ...x, state: gone })), ...now].slice(-LIMIT);
  };
  return { tags: { ...old.tags, ...next.tags }, tracks: join(old.tracks, next.tracks, 'removed'), channels: join(old.channels, next.channels, 'closed') };
}

/** Names hidden in the SDP: session name, origin user, CNAMEs and stream ids. */
export function sdpTags(events) {
  const out = [];
  for (const [type, side] of [['setLocalDescription', 'Local'], ['setRemoteDescription', 'Remote']]) {
    const sdp = events.findLast((e) => e.type === type)?.data ?? '';
    const all = (re) => [...new Set([...sdp.matchAll(re)].map((m) => m[1].trim()))].filter((v) => v && v !== '-').slice(0, 50);
    for (const [name, re] of [['session name', /^s=(.+)$/gm], ['origin user', /^o=(\S+)/gm], ['CNAME', /^a=ssrc:\d+ cname:(.+)$/gm], ['stream id', /^a=(?:msid:|msid-semantic: ?WMS )(\S+)/gm]]) {
      const values = all(re);
      if (values.length) out.push([`${side} SDP ${name}`, values.join(', ')]);
    }
  }
  return out;
}

export const tagText = (t) => Object.entries(t ?? {}).map(([k, v]) => `${k}: ${v}`).join(', ');
const firstTag = (t) => ['displayName', 'name', 'label', 'title', 'aria-label', 'participant', 'user', 'peerId', 'id'].map((k) => t?.[k]).find(Boolean)
  ?? Object.entries(t ?? {}).find(([k]) => k !== 'element')?.[1];

export function trackName(track) {
  return track?.elements.map(firstTag).find(Boolean) ?? firstTag(track?.tags) ?? track?.streams.map((s) => firstTag(s.tags)).find(Boolean) ?? (track?.label || null);
}

/** What to call a connection, and what it carries, e.g. { name: 'alice', content: '1 audio, 1 video, 2 data' }. */
export function describePeer(peer) {
  const { tags: own, tracks, channels } = peer.identity;
  const name = firstTag(own) ?? tracks.filter((t) => t.dir === 'in').map((t) => t.elements.map(firstTag).find(Boolean)).find(Boolean) ?? channels.map((c) => c.label).find(Boolean);
  const count = (n, word) => (n ? `${n} ${word}` : null);
  const content = [count(tracks.filter((t) => t.kind === 'audio').length, 'audio'), count(tracks.filter((t) => t.kind === 'video').length, 'video'), count(channels.length, 'data')].filter(Boolean).join(', ');
  return { name: name ?? '', content };
}
