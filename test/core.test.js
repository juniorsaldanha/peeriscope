import test from 'node:test';
import assert from 'node:assert/strict';
import { derive } from '../extension/core/derive.js';
import { audioScore, videoScore, diagnose, grade } from '../extension/core/quality.js';
import { newSession, ingest, takeChunk, mergeChunk, historyChunks, closeFrame, connectionTime, maskIps, parseSession, closeSilent } from '../extension/core/session.js';
import { cleanIdentity, mergeIdentity, describePeer, sdpTags } from '../extension/core/identity.js';
import { toCsv, toOtlp, toPrometheus, parseHeaders } from '../extension/core/exporters.js';
import { cleanIce, updateIce, pairStatus, candidateStatus } from '../extension/core/ice.js';
import { parseServer, commonPorts, classifyNat, isPrivateV4 } from '../extension/core/servers.js';
import { inRange } from '../extension/core/range.js';
import { listItems, rowsOf } from '../extension/core/items.js';
import { parseFilter, sortRows } from '../extension/ui/table.js';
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
    ingest(s, { t: i * 1000, page: { url: 'https://meet.example/abc-code' }, peers: [{ id: 'a', createdAt: 1, state: 'connected', events: i === 1 ? [{ seq: 1, t: 1, type: 'track', data: '=cmd' }] : [], stats: snapshot(i) }] }, 0);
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

test('resent events, silent peers and replaced frames', () => {
  const s = session(5);
  ingest(s, { t: 6000, peers: [{ id: 'a', state: 'connected', events: [{ seq: 1, t: 1, type: 'track', data: '' }], stats: snapshot(6) }] }, 0);
  assert.equal(s.peers[0].events.length, 1);
  closeFrame(s, 3);
  assert.equal(s.peers[0].state, 'connected');
  closeSilent(s, Date.now() + 60_000);
  assert.equal(s.peers[0].state, 'closed');
});

test('connectionTime spans drops and ends at close', () => {
  const ev = (t, data, type = 'connectionstatechange') => ({ seq: t, t, type, data });
  const peer = { state: 'connected', createdAt: 0, samples: [], events: [ev(1000, 'connecting')] };
  assert.equal(connectionTime(peer, 9000), null);
  peer.events.push(ev(2000, 'connected'), ev(4000, 'disconnected'), ev(5000, 'connected'));
  assert.deepEqual(connectionTime(peer, 9000), { since: 2000, ms: 7000, drops: 1 });
  peer.state = 'closed'; peer.events.push(ev(8000, '', 'close'));
  assert.equal(connectionTime(peer, 99_000).ms, 6000);
});

test('identity: removed items are kept, junk is cleaned, names are found', () => {
  const first = cleanIdentity({ tags: { peerName: 'bob' }, channels: [{ key: '1', label: 'chat', state: 'open' }], tracks: [null, { key: 'in x', dir: 'in', kind: 'audio', trackId: 'x', elements: 'junk' }] });
  const merged = mergeIdentity(first, cleanIdentity({ channels: [{ key: '2', label: 'files', state: 'open' }], tracks: [] }));
  assert.deepEqual(merged.channels.map((c) => [c.label, c.state]), [['chat', 'closed'], ['files', 'open']]);
  assert.equal(merged.tracks[0].state, 'removed');
  assert.deepEqual(describePeer({ identity: merged }), { name: 'bob', content: '1 audio, 2 data' });
  assert.deepEqual(sdpTags([{ type: 'setRemoteDescription', data: 'offer\r\no=carol 1 2 IN IP4 0.0.0.0\r\ns=-\r\na=ssrc:5 cname:cam1\r\na=ssrc:6 cname:cam1\r\n' }]),
    [['Remote SDP origin user', 'carol'], ['Remote SDP CNAME', 'cam1']]);
});

test('data channels are measured and exported', () => {
  const dc = (i) => [{ id: 'D', type: 'data-channel', label: 'chat', dataChannelIdentifier: 1, timestamp: i * 1000, messagesSent: i * 5, bytesSent: i * 1000, messagesReceived: 0, bytesReceived: 0, bufferedAmount: 7 }];
  const s = newSession();
  for (const i of [1, 2]) ingest(s, { t: i * 1000, peers: [{ id: 'a', state: 'connected', stats: dc(i) }] }, 0);
  assert.equal(s.peers[0].samples[0].dataOutKbps, 8);
  assert.equal(s.peers[0].samples[0].channels[0].outMessagesPerSec, 5);
  assert.match(toPrometheus(s), /webrtc_data_channel_buffered_bytes\{.*channel="chat",channel_id="1"\} 7/);
  assert.match(toCsv(s), /chat/);
  assert.deepEqual(parseSession(JSON.stringify(s)).peers[0].samples[0].channels, s.peers[0].samples[0].channels);
});

test('items list streams, channels and tracks without data, and keep ended ones', () => {
  const s = session(4); const [peer] = s.peers;
  peer.samples.at(-1).streams = peer.samples.at(-1).streams.filter((x) => x.dir === 'out');
  peer.identity = cleanIdentity({ tracks: [{ key: 'out z', dir: 'out', kind: 'video', trackId: 'z', label: 'cam' }], channels: [{ key: '1', id: 2, label: 'chat', state: 'open' }] });
  const items = listItems(peer);
  assert.deepEqual(items.map((i) => [i.type, i.active, Boolean(i.last)]), [['audio', false, true], ['video', true, true], ['video', true, false], ['data', true, false]]);
  const rows = rowsOf(peer, items[0]);
  assert.equal(rows.at(-1).missing, true);
  assert.equal(rows[0].lossPct, 10);
});

test('table filters and sorting', () => {
  const hit = (filter, v, shown = String(v)) => parseFilter(filter)(v, shown);
  assert.ok(hit('> 2', 3) && !hit('> 2', 2) && hit('>=2 <5', 2) && !hit('>=2 <5', 5));
  assert.ok(hit('5..10', 7) && !hit('5..10', 11) && hit('> 2,5', 2.6) && hit('0.5..1.5', 1));
  assert.ok(hit('=30', 29.7, '30') && hit('!=0', 1) && !hit('!=0', 0) && hit('>', 1) && hit('', null, ''));
  assert.ok(!hit('>0', null, '') && !hit('<5', undefined, '') && hit('CPU', 'cpu') && hit('=cpu', 'cpu') && !hit('!=cpu', 'cpu'));
  assert.deepEqual(sortRows([{ v: 1 }, { v: null }, { v: 10 }, { v: 2 }], 'v', -1).map((r) => r.v), [10, 2, 1, null]);
  assert.deepEqual(sortRows([{ v: 1 }, {}, { v: 10 }], 'v', 1).map((r) => r.v), [1, 10, undefined]);
});

test('ICE history keeps failed and dropped pairs', () => {
  const ice = cleanIce();
  const c = (id, side) => ({ id, type: `${side}-candidate`, candidateType: 'host', address: '10.0.0.1', port: 5 });
  const pair = (id, r, state, extra) => ({ id, type: 'candidate-pair', localCandidateId: 'L', remoteCandidateId: r, state, requestsSent: 3, ...extra });
  const base = [c('L', 'local'), c('A', 'remote'), c('B', 'remote'), c('X', 'remote')];
  assert.equal(updateIce(ice, [...base, pair('1', 'A', 'in-progress'), pair('2', 'B', 'in-progress')], 1), true);
  updateIce(ice, [...base, { type: 'transport', selectedCandidatePairId: '2' }, pair('1', 'A', 'in-progress'), pair('2', 'B', 'succeeded', { currentRoundTripTime: 0.02 })], 2);
  assert.equal(updateIce(ice, [...base, { type: 'transport', selectedCandidatePairId: '2' }, pair('2', 'B', 'succeeded', { bytesSent: 9 })], 3), true);
  assert.equal(updateIce(ice, [...base, { type: 'transport', selectedCandidatePairId: '2' }, pair('2', 'B', 'succeeded', { bytesSent: 10 })], 4), false);
  assert.deepEqual(ice.pairs.map((p) => pairStatus(p).label), ['Failed', 'Connected']);
  assert.deepEqual(ice.pairs[0].history.map((h) => h.state), ['in-progress', 'dropped']);
  assert.equal(ice.pairs[1].rttMs, 20);
  const result = (id) => candidateStatus(ice, ice.candidates.find((x) => x.id === id)).label;
  assert.deepEqual(['L', 'A', 'B', 'X'].map(result), ['Connected', 'Failed', 'Connected', 'Not tried']);
  assert.deepEqual(cleanIce(JSON.parse(JSON.stringify(ice))), ice);
});

test('server addresses', () => {
  assert.deepEqual(parseServer('turns:turn.example.com'), { scheme: 'turns', host: 'turn.example.com', port: 5349, transport: 'tcp', turn: true });
  assert.equal(parseServer('stun:[2001:db8::1]:19302').port, 19302);
  for (const bad of ['turn.example.com', 'turn:a:99999', 'http://x', 'turn:a?transport=sctp']) assert.throws(() => parseServer(bad), /not a server address/);
  for (const url of commonPorts('h', true)) parseServer(url);
  assert.equal(commonPorts('h', false).some((u) => u.startsWith('turn')), false);
});

test('NAT classification', () => {
  assert.deepEqual(['10.1.1.1', '172.20.0.1', '100.96.0.1', '172.32.0.1', '100.128.0.1', '8.8.8.8'].map(isPrivateV4), [true, true, true, false, false, false]);
  const type = (f) => classifyNat({ answered: 2, silent: false, mapped: ['a:1'], stranger: null, samePeer: null, ...f }).type;
  assert.equal(type({ mapped: ['a:1', 'a:2'] }), 'symmetric');
  assert.equal(type({ stranger: true }), 'full-cone');
  assert.equal(type({ stranger: false, samePeer: true }), 'address-restricted');
  assert.equal(type({ stranger: false, samePeer: false }), 'port-restricted');
  assert.equal(type({}), 'cone');
  assert.equal(type({ answered: 1 }), 'unknown');
  assert.equal(type({ answered: 0, mapped: [], silent: true }), 'blocked');
  assert.equal(type({ answered: 0, mapped: [] }), 'open');
});

test('periods', () => {
  const samples = [0, 10, 20, 30].map((t) => ({ t }));
  const times = (r) => inRange(samples, r).map((s) => s.t);
  assert.deepEqual(times({ last: 10 }), [20, 30]);
  assert.deepEqual(times({ from: 5, to: 20 }), [10, 20]);
  assert.deepEqual(times({ from: null, to: 15 }), [0, 10]);
  assert.deepEqual(times({ from: 25, to: null }), [30]);
  assert.deepEqual(times({ from: 40, to: 50 }), []);
  assert.equal(times({}).length, 4);
  assert.deepEqual(inRange([], { last: 1 }), []);
});

test('a window rebuilds the history and ignores what it already has', () => {
  const s = session(450); const copy = newSession();
  for (const peers of historyChunks(s)) mergeChunk(copy, JSON.parse(JSON.stringify(peers)));
  assert.equal(copy.peers[0].samples.length, 449);
  const again = (i) => ingest(copy, { t: i * 1000, peers: [{ id: 'a', state: 'connected', stats: snapshot(i) }] }, 0);
  again(450); assert.equal(copy.peers[0].samples.length, 449);
  again(451); assert.equal(copy.peers[0].samples.length, 450);
  assert.equal(copy.peers[0].samples.at(-1).inKbps, 1000);
});

test('live view is bounded, a recording rebuilt from chunks is not', () => {
  assert.equal(session(7300).peers[0].samples.length, 7200);
  const cursor = newSession(); const rebuilt = newSession();
  for (let i = 1; i <= 700; i++) {
    ingest(cursor, { t: i * 1000, peers: [{ id: 'a', state: 'connected', events: i % 100 ? [] : [{ seq: i, t: i, type: 'track', data: '' }], stats: snapshot(i) }] }, 0);
    mergeChunk(rebuilt, structuredClone(takeChunk(cursor)));
  }
  closeFrame(cursor, 0);
  mergeChunk(rebuilt, takeChunk(cursor, true));
  const [peer] = rebuilt.peers;
  assert.equal(peer.samples.length, 699);
  assert.deepEqual(peer.events.map((e) => e.seq), [100, 200, 300, 400, 500, 600, 700]);
  assert.equal(peer.state, 'closed');
  assert.equal(peer.lastStats.length, snapshot(1).length);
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
