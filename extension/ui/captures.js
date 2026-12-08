import { explainCapture } from '../core/capture.js';
import { clock, el } from './dom.js';
import { n } from './format.js';

const STATES = { waiting: ['Waiting for the user', 'warning'], ok: ['Allowed', 'good'], failed: ['Failed', 'critical'], ended: ['Stopped by the device or the user', 'serious'], abandoned: ['Page left before an answer', ''] };
let seenFailures = 0;

export function renderCaptures(box, captures, mask) {
  const failed = captures.filter((c) => c.state === 'failed').length;
  box.hidden = !captures.length;
  if (failed > seenFailures) box.open = true; // a new failure is worth showing; after that the user decides
  seenFailures = failed;
  const signature = JSON.stringify([captures, mask('1.2.3.4')]);
  if (box.dataset.signature === signature) return;
  box.dataset.signature = signature;
  box.querySelector('summary').replaceChildren(el('span', { className: `dot ${failed ? 'critical' : 'good'}` }), el('b', {}, 'Camera, microphone and screen'), `: ${captures.length} request${captures.length === 1 ? '' : 's'}, ${failed || 'none'} failed`);
  const cell = (...content) => el('td', {}, ...content);
  box.querySelector('table').replaceChildren(el('tr', {}, ...['Time', 'Asked for', 'Result', 'Took', 'Detail', 'Constraints'].map((t) => el('th', { scope: 'col' }, t))), ...captures.map((c) => {
    const [label, level] = STATES[c.state];
    const why = c.state === 'failed' ? explainCapture(c) : null;
    return el('tr', {}, cell(clock(c.t)), cell(c.what), cell(el('span', { className: `dot ${level}` }), label), cell(c.ms === null ? '–' : n(c.ms / 1000, 1, ' s')),
      cell(...(why ? [el('b', {}, mask(why.title)), el('p', {}, why.advice)] : [mask(c.tracks.map((t) => `${t.label || t.kind}${t.settings ? ` (${t.settings})` : ''}${t.ended ? ', ended' : ''}`).join('; ')) || '–'])), cell(mask(c.constraints)));
  }));
}
