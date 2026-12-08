import { newSession, masked, maskIps, closeSilent, connectionTime, forget } from '../core/session.js';
import { describePeer, trackName, tagText, sdpTags } from '../core/identity.js';
import { diagnose, grade, summarize } from '../core/quality.js';
import { toCsv, toOtlp, toPrometheus, targets, parseHeaders } from '../core/exporters.js';
import * as recordings from '../recordings.js';
import { readFile } from '../core/internals.js';
import { totalBytes } from '../core/ice.js';
import { markers } from '../core/markers.js';
import { inRange } from '../core/range.js';
import { listItems, rowsOf } from '../core/items.js';
import { createAlerts } from './alerts.js';
import { renderCaptures } from './captures.js';
import { clearHover, createChart, downsample, setHover } from './chart.js';
import { createCompare } from './compare.js';
import { createItemWindow } from './item.js';
import { askDonation } from './donate.js';
import { follow } from './live.js';
import { createRange } from './range.js';
import { renderNetwork } from './network.js';
import { createSdpView } from './sdp.js';
import { clock, el, icon, sparkline, sync } from './dom.js';
import { n, bitrate, bytes, duration, waiting } from './format.js';

const PUSH_MS = 10_000;

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const tabId = Number(params.get('tab')) || null; // null: opened only to view a stored recording
const recordingKey = `rec:${tabId}`;
const live = newSession();
let viewed = null; // a finished recording or an imported file; null means live
let viewedName = '';
let recording = null; // { id, from } while the background worker records this tab
let selected = null;
let pinned = false; // the user picked this connection; otherwise follow the one that is connected
let tabGone = !tabId;
let reach = {}; // see follow()
const current = () => viewed ?? live;
const mask = (v) => ($('mask').checked ? maskIps(v) : v);
const range = createRange([$('range'), $('item').querySelector('[data-part=range]')], () => render());
const itemWindow = createItemWindow($('item'), mask);
const compare = createCompare($('compareWindow'), mask);
const renderSdp = createSdpView($('panel-sdp'), mask);
let alerts = () => null; // set at the end of this file, once the settings are loaded
const happened = (peer) => mask(markers(peer, alerts()));
let tab = 'graphs';

// ---------- live data ----------

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.type === 'finished' && msg.tabId === tabId && !sender.tab) {
    reply({ shown: true });
    viewRecording(msg.id);
    chrome.windows.getCurrent().then((w) => chrome.windows.update(w.id, { focused: true })).catch(() => {});
    return;
  }
});
if (tabId) {
  follow(tabId, live, () => { if (!viewed) render(); }, (r) => { reach = r ?? {}; render(); });
  chrome.tabs.get(tabId).catch(() => { tabGone = true; render(); });
}
chrome.storage.session.onChanged.addListener((changes) => {
  if (changes[recordingKey]) { recording = changes[recordingKey].newValue ?? null; renderStatus(); }
});
chrome.tabs.onRemoved.addListener((id) => { if (id === tabId) { tabGone = true; render(); } });
setInterval(() => { closeSilent(live); renderStatus(); }, 1000);

// ---------- rendering ----------

const cell = (v, numeric) => el('td', { className: numeric ? 'n' : '' }, v instanceof Node ? v : String(v ?? '–'));
const head = (...names) => el('tr', {}, ...names.map(([name, numeric]) => el('th', { className: numeric ? 'n' : '', scope: 'col' }, name)));

const IN = { label: 'Receiving', color: '--s1' };
const OUT = { label: 'Sending', color: '--s2' };
const charts = [
  { title: 'Quality score', unit: '', digits: 1, max: 5, worst: Math.min, series: [{ key: 'score', label: 'Score', color: '--s1' }] },
  { title: 'Bitrate', unit: 'kbps', series: [{ key: 'inKbps', ...IN }, { key: 'outKbps', ...OUT }] },
  { title: 'Packet loss', unit: '%', digits: 1, series: [{ key: 'inLossPct', ...IN }, { key: 'outLossPct', ...OUT }] },
  { title: 'Round-trip time', unit: 'ms', digits: 0, series: [{ key: 'rttMs', label: 'RTT', color: '--s1' }] },
  { title: 'Jitter', unit: 'ms', digits: 1, series: [{ key: 'inJitterMs', ...IN }, { key: 'outJitterMs', ...OUT }] },
  { title: 'Video frame rate', unit: 'fps', worst: Math.min, series: [{ key: 'inFps', ...IN }, { key: 'outFps', ...OUT }] },
  { title: 'Jitter buffer delay', unit: 'ms', series: [{ key: 'inBufferMs', ...IN }] },
  { title: 'Data channels', unit: 'kbps', digits: 1, series: [{ key: 'dataInKbps', ...IN }, { key: 'dataOutKbps', ...OUT }] },
  { title: 'Data channel messages', unit: '/s', digits: 1, series: [{ key: 'dataInMessages', ...IN }, { key: 'dataOutMessages', ...OUT }] },
].map((options) => ({ ...createChart(options), forData: options.series[0].key.startsWith('data') }));
$('charts').append(...charts.map((c) => c.node));

function renderStatus() {
  $('status').textContent = viewed ? viewedName : tabGone ? 'The tab was closed' : waiting(recording) || 'Live';
  $('record').textContent = recording ? `Stop ${duration(Date.now() - recording.from)}` : 'Record';
  $('record').classList.toggle('recording', Boolean(recording));
  $('record').hidden = Boolean(viewed);
  $('record').disabled = tabGone && !recording;
  $('live').hidden = !viewed || (tabGone && !live.peers.length);
}

const ended = (p) => ['closed', 'failed'].includes(p.state);
function remove(ids) {
  forget(live, ids);
  chrome.runtime.sendMessage({ type: 'remove', tabId, ids }).catch(console.error);
  render();
}
$('clean').onclick = () => { remove(live.peers.filter(ended).map((p) => p.id)); $('collapse').focus(); };
function removeOne(id) {
  const i = live.peers.findIndex((p) => p.id === id);
  remove([id]);
  ($('peers').children[Math.min(i, live.peers.length - 1)]?.firstChild ?? $('collapse')).focus(); // the bin that had it is gone
}

function renderPeerList(peers) {
  $('clean').hidden = Boolean(viewed) || !peers.some(ended);
  sync($('peers'), peers.map((p, i) => ({ ...p, key: p.id, number: i + 1 })), (p) => el('div', { className: 'peer' },
    el('button', { type: 'button', onclick: () => { selected = p.id; pinned = true; render(); } }),
    el('button', { type: 'button', className: 'bin', title: 'Remove from the list', onclick: () => removeOne(p.id) }, icon('trash'))), (row, p) => {
    const [node, bin] = row.children;
    const { name, content } = describePeer(p);
    let host = p.url;
    try { host = new URL(p.url).host; } catch { /* keep as is */ }
    const level = { connected: 'good', failed: 'critical', disconnected: 'serious', connecting: 'warning', new: 'warning' }[p.state] ?? '';
    node.ariaCurrent = String(p.id === selected);
    node.title = node.ariaLabel = `${p.number}. ${mask(name || host)}, ${p.state}`;
    bin.ariaLabel = `Remove ${node.title}`;
    bin.hidden = Boolean(viewed) || ['connecting', 'connected', 'disconnected'].includes(p.state); // in use
    node.replaceChildren(
      el('span', { className: 'mini' }, el('span', { className: `dot ${level}` }), String(p.number)),
      el('b', {}, `${p.number}. ${mask(name || host)}`),
      el('span', {}, el('span', { className: `dot ${level}` }), `${p.state}, opened ${clock(p.createdAt)}`),
      el('span', {}, content || 'no tracks yet'));
  });
}

function renderTiles(peer, whole) {
  const s = peer.samples.at(-1);
  const value = (key) => (viewed ? summarize(peer.samples.map((x) => x[key]))?.avg : s?.[key]);
  const note = viewed ? 'average' : '';
  const score = value('score') ?? null;
  const g = grade(score);
  const tile = (label, text, extra = '') => el('div', { className: 'tile' }, el('div', { className: 'label' }, label), el('div', { className: 'value' }, text), el('div', { className: 'label' }, extra));
  const loss = [value('inLossPct'), value('outLossPct')].filter(Number.isFinite);
  const time = connectionTime(whole, viewed ? whole.samples.at(-1)?.t ?? 0 : Date.now());
  $('tiles').replaceChildren(
    el('div', { className: 'tile hero', title: 'Audio: MOS estimated with a simplified E-model. Video: a score from loss, delay, frame rate and freezes. The worst active stream counts.' },
      el('div', { className: 'label' }, viewed ? 'Average quality, of 5' : 'Quality now, of 5'),
      el('div', { className: 'value' }, n(score, 1)),
      el('div', {}, el('span', { className: `dot ${g.level}` }), g.label)),
    tile('Connection', peer.state, time?.drops ? `${time.drops} drop${time.drops > 1 ? 's' : ''}` : ''),
    tile('Time connected', time ? duration(time.ms) : '–', time ? `since ${clock(time.since)}` : ''),
    tile('Round-trip time', n(value('rttMs'), 0, ' ms'), note),
    tile('Packet loss', loss.length ? n(Math.max(...loss), 1, '%') : '–', viewed ? 'average, worst direction' : 'worst stream'),
    tile('Receiving', bitrate(value('inKbps')), note),
    tile('Sending', bitrate(value('outKbps')), viewed ? note : s?.availableOutKbps ? `${bitrate(s.availableOutKbps)} available` : ''),
    tile('Data received', bytes(totalBytes(whole.ice, 'bytesReceived')), 'whole connection'),
    tile('Data sent', bytes(totalBytes(whole.ice, 'bytesSent')), 'whole connection'),
  );
}

/** The connection as a cable: this browser, any TURN relay, the other side. */
function renderCable(peer) {
  const s = peer.samples.at(-1);
  const { local, remote } = s?.path ?? {};
  const end = (name, detail) => el('div', { className: 'end' }, el('b', {}, name), el('span', {}, detail));
  const wire = (label) => el('div', { className: `wire${peer.state === 'connected' ? ' on' : ''}` }, el('span', {}, label));
  const relay = [local?.type === 'relay' && 'your side', remote?.type === 'relay' && 'their side'].filter(Boolean);
  const transport = local?.protocol?.toUpperCase() ?? '';
  $('cable').replaceChildren(
    end('This browser', local ? `${local.type} candidate` : 'no path yet'),
    ...(relay.length ? [wire(local.relayProtocol?.toUpperCase() ?? transport), end('TURN relay', `used by ${relay.join(' and ')}`)] : []),
    wire(local ? `${relay.length ? '' : 'Direct, '}${transport}` : 'Not connected'),
    end('Other side', remote ? `${remote.type} candidate` : 'unknown'),
  );
}

function renderLanes(peer) {
  const items = listItems(peer);
  const groups = { out: items.filter((i) => i.dir === 'out'), in: items.filter((i) => i.dir === 'in'), data: items.filter((i) => i.type === 'data') };
  for (const [group, list] of Object.entries(groups)) {
    $(`lanes-${group}`).hidden = !list.length;
    const box = $(`lanes-${group}`).querySelector('.lanes');
    sync(box, list, (item) => el('button', { type: 'button', onclick: () => itemWindow.open(selected, item.key) }), (node, item) => {
      const s = item.last;
      const rows = rowsOf(peer, item);
      const trend = downsample(rows, ['kbps', 'inKbps', 'outKbps'], Math.max, 120);
      const problem = s && item.active && item.type !== 'data' ? grade(rows.at(-1)?.score) : null;
      const detail = !s ? 'no data in this period' : item.type === 'data' ? `${s.messagesReceived ?? 0} in, ${s.messagesSent ?? 0} out`
        : [s.codec, s.width ? `${s.width}×${s.height}, ${n(s.fps)} fps` : null, Number.isFinite(s.lossPct) ? `${n(s.lossPct, 1)}% loss` : null].filter(Boolean).join(', ');
      node.className = `lane${item.active ? '' : ' ended'}`;
      node.replaceChildren(
        el('span', { className: `badge ${item.dir ?? 'data'}` }, icon(item.type)),
        el('span', { className: 'what' }, el('b', {}, mask(item.name)), el('span', {}, `${item.active ? '' : 'Ended. '}${detail}`)),
        sparkline(trend.map((r) => (item.type === 'data' ? (r.inKbps === null && r.outKbps === null ? null : (r.inKbps ?? 0) + (r.outKbps ?? 0)) : r.kbps)), item.type === 'data' ? '--s3' : item.dir === 'in' ? '--s1' : '--s2'),
        el('span', { className: 'rate' }, el('b', {}, s && item.active ? bitrate(item.type === 'data' ? (s.inKbps ?? 0) + (s.outKbps ?? 0) : s.kbps) : '–'),
          problem ? el('span', {}, el('span', { className: `dot ${problem.level}` }), problem.label) : el('span', {}, item.channel?.state ?? '')),
      );
    });
  }
  $('noItems').hidden = items.length > 0;
}

function renderFindings(peer) {
  const names = { critical: 'Critical', serious: 'Serious', warning: 'Warning' };
  const items = diagnose(peer).map((f) => el('li', {}, el('span', { className: `dot ${f.level}` }), el('b', {}, `${names[f.level]}: ${mask(f.title)}`), el('p', {}, mask(f.advice))));
  $('findings').replaceChildren(...(items.length ? items : [el('li', {}, el('span', { className: `dot ${peer.samples.length ? 'good' : ''}` }), peer.samples.length ? 'No problems found.' : 'Not enough data yet.')]));
}

function renderTables(peer) {
  const rows = [['Quality score', 'score', 1], ['Round-trip time, ms', 'rttMs', 0], ['Receiving, kbps', 'inKbps', 0], ['Sending, kbps', 'outKbps', 0],
    ['Loss receiving, %', 'inLossPct', 1], ['Loss sending, %', 'outLossPct', 1], ['Jitter receiving, ms', 'inJitterMs', 1], ['Jitter sending, ms', 'outJitterMs', 1],
    ['Frame rate receiving', 'inFps', 0], ['Frame rate sending', 'outFps', 0]];
  $('summary').replaceChildren(head(['Metric'], ['Min', 1], ['Average', 1], ['95th percentile', 1], ['Max', 1]), ...rows.map(([label, key, d]) => {
    const s = summarize(peer.samples.map((x) => x[key]));
    return el('tr', {}, cell(label), ...['min', 'avg', 'p95', 'max'].map((k) => cell(n(s?.[k], d), true)));
  }));

  const last = peer.samples.at(-1);
  $('streams').replaceChildren(
    head(['Stream'], ['Name'], ['Codec'], ['Bitrate', 1], ['Loss', 1], ['Jitter', 1], ['Buffer', 1], ['Video'], ['NACK/s', 1], ['PLI/s', 1], ['Codec time', 1], ['Limited by'], ['Implementation']),
    ...(last?.streams ?? []).map((s) => el('tr', {},
      cell(`${s.dir === 'in' ? 'Receiving' : 'Sending'} ${s.kind}${s.rid ? ` (${s.rid})` : ''} ${s.ssrc ?? ''}`), cell(mask(trackName(peer.identity.tracks.find((t) => t.trackId === s.trackId)))), cell(s.codec), cell(bitrate(s.kbps), true),
      cell(n(s.lossPct, 1, '%'), true), cell(n(s.jitterMs, 1, ' ms'), true), cell(n(s.bufferMs, 0, ' ms'), true),
      cell(s.width ? `${s.width}×${s.height} at ${n(s.fps)} fps` : '–'), cell(n(s.nackPerSec, 1), true), cell(n(s.pliPerSec, 1), true),
      cell(n(s.codecMs, 1, ' ms'), true), cell(s.limitedBy), cell(s.implementation))),
  );

  const { channels, tracks, tags } = peer.identity;
  // Channels that are gone have no stats in the last sample; their last known values are further back.
  const lastOf = (c) => last?.channels?.find((x) => x.id === c.id) ?? peer.samples.findLast((s) => s.channels?.some((x) => x.id === c.id && x.label === c.label))?.channels.find((x) => x.id === c.id);
  $('channelSection').hidden = !channels.length;
  $('channels').replaceChildren(
    head(['Label'], ['ID', 1], ['Protocol'], ['State'], ['Delivery'], ['Receiving', 1], ['Sending', 1], ['Messages in', 1], ['Messages out', 1], ['Waiting to send', 1], ['Tags']),
    ...channels.map((c) => {
      const s = lastOf(c);
      return el('tr', {}, cell(mask(c.label) || '(no label)'), cell(c.id, true), cell(c.protocol || '–'), cell(c.state), cell(c.delivery), cell(n(s?.inKbps, 1, ' kbps'), true), cell(n(s?.outKbps, 1, ' kbps'), true),
        cell(n(s?.messagesReceived), true), cell(n(s?.messagesSent), true), cell(n(s?.bufferedBytes, 0, ' B'), true), cell(mask(tagText(c.tags)) || '–'));
    }),
  );
  $('tracks').replaceChildren(head(['Track'], ['mid'], ['State'], ['Track ID'], ['Label'], ['Stream IDs'], ['Tags set by the app']), ...tracks.map((t) => el('tr', {},
    cell(`${t.dir === 'in' ? 'Receiving' : 'Sending'} ${t.kind}${t.contentHint ? ` (${t.contentHint})` : ''}`), cell(t.mid || '–'), cell(t.state), cell(t.trackId), cell(mask(t.label) || '–'), cell(t.streams.map((s) => s.id).join(', ') || '–'),
    cell(mask([t.tags, ...t.streams.map((s) => s.tags), ...t.elements].map(tagText).filter(Boolean).join('; ')) || '–'))));
  const found = [...Object.entries(tags).map(([k, v]) => [`Connection object: ${k}`, v]), ...sdpTags(peer.events)];
  $('tagBox').hidden = !found.length;
  $('tags').replaceChildren(head(['Found in'], ['Value']), ...found.map(([k, v]) => el('tr', {}, cell(k), cell(mask(v)))));

  renderNetwork($, peer, mask);
  const servers = Array.isArray(peer.config?.iceServers) ? peer.config.iceServers.flatMap((s) => s?.urls ?? []) : [];
  $('testServers').hidden = !servers.length;
  $('testServers').onclick = () => openTools(servers.join('\n'));
  $('servers').textContent = `${mask(servers.join(', ')) || 'None configured'}. Transport policy: ${peer.config?.iceTransportPolicy ?? 'all'}.`;
}

/** The marks of the graphs as a list, for keyboards, touch and paper. */
function renderHappened(peer, list) {
  const [first, last] = [peer.samples[0]?.t, peer.samples.at(-1)?.t];
  const items = list.filter((m) => m.t >= first && m.t <= last).slice(-100).map((m, i) => ({ ...m, key: `${peer.id} ${m.t} ${m.label} ${i}` }));
  $('happenedBox').hidden = !items.length;
  sync($('happened'), items, (m) => {
    const show = () => setHover(m.t);
    return el('li', {}, el('button', { type: 'button', onpointerenter: show, onpointerleave: clearHover, onfocus: show, onblur: clearHover, onclick: show }, el('span', {}, clock(m.t)), el('span', { className: `dot ${m.level}` }), m.detail ? `${m.label}: ${m.detail}` : m.label));
  }, () => {});
}

function renderLogs(peer) {
  const signature = `${peer.id} ${peer.events.at(-1)?.seq} ${$('mask').checked} ${viewedName}`;
  if (tab === 'log' && $('log').dataset.signature !== signature) {
    $('log').dataset.signature = signature;
    $('log').replaceChildren(head(['Time'], ['Event'], ['Detail']), ...peer.events.map((e) => {
      const detail = mask(e.data);
      const [first, ...rest] = detail.split('\n');
      return el('tr', {}, cell(clock(e.t)), cell(e.type), cell(rest.length ? el('details', {}, el('summary', {}, `${first} SDP`), rest.join('\n')) : detail));
    }));
  }
  // Leave the text alone while the user is selecting it.
  if (tab === 'raw' && (getSelection().isCollapsed || !getSelection().containsNode($('raw'), true))) $('raw').textContent = JSON.stringify(mask(peer.lastStats), null, 2);
}

function render() {
  renderStatus();
  const session = current();
  $('page').textContent = session.page.title || session.page.url;
  $('page').title = session.page.url;
  document.title = `Peeriscope${session.page.title ? `: ${session.page.title}` : ''}`;
  const { peers } = session;
  const shown = peers.find((p) => p.id === selected);
  if (!shown) pinned = false;
  if (!shown || (!pinned && shown.state !== 'connected')) selected = (peers.findLast((p) => p.state === 'connected') ?? shown ?? peers.at(-1))?.id ?? null;
  renderPeerList(peers);
  renderCaptures($('captures'), session.captures, mask);
  const whole = peers.find((p) => p.id === selected);
  const peer = whole && { ...whole, samples: inRange(whole.samples, range.get()) }; // everything below shows the chosen period
  $('empty').hidden = Boolean(peer);
  const [title, text] = viewed ? ['No WebRTC connection in here', '']
    : reach.error ? ['Peeriscope cannot see this page', 'Reload the page with the call. This is needed when Peeriscope was installed or updated while the page was open.']
      : reach.late ? ['Reload the page to see its connections', 'Peeriscope was added after this page was opened. It sees new connections, but not those that already exist.']
        : ['Waiting for a WebRTC connection', 'Start or join a call in the tab you opened Peeriscope from.'];
  $('empty').querySelector('h2').textContent = title;
  $('empty').querySelector('p').textContent = text;
  $('reload').hidden = viewed || tabGone || !(reach.error || reach.late);
  $('content').hidden = !peer;
  $('export').disabled = !peer && !session.captures.length;
  $('report').disabled = $('compare').disabled = !peer;
  if (!peer) return;
  range.describe(whole.samples, peer.samples);
  const [first, last] = [peer.samples[0]?.t, peer.samples.at(-1)?.t];
  $('period').textContent = `Connection: ${mask(Object.values(describePeer(peer)).filter(Boolean).join(', ')) || peer.id}. ${first ? `${new Date(first).toLocaleString()} to ${new Date(last).toLocaleString()}. ` : ''}${mask(session.page.url)}. ${session.userAgent}`;
  renderTiles(peer, whole);
  renderCable(peer);
  renderLanes(peer);
  itemWindow.update(peers, Boolean(viewed), (samples) => inRange(samples, range.get()), happened);
  renderFindings(peer);
  const marks = happened(whole);
  renderHappened(peer, marks);
  for (const c of charts) {
    c.node.hidden = c.forData && !peer.samples.some((s) => s.channels?.length);
    if (!c.node.hidden) c.update(peer.samples, marks);
  }
  renderTables(peer);
  renderLogs(peer);
  if (tab === 'sdp') renderSdp(whole);
}

const tabs = [...document.querySelectorAll('[role=tab]')];
function showTab(name) {
  tab = name;
  for (const t of tabs) {
    const on = t.dataset.tab === name;
    t.ariaSelected = String(on);
    t.tabIndex = on ? 0 : -1;
    $(`panel-${t.dataset.tab}`).classList.toggle('off', !on);
  }
  render();
}
tabs.forEach((t, i) => {
  t.onclick = () => showTab(t.dataset.tab);
  t.onkeydown = (e) => {
    const next = tabs.at((i + ({ ArrowLeft: -1, ArrowRight: 1 }[e.key] ?? NaN)) % tabs.length);
    if (!e.key.startsWith('Arrow') || !next || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    next.focus();
    showTab(next.dataset.tab);
  };
});
function collapse(on) {
  document.querySelector('.layout').classList.toggle('collapsed', on);
  $('collapse').ariaExpanded = String(!on);
  $('collapse').title = $('collapse').ariaLabel = on ? 'Expand the connection list' : 'Collapse the connection list';
}
$('collapse').onclick = () => {
  const on = $('collapse').ariaExpanded === 'true';
  collapse(on);
  chrome.storage.local.set({ collapsed: on });
};
$('mask').onchange = (e) => { chrome.storage.local.set({ mask: e.target.checked }); render(); };

// ---------- record, import, export ----------

function view(session, name) {
  itemWindow.close();
  range.reset(!session);
  viewed = session;
  viewedName = name;
  render();
}

const endings = { connection: 'stopped when the connection ended', tab: 'stopped when the tab was closed', storage: 'stopped because the disk is full' };
async function viewRecording(id) {
  const found = await recordings.load(id);
  if (!found) return alert('This recording was deleted.');
  const { startedAt, reason } = found.header;
  view(found.session, `Recording of ${clock(startedAt)}${endings[reason] ? `, ${endings[reason]}` : ''}`);
}
$('record').onclick = async () => {
  const result = await chrome.runtime.sendMessage({ type: recording ? 'stop' : 'record', tabId });
  if (result?.error) alert(result.error); else askDonation();
};
$('reload').onclick = () => chrome.tabs.reload(tabId);
$('live').onclick = () => view(null, '');

$('import').onclick = () => $('file').click();
$('file').onchange = async (e) => {
  const [file] = e.target.files;
  e.target.value = '';
  if (!file) return;
  try {
    view(await readFile(file), `File: ${file.name}`);
    askDonation();
  } catch (err) { alert(`Could not import ${file.name}. ${err.message}`); }
};

const formats = {
  json: ['json', 'application/json', ({ removed, ...s }) => JSON.stringify(s)],
  csv: ['csv', 'text/csv', toCsv],
  prom: ['om.txt', 'text/plain', (s) => toPrometheus(s, { timestamps: true })],
  otlp: ['otlp.json', 'application/json', (s) => JSON.stringify(toOtlp(s))],
};
$('export').onchange = (e) => {
  const format = e.target.value;
  e.target.value = '';
  if (!formats[format]) return;
  const [extension, type, convert] = formats[format];
  const session = $('mask').checked ? masked(current()) : current();
  const url = URL.createObjectURL(new Blob([convert(session)], { type }));
  const stamp = new Date(session.startedAt).toISOString().slice(0, 19).replace(/[:T]/g, '-');
  el('a', { href: url, download: `peeriscope-${stamp}.${extension}` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  askDonation();
};
const openTools = (servers) => chrome.tabs.create({ url: `${chrome.runtime.getURL('ui/tools.html')}${servers ? `?${new URLSearchParams({ servers })}` : ''}` });
$('compare').onclick = () => compare(current(), current().peers.find((p) => p.id === selected));
$('tools').onclick = () => openTools();
$('report').onclick = () => print(); // the print stylesheet is the report; "Save as PDF" is built into the browser

// ---------- push ----------

const form = $('pushDialog').querySelector('form');
let push = null; // { target, url, headers }
let pushTimer = null;

async function pushNow() {
  if (!push || !live.peers.some((p) => p.state !== 'closed' && p.samples.length)) return;
  try {
    const [url, init] = targets[push.target].request(push.url, live);
    const res = await fetch(url, { ...init, headers: { ...init.headers, ...parseHeaders(push.headers) }, credentials: 'omit', signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 120)}`);
    $('pushStatus').textContent = `Metrics pushed at ${clock(Date.now())}`;
  } catch (err) { $('pushStatus').textContent = `Push failed: ${err.message}`; }
}
function cleanupPush() {
  const request = push && targets[push.target].cleanup?.(push.url, live);
  if (request) fetch(request[0], { ...request[1], headers: parseHeaders(push.headers), credentials: 'omit' }).catch(() => {});
}
function setPush(next) {
  cleanupPush();
  clearInterval(pushTimer);
  push = next && targets[next.target] ? next : null;
  $('pushStatus').textContent = push ? `Pushing to ${new URL(push.url).host}` : '';
  if (push) { pushTimer = setInterval(pushNow, PUSH_MS); pushNow(); }
}
addEventListener('pagehide', cleanupPush);

form.elements.target.append(...Object.entries(targets).map(([value, t]) => el('option', { value }, t.label)));
const showHint = () => {
  const t = targets[form.elements.target.value];
  $('pushHint').textContent = t.hint;
  form.elements.url.placeholder = t.placeholder;
};
form.elements.target.onchange = showHint;
$('push').onclick = async () => {
  const { push: saved } = await chrome.storage.local.get('push');
  if (saved) for (const k of ['target', 'url', 'headers']) form.elements[k].value = saved[k];
  $('pushStop').hidden = !push;
  $('pushError').textContent = '';
  showHint();
  $('pushDialog').showModal();
};
$('pushStop').onclick = async () => {
  if (push) await chrome.storage.local.set({ push: { ...push, enabled: false } });
  setPush(null);
  $('pushDialog').close();
};
form.onsubmit = async (e) => {
  if (e.submitter?.value !== 'save') return;
  e.preventDefault();
  const next = { target: form.elements.target.value, url: form.elements.url.value.trim(), headers: form.elements.headers.value };
  try {
    const { protocol, hostname } = new URL(next.url);
    if (!/^https?:$/.test(protocol)) throw new Error('The URL must start with http:// or https://.');
    parseHeaders(next.headers);
    // Must be the first await: the browser only shows the prompt right after a click.
    if (!await chrome.permissions.request({ origins: [`${protocol}//${hostname}/*`] })) throw new Error('Peeriscope needs access to that host to send metrics.');
    await chrome.storage.local.set({ push: { ...next, enabled: true } });
    setPush(next);
    $('pushDialog').close();
    askDonation();
  } catch (err) { $('pushError').textContent = err.message; }
};

// ---------- start ----------

const saved = await chrome.storage.local.get(['mask', 'push', 'collapsed']);
collapse(saved.collapsed === true);
$('mask').checked = saved.mask ?? true;
if (saved.push?.enabled) setPush(saved.push);
alerts = await createAlerts($('alertsDialog'), $('alerts'), () => render());
recording = (await chrome.storage.session.get(recordingKey))[recordingKey] ?? null;
render();
if (params.get('recording')) viewRecording(params.get('recording'));
