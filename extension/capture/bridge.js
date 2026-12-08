// Isolated world: relays between the page observer and the extension.
(() => {
  const toPage = (cmd) => document.dispatchEvent(new CustomEvent('peeriscope:down', { detail: cmd }));
  const page = () => ({ url: location.origin + location.pathname, title: document.title }); // no query or hash: may hold tokens

  let unanswered = 0;
  let late = false; // this page was open before Peeriscope was there

  async function up(msg) {
    try {
      return await chrome.runtime.sendMessage({ ...msg, page: page() });
    } catch { /* no dashboard open, or the extension was reloaded */ }
  }

  document.addEventListener('peeriscope:up', async function relay(e) {
    // The extension was updated or removed. A newer bridge may be here already, so leave without a word.
    if (!chrome.runtime?.id) { document.removeEventListener('peeriscope:up', relay); return; }
    e.preventDefault(); // tells page.js that somebody listens
    let msg;
    try { msg = JSON.parse(e.detail); } catch { return; }
    if (msg?.type !== 'count' && msg?.type !== 'peers') return;
    const reply = await up(msg);
    if (msg.type !== 'peers') return;
    // The popup, dashboard and recorder come and go; one missed answer does not mean nobody is watching.
    unanswered = reply?.watching ? 0 : unanswered + 1;
    if (unanswered >= 3) toPage('stop');
  });

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg?.type !== 'start' && msg?.type !== 'poll') return;
    unanswered = 0;
    toPage(msg.type);
    late ||= Boolean(msg.late);
    if (window === window.top) reply({ late }); // one answer per tab
  });

  // A frame that loads while the dashboard is open starts right away. Listeners in page.js
  // may not exist yet at document_start, hence the wait for the reply.
  up({ type: 'hello' }).then((reply) => { if (reply?.watching) toPage('start'); });
})();
