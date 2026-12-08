// Settings for alerts. The background worker checks the rules; this only edits them.
import { RULES, cleanAlerts } from '../core/alerts.js';
import { el } from './dom.js';
import { askDonation } from './donate.js';

/** @returns a function that gives the current settings */
export async function createAlerts(dialog, button, onChange) {
  const form = dialog.querySelector('form');
  const [box, error] = ['rules', 'error'].map((p) => dialog.querySelector(`[data-part="${p}"]`));
  let alerts = cleanAlerts((await chrome.storage.local.get('alerts')).alerts);
  const show = () => { button.textContent = alerts.enabled ? 'Alerts on' : 'Alerts'; };
  const number = (name, value, label) => el('input', { type: 'number', name, value, min: 0, step: 'any', required: true, ariaLabel: label });

  button.onclick = () => {
    error.textContent = '';
    box.replaceChildren(...Object.entries(RULES).map(([key, d]) => {
      const r = alerts.rules[key];
      return el('div', { className: 'rule' }, el('label', {}, el('input', { type: 'checkbox', name: `${key} on`, checked: r.on }), ` ${d.label}`),
        ...(d.read ? [number(`${key} value`, r.value, `${d.label}, limit`), d.unit] : []), ' for ', number(`${key} seconds`, r.seconds, `${d.label}, seconds`), ' s');
    }));
    dialog.querySelector('[value=off]').hidden = !alerts.enabled;
    dialog.showModal();
  };
  const save = (next) => chrome.storage.local.set({ alerts: next }); // the listener below updates this window
  form.onsubmit = async (e) => {
    if (e.submitter?.value === 'cancel') return;
    e.preventDefault();
    const field = form.elements;
    const rules = Object.fromEntries(Object.keys(RULES).map((key) => [key, { on: field[`${key} on`].checked, value: field[`${key} value`]?.valueAsNumber, seconds: field[`${key} seconds`].valueAsNumber }]));
    try {
      const enabled = e.submitter?.value !== 'off';
      // Must be the first await: the browser only shows the prompt right after a click.
      if (enabled && !await chrome.permissions.request({ permissions: ['notifications'] })) throw new Error('Peeriscope needs permission to show notifications.');
      await save(cleanAlerts({ enabled, rules }));
      dialog.close();
      if (enabled) askDonation();
    } catch (err) { error.textContent = err.message; }
  };
  chrome.storage.local.onChanged.addListener((changes) => {
    if (!changes.alerts) return;
    alerts = cleanAlerts(changes.alerts.newValue);
    show();
    onChange();
  });
  show();
  return () => alerts;
}
