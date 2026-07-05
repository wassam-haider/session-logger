// background.js — Session Logger
// Manifest V3 service worker.
// Purpose: make clicking the toolbar icon open the SIDE PANEL (not a popup),
// and make sure the panel is available on every tab, including ones that
// were already open before the extension loaded.

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch(err => console.error('setPanelBehavior failed:', err));
});

// Ensure the panel stays enabled as the user navigates/opens tabs.
// (Global side panel is enabled by default once default_path is set in the
// manifest, but this makes it explicit and resilient to edge cases like
// tabs opened before the extension finished installing.)
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading') {
    chrome.sidePanel
      .setOptions({ tabId, path: 'sidepanel.html', enabled: true })
      .catch(() => {
        // Tab may not support side panels (e.g. chrome:// pages) — ignore.
      });
  }
});
