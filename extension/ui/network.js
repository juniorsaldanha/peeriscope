// The Network tab: connection attempts first, then the candidates behind them.
import { pairStatus, candidateStatus } from '../core/ice.js';
import { el, clock } from './dom.js';
import { n } from './format.js';

const cell = (v, className = '') => el('td', { className }, ...(Array.isArray(v) ? v : [v instanceof Node ? v : String(v ?? '–')]));
const head = (...names) => el('tr', {}, ...names.map((name) => el('th', { scope: 'col', className: name.startsWith('#') ? 'n' : '' }, name.replace('#', ''))));
const status = (s) => cell([el('span', { className: `dot ${s.level}` }), el('b', {}, s.label)]);
const bytes = (v) => (!Number.isFinite(v) ? '–' : v >= 1e6 ? `${n(v / 1e6, 1)} MB` : v >= 1e3 ? `${n(v / 1e3, 1)} kB` : `${v} B`);
const TYPES = { host: 'host, local network', srflx: 'srflx, public address from STUN', prflx: 'prflx, discovered during checks', relay: 'relay, through TURN' };

function address(c, mask) {
  if (!c) return 'unknown';
  const host = mask(c.address) || 'hidden by browser';
  return `${host.includes(':') ? `[${host}]` : host}:${c.port ?? '?'}`;
}
const endpoint = (c, mask) => cell([el('b', {}, address(c, mask)), el('br'), el('span', { className: 'label' }, `${c?.type ?? '?'}${c?.networkType && c.networkType !== 'unknown' ? `, ${c.networkType}` : ''}`)]);

export function renderNetwork($, peer, mask) {
  const { ice } = peer;
  const over = ['closed', 'failed'].includes(peer.state);
  const byId = new Map(ice.candidates.map((c) => [c.id, c]));
  const pairs = ice.pairs.map((p) => ({ p, s: pairStatus(p, over) })).sort((a, b) => a.s.order - b.s.order);
  const count = (label) => pairs.filter((x) => x.s.label === label).length;
  $('attemptsNote').textContent = pairs.length
    ? `${pairs.length} pair${pairs.length === 1 ? '' : 's'} of addresses tried or queued, ${count('Failed')} failed. Media uses one pair at a time, the connected one; the rest are alternatives.`
    : 'No attempts yet. They appear once both sides have exchanged candidates.';
  $('attempts').replaceChildren(
    head('Status', 'Local address', 'Remote address', 'Protocol', '#Round trip', '#Checks sent', '#Answered', '#Data sent', '#Data received', 'History'),
    ...pairs.map(({ p, s }) => {
      const [local, remote] = [byId.get(p.localId), byId.get(p.remoteId)];
      return el('tr', { className: p.selected && !over ? 'connected' : '' }, status(s), endpoint(local, mask), endpoint(remote, mask),
        cell(`${local?.protocol ?? '?'}${local?.relayProtocol ? `, ${local.relayProtocol} to TURN` : ''}`), cell(n(p.rttMs, 0, ' ms'), 'n'), cell(p.checksSent, 'n'), cell(p.answers, 'n'),
        cell(bytes(p.bytesSent), 'n'), cell(bytes(p.bytesReceived), 'n'), cell(p.history.map((h) => `${clock(h.t)} ${h.state}`).join('\n'), 'lines'));
    }),
  );
  for (const side of ['local', 'remote']) {
    const list = ice.candidates.filter((c) => c.side === side).map((c) => ({ c, s: candidateStatus(ice, c, over) })).sort((a, b) => a.s.order - b.s.order);
    $(`${side}Candidates`).replaceChildren(
      head('Result', 'Address', 'Type', 'Protocol', '#Pairs', '#Priority', side === 'local' ? 'Found with' : 'First seen'),
      ...list.map(({ c, s }) => el('tr', {}, status(s), cell(address(c, mask)), cell(TYPES[c.type] ?? c.type), cell(c.protocol), cell(s.tries, 'n'), cell(c.priority, 'n'),
        cell(side === 'local' ? mask(c.url) || 'own network card' : c.firstSeen ? clock(c.firstSeen) : '–'))),
    );
  }
}
