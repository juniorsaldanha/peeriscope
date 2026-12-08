// Network probes built on RTCPeerConnection, the only way a browser can speak STUN and TURN.
import { classifyNat, isPrivateV4, parseServer } from '../core/servers.js';

const TIMEOUT = 12_000; // Chrome gives up on a silent STUN server after about 10 s
const isV4 = (address) => /^\d+\.\d+\.\d+\.\d+$/.test(address ?? '');
const noCandidates = (d) => ({ type: d.type, sdp: d.sdp.replace(/^a=(candidate:|end-of-candidates).*\r?\n/gm, '') });
const later = (ms, value) => new Promise((resolve) => { setTimeout(resolve, ms, value); });

/** Collects candidates from the given servers. `enough` may stop it early. */
export async function gather(iceServers, { relay = false, enough = () => false } = {}) {
  const pc = new RTCPeerConnection({ iceServers, iceTransportPolicy: relay ? 'relay' : 'all' });
  const started = performance.now();
  const candidates = []; const errors = [];
  try {
    const finished = new Promise((resolve) => {
      pc.onicecandidateerror = (e) => errors.push({ code: e.errorCode, text: e.errorText, url: e.url });
      pc.onicecandidate = ({ candidate: c }) => {
        if (!c?.candidate) return resolve();
        candidates.push({ type: c.type, address: c.address, port: c.port, protocol: c.protocol, ms: performance.now() - started });
        if (enough(candidates)) resolve();
      };
    });
    pc.createDataChannel('probe');
    await pc.setLocalDescription(await pc.createOffer());
    await Promise.race([finished, later(TIMEOUT)]);
  } finally { pc.close(); }
  return { candidates, errors };
}

const opened = (channel) => new Promise((resolve) => { channel.onopen = () => resolve(true); });

/** Sends real data from one relay address to another through the server. Resolves to the round trip in ms, or null. */
async function relayRoundTrip(server) {
  const [a, b] = [0, 1].map(() => new RTCPeerConnection({ iceServers: [server], iceTransportPolicy: 'relay' }));
  try {
    a.onicecandidate = (e) => e.candidate && b.addIceCandidate(e.candidate).catch(() => {});
    b.onicecandidate = (e) => e.candidate && a.addIceCandidate(e.candidate).catch(() => {});
    b.ondatachannel = (e) => { e.channel.onmessage = (m) => e.channel.send(m.data); };
    const channel = a.createDataChannel('probe');
    const open = opened(channel);
    const offer = await a.createOffer();
    const localSet = a.setLocalDescription(offer);
    await b.setRemoteDescription(offer);
    await localSet;
    const answer = await b.createAnswer();
    await a.setRemoteDescription(answer);
    await b.setLocalDescription(answer);
    if (!await Promise.race([open, later(TIMEOUT, false)])) return null;
    const times = [];
    for (let i = 0; i < 5; i++) {
      const sent = performance.now();
      const back = new Promise((resolve) => { channel.onmessage = () => resolve(true); });
      channel.send('x');
      if (!await Promise.race([back, later(2000, false)])) return null;
      times.push(performance.now() - sent);
    }
    return Math.min(...times);
  } finally { a.close(); b.close(); }
}

/** Tests one URL. Returns { ok, ms, address, relayMs, error } */
export async function testServer(url, username, credential) {
  const { turn } = parseServer(url);
  const server = turn ? { urls: url, username, credential } : { urls: url };
  const wanted = turn ? 'relay' : 'srflx';
  const { candidates, errors } = await gather([server], { relay: turn, enough: (list) => list.some((c) => c.type === wanted) });
  const found = candidates.find((c) => c.type === wanted);
  if (!found) {
    const error = errors.find((e) => e.code !== 701) ?? errors[0]; // a refusal says more than one silent network interface
    return { ok: false, error: error ?? null };
  }
  return { ok: true, ms: found.ms, address: found.address, port: found.port, relayMs: turn ? await relayRoundTrip(server) : undefined };
}

/**
 * Can the TURN relay reach this browser although the browser never sent it anything?
 * The browser opens a port by talking to `stunUrl`; the relay then knocks on it. Null when the test could not run.
 */
async function letsIn(stunUrl, turnServer) {
  const target = new RTCPeerConnection({ iceServers: [{ urls: stunUrl }] });
  const relay = new RTCPeerConnection({ iceServers: [turnServer], iceTransportPolicy: 'relay' });
  let publicFound = false; let relayFound = false; let relayPrivate = false;
  try {
    const waiting = [];
    let ready = false;
    const give = (c) => relay.addIceCandidate(c).catch(() => {});
    target.onicecandidate = ({ candidate: c }) => {
      if (c?.type !== 'srflx' || !isV4(c.address)) return; // only the public address, never the local one
      publicFound = true;
      if (ready) give(c); else waiting.push(c);
    };
    // The relay's candidates are withheld on purpose: the browser must not send to it first.
    // A relay on a private address sits on this side of the NAT, so it proves nothing about it.
    relay.onicecandidate = ({ candidate: c }) => { if (c?.type === 'relay' && isV4(c.address)) { relayFound = true; relayPrivate ||= isPrivateV4(c.address); } };
    const connected = opened(target.createDataChannel('probe'));
    await target.setLocalDescription(await target.createOffer());
    await relay.setRemoteDescription(noCandidates(target.localDescription));
    await relay.setLocalDescription(await relay.createAnswer());
    await target.setRemoteDescription(noCandidates(relay.localDescription));
    ready = true;
    waiting.forEach(give);
    const ok = await Promise.race([connected, later(TIMEOUT, false)]);
    return relayPrivate || !publicFound || !relayFound ? null : ok;
  } finally { target.close(); relay.close(); }
}

/** @param progress called with a short text before every step */
export async function detectNat(stunUrls, turnServer, progress = () => {}) {
  progress('Asking each STUN server for your public address');
  const publicV4 = (list) => list.filter((c) => c.type === 'srflx' && isV4(c.address));
  const single = await Promise.all(stunUrls.map((urls) => gather([{ urls }], { enough: (l) => publicV4(l).length > 0 })));
  const answered = single.filter((r) => publicV4(r.candidates).length).length;
  let mapped = []; let stranger = null; let samePeer = null;
  if (answered) {
    progress('Comparing the public port that different servers see');
    const { candidates } = await gather(stunUrls.map((urls) => ({ urls })));
    mapped = [...new Set(publicV4(candidates).map((c) => `${c.address}:${c.port}`))];
  }
  if (answered >= 2 && mapped.length === 1 && turnServer) {
    progress('Letting the TURN relay knock, without having contacted it');
    stranger = await letsIn(stunUrls[0], turnServer);
    if (stranger === false) {
      progress('Letting the TURN relay knock from another port of a contacted server');
      const { host, port } = parseServer(turnServer.urls);
      samePeer = await letsIn(`stun:${host}:${port}`, turnServer);
    }
  }
  const facts = { answered, silent: single.every((r) => r.errors.length), mapped, stranger, samePeer };
  return { ...classifyNat(facts), facts };
}
