// Service Worker：負責記錄來源分頁 ID、開啟彙總頁
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "OPEN_DASHBOARD") {
    chrome.storage.local.get("scan").then(({ scan }) => {
      if (sender.tab && scan) scan.tabId = sender.tab.id;
      return chrome.storage.local.set({ scan });
    }).then(() => {
      chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html") });
    }).catch(console.error);
    sendResponse({ ok: true });
  }
  return false;
});
