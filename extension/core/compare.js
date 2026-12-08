// Puts two connections on one time axis, for two recordings or the two sides of one call.
import { summarize } from './quality.js';

export const METRICS = [
  { key: 'score', label: 'Quality score', unit: '', digits: 1, high: true, max: 5 }, { key: 'rttMs', label: 'Round-trip time', unit: 'ms', digits: 0 },
  { key: 'inKbps', label: 'Receiving', unit: 'kbps', digits: 0, high: true, neutral: true }, { key: 'outKbps', label: 'Sending', unit: 'kbps', digits: 0, high: true, neutral: true },
  { key: 'inLossPct', label: 'Loss receiving', unit: '%', digits: 1 }, { key: 'outLossPct', label: 'Loss sending', unit: '%', digits: 1 },
  { key: 'inJitterMs', label: 'Jitter receiving', unit: 'ms', digits: 1 }, { key: 'inBufferMs', label: 'Jitter buffer delay', unit: 'ms', digits: 0 },
  { key: 'inFps', label: 'Frame rate receiving', unit: 'fps', digits: 0, high: true }, { key: 'outFps', label: 'Frame rate sending', unit: 'fps', digits: 0, high: true },
];
const STEP = 2000; // polls are a little over a second apart, so every step holds at least one

export const overlap = (a, b) => Boolean(a.length && b.length) && a[0].t <= b.at(-1).t && b[0].t <= a.at(-1).t;

/** Rows { t, 'score A', 'score B', … }. byClock: real time; otherwise time since the first sample of each. */
export function align(a, b, byClock) {
  const rows = new Map();
  for (const [name, samples] of [['A', a], ['B', b]]) {
    for (const s of samples) {
      const t = Math.floor((s.t - (byClock ? 0 : samples[0].t)) / STEP) * STEP;
      if (!rows.has(t)) rows.set(t, { t, ...Object.fromEntries(METRICS.flatMap((m) => [[`${m.key} A`, null], [`${m.key} B`, null]])) });
      for (const m of METRICS) if (Number.isFinite(s[m.key])) rows.get(t)[`${m.key} ${name}`] = s[m.key];
    }
  }
  return [...rows.values()].sort((x, y) => x.t - y.t);
}

/** Averages and 95th percentiles side by side. verdict says whether B is better than A; more bitrate is not better by itself. */
export const compareMetrics = (a, b) => METRICS.map((m) => {
  const [x, y] = [a, b].map((samples) => summarize(samples.map((s) => s[m.key])));
  const diff = x && y ? y.avg - x.avg : null;
  const same = diff !== null && Math.abs(diff) < Math.max(0.5 * 10 ** -m.digits, Math.abs(x.avg) * 0.02);
  return { ...m, a: x, b: y, diff, verdict: diff === null ? '' : same ? 'about the same' : m.neutral ? (diff > 0 ? 'higher' : 'lower') : diff > 0 === Boolean(m.high) ? 'better' : 'worse' };
});
