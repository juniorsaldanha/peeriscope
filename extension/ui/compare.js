// Window that lays two connections over each other: A is the one on the page, B comes from anywhere.
import { METRICS, align, compareMetrics, overlap } from '../core/compare.js';
import { describePeer } from '../core/identity.js';
import { readFile } from '../core/internals.js';
import * as recordings from '../recordings.js';
import { clearHover, createChart } from './chart.js';
import { clock, el } from './dom.js';
import { duration, n } from './format.js';

export function createCompare(dialog, mask) {
  const $ = (name) => dialog.querySelector(`[data-part="${name}"]`);
  const [source, connection, file] = [$('source'), $('connection'), $('file')];
  let byClock = false;
  let a = null; // { session, peer }
  let b = null; // session
  const charts = METRICS.map((m) => createChart({
    title: m.label, unit: m.unit, digits: m.digits, max: m.max, worst: m.high ? Math.min : Math.max, time: (t) => (byClock ? clock(t) : duration(t)),
    series: [{ key: `${m.key} A`, label: 'A', color: '--s3' }, { key: `${m.key} B`, label: 'B', color: '--s4' }],
  }));
  $('charts').append(...charts.map((c) => c.node));

  const title = (peer, session) => `${session.peers.indexOf(peer) + 1}. ${mask(describePeer(peer).name) || 'connection'}, ${peer.state}, opened ${clock(peer.createdAt)}`;
  const second = () => b?.peers.find((p) => p.id === connection.value);

  function draw() {
    const peer = second();
    $('result').hidden = !peer;
    $('none').hidden = Boolean(peer);
    if (!peer) return;
    const [x, y] = [a.peer.samples, peer.samples];
    const together = overlap(x, y);
    byClock &&= together;
    dialog.querySelectorAll('[data-align]').forEach((button) => {
      button.ariaPressed = String((button.dataset.align === 'clock') === byClock);
      button.disabled = button.dataset.align === 'clock' && !together;
    });
    const rows = align(x, y, byClock);
    charts.forEach((c, i) => { c.node.hidden = !rows.some((r) => r[`${METRICS[i].key} A`] !== null || r[`${METRICS[i].key} B`] !== null); if (!c.node.hidden) c.update(rows); });
    const cell = (text, number = true) => el('td', { className: number ? 'n' : '' }, text);
    const th = (text, number = true) => el('th', { className: number ? 'n' : '', scope: 'col' }, text);
    $('table').replaceChildren(el('tr', {}, th('Metric', false), th('A average'), th('B average'), th('Difference'), th('B is', false), th('A 95th percentile'), th('B 95th percentile')),
      ...compareMetrics(x, y).filter((m) => m.a || m.b).map((m) => el('tr', {}, cell(m.unit ? `${m.label}, ${m.unit}` : m.label, false), cell(n(m.a?.avg, m.digits)), cell(n(m.b?.avg, m.digits)),
        cell(m.diff > 0 ? `+${n(m.diff, m.digits)}` : n(m.diff, m.digits)), cell(m.verdict || '–', false), cell(n(m.a?.p95, m.digits)), cell(n(m.b?.p95, m.digits)))));
  }

  function choose(session) {
    b = session;
    const options = (session?.peers ?? []).filter((p) => p.id !== a.peer.id || session !== a.session);
    connection.replaceChildren(...options.map((p) => el('option', { value: p.id }, title(p, session))));
    connection.hidden = !options.length;
    byClock = Boolean(second()) && overlap(a.peer.samples, second().samples); // probably two sides of one call
    draw();
  }
  async function load() {
    $('error').textContent = '';
    try {
      if (source.value === 'file') { choose(null); file.click(); return; }
      choose(source.value === 'this' ? a.session : (await recordings.load(source.value))?.session ?? null);
    } catch (err) { choose(null); $('error').textContent = err.message; }
  }
  source.onchange = load;
  connection.onchange = () => { byClock = overlap(a.peer.samples, second().samples); draw(); };
  $('browse').onclick = () => { source.value = 'file'; file.click(); };
  file.onchange = async () => {
    const [chosen] = file.files;
    file.value = '';
    if (!chosen) return;
    $('error').textContent = '';
    try { choose(await readFile(chosen)); } catch (err) { $('error').textContent = `Could not open ${chosen.name}. ${err.message}`; }
  };
  dialog.querySelectorAll('[data-align]').forEach((button) => { button.onclick = () => { byClock = button.dataset.align === 'clock'; clearHover(); draw(); }; });
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => { clearHover(); a = b = null; });

  /** Compares a snapshot: a live connection goes on behind the window. */
  return async (session, peer) => {
    a = { session: { ...session, peers: [...session.peers] }, peer: { ...peer, samples: [...peer.samples] } };
    $('a').textContent = title(peer, session);
    const stored = (await recordings.list()).filter((r) => r.endedAt);
    source.replaceChildren(...(session.peers.length > 1 ? [el('option', { value: 'this' }, 'Another connection on this page')] : []),
      ...stored.map((r) => el('option', { value: r.id }, `Recording of ${new Date(r.startedAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}`)), el('option', { value: 'file' }, 'A file'));
    dialog.showModal();
    if (source.value === 'file') choose(null); else await load();
  };
}
