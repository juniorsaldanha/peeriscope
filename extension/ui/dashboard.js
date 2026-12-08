import { newSession, ingest, slice, masked, maskIps, parseSession, closeSilent } from '../core/session.js';
import { diagnose, grade, summarize } from '../core/quality.js';
import { toCsv, toOtlp, toPrometheus, targets, parseHeaders } from '../core/exporters.js';
import { createChart, clock, el } from './chart.js';

const COFFEE_URL = ''; // e.g. https://buymeacoffee.com/<name>; the button stays hidden while empty
const PUSH_MS = 10_000;

const $ = (id) => document.getElementById(id);
const tabId = Number(new URLSearchParams(location.search).get('tab'));
const live = newSession();
let viewed = null; // a finished recording or an imported file; null means live
let viewedName = '';
let recordingFrom = null;
let unsaved = false;
let selected = null;
let tabGone = false;
const current = () => viewed ?? live;
const mask = (v) => ($('mask').checked ? maskIps(v) : v);

// ---------- live data ----------

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.tab?.id !== tabId) return;
  if (msg?.type === 'hello') reply({ watching: true });
  if (msg?.type !== 'peers') return;
  reply({ watching: true });
  if (sender.frameId === 0 || !live.page.url) live.page = { url: String(msg.page?.url ?? ''), title: String(msg.page?.title ?? '') };
  try { ingest(live, msg, sender.frameId, recordingFrom !== null); } catch (err) { console.error('Ignored malformed stats', err); }
  if (!viewed) render();
});
chrome.tabs.sendMessage(tabId, { type: 'start' }).catch(() => {}); // no content script: the empty state explains
chrome.tabs.onRemoved.addListener((id) => { if (id === tabId) { tabGone = true; render(); } });
setInterval(() => { closeSilent(live); renderStatus(); }, 1000);

// ---------- rendering ----------

const n = (v, digits = 0, unit = '') => (Number.isFinite(v) ? `${v.toFixed(digits)}${unit}` : '–');
const bitrate = (kbps) => (kbps >= 1000 ? n(kbps / 1000, 2, ' Mbps') : n(kbps, 0, ' kbps'));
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
].map(createChart);
$('charts').append(...charts.map((c) => c.node));

function renderStatus() {
  const seconds = recordingFrom === null ? 0 : Math.floor((Date.now() - recordingFrom) / 1000);
  const time = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  $('status').textContent = viewed ? viewedName : tabGone ? 'The tab was closed' : 'Live';
  $('record').textContent = recordingFrom === null ? 'Record' : `Stop ${time}`;
  $('record').classList.toggle('recording', recordingFrom !== null);
  $('record').hidden = Boolean(viewed);
  $('record').disabled = tabGone && recordingFrom === null;
  $('live').hidden = !viewed;
  $('import').disabled = recordingFrom !== null;
}

function renderPeerList(peers) {
  const options = peers.map((p, i) => {
    let host = p.url;
    try { host = new URL(p.url).host; } catch { /* keep as is */ }
    return [p.id, `#${i + 1} ${host}, ${p.state}, opened ${clock(p.createdAt)}`];
  });
  // Rebuilding an open <select> closes it, so only touch it on change.
  const signature = JSON.stringify(options);
  if ($('peer').dataset.signature !== signature) {
    $('peer').replaceChildren(...options.map(([value, label]) => el('option', { value }, label)));
    $('peer').dataset.signature = signature;
  }
  $('peer').value = selected ?? '';
}

function renderTiles(peer) {
  const s = peer.samples.at(-1);
  const scores = summarize(peer.samples.map((x) => x.score));
  const score = viewed ? scores?.avg ?? null : s?.score ?? null;
  const g = grade(score);
  const tile = (label, value, note = '') => el('div', { className: 'tile' }, el('div', { className: 'label' }, label), el('div', { className: 'value' }, value), el('div', { className: 'note' }, note));
  const value = (key) => (viewed ? summarize(peer.samples.map((x) => x[key]))?.avg : s?.[key]);
  const note = viewed ? 'average' : '';
  const loss = [value('inLossPct'), value('outLossPct')].filter(Number.isFinite);
  const { local, remote } = s?.path ?? {};
  $('tiles').replaceChildren(
    el('div', { className: 'tile hero' },
      el('div', { className: 'label' }, viewed ? 'Average quality, of 5' : 'Quality now, of 5'),
      el('div', { className: 'value' }, n(score, 1)),
      el('div', {}, el('span', { className: `dot ${g.level}` }), g.label)),
    tile('Connection', peer.state),
    tile('Round-trip time', n(value('rttMs'), 0, ' ms'), note),
    tile('Packet loss', loss.length ? n(Math.max(...loss), 1, '%') : '–', viewed ? 'average, worst direction' : 'worst stream'),
    tile('Receiving', bitrate(value('inKbps')), note),
    tile('Sending', bitrate(value('outKbps')), viewed ? note : s?.availableOutKbps ? `${bitrate(s.availableOutKbps)} available` : ''),
    tile('Path', local ? ([local.type, remote?.type].includes('relay') ? 'Relayed' : 'Direct') : '–', local ? `${local.type} to ${remote?.type ?? '?'}, ${local.protocol ?? '?'}` : ''),
  );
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
    head(['Stream'], ['Codec'], ['Bitrate', 1], ['Loss', 1], ['Jitter', 1], ['Buffer', 1], ['Video'], ['NACK/s', 1], ['PLI/s', 1], ['Codec time', 1], ['Limited by'], ['Implementation']),
    ...(last?.streams ?? []).map((s) => el('tr', {},
      cell(`${s.dir === 'in' ? 'Receiving' : 'Sending'} ${s.kind}${s.rid ? ` (${s.rid})` : ''} ${s.ssrc ?? ''}`), cell(s.codec), cell(bitrate(s.kbps), true),
      cell(n(s.lossPct, 1, '%'), true), cell(n(s.jitterMs, 1, ' ms'), true), cell(n(s.bufferMs, 0, ' ms'), true),
      cell(s.width ? `${s.width}×${s.height} at ${n(s.fps)} fps` : '–'), cell(n(s.nackPerSec, 1), true), cell(n(s.pliPerSec, 1), true),
      cell(n(s.codecMs, 1, ' ms'), true), cell(s.limitedBy), cell(s.implementation))),
  );

  const side = (name, c) => el('tr', {}, cell(name), cell(c?.type), cell(mask(c?.address) || 'hidden by browser'), cell(c?.port), cell(c?.relayProtocol ? `${c.protocol}, ${c.relayProtocol} to TURN` : c?.protocol), cell(c?.networkType));
  $('path').replaceChildren(head(['Side'], ['Candidate type'], ['Address'], ['Port'], ['Protocol'], ['Network']), ...(last?.path ? [side('Local', last.path.local), side('Remote', last.path.remote)] : []));
  const servers = Array.isArray(peer.config?.iceServers) ? peer.config.iceServers.flatMap((s) => s?.urls ?? []) : [];
  $('servers').textContent = `ICE servers: ${mask(servers.join(', ')) || 'none configured'}. Transport policy: ${peer.config?.iceTransportPolicy ?? 'all'}.`;
}

function renderLogs(peer) {
  const log = $('log');
  const signature = `${peer.id} ${peer.events.at(-1)?.seq} ${$('mask').checked} ${viewedName}`;
  if (log.open && log.dataset.signature !== signature) {
    log.dataset.signature = signature;
    log.querySelector('table').replaceChildren(head(['Time'], ['Event'], ['Detail']), ...peer.events.map((e) => {
      const detail = mask(e.data);
      const [first, ...rest] = detail.split('\n');
      return el('tr', {}, cell(clock(e.t)), cell(e.type), cell(rest.length ? el('details', {}, el('summary', {}, `${first} SDP`), rest.join('\n')) : detail));
    }));
  }
  if ($('raw').open) {
    const pre = $('raw').querySelector('pre');
    if (!getSelection().containsNode(pre, true) || getSelection().isCollapsed) pre.textContent = JSON.stringify(mask(peer.lastStats), null, 2);
  }
}

function render() {
  renderStatus();
  const session = current();
  $('page').textContent = session.page.title || session.page.url;
  $('page').title = session.page.url;
  document.title = `Peeriscope${session.page.title ? `: ${session.page.title}` : ''}`;
  const { peers } = session;
  if (!peers.some((p) => p.id === selected)) selected = (peers.findLast((p) => p.state === 'connected') ?? peers.at(-1))?.id ?? null;
  renderPeerList(peers);
  const peer = peers.find((p) => p.id === selected);
  $('empty').hidden = Boolean(peer);
  $('content').hidden = !peer;
  $('export').disabled = $('report').disabled = !peer;
  if (!peer) return;
  const [first, last] = [peer.samples[0]?.t, peer.samples.at(-1)?.t];
  $('period').textContent = `${first ? `${new Date(first).toLocaleString()} to ${new Date(last).toLocaleString()}. ` : ''}${mask(session.page.url)}. ${session.userAgent}`;
  renderTiles(peer);
  renderFindings(peer);
  charts.forEach((c) => c.update(peer.samples));
  renderTables(peer);
  renderLogs(peer);
}

$('peer').onchange = (e) => { selected = e.target.value; render(); };
$('log').ontoggle = $('raw').ontoggle = () => render();
$('mask').onchange = (e) => { chrome.storage.local.set({ mask: e.target.checked }); render(); };

// ---------- record, import, export ----------

const okToDiscard = () => !unsaved || confirm('This recording has not been exported as JSON. Discard it?');
function view(session, name) { viewed = session; viewedName = name; render(); }

$('record').onclick = () => {
  if (recordingFrom === null) { recordingFrom = Date.now(); return renderStatus(); }
  const recording = slice(live, recordingFrom);
  recordingFrom = null;
  unsaved = recording.peers.length > 0;
  view(recording, unsaved ? 'Recording, not exported yet' : 'Recording is empty');
};
$('live').onclick = () => { if (okToDiscard()) { unsaved = false; view(null, ''); } };
// ponytail: recordings live in memory; stream to IndexedDB if multi-hour captures become common
addEventListener('beforeunload', (e) => { if (recordingFrom !== null || unsaved) e.preventDefault(); });

$('import').onclick = () => { if (okToDiscard()) $('file').click(); };
$('file').onchange = async (e) => {
  const [file] = e.target.files;
  e.target.value = '';
  if (!file) return;
  try {
    const session = parseSession(await file.text());
    unsaved = false;
    view(session, `File: ${file.name}`);
  } catch (err) { alert(`Could not import ${file.name}. ${err.message}`); }
};

const formats = {
  json: ['json', 'application/json', (s) => JSON.stringify(s)],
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
  if (viewed && format === 'json' && unsaved) { unsaved = false; viewedName = 'Recording, exported'; renderStatus(); }
};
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
  } catch (err) { $('pushError').textContent = err.message; }
};

// ---------- start ----------

if (COFFEE_URL) Object.assign($('coffee'), { href: COFFEE_URL, hidden: false });
const saved = await chrome.storage.local.get(['mask', 'push']);
$('mask').checked = saved.mask ?? true;
if (saved.push?.enabled) setPush(saved.push);
render();
