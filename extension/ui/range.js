// Period selector. The page and the track window each show one; they share the same choice.
import { el } from './dom.js';
import { duration } from './format.js';

const MIN = 60_000;
const PRESETS = [['1 min', { last: MIN }], ['5 min', { last: 5 * MIN }], ['15 min', { last: 15 * MIN }], ['30 min', { last: 30 * MIN }], ['1 hour', { last: 60 * MIN }], ['All', {}]];
const toInput = (t) => new Date(t - new Date(t).getTimezoneOffset() * MIN).toISOString().slice(0, 19);

export function createRange(containers, onChange) {
  let range = PRESETS[1][1];
  let custom = false;
  let bounds = null; // first and last time available, to prefill the custom fields

  const bars = containers.map((box) => {
    const note = el('span', { className: 'label' });
    const error = el('span', { className: 'error', role: 'alert' });
    const buttons = PRESETS.map(([label, value]) => {
      const button = el('button', { type: 'button', onclick: () => { custom = false; set(value); } }, label);
      return { button, on: () => !custom && range === value };
    });
    const minutes = el('input', { type: 'number', min: 0.1, step: 'any', ariaLabel: 'Minutes to show', oninput: () => { if (minutes.valueAsNumber > 0) set({ last: minutes.valueAsNumber * MIN }); } });
    const [from, to] = ['Show from', 'Show until'].map((ariaLabel) => el('input', {
      type: 'datetime-local', step: 1, ariaLabel,
      onchange: () => {
        const [a, b] = [from, to].map((i) => (i.value ? new Date(i.value).getTime() : null));
        if (a !== null && b !== null && a >= b) { error.textContent = 'The start must be before the end.'; return; }
        minutes.value = '';
        set({ from: a, to: b });
      },
    }));
    const form = el('div', { className: 'custom' }, 'Last ', minutes, ' minutes, or from ', from, ' to ', to, error);
    buttons.push({
      on: () => custom,
      button: el('button', {
        type: 'button',
        onclick: () => {
          custom = true;
          for (const b of bars) {
            b.minutes.value = range.last ? range.last / MIN : '';
            b.from.value = bounds ? toInput(range.from ?? bounds[0]) : '';
            b.to.value = range.to ? toInput(range.to) : '';
          }
          draw();
        },
      }, 'Custom'),
    });
    box.append(el('div', { className: 'switch', role: 'group', ariaLabel: 'Period shown' }, ...buttons.map((b) => b.button)), note, form);
    return { note, error, buttons, form, minutes, from, to };
  });

  function draw() {
    for (const b of bars) {
      b.form.hidden = !custom;
      for (const { button, on } of b.buttons) button.ariaPressed = String(on());
    }
  }
  function set(next) {
    range = next;
    bars.forEach((b) => { b.error.textContent = ''; });
    draw();
    onChange();
  }
  draw();
  return {
    get: () => range,
    /** 'live' starts at 5 minutes, a recording shows everything. */
    reset(live) { custom = false; range = live ? PRESETS[1][1] : PRESETS.at(-1)[1]; draw(); },
    describe(all, shown) {
      bounds = all.length ? [all[0].t, all.at(-1).t] : null;
      const span = (s) => duration(s.length ? s.at(-1).t - s[0].t : 0);
      bars.forEach((b) => { b.note.textContent = all.length ? `Showing ${span(shown)} of ${span(all)} collected` : ''; });
    },
  };
}
