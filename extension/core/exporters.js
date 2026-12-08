// File formats and live push targets. To add a push target, add an entry to `targets`.
import { describePeer, trackName } from './identity.js';

const PEER_METRICS = [
  ['webrtc_quality_score', '', 'Estimated quality, 1 (bad) to 5 (excellent)', (s) => s.score],
  ['webrtc_rtt_seconds', 's', 'Round-trip time', (s) => s.rttMs, 1 / 1000],
  ['webrtc_receive_bits_per_second', 'bit/s', 'Received bitrate', (s) => s.inKbps, 1000],
  ['webrtc_send_bits_per_second', 'bit/s', 'Sent bitrate', (s) => s.outKbps, 1000],
  ['webrtc_available_send_bits_per_second', 'bit/s', 'Estimated available uplink', (s) => s.availableOutKbps, 1000],
];
const STREAM_METRICS = [
  ['webrtc_stream_bits_per_second', 'bit/s', 'Stream bitrate', (s) => s.kbps, 1000],
  ['webrtc_stream_packet_loss_ratio', '1', 'Packet loss, 0 to 1', (s) => s.lossPct, 1 / 100],
  ['webrtc_stream_jitter_seconds', 's', 'Interarrival jitter', (s) => s.jitterMs, 1 / 1000],
  ['webrtc_stream_jitter_buffer_seconds', 's', 'Jitter buffer delay', (s) => s.bufferMs, 1 / 1000],
  ['webrtc_stream_frames_per_second', '1/s', 'Video frame rate', (s) => s.fps],
  ['webrtc_stream_frame_height_pixels', 'px', 'Video frame height', (s) => s.height],
];

const CHANNEL_METRICS = [
  ['webrtc_data_channel_receive_bits_per_second', 'bit/s', 'Data channel received bitrate', (c) => c.inKbps, 1000],
  ['webrtc_data_channel_send_bits_per_second', 'bit/s', 'Data channel sent bitrate', (c) => c.outKbps, 1000],
  ['webrtc_data_channel_receive_messages_per_second', '1/s', 'Data channel messages received', (c) => c.inMessagesPerSec],
  ['webrtc_data_channel_send_messages_per_second', '1/s', 'Data channel messages sent', (c) => c.outMessagesPerSec],
  ['webrtc_data_channel_buffered_bytes', 'By', 'Data waiting to be sent', (c) => c.bufferedBytes],
];

const origin = (url) => { try { return new URL(url).origin; } catch { return ''; } };

/** Metric families with their points. `latest` keeps one point per series. */
export function families(session, { latest = false } = {}) {
  const rows = session.peers.flatMap((p) => {
    const samples = latest ? (p.state === 'closed' ? [] : p.samples.slice(-1)) : p.samples;
    // Only the origin: paths can contain meeting codes.
    return samples.map((s) => ({ s, labels: { origin: origin(p.url), peer: p.id } }));
  });
  const point = (value, k = 1) => (Number.isFinite(value) ? value * k : null);
  const build = (defs, expand) => defs.map(([name, unit, help, get, k]) => ({
    name, unit, help,
    points: rows.flatMap((r) => expand(r).map(({ source, labels }) => ({ t: r.s.t, labels, value: point(get(source), k) })))
      .filter((p) => p.value !== null),
  }));
  return [
    ...build(PEER_METRICS, (r) => [{ source: r.s, labels: r.labels }]),
    ...build(STREAM_METRICS, (r) => r.s.streams.map((x) => ({
      source: x, labels: { ...r.labels, stream: x.id, direction: x.dir, kind: x.kind, codec: x.codec ?? '', mid: x.mid ?? '' },
    }))),
    ...build(CHANNEL_METRICS, (r) => (r.s.channels ?? []).map((c) => ({ source: c, labels: { ...r.labels, channel: c.label ?? '', channel_id: c.id ?? '' } }))),
  ].filter((f) => f.points.length);
}

const escapeLabel = (v) => String(v).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');

/** Prometheus text. With timestamps it is OpenMetrics, for `promtool tsdb create-blocks-from openmetrics`. */
export function toPrometheus(session, { timestamps = false } = {}) {
  const lines = families(session, { latest: !timestamps }).flatMap((f) => {
    const series = new Map(); // OpenMetrics wants each series' points together
    for (const p of f.points) {
      const key = Object.entries(p.labels).map(([k, v]) => `${k}="${escapeLabel(v)}"`).join(',');
      if (!series.has(key)) series.set(key, []);
      series.get(key).push(`${f.name}{${key}} ${p.value}${timestamps ? ` ${p.t / 1000}` : ''}`);
    }
    return [`# HELP ${f.name} ${f.help}`, `# TYPE ${f.name} gauge`, ...[...series.values()].flat()];
  });
  return `${lines.join('\n')}\n${timestamps ? '# EOF\n' : ''}`;
}

const attributes = (o) => Object.entries(o).map(([key, v]) => ({ key, value: { stringValue: String(v) } }));

export function toOtlp(session, options) {
  return {
    resourceMetrics: [{
      resource: { attributes: attributes({ 'service.name': 'peeriscope', 'user_agent.original': session.userAgent }) },
      scopeMetrics: [{
        scope: { name: 'peeriscope' },
        metrics: families(session, options).map((f) => ({
          name: f.name, unit: f.unit, description: f.help,
          gauge: { dataPoints: f.points.map((p) => ({ timeUnixNano: `${Math.round(p.t)}000000`, asDouble: p.value, attributes: attributes(p.labels) })) },
        })),
      }],
    }],
  };
}

const CSV_PEER = ['score', 'rttMs', 'inKbps', 'outKbps', 'availableOutKbps'];
const CSV_CHANNEL = ['id', 'label', 'protocol', 'state', 'inKbps', 'outKbps', 'inMessagesPerSec', 'outMessagesPerSec', 'messagesReceived', 'messagesSent', 'bytesReceived', 'bytesSent', 'bufferedBytes'];
const CSV_STREAM = ['id', 'mid', 'trackId', 'name', 'dir', 'kind', 'codec', 'rid', 'kbps', 'pps', 'lossPct', 'jitterMs', 'bufferMs', 'concealedPct', 'fps', 'width', 'height', 'freezes', 'droppedFrames', 'nackPerSec', 'pliPerSec', 'limitedBy', 'codecMs', 'implementation', 'audioLevel', 'qp', 'keyFrames', 'firPerSec', 'retransmittedKbps', 'targetKbps', 'freezeMs', 'discardedPackets', 'sourceFps', 'sourceWidth', 'sourceHeight', 'scalabilityMode'];
/** Quotes when needed and defuses spreadsheet formulas coming from page-controlled strings. */
function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function toCsv(session) {
  const rows = [['time', 'peer', 'peer_name', ...CSV_PEER, ...CSV_STREAM.map((k) => `stream_${k}`), ...CSV_CHANNEL.map((k) => `channel_${k}`)]];
  for (const p of session.peers) {
    const { name } = describePeer(p);
    const names = new Map(p.identity.tracks.map((t) => [t.trackId, trackName(t)]));
    for (const s of p.samples) {
      const row = (x, c) => rows.push([new Date(s.t).toISOString(), p.id, name, ...CSV_PEER.map((k) => s[k]), ...CSV_STREAM.map((k) => x[k]), ...CSV_CHANNEL.map((k) => c[k])]);
      for (const x of s.streams) row({ ...x, name: names.get(x.trackId) }, {});
      for (const c of s.channels ?? []) row({}, c);
      if (!s.streams.length && !s.channels?.length) row({}, {});
    }
  }
  return `${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

const trim = (url) => url.replace(/\/+$/, '');
const groupUrl = (url, session) => `${trim(url)}/metrics/job/peeriscope/instance/${session.startedAt}`;

/** Live push targets. `request` and `cleanup` return fetch arguments. */
export const targets = {
  otlp: {
    label: 'OpenTelemetry (OTLP/HTTP)',
    hint: 'Full metrics URL. Collector: http://localhost:4318/v1/metrics. Prometheus 3: http://localhost:9090/api/v1/otlp/v1/metrics',
    placeholder: 'http://localhost:4318/v1/metrics',
    request: (url, session) => [url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(toOtlp(session, { latest: true })) }],
  },
  pushgateway: {
    label: 'Prometheus Pushgateway',
    hint: 'Base URL of the Pushgateway that Prometheus scrapes.',
    placeholder: 'http://localhost:9091',
    request: (url, session) => [groupUrl(url, session), { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: toPrometheus(session) }],
    // A Pushgateway serves the last value forever unless the group is deleted.
    cleanup: (url, session) => [groupUrl(url, session), { method: 'DELETE', keepalive: true }],
  },
};

/** "Name: value" per line. Throws on malformed lines so typos are not silently dropped. */
export function parseHeaders(raw) {
  return Object.fromEntries(raw.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const i = l.indexOf(':');
    if (i < 1) throw new Error(`Header "${l}" must look like "Name: value".`);
    return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
  }));
}
