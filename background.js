const sessionAccess = chrome.storage.session.setAccessLevel({
  accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS'
});

chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  if (message !== 'session-ready') return;
  sessionAccess.then(() => respond(true), () => respond(false));
  return true;
});

// Remove the persistent flag left by earlier versions when upgrading.
chrome.runtime.onInstalled.addListener(() => chrome.storage.local.remove('enabled'));

chrome.windows.onRemoved.addListener(async () => {
  const windows = await chrome.windows.getAll({ windowTypes: ['normal'] });
  if (windows.length === 0) await chrome.storage.session.remove('enabled');
});
