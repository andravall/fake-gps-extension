const TILE_SIZE = 256;
const MIN_ZOOM = 2;
const MAX_ZOOM = 18;
const DEFAULT_ZOOM_WITH_COORDS = 16;
const DEFAULT_OVERVIEW = { latitude: -2.5, longitude: 117.0, zoom: 4 };
const MAX_MERCATOR_LAT = 85.05112878;
const SCALE_STEPS = [
  5, 10, 20, 50, 100, 200, 500,
  1000, 2000, 5000, 10000, 20000, 50000,
  100000, 200000, 500000, 1000000, 2000000,
];

const coordinates = document.querySelector('#coordinates');
const toggle = document.querySelector('#toggle');
const toggleLabel = document.querySelector('#toggle-label');
const status = document.querySelector('#status');
const signalLabel = document.querySelector('#signal-label');
const mapStage = document.querySelector('#map-stage');
const tileLayers = document.querySelector('#tile-layers');
const accuracyRing = document.querySelector('#accuracy-ring');
const mapReadout = document.querySelector('#map-readout');
const accTag = document.querySelector('#acc-tag');
const scaleLabel = document.querySelector('#scale-label');
const scaleBar = document.querySelector('#scale-bar');
const labelToggle = document.querySelector('#label-toggle');
const mapOfflineNote = document.querySelector('#map-offline-note');
const zoomInBtn = document.querySelector('#zoom-in');
const zoomOutBtn = document.querySelector('#zoom-out');
const copyBtn = document.querySelector('#copy-btn');
const clearBtn = document.querySelector('#clear-btn');
const fieldHint = document.querySelector('#field-hint');
const inputBox = document.querySelector('#input-box');

const ERROR_MESSAGE =
  'Tempel latitude, longitude (contoh: -7.280031768790408, 112.79311753643455). Batas: ±90, ±180.';

let enabled = false;
let showLabels = false;
let copyTimer = null;
let lastWheelAt = 0;

let mapView = {
  latitude: DEFAULT_OVERVIEW.latitude,
  longitude: DEFAULT_OVERVIEW.longitude,
  zoom: DEFAULT_OVERVIEW.zoom,
  hasPin: false,
};

let renderSeq = 0;
let dragState = null;

const hasChromeStorage =
  typeof chrome !== 'undefined' &&
  Boolean(chrome.storage?.local) &&
  Boolean(chrome.storage?.session);

const store = {
  getLocal(keys) {
    if (hasChromeStorage) return chrome.storage.local.get(keys);
    try {
      const raw = localStorage.getItem('fakeLocation:coords');
      return Promise.resolve(raw ? JSON.parse(raw) : {});
    } catch {
      return Promise.resolve({});
    }
  },
  setLocal(value) {
    if (hasChromeStorage) return chrome.storage.local.set(value);
    try {
      localStorage.setItem('fakeLocation:coords', JSON.stringify(value));
    } catch {
      // Ignore storage failures in standalone preview
    }
    return Promise.resolve();
  },
  getSession(key) {
    if (hasChromeStorage) return chrome.storage.session.get(key);
    try {
      return Promise.resolve({ enabled: sessionStorage.getItem('fakeLocation:enabled') === 'true' });
    } catch {
      return Promise.resolve({ enabled: false });
    }
  },
  setSession(value) {
    if (hasChromeStorage) return chrome.storage.session.set(value);
    try {
      sessionStorage.setItem('fakeLocation:enabled', String(Boolean(value.enabled)));
    } catch {
      // Ignore storage failures in standalone preview
    }
    return Promise.resolve();
  },
};

function coordinate(text, limit) {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) && Math.abs(value) <= limit ? value : null;
}

function coordinatePair(text) {
  let normalized = text.trim();
  if (normalized.startsWith('(') && normalized.endsWith(')')) {
    normalized = normalized.slice(1, -1).trim();
  }
  const parts = normalized.split(',');
  if (parts.length !== 2) return null;
  const lat = coordinate(parts[0].trim(), 90);
  const lon = coordinate(parts[1].trim(), 180);
  return lat === null || lon === null ? null : { latitude: lat, longitude: lon };
}

function extractCoordinatesFromText(raw) {
  const direct = coordinatePair(raw);
  if (direct) return `${direct.latitude}, ${direct.longitude}`;

  const mapsMatch =
    raw.match(/@([+-]?\d+(?:\.\d+)?),\s*([+-]?\d+(?:\.\d+)?)/) ||
    raw.match(/[?&](?:q|ll)=([+-]?\d+(?:\.\d+)?),\s*([+-]?\d+(?:\.\d+)?)/);
  if (!mapsMatch) return null;

  const pair = coordinatePair(`${mapsMatch[1]}, ${mapsMatch[2]}`);
  return pair ? `${pair.latitude}, ${pair.longitude}` : null;
}

function clampLat(lat) {
  return Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat));
}

function wrapLon(lon) {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

function latLonToWorldPx(lat, lon, zoom) {
  const worldSize = TILE_SIZE * Math.pow(2, zoom);
  const x = ((lon + 180) / 360) * worldSize;
  const sinLat = Math.sin((clampLat(lat) * Math.PI) / 180);
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * worldSize;
  return { x, y };
}

function worldPxToLatLon(px, py, zoom) {
  const worldSize = TILE_SIZE * Math.pow(2, zoom);
  const lon = wrapLon((px / worldSize) * 360 - 180);
  const clampedPy = Math.max(0, Math.min(worldSize, py));
  const n = Math.PI - (2 * Math.PI * clampedPy) / worldSize;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return { latitude: clampLat(lat), longitude: lon };
}

function satelliteTileUrl(z, x, y) {
  return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
}

function labelTileUrl(z, x, y) {
  return `https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/${z}/${y}/${x}`;
}

function roadTileUrl(z, x, y) {
  return `https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/${z}/${y}/${x}`;
}

function metersPerPixel(lat, zoom) {
  return (156543.03392 * Math.cos((clampLat(lat) * Math.PI) / 180)) / Math.pow(2, zoom);
}

function updateScaleBar() {
  const mpp = metersPerPixel(mapView.latitude, mapView.zoom);
  const maxMeters = mpp * 58;
  let chosen = SCALE_STEPS[0];
  for (const step of SCALE_STEPS) {
    if (step <= maxMeters) chosen = step;
  }
  const pxWidth = Math.max(24, Math.min(64, Math.round(chosen / mpp)));
  scaleBar.style.width = `${pxWidth}px`;
  scaleLabel.textContent = chosen >= 1000 ? `${chosen / 1000} km` : `${chosen} m`;
}

function updateAccuracyRing() {
  if (!enabled || !mapView.hasPin) return;
  const mpp = metersPerPixel(mapView.latitude, mapView.zoom);
  const diameter = Math.max(22, Math.min(176, (10 / mpp) * 2));
  accuracyRing.style.width = `${diameter.toFixed(1)}px`;
  accuracyRing.style.height = `${diameter.toFixed(1)}px`;
}

function updateMapHud() {
  mapStage.classList.toggle('has-pin', mapView.hasPin);
  document.body.classList.toggle('has-coords', mapView.hasPin);
  zoomInBtn.disabled = mapView.zoom >= MAX_ZOOM;
  zoomOutBtn.disabled = mapView.zoom <= MIN_ZOOM;
  accTag.hidden = !(enabled && mapView.hasPin);

  if (!mapView.hasPin) {
    mapReadout.textContent = `Satelit · z${mapView.zoom}`;
  } else {
    const latText = mapView.latitude.toFixed(5);
    const lonText = mapView.longitude.toFixed(5);
    mapReadout.textContent = `${latText}, ${lonText} · z${mapView.zoom}`;
  }
  updateScaleBar();
  updateAccuracyRing();
}

function createTileImage(url, left, top, onLoad, onError) {
  const img = document.createElement('img');
  img.className = 'tile-img';
  img.alt = '';
  img.decoding = 'async';
  img.style.left = `${left}px`;
  img.style.top = `${top}px`;

  let settled = false;
  const markLoaded = () => {
    if (settled) return;
    settled = true;
    img.classList.add('is-loaded');
    if (onLoad) onLoad();
  };
  const markError = () => {
    if (settled) return;
    settled = true;
    img.remove();
    if (onError) onError();
  };

  img.addEventListener('load', markLoaded, { once: true });
  img.addEventListener('error', markError, { once: true });
  img.src = url;

  if (img.complete && img.naturalWidth > 0) {
    markLoaded();
  }
  return img;
}

function renderSatelliteTiles() {
  const seq = ++renderSeq;
  const stageW = mapStage.clientWidth || 368;
  const stageH = mapStage.clientHeight || 212;
  const { latitude, longitude, zoom } = mapView;

  const center = latLonToWorldPx(latitude, longitude, zoom);
  const originX = center.x - stageW / 2;
  const originY = center.y - stageH / 2;

  const minTileX = Math.floor(originX / TILE_SIZE);
  const maxTileX = Math.floor((originX + stageW - 1) / TILE_SIZE);
  const minTileY = Math.floor(originY / TILE_SIZE);
  const maxTileY = Math.floor((originY + stageH - 1) / TILE_SIZE);
  const nTiles = Math.pow(2, zoom);

  const prevLayers = Array.from(tileLayers.children);
  for (const oldLayer of prevLayers) {
    const oldZoom = Number(oldLayer.dataset.zoom ?? zoom);
    const layerDelta = zoom - oldZoom;
    if (layerDelta !== 0) {
      oldLayer.classList.add('is-zooming');
      oldLayer.style.transform = `scale(${Math.pow(2, layerDelta)})`;
    }
  }

  const nextLayer = document.createElement('div');
  nextLayer.className = 'tile-layer';
  nextLayer.dataset.zoom = String(zoom);

  let expected = 0;
  let loaded = 0;
  let failed = 0;
  let settled = false;

  const cleanupOldLayers = () => {
    if (settled) return;
    settled = true;
    for (const oldLayer of prevLayers) {
      if (oldLayer.parentNode === tileLayers) oldLayer.remove();
    }
  };

  const checkDone = () => {
    if (seq !== renderSeq) return;
    if (loaded > 0) mapOfflineNote.hidden = true;
    if (loaded + failed >= expected) {
      mapOfflineNote.hidden = loaded > 0 || expected === 0;
      cleanupOldLayers();
    }
  };

  for (let tx = minTileX; tx <= maxTileX; tx++) {
    const wrappedX = ((tx % nTiles) + nTiles) % nTiles;
    for (let ty = minTileY; ty <= maxTileY; ty++) {
      if (ty < 0 || ty >= nTiles) continue;
      expected++;
      const left = Math.round(tx * TILE_SIZE - originX);
      const top = Math.round(ty * TILE_SIZE - originY);

      const satImg = createTileImage(
        satelliteTileUrl(zoom, wrappedX, ty),
        left,
        top,
        () => {
          loaded++;
          checkDone();
        },
        () => {
          failed++;
          checkDone();
        }
      );
      nextLayer.appendChild(satImg);

      if (showLabels) {
        const roadImg = createTileImage(roadTileUrl(zoom, wrappedX, ty), left, top);
        const lblImg = createTileImage(labelTileUrl(zoom, wrappedX, ty), left, top);
        nextLayer.appendChild(roadImg);
        nextLayer.appendChild(lblImg);
      }
    }
  }

  tileLayers.appendChild(nextLayer);
  if (expected === 0 || loaded >= expected) {
    if (loaded > 0) mapOfflineNote.hidden = true;
    cleanupOldLayers();
  } else {
    setTimeout(() => {
      if (seq === renderSeq) cleanupOldLayers();
    }, 520);
  }
}

function syncMapToInput(forceZoomReset = false) {
  const pair = coordinatePair(coordinates.value);
  if (!pair) {
    const changed = mapView.hasPin;
    mapView = {
      latitude: DEFAULT_OVERVIEW.latitude,
      longitude: DEFAULT_OVERVIEW.longitude,
      zoom: DEFAULT_OVERVIEW.zoom,
      hasPin: false,
    };
    updateMapHud();
    if (changed || tileLayers.children.length === 0) {
      renderSatelliteTiles();
    }
    return;
  }

  const dist = Math.hypot(pair.latitude - mapView.latitude, pair.longitude - mapView.longitude);
  const shouldZoomIn = !mapView.hasPin || forceZoomReset || dist > 0.02;
  const nextZoom = shouldZoomIn ? DEFAULT_ZOOM_WITH_COORDS : mapView.zoom;

  const needsTileRefresh =
    !mapView.hasPin ||
    nextZoom !== mapView.zoom ||
    dist > 1e-7 ||
    tileLayers.children.length === 0;

  mapView = {
    latitude: pair.latitude,
    longitude: pair.longitude,
    zoom: nextZoom,
    hasPin: true,
  };
  updateMapHud();
  if (needsTileRefresh) {
    renderSatelliteTiles();
  }
}

function setZoom(nextZoom) {
  const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextZoom));
  if (clamped === mapView.zoom) return;
  mapView.zoom = clamped;
  updateMapHud();
  renderSatelliteTiles();
}

function updateInputControls() {
  const hasText = coordinates.value.trim().length > 0;
  const validPair = coordinatePair(coordinates.value);
  clearBtn.hidden = enabled || !hasText;
  copyBtn.hidden = validPair === null;
  fieldHint.textContent = enabled ? 'Terkunci' : validPair ? '' : '±90, ±180';
}

function render(errorMessage = '', forceZoomReset = false) {
  const hasError = Boolean(errorMessage);
  document.body.classList.toggle('is-active', enabled);
  document.body.classList.toggle('has-error', hasError);

  signalLabel.textContent = enabled ? 'Aktif' : 'Nonaktif';
  toggleLabel.textContent = enabled ? 'Nonaktifkan' : 'Aktifkan';
  toggle.classList.toggle('active', enabled);
  coordinates.disabled = enabled;

  if (hasError) {
    status.textContent = errorMessage;
  } else {
    status.textContent = enabled
      ? 'Lokasi pilihan aktif pada halaman web.'
      : 'Lokasi pilihan nonaktif.';
  }

  updateInputControls();
  syncMapToInput(forceZoomReset);
}

function triggerError(message) {
  render(message);
  inputBox.classList.remove('shake');
  void inputBox.offsetWidth;
  inputBox.classList.add('shake');
  coordinates.focus();
}

async function activate() {
  const pair = coordinatePair(coordinates.value);
  if (pair === null) {
    triggerError(ERROR_MESSAGE);
    return;
  }
  await store.setLocal(pair);
  await store.setSession({ enabled: true });
  enabled = true;
  render();
}

async function deactivate() {
  await store.setSession({ enabled: false });
  enabled = false;
  render();
}

Promise.all([
  store.getLocal(['latitude', 'longitude']),
  store.getSession('enabled'),
]).then(([stored, session]) => {
  enabled = session.enabled === true;
  coordinates.value =
    stored.latitude != null && stored.longitude != null
      ? `${stored.latitude}, ${stored.longitude}`
      : '';
  render('', true);
});

coordinates.addEventListener('input', () => {
  if (document.body.classList.contains('has-error')) {
    render();
  } else {
    updateInputControls();
    syncMapToInput();
  }
});

coordinates.addEventListener('paste', (event) => {
  const pasted = event.clipboardData?.getData('text');
  if (!pasted) return;
  const extracted = extractCoordinatesFromText(pasted);
  if (!extracted) return;
  event.preventDefault();
  coordinates.value = extracted;
  render('', true);
});

coordinates.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !enabled) {
    event.preventDefault();
    activate();
  }
});

clearBtn.addEventListener('click', () => {
  if (enabled) return;
  coordinates.value = '';
  render();
  coordinates.focus();
});

copyBtn.addEventListener('click', async () => {
  const pair = coordinatePair(coordinates.value);
  if (!pair) return;
  const text = `${pair.latitude}, ${pair.longitude}`;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const helper = document.createElement('textarea');
    helper.value = text;
    helper.setAttribute('readonly', '');
    helper.style.position = 'fixed';
    helper.style.opacity = '0';
    document.body.appendChild(helper);
    helper.select();
    document.execCommand('copy');
    helper.remove();
  }
  copyBtn.classList.add('is-copied');
  copyBtn.textContent = 'Tersalin';
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => {
    copyBtn.classList.remove('is-copied');
    copyBtn.textContent = 'Salin';
  }, 1500);
});

labelToggle.addEventListener('click', () => {
  showLabels = !showLabels;
  labelToggle.setAttribute('aria-pressed', String(showLabels));
  renderSatelliteTiles();
});

zoomInBtn.addEventListener('click', () => setZoom(mapView.zoom + 1));
zoomOutBtn.addEventListener('click', () => setZoom(mapView.zoom - 1));

mapStage.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    const now = Date.now();
    if (now - lastWheelAt < 130) return;
    lastWheelAt = now;
    if (event.deltaY < 0) setZoom(mapView.zoom + 1);
    else if (event.deltaY > 0) setZoom(mapView.zoom - 1);
  },
  { passive: false }
);

mapStage.addEventListener('pointerdown', (event) => {
  if (enabled || event.button !== 0) return;
  if (event.target.closest('.zoom-stack, .map-top-left')) return;
  mapStage.setPointerCapture(event.pointerId);
  dragState = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    startWorld: latLonToWorldPx(mapView.latitude, mapView.longitude, mapView.zoom),
    moved: false,
  };
});

mapStage.addEventListener('pointermove', (event) => {
  if (!dragState || event.pointerId !== dragState.pointerId) return;
  const dx = event.clientX - dragState.startX;
  const dy = event.clientY - dragState.startY;
  if (!dragState.moved && Math.hypot(dx, dy) < 4) return;

  dragState.moved = true;
  mapStage.classList.add('is-dragging');

  const activeLayer = tileLayers.lastElementChild;
  if (activeLayer) {
    activeLayer.style.transform = `translate(${dx}px, ${dy}px)`;
  }

  const nextCenter = worldPxToLatLon(
    dragState.startWorld.x - dx,
    dragState.startWorld.y - dy,
    mapView.zoom
  );
  mapView.latitude = nextCenter.latitude;
  mapView.longitude = nextCenter.longitude;
  mapView.hasPin = true;

  coordinates.value = `${nextCenter.latitude.toFixed(6)}, ${nextCenter.longitude.toFixed(6)}`;
  if (document.body.classList.contains('has-error')) {
    document.body.classList.remove('has-error');
    status.textContent = 'Lokasi pilihan nonaktif.';
  }
  updateInputControls();
  updateMapHud();
});

const finishDrag = (event) => {
  if (!dragState || event.pointerId !== dragState.pointerId) return;
  const didMove = dragState.moved;
  dragState = null;
  mapStage.classList.remove('is-dragging');
  if (didMove) {
    renderSatelliteTiles();
  }
};

mapStage.addEventListener('pointerup', finishDrag);
mapStage.addEventListener('pointercancel', finishDrag);

toggle.addEventListener('click', () => {
  if (enabled) {
    deactivate();
  } else {
    activate();
  }
});
