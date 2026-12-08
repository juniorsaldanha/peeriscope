// Moments worth a mark on every graph: state changes, renegotiation, mute, codec and path changes, alerts.
import { episodes } from './alerts.js';
import { descriptions, ufrag } from './sdp.js';

const STATES = { connected: ['Connected', 'good'], disconnected: ['Disconnected', 'serious'], failed: ['Connection failed', 'critical'] };
const pathText = (p) => [p.local, p.remote].map((c) => (c ? `${c.type} ${c.address ?? ''}${c.port ? ` port ${c.port}` : ''}` : 'unknown')).join(' to ') + (p.local?.protocol ? `, ${p.local.protocol}` : '');

/** @returns {{t:number, label:string, level:string, detail:string}[]} in time order. Graphs show the label, the list also the detail. */
export function markers(peer, alerts) {
  const out = [];
  const add = (t, label, level = '', detail = '') => out.push({ t, label, level, detail });

  for (const e of peer.events) {
    if (e.type === 'connectionstatechange' && STATES[e.data]) add(e.t, ...STATES[e.data]);
    if (e.type === 'close') add(e.t, 'Closed by the page');
    if (e.type === 'track state') add(e.t, e.data);
    if (e.type.endsWith(' failed')) add(e.t, e.type, 'serious', e.data);
  }

  const frags = {}; let rounds = 0; let restartAt = -Infinity;
  for (const d of descriptions(peer.events)) {
    const frag = ufrag(d.sdp);
    if (frags[d.side] && frag && frag !== frags[d.side]) {
      if (d.t - restartAt > 5000) add(d.t, 'ICE restart', 'warning'); // both sides change theirs; one mark is enough
      restartAt = d.t;
    }
    frags[d.side] = frag ?? frags[d.side];
    if (d.type === 'answer' && ++rounds > 1 && d.t - restartAt > 5000) add(d.t, 'Renegotiated');
  }

  const codecs = new Map(); let path = null;
  for (const s of peer.samples) {
    for (const x of s.streams) {
      const key = `${x.dir} ${x.id}`;
      if (x.codec && codecs.has(key) && codecs.get(key) !== x.codec) add(s.t, `${x.dir === 'in' ? 'Receiving' : 'Sending'} ${x.kind}: codec ${codecs.get(key)} to ${x.codec}`);
      if (x.codec) codecs.set(key, x.codec);
    }
    if (s.path?.local) {
      const text = pathText(s.path);
      if (path && path !== text) add(s.t, 'Network path changed', 'warning', `now ${text}`);
      path = text;
    }
  }
  for (const e of episodes(peer.samples, alerts)) add(e.t, `Alert: ${e.label}`, 'serious');
  return out.sort((a, b) => a.t - b.t);
}
