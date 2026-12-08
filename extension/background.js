// Collects data for every tab where Peeriscope was opened, focused or not. Owns recordings, the dashboard window of each tab, and the icon badge.
import { newSession, ingest, takeChunk, historyChunks, closeFrame, closeSilent, forget } from './core/session.js';
import { mergeCaptures } from './core/capture.js';
import { activeAlerts, cleanAlerts } from './core/alerts.js';
import * as recordings from './recordings.js';

const GRACE_MS = 15_000; // time for the app to reconnect after a connection fails or closes
const SILENCE_MS = 20_000; // the page crashed or is gone. Must stay under the worker's 30 s idle limit.

const counts = new Map(); // tabId -> Map(frameId -> live connections). ponytail: in memory, resets if the worker sleeps
const active = new Map(); // tabId -> recording in progress
const live = new Map(); // tabId -> session: the last 2 hours, in memory only, until the tab closes

const newRecording = (id, from) => ({ id, from, cursor: newSession(), wasConnected: false, stopsAt: null, timer: null, queue: Promise.resolve(), hasPeers: false });

let ready = false;
// The worker can restart mid-recording; storage.session remembers what was running.
const restored = chrome.storage.session.get().then((all) => {
  for (const [key, removed] of Object.entries(all)) {
    const tabId = Number(key.slice(6));
    if (!key.startsWith('watch:') || live.has(tabId)) continue;
    live.set(tabId, newSession());
    forget(live.get(tabId), removed);
  }
  for (const [key, value] of Object.entries(all)) {
    if (!key.startsWith('rec:')) continue;
    const tabId = Number(key.slice(4));
    active.set(tabId, { ...newRecording(value.id, value.from), wasConnected: true, hasPeers: true });
    arm(tabId);
  }
  ready = true;
});

function badge(tabId) {
  const total = [...(counts.get(tabId)?.values() ?? [])].reduce((a, b) => a + b, 0);
  const rec = active.has(tabId);
  chrome.action.setBadgeText({ tabId, text: rec ? 'REC' : total ? String(total) : '' }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ tabId, color: rec ? '#b92b2c' : '#1b64be' }).catch(() => {});
}

// ---------- live data ----------

async function watch(tabId) {
  if (!live.has(tabId)) {
    live.set(tabId, newSession());
    await chrome.storage.session.set({ [`watch:${tabId}`]: [] });
  }
  // The page remembers if Peeriscope came late: the popup asks first, and the dashboard it opens must get the same answer.
  try {
    return { late: Boolean((await chrome.tabs.sendMessage(tabId, { type: 'start' }))?.late) };
  } catch { /* nobody there: the page was open before Peeriscope was installed or updated */ }
  // Allowed because the user clicked the icon on this tab (activeTab).
  const target = { tabId, allFrames: true };
  const found = await chrome.scripting.executeScript({ target, files: ['capture/page.js'], world: 'MAIN' });
  await chrome.scripting.executeScript({ target, files: ['capture/bridge.js'] });
  // Connections made before page.js arrived cannot be seen. If an older copy was there, nothing is lost.
  const late = found.some((f) => f.result === 'added');
  await chrome.tabs.sendMessage(tabId, { type: 'start', late });
  return { late };
}

/** Only the live list: a recording in progress keeps everything. Open windows hear the same message and update themselves. */
async function remove(tabId, ids) {
  const session = live.get(tabId);
  if (!session) return;
  forget(session, ids);
  await chrome.storage.session.set({ [`watch:${tabId}`]: [...session.removed] });
}

function store(session, msg, frameId) {
  if (frameId === 0 || !session.page.url) session.page = { url: String(msg.page?.url ?? ''), title: String(msg.page?.title ?? '') };
  try { ingest(session, msg, frameId); } catch (err) { console.error('Ignored malformed stats', err); }
  closeSilent(session);
}

// Browsers slow down timers in hidden tabs, so the worker keeps the beat. The calls also keep the worker,
// and with it the history, alive after a call has ended.
setInterval(() => {
  for (const [tabId, session] of live) {
    closeSilent(session);
    checkAlerts(tabId, session);
    if (session.peers.length || session.captures.length) chrome.tabs.sendMessage(tabId, { type: 'poll' }).catch(() => {});
  }
}, 1000);

chrome.runtime.onConnect.addListener(async (port) => {
  if (!port.name.startsWith('history:') || !port.sender?.url?.startsWith(chrome.runtime.getURL(''))) return;
  await restored;
  const session = live.get(Number(port.name.slice(8)));
  try {
    for (const peers of session ? historyChunks(session) : []) port.postMessage({ peers });
    port.postMessage({ page: session?.page ?? {}, captures: session?.captures ?? [], removed: [...session?.removed ?? []] });
  } catch { /* the window was closed meanwhile */ }
});

// ---------- alerts ----------

let alerts = cleanAlerts();
chrome.storage.local.get('alerts').then((saved) => { alerts = cleanAlerts(saved.alerts); });
chrome.storage.local.onChanged.addListener((changes) => { if (changes.alerts) alerts = cleanAlerts(changes.alerts.newValue); });
const alerted = new Map(); // tabId -> alerts that are on now, so each problem is reported once

function checkAlerts(tabId, session) {
  const before = alerted.get(tabId) ?? new Set();
  const now = new Set();
  for (const [i, peer] of session.peers.entries()) {
    for (const { key, label } of activeAlerts(peer, alerts)) {
      const id = `${peer.id} ${key}`;
      now.add(id);
      if (!before.has(id)) notify(tabId, label, `${URL.canParse(session.page.url) ? new URL(session.page.url).host : 'This page'}, connection ${i + 1}. Click to open the dashboard.`);
    }
  }
  alerted.set(tabId, now);
}
// The permission is optional, so this API may appear only after the user turns alerts on.
function notify(tabId, title, message) {
  chrome.notifications?.create(`alert:${tabId}:${crypto.randomUUID()}`, { type: 'basic', iconUrl: chrome.runtime.getURL('icons/128.png'), title, message });
}
const onNotification = (id) => { if (id.startsWith('alert:')) { openDashboard(Number(id.split(':')[1])).catch(console.error); chrome.notifications.clear(id); } };
const listenForClicks = () => chrome.notifications?.onClicked.addListener(onNotification); // adding the same function twice has no effect
listenForClicks();
chrome.permissions.onAdded.addListener(listenForClicks);

// ---------- recording ----------

/** One timer per recording: the end of the wait for a reconnection, or silence from the page. */
function arm(tabId) {
  const rec = active.get(tabId);
  clearTimeout(rec?.timer);
  if (rec?.wasConnected) rec.timer = setTimeout(() => finish(tabId, 'connection'), rec.stopsAt ? Math.max(0, rec.stopsAt - Date.now()) : SILENCE_MS);
}

const header = (rec, extra = {}) => ({ id: rec.id, startedAt: rec.from, page: rec.cursor.page, userAgent: rec.cursor.userAgent, captures: rec.cursor.captures, ...extra });

/** The popup and dashboard read the recording's status from here. */
const publish = (tabId, rec) => chrome.storage.session.set({ [`rec:${tabId}`]: { id: rec.id, from: rec.from, stopsAt: rec.stopsAt } });

async function start(tabId) {
  if (active.has(tabId)) return {};
  const rec = newRecording(crypto.randomUUID(), Date.now());
  active.set(tabId, rec);
  try {
    await recordings.saveHeader(header(rec));
    await publish(tabId, rec);
    await watch(tabId).catch(() => { throw new Error('Reload the page first, then record.'); });
  } catch (err) {
    active.delete(tabId);
    await chrome.storage.session.remove(`rec:${tabId}`);
    await recordings.remove(rec.id).catch(() => {});
    return { error: err.message };
  }
  arm(tabId);
  badge(tabId);
  recordings.prune([...active.values()].map((r) => r.id)).catch(console.error);
  return {};
}

function save(tabId, rec, final = false) {
  const chunk = takeChunk(rec.cursor, final);
  if (!chunk.length) return;
  const first = !rec.hasPeers;
  rec.hasPeers = true;
  rec.queue = rec.queue
    .then(() => recordings.append(rec.id, chunk))
    .then(() => first && recordings.saveHeader(header(rec)))
    .catch((err) => { console.error(err); rec.failed = true; finish(tabId, 'storage'); });
}

function onPeers(tabId, rec, msg, frameId) {
  store(rec.cursor, msg, frameId);
  save(tabId, rec);
  checkAlive(tabId, rec);
}

function checkAlive(tabId, rec) {
  const states = rec.cursor.peers.map((p) => p.state);
  if (states.includes('connected')) rec.wasConnected = true;
  // A recording may start before the call does, so it only ends after something was connected.
  // "disconnected" counts as alive: the browser itself keeps trying, then reports "failed".
  const alive = !rec.wasConnected || states.some((s) => ['connecting', 'connected', 'disconnected'].includes(s));
  if (alive !== (rec.stopsAt === null)) {
    rec.stopsAt = alive ? null : Date.now() + GRACE_MS;
    publish(tabId, rec);
  }
  arm(tabId);
}

/** reason: 'user' | 'connection' | 'tab' | 'storage' */
async function finish(tabId, reason) {
  const rec = active.get(tabId);
  if (!rec) return {};
  active.delete(tabId);
  clearTimeout(rec.timer);
  if (!rec.failed) save(tabId, rec, true);
  await rec.queue;
  await chrome.storage.session.remove(`rec:${tabId}`);
  badge(tabId);
  if (!rec.hasPeers && !rec.cursor.captures.length) {
    await recordings.remove(rec.id);
    return { error: 'Nothing was recorded: the page had no WebRTC connection and did not ask for a camera, microphone or screen.' };
  }
  // A restarted worker may not know the page any more; keep what is stored then.
  const stored = (await recordings.list()).find((r) => r.id === rec.id);
  await recordings.saveHeader({ ...header(rec), ...(rec.cursor.page.url ? {} : stored), captures: mergeCaptures(stored?.captures ?? [], rec.cursor.captures), endedAt: Date.now(), reason }).catch(console.error);
  const reply = await chrome.runtime.sendMessage({ type: 'finished', tabId, id: rec.id }).catch(() => null);
  if (!reply?.shown) await openDashboard(tabId, rec.id);
  return {};
}

// ---------- windows ----------

/** Without a recording id, focuses the tab's dashboard if it is already open. */
async function openDashboard(tabId, recordingId) {
  const key = `window:${tabId}`;
  if (!recordingId) {
    const { [key]: windowId } = await chrome.storage.session.get(key);
    try { if (windowId) return void await chrome.windows.update(windowId, { focused: true }); } catch { /* it was closed */ }
  }
  const query = new URLSearchParams({ ...(tabId ? { tab: tabId } : {}), ...(recordingId ? { recording: recordingId } : {}) });
  const win = await chrome.windows.create({ url: `ui/dashboard.html?${query}`, type: 'popup', width: 1200, height: 860 });
  if (tabId) await chrome.storage.session.set({ [key]: win.id });
}

// ---------- messages ----------

const commands = {
  watch: (m) => watch(m.tabId).catch(() => ({ error: 'Reload the page first.' })), // still watched: collection starts with the reload
  record: (m) => start(m.tabId),
  stop: (m) => finish(m.tabId, 'user'),
  remove: (m) => remove(m.tabId, m.ids),
  open: (m) => openDashboard(m.tabId, m.recording),
};

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  // Commands only come from Peeriscope's own pages, never from a website's content script.
  if (Object.hasOwn(commands, msg?.type) && sender.url?.startsWith(chrome.runtime.getURL(''))) {
    restored.then(() => commands[msg.type](msg)).then((r) => reply(r ?? {}), (err) => reply({ error: err.message }));
    return true;
  }
  if (sender.tab?.id == null || !['count', 'hello', 'peers'].includes(msg?.type)) return;
  if (ready) { fromPage(msg, sender, reply); return; }
  restored.then(() => fromPage(msg, sender, reply)); // the message woke the worker up
  return true;
});

function fromPage(msg, sender, reply) {
  const tabId = sender.tab.id;
  const rec = active.get(tabId);
  const session = live.get(tabId);
  reply({ watching: Boolean(rec || session) });
  if (msg?.type === 'peers') {
    if (session) store(session, msg, sender.frameId);
    if (rec) onPeers(tabId, rec, msg, sender.frameId);
  }
  if (msg?.type === 'hello') {
    if (session) closeFrame(session, sender.frameId);
    if (rec) { closeFrame(rec.cursor, sender.frameId); checkAlive(tabId, rec); }
  }
  if (msg?.type === 'count' || msg?.type === 'hello') {
    const frames = (msg.type === 'hello' && sender.frameId === 0) ? new Map() : counts.get(tabId) ?? new Map();
    frames.set(sender.frameId, msg.type === 'count' ? Number(msg.count) || 0 : 0);
    counts.set(tabId, frames);
    badge(tabId);
  }
}

chrome.tabs.onRemoved.addListener(async (tabId) => {
  await restored;
  counts.delete(tabId);
  live.delete(tabId);
  alerted.delete(tabId);
  await finish(tabId, 'tab');
  await chrome.storage.session.remove([`window:${tabId}`, `watch:${tabId}`]);
});
