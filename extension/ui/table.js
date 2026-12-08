// History table with a sort button and a filter box on every column.
import { el, clock } from './dom.js';

const MAX_ROWS = 1000;

/**
 * Filter syntax: "> 2", "<= 10", "= 30", "!= cpu", "5..10" or plain text. Several conditions are joined with "and".
 * @returns {(value: any, shown: string) => boolean}
 */
export function parseFilter(input) {
  const number = (s) => (s.trim() === '' ? NaN : Number(s.replace(',', '.')));
  const tests = input.trim().toLowerCase().replace(/(>=|<=|!=|[<>=])\s+/g, '$1').split(/\s+/).filter(Boolean).map((token) => {
    const range = token.match(/^(-?[\d.,]+?)\.\.(-?[\d.,]+)$/);
    if (range) { const [a, b] = [number(range[1]), number(range[2])]; return (v) => Number.isFinite(v) && v >= a && v <= b; }
    const [, op, rest] = token.match(/^(>=|<=|!=|[<>=])(.*)$/) ?? [];
    if (!op) return (v, shown) => shown.toLowerCase().includes(token);
    if (!rest) return () => true; // still typing
    if (op === '=') return (v, shown) => shown.toLowerCase() === rest || Number(shown) === number(rest);
    if (op === '!=') return (v, shown) => shown.toLowerCase() !== rest && Number(shown) !== number(rest);
    const limit = number(rest);
    return (v) => Number.isFinite(v) && { '>': v > limit, '<': v < limit, '>=': v >= limit, '<=': v <= limit }[op];
  });
  return (value, shown) => tests.every((t) => t(value, shown));
}

/** Missing values go last in both directions. */
export function sortRows(rows, key, direction) {
  return [...rows].sort((a, b) => {
    const [x, y] = [a[key] ?? null, b[key] ?? null];
    if (x === null || y === null) return (x === null) - (y === null);
    return direction * (typeof x === 'string' || typeof y === 'string' ? String(x).localeCompare(String(y)) : x - y);
  });
}

/** columns: [{ key, label, digits, text }]; a "t" column with the time is added in front. */
export function createTable(columns) {
  const all = [{ key: 't', label: 'Time' }, ...columns];
  const show = (c, row) => (c.key === 't' ? clock(row.t) : c.text ? row[c.key] ?? '' : Number.isFinite(row[c.key]) ? row[c.key].toFixed(c.digits ?? 0) : '');
  const filters = new Map();
  let sort = { key: 't', direction: -1 };
  let rows = [];

  const body = el('tbody');
  const count = el('span', { role: 'status' });
  const headers = all.map((c) => {
    const button = el('button', {
      type: 'button', title: 'Sort',
      onclick: () => { sort = { key: c.key, direction: sort.key === c.key ? -sort.direction : -1 }; draw(); },
    }, c.label);
    const input = el('input', { type: 'search', placeholder: c.key === 't' ? '12:30' : c.text ? 'text' : '> 0', ariaLabel: `Filter ${c.label}`, oninput: () => { filters.set(c, input.value); draw(); } });
    return { c, input, node: el('th', { scope: 'col', className: c.text || c.key === 't' ? '' : 'n' }, button, input) };
  });
  const clear = el('button', { type: 'button', onclick: () => { filters.clear(); headers.forEach((h) => { h.input.value = ''; }); draw(); } }, 'Clear filters');
  const node = el('div', { className: 'history' },
    el('div', { className: 'history-bar' }, count, clear, el('span', { className: 'hint' }, 'Filter with > 2, < 10, 5..10, != 0 or text. Click a column name to sort.')),
    el('div', { className: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, ...headers.map((h) => h.node))), body)));

  function draw() {
    const tests = [...filters].filter(([, v]) => v.trim()).map(([c, v]) => [c, parseFilter(v)]);
    const matching = sortRows(rows.filter((r) => tests.every(([c, test]) => test(r[c.key], show(c, r)))), sort.key, sort.direction);
    for (const h of headers) h.node.ariaSort = h.c.key !== sort.key ? 'none' : sort.direction > 0 ? 'ascending' : 'descending';
    body.replaceChildren(...matching.slice(0, MAX_ROWS).map((r) => el('tr', {}, ...all.map((c) => el('td', { className: c.text || c.key === 't' ? '' : 'n' }, show(c, r) || '–')))));
    if (!matching.length) body.append(el('tr', {}, el('td', { colSpan: all.length }, rows.length ? 'No rows match these filters.' : 'No data yet.')));
    count.textContent = matching.length > MAX_ROWS ? `First ${MAX_ROWS} of ${matching.length} matching rows` : `${matching.length} of ${rows.length} rows`;
    clear.hidden = !tests.length;
  }
  return { node, update(next) { rows = next.filter((r) => !r.missing); draw(); } };
}
