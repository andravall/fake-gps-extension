(() => {
  const installedKey = Symbol.for('fakeLocation.geo.v2');
  if (Object.prototype.hasOwnProperty.call(window, installedKey)) return;
  Object.defineProperty(window, installedKey, {
    value: true,
    enumerable: false,
    configurable: false,
    writable: false,
  });

  const geoObj = navigator.geolocation;
  if (!geoObj) return;
  const geoProto =
    (typeof Geolocation !== 'undefined' ? Geolocation.prototype : null) ||
    Object.getPrototypeOf(geoObj);
  if (!geoProto) return;

  const nativeGet = geoProto.getCurrentPosition;
  const nativeWatch = geoProto.watchPosition;
  const nativeClear = geoProto.clearWatch;
  if (
    typeof nativeGet !== 'function' ||
    typeof nativeWatch !== 'function' ||
    typeof nativeClear !== 'function'
  ) {
    return;
  }

  let settings = { enabled: false, latitude: 0, longitude: 0 };
  let ready = false;
  let receivedConfig = false;
  let timedOut = false;
  let bridgePort = null;
  const pending = [];
  const watches = new Map();
  let nextWatch = 1;

  const flushPending = () => {
    ready = true;
    for (const start of pending.splice(0)) start();
  };

  // Wait up to 1500ms for service worker wake-up; if still unresolved, report POSITION_UNAVAILABLE
  // instead of leaking the real hardware coordinates.
  const failsafeTimer = window.setTimeout(() => {
    if (!ready) {
      timedOut = true;
      flushPending();
    }
  }, 1500);

  const buildPosition = (latitude, longitude) => {
    const coordsData = {
      latitude,
      longitude,
      accuracy: 10,
      altitude: null,
      altitudeAccuracy: null,
      heading: null,
      speed: null,
    };
    const coordsProto =
      typeof GeolocationCoordinates !== 'undefined'
        ? GeolocationCoordinates.prototype
        : Object.prototype;
    const coords = Object.create(coordsProto);
    Object.defineProperties(coords, {
      latitude: { get: () => coordsData.latitude, enumerable: true, configurable: true },
      longitude: { get: () => coordsData.longitude, enumerable: true, configurable: true },
      accuracy: { get: () => coordsData.accuracy, enumerable: true, configurable: true },
      altitude: { get: () => coordsData.altitude, enumerable: true, configurable: true },
      altitudeAccuracy: {
        get: () => coordsData.altitudeAccuracy,
        enumerable: true,
        configurable: true,
      },
      heading: { get: () => coordsData.heading, enumerable: true, configurable: true },
      speed: { get: () => coordsData.speed, enumerable: true, configurable: true },
      toJSON: {
        value: () => ({ ...coordsData }),
        enumerable: false,
        configurable: true,
      },
    });

    const timestamp = Date.now();
    const posProto =
      typeof GeolocationPosition !== 'undefined'
        ? GeolocationPosition.prototype
        : Object.prototype;
    const pos = Object.create(posProto);
    Object.defineProperties(pos, {
      coords: { get: () => coords, enumerable: true, configurable: true },
      timestamp: { get: () => timestamp, enumerable: true, configurable: true },
      toJSON: {
        value: () => ({ coords: { ...coordsData }, timestamp }),
        enumerable: false,
        configurable: true,
      },
    });
    return pos;
  };

  const deliver = (callback) => {
    if (typeof callback !== 'function') return;
    const current = buildPosition(settings.latitude, settings.longitude);
    queueMicrotask(() => callback(current));
  };

  const deliverUnavailable = (error) => {
    if (typeof error !== 'function') return;
    const err = {
      code: 2,
      message: 'Position unavailable',
      PERMISSION_DENIED: 1,
      POSITION_UNAVAILABLE: 2,
      TIMEOUT: 3,
    };
    queueMicrotask(() => error(err));
  };

  function getCurrentPosition(success) {
    const error = arguments[1];
    const options = arguments[2];
    const receiver = this || geoObj;
    const start = () => {
      if (!receivedConfig && timedOut) {
        deliverUnavailable(error);
        return;
      }
      if (settings.enabled) {
        deliver(success);
      } else {
        nativeGet.call(receiver, success, error ?? undefined, options);
      }
    };
    if (ready) start();
    else pending.push(start);
  }

  function watchPosition(success) {
    const error = arguments[1];
    const options = arguments[2];
    const receiver = this || geoObj;
    const id = nextWatch++;
    const start = () => {
      if (!watches.has(id)) return;
      if (!receivedConfig && timedOut) {
        deliverUnavailable(error);
        return;
      }
      if (settings.enabled) {
        watches.set(id, { receiver, success, error, options, nativeId: null });
        deliver(success);
      } else {
        watches.set(id, {
          receiver,
          success,
          error,
          options,
          nativeId: nativeWatch.call(receiver, success, error ?? undefined, options),
        });
      }
    };
    watches.set(id, { receiver, success, error, options, nativeId: null });
    if (ready) start();
    else pending.push(start);
    return id;
  }

  function clearWatch(id) {
    const receiver = this || geoObj;
    const w = watches.get(id);
    if (w?.nativeId != null) {
      nativeClear.call(w.receiver || receiver, w.nativeId);
    }
    watches.delete(id);
  }

  Object.defineProperties(geoProto, {
    getCurrentPosition: {
      value: getCurrentPosition,
      configurable: true,
      writable: true,
      enumerable: true,
    },
    watchPosition: {
      value: watchPosition,
      configurable: true,
      writable: true,
      enumerable: true,
    },
    clearWatch: {
      value: clearWatch,
      configurable: true,
      writable: true,
      enumerable: true,
    },
  });

  const applySettings = (next) => {
    if (
      !next ||
      typeof next.enabled !== 'boolean' ||
      typeof next.latitude !== 'number' ||
      !Number.isFinite(next.latitude) ||
      Math.abs(next.latitude) > 90 ||
      typeof next.longitude !== 'number' ||
      !Number.isFinite(next.longitude) ||
      Math.abs(next.longitude) > 180
    ) {
      return;
    }
    window.clearTimeout(failsafeTimer);
    const previous = settings;
    const wasReceived = receivedConfig;
    settings = {
      enabled: next.enabled,
      latitude: next.latitude,
      longitude: next.longitude,
    };
    receivedConfig = true;
    timedOut = false;
    flushPending();

    if (
      !wasReceived ||
      (previous.enabled === settings.enabled &&
        previous.latitude === settings.latitude &&
        previous.longitude === settings.longitude)
    ) {
      return;
    }
    for (const w of watches.values()) {
      if (w.nativeId != null) {
        nativeClear.call(w.receiver || geoObj, w.nativeId);
        w.nativeId = null;
      }
      if (settings.enabled) {
        deliver(w.success);
      } else {
        w.nativeId = nativeWatch.call(w.receiver || geoObj, w.success, w.error ?? undefined, w.options);
      }
    }
  };

  // One-shot MessageChannel port transfer at document_start; window listener is removed
  // immediately after binding so page scripts can never forge settings messages.
  const onPortHandshake = (event) => {
    if (bridgePort) return;
    if (event.source !== window) return;
    if (event.data?.flGeoPort !== 1) return;
    const port = event.ports?.[0];
    if (!port) return;

    bridgePort = port;
    window.removeEventListener('message', onPortHandshake);
    port.onmessage = (portEvent) => {
      if (portEvent.data?.type === 'settings') {
        applySettings(portEvent.data.settings);
      }
    };
    port.postMessage({ type: 'ack' });
    if (event.data?.initialSettings) {
      applySettings(event.data.initialSettings);
    }
  };

  window.addEventListener('message', onPortHandshake);
  const targetOrigin =
    window.location.origin && window.location.origin !== 'null' ? window.location.origin : '*';
  try {
    window.postMessage({ flGeoReady: 1 }, targetOrigin);
  } catch {
    // Ignore postMessage failures on opaque frames
  }
})();
