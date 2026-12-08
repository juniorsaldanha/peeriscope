// The period shown: { last: ms }, { from, to } (either may be null) or {} for everything.

/** Samples are in time order, so a slice is enough. "last" counts back from the newest sample, so ended connections still show. */
export function inRange(samples, range) {
  if (!samples.length) return samples;
  const from = range.last ? samples.at(-1).t - range.last : range.from ?? -Infinity;
  const to = range.last ? Infinity : range.to ?? Infinity;
  const start = samples.findIndex((s) => s.t >= from);
  if (start < 0) return [];
  const end = to === Infinity ? -1 : samples.findIndex((s) => s.t > to);
  return samples.slice(start, end < 0 ? undefined : end);
}
