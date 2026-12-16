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
const presetNameInput = document.querySelector('#preset-name');
const presetSaveBtn = document.querySelector('#preset-save');
const presetListEl = document.querySelector('#preset-list');
const scopeAllBtn = document.querySelector('#scope-all');
const scopeAllowlistBtn = document.querySelector('#scope-allowlist');
const allowlistPanel = document.querySelector('#allowlist-panel');
const allowlistInput = document.querySelector('#allowlist-input');
const allowlistAddBtn = document.querySelector('#allowlist-add');
const allowlistCurrentBtn = document.querySelector('#allowlist-current');
const allowlistChipsEl = document.querySelector('#allowlist-chips');
const themeToggleBtn = document.querySelector('#theme-toggle');

function applyTheme(mode) {
  if (mode === 'light' || mode === 'dark') {
    document.documentElement.dataset.theme = mode;
  } else {
    delete document.documentElement.dataset.theme;
  }
}

function isCurrentlyDark() {
  const cur = document.documentElement.dataset.theme;
  if (cur === 'dark') return true;
  if (cur === 'light') return false;
  return window.matchMedia?.('(prefers-color-scheme: dark)')?.matches ?? false;
}

const ERROR_MESSAGE =
  'Tempel latitude, longitude (contoh: -7.280031768790408, 112.79311753643455). Batas: ±90, ±180.';
const ALLOWLIST_EMPTY_MESSAGE =
  'Tambahkan minimal satu domain agar Fake Location aktif pada daftar situs.';

let enabled = false;
let scopeMode = 'all';
let allowlist = [];
let presets = [];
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

const hasRuntimeMessaging =
  typeof chrome !== 'undefined' && Boolean(chrome.runtime?.sendMessage);

const store = {
  getLocal(keys) {
    if (hasChromeStorage) return chrome.storage.local.get(keys);
    try {
      const raw = localStorage.getItem('fakeLocation:local');
      const parsed = raw ? JSON.parse(raw) : {};
      return Promise.resolve(parsed);
    } catch {
      return Promise.resolve({});
    }
  },
  setLocal(value) {
    if (hasChromeStorage) return chrome.storage.local.set(value);
    try {
      const raw = localStorage.getItem('fakeLocation:local');
      const prev = raw ? JSON.parse(raw) : {};
      localStorage.setItem('fakeLocation:local', JSON.stringify({ ...prev, ...value }));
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

function normalizeScopeMode(raw) {
  return raw === 'allowlist' ? 'allowlist' : 'all';
}

function normalizeDomain(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let text = raw.trim().toLowerCase();
  if (!text) return '';
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
      text = new URL(text).hostname;
    } else if (text.includes('/')) {
      text = text.split('/')[0] || '';
    }
  } catch {
    return '';
  }
  text = text.replace(/:\d+$/, '').replace(/^\*\./, '').replace(/^www\./, '').replace(/\.$/, '');
  if (!text || text.length > 253 || /\s/.test(text)) return '';
  if (text === 'localhost') return 'localhost';
  if (!text.includes('.') || text.includes('..')) return '';
  const labels = text.split('.');
  if (labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    return '';
  }
  return text;
}

function normalizeAllowlist(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const norm = normalizeDomain(item);
    if (norm) seen.add(norm);
  }
  return Array.from(seen).slice(0, 64);
}

function normalizePresets(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seenIds = new Set();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const name = typeof entry.name === 'string' ? entry.name.trim().slice(0, 40) : '';
    const lat = Number(entry.latitude);
    const lon = Number(entry.longitude);
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `${name}-${out.length}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    out.push({ id, name, latitude: lat, longitude: lon });
    if (out.length >= 24) break;
  }
  return out;
}

function extractHostFromUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.protocol.startsWith('http')) return '';
    return parsed.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

async function patchGpsState(patch) {
  if (hasRuntimeMessaging) {
    try {
      const res = await chrome.runtime.sendMessage({ action: 'GPS_SET_STATE', ...patch });
      if (res?.ok) return;
    } catch {
      // Fall back to direct storage update
    }
  }
  const localPatch = {};
  if (typeof patch.latitude === 'number') localPatch.latitude = patch.latitude;
  if (typeof patch.longitude === 'number') localPatch.longitude = patch.longitude;
  if (patch.scopeMode) localPatch.scopeMode = normalizeScopeMode(patch.scopeMode);
  if (Array.isArray(patch.allowlist)) localPatch.allowlist = normalizeAllowlist(patch.allowlist);
  if (Object.keys(localPatch).length > 0) await store.setLocal(localPatch);
  if (typeof patch.enabled === 'boolean') await store.setSession({ enabled: patch.enabled });
}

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
  img.referrerPolicy = 'no-referrer';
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
  const stageW = mapStage.clientWidth || 380;
  const stageH = mapStage.clientHeight || 176;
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

function renderPresetsAndScope() {
  presetListEl.replaceChildren();
  if (presets.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'chip-empty';
    empty.textContent = 'Belum ada preset lokasi.';
    presetListEl.appendChild(empty);
  } else {
    for (const preset of presets) {
      const chip = document.createElement('div');
      chip.className = 'chip';

      const applyBtn = document.createElement('button');
      applyBtn.type = 'button';
      applyBtn.className = 'chip-apply';
      applyBtn.disabled = enabled;
      applyBtn.textContent = preset.name;
      applyBtn.title = `${preset.latitude.toFixed(5)}, ${preset.longitude.toFixed(5)}`;
      applyBtn.addEventListener('click', () => {
        if (enabled) return;
        coordinates.value = `${preset.latitude}, ${preset.longitude}`;
        render('', true);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'chip-del';
      delBtn.textContent = '×';
      delBtn.setAttribute('aria-label', `Hapus ${preset.name}`);
      delBtn.addEventListener('click', async () => {
        presets = presets.filter((item) => item.id !== preset.id);
        await store.setLocal({ presets });
        renderPresetsAndScope();
      });

      chip.append(applyBtn, delBtn);
      presetListEl.appendChild(chip);
    }
  }

  scopeAllBtn.classList.toggle('is-active', scopeMode === 'all');
  scopeAllowlistBtn.classList.toggle('is-active', scopeMode === 'allowlist');
  allowlistPanel.hidden = scopeMode !== 'allowlist';

  allowlistChipsEl.replaceChildren();
  if (allowlist.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'chip-empty';
    empty.textContent = 'Tambahkan domain agar Fake Location hanya aktif di situs tersebut.';
    allowlistChipsEl.appendChild(empty);
  } else {
    for (const domain of allowlist) {
      const chip = document.createElement('div');
      chip.className = 'chip';

      const lbl = document.createElement('span');
      lbl.className = 'chip-label';
      lbl.textContent = domain;

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'chip-del';
      delBtn.textContent = '×';
      delBtn.setAttribute('aria-label', `Hapus ${domain}`);
      delBtn.addEventListener('click', async () => {
        allowlist = allowlist.filter((d) => d !== domain);
        await patchGpsState({ allowlist });
        renderPresetsAndScope();
      });

      chip.append(lbl, delBtn);
      allowlistChipsEl.appendChild(chip);
    }
  }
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
  renderPresetsAndScope();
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
  if (scopeMode === 'allowlist' && allowlist.length === 0) {
    triggerError(ALLOWLIST_EMPTY_MESSAGE);
    return;
  }
  await patchGpsState({
    enabled: true,
    latitude: pair.latitude,
    longitude: pair.longitude,
    scopeMode,
    allowlist,
  });
  enabled = true;
  render();
}

async function deactivate() {
  await patchGpsState({ enabled: false });
  enabled = false;
  render();
}

async function saveCurrentAsPreset() {
  const pair = coordinatePair(coordinates.value);
  if (!pair) {
    triggerError(ERROR_MESSAGE);
    return;
  }
  const rawName = presetNameInput.value.trim().slice(0, 40);
  const name = rawName || `${pair.latitude.toFixed(3)}, ${pair.longitude.toFixed(3)}`;
  const nextPreset = {
    id: `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name,
    latitude: pair.latitude,
    longitude: pair.longitude,
  };
  presets = [nextPreset, ...presets.filter((p) => p.name.toLowerCase() !== name.toLowerCase())].slice(0, 24);
  presetNameInput.value = '';
  await store.setLocal({ presets });
  renderPresetsAndScope();
}

async function applyScopeMode(nextMode) {
  scopeMode = normalizeScopeMode(nextMode);
  await patchGpsState({ scopeMode });
  renderPresetsAndScope();
}

async function addAllowlistDomain(rawDomain) {
  const domain = normalizeDomain(rawDomain);
  if (!domain) return;
  allowlist = Array.from(new Set([...allowlist, domain])).slice(0, 64);
  allowlistInput.value = '';
  await patchGpsState({ allowlist });
  renderPresetsAndScope();
}

Promise.all([
  store.getLocal(['latitude', 'longitude', 'scopeMode', 'allowlist', 'presets', 'theme']),
  store.getSession('enabled'),
]).then(([stored, session]) => {
  applyTheme(stored.theme);
  enabled = session.enabled === true;
  scopeMode = normalizeScopeMode(stored.scopeMode);
  allowlist = normalizeAllowlist(stored.allowlist);
  presets = normalizePresets(stored.presets);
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

presetSaveBtn.addEventListener('click', () => {
  saveCurrentAsPreset();
});

presetNameInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    saveCurrentAsPreset();
  }
});

scopeAllBtn.addEventListener('click', () => {
  applyScopeMode('all');
});

scopeAllowlistBtn.addEventListener('click', () => {
  applyScopeMode('allowlist');
});

allowlistAddBtn.addEventListener('click', () => {
  addAllowlistDomain(allowlistInput.value);
});

allowlistInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    addAllowlistDomain(allowlistInput.value);
  }
});

allowlistCurrentBtn.addEventListener('click', async () => {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) return;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const host = extractHostFromUrl(tab?.url);
    if (host) await addAllowlistDomain(host);
  } catch {
    // Ignore tab query errors in preview
  }
});

themeToggleBtn?.addEventListener('click', () => {
  const next = isCurrentlyDark() ? 'light' : 'dark';
  applyTheme(next);
  store.setLocal({ theme: next });
});
