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

function isHostnameInScope(hostname, scopeMode, allowlist) {
  if (scopeMode === 'all') return true;
  const host = normalizeDomain(hostname);
  if (!host) return false;
  return allowlist.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

async function getGpsState() {
  try {
    const [local, session] = await Promise.all([
      chrome.storage.local.get(['latitude', 'longitude', 'scopeMode', 'allowlist']),
      chrome.storage.session.get('enabled'),
    ]);
    const lat = Number(local.latitude ?? 0);
    const lon = Number(local.longitude ?? 0);
    return {
      enabled: session.enabled === true,
      latitude: Number.isFinite(lat) && Math.abs(lat) <= 90 ? lat : 0,
      longitude: Number.isFinite(lon) && Math.abs(lon) <= 180 ? lon : 0,
      scopeMode: normalizeScopeMode(local.scopeMode),
      allowlist: normalizeAllowlist(local.allowlist),
    };
  } catch {
    return { enabled: false, latitude: 0, longitude: 0, scopeMode: 'all', allowlist: [] };
  }
}

function resolveTabPayload(state, tabUrl) {
  if (!state.enabled) {
    return { enabled: false, latitude: state.latitude, longitude: state.longitude };
  }
  if (state.scopeMode === 'all') {
    return { enabled: true, latitude: state.latitude, longitude: state.longitude };
  }
  const host = extractHostFromUrl(tabUrl);
  const active = host ? isHostnameInScope(host, state.scopeMode, state.allowlist) : false;
  return { enabled: active, latitude: state.latitude, longitude: state.longitude };
}

async function syncBadge(enabled) {
  try {
    const isActive =
      typeof enabled === 'boolean'
        ? enabled
        : (await chrome.storage.session.get('enabled')).enabled === true;
    if (isActive) {
      await chrome.action.setBadgeBackgroundColor({ color: '#15803D' });
      await chrome.action.setBadgeText({ text: 'GPS' });
    } else {
      await chrome.action.setBadgeText({ text: '' });
    }
  } catch {
    // Ignore badge errors in restricted contexts
  }
}

async function broadcastState() {
  const state = await getGpsState();
  await syncBadge(state.enabled);
  if (!chrome.tabs?.query) return;
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab.id) continue;
      const payload = resolveTabPayload(state, tab.url);
      chrome.tabs
        .sendMessage(tab.id, { action: 'GPS_STATE_UPDATED', settings: payload })
        .catch(() => {});
    }
  } catch {
    // Ignore tab broadcast errors
  }
}

function isTrustedExtensionSender(sender) {
  if (!sender || sender.id !== chrome.runtime.id || sender.tab) return false;
  const baseUrl = chrome.runtime.getURL('');
  return typeof sender.url === 'string' && sender.url.startsWith(baseUrl);
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!message || typeof message !== 'object') return;

  if (message.action === 'GPS_GET_STATE') {
    getGpsState().then((state) => {
      if (sender.tab) {
        respond(resolveTabPayload(state, sender.tab.url || sender.url));
      } else {
        respond(state);
      }
    });
    return true;
  }

  if (message.action === 'GPS_SET_STATE') {
    if (!isTrustedExtensionSender(sender)) {
      respond({ ok: false, error: 'Unauthorized sender' });
      return;
    }
    (async () => {
      const patchLocal = {};
      if (typeof message.latitude === 'number') {
        if (!Number.isFinite(message.latitude) || Math.abs(message.latitude) > 90) {
          return { ok: false, error: 'Invalid latitude' };
        }
        patchLocal.latitude = message.latitude;
      }
      if (typeof message.longitude === 'number') {
        if (!Number.isFinite(message.longitude) || Math.abs(message.longitude) > 180) {
          return { ok: false, error: 'Invalid longitude' };
        }
        patchLocal.longitude = message.longitude;
      }
      if (message.scopeMode === 'all' || message.scopeMode === 'allowlist') {
        patchLocal.scopeMode = message.scopeMode;
      }
      if (Array.isArray(message.allowlist)) {
        patchLocal.allowlist = normalizeAllowlist(message.allowlist);
      }
      if (Object.keys(patchLocal).length > 0) {
        await chrome.storage.local.set(patchLocal);
      }
      if (typeof message.enabled === 'boolean') {
        await chrome.storage.session.set({ enabled: message.enabled });
      }
      await broadcastState();
      return { ok: true };
    })().then(respond, (err) => respond({ ok: false, error: String(err?.message || err) }));
    return true;
  }
});

// Remove the persistent flag left by earlier versions when upgrading.
chrome.runtime.onInstalled.addListener(async () => {
  await chrome.storage.local.remove('enabled');
  await syncBadge();
});

chrome.runtime.onStartup?.addListener(() => {
  syncBadge();
});

chrome.windows.onRemoved.addListener(async () => {
  const windows = await chrome.windows.getAll({ windowTypes: ['normal'] });
  if (windows.length === 0) {
    await chrome.storage.session.remove('enabled');
    await syncBadge(false);
  }
});
