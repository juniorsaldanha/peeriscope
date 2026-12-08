// Requests for the camera, microphone and screen. Many calls fail here, before any connection exists.

const LIMIT = 200;
const text = (v, n = 300) => (v === null || v === undefined ? '' : String(v).slice(0, n));
const STATES = ['waiting', 'ok', 'failed', 'ended', 'abandoned'];

export const cleanCaptures = (list) => (Array.isArray(list) ? list : []).filter((c) => c && Number.isFinite(c.t)).slice(-LIMIT).map((c) => ({
  id: text(c.id, 100), t: c.t, what: text(c.what, 100), constraints: text(c.constraints, 2000), state: STATES.includes(c.state) ? c.state : 'waiting',
  ms: Number.isFinite(c.ms) ? c.ms : null, error: text(c.error, 100), message: text(c.message), constraint: text(c.constraint, 100),
  tracks: (Array.isArray(c.tracks) ? c.tracks : []).slice(0, 20).map((t) => ({ kind: text(t?.kind, 20), label: text(t?.label), settings: text(t?.settings), ended: t?.ended === true })),
}));

/** Newer versions of a request replace older ones. */
export function mergeCaptures(old, next) {
  const all = new Map([...old, ...next].map((c) => [c.id, c]));
  return [...all.values()].sort((a, b) => a.t - b.t).slice(-LIMIT);
}

const ADVICE = {
  NotAllowedError: ['Permission was denied', 'The user, the browser or the operating system said no. Check the site permission in the address bar, the privacy settings of the system, and for iframes the allow="camera; microphone; display-capture" attribute. Closing the screen picker also ends here.'],
  NotFoundError: ['No such device', 'No camera or microphone of the requested kind is connected, or the system hides it.'],
  NotReadableError: ['The device could not be opened', 'Another app may be using it, or its driver failed. Close other call apps and plug the device in again.'],
  OverconstrainedError: ['No device can do what was asked', 'A constraint marked "exact" or "min" cannot be met. Use "ideal", or check that the saved device ID still exists.'],
  AbortError: ['The request was interrupted', 'The browser or the hardware stopped the request. Trying again often works.'],
  SecurityError: ['Blocked by the browser\'s security settings', 'Media capture is turned off for this document.'],
  InvalidStateError: ['Asked at the wrong moment', 'Screen sharing needs a recent click or key press, and the page must be in front.'],
  TypeError: ['The request itself is wrong', 'At least one of audio or video must be requested, and the constraints must be valid.'],
};
/** { title, advice } for a failed request. */
export function explainCapture(c) {
  const name = /^over/i.test(c.error) ? 'OverconstrainedError' : c.error; // Chrome's dump spells it differently
  const [title, advice] = ADVICE[name] ?? [c.error || 'Unknown error', c.message];
  return { title: c.constraint ? `${title}: ${c.constraint}` : title, advice };
}
