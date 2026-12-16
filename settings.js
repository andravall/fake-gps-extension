(() => {
  if (window.__fakeLocationBridgeLoaded) return;
  window.__fakeLocationBridgeLoaded = true;

  let activePort = null;
  let portAcked = false;
  let lastSettings = null;
  const targetOrigin =
    window.location.origin && window.location.origin !== 'null' ? window.location.origin : '*';

  const flushToPort = () => {
    if (activePort && portAcked && lastSettings) {
      activePort.postMessage({ type: 'settings', settings: lastSettings });
    }
  };

  const establishPort = () => {
    if (portAcked) return;
    if (activePort) {
      try {
        activePort.close();
      } catch {
        // Ignore close errors
      }
    }
    const channel = new MessageChannel();
    const port1 = channel.port1;
    activePort = port1;
    port1.onmessage = (event) => {
      if (event.data?.type === 'ack') {
        portAcked = true;
        window.removeEventListener('message', onMainReady);
        flushToPort();
      }
    };
    try {
      window.postMessage(
        { flGeoPort: 1, initialSettings: lastSettings },
        targetOrigin,
        [channel.port2]
      );
    } catch {
      // Ignore handshake failures on restricted documents
    }
  };

  const onMainReady = (event) => {
    if (portAcked) return;
    if (event.source === window && event.data?.flGeoReady === 1) {
      establishPort();
    }
  };
  window.addEventListener('message', onMainReady);

  const postSettings = (settings) => {
    lastSettings = settings;
    if (portAcked && activePort) {
      activePort.postMessage({ type: 'settings', settings });
    } else {
      establishPort();
    }
  };

  const requestAndForward = () => {
    try {
      chrome.runtime.sendMessage({ action: 'GPS_GET_STATE' }, (resp) => {
        void chrome.runtime.lastError;
        if (resp && typeof resp.enabled === 'boolean') {
          postSettings({
            enabled: resp.enabled,
            latitude: Number(resp.latitude ?? 0),
            longitude: Number(resp.longitude ?? 0),
          });
        } else {
          postSettings({ enabled: false, latitude: 0, longitude: 0 });
        }
      });
    } catch {
      postSettings({ enabled: false, latitude: 0, longitude: 0 });
    }
  };

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.action === 'GPS_STATE_UPDATED' && message.settings) {
      postSettings(message.settings);
    }
  });

  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (
      area === 'local' &&
      ('latitude' in changes ||
        'longitude' in changes ||
        'scopeMode' in changes ||
        'allowlist' in changes)
    ) {
      requestAndForward();
    }
  });

  // Re-sync GPS state when restored from browser bfcache
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      requestAndForward();
    }
  });

  establishPort();
  requestAndForward();
})();
