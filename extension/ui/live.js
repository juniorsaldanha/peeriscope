// Fills a session with what the background worker has collected for a tab, then keeps it up to date.
import { mergeCaptures } from '../core/capture.js';
import { closeFrame, forget, ingest, mergeChunk } from '../core/session.js';

/** onReach tells how well the page can be seen: { error } not at all, { late: true } only new connections, {} fully. */
export async function follow(tabId, session, onData, onReach = () => {}) {
  let queue = []; // messages that arrive while the history is still loading
  const take = (msg, frameId) => {
    if (frameId === 0 || !session.page.url) session.page = { url: String(msg.page?.url ?? ''), title: String(msg.page?.title ?? '') };
    try { ingest(session, msg, frameId); } catch (err) { console.error('Ignored malformed stats', err); }
  };
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg?.type === 'remove' && msg.tabId === tabId && sender.url?.startsWith(chrome.runtime.getURL(''))) { forget(session, msg.ids); onData(); return; }
    if (sender.tab?.id !== tabId || (msg?.type !== 'peers' && msg?.type !== 'hello')) return;
    reply({ watching: true });
    if (msg.type === 'hello') {
      closeFrame(session, sender.frameId);
      if (sender.frameId === 0) onReach({}); // freshly loaded, so seen from the start
      return;
    }
    if (queue) { queue.push([msg, sender.frameId]); return; }
    take(msg, sender.frameId);
    onData();
  });
  onReach(await chrome.runtime.sendMessage({ type: 'watch', tabId }).catch((err) => ({ error: err.message })));
  await new Promise((resolve) => {
    const port = chrome.runtime.connect({ name: `history:${tabId}` });
    port.onDisconnect.addListener(resolve);
    port.onMessage.addListener((m) => {
      if (m.peers) { mergeChunk(session, m.peers); return; }
      if (m.page?.url) session.page = m.page;
      forget(session, m.removed ?? []); // a worker from before an update does not send it
      session.captures = mergeCaptures(m.captures, session.captures);
      port.disconnect();
      resolve();
    });
  });
  const waiting = queue;
  queue = null;
  waiting.forEach((args) => take(...args));
  if (session.page.url) onData();
}
