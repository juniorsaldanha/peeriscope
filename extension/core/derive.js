// Turns two consecutive getStats() snapshots into one compact sample. Pure; input is untrusted page data.

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v) => (typeof v === 'string' ? v.slice(0, 200) : null);
const scale = (v, k) => (num(v) === null ? null : v * k);
const max = (list) => { const v = list.filter((x) => x !== null); return v.length ? Math.max(...v) : null; };
const sum = (list) => { const v = list.filter((x) => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) : null; };

/** Increase of a counter between snapshots; null when unknown or the counter was reset. */
function delta(cur, prev, key) {
  const a = num(cur?.[key]); const b = num(prev?.[key]);
  return a === null || b === null || a < b ? null : a - b;
}
const ratio = (a, b, k = 1) => (a === null || !b ? null : (a / b) * k);

function selectedPair(stats, byId) {
  const transport = stats.find((s) => s.type === 'transport' && s.selectedCandidatePairId);
  const pairs = stats.filter((s) => s.type === 'candidate-pair');
  return byId.get(transport?.selectedCandidatePairId)
    ?? pairs.find((p) => p.selected) // Firefox
    ?? pairs.find((p) => p.nominated && p.state === 'succeeded')
    ?? null;
}

const candidate = (c) => c && ({
  type: str(c.candidateType), address: str(c.address ?? c.ip), port: num(c.port),
  protocol: str(c.protocol), relayProtocol: str(c.relayProtocol), networkType: str(c.networkType),
});

function stream(s, prev, byId, stats, pairRtt) {
  const inbound = s.type === 'inbound-rtp';
  const seconds = (delta(s, prev, 'timestamp') ?? 0) / 1000;
  const rate = (key, k = 1) => (seconds ? ratio(delta(s, prev, key), seconds, k) : null);
  const codec = byId.get(s.codecId);
  const source = byId.get(s.mediaSourceId);
  const out = {
    id: String(s.id), dir: inbound ? 'in' : 'out', kind: s.kind === 'audio' ? 'audio' : 'video',
    ssrc: num(s.ssrc), rid: str(s.rid), codec: str(codec?.mimeType)?.split('/')[1] ?? null,
    kbps: rate(inbound ? 'bytesReceived' : 'bytesSent', 8 / 1000),
    pps: rate(inbound ? 'packetsReceived' : 'packetsSent'),
    nackPerSec: rate('nackCount'), pliPerSec: rate('pliCount'),
    mid: str(s.mid), trackId: str(s.trackIdentifier ?? source?.trackIdentifier),
    audioLevel: num(s.audioLevel ?? source?.audioLevel),
    qp: ratio(delta(s, prev, 'qpSum'), delta(s, prev, inbound ? 'framesDecoded' : 'framesEncoded')),
    keyFrames: delta(s, prev, inbound ? 'keyFramesDecoded' : 'keyFramesEncoded'),
    firPerSec: rate('firCount'),
    retransmittedKbps: rate(inbound ? 'retransmittedBytesReceived' : 'retransmittedBytesSent', 8 / 1000),
    fps: num(s.framesPerSecond), width: num(s.frameWidth), height: num(s.frameHeight),
  };
  if (inbound) {
    const received = delta(s, prev, 'packetsReceived');
    // packetsLost may go down when late packets arrive; that is not loss.
    const lost = num(s.packetsLost) === null || num(prev?.packetsLost) === null ? null : Math.max(0, s.packetsLost - prev.packetsLost);
    const audible = delta(s, prev, 'concealedSamples');
    return {
      ...out,
      rttMs: pairRtt,
      lossPct: lost === null || received === null || lost + received === 0 ? null : (100 * lost) / (lost + received),
      jitterMs: scale(s.jitter, 1000),
      bufferMs: ratio(delta(s, prev, 'jitterBufferDelay'), delta(s, prev, 'jitterBufferEmittedCount'), 1000),
      concealedPct: audible === null ? null
        : ratio(Math.max(0, audible - (delta(s, prev, 'silentConcealedSamples') ?? 0)), delta(s, prev, 'totalSamplesReceived'), 100),
      freezes: delta(s, prev, 'freezeCount'),
      freezeMs: scale(delta(s, prev, 'totalFreezesDuration'), 1000),
      discardedPackets: delta(s, prev, 'packetsDiscarded'),
      droppedFrames: delta(s, prev, 'framesDropped'),
      codecMs: ratio(delta(s, prev, 'totalDecodeTime'), delta(s, prev, 'framesDecoded'), 1000),
      implementation: str(s.decoderImplementation),
    };
  }
  const remote = byId.get(s.remoteId) ?? stats.find((r) => r.type === 'remote-inbound-rtp' && r.localId === s.id);
  return {
    ...out,
    rttMs: scale(remote?.roundTripTime, 1000) ?? pairRtt,
    lossPct: num(remote?.fractionLost) === null ? null : Math.min(100, Math.max(0, remote.fractionLost * 100)),
    jitterMs: scale(remote?.jitter, 1000),
    targetKbps: scale(s.targetBitrate, 1 / 1000),
    sourceFps: num(source?.framesPerSecond), sourceWidth: num(source?.width), sourceHeight: num(source?.height),
    scalabilityMode: str(s.scalabilityMode),
    limitedBy: ['cpu', 'bandwidth', 'other'].includes(s.qualityLimitationReason) ? s.qualityLimitationReason : null,
    codecMs: ratio(delta(s, prev, 'totalEncodeTime'), delta(s, prev, 'framesEncoded'), 1000),
    implementation: str(s.encoderImplementation),
  };
}

function channel(s, prev) {
  const seconds = (delta(s, prev, 'timestamp') ?? 0) / 1000;
  const rate = (key, k = 1) => (seconds ? ratio(delta(s, prev, key), seconds, k) : null);
  return {
    id: num(s.dataChannelIdentifier), label: str(s.label), protocol: str(s.protocol), state: str(s.state),
    inKbps: rate('bytesReceived', 8 / 1000), outKbps: rate('bytesSent', 8 / 1000),
    inMessagesPerSec: rate('messagesReceived'), outMessagesPerSec: rate('messagesSent'),
    messagesReceived: num(s.messagesReceived), messagesSent: num(s.messagesSent),
    bytesReceived: num(s.bytesReceived), bytesSent: num(s.bytesSent), bufferedBytes: num(s.bufferedAmount),
  };
}

/** @returns {object|null} null for the first snapshot: rates need two. */
export function derive(prevStats, stats, t) {
  if (!Array.isArray(prevStats) || !Array.isArray(stats)) return null;
  stats = stats.filter((s) => s && typeof s === 'object');
  const byId = new Map(stats.map((s) => [s.id, s]));
  const prevById = new Map(prevStats.filter(Boolean).map((s) => [s.id, s]));
  const pair = selectedPair(stats, byId);
  const pairRtt = scale(pair?.currentRoundTripTime, 1000);
  const streams = stats
    .filter((s) => s.type === 'inbound-rtp' || s.type === 'outbound-rtp')
    .map((s) => stream(s, prevById.get(s.id), byId, stats, pairRtt));
  const channels = stats.filter((s) => s.type === 'data-channel').map((s) => channel(s, prevById.get(s.id)));
  const data = (key) => sum(channels.map((c) => c[key]));
  const of = (dir, key) => streams.filter((s) => s.dir === dir).map((s) => s[key] ?? null);
  const prevPair = prevById.get(pair?.id);
  const pairSeconds = (delta(pair, prevPair, 'timestamp') ?? 0) / 1000;
  const pairKbps = (key) => (pairSeconds ? ratio(delta(pair, prevPair, key), pairSeconds, 8 / 1000) : null);

  return {
    t: num(t) ?? Date.now(),
    rttMs: pairRtt ?? max(of('out', 'rttMs')),
    // The candidate pair also counts data channels; RTP sums are the fallback.
    inKbps: pairKbps('bytesReceived') ?? sum(of('in', 'kbps')),
    outKbps: pairKbps('bytesSent') ?? sum(of('out', 'kbps')),
    availableOutKbps: scale(pair?.availableOutgoingBitrate, 1 / 1000),
    inLossPct: max(of('in', 'lossPct')), outLossPct: max(of('out', 'lossPct')),
    inJitterMs: max(of('in', 'jitterMs')), outJitterMs: max(of('out', 'jitterMs')),
    inBufferMs: max(of('in', 'bufferMs')),
    dataInKbps: data('inKbps'), dataOutKbps: data('outKbps'),
    dataInMessages: data('inMessagesPerSec'), dataOutMessages: data('outMessagesPerSec'),
    inFps: max(of('in', 'fps')), outFps: max(of('out', 'fps')),
    path: pair && { local: candidate(byId.get(pair.localCandidateId)) ?? null, remote: candidate(byId.get(pair.remoteCandidateId)) ?? null },
    streams,
    channels,
  };
}
