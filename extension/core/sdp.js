// Reads negotiations out of the connection log and explains what changed between two of them.

/** Every description that was applied, oldest first: { seq, t, side, type, sdp }. */
export const descriptions = (events) => events.filter((e) => /^set(Local|Remote)Description$/.test(e.type) && e.data.includes('\n')).map((e) => {
  const cut = e.data.indexOf('\n');
  return { seq: e.seq, t: e.t, side: e.type === 'setLocalDescription' ? 'Local' : 'Remote', type: e.data.slice(0, cut), sdp: e.data.slice(cut + 1) };
});

export const ufrag = (sdp) => sdp.match(/^a=ice-ufrag:(.+)$/m)?.[1].trim() ?? null;

/** Session part first, then one entry per m-line. */
function sections(sdp) {
  const parts = sdp.split(/\r?\n/).filter(Boolean).reduce((all, line) => { if (line.startsWith('m=')) all.push([]); all.at(-1).push(line); return all; }, [[]]);
  const keys = new Set();
  return parts.map((lines, i) => {
    const find = (re) => lines.map((l) => l.match(re)?.[1]).find(Boolean);
    const kind = find(/^m=(\w+)/);
    let key = i ? `mid ${find(/^a=mid:(.+)/) ?? i - 1}` : 'session';
    while (keys.has(key)) key += ' (repeated)';
    keys.add(key);
    const names = new Map(lines.map((l) => l.match(/^a=rtpmap:(\d+) ([^/]+)/)).filter(Boolean).map((m) => [m[1], m[2]]));
    const payloads = lines[0]?.match(/^m=\w+ \S+ \S+ (.*)/)?.[1].split(' ') ?? [];
    return {
      key, lines, title: i ? `${kind}, ${key}` : 'Session', rejected: / 0 /.test(lines[0]?.match(/^m=\w+( \d+ )/)?.[1] ?? '') && !lines.includes('a=bundle-only'),
      direction: lines.find((l) => /^a=(sendrecv|sendonly|recvonly|inactive)$/.test(l))?.slice(2) ?? null,
      codecs: [...new Set(payloads.map((p) => names.get(p)).filter((c) => c && !/^(rtx|red|ulpfec|flexfec.*|telephone-event|CN)$/i.test(c)))],
    };
  });
}

/** Longest common subsequence diff. Returns [' ' | '-' | '+', line] pairs. */
export function diffLines(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a.at(-1 - end) === b.at(-1 - end)) end++;
  const x = a.slice(start, a.length - end); const y = b.slice(start, b.length - end);
  const width = y.length + 1;
  const size = new Uint16Array((x.length + 1) * width);
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) size[i * width + j] = x[i] === y[j] ? size[(i + 1) * width + j + 1] + 1 : Math.max(size[(i + 1) * width + j], size[i * width + j + 1]);
  const out = a.slice(0, start).map((l) => [' ', l]);
  let i = 0; let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) { out.push([' ', x[i]]); i++; j++; }
    else if (j >= y.length || (i < x.length && size[(i + 1) * width + j] >= size[i * width + j + 1])) out.push(['-', x[i++]]);
    else out.push(['+', y[j++]]);
  }
  return [...out, ...a.slice(a.length - end).map((l) => [' ', l])];
}

/** @returns {{ summary: string[], sections: { title, lines }[] }} only sections that differ */
export function compareSdp(before, after, sameSide = true) {
  const [a, b] = [before, after].map(sections);
  const summary = [];
  const [oldFrag, newFrag] = [before, after].map(ufrag);
  if (sameSide && oldFrag && newFrag && oldFrag !== newFrag) summary.push('ICE restart: the ICE credentials changed.');
  const changed = [];
  for (const key of new Set([...a, ...b].map((s) => s.key))) {
    const [x, y] = [a, b].map((list) => list.find((s) => s.key === key));
    const { title } = y ?? x;
    if (!x) summary.push(`${title}: added${y.direction ? `, ${y.direction}` : ''}.`);
    else if (!y) summary.push(`${title}: removed.`);
    else {
      if (x.rejected !== y.rejected) summary.push(`${title}: ${y.rejected ? 'stopped or rejected' : 'turned on again'}.`);
      if (x.direction !== y.direction) summary.push(`${title}: direction changed from ${x.direction ?? 'unset'} to ${y.direction ?? 'unset'}.`);
      const gone = x.codecs.filter((c) => !y.codecs.includes(c)); const added = y.codecs.filter((c) => !x.codecs.includes(c));
      if (gone.length) summary.push(`${title}: codecs removed: ${gone.join(', ')}.`);
      if (added.length) summary.push(`${title}: codecs added: ${added.join(', ')}.`);
      if (x.codecs.length && y.codecs.length && x.codecs[0] !== y.codecs[0]) summary.push(`${title}: preferred codec changed from ${x.codecs[0]} to ${y.codecs[0]}.`);
    }
    const lines = diffLines(x?.lines ?? [], y?.lines ?? []);
    // The version in the origin line changes every time and means nothing.
    if (lines.some(([mark, line]) => mark !== ' ' && !line.startsWith('o='))) changed.push({ title, lines });
  }
  return { summary, sections: changed };
}
