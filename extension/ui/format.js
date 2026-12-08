export const n = (v, digits = 0, unit = '') => (Number.isFinite(v) ? `${v.toFixed(digits)}${unit}` : '–');
export const bitrate = (kbps) => (kbps >= 1000 ? n(kbps / 1000, 2, ' Mbps') : n(kbps, 0, ' kbps'));
export const bytes = (v) => (v >= 1e9 ? n(v / 1e9, 2, ' GB') : v >= 1e6 ? n(v / 1e6, 1, ' MB') : v >= 1e3 ? n(v / 1e3, 1, ' kB') : n(v, 0, ' B'));
/** Shown while a recording waits for a lost connection to come back. */
export const waiting = (recording) => (recording?.stopsAt
  ? `Connection lost. Waiting for it to come back, recording stops in ${Math.max(0, Math.ceil((recording.stopsAt - Date.now()) / 1000))} s` : '');
export function duration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (v) => String(v).padStart(2, '0');
  return `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ''}${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}
