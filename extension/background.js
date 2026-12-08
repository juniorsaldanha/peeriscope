// Opens one dashboard window per tab and shows the number of live peer connections on the icon.
const counts = new Map(); // ponytail: in memory, so multi-iframe badge totals reset if the worker sleeps

chrome.action.onClicked.addListener(async (tab) => {
  const key = `window:${tab.id}`;
  const { [key]: windowId } = await chrome.storage.session.get(key);
  if (windowId) {
    try { return void await chrome.windows.update(windowId, { focused: true }); } catch { /* it was closed */ }
  }
  const win = await chrome.windows.create({ url: `ui/dashboard.html?tab=${tab.id}`, type: 'popup', width: 1200, height: 860 });
  await chrome.storage.session.set({ [key]: win.id });
});

chrome.runtime.onMessage.addListener((msg, sender) => {
  const tabId = sender.tab?.id;
  if (tabId == null) return;
  if (msg?.type !== 'count' && msg?.type !== 'hello') return;
  const frames = (msg.type === 'hello' && sender.frameId === 0) ? new Map() : counts.get(tabId) ?? new Map();
  frames.set(sender.frameId, msg.type === 'count' ? Number(msg.count) || 0 : 0);
  counts.set(tabId, frames);
  const total = [...frames.values()].reduce((a, b) => a + b, 0);
  chrome.action.setBadgeText({ tabId, text: total ? String(total) : '' }).catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
  counts.delete(tabId);
  chrome.storage.session.remove(`window:${tabId}`);
});
