/* ==========================================================================
   Lumina Sniffer — Background Service Worker (Manifest V3)
   Network media/3D sniffer, smart download paths, offscreen audio hub,
   per-tab UA DNR spoofer, clean-link menus, cookie inspector
   ========================================================================== */
importScripts(
  '../shared/formats.js',
  '../shared/storage.js',
  '../shared/download_path.js',
  '../shared/audio_protocol.js',
  '../shared/url_cleaner.js',
  '../shared/ua_presets.js',
  '../shared/media_intel.js'
);

const {
  detectMedia,
  normalizeMediaKey,
  deriveFilename,
  sanitizeFilename
} = globalThis.LuminaFormats;

const {
  loadSettings,
  saveSettings,
  resolveEffectiveUnlockRule,
  updateSiteRule,
  getHostname
} = globalThis.LuminaStorage;

const {
  DEFAULT_DOWNLOAD_TEMPLATE,
  buildDownloadPath,
  sanitizeRelativeDownloadPath
} = globalThis.LuminaDownloadPath;

const {
  MSG: AUDIO_MSG,
  OFFSCREEN_DOCUMENT_PATH,
  OFFSCREEN_REASONS,
  OFFSCREEN_JUSTIFICATION,
  TARGET_OFFSCREEN,
  normalizeAudioConfig,
  isDefaultAudioConfig,
  createDefaultTabAudioState,
  buildRecordingFilename
} = globalThis.LuminaAudioProtocol;

const {
  cleanAndUnwrapUrl,
  isSafeHttpUrl
} = globalThis.LuminaUrlCleaner;

const {
  SPOOF_STORAGE_KEY,
  getUaPreset,
  computeTabUaRuleId,
  buildTabUaDnrRule,
  serializePresetForTab
} = globalThis.LuminaUaPresets;

const MAX_ITEMS_PER_TAB = 500;
const MAX_SEGMENTS_PER_TAB = 40;
const SESSION_PREFIX = 'lumina_tab_media_';
const UA_SESSION_KEY = 'lumina_tab_ua_map_v1';

/** @type {Map<number, Map<string, object>>} */
const tabMediaMap = new Map();
/** @type {Map<number, Promise<Map<string, object>>>} */
const tabLoadPromises = new Map();
/** @type {Map<number, number>} */
const tabSegmentCount = new Map();
/** @type {Map<number, string>} */
const tabLastOriginPath = new Map();
/** @type {Map<number, object>} Active playing <video> snapshot reported by content script */
const tabActiveVideoMap = new Map();
/** @type {Map<number, ReturnType<typeof setTimeout>>} */
const persistTimers = new Map();
/** @type {Map<number, ReturnType<typeof setTimeout>>} */
const broadcastTimers = new Map();

// Offscreen & Recording State
/** @type {Promise<void>|null} */
let offscreenCreatingPromise = null;
/** @type {Map<number, Promise<unknown>>} Per-tab serialization queue for tabCapture/audio ops */
const tabAudioLocks = new Map();
/** @type {Set<string>} */
const handledRecordingIds = new Set();
/** @type {Map<number, string>} downloadId -> blobUrl */
const pendingRecordingDownloads = new Map();

// Per-Tab UA Spoofing Map
/** @type {Map<number, string>} */
const tabUaPresetMap = new Map();
let tabUaLoaded = false;

// -------------------- Tab Media Registry Helpers --------------------

function recomputeTabSegmentCount(tabId, map) {
  let segCount = 0;
  if (map) {
    for (const item of map.values()) {
      if (item && (item.isSegment || isSegmentUrl(item.url, item.format))) {
        segCount++;
      }
    }
  }
  tabSegmentCount.set(tabId, segCount);
  return segCount;
}

async function ensureTabStoreLoaded(tabId) {
  if (tabMediaMap.has(tabId)) return tabMediaMap.get(tabId);
  if (tabLoadPromises.has(tabId)) return tabLoadPromises.get(tabId);

  const loadPromise = (async () => {
    const map = new Map();
    try {
      if (chrome.storage && chrome.storage.session) {
        const key = SESSION_PREFIX + tabId;
        const res = await chrome.storage.session.get(key);
        const arr = res[key];
        if (Array.isArray(arr)) {
          for (const item of arr) {
            if (item && item.key) map.set(item.key, item);
          }
        }
      }
    } catch {
      // Ignore session storage errors
    }

    // If tab was cleared/populated concurrently while loading, merge safely without dropping new items
    const existing = tabMediaMap.get(tabId);
    if (existing) {
      for (const [k, v] of existing.entries()) {
        map.set(k, v);
      }
    }
    tabMediaMap.set(tabId, map);
    recomputeTabSegmentCount(tabId, map);
    return map;
  })().finally(() => {
    if (tabLoadPromises.get(tabId) === loadPromise) {
      tabLoadPromises.delete(tabId);
    }
  });

  tabLoadPromises.set(tabId, loadPromise);
  return loadPromise;
}

function schedulePersist(tabId) {
  if (!chrome.storage || !chrome.storage.session) return;
  if (persistTimers.has(tabId)) return;
  const timer = setTimeout(async () => {
    persistTimers.delete(tabId);
    const map = tabMediaMap.get(tabId);
    if (!map) return;
    try {
      const list = Array.from(map.values()).slice(-300);
      await chrome.storage.session.set({ [SESSION_PREFIX + tabId]: list });
    } catch {
      // Ignore quota errors on large data URLs
    }
  }, 450);
  persistTimers.set(tabId, timer);
}

function scheduleBroadcast(tabId) {
  if (broadcastTimers.has(tabId)) return;
  const timer = setTimeout(async () => {
    broadcastTimers.delete(tabId);
    const stats = getTabStats(tabId);
    updateBadgeForTab(tabId, stats).catch(() => {});
    // Notify UI panels (Popup / SidePanel)
    chrome.runtime.sendMessage({
      type: 'MEDIA_UPDATED',
      tabId,
      stats
    }).catch(() => {});
    // Notify floating widget in the tab
    chrome.tabs.sendMessage(tabId, {
      type: 'TAB_MEDIA_STATS',
      stats
    }).catch(() => {});
  }, 220);
  broadcastTimers.set(tabId, timer);
}

function getTabStats(tabId) {
  const map = tabMediaMap.get(tabId);
  if (!map) return { total: 0, videos: 0, audios: 0, images: 0, streams: 0, asset3d: 0, exotic: 0 };
  let videos = 0;
  let audios = 0;
  let images = 0;
  let streams = 0;
  let asset3d = 0;
  let exotic = 0;
  for (const item of map.values()) {
    if (item.category === 'video') videos++;
    else if (item.category === 'audio') audios++;
    else if (item.category === 'stream') streams++;
    else if (item.category === 'asset3d') asset3d++;
    else images++;
    if (item.exotic) exotic++;
  }
  return { total: map.size, videos, audios, images, streams, asset3d, exotic };
}

async function updateBadgeForTab(tabId, stats) {
  try {
    const tab = await chrome.tabs.get(tabId);
    const settings = await loadSettings();
    const rule = resolveEffectiveUnlockRule(settings, tab.url || '');
    const count = stats ? stats.total : 0;
    const text = count > 999 ? '999+' : count > 0 ? String(count) : rule.enabled ? 'ON' : '';
    await chrome.action.setBadgeText({ tabId, text });
    await chrome.action.setBadgeBackgroundColor({
      tabId,
      color: rule.enabled
        ? '#28cd41'
        : stats && (stats.videos > 0 || stats.streams > 0 || stats.asset3d > 0)
        ? '#5e5ce6'
        : '#0a84ff'
    });
    if (chrome.action.setBadgeTextColor) {
      await chrome.action.setBadgeTextColor({ tabId, color: '#ffffff' });
    }
  } catch {
    // Tab may have closed
  }
}

function isSegmentUrl(url, format) {
  const f = (format || '').toUpperCase();
  if (f === 'TS' || f === 'M4S') return true;
  return /\.(ts|m4s)(\?|$)/i.test(url || '');
}

function upsertMedia(tabId, rawItem) {
  if (tabId == null || tabId < 0 || !rawItem || !rawItem.url) return null;
  if (rawItem.url.startsWith('chrome-extension://') || rawItem.url.startsWith('moz-extension://')) {
    return null;
  }

  let map = tabMediaMap.get(tabId);
  if (!map) {
    map = new Map();
    tabMediaMap.set(tabId, map);
  }

  const key = normalizeMediaKey(rawItem.url);
  if (!key) return null;

  const existing = map.get(key);
  const seg = isSegmentUrl(rawItem.url, rawItem.format);

  if (!existing && seg) {
    const curSeg = tabSegmentCount.get(tabId) || 0;
    if (curSeg >= MAX_SEGMENTS_PER_TAB) {
      // Drop excess tiny stream segments when cap reached
      return null;
    }
    tabSegmentCount.set(tabId, curSeg + 1);
  }

  const now = Date.now();
  let merged;
  if (existing) {
    const preferNewFormat =
      (rawItem.source === 'network' && existing.source !== 'network' && rawItem.format && rawItem.format !== 'IMG*' && rawItem.format !== 'VIDEO') ||
      (existing.format === 'IMG*' && rawItem.format && rawItem.format !== 'IMG*');

    merged = {
      ...existing,
      ...rawItem,
      key,
      id: existing.id,
      tabId,
      category:
        existing.category === 'stream'
          ? 'stream'
          : existing.category === 'asset3d'
          ? 'asset3d'
          : (rawItem.category || existing.category),
      assetKind: rawItem.assetKind || existing.assetKind || '',
      format: preferNewFormat ? rawItem.format : (existing.format || rawItem.format),
      ext: preferNewFormat ? rawItem.ext : (existing.ext || rawItem.ext),
      mime: rawItem.mime || existing.mime || '',
      exotic: Boolean(existing.exotic || rawItem.exotic),
      size: Math.max(Number(existing.size || 0), Number(rawItem.size || 0)),
      width: Math.max(Number(existing.width || 0), Number(rawItem.width || 0)),
      height: Math.max(Number(existing.height || 0), Number(rawItem.height || 0)),
      duration: Math.max(Number(existing.duration || 0), Number(rawItem.duration || 0)),
      poster: rawItem.poster || existing.poster || '',
      previewDataUrl: rawItem.previewDataUrl || existing.previewDataUrl || '',
      isPlaying: rawItem.isPlaying !== undefined ? Boolean(rawItem.isPlaying) : Boolean(existing.isPlaying),
      filenameHint: rawItem.filenameHint || existing.filenameHint || '',
      alt: rawItem.alt || existing.alt || '',
      mseCodecs: rawItem.mseCodecs || existing.mseCodecs || '',
      sources: Array.from(new Set([...(existing.sources || [existing.source]), rawItem.source].filter(Boolean))),
      isSegment: Boolean(existing.isSegment || seg),
      frameId: rawItem.frameId != null ? rawItem.frameId : existing.frameId,
      timestamp: existing.timestamp || now,
      updatedAt: now
    };
  } else {
    // Enforce cap
    if (map.size >= MAX_ITEMS_PER_TAB) {
      // Remove oldest small image first
      let evictKey = null;
      for (const [k, v] of map.entries()) {
        if (v.category === 'image' && (v.width || 0) < 120 && (v.size || 0) < 20480) {
          evictKey = k;
          break;
        }
      }
      if (!evictKey) evictKey = map.keys().next().value;
      if (evictKey) {
        const evicted = map.get(evictKey);
        map.delete(evictKey);
        if (evicted && (evicted.isSegment || isSegmentUrl(evicted.url, evicted.format))) {
          tabSegmentCount.set(tabId, Math.max(0, (tabSegmentCount.get(tabId) || 0) - 1));
        }
      }
    }

    merged = {
      id: `m_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      key,
      tabId,
      url: rawItem.url,
      category: rawItem.category || 'image',
      assetKind: rawItem.assetKind || '',
      format: rawItem.format || 'MEDIA',
      ext: rawItem.ext || 'bin',
      mime: rawItem.mime || '',
      exotic: Boolean(rawItem.exotic),
      extensionless: Boolean(rawItem.extensionless),
      isBlob: Boolean(rawItem.isBlob || rawItem.url.startsWith('blob:')),
      isDataUrl: Boolean(rawItem.isDataUrl || rawItem.url.startsWith('data:')),
      isVirtual: Boolean(rawItem.isVirtual || rawItem.url.startsWith('virtual:')),
      isSegment: seg,
      size: Number(rawItem.size || 0),
      width: Number(rawItem.width || 0),
      height: Number(rawItem.height || 0),
      duration: Number(rawItem.duration || 0),
      poster: rawItem.poster || '',
      previewDataUrl: rawItem.previewDataUrl || '',
      isPlaying: Boolean(rawItem.isPlaying),
      filenameHint: rawItem.filenameHint || '',
      alt: rawItem.alt || '',
      mseCodecs: rawItem.mseCodecs || '',
      source: rawItem.source || 'network',
      sources: [rawItem.source || 'network'],
      frameId: rawItem.frameId != null ? rawItem.frameId : 0,
      timestamp: now,
      updatedAt: now
    };
  }

  map.set(key, merged);
  schedulePersist(tabId);
  scheduleBroadcast(tabId);
  return merged;
}

function clearTabMedia(tabId) {
  if (persistTimers.has(tabId)) {
    clearTimeout(persistTimers.get(tabId));
    persistTimers.delete(tabId);
  }
  tabLoadPromises.delete(tabId);
  tabMediaMap.set(tabId, new Map());
  tabSegmentCount.set(tabId, 0);
  tabActiveVideoMap.delete(tabId);
  if (chrome.storage && chrome.storage.session) {
    chrome.storage.session.remove(SESSION_PREFIX + tabId).catch(() => {});
  }
  scheduleBroadcast(tabId);
}

// -------------------- Network Layer Sniffing --------------------

function parseHeader(headers, name) {
  if (!Array.isArray(headers)) return '';
  const target = name.toLowerCase();
  for (const h of headers) {
    if (h.name && h.name.toLowerCase() === target) {
      return h.value || '';
    }
  }
  return '';
}

function parseSizeFromHeaders(contentLength, contentRange) {
  if (contentRange) {
    // e.g. bytes 0-1048575/12345678
    const m = contentRange.match(/\/(\d+)\s*$/);
    if (m) return Number(m[1]) || 0;
  }
  if (contentLength) {
    return Number(contentLength) || 0;
  }
  return 0;
}

function parseFilenameFromDisposition(disposition) {
  if (!disposition) return '';
  const utf8 = disposition.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (utf8) {
    try {
      return decodeURIComponent(utf8[1].trim());
    } catch {
      return utf8[1].trim();
    }
  }
  const plain = disposition.match(/filename\s*=\s*"?([^";]+)"?/i);
  return plain ? plain[1].trim() : '';
}

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0) return;
    if (details.initiator && details.initiator.startsWith('chrome-extension://')) return;
    if (details.statusCode && (details.statusCode < 200 || details.statusCode >= 400)) return;

    const mime = parseHeader(details.responseHeaders, 'content-type');
    const contentLength = parseHeader(details.responseHeaders, 'content-length');
    const contentRange = parseHeader(details.responseHeaders, 'content-range');
    const disposition = parseHeader(details.responseHeaders, 'content-disposition');
    const size = parseSizeFromHeaders(contentLength, contentRange);

    const detected = detectMedia({
      url: details.url,
      mime,
      size,
      contentRange,
      resourceType: details.type
    });

    if (!detected) return;

    // Ignore 0-byte tracking beacons when tiny image without meaningful size
    if (detected.category === 'image' && size > 0 && size < 90 && !detected.exotic) {
      return;
    }

    const filenameHint = parseFilenameFromDisposition(disposition);
    const mediaPayload = {
      url: details.url,
      ...detected,
      size,
      filenameHint,
      source: 'network',
      frameId: details.frameId || 0
    };

    if (!tabMediaMap.has(details.tabId)) {
      ensureTabStoreLoaded(details.tabId)
        .then(() => {
          upsertMedia(details.tabId, mediaPayload);
        })
        .catch(() => {});
    } else {
      upsertMedia(details.tabId, mediaPayload);
    }
  },
  { urls: ['<all_urls>'] },
  ['responseHeaders']
);

// -------------------- Tab Lifecycle --------------------

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'loading' && changeInfo.url) {
    try {
      const u = new URL(changeInfo.url);
      const sig = `${u.origin}${u.pathname}${u.search}`;
      const prev = tabLastOriginPath.get(tabId);
      if (prev && prev !== sig) {
        clearTabMedia(tabId);
      }
      tabLastOriginPath.set(tabId, sig);
    } catch {
      clearTabMedia(tabId);
    }
  }
  if (changeInfo.status === 'complete' && tab && tab.url) {
    updateBadgeForTab(tabId, getTabStats(tabId)).catch(() => {});
  }
  if (changeInfo.status === 'loading' || changeInfo.status === 'complete') {
    const candidateUrl = (tab && tab.url) || changeInfo.url || '';
    if (!candidateUrl || /^https?:/i.test(candidateUrl)) {
      ensureTabUaLoaded()
        .then(() => {
          const activePresetId = tabUaPresetMap.get(tabId);
          if (activePresetId && activePresetId !== 'default') {
            return syncUaPresetToTabFrames(tabId, activePresetId);
          }
          return undefined;
        })
        .catch(() => {});
    }
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (persistTimers.has(tabId)) {
    clearTimeout(persistTimers.get(tabId));
    persistTimers.delete(tabId);
  }
  if (broadcastTimers.has(tabId)) {
    clearTimeout(broadcastTimers.get(tabId));
    broadcastTimers.delete(tabId);
  }
  tabLoadPromises.delete(tabId);
  tabMediaMap.delete(tabId);
  tabSegmentCount.delete(tabId);
  tabLastOriginPath.delete(tabId);
  tabActiveVideoMap.delete(tabId);
  if (chrome.storage && chrome.storage.session) {
    chrome.storage.session.remove(SESSION_PREFIX + tabId).catch(() => {});
  }
  // Release tab audio/video capture & close AudioContext in Offscreen Document
  releaseTabAudioIfActive(tabId).catch(() => {});
  // Remove per-tab DNR UA spoofing session rule
  clearTabUaRule(tabId).catch(() => {});
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  updateBadgeForTab(tabId, getTabStats(tabId)).catch(() => {});
});

// -------------------- Context Menus & Shortcuts --------------------

function registerContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'lumina_root',
      title: '轻羽嗅探 · 媒体与解锁',
      contexts: ['all']
    });
    chrome.contextMenus.create({
      id: 'lumina_toggle_unlock',
      parentId: 'lumina_root',
      title: '切换当前网站解除限制（右键/框选/复制）',
      contexts: ['all']
    });
    chrome.contextMenus.create({
      id: 'lumina_open_sidepanel',
      parentId: 'lumina_root',
      title: '打开常驻侧边栏面板',
      contexts: ['all']
    });
    chrome.contextMenus.create({
      id: 'lumina_download_src',
      parentId: 'lumina_root',
      title: '直接下载此媒体（原格式）',
      contexts: ['image', 'video', 'audio']
    });
    chrome.contextMenus.create({
      id: 'lumina_rescan',
      parentId: 'lumina_root',
      title: '立即深度重新扫描本页媒体',
      contexts: ['all']
    });
    chrome.contextMenus.create({
      id: 'lumina_edit_page_text',
      parentId: 'lumina_root',
      title: '切换自由修改网页文字（免 F12）',
      contexts: ['all']
    });
    chrome.contextMenus.create({
      id: 'lumina_pick_element',
      parentId: 'lumina_root',
      title: '拾取元素改字 / 隐藏元素',
      contexts: ['all']
    });
    chrome.contextMenus.create({
      id: 'lumina_copy_clean_page_url',
      parentId: 'lumina_root',
      title: '复制当前页面清爽链接（去追踪参数）',
      contexts: ['all']
    });
    chrome.contextMenus.create({
      id: 'lumina_copy_clean_link_url',
      parentId: 'lumina_root',
      title: '复制此链接清爽地址（去中转与追踪）',
      contexts: ['link']
    });
  });
}

async function syncActionClickBehavior(providedSettings) {
  if (!chrome.sidePanel || typeof chrome.sidePanel.setPanelBehavior !== 'function') return;
  try {
    const s = providedSettings || (await loadSettings());
    const openPanelOnActionClick = s.openSidePanelOnClick !== false;
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick });
  } catch {
    // Ignore on browsers without sidePanel support
  }
}

chrome.runtime.onInstalled.addListener(() => {
  registerContextMenus();
  syncActionClickBehavior();
});

chrome.runtime.onStartup.addListener(() => {
  registerContextMenus();
  syncActionClickBehavior();
});

// Ensure action click behavior stays synced immediately when SW wakes up
syncActionClickBehavior();

async function toggleSiteUnlockForTab(tab) {
  if (!tab || !tab.id || !tab.url) return;
  const host = getHostname(tab.url);
  if (!host) return;
  const settings = await loadSettings();
  const current = resolveEffectiveUnlockRule(settings, host);
  const nextEnabled = !current.enabled;
  const updated = await updateSiteRule(host, {
    ...current,
    enabled: nextEnabled
  });
  const effective = resolveEffectiveUnlockRule(updated, host);
  chrome.tabs.sendMessage(tab.id, {
    type: 'APPLY_UNLOCK_RULE',
    rule: effective
  }).catch(() => {});
  updateBadgeForTab(tab.id, getTabStats(tab.id)).catch(() => {});
  return effective;
}

async function copyTextInTabWithToast(tabId, text, toastMessage) {
  if (!tabId || !text) return false;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: async (str, toastText) => {
        let copied = false;
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(str);
            copied = true;
          }
        } catch {
          // Fallback below
        }
        if (!copied) {
          try {
            const ta = document.createElement('textarea');
            ta.value = str;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.top = '-9999px';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            copied = document.execCommand('copy');
            ta.remove();
          } catch {
            copied = false;
          }
        }
        if (toastText && document.body) {
          try {
            const old = document.getElementById('__lumina_sw_toast__');
            if (old) old.remove();
            const el = document.createElement('div');
            el.id = '__lumina_sw_toast__';
            el.textContent = copied ? toastText : '复制失败，请手动复制';
            el.style.cssText =
              'position:fixed;left:50%;bottom:26px;transform:translateX(-50%);z-index:2147483647;' +
              'padding:8px 16px;border-radius:999px;background:rgba(20,20,28,0.92);color:#f5f5f7;' +
              'border:1px solid rgba(255,255,255,0.18);font:600 12.5px/1.4 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;' +
              'box-shadow:0 12px 32px rgba(0,0,0,0.45);backdrop-filter:blur(16px);pointer-events:none;transition:opacity 0.22s ease;';
            document.body.appendChild(el);
            setTimeout(() => {
              el.style.opacity = '0';
              setTimeout(() => el.remove(), 260);
            }, 2200);
          } catch {
            // Ignore toast errors on restricted DOMs
          }
        }
      },
      args: [text, toastMessage]
    });
    return true;
  } catch {
    return false;
  }
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab || !tab.id) return;
  if (info.menuItemId === 'lumina_toggle_unlock') {
    await toggleSiteUnlockForTab(tab);
  } else if (info.menuItemId === 'lumina_open_sidepanel') {
    if (chrome.sidePanel && chrome.sidePanel.open) {
      chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
    }
  } else if (info.menuItemId === 'lumina_download_src' && info.srcUrl) {
    const det = detectMedia({ url: info.srcUrl, domHint: info.mediaType === 'video' ? 'video' : 'img' });
    const fallbackName = deriveFilename(info.srcUrl, det || { ext: 'bin', format: 'MEDIA' });
    downloadWithAntiHotlink(
      {
        url: info.srcUrl,
        filename: fallbackName,
        referer: tab.url || '',
        item: { url: info.srcUrl, ...(det || { ext: 'bin', format: 'MEDIA' }), filenameHint: fallbackName },
        tabMeta: { url: tab.url || '', title: tab.title || '' },
        batchIndex: 1
      },
      { tab }
    ).catch(() => {});
  } else if (info.menuItemId === 'lumina_rescan') {
    chrome.tabs.sendMessage(tab.id, { type: 'TRIGGER_DOM_SCAN' }).catch(() => {});
  } else if (info.menuItemId === 'lumina_edit_page_text') {
    chrome.tabs.sendMessage(tab.id, { type: 'EDITOR_GET_STATE' }).then((resp) => {
      const next = !(resp && resp.state && resp.state.designMode);
      chrome.tabs.sendMessage(tab.id, { type: 'EDITOR_SET_DESIGN_MODE', enabled: next }).catch(() => {});
    }).catch(() => {});
  } else if (info.menuItemId === 'lumina_pick_element') {
    chrome.tabs.sendMessage(tab.id, { type: 'EDITOR_SET_PICKER_MODE', enabled: true }).catch(() => {});
  } else if (info.menuItemId === 'lumina_copy_clean_page_url') {
    const rawUrl = info.pageUrl || tab.url || '';
    if (!isSafeHttpUrl(rawUrl)) return;
    const res = cleanAndUnwrapUrl(rawUrl);
    const removedCnt = res.removedParams ? res.removedParams.length : 0;
    const tip = removedCnt > 0
      ? `已复制清爽链接（去除 ${removedCnt} 个追踪参数）`
      : '已复制当前页面清爽链接';
    await copyTextInTabWithToast(tab.id, res.url, tip);
  } else if (info.menuItemId === 'lumina_copy_clean_link_url' && info.linkUrl) {
    const rawUrl = info.linkUrl;
    if (!isSafeHttpUrl(rawUrl)) return;
    const res = cleanAndUnwrapUrl(rawUrl);
    const notes = [];
    if (res.unwrapped) notes.push('已直达原链');
    if (res.removedParams && res.removedParams.length > 0) {
      notes.push(`去 ${res.removedParams.length} 个追踪参数`);
    }
    const tip = notes.length > 0 ? `已复制清爽地址（${notes.join('，')}）` : '已复制清爽链接地址';
    await copyTextInTabWithToast(tab.id, res.url, tip);
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  if (command === 'toggle-unlock') {
    await toggleSiteUnlockForTab(tab);
  } else if (command === 'open-sidepanel') {
    if (chrome.sidePanel && chrome.sidePanel.open) {
      chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
    }
  }
});

// -------------------- Download & Cross-Origin Fetch Helpers (Anti-Hotlink DNR) --------------------

const PREVIEW_REFERER_RULE_MIN = 90000;
const PREVIEW_REFERER_RULE_MAX = 90999;
const MAX_PREVIEW_REFERER_RULES = 50;
const PREVIEW_REFERER_IDLE_TTL_MS = 15 * 60 * 1000;
let activePreviewRefererRuleIds = [];
let lastPreviewRulesSignature = '';
let previewRefererIdleTimer = null;

const TEMP_REFERER_RULE_MIN = 91000;
const TEMP_REFERER_RULE_MAX = 98999;
let tempRefererRuleSeq = TEMP_REFERER_RULE_MIN;
/** @type {Map<number, { ruleId: number, timer: ReturnType<typeof setTimeout> }>} */
const pendingDownloadRefererRules = new Map();

const KNOWN_CDN_REFERERS = [
  [/\.(sinaimg\.cn|weibocdn\.com|weibo\.cn)$/i, 'https://weibo.com/'],
  [/\.(hdslb\.com|bilivideo\.com|bilivideo\.cn|biliapi\.net|acgvideo\.com)$/i, 'https://www.bilibili.com/'],
  [/\.(pximg\.net|pixiv\.net)$/i, 'https://www.pixiv.net/'],
  [/\.(xhscdn\.com|xiaohongshu\.com)$/i, 'https://www.xiaohongshu.com/'],
  [/\.(zhimg\.com|zhihu\.com)$/i, 'https://www.zhihu.com/'],
  [/\.(qpic\.cn|qlogo\.cn)$/i, 'https://mp.weixin.qq.com/'],
  [/\.(douyinpic\.com|douyinvod\.com|douyincdn\.com|byteimg\.com|bytednsdoc\.com|ibytedtos\.com|snssdk\.com|toutiaovod\.com|zjcdn\.com|amemv\.com)$/i, 'https://www.douyin.com/'],
  [/\.(kwimgs\.com|kwaicdn\.com|yximgs\.com)$/i, 'https://www.kuaishou.com/'],
  [/\.(lofter\.com|126\.net|127\.net)$/i, 'https://www.lofter.com/'],
  [/\.(twimg\.com)$/i, 'https://x.com/'],
  [/\.(alicdn\.com|tbcdn\.cn)$/i, 'https://www.taobao.com/'],
  [/\.(360buyimg\.com)$/i, 'https://www.jd.com/']
];

const TEMP_DNR_RESOURCE_TYPES = [
  'xmlhttprequest',
  'other',
  'image',
  'media',
  'main_frame',
  'sub_frame'
];

function nextTempRefererRuleId() {
  const id = tempRefererRuleSeq++;
  if (tempRefererRuleSeq > TEMP_REFERER_RULE_MAX) {
    tempRefererRuleSeq = TEMP_REFERER_RULE_MIN;
  }
  return id;
}

function getKnownCdnReferer(mediaUrl) {
  try {
    const host = new URL(mediaUrl).hostname.toLowerCase();
    for (const [re, ref] of KNOWN_CDN_REFERERS) {
      if (re.test(host)) return ref;
    }
  } catch {
    // Ignore invalid URL
  }
  return '';
}

function normalizeHttpReferer(raw) {
  if (!raw || typeof raw !== 'string') return '';
  try {
    const u = new URL(raw);
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      return u.href;
    }
  } catch {
    // Ignore non-http referers
  }
  return '';
}

function buildDnrUrlFilter(rawUrl) {
  try {
    const u = new URL(rawUrl);
    // Match origin + pathname cleanly so query symbols (+, =, &, |, ^, *) never break Chrome DNR urlFilter
    let safePath = u.pathname || '/';
    const specialIdx = safePath.search(/[|^*]/);
    if (specialIdx >= 0) {
      safePath = safePath.slice(0, specialIdx) || '/';
    }
    const base = `${u.origin}${safePath}`;
    if (!/[^\x20-\x7e]/.test(base) && base.length <= 1800) {
      return `|${base}`;
    }
    return `|${u.origin}/`;
  } catch {
    return String(rawUrl || '').split(/[?#]/)[0];
  }
}

async function installTempHeaderRule(targetUrl, mode, refererValue, customUrlFilter) {
  if (!chrome.declarativeNetRequest || typeof chrome.declarativeNetRequest.updateSessionRules !== 'function') {
    return null;
  }
  if (!/^https?:/i.test(String(targetUrl || ''))) return null;
  const ruleId = nextTempRefererRuleId();
  const requestHeaders = [];

  if ((mode === 'set-referer-strip-origin' || mode === 'set') && refererValue) {
    requestHeaders.push({ header: 'Referer', operation: 'set', value: refererValue });
    requestHeaders.push({ header: 'Origin', operation: 'remove' });
  } else if (mode === 'set-both' && refererValue) {
    requestHeaders.push({ header: 'Referer', operation: 'set', value: refererValue });
    try {
      const originVal = new URL(refererValue).origin;
      if (originVal && originVal !== 'null') {
        requestHeaders.push({ header: 'Origin', operation: 'set', value: originVal });
      } else {
        requestHeaders.push({ header: 'Origin', operation: 'remove' });
      }
    } catch {
      requestHeaders.push({ header: 'Origin', operation: 'remove' });
    }
  } else if (mode === 'remove-both' || mode === 'remove') {
    requestHeaders.push({ header: 'Referer', operation: 'remove' });
    requestHeaders.push({ header: 'Origin', operation: 'remove' });
  } else {
    return null;
  }

  const rule = {
    id: ruleId,
    priority: 100,
    action: {
      type: 'modifyHeaders',
      requestHeaders
    },
    condition: {
      urlFilter: customUrlFilter || buildDnrUrlFilter(targetUrl),
      resourceTypes: TEMP_DNR_RESOURCE_TYPES
    }
  };

  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [ruleId],
      addRules: [rule]
    });
    return ruleId;
  } catch {
    return null;
  }
}

/** @type {Map<number, ReturnType<typeof setTimeout>>} */
const pendingM3u8RuleTimers = new Map();

async function installTempM3u8HeaderRules(urls, explicitReferer) {
  if (!chrome.declarativeNetRequest || typeof chrome.declarativeNetRequest.updateSessionRules !== 'function') {
    return [];
  }
  const origins = new Set();
  for (const raw of Array.isArray(urls) ? urls : []) {
    try {
      const u = new URL(String(raw || ''));
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        origins.add(u.origin);
      }
    } catch {
      // Ignore invalid URL
    }
  }
  if (!origins.size) return [];

  const normRef = normalizeHttpReferer(explicitReferer);
  const ruleIds = [];
  for (const origin of origins) {
    const ref = normRef || getKnownCdnReferer(`${origin}/`) || `${origin}/`;
    const mode = ref ? 'set-referer-strip-origin' : 'remove-both';
    const ruleId = await installTempHeaderRule(`${origin}/`, mode, ref, `|${origin}/`);
    if (ruleId != null) {
      ruleIds.push(ruleId);
      const timer = setTimeout(() => {
        pendingM3u8RuleTimers.delete(ruleId);
        removeTempRefererRule(ruleId).catch(() => {});
      }, 1800000);
      pendingM3u8RuleTimers.set(ruleId, timer);
    }
  }
  return ruleIds;
}

async function removeTempM3u8HeaderRules(ruleIds) {
  const ids = (Array.isArray(ruleIds) ? ruleIds : [])
    .map((id) => Number(id))
    .filter((id) => Number.isInteger(id) && id >= TEMP_REFERER_RULE_MIN && id <= TEMP_REFERER_RULE_MAX);
  if (!ids.length) return;
  for (const id of ids) {
    if (pendingM3u8RuleTimers.has(id)) {
      clearTimeout(pendingM3u8RuleTimers.get(id));
      pendingM3u8RuleTimers.delete(id);
    }
  }
  if (!chrome.declarativeNetRequest || typeof chrome.declarativeNetRequest.updateSessionRules !== 'function') {
    return;
  }
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: ids,
      addRules: []
    });
  } catch {
    // Ignore cleanup errors
  }
}

async function removeTempRefererRule(ruleId) {
  if (ruleId == null || !chrome.declarativeNetRequest) return;
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [ruleId],
      addRules: []
    });
  } catch {
    // Ignore cleanup errors
  }
}

/**
 * Install lightweight DNR session rules scoped strictly to extension UI contexts
 * (`tabIds: [-1]`, i.e., Side Panel / Popup) so <img> and <video> preview thumbnails
 * pass CDN Referer/Origin anti-hotlink checks (e.g. douyinvod, bilivideo, sinaimg, pximg)
 * without touching any normal webpage tab requests.
 */
async function syncPreviewRefererRules(tabUrl, mediaUrls) {
  if (!chrome.declarativeNetRequest || typeof chrome.declarativeNetRequest.updateSessionRules !== 'function') {
    return { ok: true, count: 0 };
  }
  const normTabRef = normalizeHttpReferer(tabUrl);
  let tabOriginRef = '';
  if (normTabRef) {
    try {
      tabOriginRef = `${new URL(normTabRef).origin}/`;
    } catch {
      tabOriginRef = normTabRef;
    }
  }

  /** @type {Map<string, string>} origin -> referer */
  const originRefererMap = new Map();
  for (const raw of Array.isArray(mediaUrls) ? mediaUrls : []) {
    if (originRefererMap.size >= MAX_PREVIEW_REFERER_RULES) break;
    if (!raw || typeof raw !== 'string' || !/^https?:/i.test(raw)) continue;
    try {
      const u = new URL(raw);
      if (originRefererMap.has(u.origin)) continue;
      const cdnRef = getKnownCdnReferer(raw);
      const ref = cdnRef || tabOriginRef || `${u.origin}/`;
      originRefererMap.set(u.origin, ref);
    } catch {
      // Ignore malformed URLs
    }
  }

  const entries = Array.from(originRefererMap.entries());
  const signature = entries.map(([o, r]) => `${o}=>${r}`).sort().join('|');
  if (signature === lastPreviewRulesSignature) {
    return { ok: true, count: activePreviewRefererRuleIds.length, unchanged: true };
  }

  // Clear previously tracked IDs (plus any persisted IDs in our 90000..90999 band if SW restarted)
  let removeIds = [...activePreviewRefererRuleIds];
  if (typeof chrome.declarativeNetRequest.getSessionRules === 'function') {
    try {
      const existingRules = await chrome.declarativeNetRequest.getSessionRules();
      if (Array.isArray(existingRules)) {
        for (const r of existingRules) {
          if (r && r.id >= PREVIEW_REFERER_RULE_MIN && r.id <= PREVIEW_REFERER_RULE_MAX) {
            removeIds.push(r.id);
          }
        }
      }
    } catch {
      // Ignore
    }
  }
  removeIds = Array.from(new Set(removeIds));

  const addRules = [];
  const nextIds = [];
  let seq = PREVIEW_REFERER_RULE_MIN;
  for (const [origin, ref] of entries) {
    if (seq > PREVIEW_REFERER_RULE_MAX) break;
    const ruleId = seq++;
    nextIds.push(ruleId);
    addRules.push({
      id: ruleId,
      priority: 50,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'Referer', operation: 'set', value: ref },
          { header: 'Origin', operation: 'remove' }
        ]
      },
      condition: {
        urlFilter: `|${origin}/`,
        tabIds: [-1],
        resourceTypes: ['image', 'media']
      }
    });
  }

  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: removeIds,
      addRules
    });
    activePreviewRefererRuleIds = nextIds;
    lastPreviewRulesSignature = signature;
    if (previewRefererIdleTimer) clearTimeout(previewRefererIdleTimer);
    if (nextIds.length > 0) {
      previewRefererIdleTimer = setTimeout(() => {
        previewRefererIdleTimer = null;
        clearPreviewRefererRules().catch(() => {});
      }, PREVIEW_REFERER_IDLE_TTL_MS);
      if (previewRefererIdleTimer && typeof previewRefererIdleTimer.unref === 'function') {
        previewRefererIdleTimer.unref();
      }
    }
    return { ok: true, count: nextIds.length };
  } catch (err) {
    return { ok: false, count: 0, error: (err && err.message) || '同步预览防盗链规则失败' };
  }
}

async function clearPreviewRefererRules() {
  if (previewRefererIdleTimer) {
    clearTimeout(previewRefererIdleTimer);
    previewRefererIdleTimer = null;
  }
  if (!chrome.declarativeNetRequest || typeof chrome.declarativeNetRequest.updateSessionRules !== 'function') {
    return;
  }
  const removeIds = [...activePreviewRefererRuleIds];
  if (!removeIds.length) {
    lastPreviewRulesSignature = '';
    return;
  }
  activePreviewRefererRuleIds = [];
  lastPreviewRulesSignature = '';
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: removeIds,
      addRules: []
    });
  } catch {
    // Ignore
  }
}

/**
 * Pick the best downloadable real video or stream for a hovered blob: <video> element
 * from the same tab's captured media registry.
 */
function pickBestCapturedVideoForHover(items, hint = {}) {
  const list = Array.isArray(items) ? items : [];
  const targetW = Number(hint.width || 0);
  const targetH = Number(hint.height || 0);
  const targetDur = Number(hint.duration || 0);

  const directVideos = list.filter(
    (it) =>
      it &&
      it.category === 'video' &&
      !it.isSegment &&
      typeof it.url === 'string' &&
      /^https?:/i.test(it.url)
  );

  if (directVideos.length > 0) {
    const scoreVideo = (it) => {
      let s = 0;
      if (it.isPlaying) s += 80;
      const fmt = String(it.format || '').toUpperCase();
      if (fmt === 'MP4' || fmt === 'WEBM' || fmt === 'MOV' || fmt === 'M4V') s += 20;
      if (targetW > 0 && targetH > 0 && it.width > 0 && it.height > 0) {
        if (Math.abs(it.width - targetW) <= 32 && Math.abs(it.height - targetH) <= 32) s += 45;
      }
      if (targetDur > 0 && it.duration > 0 && Math.abs(it.duration - targetDur) <= 2) {
        s += 40;
      }
      if (Number(it.size || 0) >= 200 * 1024) s += 15;
      return s;
    };

    directVideos.sort((a, b) => {
      const diff = scoreVideo(b) - scoreVideo(a);
      if (diff !== 0) return diff;
      return (b.updatedAt || b.timestamp || 0) - (a.updatedAt || a.timestamp || 0);
    });
    return { kind: 'direct', item: directVideos[0], totalCandidates: directVideos.length };
  }

  const m3u8Streams = list
    .filter(
      (it) =>
        it &&
        (it.category === 'stream' || String(it.format || '').toUpperCase() === 'M3U8') &&
        typeof it.url === 'string' &&
        /^https?:/i.test(it.url) &&
        (/\.m3u8?(\?|$|#)/i.test(it.url) || /mpegurl/i.test(it.mime || '') || String(it.format || '').toUpperCase() === 'M3U8')
    )
    .sort((a, b) => (b.updatedAt || b.timestamp || 0) - (a.updatedAt || a.timestamp || 0));

  if (m3u8Streams.length > 0) {
    return { kind: 'm3u8', item: m3u8Streams[0], totalCandidates: m3u8Streams.length };
  }

  return null;
}

function buildRefererStrategies(url, explicitReferer) {
  const strategies = [];
  const seen = new Set();
  const push = (mode, ref, retries = 1) => {
    const key = `${mode}:${ref || ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    strategies.push({ mode, referer: ref || '', retries });
  };

  const normExplicit = normalizeHttpReferer(explicitReferer);
  const cdnRef = getKnownCdnReferer(url);

  // Strategy 1 & 2: Set Referer while stripping extension Origin (mirrors browser <img>/<video> requests)
  if (normExplicit) push('set-referer-strip-origin', normExplicit, 3);
  if (cdnRef) push('set-referer-strip-origin', cdnRef, 3);

  // Strategy 3: Strip both Referer and Origin (clean direct fetch, passes no-referer CDNs)
  push('remove-both', '', 2);

  // Strategy 4: Set matching Referer + Origin (for CORS APIs that strictly require Origin)
  const originRef = normExplicit || cdnRef;
  if (originRef) push('set-both', originRef, 2);

  // Strategy 5: Target self-origin Referer with Origin stripped
  try {
    const selfOrigin = `${new URL(url).origin}/`;
    push('set-referer-strip-origin', selfOrigin, 1);
  } catch {}
  return strategies;
}

function isRetryableEdgeHttpStatus(status) {
  return status === 403 || status === 429 || status === 502 || status === 503 || status === 504;
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isHtmlErrorResponse(contentType, expectedCategory) {
  const ct = String(contentType || '').toLowerCase();
  if (!ct) return false;
  if (expectedCategory === 'text') return false;
  return ct.includes('text/html') || ct.includes('application/xhtml+xml');
}

async function fetchWithAntiHotlink(url, explicitReferer, options = {}) {
  const expectBinary = options.expectBinary !== false;
  const maxBytes = Number(options.maxBytes || 0);
  const strategies = buildRefererStrategies(url, explicitReferer);
  let lastErr = null;

  for (const st of strategies) {
    let ruleId = null;
    try {
      ruleId = await installTempHeaderRule(url, st.mode, st.referer);
      const maxAttempts = Math.max(1, Number(st.retries || 1));

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        let resp = null;
        let abortController = typeof AbortController === 'function' ? new AbortController() : null;
        try {
          resp = await fetch(url, {
            credentials: 'include',
            cache: 'no-store',
            signal: abortController ? abortController.signal : undefined
          });
        } catch (netErr) {
          // Fallback once without credentials if server sends ACAO:* + ACAC:true
          abortController = typeof AbortController === 'function' ? new AbortController() : null;
          try {
            resp = await fetch(url, {
              credentials: 'omit',
              cache: 'no-store',
              signal: abortController ? abortController.signal : undefined
            });
          } catch (omitErr) {
            lastErr = omitErr || netErr;
            if (attempt + 1 < maxAttempts) {
              await sleepMs(130 * (attempt + 1));
              continue;
            }
            break;
          }
        }

        if (!resp.ok) {
          lastErr = new Error(`HTTP ${resp.status}`);
          if (isRetryableEdgeHttpStatus(resp.status) && attempt + 1 < maxAttempts) {
            await sleepMs(140 * (attempt + 1));
            continue;
          }
          break;
        }

        const ct = resp.headers.get('content-type') || '';
        if (expectBinary && isHtmlErrorResponse(ct, options.expectedCategory)) {
          lastErr = new Error('服务器返回了防盗链提示页 (HTML)');
          break;
        }
        const cl = Number(resp.headers.get('content-length') || 0);
        if (maxBytes > 0 && cl > maxBytes) {
          if (abortController) abortController.abort();
          return { tooLarge: true, size: cl, mime: ct, strategy: st };
        }
        return { resp, mime: ct, strategy: st, abortController };
      }
    } catch (err) {
      lastErr = err;
    } finally {
      if (ruleId != null) {
        await removeTempRefererRule(ruleId);
      }
    }
  }
  throw lastErr || new Error('无法从网站提取资源');
}

async function fetchToOffscreenBlobWithAntiHotlink(url, explicitReferer, options = {}) {
  const maxBytes = Number(options.maxBytes || 100 * 1024 * 1024);
  const isVideoOrAudio = Boolean(options.isVideoOrAudio);
  const strategies = buildRefererStrategies(url, explicitReferer);
  let lastErr = null;

  for (const st of strategies) {
    let ruleId = null;
    try {
      ruleId = await installTempHeaderRule(url, st.mode, st.referer);
      const maxAttempts = Math.max(1, Number(st.retries || 1));

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        // For video/audio streams, exercise Range: bytes=0- on retry attempts to mirror <video> player headers
        const useRange = isVideoOrAudio && attempt > 0;
        const res = await sendToOffscreen({
          type: AUDIO_MSG.OFFSCREEN_FETCH_TO_BLOB,
          url,
          maxBytes,
          expectBinary: true,
          expectedCategory: options.expectedCategory || '',
          rangeHeader: useRange ? 'bytes=0-' : ''
        });

        if (res && res.ok && res.blobUrl) {
          return {
            blobUrl: res.blobUrl,
            mime: res.mime || '',
            size: res.size || 0,
            strategy: st
          };
        }
        if (res && res.tooLarge) {
          return {
            tooLarge: true,
            size: res.size || 0,
            mime: res.mime || '',
            strategy: st
          };
        }

        const status = Number(res && res.status ? res.status : 0);
        lastErr = new Error((res && res.error) || '离屏拉取媒体失败');
        if (res && res.isHtmlError) {
          break;
        }
        if ((isRetryableEdgeHttpStatus(status) || (res && res.networkError)) && attempt + 1 < maxAttempts) {
          await sleepMs(140 * (attempt + 1));
          continue;
        }
        break;
      }
    } catch (err) {
      lastErr = err;
    } finally {
      if (ruleId != null) {
        await removeTempRefererRule(ruleId);
      }
    }
  }
  throw lastErr || new Error('无法从网站提取资源');
}

function extractExtFromName(name) {
  const m = String(name || '').trim().match(/\.([a-z0-9]{1,12})$/i);
  return m ? m[1].toLowerCase() : '';
}

/** @type {Map<string, Array<{ filename: string, createdAt: number }>>} */
const pendingDownloadFilenamesByUrl = new Map();
/** @type {Map<number, { filename: string, url: string }>} */
const pendingDownloadFilenamesById = new Map();

function pruneStaleDownloadFilenameQueues() {
  const cutoff = Date.now() - 120000;
  for (const [u, list] of pendingDownloadFilenamesByUrl.entries()) {
    const alive = list.filter((entry) => entry.createdAt >= cutoff);
    if (alive.length) pendingDownloadFilenamesByUrl.set(u, alive);
    else pendingDownloadFilenamesByUrl.delete(u);
  }
}

function enqueueExpectedDownloadFilename(url, filename) {
  if (!url || !filename) return null;
  pruneStaleDownloadFilenameQueues();
  const entry = { filename: String(filename), createdAt: Date.now() };
  const list = pendingDownloadFilenamesByUrl.get(url) || [];
  list.push(entry);
  pendingDownloadFilenamesByUrl.set(url, list);
  return entry;
}

function removeQueuedDownloadFilename(url, entry) {
  const list = pendingDownloadFilenamesByUrl.get(url);
  if (!list) return;
  const idx = list.indexOf(entry);
  if (idx >= 0) list.splice(idx, 1);
  if (!list.length) pendingDownloadFilenamesByUrl.delete(url);
}

function consumeExpectedDownloadFilename(downloadItem) {
  if (!downloadItem) return '';
  if (downloadItem.id != null && pendingDownloadFilenamesById.has(downloadItem.id)) {
    const rec = pendingDownloadFilenamesById.get(downloadItem.id);
    pendingDownloadFilenamesById.delete(downloadItem.id);
    return rec ? rec.filename : '';
  }
  const candidateUrls = [downloadItem.url, downloadItem.finalUrl].filter(Boolean);
  for (const u of candidateUrls) {
    const list = pendingDownloadFilenamesByUrl.get(u);
    if (list && list.length) {
      const entry = list.shift();
      if (!list.length) pendingDownloadFilenamesByUrl.delete(u);
      if (downloadItem.id != null) pendingDownloadFilenamesById.delete(downloadItem.id);
      return entry ? entry.filename : '';
    }
  }
  return '';
}

if (chrome.downloads && chrome.downloads.onDeterminingFilename) {
  chrome.downloads.onDeterminingFilename.addListener((downloadItem, suggest) => {
    if (!downloadItem || typeof suggest !== 'function') return;
    // Strictly lock filename only for downloads initiated by this extension
    const extBlobPrefix = chrome.runtime && chrome.runtime.id ? `blob:chrome-extension://${chrome.runtime.id}/` : '';
    const ownExtension =
      Boolean(chrome.runtime && chrome.runtime.id && downloadItem.byExtensionId === chrome.runtime.id) ||
      Boolean(extBlobPrefix && typeof downloadItem.url === 'string' && downloadItem.url.startsWith(extBlobPrefix));
    if (!ownExtension) return;
    const lockedFilename = consumeExpectedDownloadFilename(downloadItem);
    if (!lockedFilename) return;
    suggest({
      filename: lockedFilename,
      conflictAction: 'uniquify'
    });
  });
}

function runChromeDownload(url, filename, saveAs) {
  return new Promise((resolve, reject) => {
    const queuedEntry = enqueueExpectedDownloadFilename(url, filename);
    chrome.downloads.download(
      {
        url,
        filename,
        conflictAction: 'uniquify',
        saveAs: Boolean(saveAs)
      },
      (downloadId) => {
        if (chrome.runtime.lastError) {
          removeQueuedDownloadFilename(url, queuedEntry);
          reject(new Error(chrome.runtime.lastError.message));
        } else {
          if (downloadId != null && filename) {
            // If onDeterminingFilename hasn't fired yet, also index by downloadId
            const list = pendingDownloadFilenamesByUrl.get(url);
            if (list && list.includes(queuedEntry)) {
              removeQueuedDownloadFilename(url, queuedEntry);
              pendingDownloadFilenamesById.set(downloadId, { filename: String(filename), url });
            }
          }
          resolve(downloadId);
        }
      }
    );
  });
}

async function triggerDownload(url, filename, saveAs = false, fallbackFlatName = '') {
  const rawName = String(filename || 'media_file');
  const fallbackExt = extractExtFromName(fallbackFlatName || rawName);
  // Always sanitize through sanitizeRelativeDownloadPath so both relative paths and flat names
  // protect Windows reserved device names (CON/NUL/PRN/COM1-9/LPT1-9), illegal chars & traversal
  const primaryName = sanitizeRelativeDownloadPath(rawName, fallbackExt);
  const rawFlatBase = String(fallbackFlatName || rawName.split(/[\\/]/).pop() || 'media_file')
    .replace(/[\\/]+/g, '_');
  const flatFallback = sanitizeRelativeDownloadPath(rawFlatBase, fallbackExt);

  try {
    const downloadId = await runChromeDownload(url, primaryName, saveAs);
    return { downloadId, filename: primaryName };
  } catch (err) {
    if (flatFallback && flatFallback !== primaryName) {
      const downloadId = await runChromeDownload(url, flatFallback, saveAs);
      return { downloadId, filename: flatFallback, usedFallback: true };
    }
    throw err;
  }
}

async function resolveSmartDownloadTarget(msg, sender) {
  const fallbackName = msg.filename || 'media_file';
  const settings = await loadSettings();
  const useSmart = msg.useSmartPath !== false && settings.useSmartDownloadPath !== false;
  if (!useSmart) {
    return { targetFilename: fallbackName, fallbackName };
  }

  let tabMeta = msg.tabMeta && typeof msg.tabMeta === 'object' ? msg.tabMeta : null;
  if (!tabMeta && sender && sender.tab) {
    tabMeta = { url: sender.tab.url || '', title: sender.tab.title || '' };
  } else if (!tabMeta && msg.tabId != null) {
    const t = await chrome.tabs.get(msg.tabId).catch(() => null);
    if (t) tabMeta = { url: t.url || '', title: t.title || '' };
  }

  const explicitExt = extractExtFromName(msg.filename);
  const itemSrc = msg.item && typeof msg.item === 'object' ? msg.item : {};
  const itemExt = String(itemSrc.ext || '').toLowerCase();
  const extChanged = Boolean(explicitExt && explicitExt !== itemExt);
  const effectiveItem = {
    ...itemSrc,
    url: itemSrc.url || (msg.url && !String(msg.url).startsWith('data:') && !String(msg.url).startsWith('blob:') ? msg.url : ''),
    ext: explicitExt || itemExt || '',
    // Only override semantic format (e.g. LOTTIE/AWEBP) when transcoding changed extension (e.g. AVIF -> PNG)
    format: extChanged
      ? explicitExt.toUpperCase()
      : (itemSrc.format || (explicitExt ? explicitExt.toUpperCase() : '')),
    filenameHint: msg.filename || itemSrc.filenameHint || ''
  };

  const smartPath = buildDownloadPath(
    settings.downloadTemplate || DEFAULT_DOWNLOAD_TEMPLATE,
    effectiveItem,
    tabMeta || {},
    Number(msg.batchIndex) > 0 ? Number(msg.batchIndex) : 1
  );

  return {
    targetFilename: smartPath || fallbackName,
    fallbackName
  };
}

// -------------------- MV3 Offscreen Audio Booster / EQ / TabCapture Bridge --------------------

async function hasOffscreenDocument() {
  if (!chrome.offscreen) return false;
  if (typeof chrome.runtime.getContexts === 'function') {
    try {
      const contexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH)]
      });
      if (Array.isArray(contexts)) return contexts.length > 0;
    } catch {
      // Fallback to chrome.offscreen.hasDocument
    }
  }
  if (typeof chrome.offscreen.hasDocument === 'function') {
    try {
      return await chrome.offscreen.hasDocument();
    } catch {
      return false;
    }
  }
  return false;
}

async function ensureOffscreenDocument() {
  if (!chrome.offscreen || typeof chrome.offscreen.createDocument !== 'function') {
    throw new Error('当前浏览器不支持 Offscreen API');
  }
  if (await hasOffscreenDocument()) return true;
  if (offscreenCreatingPromise) {
    await offscreenCreatingPromise;
    return true;
  }
  offscreenCreatingPromise = chrome.offscreen
    .createDocument({
      url: OFFSCREEN_DOCUMENT_PATH,
      reasons: [...OFFSCREEN_REASONS],
      justification: OFFSCREEN_JUSTIFICATION
    })
    .catch(async (err) => {
      if (await hasOffscreenDocument()) return;
      throw err;
    })
    .finally(() => {
      offscreenCreatingPromise = null;
    });
  await offscreenCreatingPromise;
  return true;
}

async function sendToOffscreen(payload) {
  await ensureOffscreenDocument();
  return chrome.runtime.sendMessage({
    ...payload,
    target: TARGET_OFFSCREEN
  });
}

function getTabMediaStreamId(tabId) {
  if (!chrome.tabCapture || typeof chrome.tabCapture.getMediaStreamId !== 'function') {
    return Promise.reject(new Error('当前浏览器不支持 tabCapture 捕获接口'));
  }
  return new Promise((resolve, reject) => {
    try {
      const ret = chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (streamId) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else if (!streamId) {
          reject(new Error('未能获取标签页音视频流（请确认当前为普通网页）'));
        } else {
          resolve(streamId);
        }
      });
      if (ret && typeof ret.then === 'function') {
        ret.then((id) => {
          if (id) resolve(id);
        }).catch(reject);
      }
    } catch (err) {
      reject(err);
    }
  });
}

async function getTabAudioState(tabId) {
  if (tabId == null) {
    return { ok: false, error: '无效标签页 ID', state: createDefaultTabAudioState(0) };
  }
  if (!(await hasOffscreenDocument())) {
    return { ok: true, state: createDefaultTabAudioState(tabId) };
  }
  const resp = await sendToOffscreen({
    type: AUDIO_MSG.AUDIO_OFFSCREEN_GET_STATE,
    tabId
  }).catch(() => null);
  if (resp && resp.ok && resp.state) return resp;
  return { ok: true, state: createDefaultTabAudioState(tabId) };
}

function withTabAudioLock(tabId, fn) {
  const key = Number(tabId);
  const prev = tabAudioLocks.get(key) || Promise.resolve();
  const run = prev.catch(() => {}).then(() => fn());
  const tracked = run.catch(() => {}).finally(() => {
    if (tabAudioLocks.get(key) === tracked) {
      tabAudioLocks.delete(key);
    }
  });
  tabAudioLocks.set(key, tracked);
  return run;
}

async function setTabAudioBoost(tabId, configPatch) {
  if (tabId == null) return { ok: false, error: '无效标签页 ID' };
  return withTabAudioLock(tabId, async () => {
    const exists = await hasOffscreenDocument();
    const cur = exists ? await getTabAudioState(tabId) : null;
    const baseState = (cur && cur.state) || createDefaultTabAudioState(tabId);
    const isActive = Boolean(baseState.active);

    const patch = configPatch && typeof configPatch === 'object' ? configPatch : {};
    const hasExplicitEqBands =
      patch.bass !== undefined || patch.mid !== undefined || patch.treble !== undefined;
    const mergedInput = isActive
      ? {
          gainPercent: patch.gainPercent !== undefined ? patch.gainPercent : baseState.gainPercent,
          eqPreset:
            patch.eqPreset !== undefined
              ? patch.eqPreset
              : hasExplicitEqBands
              ? 'custom'
              : baseState.eqPreset,
          bass:
            patch.bass !== undefined
              ? patch.bass
              : patch.eqPreset !== undefined
              ? undefined
              : baseState.bass,
          mid:
            patch.mid !== undefined
              ? patch.mid
              : patch.eqPreset !== undefined
              ? undefined
              : baseState.mid,
          treble:
            patch.treble !== undefined
              ? patch.treble
              : patch.eqPreset !== undefined
              ? undefined
              : baseState.treble
        }
      : patch;

    const normalized = normalizeAudioConfig(mergedInput);

    if (!isActive && isDefaultAudioConfig(normalized)) {
      return { ok: true, released: true, state: createDefaultTabAudioState(tabId) };
    }

    let streamId;
    if (!isActive) {
      streamId = await getTabMediaStreamId(tabId);
    }
    return sendToOffscreen({
      type: AUDIO_MSG.AUDIO_OFFSCREEN_SET_BOOST,
      tabId,
      streamId,
      ...normalized
    });
  });
}

async function resetTabAudioBoost(tabId) {
  if (tabId == null) return { ok: false, error: '无效标签页 ID' };
  return withTabAudioLock(tabId, async () => {
    if (!(await hasOffscreenDocument())) {
      return { ok: true, released: true, state: createDefaultTabAudioState(tabId) };
    }
    return sendToOffscreen({
      type: AUDIO_MSG.AUDIO_OFFSCREEN_SET_BOOST,
      tabId,
      gainPercent: 100,
      eqPreset: 'flat',
      bass: 0,
      mid: 0,
      treble: 0
    });
  });
}

async function startTabAudioRecording(tabId, opts = {}) {
  if (tabId == null) return { ok: false, error: '无效标签页 ID' };
  return withTabAudioLock(tabId, async () => {
    const mode = opts.mode === 'video' ? 'video' : 'audio';
    let pageTitle = opts.pageTitle || '';
    let pageUrl = opts.pageUrl || '';
    if (!pageTitle || !pageUrl) {
      const t = await chrome.tabs.get(tabId).catch(() => null);
      if (t) {
        pageTitle = pageTitle || t.title || '';
        pageUrl = pageUrl || t.url || '';
      }
    }

    const cur = await getTabAudioState(tabId);
    const st = (cur && cur.state) || createDefaultTabAudioState(tabId);
    if (st.recording) {
      return { ok: false, error: '当前标签页已在录制中，请先停止录制', state: st };
    }

    const preservedBoost = {
      gainPercent: opts.gainPercent != null ? opts.gainPercent : st.gainPercent,
      eqPreset: opts.eqPreset != null ? opts.eqPreset : st.eqPreset,
      bass: opts.bass != null ? opts.bass : st.bass,
      mid: opts.mid != null ? opts.mid : st.mid,
      treble: opts.treble != null ? opts.treble : st.treble
    };

    let streamId;
    if (mode === 'video' && st.active && !st.hasVideoTrack) {
      // Release audio-only capture first so Chrome grants a fresh video+audio stream
      await sendToOffscreen({
        type: AUDIO_MSG.AUDIO_OFFSCREEN_RELEASE_TAB,
        tabId,
        discardRecording: false
      }).catch(() => {});
      await new Promise((r) => setTimeout(r, 80));
      streamId = await getTabMediaStreamId(tabId);
    } else if (!st.active) {
      streamId = await getTabMediaStreamId(tabId);
    }

    return sendToOffscreen({
      type: AUDIO_MSG.AUDIO_OFFSCREEN_START_REC,
      tabId,
      streamId,
      mode,
      pageTitle,
      pageUrl,
      ...preservedBoost
    });
  });
}

async function stopTabAudioRecording(tabId, discard = false) {
  if (tabId == null) return { ok: false, error: '无效标签页 ID' };
  return withTabAudioLock(tabId, async () => {
    if (!(await hasOffscreenDocument())) {
      return { ok: false, error: '当前没有进行中的录制', state: createDefaultTabAudioState(tabId) };
    }
    return sendToOffscreen({
      type: AUDIO_MSG.AUDIO_OFFSCREEN_STOP_REC,
      tabId,
      discard: Boolean(discard),
      emitReadyEvent: true
    });
  });
}

async function releaseTabAudioIfActive(tabId) {
  if (tabId == null) return;
  return withTabAudioLock(tabId, async () => {
    if (!(await hasOffscreenDocument())) return;
    await sendToOffscreen({
      type: AUDIO_MSG.AUDIO_OFFSCREEN_RELEASE_TAB,
      tabId
    }).catch(() => {});
  });
}

async function revokeOffscreenBlob(blobUrl) {
  if (!blobUrl) return;
  if (!(await hasOffscreenDocument())) return;
  await sendToOffscreen({
    type: AUDIO_MSG.AUDIO_OFFSCREEN_REVOKE_BLOB,
    blobUrl
  }).catch(() => {});
}

async function handleAudioRecordingReady(msg) {
  const recId = msg.recordingId || `${msg.tabId}_${msg.startedAt || Date.now()}`;
  if (handledRecordingIds.has(recId)) return { ok: true, duplicate: true };
  handledRecordingIds.add(recId);
  if (handledRecordingIds.size > 200) {
    const first = handledRecordingIds.values().next().value;
    if (first) handledRecordingIds.delete(first);
  }

  const downloadUrl = msg.blobUrl || msg.dataUrl;
  if (!downloadUrl) return { ok: false, error: '录屏数据为空' };

  const ext = msg.ext || 'webm';
  const fallbackFlatName =
    msg.suggestedFilename || buildRecordingFilename(msg.mode, msg.pageTitle, ext, msg.startedAt);

  const settings = await loadSettings();
  let targetPath = fallbackFlatName;
  if (settings.useSmartDownloadPath !== false) {
    targetPath = buildDownloadPath(
      settings.downloadTemplate || DEFAULT_DOWNLOAD_TEMPLATE,
      {
        url: msg.pageUrl || '',
        category: msg.mode === 'video' ? 'video' : 'audio',
        format: ext.toUpperCase(),
        ext,
        mime: msg.mimeType || '',
        filenameHint: fallbackFlatName
      },
      { url: msg.pageUrl || '', title: msg.pageTitle || '' },
      1
    );
  }

  try {
    const dl = await triggerDownload(downloadUrl, targetPath, false, fallbackFlatName);
    if (msg.blobUrl && dl && dl.downloadId != null) {
      pendingRecordingDownloads.set(dl.downloadId, msg.blobUrl);
    }
    chrome.runtime.sendMessage({
      type: 'AUDIO_RECORDING_SAVED',
      tabId: msg.tabId,
      mode: msg.mode,
      filename: dl.filename,
      size: msg.size || 0,
      durationMs: msg.durationMs || 0
    }).catch(() => {});
    return { ok: true, downloadId: dl.downloadId, filename: dl.filename };
  } catch (err) {
    if (msg.blobUrl) {
      await revokeOffscreenBlob(msg.blobUrl);
    }
    return { ok: false, error: err.message || '保存录屏文件失败' };
  }
}

// -------------------- Background Persistent M3U8 Merge Jobs (Offscreen + OPFS) --------------------

/** @type {Map<string, any>} */
const m3u8BgJobs = new Map();
/** @type {Map<number, { jobId: string, blobUrl: string, opfsFileName: string }>} */
const pendingM3u8Downloads = new Map();

function toPublicM3u8Job(job) {
  if (!job) return null;
  return {
    jobId: job.jobId,
    url: job.url,
    title: job.title,
    filename: job.savedFilename || job.targetFilename || job.fallbackFilename || '',
    status: job.status,
    completed: job.completed || 0,
    total: job.total || 0,
    pct: job.total > 0 ? Math.min(100, Math.round(((job.completed || 0) / job.total) * 100)) : 0,
    totalBytes: job.totalBytes || 0,
    storageMode: job.storageMode || 'opfs',
    ext: job.ext || '',
    error: job.error || '',
    startedAt: job.startedAt || 0,
    updatedAt: job.updatedAt || 0
  };
}

function listPublicM3u8Jobs() {
  return Array.from(m3u8BgJobs.values())
    .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))
    .map(toPublicM3u8Job);
}

function broadcastM3u8Jobs(changedJob) {
  chrome.runtime
    .sendMessage({
      type: AUDIO_MSG.M3U8_JOB_UPDATED,
      job: toPublicM3u8Job(changedJob),
      jobs: listPublicM3u8Jobs()
    })
    .catch(() => {});
}

function pruneOldM3u8Jobs() {
  if (m3u8BgJobs.size <= 16) return;
  const removable = Array.from(m3u8BgJobs.values())
    .filter((j) => j.status !== 'running' && j.status !== 'saving')
    .sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
  while (m3u8BgJobs.size > 16 && removable.length) {
    const victim = removable.shift();
    m3u8BgJobs.delete(victim.jobId);
  }
}

async function cleanupOffscreenM3u8Blob(blobUrl, opfsFileName) {
  if (!blobUrl && !opfsFileName) return;
  if (!(await hasOffscreenDocument())) return;
  await sendToOffscreen({
    type: AUDIO_MSG.OFFSCREEN_M3U8_CLEANUP,
    blobUrl: blobUrl || '',
    opfsFileName: opfsFileName || ''
  }).catch(() => {});
}

async function startBackgroundM3u8Job(msg) {
  const parsed = msg && msg.parsed;
  const targetUrl = String((msg && msg.url) || (parsed && parsed.baseUrl) || '').trim();
  if (!parsed || parsed.type !== 'media' || !Array.isArray(parsed.segments) || !parsed.segments.length) {
    return { ok: false, error: '没有可下载的 M3U8 分片' };
  }

  // Reuse an already running job for the same URL instead of duplicating bandwidth
  for (const existing of m3u8BgJobs.values()) {
    if ((existing.status === 'running' || existing.status === 'saving') && existing.url === targetUrl) {
      return { ok: true, alreadyRunning: true, job: toPublicM3u8Job(existing), jobs: listPublicM3u8Jobs() };
    }
  }

  const urls = [];
  if (parsed.baseUrl) urls.push(parsed.baseUrl);
  if (parsed.initMapUrl) urls.push(parsed.initMapUrl);
  if (parsed.initMapKey && parsed.initMapKey.uri) urls.push(parsed.initMapKey.uri);
  for (const seg of parsed.segments) {
    if (seg && seg.url) urls.push(seg.url);
    if (seg && seg.key && seg.key.uri) urls.push(seg.key.uri);
  }
  const dnrRuleIds = await installTempM3u8HeaderRules(urls, msg.referer || '');

  const ext = parsed.initMapUrl ? 'mp4' : 'ts';
  const fallbackFilename =
    String(msg.fallbackFilename || '').trim() ||
    deriveFilename(targetUrl, { ext, format: ext.toUpperCase() }, 'lumina_stream');

  let targetFilename = String(msg.targetFilename || '').trim();
  if (!targetFilename) {
    const settings = await loadSettings();
    const smartEnabled = settings && settings.useSmartDownloadPath !== false;
    targetFilename = smartEnabled
      ? buildDownloadPath(
          settings.downloadTemplate || DEFAULT_DOWNLOAD_TEMPLATE,
          {
            ...(msg.item || {}),
            url: targetUrl,
            category: 'stream',
            ext,
            format: ext.toUpperCase(),
            filenameHint: fallbackFilename
          },
          msg.tabMeta || {},
          1
        )
      : fallbackFilename;
  }

  const jobId = `m3u8_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const now = Date.now();
  const job = {
    jobId,
    url: targetUrl,
    title: String(msg.title || fallbackFilename),
    targetFilename,
    fallbackFilename,
    savedFilename: '',
    status: 'running',
    completed: 0,
    total: parsed.segments.length,
    totalBytes: 0,
    storageMode: 'opfs',
    ext,
    error: '',
    dnrRuleIds,
    startedAt: now,
    updatedAt: now
  };
  m3u8BgJobs.set(jobId, job);
  pruneOldM3u8Jobs();

  try {
    const res = await sendToOffscreen({
      type: AUDIO_MSG.OFFSCREEN_M3U8_START,
      jobId,
      parsed,
      referer: msg.referer || '',
      concurrency: Number(msg.concurrency) || 6
    });
    if (!res || !res.ok) {
      throw new Error((res && res.error) || '启动 Offscreen M3U8 下载引擎失败');
    }
    broadcastM3u8Jobs(job);
    return { ok: true, job: toPublicM3u8Job(job), jobs: listPublicM3u8Jobs() };
  } catch (err) {
    job.status = 'error';
    job.error = (err && err.message) || '启动后台合并失败';
    job.updatedAt = Date.now();
    await removeTempM3u8HeaderRules(job.dnrRuleIds);
    job.dnrRuleIds = [];
    broadcastM3u8Jobs(job);
    return { ok: false, error: job.error, job: toPublicM3u8Job(job), jobs: listPublicM3u8Jobs() };
  }
}

async function cancelBackgroundM3u8Job(jobId) {
  const job = m3u8BgJobs.get(String(jobId || ''));
  if (!job) return { ok: true, existed: false, jobs: listPublicM3u8Jobs() };
  if (job.status === 'running') {
    job.status = 'cancelled';
    job.error = '已取消下载';
    job.updatedAt = Date.now();
    if (await hasOffscreenDocument()) {
      await sendToOffscreen({
        type: AUDIO_MSG.OFFSCREEN_M3U8_CANCEL,
        jobId: job.jobId
      }).catch(() => {});
    }
    await removeTempM3u8HeaderRules(job.dnrRuleIds);
    job.dnrRuleIds = [];
    broadcastM3u8Jobs(job);
  }
  return { ok: true, existed: true, job: toPublicM3u8Job(job), jobs: listPublicM3u8Jobs() };
}

function dismissBackgroundM3u8Job(jobId) {
  const job = m3u8BgJobs.get(String(jobId || ''));
  if (job && job.status !== 'running' && job.status !== 'saving') {
    m3u8BgJobs.delete(job.jobId);
  }
  broadcastM3u8Jobs(null);
  return { ok: true, jobs: listPublicM3u8Jobs() };
}

function handleM3u8JobProgress(msg) {
  const job = m3u8BgJobs.get(String((msg && msg.jobId) || ''));
  if (!job || job.status !== 'running') return { ok: true };
  job.completed = Number(msg.completed || 0);
  if (Number(msg.total) > 0) job.total = Number(msg.total);
  job.totalBytes = Number(msg.totalBytes || 0);
  if (msg.storageMode) job.storageMode = msg.storageMode;
  job.updatedAt = Date.now();
  broadcastM3u8Jobs(job);
  return { ok: true };
}

async function handleM3u8JobReady(msg) {
  const job = m3u8BgJobs.get(String((msg && msg.jobId) || ''));
  if (!job) {
    await cleanupOffscreenM3u8Blob(msg && msg.blobUrl, msg && msg.opfsFileName);
    return { ok: false, error: '后台任务不存在' };
  }
  await removeTempM3u8HeaderRules(job.dnrRuleIds);
  job.dnrRuleIds = [];

  if (job.status === 'cancelled') {
    await cleanupOffscreenM3u8Blob(msg.blobUrl, msg.opfsFileName);
    return { ok: true, cancelled: true };
  }

  job.completed = job.total;
  job.totalBytes = Number(msg.totalBytes || job.totalBytes || 0);
  job.storageMode = msg.storageMode || job.storageMode;
  job.ext = msg.ext || job.ext;
  job.status = 'saving';
  job.updatedAt = Date.now();
  broadcastM3u8Jobs(job);

  try {
    const dl = await triggerDownload(msg.blobUrl, job.targetFilename, false, job.fallbackFilename);
    job.savedFilename = (dl && dl.filename) || job.targetFilename;
    if (dl && dl.downloadId != null) {
      pendingM3u8Downloads.set(dl.downloadId, {
        jobId: job.jobId,
        blobUrl: msg.blobUrl || '',
        opfsFileName: msg.opfsFileName || ''
      });
    } else {
      job.status = 'completed';
      await cleanupOffscreenM3u8Blob(msg.blobUrl, msg.opfsFileName);
    }
    job.updatedAt = Date.now();
    broadcastM3u8Jobs(job);
    return { ok: true, downloadId: dl && dl.downloadId, filename: job.savedFilename };
  } catch (err) {
    job.status = 'error';
    job.error = (err && err.message) || '保存合并文件失败';
    job.updatedAt = Date.now();
    await cleanupOffscreenM3u8Blob(msg.blobUrl, msg.opfsFileName);
    broadcastM3u8Jobs(job);
    return { ok: false, error: job.error };
  }
}

async function handleM3u8JobError(msg) {
  const job = m3u8BgJobs.get(String((msg && msg.jobId) || ''));
  if (!job) return { ok: true };
  await removeTempM3u8HeaderRules(job.dnrRuleIds);
  job.dnrRuleIds = [];
  job.status = msg.cancelled ? 'cancelled' : 'error';
  job.error = String(msg.error || (msg.cancelled ? '已取消下载' : '合并下载失败'));
  job.updatedAt = Date.now();
  broadcastM3u8Jobs(job);
  return { ok: true };
}

if (chrome.downloads && chrome.downloads.onChanged) {
  chrome.downloads.onChanged.addListener((delta) => {
    if (!delta) return;
    const isFinished = delta.state && (delta.state.current === 'complete' || delta.state.current === 'interrupted');
    if (isFinished && pendingDownloadFilenamesById.has(delta.id)) {
      pendingDownloadFilenamesById.delete(delta.id);
    }
    if (isFinished && pendingRecordingDownloads.has(delta.id)) {
      const blobUrl = pendingRecordingDownloads.get(delta.id);
      pendingRecordingDownloads.delete(delta.id);
      revokeOffscreenBlob(blobUrl).catch(() => {});
    }
    if (isFinished && pendingM3u8Downloads.has(delta.id)) {
      const entry = pendingM3u8Downloads.get(delta.id);
      pendingM3u8Downloads.delete(delta.id);
      const job = m3u8BgJobs.get(entry.jobId);
      if (job) {
        if (delta.state.current === 'complete') {
          job.status = 'completed';
          job.error = '';
        } else if (job.status === 'saving') {
          job.status = 'error';
          job.error = '浏览器保存文件被中断';
        }
        job.updatedAt = Date.now();
        broadcastM3u8Jobs(job);
      }
      cleanupOffscreenM3u8Blob(entry.blobUrl, entry.opfsFileName).catch(() => {});
    }
    if (isFinished && pendingDownloadRefererRules.has(delta.id)) {
      const entry = pendingDownloadRefererRules.get(delta.id);
      pendingDownloadRefererRules.delete(delta.id);
      clearTimeout(entry.timer);
      removeTempRefererRule(entry.ruleId).catch(() => {});
    }
  });
}

// -------------------- Per-Tab UA Spoofing (DNR Session Rules + MAIN World Sync) --------------------

async function ensureTabUaLoaded() {
  if (tabUaLoaded) return;
  tabUaLoaded = true;
  try {
    if (chrome.storage && chrome.storage.session) {
      const res = await chrome.storage.session.get(UA_SESSION_KEY);
      const raw = res[UA_SESSION_KEY];
      if (raw && typeof raw === 'object') {
        for (const [k, v] of Object.entries(raw)) {
          const id = Number(k);
          if (Number.isInteger(id) && typeof v === 'string' && v && v !== 'default') {
            tabUaPresetMap.set(id, v);
          }
        }
      }
    }
  } catch {
    // Ignore session storage errors
  }
}

async function persistTabUaMap() {
  try {
    if (chrome.storage && chrome.storage.session) {
      const obj = {};
      for (const [k, v] of tabUaPresetMap.entries()) {
        obj[String(k)] = v;
      }
      await chrome.storage.session.set({ [UA_SESSION_KEY]: obj });
    }
  } catch {
    // Ignore session storage errors
  }
}

async function syncUaPresetToTabFrames(tabId, presetId) {
  const payload = serializePresetForTab(presetId);
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      world: 'MAIN',
      func: (storageKey, serializedPayload) => {
        const prefix = storageKey + ':';
        try {
          if (serializedPayload) {
            const str = JSON.stringify(serializedPayload);
            if (window.sessionStorage) window.sessionStorage.setItem(storageKey, str);
            if (!window.name || (typeof window.name === 'string' && window.name.startsWith(prefix))) {
              window.name = prefix + str;
            }
          } else {
            if (window.sessionStorage) window.sessionStorage.removeItem(storageKey);
            if (typeof window.name === 'string' && window.name.startsWith(prefix)) {
              window.name = '';
            }
          }
        } catch {
          // Ignore opaque origin / sandbox restrictions
        }
        try {
          window.postMessage(
            {
              channel: '__LUMINA_SNIFFER_BRIDGE__',
              direction: 'to-main',
              kind: 'UA_SPOOF_PRESET',
              payload: serializedPayload || 'default'
            },
            '*'
          );
        } catch {
          // Ignore
        }
      },
      args: [SPOOF_STORAGE_KEY, payload]
    });
  } catch {
    // Restricted pages or unloaded tabs cannot be scripted
  }
}

async function setTabUaPreset(tabId, presetId, shouldReload = false) {
  if (tabId == null || tabId < 0) return { ok: false, error: '无效标签页 ID' };
  await ensureTabUaLoaded();
  const preset = getUaPreset(presetId);
  const ruleId = computeTabUaRuleId(tabId);
  const rule = buildTabUaDnrRule(tabId, ruleId, preset.id);

  if (!chrome.declarativeNetRequest || typeof chrome.declarativeNetRequest.updateSessionRules !== 'function') {
    return { ok: false, error: '当前浏览器不支持 declarativeNetRequest 会话规则' };
  }

  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [ruleId],
    addRules: rule ? [rule] : []
  });

  if (preset.id === 'default') {
    tabUaPresetMap.delete(tabId);
  } else {
    tabUaPresetMap.set(tabId, preset.id);
  }
  await persistTabUaMap();

  await syncUaPresetToTabFrames(tabId, preset.id);

  if (shouldReload) {
    await chrome.tabs.reload(tabId).catch(() => {});
  }

  return {
    ok: true,
    tabId,
    presetId: preset.id,
    preset,
    reloaded: Boolean(shouldReload)
  };
}

async function getTabUaPresetState(tabId) {
  await ensureTabUaLoaded();
  const presetId = (tabId != null && tabUaPresetMap.get(tabId)) || 'default';
  return {
    ok: true,
    tabId,
    presetId,
    preset: getUaPreset(presetId)
  };
}

async function clearTabUaRule(tabId) {
  if (tabId == null || tabId < 0) return;
  await ensureTabUaLoaded();
  tabUaPresetMap.delete(tabId);
  await persistTabUaMap();
  if (chrome.declarativeNetRequest && typeof chrome.declarativeNetRequest.updateSessionRules === 'function') {
    await chrome.declarativeNetRequest
      .updateSessionRules({ removeRuleIds: [computeTabUaRuleId(tabId)] })
      .catch(() => {});
  }
}

async function readResponseBytesWithLimit(resp, maxBytes, abortController) {
  if (resp.body && typeof resp.body.getReader === 'function') {
    const reader = resp.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength) {
          total += value.byteLength;
          if (maxBytes > 0 && total > maxBytes) {
            try {
              await reader.cancel();
            } catch {}
            if (abortController) abortController.abort();
            return { tooLarge: true, size: total };
          }
          chunks.push(value);
        }
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {}
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    return { tooLarge: false, bytes: merged, size: total };
  }

  const buf = await resp.arrayBuffer();
  const bytes = new Uint8Array(buf);
  if (maxBytes > 0 && bytes.length > maxBytes) {
    return { tooLarge: true, size: bytes.length };
  }
  return { tooLarge: false, bytes, size: bytes.length };
}

async function fetchAsDataUrl(url, referer, maxBytes = 0) {
  const fetched = await fetchWithAntiHotlink(url, referer, { expectBinary: true, maxBytes });
  if (fetched.tooLarge) {
    return { tooLarge: true, size: fetched.size, mime: fetched.mime, strategy: fetched.strategy };
  }
  const { resp, abortController } = fetched;
  const readRes = await readResponseBytesWithLimit(resp, maxBytes, abortController);
  const mime = resp.headers.get('content-type') || fetched.mime || 'application/octet-stream';
  if (readRes.tooLarge) {
    return { tooLarge: true, size: readRes.size, mime, strategy: fetched.strategy };
  }
  const bytes = readRes.bytes;
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  const base64 = btoa(binary);
  return { dataUrl: `data:${mime.split(';')[0]};base64,${base64}`, mime, size: bytes.length };
}

async function fetchTextResource(url, referer) {
  const { resp } = await fetchWithAntiHotlink(url, referer, { expectBinary: false, expectedCategory: 'text' });
  const text = await resp.text();
  return { text, finalUrl: resp.url || url, mime: resp.headers.get('content-type') || '' };
}

async function downloadWithAntiHotlink(msg, sender) {
  const url = String(msg.url || '');
  const { targetFilename, fallbackName } = await resolveSmartDownloadTarget(msg, sender);

  // data: and blob: URLs do not need network Referer headers
  if (!/^https?:/i.test(url)) {
    return triggerDownload(url, targetFilename, msg.saveAs, fallbackName);
  }

  const referer =
    normalizeHttpReferer(msg.referer) ||
    normalizeHttpReferer(msg.tabMeta && msg.tabMeta.url) ||
    normalizeHttpReferer(sender && sender.tab && sender.tab.url) ||
    getKnownCdnReferer(url);

  const item = msg.item && typeof msg.item === 'object' ? msg.item : {};
  const knownSize = Number(item.size || 0);
  const isVideoOrAudio =
    item.category === 'video' ||
    item.category === 'audio' ||
    /\.(mp4|m4v|webm|mov|mkv|flv|ts|mp3|m4a|aac|wav|flac|ogg)(\?|$)/i.test(url);

  const MAX_OFFSCREEN_BLOB_BYTES = 100 * 1024 * 1024; // 100MB zero-inflation Blob fetch (supports videos!)
  const MAX_DATAURL_FALLBACK_BYTES = 24 * 1024 * 1024;
  let winningStrategy = null;

  // Strategy 1: Zero-inflation Offscreen Blob URL download (<= 100MB, INCLUDING videos like mpvideo.qpic.cn!)
  // Strips extension Origin, injects Referer, retries transient CDN edge 403s, and supports 206 Range stitching.
  if (!knownSize || knownSize <= MAX_OFFSCREEN_BLOB_BYTES) {
    try {
      const fetched = await fetchToOffscreenBlobWithAntiHotlink(url, referer, {
        maxBytes: MAX_OFFSCREEN_BLOB_BYTES,
        isVideoOrAudio,
        expectedCategory: item.category || ''
      });
      if (fetched && fetched.blobUrl) {
        let finalTarget = targetFilename;
        let finalFallback = fallbackName;
        const detectedByMime = detectMedia({ url, mime: fetched.mime });
        if (detectedByMime && detectedByMime.ext && !extractExtFromName(finalTarget)) {
          finalTarget = `${finalTarget}.${detectedByMime.ext}`;
          finalFallback = `${finalFallback}.${detectedByMime.ext}`;
        }
        try {
          const dl = await triggerDownload(fetched.blobUrl, finalTarget, msg.saveAs, finalFallback);
          if (dl && dl.downloadId != null) {
            pendingRecordingDownloads.set(dl.downloadId, fetched.blobUrl);
          } else {
            await revokeOffscreenBlob(fetched.blobUrl);
          }
          return dl;
        } catch (dlErr) {
          await revokeOffscreenBlob(fetched.blobUrl);
          throw dlErr;
        }
      }
      if (fetched && fetched.tooLarge && fetched.strategy) {
        winningStrategy = fetched.strategy;
      }
    } catch {
      // If Offscreen is unavailable for small non-video assets, try SW data URL fallback
      if (!isVideoOrAudio && (!knownSize || knownSize <= MAX_DATAURL_FALLBACK_BYTES)) {
        try {
          const fetched = await fetchAsDataUrl(url, referer, MAX_DATAURL_FALLBACK_BYTES);
          if (fetched && fetched.dataUrl) {
            let finalTarget = targetFilename;
            let finalFallback = fallbackName;
            const detectedByMime = detectMedia({ url, mime: fetched.mime });
            if (detectedByMime && detectedByMime.ext && !extractExtFromName(finalTarget)) {
              finalTarget = `${finalTarget}.${detectedByMime.ext}`;
              finalFallback = `${finalFallback}.${detectedByMime.ext}`;
            }
            return await triggerDownload(fetched.dataUrl, finalTarget, msg.saveAs, finalFallback);
          }
          if (fetched && fetched.tooLarge && fetched.strategy) {
            winningStrategy = fetched.strategy;
          }
        } catch {
          // Fall through to native chrome.downloads with temporary DNR header rule
        }
      }
    }
  }

  // Strategy 2: Huge videos (> 100MB) or native download fallback — attach temporary DNR Referer/Origin rule
  const bestReferer = referer || getKnownCdnReferer(url);
  const nativeStrategy =
    winningStrategy ||
    (bestReferer
      ? { mode: 'set-referer-strip-origin', referer: bestReferer }
      : { mode: 'remove-both', referer: '' });
  const ruleId = await installTempHeaderRule(url, nativeStrategy.mode, nativeStrategy.referer);
  try {
    const dl = await triggerDownload(url, targetFilename, msg.saveAs, fallbackName);
    if (ruleId != null && dl && dl.downloadId != null) {
      const timer = setTimeout(() => {
        pendingDownloadRefererRules.delete(dl.downloadId);
        removeTempRefererRule(ruleId).catch(() => {});
      }, 180000);
      pendingDownloadRefererRules.set(dl.downloadId, { ruleId, timer });
    } else if (ruleId != null) {
      await removeTempRefererRule(ruleId);
    }
    return dl;
  } catch (err) {
    if (ruleId != null) await removeTempRefererRule(ruleId);
    throw err;
  }
}

// -------------------- Full Cookie Inspector & Editor (Includes HttpOnly) --------------------

const AUTH_COOKIE_RE =
  /(session|sessdata|token|auth|sid|bduss|stoken|passport|sso|jwt|uid|userid|web_session|id_token|^a1$|^webid$|^gid$|d_c0|z_c0|ttwid|odin_tt|cookie2|csrf|xsrf|login)/i;

const MULTI_PART_TLDS = new Set([
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn',
  'co.uk', 'org.uk', 'co.jp', 'ne.jp', 'com.hk', 'com.tw', 'com.au', 'co.kr'
]);

function extractRootDomain(hostname) {
  if (!hostname) return '';
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || !hostname.includes('.')) return hostname;
  const parts = hostname.toLowerCase().split('.');
  if (parts.length <= 2) return hostname.toLowerCase();
  const tail2 = parts.slice(-2).join('.');
  if (MULTI_PART_TLDS.has(tail2) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return tail2;
}

function buildCookieOriginUrl(cookie, fallbackUrl) {
  try {
    const scheme = cookie.secure ? 'https:' : (new URL(fallbackUrl).protocol || 'https:');
    const host = (cookie.domain || '').replace(/^\./, '') || new URL(fallbackUrl).hostname;
    const path = cookie.path || '/';
    return `${scheme}//${host}${path}`;
  } catch {
    return fallbackUrl;
  }
}

async function getCookiesForUrl(tabUrl) {
  if (!chrome.cookies || !tabUrl || !/^https?:/i.test(tabUrl)) {
    return { ok: false, error: '当前页面不支持读取 Cookie（仅支持 http/https 网页）', cookies: [], headerString: '' };
  }
  const u = new URL(tabUrl);
  const rootDomain = extractRootDomain(u.hostname);

  const [directList, domainList] = await Promise.all([
    chrome.cookies.getAll({ url: tabUrl }).catch(() => []),
    rootDomain ? chrome.cookies.getAll({ domain: rootDomain }).catch(() => []) : Promise.resolve([])
  ]);

  const seen = new Map();
  const headerByName = new Map();

  for (const c of directList) {
    const k = `${c.name}|${c.domain}|${c.path}`;
    seen.set(k, { ...c, matchedCurrentUrl: true });
    if (!headerByName.has(c.name)) headerByName.set(c.name, c.value);
  }
  for (const c of domainList) {
    const k = `${c.name}|${c.domain}|${c.path}`;
    if (!seen.has(k)) {
      seen.set(k, { ...c, matchedCurrentUrl: false });
    }
    if (!headerByName.has(c.name)) headerByName.set(c.name, c.value);
  }

  const cookies = Array.from(seen.values()).map((c) => ({
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: c.path,
    secure: Boolean(c.secure),
    httpOnly: Boolean(c.httpOnly),
    sameSite: c.sameSite || 'unspecified',
    session: Boolean(c.session),
    expirationDate: c.expirationDate || null,
    storeId: c.storeId || '0',
    hostOnly: Boolean(c.hostOnly),
    matchedCurrentUrl: Boolean(c.matchedCurrentUrl),
    isAuthKey: AUTH_COOKIE_RE.test(c.name)
  }));

  // Sort: auth keys & HttpOnly first, then matched URL, then alphabetical
  cookies.sort((a, b) => {
    const score = (x) => (x.isAuthKey ? 4 : 0) + (x.httpOnly ? 2 : 0) + (x.matchedCurrentUrl ? 1 : 0);
    const diff = score(b) - score(a);
    return diff !== 0 ? diff : a.name.localeCompare(b.name);
  });

  const headerString = Array.from(headerByName.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');

  return {
    ok: true,
    hostname: u.hostname,
    rootDomain,
    cookies,
    headerString
  };
}

async function setSingleCookie(tabUrl, payload) {
  if (!chrome.cookies || !tabUrl || !/^https?:/i.test(tabUrl)) {
    return { ok: false, error: '当前页面不支持写入 Cookie' };
  }
  const name = String((payload && payload.name) || '').trim();
  const value = String((payload && payload.value) != null ? payload.value : '');
  if (!name) return { ok: false, error: 'Cookie 名称不能为空' };

  const u = new URL(tabUrl);
  const details = {
    url: payload.url || `${u.protocol}//${(payload.domain || u.hostname).replace(/^\./, '')}${payload.path || '/'}`,
    name,
    value,
    path: payload.path || '/',
    secure: payload.secure != null ? Boolean(payload.secure) : u.protocol === 'https:',
    httpOnly: Boolean(payload.httpOnly)
  };
  if (payload.domain && !payload.hostOnly) {
    details.domain = payload.domain;
  }
  if (payload.storeId) {
    details.storeId = payload.storeId;
  }
  if (payload.expirationDate && Number(payload.expirationDate) > 0) {
    details.expirationDate = Number(payload.expirationDate);
  } else if (!payload.session) {
    // Default 30 days expiry for newly created/imported persistent cookies
    details.expirationDate = Math.floor(Date.now() / 1000) + 30 * 86400;
  }
  if (payload.sameSite && ['no_restriction', 'lax', 'strict', 'unspecified'].includes(payload.sameSite)) {
    details.sameSite = payload.sameSite;
  }

  try {
    const saved = await chrome.cookies.set(details);
    if (!saved) return { ok: false, error: '浏览器拒绝写入此 Cookie（请检查名称或 Secure 属性）' };
    return { ok: true, cookie: saved };
  } catch (err) {
    return { ok: false, error: err.message || '写入 Cookie 失败' };
  }
}

async function importCookiesBatch(tabUrl, rawText) {
  const txt = String(rawText || '').trim();
  if (!txt) return { ok: false, error: '请输入要导入的 Cookie 字符串或 JSON' };

  let entries = [];
  if (txt.startsWith('[') || txt.startsWith('{')) {
    try {
      const parsed = JSON.parse(txt);
      if (Array.isArray(parsed)) {
        entries = parsed.filter((x) => x && x.name);
      } else if (parsed && typeof parsed === 'object') {
        entries = Object.entries(parsed).map(([name, value]) => ({ name, value: String(value ?? '') }));
      }
    } catch {
      return { ok: false, error: 'JSON 格式解析失败，请检查语法或直接粘贴 key=value; 格式' };
    }
  } else {
    const parts = txt.replace(/^cookie:\s*/i, '').split(/[\n;]+/);
    for (const part of parts) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const name = part.slice(0, idx).trim();
      const value = part.slice(idx + 1).trim();
      if (name) entries.push({ name, value });
    }
  }

  if (!entries.length) return { ok: false, error: '未解析到有效的 Cookie 键值对' };

  let imported = 0;
  let failed = 0;
  for (const item of entries) {
    const r = await setSingleCookie(tabUrl, item);
    if (r.ok) imported++;
    else failed++;
  }
  return { ok: imported > 0, imported, failed, error: imported === 0 ? '全部写入失败，请确认当前页面为 http/https 网址' : '' };
}

async function deleteSingleCookie(tabUrl, cookie) {
  if (!chrome.cookies || !cookie || !cookie.name) {
    return { ok: false, error: '参数无效' };
  }
  const targetUrl = buildCookieOriginUrl(cookie, tabUrl);
  try {
    const removed = await chrome.cookies.remove({
      url: targetUrl,
      name: cookie.name,
      storeId: cookie.storeId || undefined
    });
    return { ok: Boolean(removed), removed };
  } catch (err) {
    return { ok: false, error: err.message || '删除 Cookie 失败' };
  }
}

// -------------------- Message Bus --------------------

function isPrivilegedExtensionSender(sender) {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  if (sender.tab) return false;
  const extSrcPrefix = chrome.runtime.getURL('src/');
  return typeof sender.url === 'string' && sender.url.startsWith(extSrcPrefix);
}

const PRIVILEGED_MESSAGE_TYPES = new Set([
  'GET_TAB_COOKIES',
  'SET_TAB_COOKIE',
  'IMPORT_TAB_COOKIES',
  'DELETE_TAB_COOKIE',
  'SET_TAB_UA_PRESET',
  'GET_TAB_UA_PRESET',
  'CLEAR_TAB_MEDIA',
  'SYNC_PREVIEW_REFERER_RULES',
  'CLEAR_PREVIEW_REFERER_RULES',
  'INSTALL_M3U8_HEADER_RULES',
  'REMOVE_M3U8_HEADER_RULES',
  AUDIO_MSG.AUDIO_TAB_GET_STATE,
  AUDIO_MSG.AUDIO_TAB_SET_BOOST,
  AUDIO_MSG.AUDIO_TAB_RESET,
  AUDIO_MSG.AUDIO_TAB_START_REC,
  AUDIO_MSG.AUDIO_TAB_STOP_REC,
  AUDIO_MSG.AUDIO_REC_READY,
  AUDIO_MSG.M3U8_BG_START,
  AUDIO_MSG.M3U8_BG_CANCEL,
  AUDIO_MSG.M3U8_BG_GET_JOBS,
  AUDIO_MSG.M3U8_BG_DISMISS_JOB,
  AUDIO_MSG.M3U8_JOB_PROGRESS,
  AUDIO_MSG.M3U8_JOB_READY,
  AUDIO_MSG.M3U8_JOB_ERROR
]);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;
  // Never intercept messages addressed to the Offscreen document
  if (msg.target === TARGET_OFFSCREEN) return false;

  if (PRIVILEGED_MESSAGE_TYPES.has(msg.type) && !isPrivilegedExtensionSender(sender)) {
    sendResponse({ ok: false, error: '拒绝未授权的调用来源' });
    return false;
  }

  (async () => {
    switch (msg.type) {
      case 'REPORT_MEDIA_BATCH': {
        const tabId = sender.tab ? sender.tab.id : msg.tabId;
        const frameId = sender.frameId != null ? sender.frameId : 0;
        if (tabId == null || !Array.isArray(msg.items)) {
          sendResponse({ ok: false });
          return;
        }
        await ensureTabStoreLoaded(tabId);
        for (const item of msg.items) {
          upsertMedia(tabId, { ...item, frameId });
        }
        sendResponse({ ok: true, stats: getTabStats(tabId) });
        return;
      }

      case 'GET_TAB_MEDIA': {
        const tabId = msg.tabId;
        if (tabId == null) {
          sendResponse({
            ok: false,
            items: [],
            activeVideo: null,
            stats: { total: 0, videos: 0, audios: 0, images: 0, streams: 0, asset3d: 0, exotic: 0 }
          });
          return;
        }
        const map = await ensureTabStoreLoaded(tabId);
        const items = Array.from(map.values()).sort((a, b) => (b.updatedAt || b.timestamp) - (a.updatedAt || a.timestamp));
        sendResponse({
          ok: true,
          items,
          activeVideo: tabActiveVideoMap.get(tabId) || null,
          stats: getTabStats(tabId)
        });
        return;
      }

      case 'REPORT_ACTIVE_VIDEO': {
        const tabId = sender && sender.tab ? sender.tab.id : null;
        if (tabId == null) {
          sendResponse({ ok: false });
          return;
        }
        if (msg.snapshot && typeof msg.snapshot === 'object') {
          tabActiveVideoMap.set(tabId, {
            ...msg.snapshot,
            updatedAt: Date.now()
          });
        } else {
          tabActiveVideoMap.delete(tabId);
        }
        scheduleBroadcast(tabId);
        sendResponse({ ok: true });
        return;
      }

      case 'SPA_ROUTE_CHANGED': {
        const tabId = sender && sender.tab ? sender.tab.id : null;
        if (tabId == null) {
          sendResponse({ ok: false });
          return;
        }
        const settings = await loadSettings();
        if (settings && settings.autoClearOnSpaRoute) {
          clearTabMedia(tabId);
          sendResponse({ ok: true, cleared: true });
        } else {
          tabActiveVideoMap.delete(tabId);
          sendResponse({ ok: true, cleared: false });
        }
        return;
      }

      case 'HIGHLIGHT_MEDIA_IN_PAGE': {
        const tabId = msg.tabId;
        if (tabId == null) {
          sendResponse({ ok: false, error: '无效标签页' });
          return;
        }
        try {
          const resp = await chrome.tabs.sendMessage(tabId, {
            type: 'HIGHLIGHT_MEDIA_ELEMENT',
            url: msg.url || '',
            poster: msg.poster || '',
            category: msg.category || '',
            isActiveVideo: Boolean(msg.isActiveVideo)
          });
          sendResponse(resp || { ok: false, error: '未在当前可见页面中找到对应元素' });
        } catch (err) {
          sendResponse({ ok: false, error: (err && err.message) || '页面未就绪，请刷新后重试' });
        }
        return;
      }

      case 'CLEAR_TAB_MEDIA': {
        if (msg.tabId != null) clearTabMedia(msg.tabId);
        sendResponse({ ok: true });
        return;
      }

      case 'REQUEST_DOM_RESCAN': {
        const tabId = msg.tabId;
        if (tabId != null) {
          chrome.tabs.sendMessage(tabId, { type: 'TRIGGER_DOM_SCAN' }).catch(() => {});
        }
        sendResponse({ ok: true });
        return;
      }

      case 'DOWNLOAD_MEDIA': {
        try {
          const dl = await downloadWithAntiHotlink(msg, sender);
          sendResponse({ ok: true, downloadId: dl.downloadId, filename: dl.filename });
        } catch (err) {
          sendResponse({ ok: false, error: err.message || '下载失败' });
        }
        return;
      }

      case 'FETCH_AS_DATA_URL': {
        try {
          const ref = msg.referer || (sender && sender.tab && sender.tab.url) || '';
          const data = await fetchAsDataUrl(msg.url, ref);
          sendResponse({ ok: true, ...data });
        } catch (err) {
          sendResponse({ ok: false, error: err.message || '拉取资源失败' });
        }
        return;
      }

      case 'FETCH_TEXT': {
        try {
          const ref = msg.referer || (sender && sender.tab && sender.tab.url) || '';
          const data = await fetchTextResource(msg.url, ref);
          sendResponse({ ok: true, ...data });
        } catch (err) {
          sendResponse({ ok: false, error: err.message || '拉取文本失败' });
        }
        return;
      }

      case 'OPEN_SIDEPANEL': {
        try {
          let windowId = msg.windowId;
          if (windowId == null && sender.tab) windowId = sender.tab.windowId;
          if (windowId == null) {
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            if (tab) windowId = tab.windowId;
          }
          if (chrome.sidePanel && chrome.sidePanel.open && windowId != null) {
            await chrome.sidePanel.open({ windowId });
            sendResponse({ ok: true });
          } else {
            sendResponse({ ok: false, error: '当前浏览器不支持侧边栏 API' });
          }
        } catch (err) {
          sendResponse({ ok: false, error: err.message || '打开侧边栏失败' });
        }
        return;
      }

      case 'GET_EFFECTIVE_UNLOCK': {
        const settings = await loadSettings();
        const url = msg.url || (sender.tab && sender.tab.url) || '';
        const rule = resolveEffectiveUnlockRule(settings, url);
        sendResponse({ ok: true, rule, settings });
        return;
      }

      case 'SETTINGS_UPDATED': {
        // Broadcast updated unlock rules, link guardian, and widget preferences to relevant tabs
        const settings = await loadSettings();
        await syncActionClickBehavior(settings);
        const tabs = msg.tabId != null
          ? [await chrome.tabs.get(msg.tabId).catch(() => null)].filter(Boolean)
          : await chrome.tabs.query({});
        for (const t of tabs) {
          if (!t.id || !t.url || t.url.startsWith('chrome://') || t.url.startsWith('edge://')) continue;
          const rule = resolveEffectiveUnlockRule(settings, t.url);
          chrome.tabs.sendMessage(t.id, {
            type: 'APPLY_UNLOCK_RULE',
            rule,
            settings
          }).catch(() => {});
          chrome.tabs.sendMessage(t.id, {
            type: 'APPLY_LINK_GUARDIAN_SETTINGS',
            settings: {
              autoBypassRedirects: settings.autoBypassRedirects,
              autoCleanCopiedLinks: settings.autoCleanCopiedLinks
            }
          }).catch(() => {});
          updateBadgeForTab(t.id, getTabStats(t.id)).catch(() => {});
        }
        sendResponse({ ok: true });
        return;
      }

      case 'TOGGLE_CURRENT_TAB_UNLOCK': {
        const tab = sender.tab || (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
        const rule = await toggleSiteUnlockForTab(tab);
        sendResponse({ ok: true, rule });
        return;
      }

      case 'TOGGLE_HOVER_DOWNLOAD': {
        try {
          const cur = await loadSettings();
          const nextEnabled =
            typeof msg.enabled === 'boolean' ? msg.enabled : !Boolean(cur.showHoverDownload);
          const nextDisabledHosts = { ...(cur.hoverDisabledHosts || {}) };
          if (nextEnabled && msg.clearHost) {
            delete nextDisabledHosts[getHostname(msg.clearHost)];
          }
          const updated = await saveSettings({
            ...cur,
            showHoverDownload: nextEnabled,
            hoverDisabledHosts: nextDisabledHosts
          });
          const tabs = await chrome.tabs.query({});
          for (const t of tabs) {
            if (!t.id || !t.url || t.url.startsWith('chrome://') || t.url.startsWith('edge://')) continue;
            const rule = resolveEffectiveUnlockRule(updated, t.url);
            chrome.tabs.sendMessage(t.id, {
              type: 'APPLY_UNLOCK_RULE',
              rule,
              settings: updated
            }).catch(() => {});
          }
          sendResponse({ ok: true, showHoverDownload: updated.showHoverDownload, settings: updated });
        } catch (err) {
          sendResponse({ ok: false, error: (err && err.message) || '切换悬停下载开关失败' });
        }
        return;
      }

      case 'SET_HOVER_HOST_DISABLED': {
        try {
          const host = getHostname(msg.host || (sender && sender.tab && sender.tab.url) || '');
          if (!host) {
            sendResponse({ ok: false, error: '无效站点域名' });
            return;
          }
          const cur = await loadSettings();
          const nextHosts = { ...(cur.hoverDisabledHosts || {}) };
          if (msg.disabled) nextHosts[host] = true;
          else delete nextHosts[host];
          const updated = await saveSettings({ ...cur, hoverDisabledHosts: nextHosts });
          const tabs = await chrome.tabs.query({});
          for (const t of tabs) {
            if (!t.id || !t.url || t.url.startsWith('chrome://') || t.url.startsWith('edge://')) continue;
            const rule = resolveEffectiveUnlockRule(updated, t.url);
            chrome.tabs.sendMessage(t.id, {
              type: 'APPLY_UNLOCK_RULE',
              rule,
              settings: updated
            }).catch(() => {});
          }
          sendResponse({ ok: true, host, disabled: Boolean(msg.disabled), settings: updated });
        } catch (err) {
          sendResponse({ ok: false, error: (err && err.message) || '更新站点悬停屏蔽失败' });
        }
        return;
      }

      case 'RESOLVE_HOVER_VIDEO_DOWNLOAD': {
        try {
          const tabId = sender && sender.tab ? sender.tab.id : null;
          if (tabId == null) {
            sendResponse({ ok: false, error: '无法定位当前标签页' });
            return;
          }
          const map = await ensureTabStoreLoaded(tabId);
          const items = Array.from(map.values());
          const match = pickBestCapturedVideoForHover(items, {
            width: msg.width,
            height: msg.height,
            duration: msg.duration
          });
          if (match && match.kind === 'direct' && match.item) {
            const vidItem = match.item;
            const filename = vidItem.filenameHint || deriveFilename(vidItem.url, vidItem, 'lumina_video');
            const dl = await downloadWithAntiHotlink(
              {
                url: vidItem.url,
                filename,
                referer: (sender.tab && sender.tab.url) || msg.referer || '',
                item: vidItem,
                tabMeta: {
                  url: (sender.tab && sender.tab.url) || msg.referer || '',
                  title: (sender.tab && sender.tab.title) || msg.pageTitle || ''
                },
                batchIndex: 1
              },
              sender
            );
            sendResponse({
              ok: true,
              mode: 'direct',
              downloadId: dl.downloadId,
              filename: dl.filename,
              totalCandidates: match.totalCandidates
            });
            return;
          }
          if (match && match.kind === 'm3u8' && match.item) {
            sendResponse({
              ok: true,
              mode: 'm3u8',
              streamUrl: match.item.url,
              totalCandidates: match.totalCandidates
            });
            return;
          }
          sendResponse({
            ok: false,
            mode: 'none',
            error: '暂未捕获到该视频直链，请在右侧面板中查看或等待视频缓冲后重试'
          });
        } catch (err) {
          sendResponse({ ok: false, error: (err && err.message) || '解析视频流失败' });
        }
        return;
      }

      case 'SYNC_PREVIEW_REFERER_RULES': {
        try {
          const res = await syncPreviewRefererRules(msg.tabUrl || '', msg.urls || []);
          sendResponse(res);
        } catch (err) {
          sendResponse({ ok: false, error: (err && err.message) || '同步预览防盗链规则失败' });
        }
        return;
      }

      case 'CLEAR_PREVIEW_REFERER_RULES': {
        await clearPreviewRefererRules();
        sendResponse({ ok: true });
        return;
      }

      case 'EXTRACT_BLOB_IN_TAB': {
        // Ask the specific frame in the tab to read a blob: URL into a data URL
        const { tabId, frameId, url } = msg;
        try {
          const resp = await chrome.tabs.sendMessage(
            tabId,
            { type: 'READ_BLOB_OR_VIRTUAL', url },
            { frameId: frameId || 0 }
          );
          sendResponse(resp || { ok: false, error: '无法读取页面内 Blob' });
        } catch (err) {
          sendResponse({ ok: false, error: err.message || '页面通讯失败' });
        }
        return;
      }

      case 'GET_TAB_COOKIES': {
        const res = await getCookiesForUrl(msg.url);
        sendResponse(res);
        return;
      }

      case 'SET_TAB_COOKIE': {
        const res = await setSingleCookie(msg.url, msg.cookie || {});
        sendResponse(res);
        return;
      }

      case 'IMPORT_TAB_COOKIES': {
        const res = await importCookiesBatch(msg.url, msg.rawText);
        sendResponse(res);
        return;
      }

      case 'DELETE_TAB_COOKIE': {
        const res = await deleteSingleCookie(msg.url, msg.cookie || {});
        sendResponse(res);
        return;
      }

      // ---- Audio Booster / EQ / TabCapture Recorder ----
      case AUDIO_MSG.AUDIO_TAB_GET_STATE: {
        try {
          const res = await getTabAudioState(msg.tabId);
          sendResponse(res);
        } catch (err) {
          sendResponse({ ok: false, error: err.message || '读取音频状态失败' });
        }
        return;
      }

      case AUDIO_MSG.AUDIO_TAB_SET_BOOST: {
        try {
          const res = await setTabAudioBoost(msg.tabId, msg);
          sendResponse(res);
        } catch (err) {
          sendResponse({ ok: false, error: err.message || '音量增强失败' });
        }
        return;
      }

      case AUDIO_MSG.AUDIO_TAB_RESET: {
        try {
          const res = await resetTabAudioBoost(msg.tabId);
          sendResponse(res);
        } catch (err) {
          sendResponse({ ok: false, error: err.message || '恢复原声失败' });
        }
        return;
      }

      case AUDIO_MSG.AUDIO_TAB_START_REC: {
        try {
          const res = await startTabAudioRecording(msg.tabId, msg);
          sendResponse(res);
        } catch (err) {
          sendResponse({ ok: false, error: err.message || '启动内录失败' });
        }
        return;
      }

      case AUDIO_MSG.AUDIO_TAB_STOP_REC: {
        try {
          const res = await stopTabAudioRecording(msg.tabId, Boolean(msg.discard));
          sendResponse(res);
        } catch (err) {
          sendResponse({ ok: false, error: err.message || '停止内录失败' });
        }
        return;
      }

      case AUDIO_MSG.AUDIO_REC_READY: {
        const res = await handleAudioRecordingReady(msg);
        sendResponse(res);
        return;
      }

      case AUDIO_MSG.AUDIO_REC_ERROR:
      case AUDIO_MSG.AUDIO_STATE_CHANGED: {
        sendResponse({ ok: true });
        return;
      }

      // ---- Per-Tab UA Spoofing ----
      case 'GET_TAB_UA_PRESET': {
        try {
          const res = await getTabUaPresetState(msg.tabId);
          sendResponse(res);
        } catch (err) {
          sendResponse({ ok: false, error: err.message || '读取 UA 状态失败' });
        }
        return;
      }

      case 'SET_TAB_UA_PRESET': {
        try {
          const res = await setTabUaPreset(msg.tabId, msg.presetId, Boolean(msg.reload));
          sendResponse(res);
        } catch (err) {
          sendResponse({ ok: false, error: err.message || '切换 UA 失败' });
        }
        return;
      }

      case 'INSTALL_M3U8_HEADER_RULES': {
        try {
          const ruleIds = await installTempM3u8HeaderRules(msg.urls, msg.referer);
          sendResponse({ ok: true, ruleIds });
        } catch (err) {
          sendResponse({ ok: false, ruleIds: [], error: err.message || '挂载防盗链规则失败' });
        }
        return;
      }

      case 'REMOVE_M3U8_HEADER_RULES': {
        try {
          await removeTempM3u8HeaderRules(msg.ruleIds);
          sendResponse({ ok: true });
        } catch (err) {
          sendResponse({ ok: false, error: err.message || '清理防盗链规则失败' });
        }
        return;
      }

      // ---- Persistent Background M3U8 Stream Merge Jobs ----
      case AUDIO_MSG.M3U8_BG_START: {
        try {
          const res = await startBackgroundM3u8Job(msg);
          sendResponse(res);
        } catch (err) {
          sendResponse({ ok: false, error: (err && err.message) || '启动后台合并失败' });
        }
        return;
      }

      case AUDIO_MSG.M3U8_BG_CANCEL: {
        const res = await cancelBackgroundM3u8Job(msg.jobId);
        sendResponse(res);
        return;
      }

      case AUDIO_MSG.M3U8_BG_GET_JOBS: {
        sendResponse({ ok: true, jobs: listPublicM3u8Jobs() });
        return;
      }

      case AUDIO_MSG.M3U8_BG_DISMISS_JOB: {
        sendResponse(dismissBackgroundM3u8Job(msg.jobId));
        return;
      }

      case AUDIO_MSG.M3U8_JOB_PROGRESS: {
        sendResponse(handleM3u8JobProgress(msg));
        return;
      }

      case AUDIO_MSG.M3U8_JOB_READY: {
        const res = await handleM3u8JobReady(msg);
        sendResponse(res);
        return;
      }

      case AUDIO_MSG.M3U8_JOB_ERROR: {
        const res = await handleM3u8JobError(msg);
        sendResponse(res);
        return;
      }

      default:
        sendResponse({ ok: false, error: 'Unknown message type' });
    }
  })();

  return true;
});
