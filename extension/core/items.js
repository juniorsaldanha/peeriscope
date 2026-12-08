// One item per audio or video stream and per data channel of a connection, with its history.
import { trackName } from './identity.js';
import { streamScore } from './quality.js';

const channelKey = (id, label) => `data ${id ?? ''} ${label ?? ''}`;

/** Items that ended are kept, with `active: false`. `last` is the latest stats row, or null if there never was one. */
export function listItems(peer) {
  const items = new Map();
  const { tracks, channels } = peer.identity;
  const newest = peer.samples.at(-1);
  for (const s of peer.samples) {
    for (const x of s.streams) items.set(`${x.dir} ${x.id}`, { type: x.kind, dir: x.dir, id: x.id, last: x, active: s === newest });
    for (const c of s.channels ?? []) items.set(channelKey(c.id, c.label), { type: 'data', id: c.id, label: c.label, last: c, active: s === newest });
  }
  const used = new Set();
  for (const item of items.values()) {
    if (item.type === 'data') {
      item.channel = channels.findLast((c) => c.id === item.id && c.label === (item.label ?? ''));
      item.name = item.label || '(no label)';
    } else {
      item.track = tracks.find((t) => t.dir === item.dir && t.trackId && t.trackId === item.last.trackId);
      if (item.track) used.add(item.track);
      item.name = (trackName(item.track) ?? (item.type === 'audio' ? 'Audio' : 'Video')) + (item.last.rid ? ` (${item.last.rid})` : '');
    }
  }
  for (const t of tracks) if (!used.has(t)) items.set(t.key, { type: t.kind, dir: t.dir, id: null, last: null, active: t.state !== 'removed', track: t, name: trackName(t) ?? t.kind });
  for (const c of channels) {
    const key = channelKey(c.id, c.label);
    if (!items.has(key)) items.set(key, { type: 'data', id: c.id, label: c.label, last: null, active: c.state !== 'closed', channel: c, name: c.label || '(no label)' });
  }
  return [...items].map(([key, item]) => ({ key, ...item }));
}

/** One row per sample of the connection; `missing` marks moments when the item did not exist, so charts show a gap. */
export function rowsOf(peer, item) {
  return peer.samples.map((s) => {
    const x = item.type === 'data' ? s.channels?.find((c) => c.id === item.id && c.label === item.label) : s.streams.find((y) => y.id === item.id && y.dir === item.dir);
    if (!x) return { t: s.t, missing: true };
    return { ...x, t: s.t, score: item.type === 'data' ? null : streamScore(x) };
  });
}
