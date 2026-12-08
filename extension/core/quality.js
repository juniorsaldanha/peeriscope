// Scores (1 to 5, MOS-like) and human-readable findings. Thresholds are heuristics; tune them here.

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Simplified ITU-T G.107 E-model: latency and loss to a mean opinion score. */
export function audioScore({ rttMs, jitterMs, bufferMs, lossPct }) {
  const delay = (rttMs ?? 0) / 2 + (bufferMs ?? 2 * (jitterMs ?? 0)) + 10;
  const r = clamp(93.2 - (delay < 160 ? delay / 40 : (delay - 120) / 10) - 2.5 * (lossPct ?? 0), 0, 100);
  return clamp(1 + 0.035 * r + 0.000007 * r * (r - 60) * (100 - r), 1, 5);
}

/** No standard exists for video from stats alone; this penalises what viewers notice. */
export function videoScore({ rttMs, lossPct, fps, freezes }) {
  let score = 4.5;
  score -= Math.min(2, (lossPct ?? 0) * 0.2);
  score -= clamp(((rttMs ?? 0) - 150) / 250, 0, 1);
  if (fps !== null && fps !== undefined) score -= clamp((20 - fps) / 10, 0, 2);
  if (freezes) score -= 1.5;
  return clamp(score, 1, 5);
}

export const streamScore = (s) => (!(s.pps > 0) ? null : s.kind === 'audio' ? audioScore(s) : videoScore(s));

/** Worst active stream, because that is the one the user complains about. Idle streams are ignored. */
export function sampleScore(sample) {
  const scores = sample.streams.map(streamScore).filter((s) => s !== null);
  return scores.length ? Math.min(...scores) : null;
}

export function grade(score) {
  if (score === null || score === undefined) return { label: 'No media', level: 'none' };
  if (score >= 4) return { label: 'Good', level: 'good' };
  if (score >= 3.2) return { label: 'Fair', level: 'warning' };
  if (score >= 2.5) return { label: 'Poor', level: 'serious' };
  return { label: 'Bad', level: 'critical' };
}

export function summarize(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  return { min: v[0], avg: v.reduce((a, b) => a + b, 0) / v.length, p95: v[Math.ceil(v.length * 0.95) - 1], max: v[v.length - 1] };
}

const fmt = (v, d = 0) => v.toFixed(d);

/** @returns {{level:'critical'|'serious'|'warning', title:string, advice:string}[]} most severe first */
export function diagnose(peer) {
  const { samples, events } = peer;
  const found = [];
  const add = (level, title, advice) => found.push({ level, title, advice });
  const p95 = (key) => summarize(samples.map((s) => s[key]))?.p95 ?? 0;
  const share = (test) => (samples.length ? (100 * samples.filter(test).length) / samples.length : 0);
  const anyStream = (test) => (s) => s.streams.some((x) => x.pps > 0 && test(x));
  const failed = events.some((e) => /^(ice)?connectionstatechange$/.test(e.type) && e.data === 'failed');

  if (failed) {
    const relay = events.some((e) => e.type === 'icecandidate' && / typ relay/.test(e.data));
    add('critical', 'The connection failed', relay
      ? 'A TURN relay candidate was gathered, so check that both sides exchange candidates and that the relay is reachable from the other peer.'
      : 'No TURN relay candidate was gathered. Add a TURN server (ideally TLS on 443), or check its credentials and firewall rules.');
  }
  const negotiated = ['setLocalDescription', 'setRemoteDescription'].every((type) => events.some((e) => e.type === type));
  const waited = ((samples.at(-1)?.t ?? 0) - (events.find((e) => e.type === 'setRemoteDescription')?.t ?? Infinity)) / 1000;
  if (negotiated && waited > 10 && ['new', 'connecting'].includes(peer.state)) {
    add('critical', `Still not connected ${fmt(waited)} s after negotiation`, 'ICE has found no working path. Check that candidates reach the other side, that UDP or a TURN server is reachable, and that .local (mDNS) candidates resolve between the two machines.');
  }
  const disconnects = events.filter((e) => e.type === 'iceconnectionstatechange' && e.data === 'disconnected').length;
  if (disconnects) add('serious', `ICE disconnected ${disconnects} time(s)`, 'Look for Wi-Fi roaming, VPN changes or NAT timeouts. Call restartIce() when this happens.');
  const iceErrors = events.filter((e) => e.type === 'icecandidateerror');
  if (iceErrors.length) add('warning', `${iceErrors.length} STUN/TURN error(s)`, `Last: ${iceErrors.at(-1).data}. 401 means bad TURN credentials; 701 means the server was unreachable from one interface and is often harmless.`);
  for (const e of events.filter((x) => x.type.endsWith(' failed')).slice(-3)) add('serious', e.type, e.data);

  for (const [key, who, fix] of [
    ['inLossPct', 'Incoming', 'Check the downlink, Wi-Fi signal and the sender or SFU side.'],
    ['outLossPct', 'Outgoing', 'Check the uplink; consider a lower maxBitrate, Opus FEC or RED.'],
  ]) {
    const loss = p95(key);
    if (loss >= 2) add(loss >= 10 ? 'critical' : loss >= 5 ? 'serious' : 'warning', `${who} packet loss: p95 ${fmt(loss, 1)}%`, fix);
  }
  const rtt = p95('rttMs');
  if (rtt >= 200) add(rtt >= 400 ? 'serious' : 'warning', `High round-trip time: p95 ${fmt(rtt)} ms`, 'Use a closer media or TURN server, and check for VPNs and bufferbloat on the uplink.');
  const jitter = Math.max(p95('inJitterMs'), p95('outJitterMs'));
  if (jitter >= 30) add(jitter >= 60 ? 'serious' : 'warning', `High jitter: p95 ${fmt(jitter)} ms`, 'Usually congestion or Wi-Fi contention. Try a wired link or QoS (DSCP) marking.');

  const cpu = share(anyStream((x) => x.limitedBy === 'cpu'));
  if (cpu >= 10) add('serious', `Sending was CPU-limited ${fmt(cpu)}% of the time`, 'Lower the capture resolution or simulcast layers, or use a hardware-accelerated codec.');
  const bandwidth = share(anyStream((x) => x.limitedBy === 'bandwidth'));
  if (bandwidth >= 10) add('warning', `Sending was bandwidth-limited ${fmt(bandwidth)}% of the time`, 'The uplink estimate is below what the encoder wants. Normal for a few seconds at call start.');
  const freezes = samples.reduce((n, s) => n + s.streams.reduce((m, x) => m + (x.freezes ?? 0), 0), 0);
  if (freezes) add(freezes >= 5 ? 'serious' : 'warning', `${freezes} video freeze(s)`, 'Compare with the loss and bitrate charts at the same time, and check keyframe requests (PLI).');
  const concealed = share(anyStream((x) => x.concealedPct >= 5));
  if (concealed >= 5) add('serious', `Audible audio gaps ${fmt(concealed)}% of the time`, 'More than 5% of audio was synthesised to hide missing packets. Look at loss and jitter.');

  const path = samples.at(-1)?.path;
  if ([path?.local, path?.remote].some((c) => c?.type === 'relay')) {
    const overTcp = ['tcp', 'tls'].includes(path.local?.relayProtocol);
    add('warning', `Media is relayed through TURN${overTcp ? ` over ${path.local.relayProtocol.toUpperCase()}` : ''}`,
      overTcp ? 'TCP adds delay under loss. UDP is probably blocked on this network.' : 'Expected behind strict NATs; it adds latency and server cost.');
  } else if (path?.local?.protocol === 'tcp') {
    add('warning', 'Media runs over TCP', 'TCP adds delay under loss. UDP is probably blocked on this network.');
  }
  const order = ['critical', 'serious', 'warning'];
  return found.sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
}
