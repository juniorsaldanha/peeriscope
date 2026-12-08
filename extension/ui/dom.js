export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
}
export function svg(tag, attrs = {}, text) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}
export const clock = (t) => new Date(t).toLocaleTimeString([], { hour12: false });

/** Updates a list in place, so focus and half-finished clicks survive the one-second refresh. */
export function sync(container, items, create, update) {
  const old = new Map([...container.children].map((node) => [node.dataset.key, node]));
  items.forEach((item, i) => {
    let node = old.get(item.key);
    if (!node) { node = create(item); node.dataset.key = item.key; }
    old.delete(item.key);
    update(node, item);
    if (container.children[i] !== node) container.insertBefore(node, container.children[i] ?? null);
  });
  old.forEach((node) => node.remove());
}

const ICONS = {
  audio: 'M8 2a2 2 0 0 0-2 2v4a2 2 0 0 0 4 0V4a2 2 0 0 0-2-2zM3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.5',
  video: 'M2 4.5h8v7H2zM10 7l4-2.2v6.4L10 9',
  trash: 'M2.5 4.5h11M6 4.5v-2h4v2M4 4.5l.7 9h6.6l.7-9M6.7 7v4M9.3 7v4',
  data: 'M2 5.5h11M10 2.5l3 3-3 3M14 10.5H3M6 7.5l-3 3 3 3',
};
export function icon(type) {
  const root = svg('svg', { viewBox: '0 0 16 16', class: 'icon', 'aria-hidden': 'true' });
  root.append(svg('path', { d: ICONS[type] }));
  return root;
}

/** A bare trend line; the numbers are next to it and in the item's window. */
export function sparkline(values, color) {
  const root = svg('svg', { viewBox: '0 0 120 28', class: 'spark', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  const top = values.reduce((m, v) => Math.max(m, v ?? 0), 0) || 1;
  let d = ''; let pen = false;
  values.forEach((v, i) => {
    if (!Number.isFinite(v)) { pen = false; return; }
    d += `${pen ? 'L' : 'M'}${((i / Math.max(1, values.length - 1)) * 120).toFixed(1)} ${(26 - (v / top) * 24).toFixed(1)}`;
    pen = true;
  });
  root.append(svg('path', { d, style: `stroke:var(${color})`, 'vector-effect': 'non-scaling-stroke' }));
  return root;
}
