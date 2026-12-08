// A small card that asks for a donation: on first open and after using a main feature. It never blocks or takes focus.
import { el } from './dom.js';

const saved = async () => (await chrome.storage.local.get('donate')).donate ?? {}; // { seen, off }

export async function askDonation() {
  const state = await saved();
  if (state.off || document.querySelector('.donate')) return;
  await chrome.storage.local.set({ donate: { ...state, seen: true } });
  const card = el('aside', { className: 'donate', ariaLabel: 'Support Peeriscope' },
    el('b', {}, 'Is Peeriscope useful to you?'),
    el('p', {}, 'It is free and open source. A coffee helps keep it that way.'),
    el('div', { className: 'donate-actions' },
      el('a', { className: 'coffee', href: 'https://buymeacoffee.com/umsaldanha', target: '_blank', rel: 'noopener', onclick: () => card.remove() }, el('img', { src: '../icons/coffee.svg', alt: '', width: 20, height: 20 }), 'Buy me a coffee'),
      el('button', { type: 'button', onclick: () => card.remove() }, 'Not now'),
      el('button', { type: 'button', className: 'quiet', onclick: async () => { card.remove(); await chrome.storage.local.set({ donate: { seen: true, off: true } }); } }, 'Don\'t show again')));
  document.body.append(card);
}

saved().then((state) => { if (!state.seen) askDonation(); }).catch(console.error);
