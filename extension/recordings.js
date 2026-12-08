// Recordings on disk (IndexedDB), written in small chunks so a crash loses a second at most.
import { mergeChunk, newSession } from './core/session.js';

const KEEP = 5;
const done = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
let opening;
function database() {
  opening ??= (() => {
    const request = indexedDB.open('peeriscope', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('recordings', { keyPath: 'id' });
      request.result.createObjectStore('chunks', { autoIncrement: true }).createIndex('recording', 'recording');
    };
    return done(request);
  })();
  return opening;
}
/** Runs `work` in a transaction and resolves once the data is committed. */
async function transaction(mode, work) {
  const tx = (await database()).transaction(['recordings', 'chunks'], mode);
  const committed = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('Storage failed'));
  });
  const [result] = await Promise.all([work(tx.objectStore('recordings'), tx.objectStore('chunks')), committed]);
  return result;
}

/** header: { id, startedAt, page, userAgent, endedAt?, reason? } */
export const saveHeader = (header) => transaction('readwrite', (recordings) => done(recordings.put(header)));
export const append = (recording, peers) => transaction('readwrite', (_, chunks) => done(chunks.add({ recording, peers })));

export async function list() {
  const all = await transaction('readonly', (recordings) => done(recordings.getAll()));
  return all.sort((a, b) => b.startedAt - a.startedAt);
}

export async function load(id) {
  const [header, chunks] = await transaction('readonly', (recordings, store) => Promise.all([
    done(recordings.get(id)), done(store.index('recording').getAll(id)),
  ]));
  if (!header) return null;
  const session = { ...newSession(header.page), startedAt: header.startedAt, userAgent: header.userAgent, captures: header.captures ?? [] };
  chunks.forEach((c) => mergeChunk(session, c.peers));
  return { header, session };
}

export const remove = (id) => transaction('readwrite', async (recordings, chunks) => {
  recordings.delete(id);
  (await done(chunks.index('recording').getAllKeys(id))).forEach((key) => chunks.delete(key));
});

/** Deletes all but the newest recordings; `busy` ids are never touched. */
export async function prune(busy, keep = KEEP) {
  for (const r of (await list()).filter((x) => !busy.includes(x.id)).slice(keep)) await remove(r.id);
}
