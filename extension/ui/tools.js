import { parseServer, commonPorts, explainError } from '../core/servers.js';
import { testServer, detectNat } from './probe.js';
import { el } from './dom.js';
import { askDonation } from './donate.js';
import { n } from './format.js';

const $ = (id) => document.getElementById(id);

/** Runs `work` with the form locked, and shows what went wrong under it. */
function onSubmit(form, work) {
  form.onsubmit = async (e) => {
    e.preventDefault();
    const button = form.querySelector('button');
    const error = form.querySelector('.error');
    const label = button.textContent;
    error.textContent = '';
    button.disabled = true;
    button.textContent = 'Testing…';
    try { await work(form.elements); askDonation(); } catch (err) { error.textContent = err.message; } finally { button.disabled = false; button.textContent = label; }
  };
}

onSubmit($('servers'), async ({ urls, username, credential, common }) => {
  const typed = urls.value.split(/[\s,]+/).filter(Boolean);
  const parsed = typed.map(parseServer);
  const withTurn = Boolean(username.value && credential.value);
  if (parsed.some((s) => s.turn) && !withTurn) throw new Error('TURN servers need a username and a password.');
  const all = [...new Set([...typed, ...(common.checked ? [...new Set(parsed.map((s) => s.host))].flatMap((h) => commonPorts(h, withTurn)) : [])])];
  const dot = (level, text) => [el('span', { className: `dot ${level}` }), text];
  const rows = all.map((url) => {
    const s = parseServer(url);
    const cells = Array.from({ length: 4 }, () => el('td', {}, '–'));
    cells[0].textContent = 'Waiting';
    cells[1].className = 'n';
    return { url, s, cells, row: el('tr', {}, el('td', {}, `${s.scheme}:${s.host}`), el('td', { className: 'n' }, String(s.port)), el('td', {}, `${s.transport.toUpperCase()}${s.scheme.endsWith('s') ? ' with TLS' : ''}`), ...cells) };
  });
  $('results').replaceChildren(...rows.map((r) => r.row));
  $('resultBox').hidden = false;
  const queue = [...rows];
  const worker = async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      const [result, time, address, detail] = r.cells;
      result.textContent = 'Testing…';
      let t;
      try { t = await testServer(r.url, username.value, credential.value); } catch (err) { t = { ok: false, error: { code: 0, text: err.message } }; }
      if (!t.ok) {
        result.replaceChildren(...(t.error ? dot('critical', 'Failed') : dot('warning', 'No address')));
        detail.textContent = t.error ? explainError(t.error.code, t.error.text) : r.s.turn ? 'The server did not give a relay address in time.' : 'No public address came back. Either you have a public IP, or the server did not answer.';
        continue;
      }
      const dataFailed = r.s.turn && t.relayMs === null;
      result.replaceChildren(...dot(dataFailed ? 'warning' : 'good', dataFailed ? 'Partly works' : 'Works'));
      time.textContent = n(t.ms, 0, ' ms');
      address.textContent = `${t.address}:${t.port}`;
      detail.textContent = !r.s.turn ? 'This is your address as the server sees it.' : dataFailed ? 'A relay address was given, but data did not pass. Check the relay port range in the firewall; some servers also refuse to relay to themselves.' : `Data passed through the relay, ${n(t.relayMs, 0)} ms round trip.`;
    }
  };
  await Promise.all([worker(), worker(), worker()]); // a few at a time, so that timings stay meaningful
});

onSubmit($('nat'), async ({ stun1, stun2, turn, username, credential }) => {
  const stun = [stun1, stun2].map((i) => i.value.trim());
  const [a, b] = stun.map(parseServer);
  if (a.scheme !== 'stun' || b.scheme !== 'stun') throw new Error('The STUN servers must start with stun:');
  if (a.host === b.host) throw new Error('Use two STUN servers on different hosts; the comparison needs two addresses.');
  let turnServer = null;
  if (turn.value.trim()) {
    const t = parseServer(turn.value);
    if (!t.turn || t.scheme === 'turns' || t.transport !== 'udp') throw new Error('The NAT test needs TURN over UDP, for example turn:turn.example.com:3478?transport=udp');
    if (!username.value || !credential.value) throw new Error('The TURN server needs a username and a password.');
    if (t.host === a.host) throw new Error('The first STUN server must not be the TURN host, or the relay would not be a stranger.');
    turnServer = { urls: turn.value.trim(), username: username.value, credential: credential.value };
  }
  const box = $('natResult');
  const r = await detectNat(stun, turnServer, (step) => box.replaceChildren(`${step}…`));
  const yes = (v, good, bad) => (v === null ? 'not tested' : v ? good : bad);
  box.replaceChildren(
    el('h3', {}, el('span', { className: `dot ${r.level}` }), r.title), el('p', {}, r.text),
    el('ul', {},
      el('li', {}, `${r.facts.answered} of 2 STUN servers returned a public IPv4 address`),
      el('li', {}, `Public address and port seen: ${r.facts.mapped.join(' and ') || 'none'}`),
      el('li', {}, `Packet from a server never contacted: ${yes(r.facts.stranger, 'got in', 'blocked')}`),
      el('li', {}, `Packet from a contacted server, other port: ${yes(r.facts.samePeer, 'got in', 'blocked')}`)),
    ...(turnServer && r.facts.stranger === null && r.facts.answered === 2 && r.facts.mapped.length === 1 ? [el('p', {}, 'The cone type could not be tested: the TURN server gave no relay address on the internet. Check it with the test above. A server inside your own network does not work here.')] : []),
  );
});

const given = new URLSearchParams(location.search).get('servers');
if (given) $('servers').elements.urls.value = given;
