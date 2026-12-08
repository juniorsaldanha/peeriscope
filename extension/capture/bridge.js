// Isolated world: relays between the page observer and the extension.
(() => {
  const toPage = (cmd) => document.dispatchEvent(new CustomEvent('peeriscope:down', { detail: cmd }));
  const page = () => ({ url: location.origin + location.pathname, title: document.title }); // no query or hash: may hold tokens

  async function up(msg) {
    try {
      return await chrome.runtime.sendMessage({ ...msg, page: page() });
    } catch { /* no dashboard open, or the extension was reloaded */ }
  }

  document.addEventListener('peeriscope:up', async (e) => {
    let msg;
    try { msg = JSON.parse(e.detail); } catch { return; }
    if (msg?.type !== 'count' && msg?.type !== 'peers') return;
    const reply = await up(msg);
    if (msg.type === 'peers' && !reply?.watching) toPage('stop');
  });

  chrome.runtime.onMessage.addListener((msg) => { if (msg?.type === 'start') toPage('start'); });

  // A frame that loads while the dashboard is open starts right away. Listeners in page.js
  // may not exist yet at document_start, hence the wait for the reply.
  up({ type: 'hello' }).then((reply) => { if (reply?.watching) toPage('start'); });
})();
