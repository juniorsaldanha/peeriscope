// Runs in the page's own JS world. Observes RTCPeerConnection; must never change or break the page.
(() => {
  const Native = window.RTCPeerConnection;
  if (!Native) return;

  const MAX_EVENTS = 500;
  const MAX_CLOSED = 20;
  const POLL_MS = 1000;
  const docId = Math.random().toString(36).slice(2, 8);
  const records = new Map(); // id -> { pc, id, createdAt, config, events, seq, sent }
  const byPc = new WeakMap();
  let timer = null;
  let polling = false;

  const quietly = (fn) => { try { return fn(); } catch { /* never break the page */ } };
  const send = (msg) => document.dispatchEvent(new CustomEvent('peeriscope:up', { detail: JSON.stringify(msg) }));

  // Secrets never leave the page: TURN credentials and ICE passwords are removed at the source.
  const cleanSdp = (sdp) => String(sdp ?? '').replace(/^(a=ice-pwd:|a=crypto:).*$/gm, '$1[removed]');
  const cleanConfig = (c = {}) => ({
    iceServers: Array.from(c?.iceServers ?? [], (s) => ({ urls: [s.urls ?? s.url ?? []].flat().map(String) })),
    iceTransportPolicy: c?.iceTransportPolicy,
    bundlePolicy: c?.bundlePolicy,
  });

  function log(rec, type, data) {
    rec.events.push({ seq: ++rec.seq, t: Date.now(), type, data: data == null ? '' : String(data) });
    if (rec.events.length > MAX_EVENTS) rec.events.shift();
  }

  function track(pc, config) {
    const rec = { pc, id: `${docId}-${records.size + 1}-${Date.now().toString(36)}`, createdAt: Date.now(), config: cleanConfig(config), events: [], seq: 0, sent: 0 };
    records.set(rec.id, rec);
    byPc.set(pc, rec);
    const on = (event, describe) => pc.addEventListener(event, (e) => quietly(() => log(rec, event, describe(e))));
    on('connectionstatechange', () => pc.connectionState);
    on('iceconnectionstatechange', () => pc.iceConnectionState);
    on('icegatheringstatechange', () => pc.iceGatheringState);
    on('signalingstatechange', () => pc.signalingState);
    on('negotiationneeded', () => '');
    on('icecandidate', (e) => e.candidate?.candidate || 'end of candidates');
    on('icecandidateerror', (e) => `${e.errorCode} ${e.errorText} (${e.url})`);
    on('track', (e) => `${e.track.kind} ${e.track.id}`);
    on('datachannel', (e) => e.channel.label);
    announce();
  }

  const liveCount = () => [...records.values()].filter((r) => r.pc).length;
  const announce = () => send({ type: 'count', count: liveCount() });

  function retire(rec) {
    if (!rec.pc) return;
    log(rec, 'close');
    rec.pc = null; // let the page's object be garbage collected; keep the log
    const closed = [...records.values()].filter((r) => !r.pc);
    closed.slice(0, Math.max(0, closed.length - MAX_CLOSED)).forEach((r) => records.delete(r.id));
    announce();
  }

  function patch(name, before, after) {
    const original = Native.prototype[name];
    if (!original) return;
    Native.prototype[name] = new Proxy(original, {
      apply(target, pc, args) {
        const rec = byPc.get(pc);
        if (rec) quietly(() => before?.(rec, args));
        const result = Reflect.apply(target, pc, args);
        if (!rec || typeof result?.then !== 'function') return result;
        // Return the chained promise: a side branch would mark rejections as handled and hide them from the page.
        return result.then(
          (value) => { quietly(() => after?.(rec, pc, args)); return value; },
          (err) => { quietly(() => log(rec, `${name} failed`, err)); throw err; },
        );
      },
    });
  }
  const describe = (d) => (d ? `${d.type}\n${cleanSdp(d.sdp)}` : '');
  patch('setLocalDescription', null, (rec, pc) => log(rec, 'setLocalDescription', describe(pc.localDescription)));
  patch('setRemoteDescription', null, (rec, pc, args) => log(rec, 'setRemoteDescription', describe(args[0])));
  patch('addIceCandidate', (rec, args) => log(rec, 'addIceCandidate', args[0]?.candidate || 'end of candidates'));
  patch('close', (rec) => retire(rec));

  // A Proxy keeps statics, prototype and instanceof identical to the native constructor.
  const Observed = new Proxy(Native, {
    construct(target, args, newTarget) {
      const pc = Reflect.construct(target, args, newTarget);
      quietly(() => track(pc, args[0]));
      return pc;
    },
  });
  window.RTCPeerConnection = Observed;
  if (window.webkitRTCPeerConnection) window.webkitRTCPeerConnection = Observed;

  async function poll() {
    if (polling) return; // a slow getStats() must not pile up
    polling = true;
    try {
      const peers = await Promise.all([...records.values()].map(async (rec) => {
        const { pc } = rec;
        let stats = null;
        if (pc) {
          try { stats = [...(await pc.getStats()).values()].filter((s) => s.type !== 'certificate'); } catch { /* closing */ }
        }
        const events = rec.events.filter((e) => e.seq > rec.sent);
        rec.sent = rec.seq;
        return {
          id: rec.id, createdAt: rec.createdAt, config: rec.config, events, stats,
          state: pc ? (pc.connectionState ?? pc.iceConnectionState) : 'closed',
        };
      }));
      send({ type: 'peers', t: Date.now(), peers });
    } catch { /* next tick retries */ } finally { polling = false; }
  }

  // Stats are only polled while a dashboard is open for this tab.
  document.addEventListener('peeriscope:down', (e) => quietly(() => {
    clearInterval(timer);
    timer = null;
    if (e.detail !== 'start') return;
    records.forEach((r) => { r.sent = 0; });
    timer = setInterval(poll, POLL_MS);
    poll();
  }));
})();
