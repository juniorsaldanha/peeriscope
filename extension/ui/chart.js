// Small SVG time-series chart: gaps for missing data, crosshair tooltip, arrow-key access.
import { el, svg, clock } from './dom.js';

const W = 480; const H = 170; const L = 50; const R = 8; const T = 8; const B = 20;
const MAX_POINTS = 400;

// The hovered time is shared, so every chart on the page shows the same moment.
let hover = null;
const crosshairs = [];
export const clearHover = () => setHover(null);
export function setHover(t) { hover = t; crosshairs.forEach((show) => show()); }

function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 4, 5, 10].find((m) => m * p >= v) * p;
}

/** Long recordings: one point per bucket, keeping the worst value so spikes stay visible. */
export function downsample(samples, keys, worst, limit = MAX_POINTS) {
  const size = Math.ceil(samples.length / limit) || 1;
  const out = [];
  for (let i = 0; i < samples.length; i += size) {
    const bucket = samples.slice(i, i + size);
    const point = { t: bucket[0].t };
    for (const k of keys) {
      const v = bucket.map((s) => s[k]).filter(Number.isFinite);
      point[k] = v.length ? worst(...v) : null;
    }
    out.push(point);
  }
  return out;
}

/** series: [{ key, label, color }] (color is a CSS variable name) */
export function createChart({ title, unit, series, digits = 0, worst = Math.max, max, time = clock }) {
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', tabindex: 0 });
  const tip = el('div', { className: 'tip', hidden: true });
  const key = (s) => { const k = el('span', { className: 'key' }); k.style.background = `var(${s.color})`; return k; };
  const legend = series.length > 1 ? el('span', { className: 'legend' }, ...series.map((s) => el('span', {}, key(s), s.label))) : null;
  const node = el('figure', {}, el('figcaption', {}, el('span', {}, unit ? `${title} (${unit})` : title), legend), root, tip);

  let points = []; let marks = []; let x = () => L;

  function showHover() {
    root.querySelector('.cross')?.remove();
    const p = hover === null ? null : points.reduce((a, b) => (Math.abs(b.t - hover) < Math.abs(a.t - hover) ? b : a), points[0]);
    tip.hidden = !p;
    if (!p) return;
    root.append(svg('line', { class: 'cross', x1: x(p.t), x2: x(p.t), y1: T, y2: H - B }));
    // Marks are thin, so any within a few pixels counts.
    const reach = Math.max(1000, (points.at(-1).t - points[0].t) * 0.012);
    const near = marks.filter((m) => Math.abs(m.t - hover) <= reach).slice(0, 4);
    tip.replaceChildren(time(p.t), ...near.map((m) => el('div', {}, el('span', { className: `dot ${m.level}` }), el('b', {}, m.label))), ...series.map((s) => el('div', {}, key(s), el('b', {}, p[s.key] === null ? 'no data' : `${p[s.key].toFixed(digits)} ${unit}`), ` ${s.label}`)));
    // Beside the crosshair, on the side with more room, and never outside the chart.
    const at = root.getBoundingClientRect().left - node.getBoundingClientRect().left + (x(p.t) / W) * root.getBoundingClientRect().width;
    const wanted = x(p.t) / W < 0.5 ? at + 10 : at - tip.offsetWidth - 10;
    tip.style.left = `${Math.max(4, Math.min(wanted, node.clientWidth - tip.offsetWidth - 4))}px`;
  }

  crosshairs.push(showHover);

  root.addEventListener('pointermove', (e) => {
    if (!points.length) return;
    const box = root.getBoundingClientRect();
    const ratio = ((e.clientX - box.left) / box.width * W - L) / (W - L - R);
    setHover(points[0].t + Math.min(1, Math.max(0, ratio)) * (points.at(-1).t - points[0].t));
  });
  const leave = () => setHover(null);
  root.addEventListener('pointerleave', leave);
  root.addEventListener('blur', leave);
  root.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step || !points.length) return;
    e.preventDefault();
    const i = hover === null ? points.length : points.findIndex((p) => p.t >= hover);
    setHover(points[Math.min(points.length - 1, Math.max(0, i + step))].t);
  });

  /** happened: [{ t, label, level }], drawn as vertical lines */
  function update(samples, happened = []) {
    points = downsample(samples, series.map((s) => s.key), worst);
    const top = max ?? niceMax(points.reduce((m, p) => Math.max(m, ...series.map((s) => p[s.key] ?? 0)), 0));
    const t0 = points[0]?.t ?? 0; const t1 = points.at(-1)?.t ?? 1;
    x = (t) => L + ((t - t0) / (t1 - t0 || 1)) * (W - L - R);
    const y = (v) => H - B - (Math.min(v, top) / top) * (H - T - B);
    marks = happened.filter((m) => m.t >= t0 && m.t <= t1);
    root.replaceChildren();
    for (const m of marks) root.append(svg('line', { class: 'mark', x1: x(m.t), x2: x(m.t), y1: T, y2: H - B }), svg('circle', { class: `mark ${m.level}`, cx: x(m.t), cy: T, r: 4 }));
    for (const f of [0, 0.5, 1]) {
      const v = top * f;
      root.append(
        svg('line', { class: f ? 'grid' : 'axis', x1: L, x2: W - R, y1: y(v), y2: y(v) }),
        svg('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end' }, v >= 10_000 ? v >= 1e6 ? `${+(v / 1e6).toFixed(1)}M` : `${+(v / 1000).toFixed(1)}K` : String(+v.toFixed(2))),
      );
    }
    if (points.length > 1) {
      root.append(svg('text', { x: L, y: H - 5 }, time(t0)), svg('text', { x: W - R, y: H - 5, 'text-anchor': 'end' }, time(t1)));
    }
    const latest = [];
    for (const s of series) {
      let d = ''; let pen = false;
      for (const p of points) {
        const v = p[s.key];
        if (v === null) { pen = false; continue; }
        // "h0" makes a lone point between gaps visible as a dot.
        d += pen ? `L${x(p.t).toFixed(1)} ${y(v).toFixed(1)}` : `M${x(p.t).toFixed(1)} ${y(v).toFixed(1)}h0`;
        pen = true;
      }
      if (d) root.append(svg('path', { d, style: `stroke:var(${s.color})` }));
      latest.push(`${s.label} ${points.at(-1)?.[s.key]?.toFixed(digits) ?? 'no data'}`);
    }
    if (!root.querySelector('path')) root.append(svg('text', { x: (W + L) / 2, y: H / 2 - 8, 'text-anchor': 'middle' }, 'No data'));
    root.setAttribute('aria-label', `${title}, latest: ${latest.join(', ')} ${unit}`);
    showHover();
  }
  return { node, update };
}
