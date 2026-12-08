// Floating window with everything about one audio track, video track or data channel.
import { listItems, rowsOf } from '../core/items.js';
import { summarize, grade } from '../core/quality.js';
import { tagText } from '../core/identity.js';
import { createChart, clearHover } from './chart.js';
import { createTable } from './table.js';
import { el, icon } from './dom.js';
import { n } from './format.js';

// key: [label, unit, digits]. The single place that names a metric, for charts, table and figures.
const M = {
  score: ['Quality score', '', 1], kbps: ['Bitrate', 'kbps', 0], targetKbps: ['Target bitrate', 'kbps', 0], retransmittedKbps: ['Retransmitted', 'kbps', 1],
  pps: ['Packets', '/s', 0], lossPct: ['Packet loss', '%', 1], jitterMs: ['Jitter', 'ms', 1], bufferMs: ['Jitter buffer', 'ms', 0], rttMs: ['Round-trip time', 'ms', 0],
  fps: ['Frame rate', 'fps', 0], sourceFps: ['Source frame rate', 'fps', 0], width: ['Width', 'px', 0], height: ['Height', 'px', 0], qp: ['Quantizer (QP)', '', 1],
  codecMs: ['Codec time per frame', 'ms', 1], keyFrames: ['Key frames', '', 0], freezes: ['Freezes', '', 0], freezeMs: ['Frozen', 'ms', 0], droppedFrames: ['Dropped frames', '', 0],
  nackPerSec: ['NACK', '/s', 1], pliPerSec: ['PLI', '/s', 1], firPerSec: ['FIR', '/s', 1], discardedPackets: ['Discarded packets', '', 0],
  audioLevel: ['Audio level', '0 to 1', 2], concealedPct: ['Concealed audio', '%', 1], limitedBy: ['Limited by'], scalabilityMode: ['Scalability'],
  inKbps: ['Receiving', 'kbps', 1], outKbps: ['Sending', 'kbps', 1], inMessagesPerSec: ['Messages in', '/s', 1], outMessagesPerSec: ['Messages out', '/s', 1],
  messagesReceived: ['Total messages in', '', 0], messagesSent: ['Total messages out', '', 0], bytesReceived: ['Total received', 'bytes', 0], bytesSent: ['Total sent', 'bytes', 0],
  bufferedBytes: ['Waiting to send', 'bytes', 0], state: ['State'],
};
const TEXT = ['limitedBy', 'scalabilityMode', 'state'];
const LOW_IS_BAD = ['score', 'fps', 'sourceFps', 'height', 'kbps', 'audioLevel'];

// figures: shown large on top. charts: one entry per chart, with the metrics drawn in it. table: columns.
const VIEWS = {
  'video in': {
    figures: ['score', 'kbps', 'lossPct', 'fps', 'jitterMs', 'freezes'],
    charts: [['score'], ['kbps', 'retransmittedKbps'], ['lossPct'], ['fps'], ['height'], ['jitterMs', 'bufferMs'], ['freezes', 'droppedFrames'], ['nackPerSec', 'pliPerSec', 'firPerSec'], ['codecMs'], ['qp']],
    table: ['score', 'kbps', 'pps', 'lossPct', 'jitterMs', 'bufferMs', 'fps', 'width', 'height', 'freezes', 'freezeMs', 'droppedFrames', 'keyFrames', 'nackPerSec', 'pliPerSec', 'firPerSec', 'retransmittedKbps', 'codecMs', 'qp'],
  },
  'video out': {
    figures: ['score', 'kbps', 'lossPct', 'fps', 'rttMs', 'codecMs'],
    charts: [['score'], ['kbps', 'targetKbps'], ['lossPct'], ['fps', 'sourceFps'], ['height'], ['rttMs'], ['jitterMs'], ['nackPerSec', 'pliPerSec', 'firPerSec'], ['retransmittedKbps'], ['codecMs'], ['qp']],
    table: ['score', 'kbps', 'targetKbps', 'pps', 'lossPct', 'rttMs', 'jitterMs', 'fps', 'sourceFps', 'width', 'height', 'limitedBy', 'scalabilityMode', 'keyFrames', 'nackPerSec', 'pliPerSec', 'firPerSec', 'retransmittedKbps', 'codecMs', 'qp'],
  },
  'audio in': {
    figures: ['score', 'kbps', 'lossPct', 'jitterMs', 'bufferMs', 'concealedPct'],
    charts: [['score'], ['kbps'], ['lossPct'], ['jitterMs', 'bufferMs'], ['concealedPct'], ['audioLevel'], ['discardedPackets']],
    table: ['score', 'kbps', 'pps', 'lossPct', 'jitterMs', 'bufferMs', 'concealedPct', 'audioLevel', 'discardedPackets', 'retransmittedKbps'],
  },
  'audio out': {
    figures: ['score', 'kbps', 'lossPct', 'jitterMs', 'rttMs', 'audioLevel'],
    charts: [['score'], ['kbps', 'targetKbps'], ['lossPct'], ['rttMs'], ['jitterMs'], ['audioLevel']],
    table: ['score', 'kbps', 'targetKbps', 'pps', 'lossPct', 'rttMs', 'jitterMs', 'audioLevel', 'retransmittedKbps'],
  },
  data: {
    figures: ['inKbps', 'outKbps', 'messagesReceived', 'messagesSent', 'bufferedBytes'],
    charts: [['inKbps', 'outKbps'], ['inMessagesPerSec', 'outMessagesPerSec'], ['bufferedBytes'], ['messagesReceived', 'messagesSent']],
    table: ['state', 'inKbps', 'outKbps', 'inMessagesPerSec', 'outMessagesPerSec', 'messagesReceived', 'messagesSent', 'bytesReceived', 'bytesSent', 'bufferedBytes'],
  },
};
const CHART_TITLES = { 'kbps retransmittedKbps': 'Bitrate', 'kbps targetKbps': 'Bitrate', 'jitterMs bufferMs': 'Jitter and buffer', 'freezes droppedFrames': 'Freezes and dropped frames',
  'nackPerSec pliPerSec firPerSec': 'Repair requests', 'fps sourceFps': 'Frame rate', 'inKbps outKbps': 'Traffic', 'inMessagesPerSec outMessagesPerSec': 'Messages', 'messagesReceived messagesSent': 'Total messages' };

function chartOptions(keys, kind) {
  const [label, unit, digits] = M[keys[0]];
  // Blue is receiving and orange is sending everywhere; a third series only appears next to both.
  const base = kind.endsWith('out') ? ['--s2', '--s1', '--s3'] : ['--s1', '--s2', '--s3'];
  return {
    title: CHART_TITLES[keys.join(' ')] ?? label, unit, digits, max: keys[0] === 'score' ? 5 : undefined, worst: LOW_IS_BAD.includes(keys[0]) ? Math.min : Math.max,
    series: keys.map((key, i) => ({ key, label: M[key][0], color: base[i] })),
  };
}

/** @param mask hides IP addresses if the user asked for it */
export function createItemWindow(dialog, mask) {
  const $ = (name) => dialog.querySelector(`[data-part="${name}"]`);
  const views = new Map(); // kind -> { charts, table, graphs }, built on first use
  let shown = null; // { peerId, key }
  let mode = 'graphs';

  function viewFor(kind) {
    if (!views.has(kind)) {
      const charts = VIEWS[kind].charts.map((keys) => createChart(chartOptions(keys, kind)));
      const table = createTable(VIEWS[kind].table.map((key) => ({ key, label: M[key][1] ? `${M[key][0]}, ${M[key][1]}` : M[key][0], digits: M[key][2], text: TEXT.includes(key) })));
      views.set(kind, { charts, table, graphs: el('div', { className: 'charts' }, ...charts.map((c) => c.node)) });
    }
    return views.get(kind);
  }

  function render(peer, average, period, happened) {
    const item = peer && listItems(peer).find((i) => i.key === shown.key);
    if (!item) return dialog.close();
    const kind = item.type === 'data' ? 'data' : `${item.type} ${item.dir}`;
    const rows = rowsOf({ ...peer, samples: period(peer.samples) }, item);
    const { last, track, channel } = item;
    $('icon').replaceChildren(icon(item.type));
    $('icon').className = `badge ${item.dir ?? 'data'}`;
    $('name').textContent = mask(item.name);
    $('kind').textContent = item.type === 'data' ? `Data channel, ${channel?.state ?? last?.state ?? 'unknown state'}`
      : `${item.dir === 'in' ? 'Receiving' : 'Sending'} ${item.type}${last?.codec ? `, ${last.codec}` : ''}${item.active ? '' : ', ended'}`;

    $('figures').replaceChildren(...VIEWS[kind].figures.map((key) => {
      const [label, unit, digits] = M[key];
      const total = key === 'freezes' ? rows.reduce((sum, r) => sum + (r.freezes ?? 0), 0) : null;
      const value = total ?? (average && !key.startsWith('messages') ? summarize(rows.map((r) => r[key]))?.avg : key === 'score' ? rows.at(-1)?.score : last?.[key]);
      const g = key === 'score' ? grade(value) : null;
      return el('div', { className: 'figure' }, el('span', { className: 'label' }, key === 'score' ? (item.type === 'audio' ? 'Estimated MOS' : 'Video score, of 5') : label),
        el('b', {}, n(value, digits)), el('span', { className: 'label' }, ...(g ? [el('span', { className: `dot ${g.level}` }), g.label] : [total !== null ? 'in this period' : unit])));
    }));

    const facts = item.type === 'data'
      ? [['Channel ID', channel?.id ?? last?.id], ['Protocol', channel?.protocol || last?.protocol], ['Delivery', channel?.delivery], ['Tags', tagText(channel?.tags)]]
      : [['Track ID', track?.trackId ?? last?.trackId], ['mid', track?.mid || last?.mid], ['SSRC', last?.ssrc], ['Track state', track?.state], ['Label', track?.label], ['Content hint', track?.contentHint],
        ['Resolution', last?.width ? `${last.width}×${last.height}` : ''], [item.dir === 'in' ? 'Decoder' : 'Encoder', last?.implementation], ['Limited by', last?.limitedBy], ['Stream IDs', track?.streams.map((s) => s.id).join(', ')],
        ['Tags', [track?.tags, ...(track?.streams.map((s) => s.tags) ?? []), ...(track?.elements ?? [])].map(tagText).filter(Boolean).join('; ')]];
    $('facts').replaceChildren(...facts.filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => el('div', {}, el('dt', {}, k), el('dd', {}, mask(String(v))))));

    const view = viewFor(kind);
    const content = mode === 'graphs' ? view.graphs : view.table.node;
    if ($('view').firstElementChild !== content) $('view').replaceChildren(content);
    if (mode === 'graphs') view.charts.forEach((c) => c.update(rows, happened(peer)));
    else view.table.update(rows);
    dialog.querySelectorAll('[data-mode]').forEach((b) => { b.ariaPressed = String(b.dataset.mode === mode); });
  }

  let refresh = () => {};
  dialog.querySelectorAll('[data-mode]').forEach((b) => { b.onclick = () => { mode = b.dataset.mode; refresh(); }; });
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); }); // the backdrop
  dialog.addEventListener('close', () => { shown = null; clearHover(); });

  return {
    open(peerId, key) { shown = { peerId, key }; dialog.showModal(); refresh(); },
    close() { if (dialog.open) dialog.close(); },
    /** Called on every refresh. `average`: show averages, for finished recordings. `period`: cuts samples to the chosen period. `happened`: gives the marks for graphs. */
    update(peers, average, period, happened) {
      refresh = () => { if (shown) render(peers.find((p) => p.id === shown.peerId), average, period, happened); };
      refresh();
    },
  };
}
