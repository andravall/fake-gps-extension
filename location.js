(() => {
  const channel = 'lokasi-pilihan:settings';
  const originalGet = navigator.geolocation?.getCurrentPosition?.bind(navigator.geolocation);
  const originalWatch = navigator.geolocation?.watchPosition?.bind(navigator.geolocation);
  const originalClear = navigator.geolocation?.clearWatch?.bind(navigator.geolocation);
  if (!originalGet || !originalWatch || !originalClear) return;

  let settings = { enabled: false, latitude: 0, longitude: 0 };
  let ready = false;
  const pending = [];
  const watches = new Map();
  let nextWatch = -1;

  const position = (latitude, longitude) => ({
    coords: {
      latitude,
      longitude,
      accuracy: 10,
      altitude: null,
      altitudeAccuracy: null,
      heading: null,
      speed: null
    },
    timestamp: Date.now()
  });

  const deliver = (callback) => {
    const current = position(settings.latitude, settings.longitude);
    queueMicrotask(() => callback(current));
  };
  const get = (success, error, options) => {
    const start = () => settings.enabled
      ? deliver(success)
      : originalGet(success, error, options);
    if (ready) start();
    else pending.push(start);
  };
  const watch = (success, error, options) => {
    const id = nextWatch--;
    const start = () => {
      if (settings.enabled) {
        watches.set(id, { success, error, options, nativeId: null });
        deliver(success);
      } else {
        watches.set(id, {
          success, error, options,
          nativeId: originalWatch(success, error, options)
        });
      }
    };
    if (ready) start();
    else pending.push(() => { if (watches.has(id)) start(); });
    if (!ready) watches.set(id, { success, error, options, nativeId: null });
    return id;
  };
  const clear = (id) => {
    const watch = watches.get(id);
    if (watch?.nativeId != null) originalClear(watch.nativeId);
    watches.delete(id);
  };

  Object.defineProperties(navigator.geolocation, {
    getCurrentPosition: { value: get, configurable: true },
    watchPosition: { value: watch, configurable: true },
    clearWatch: { value: clear, configurable: true }
  });

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data?.channel !== channel || event.data?.type !== 'settings') return;
    const next = event.data.settings;
    if (typeof next?.enabled !== 'boolean' ||
        !Number.isFinite(next.latitude) || Math.abs(next.latitude) > 90 ||
        !Number.isFinite(next.longitude) || Math.abs(next.longitude) > 180) return;
    const previous = settings;
    const wasReady = ready;
    settings = next;
    ready = true;
    for (const start of pending.splice(0)) start();
    if (!wasReady || (previous.enabled === next.enabled &&
        previous.latitude === next.latitude && previous.longitude === next.longitude)) return;
    for (const watch of watches.values()) {
      if (watch.nativeId != null) {
        originalClear(watch.nativeId);
        watch.nativeId = null;
      }
      if (settings.enabled) deliver(watch.success);
      else watch.nativeId = originalWatch(watch.success, watch.error, watch.options);
    }
  });
})();
