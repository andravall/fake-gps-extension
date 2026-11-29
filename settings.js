(() => {
  const channel = 'lokasi-pilihan:settings';
  const send = async () => {
    const [stored, session] = await Promise.all([
      chrome.storage.local.get(['latitude', 'longitude']),
      chrome.storage.session.get('enabled')
    ]);
    const settings = {
      enabled: session.enabled === true,
      latitude: Number(stored.latitude ?? 0),
      longitude: Number(stored.longitude ?? 0)
    };
    window.postMessage({ channel, type: 'settings', settings }, '*');
  };
  chrome.runtime.sendMessage('session-ready', (ready) => {
    if (!ready) return;
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'session' || area === 'local') send();
    });
    send();
  });
})();
