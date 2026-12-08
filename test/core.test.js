import test from 'node:test';
import assert from 'node:assert/strict';
import { derive } from '../extension/core/derive.js';
import { audioScore, videoScore, diagnose, grade } from '../extension/core/quality.js';
import { newSession, ingest, slice, maskIps, parseSession, closeSilent } from '../extension/core/session.js';
import { toCsv, toOtlp, toPrometheus, parseHeaders } from '../extension/core/exporters.js';
import { downsample } from '../extension/ui/chart.js';

const snapshot = (i, extra = {}) => [
  { id: 'T', type: 'transport', selectedCandidatePairId: 'P' },
  { id: 'P', type: 'candidate-pair', timestamp: i * 1000, currentRoundTripTime: 0.05, bytesReceived: i * 125_000, bytesSent: i * 12_500, localCandidateId: 'L', remoteCandidateId: 'R' },
  { id: 'L', type: 'local-candidate', candidateType: 'relay', address: '10.1.2.3', protocol: 'udp', relayProtocol: 'tls' },
  { id: 'R', type: 'remote-candidate', candidateType: 'srflx', address: '2001:db8::1', protocol: 'udp' },
  { id: 'C', type: 'codec', mimeType: 'audio/opus' },
  { id: 'I', type: 'inbound-rtp', kind: 'audio', codecId: 'C', timestamp: i * 1000, bytesReceived: i * 4000, packetsReceived: i * 90, packetsLost: i * 10, jitter: 0.01, ...extra },
  { id: 'O', type: 'outbound-rtp', kind: 'video', timestamp: i * 1000, bytesSent: i * 1000, packetsSent: i * 10, framesPerSecond: 30, qualityLimitationReason: 'cpu' },
  { id: 'RI', type: 'remote-inbound-rtp', localId: 'O', fractionLost: 0.03, roundTripTime: 0.06 },
];
function session(count = 3) {
  const s = newSession({ url: 'https://meet.example/abc-code' });
  for (let i = 1; i <= count; i++) {
    ingest(s, { t: i * 1000, page: { url: 'https://meet.example/abc-code' }, peers: [{ id: 'a', createdAt: 1, state: 'connected', events: i === 1 ? [{ seq: 1, t: 1, type: 'track', data: '=cmd' }] : [], stats: snapshot(i) }] }, 0, false);
  }
  return s;
}

test('derive computes rates from counters', () => {
  const s = derive(snapshot(1), snapshot(2), 2000);
  assert.equal(s.inKbps, 1000);
  assert.equal(s.outKbps, 100);
  assert.equal(s.rttMs, 50);
  assert.equal(s.inLossPct, 10);
  assert.equal(s.outLossPct, 3);
  assert.equal(s.streams[0].codec, 'opus');
  assert.equal(s.path.local.type, 'relay');
});

test('derive survives counter resets, late packets and hostile input', () => {
  assert.equal(derive(snapshot(5), snapshot(2), 1).inKbps, null);
  assert.equal(derive(snapshot(1, { packetsLost: 50 }), snapshot(2, { packetsLost: 40 }), 1).inLossPct, 0);
  assert.equal(derive(null, snapshot(1), 1), null);
  const s = derive([null, {}], [null, 'x', { id: 'I', type: 'inbound-rtp', jitter: '<img>', bytesReceived: {} }], 'now');
  assert.equal(s.streams[0].jitterMs, null);
});

test('scores fall as conditions worsen', () => {
  assert.equal(grade(audioScore({ rttMs: 30, jitterMs: 2, lossPct: 0 })).label, 'Good');
  assert.ok(audioScore({ rttMs: 500, jitterMs: 60, lossPct: 15 }) < 2.5);
  assert.ok(videoScore({ fps: 5, lossPct: 5, rttMs: 300, freezes: 1 }) < videoScore({ fps: 30, lossPct: 0, rttMs: 30 }));
});

test('diagnose reports loss, CPU limits, relay and failure', () => {
  const peer = session().peers[0];
  peer.events.push({ seq: 2, t: 2, type: 'connectionstatechange', data: 'failed' });
  const titles = diagnose(peer).map((f) => f.title).join('\n');
  for (const part of ['connection failed', 'Incoming packet loss: p95 10.0%', 'CPU-limited 100%', 'TURN over TLS']) assert.match(titles, new RegExp(part));
  assert.equal(diagnose(peer)[0].level, 'critical');
});

test('diagnose reports a call stuck connecting', () => {
  const peer = session().peers[0];
  peer.state = 'new';
  peer.events = ['setLocalDescription', 'setRemoteDescription'].map((type, i) => ({ seq: i + 1, t: 0, type, data: '' }));
  assert.doesNotMatch(diagnose(peer)[0].title, /not connected/);
  peer.samples.at(-1).t = 12_000;
  assert.match(diagnose(peer)[0].title, /Still not connected 12 s/);
});

test('recording slice, resent events and silent peers', () => {
  const s = session(5);
  ingest(s, { t: 6000, peers: [{ id: 'a', state: 'connected', events: [{ seq: 1, t: 1, type: 'track', data: '' }], stats: snapshot(6) }] }, 0, false);
  assert.equal(s.peers[0].events.length, 1);
  assert.deepEqual(slice(s, 4000).peers[0].samples.map((x) => x.t), [4000, 5000, 6000]);
  closeSilent(s, Date.now() + 60_000);
  assert.equal(s.peers[0].state, 'closed');
});

test('live view is bounded, recording is not', () => {
  const s = session(700);
  assert.equal(s.peers[0].samples.length, 600);
  ingest(s, { t: 701_000, peers: [{ id: 'a', stats: snapshot(701) }] }, 0, true);
  assert.equal(s.peers[0].samples.length, 601);
});

test('export and import round-trip; bad files are rejected', () => {
  const s = session();
  const back = parseSession(JSON.stringify(s));
  assert.deepEqual(back.peers[0].samples, s.peers[0].samples);
  assert.deepEqual(back.peers[0].events, s.peers[0].events);
  assert.throws(() => parseSession('{'), /not valid JSON/);
  assert.throws(() => parseSession('{}'), /not a Peeriscope/);
  assert.throws(() => parseSession('{"format":"peeriscope","version":9}'), /version 9/);
  s.peers[0].samples[0].rttMs = '<b>';
  assert.equal(parseSession(JSON.stringify(s)).peers[0].samples[0].rttMs, null);
});

test('maskIps hides addresses but not fingerprints', () => {
  const fp = `a=fingerprint:sha-256 ${Array(32).fill('AB').join(':')}`;
  assert.deepEqual(maskIps({ a: ['192.168.1.20 54321', 'fe80::1', '::ffff:1.2.3.4', 'turn:[2001:db8::7]:3478'], fp }),
    { a: ['192.168.x.x 54321', 'fe80:x::x', ':x::x.2.x.x', 'turn:[2001:x::x]:3478'], fp });
});

test('Prometheus and OTLP output', () => {
  const s = session();
  const push = toPrometheus(s);
  assert.match(push, /^webrtc_rtt_seconds\{origin="https:\/\/meet\.example",peer="0-a"\} 0\.05$/m);
  assert.doesNotMatch(push, /abc-code|EOF/);
  const history = toPrometheus(s, { timestamps: true });
  assert.match(history, /^webrtc_rtt_seconds\{.*\} 0\.05 2$/m);
  assert.ok(history.endsWith('# EOF\n'));
  const metric = toOtlp(s).resourceMetrics[0].scopeMetrics[0].metrics.find((m) => m.name === 'webrtc_rtt_seconds');
  assert.deepEqual(metric.gauge.dataPoints.map((p) => p.timeUnixNano), ['2000000000', '3000000000']);
});

test('CSV defuses formulas', () => {
  const s = session();
  s.peers[0].samples[0].streams[0].implementation = '=HYPERLINK("x")';
  assert.match(toCsv(s), /"'=HYPERLINK\(""x""\)"/);
});

test('parseHeaders', () => {
  assert.deepEqual(parseHeaders('Authorization: Basic a:b\n\n'), { Authorization: 'Basic a:b' });
  assert.throws(() => parseHeaders('oops'), /Name: value/);
});

test('downsample keeps spikes', () => {
  const samples = Array.from({ length: 4000 }, (_, i) => ({ t: i, v: i === 1234 ? 99 : 1 }));
  const out = downsample(samples, ['v'], Math.max);
  assert.ok(out.length <= 400 && out.some((p) => p.v === 99));
});
