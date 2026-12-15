import { loadSettings, syncOllamaRule } from './lib/settings.js';
import { handle } from './lib/jobs.js';

// API keys live in storage.local, so keep content scripts out of it.
chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

chrome.runtime.onInstalled.addListener(async () => {
  await syncOllamaRule(await loadSettings());
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  // open() must run synchronously here or Chrome discards the user's click.
  if (msg?.type === 'open-panel' && sender.tab) {
    chrome.sidePanel.open({ windowId: sender.tab.windowId });
  }
  // Only the extension's own pages may start downloads, not scripts running in a YouTube tab.
  if (msg?.type === 'helper' && sender.url?.startsWith(chrome.runtime.getURL(''))) {
    handle(msg).then(reply, (e) => reply({ error: e.message }));
    return true;
  }
  return false;
});
