// Runs in the page's own JS world. Observes RTCPeerConnection; must never change or break the page.
(() => {
  const Native = window.RTCPeerConnection;
  if (!Native) return 'unsupported';
  // After an extension update the old copy of this script still runs, and knows the connections. Keep that one.
  if (!document.dispatchEvent(new CustomEvent('peeriscope:there', { cancelable: true }))) return 'present';
  document.addEventListener('peeriscope:there', (e) => e.preventDefault());

  const MAX_EVENTS = 500;
  const MAX_CLOSED = 20;
  const POLL_MS = 1000;
  const docId = Math.random().toString(36).slice(2, 8);
  const records = new Map(); // id -> { pc, id, createdAt, config, events, seq, sent }
  const byPc = new WeakMap();
  const streamsOf = new WeakMap(); // track -> MediaStreams it was added or received with
  let timer = null;
  let polling = false;
  let lastPoll = 0;
  let saidEmpty = false;
  const captures = []; // requests for camera, microphone and screen

  const quietly = (fn) => { try { return fn(); } catch { /* never break the page */ } };
  /** False when no bridge took it, which happens when the extension was updated or removed. */
  const send = (msg) => !document.dispatchEvent(new CustomEvent('peeriscope:up', { detail: JSON.stringify(msg), cancelable: true }));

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
    const rec = { pc, id: `${docId}-${records.size + 1}-${Date.now().toString(36)}`, createdAt: Date.now(), config: cleanConfig(config), events: [], seq: 0, sent: 0, channels: new Map(), channelSeq: 0, identitySent: '', trackStates: new Map() };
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
    on('track', (e) => { streamsOf.set(e.track, [...e.streams]); return `${e.track.kind} ${e.track.id}`; });
    on('datachannel', (e) => { addChannel(rec, e.channel); return e.channel.label; });
    announce();
  }

  // ---------- identification: every place where apps put names. Message contents are never read. ----------

  const SECRET = /pass|pwd|secret|token|credential|auth|key|jwt|cookie|signature/i;
  const safe = (k, v) => !SECRET.test(k) && ['string', 'number'].includes(typeof v) && v !== '' && !String(v).startsWith('eyJ');
  /** Plain values the app stored on the object, like pc.peerName = 'bob'. Getters are not run. */
  const ownTags = (o) => Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(o))
    .filter(([k, d]) => 'value' in d && safe(k, d.value)).slice(0, 20).map(([k, d]) => [k, String(d.value).slice(0, 200)]));
  const elementTags = (node) => ({
    element: node.localName,
    ...Object.fromEntries([...['id', 'name', 'title', 'aria-label'].map((k) => [k, node.getAttribute(k)]), ...Object.entries(node.dataset)]
      .filter(([k, v]) => safe(k, v)).slice(0, 20).map(([k, v]) => [k, v.slice(0, 200)])),
  });

  function addChannel(rec, channel) {
    const key = String(++rec.channelSeq);
    rec.channels.set(key, channel);
    for (const type of ['open', 'close', 'error']) {
      channel.addEventListener(type, (e) => quietly(() => {
        log(rec, `datachannel ${type}`, `${channel.label}${e.error ? ` ${e.error.message}` : ''}`);
        if (type === 'close') rec.channels.delete(key);
      }));
    }
  }

  function identity(rec) {
    const playing = [...document.querySelectorAll('video,audio')].filter((m) => m.srcObject instanceof MediaStream);
    const describeTrack = (track, dir, mid) => ({
      key: `${dir} ${track.id}`, dir, mid, kind: track.kind, trackId: track.id, label: track.label, contentHint: track.contentHint,
      state: track.readyState === 'ended' ? 'ended' : !track.enabled ? 'disabled' : track.muted ? 'muted' : 'live',
      streams: (streamsOf.get(track) ?? []).map((s) => ({ id: s.id, tags: ownTags(s) })),
      tags: ownTags(track), elements: playing.filter((m) => m.srcObject.getTracks().some((t) => t.id === track.id)).map(elementTags),
    });
    return {
      tags: ownTags(rec.pc),
      tracks: rec.pc.getTransceivers().flatMap((t) => [
        t.sender.track && describeTrack(t.sender.track, 'out', t.mid),
        /recv/.test(t.currentDirection) && describeTrack(t.receiver.track, 'in', t.mid),
      ].filter(Boolean)),
      channels: [...rec.channels].map(([key, c]) => ({
        key, id: c.id, label: c.label, protocol: c.protocol, state: c.readyState, tags: ownTags(c),
        delivery: [c.ordered ? 'ordered' : 'unordered', c.maxRetransmits != null ? `max ${c.maxRetransmits} retransmits` : c.maxPacketLifeTime != null ? `max ${c.maxPacketLifeTime} ms` : 'reliable', c.negotiated && 'negotiated'].filter(Boolean).join(', '),
      })),
    };
  }

  const liveCount = () => [...records.values()].filter((r) => r.pc).length;
  const announce = () => send({ type: 'count', count: liveCount() });

  function retire(rec) {
    if (!rec.pc) return;
    log(rec, 'close');
    rec.pc = null; // let the page's objects be garbage collected; keep the log
    rec.channels.clear();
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
        if (!rec) return result;
        if (typeof result?.then !== 'function') { quietly(() => after?.(rec, pc, args, result)); return result; }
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
  patch('createDataChannel', null, (rec, pc, args, channel) => { log(rec, 'createDataChannel', channel.label); addChannel(rec, channel); });
  patch('addTrack', (rec, [track, ...streams]) => streamsOf.set(track, streams));
  patch('addTransceiver', (rec, [track, init]) => { if (typeof track === 'object') streamsOf.set(track, [...(init?.streams ?? [])]); });
  patch('addStream', (rec, [stream]) => stream.getTracks().forEach((t) => streamsOf.set(t, [stream])));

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

  // ---------- camera, microphone and screen ----------

  const settings = (t) => { const s = t.getSettings?.() ?? {}; return [s.width && `${s.width}×${s.height}`, s.frameRate && `${Math.round(s.frameRate)} fps`, s.sampleRate && `${s.sampleRate} Hz`, s.displaySurface].filter(Boolean).join(', '); };
  function watchCapture(name, what) {
    const proto = window.MediaDevices?.prototype;
    if (!proto?.[name]) return;
    proto[name] = new Proxy(proto[name], {
      apply(target, self, args) {
        const started = Date.now();
        const entry = { id: `${docId}-${started.toString(36)}-${Math.random().toString(36).slice(2, 6)}`, t: started, state: 'waiting', tracks: [], changed: true };
        quietly(() => {
          entry.what = what(args[0]);
          // Device IDs identify the user's hardware; that one was asked for is enough.
          entry.constraints = JSON.stringify(args[0] ?? {}, (k, v) => (/^(device|group)Id$/.test(k) ? '[set]' : v));
        });
        captures.push(entry);
        if (captures.length > 100) captures.shift();
        const update = (change) => quietly(() => Object.assign(entry, change(), { changed: true }));
        return Reflect.apply(target, self, args).then((stream) => {
          update(() => ({ state: 'ok', ms: Date.now() - started, tracks: stream.getTracks().map((t) => ({ kind: t.kind, label: t.label, settings: settings(t), ended: false })) }));
          // "ended" only fires when the device or the user stops it, not when the page calls stop().
          quietly(() => stream.getTracks().forEach((t, i) => t.addEventListener('ended', () => update(() => { entry.tracks[i].ended = true; return { state: 'ended' }; }))));
          return stream;
        }, (err) => {
          update(() => ({ state: 'failed', ms: Date.now() - started, error: err?.name, message: err?.message, constraint: err?.constraint }));
          throw err;
        });
      },
    });
  }
  quietly(() => watchCapture('getUserMedia', (c) => [c?.video && 'camera', c?.audio && 'microphone'].filter(Boolean).join(' and ') || 'nothing'));
  quietly(() => watchCapture('getDisplayMedia', () => 'screen'));

  /** Mute, unmute and end of tracks. There is no event for track.enabled, so states are compared at every poll. */
  function logTrackStates(rec, tracks) {
    for (const t of tracks) {
      const before = rec.trackStates.get(t.key);
      rec.trackStates.set(t.key, t.state);
      if (!before || before === t.state) continue;
      const words = { live: 'on again', disabled: 'muted by the page', muted: t.dir === 'in' ? 'no media arriving' : 'muted by the system', ended: 'ended' };
      log(rec, 'track state', `${t.dir === 'in' ? 'Receiving' : 'Sending'} ${t.kind}: ${words[t.state]}`);
    }
  }

  async function poll() {
    // Two clocks call this: the page's own and, because hidden pages are slowed down, the extension's.
    if (polling || Date.now() - lastPoll < POLL_MS * 0.9) return;
    const changed = captures.filter((c) => c.changed);
    if (!records.size && !changed.length && saidEmpty) return; // nothing to report, and the extension knows
    saidEmpty = !records.size;
    polling = true;
    lastPoll = Date.now();
    try {
      const peers = await Promise.all([...records.values()].map(async (rec) => {
        const { pc } = rec;
        let stats = null;
        if (pc) {
          try { stats = [...(await pc.getStats()).values()].filter((s) => s.type !== 'certificate'); } catch { /* closing */ }
        }
        let names;
        quietly(() => {
          if (!rec.pc) return;
          const found = identity(rec);
          logTrackStates(rec, found.tracks);
          const json = JSON.stringify(found);
          if (json !== rec.identitySent) { names = found; rec.identitySent = json; } // it rarely changes, so send it only then
          const buffered = new Map([...rec.channels.values()].map((c) => [c.id, c.bufferedAmount]));
          stats = stats?.map((s) => (s.type === 'data-channel' ? { ...s, bufferedAmount: buffered.get(s.dataChannelIdentifier) } : s));
        });
        const events = rec.events.filter((e) => e.seq > rec.sent);
        rec.sent = rec.seq;
        return {
          id: rec.id, createdAt: rec.createdAt, config: rec.config, identity: names, events, stats,
          state: pc ? (pc.connectionState ?? pc.iceConnectionState) : 'closed',
        };
      }));
      const list = changed.map((c) => { c.changed = false; const { changed: _, ...rest } = c; return rest; });
      if (!send({ type: 'peers', t: Date.now(), peers, captures: list.length ? list : undefined })) { clearInterval(timer); timer = null; }
    } catch { /* next tick retries */ } finally { polling = false; }
  }

  // Stats are only polled once the user has opened Peeriscope for this tab.
  document.addEventListener('peeriscope:down', (e) => quietly(() => {
    if (e.detail === 'poll' && timer) { poll(); return; }
    clearInterval(timer);
    timer = null;
    if (e.detail === 'stop') return;
    lastPoll = 0;
    saidEmpty = false;
    records.forEach((r) => { r.sent = 0; r.identitySent = ''; });
    captures.forEach((c) => { c.changed = true; });
    timer = setInterval(poll, POLL_MS);
    announce();
    poll();
  }));
  return 'added';
})();
