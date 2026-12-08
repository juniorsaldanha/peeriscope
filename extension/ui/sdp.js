// The SDP tab: pick two negotiated descriptions and see what changed.
import { compareSdp, descriptions } from '../core/sdp.js';
import { clock, el } from './dom.js';

export function createSdpView(root, mask) {
  const $ = (name) => root.querySelector(`[data-part="${name}"]`);
  const [from, to] = [$('from'), $('to')];
  let all = []; let peerId = null; let picked = false; let drawn = '';

  function draw() {
    const [a, b] = [from, to].map((s) => all.find((d) => String(d.seq) === s.value));
    const signature = `${peerId} ${a?.seq} ${b?.seq} ${mask('1.2.3.4')}`;
    if (!a || !b || signature === drawn) return;
    drawn = signature;
    const { summary, sections } = compareSdp(a.sdp, b.sdp, a.side === b.side);
    $('changes').replaceChildren(...(summary.length ? summary : [sections.length ? 'Only details changed, see below.' : 'No differences.']).map((s) => el('li', {}, s)));
    $('diff').replaceChildren(...sections.map((s) => {
      const rows = []; let skipped = 0;
      const flush = () => { if (skipped) rows.push(el('span', { className: 'same' }, `${skipped} unchanged line${skipped > 1 ? 's' : ''}`)); skipped = 0; };
      for (const [mark, line] of s.lines) {
        if (mark === ' ') { skipped++; continue; }
        flush();
        rows.push(el(mark === '+' ? 'ins' : 'del', {}, `${mark} ${mask(line)}`));
      }
      flush();
      return el('section', {}, el('h2', {}, s.title), el('div', { className: 'diff' }, ...rows));
    }));
  }
  from.onchange = to.onchange = () => { picked = true; draw(); };

  return (peer) => {
    const next = descriptions(peer.events);
    if (peer.id !== peerId) { picked = false; drawn = ''; all = []; }
    peerId = peer.id;
    $('pick').hidden = next.length < 2;
    $('few').hidden = next.length >= 2;
    if (next.length < 2) { $('changes').replaceChildren(); $('diff').replaceChildren(); return; }
    if (next.at(-1).seq !== all.at(-1)?.seq || next.length !== all.length) {
      all = next;
      const before = [from.value, to.value];
      for (const select of [from, to]) select.replaceChildren(...all.map((d, i) => el('option', { value: d.seq }, `${i + 1}. ${d.side} ${d.type}, ${clock(d.t)}`)));
      // The last two of the same side show what a renegotiation changed. With a single one, compare offer and answer.
      const last = all.at(-1);
      const defaults = [all.findLast((d) => d !== last && d.side === last.side) ?? all.at(-2), last].map((d) => String(d.seq));
      [from.value, to.value] = picked && before.every((v) => all.some((d) => String(d.seq) === v)) ? before : defaults;
    }
    draw();
  };
}
