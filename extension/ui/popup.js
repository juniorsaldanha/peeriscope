import { newSession, closeSilent, maskIps } from '../core/session.js';
import { explainCapture } from '../core/capture.js';
import { diagnose, grade } from '../core/quality.js';
import * as recordings from '../recordings.js';
import { el } from './dom.js';
import { askDonation } from './donate.js';
import { follow } from './live.js';
import { n, bitrate, duration, waiting } from './format.js';

const $ = (id) => document.getElementById(id);
const session = newSession();
const host = (url) => { try { return new URL(url).host; } catch { return ''; } };
// "?tab=" lets tests open this page outside the toolbar.
const query = new URLSearchParams(location.search);
const pinned = query.has('pinned'); // in the side panel, which stays open while the user works on the page
const tabId = Number(query.get('tab')) || (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id;
const key = `rec:${tabId}`;
let recording = (await chrome.storage.session.get(key))[key] ?? null;
let reachable = false;
let late = false; // the page was open before Peeriscope was there

function render() {
  closeSilent(session);
  if (session.page.url) $('site').textContent = host(session.page.url);
  const connected = session.peers.filter((p) => p.state === 'connected');
  const open = session.peers.filter((p) => p.state !== 'closed');
  $('connections').textContent = !reachable ? 'No data from this page. If it is a website, reload it.'
    : !session.peers.length ? late ? 'Reload the page to see connections that are already open' : 'No WebRTC connection yet'
      : `${connected.length} connected of ${open.length} open WebRTC connection${open.length === 1 ? '' : 's'}`;
  // The worst connection is the one worth knowing about.
  const score = (p) => p.samples.at(-1)?.score ?? Infinity;
  const peer = [...connected].sort((a, b) => score(a) - score(b))[0] ?? open.at(-1);
  $('now').hidden = !peer;
  if (peer) {
    const s = peer.samples.at(-1);
    const g = grade(s?.score);
    $('score').textContent = n(s?.score, 1);
    $('grade').replaceChildren(el('span', { className: `dot ${g.level}` }), `${g.label}${connected.length > 1 ? ', worst connection' : ''}`);
    const loss = [s?.inLossPct, s?.outLossPct].filter(Number.isFinite);
    const { local, remote } = s?.path ?? {};
    const values = [['Round-trip time', n(s?.rttMs, 0, ' ms')], ['Packet loss', loss.length ? n(Math.max(...loss), 1, '%') : '–'],
      ['Receiving', bitrate(s?.inKbps)], ['Sending', bitrate(s?.outKbps)],
      ['Path', local ? `${[local.type, remote?.type].includes('relay') ? 'Relayed' : 'Direct'}, ${local.protocol ?? '?'}` : '–'], ['State', peer.state]];
    $('values').replaceChildren(...values.map(([k, v]) => el('div', {}, el('dt', {}, k), el('dd', {}, v))));
    const [worst] = diagnose(peer);
    $('finding').replaceChildren(...(worst ? [el('span', { className: `dot ${worst.level}` }), maskIps(worst.title)] : ['No problems found so far.']));
  }
  const asked = session.captures.at(-1);
  $('capture').textContent = asked?.state === 'failed' ? `The last request for ${asked.what} failed. ${explainCapture(asked).title}.` : '';
  $('record').textContent = recording ? `Stop ${duration(Date.now() - recording.from)}` : 'Record';
  $('record').classList.toggle('recording', Boolean(recording));
  $('record').disabled = !reachable && !recording;
  $('hint').hidden = !recording;
  $('waiting').textContent = waiting(recording);
}

chrome.storage.session.onChanged.addListener((changes) => {
  if (changes[key]) { recording = changes[key].newValue ?? null; render(); }
});

const send = async (msg) => {
  const result = await chrome.runtime.sendMessage({ tabId, ...msg });
  $('error').textContent = result?.error ?? '';
  return result;
};
$('record').onclick = async () => { if (!(await send({ type: recording ? 'stop' : 'record' }))?.error) askDonation(); };
const done = () => { if (!pinned) close(); };
$('open').onclick = async () => { if (!(await send({ type: 'open' }))?.error) done(); };

// Both browsers want these calls right in the click, so nothing is awaited before them.
document.body.classList.toggle('pinned', pinned);
$('pin').ariaPressed = String(pinned);
$('pin').title = $('pin').ariaLabel = pinned ? 'Close the side panel' : 'Keep open beside the page';
$('pin').onclick = () => {
  const panel = `ui/popup.html?${new URLSearchParams({ tab: tabId, pinned: '' })}`;
  const firefox = chrome.sidebarAction;
  const calls = pinned
    ? [firefox ? firefox.close() : chrome.sidePanel.setOptions({ tabId, enabled: false })]
    : firefox ? [firefox.setPanel({ tabId, panel: `/${panel}` }), firefox.open()]
      : [chrome.sidePanel.setOptions({ tabId, path: panel, enabled: true }), chrome.sidePanel.open({ tabId })];
  Promise.all(calls).then(() => { if (!pinned) close(); }, (err) => { $('error').textContent = `Could not open the side panel. ${err.message}`; });
};

async function renderRecent() {
  const busy = Object.entries(await chrome.storage.session.get()).filter(([k]) => k.startsWith('rec:')).map(([, v]) => v.id);
  const items = (await recordings.list()).filter((r) => !busy.includes(r.id));
  $('recent').hidden = !items.length;
  $('recent').querySelector('ul').replaceChildren(...items.map((r) => el('li', {}, el('button', {
    onclick: () => send({ type: 'open', tabId: null, recording: r.id }).then(done),
  }, `${new Date(r.startedAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}, ${host(r.page.url) || 'unknown site'}${r.endedAt ? `, ${duration(r.endedAt - r.startedAt)}` : ''}`))));
  $('clear').onclick = async () => {
    for (const r of items) await recordings.remove(r.id);
    renderRecent();
  };
}

follow(tabId, session, () => { reachable = true; render(); }, (r) => { late = Boolean(r?.late); render(); });
setInterval(render, 1000);
render();
renderRecent();
