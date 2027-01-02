/* ==========================================================================
   Lumina Sniffer — Popup & Side Panel UI Controller
   ========================================================================== */
(function () {
  'use strict';

  const { formatBytes, deriveFilename } = globalThis.LuminaFormats;
  const {
    STORAGE_KEY,
    mergeSettings,
    loadSettings,
    saveSettings,
    resolveEffectiveUnlockRule,
    updateSiteRule,
    getHostname
  } = globalThis.LuminaStorage;
  const { convertImageItem, resolveImageDataUrl } = globalThis.LuminaImageConverter;
  const {
    parseM3u8,
    downloadAndMergeM3u8,
    buildFfmpegCommand,
    isM3u8StreamItem,
    isMediaSourceBlobCandidate,
    resolveRelatedStreamForBlob
  } = globalThis.LuminaM3u8;
  const DownloadPath = globalThis.LuminaDownloadPath;
  const AudioProto = globalThis.LuminaAudioProtocol;
  const UrlCleaner = globalThis.LuminaUrlCleaner;
  const UaPresets = globalThis.LuminaUaPresets;
  const AssetPreviewer = globalThis.LuminaAssetPreviewer;
  const MediaIntel = globalThis.LuminaMediaIntel;
  const ZipBuilder = globalThis.LuminaZipBuilder;

  const isSidePanel = new URLSearchParams(location.search).get('mode') === 'sidepanel';
  document.body.classList.toggle('mode-sidepanel', isSidePanel);
  document.body.classList.toggle('mode-popup', !isSidePanel);

  // State
  let activeTab = null;
  let activeHost = '';
  let settings = null;
  let effectiveRule = null;
  let allItems = [];
  let activeVideoSnapshot = null;
  let activePlayingVideoKey = '';
  let currentRenderedItems = [];
  let currentLightboxIndex = -1;
  let dashPairByVideoKey = new Map();
  let selectedKeys = new Set();
  const downloadedKeys = new Set();
  let currentTab = 'all'; // 'all' | 'video' | 'audio' | 'image' | 'exotic' | 'devtools' | 'settings'
  let lastNonSettingsTab = 'all';
  let toolboxFilter = 'all'; // 'all' | 'audio' | 'linkua' | 'editor'
  let searchQuery = '';
  let sortBy = 'time';
  let hideSegments = true;
  let onlyAsset3d = false;
  let m3u8RequestSeq = 0;
  let lightboxRequestSeq = 0;
  let toastTimer = null;
  let bgM3u8Jobs = [];
  let activeM3u8ModalUrl = '';
  let activeM3u8ModalJobId = '';
  let unlockChipsExpanded = false;
  const notifiedCompletedJobIds = new Set();

  // Audio Booster / Recorder & Per-Tab UA State
  let audioState = AudioProto.createDefaultTabAudioState(0);
  let audioBoostTimer = null;
  let recClockTimer = null;
  let recPollTick = 0;
  let recPollInFlight = false;
  let activeUaPresetId = 'default';
  let dlTemplateSaveTimer = null;

  // No-F12 Editor & Cookie State
  let editorState = { designMode: false, pickerMode: false, editCount: 0 };
  let cookieData = { cookies: [], headerString: '', hostname: '', rootDomain: '' };
  let cookieSearch = '';
  let cookieFilter = 'all'; // 'all' | 'auth' | 'httponly'

  // DOM References
  const $ = (id) => document.getElementById(id);
  const hostPill = $('hostPill');
  const btnRescan = $('btnRescan');
  const btnSidePanel = $('btnSidePanel');
  const btnSettings = $('btnSettings');
  const btnTheme = $('btnTheme');
  const unlockDeck = $('unlockDeck');
  const unlockScopeBadge = $('unlockScopeBadge');
  const btnUnlockExpand = $('btnUnlockExpand');
  const chkUnlockMaster = $('chkUnlockMaster');
  const btnGlobalUnlockChip = $('btnGlobalUnlockChip');
  const mediaToolbar = $('mediaToolbar');
  const mediaContainer = $('mediaContainer');
  const devtoolsView = $('devtoolsView');
  const settingsView = $('settingsView');
  const searchInput = $('searchInput');
  const sortSelect = $('sortSelect');
  const btnViewToggle = $('btnViewToggle');
  const chipHideTiny = $('chipHideTiny');
  const chipDedupe = $('chipDedupe');
  const chipHideSegments = $('chipHideSegments');
  const chipOnlyAsset3d = $('chipOnlyAsset3d');
  const chipHoverDownload = $('chipHoverDownload');
  const contentArea = $('contentArea');
  const btnSelectAll = $('btnSelectAll');
  const btnClearList = $('btnClearList');
  const batchDock = $('batchDock');
  const batchInfo = $('batchInfo');
  const lightboxModal = $('lightboxModal');
  const m3u8Modal = $('m3u8Modal');
  const cookieModal = $('cookieModal');
  const toastBanner = $('toastBanner');
  const bgJobsBar = $('bgJobsBar');

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(msg, durationMs) {
    const text = String(msg || '');
    toastBanner.textContent = text;
    toastBanner.classList.add('show');
    clearTimeout(toastTimer);
    const delay = Number.isFinite(durationMs) ? durationMs : text.length > 22 ? 3800 : 2400;
    toastTimer = setTimeout(() => toastBanner.classList.remove('show'), delay);
  }

  async function openAudioRecorderToolbox() {
    closeLightbox();
    currentTab = 'devtools';
    lastNonSettingsTab = 'devtools';
    toolboxFilter = 'audio';
    document.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === 'devtools'));
    applyToolboxFilter();
    await Promise.all([
      syncPageEditorState(),
      refreshTabCookies(),
      syncTabAudioState(),
      syncTabUaState()
    ]);
    renderCleanLinkControls();
    renderMedia();
  }

  function openRelatedM3u8FromBlob(blobItem, relatedM3u8) {
    const mergedItem = {
      ...relatedM3u8,
      width: relatedM3u8.width > 16 ? relatedM3u8.width : blobItem.width || 0,
      height: relatedM3u8.height > 16 ? relatedM3u8.height : blobItem.height || 0,
      duration: relatedM3u8.duration || blobItem.duration || 0
    };
    showToast('已自动关联本页 M3U8 清单，点击「浏览器合并下载」即可保存');
    openM3u8Modal(mergedItem);
  }

  function applyTheme(theme) {
    const mode = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', mode);
    const icon = $('themeIcon');
    if (icon) {
      icon.innerHTML = mode === 'dark'
        ? '<circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line>'
        : '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>';
    }
  }

  function isRestrictedUrl(url) {
    if (!url) return true;
    return /^(chrome|edge|brave|about|chrome-extension|devtools):/i.test(url);
  }

  function formatDuration(sec) {
    const s = Math.round(Number(sec) || 0);
    if (s <= 0) return '';
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${r < 10 ? '0' : ''}${r}`;
  }

  function getDisplayName(item) {
    if (item.filenameHint) return item.filenameHint;
    if (item.alt && item.alt.length >= 2) return item.alt;
    return deriveFilename(item.url, item);
  }

  function isDashMpdItem(item) {
    if (!item || !item.url) return false;
    return (
      String(item.format || '').toUpperCase() === 'MPD' ||
      /\.mpd(\?|$|#)/i.test(item.url) ||
      /dash\+xml/i.test(item.mime || '')
    );
  }

  function refreshDashPairMap() {
    dashPairByVideoKey = new Map();
    if (!MediaIntel || typeof MediaIntel.pairDashAudioVideoTracks !== 'function') return;
    const pairs = MediaIntel.pairDashAudioVideoTracks(allItems);
    for (const pair of pairs) {
      if (pair && pair.video && pair.video.key) {
        dashPairByVideoKey.set(pair.video.key, pair);
      }
    }
  }

  function getFilteredItems() {
    const q = searchQuery.trim().toLowerCase();
    const threshold = Number((settings && settings.tinyThreshold) || 64);
    const hideTiny = Boolean(settings && settings.hideTinyImages);
    const dedupeEnabled = !settings || settings.dedupeSimilarImages !== false;

    refreshDashPairMap();
    const baseItems =
      MediaIntel && typeof MediaIntel.groupAndDedupeMediaItems === 'function'
        ? MediaIntel.groupAndDedupeMediaItems(allItems, dedupeEnabled)
        : allItems;

    activePlayingVideoKey =
      MediaIntel && typeof MediaIntel.findActivePlayingVideoKey === 'function'
        ? MediaIntel.findActivePlayingVideoKey(baseItems, activeVideoSnapshot)
        : '';

    const list = baseItems.filter((item) => {
      if (currentTab === 'video' && item.category !== 'video' && item.category !== 'stream') return false;
      if (currentTab === 'audio' && item.category !== 'audio') return false;
      if (currentTab === 'image' && item.category !== 'image') return false;
      if (currentTab === 'exotic' && !item.exotic && item.category !== 'stream' && item.category !== 'asset3d') return false;

      if (onlyAsset3d && item.category !== 'asset3d') return false;
      if (hideSegments && item.isSegment && !dashPairByVideoKey.has(item.key)) return false;

      if (hideTiny && item.category === 'image' && !item.isVirtual) {
        const w = item.width || 0;
        const h = item.height || 0;
        if (w > 0 && h > 0 && w < threshold && h < threshold) return false;
      }

      if (q) {
        const haystack = `${getDisplayName(item)} ${item.format} ${item.mime} ${item.url} ${item.source} ${item.assetKind || ''}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      // Pin the webpage's currently playing video right at the top when using default sort
      if (sortBy === 'time' && activePlayingVideoKey) {
        if (a.key === activePlayingVideoKey && b.key !== activePlayingVideoKey) return -1;
        if (b.key === activePlayingVideoKey && a.key !== activePlayingVideoKey) return 1;
      }
      if (sortBy === 'size') {
        return (b.size || 0) - (a.size || 0) || (b.width * b.height) - (a.width * a.height);
      }
      if (sortBy === 'res') {
        return (b.width * b.height) - (a.width * a.height) || (b.size || 0) - (a.size || 0);
      }
      return (b.updatedAt || b.timestamp || 0) - (a.updatedAt || a.timestamp || 0);
    });

    return list;
  }

  function updateCounters() {
    const dedupeEnabled = !settings || settings.dedupeSimilarImages !== false;
    const countedItems =
      MediaIntel && typeof MediaIntel.groupAndDedupeMediaItems === 'function'
        ? MediaIntel.groupAndDedupeMediaItems(allItems, dedupeEnabled)
        : allItems;
    let videos = 0;
    let audios = 0;
    let images = 0;
    let exotic = 0;
    let asset3dCount = 0;
    let visibleTotal = 0;
    for (const item of countedItems) {
      if (hideSegments && item.isSegment && !dashPairByVideoKey.has(item.key)) continue;
      visibleTotal++;
      if (item.category === 'video' || item.category === 'stream') videos++;
      else if (item.category === 'audio') audios++;
      else if (item.category === 'asset3d') asset3dCount++;
      else images++;
      if (item.exotic || item.category === 'stream' || item.category === 'asset3d') exotic++;
    }
    $('cntAll').textContent = String(visibleTotal);
    $('cntVideo').textContent = String(videos);
    const cntAudioEl = $('cntAudio');
    if (cntAudioEl) cntAudioEl.textContent = String(audios);
    $('cntImage').textContent = String(images);
    $('cntExotic').textContent = String(exotic);
    if (chipOnlyAsset3d) {
      chipOnlyAsset3d.textContent = asset3dCount > 0 ? `3D/动效 (${asset3dCount})` : '3D/动效';
      chipOnlyAsset3d.classList.toggle('on', onlyAsset3d);
    }
  }

  // -------------------- Unlock Controls Rendering --------------------

  function renderUnlockDeck() {
    if (!settings) return;
    effectiveRule = resolveEffectiveUnlockRule(settings, activeHost);
    const enabled = Boolean(effectiveRule.enabled);
    const showChips = enabled || unlockChipsExpanded;
    unlockDeck.classList.toggle('active', enabled);
    unlockDeck.classList.toggle('collapsed', !showChips);
    chkUnlockMaster.checked = enabled;
    if (btnUnlockExpand) {
      btnUnlockExpand.textContent = showChips ? '收起 ▴' : '选项 ▾';
    }

    if (!activeHost || isRestrictedUrl(activeTab && activeTab.url)) {
      unlockScopeBadge.textContent = '受限页面';
      chkUnlockMaster.disabled = true;
    } else {
      chkUnlockMaster.disabled = false;
      if (!enabled) unlockScopeBadge.textContent = '未启用';
      else if (effectiveRule.scope === 'global') unlockScopeBadge.textContent = '全局生效';
      else unlockScopeBadge.textContent = '本站已解锁';
    }

    document.querySelectorAll('[data-unlock-key]').forEach((btn) => {
      const k = btn.dataset.unlockKey;
      const isOn = Boolean(effectiveRule[k]);
      btn.classList.toggle('on', enabled && isOn);
    });
    btnGlobalUnlockChip.classList.toggle('on', Boolean(settings.globalUnlock));
  }

  async function commitUnlockChange(patch) {
    if (!activeHost || isRestrictedUrl(activeTab && activeTab.url)) {
      showToast('浏览器内置页面不支持注入解锁脚本');
      return;
    }
    const base = resolveEffectiveUnlockRule(settings, activeHost);
    settings = await updateSiteRule(activeHost, {
      contextMenu: base.contextMenu,
      selection: base.selection,
      copy: base.copy,
      cleanClipboard: base.cleanClipboard,
      pierceOverlays: base.pierceOverlays,
      aggressive: base.aggressive,
      enabled: base.enabled,
      ...patch
    });
    renderUnlockDeck();
    renderSettingsView();
    await chrome.runtime.sendMessage({
      type: 'SETTINGS_UPDATED',
      tabId: activeTab ? activeTab.id : undefined
    });
  }

  // -------------------- Media Rendering --------------------

  function getBadgeClass(item) {
    if (item.category === 'asset3d') {
      return item.assetKind === 'animation' ? 'fmt-anim' : 'fmt-3d';
    }
    if (item.category === 'stream') return 'fmt-stream';
    if (item.category === 'audio') return 'fmt-audio';
    if (item.isVirtual || item.isBlob || item.format === 'SVG' || item.format === 'CANVAS') return 'fmt-virtual';
    if (item.category === 'video') return 'fmt-video';
    if (item.exotic) return 'fmt-exotic';
    return '';
  }

  function getInlineBadgeClass(item) {
    if (item.category === 'asset3d') return item.assetKind === 'animation' ? 'anim' : 'asset3d';
    if (item.category === 'stream') return 'stream';
    if (item.category === 'audio') return 'audio';
    if (item.exotic) return 'exotic';
    return '';
  }

  function canRenderPreviewImg(item) {
    if (item.category !== 'image') return false;
    if (item.previewDataUrl) return true;
    const unrenderable = new Set(['HEIC', 'HEIF', 'JXL', 'TIFF', 'PSD', 'DDS', 'TGA', 'EXR', 'HDR', 'RAW', 'DNG', 'CR2', 'NEF', 'ARW']);
    if (unrenderable.has((item.format || '').toUpperCase())) return false;
    if (item.url.startsWith('virtual:') && !item.previewDataUrl) return false;
    if (item.url.startsWith('blob:')) return false;
    return true;
  }

  function renderBatchDock() {
    const count = selectedKeys.size;
    batchInfo.textContent = `已选 ${count} 项`;
    batchDock.classList.toggle('visible', count > 0 && currentTab !== 'settings' && currentTab !== 'devtools');
  }

  // -------------------- Video Cover Extractor, Anti-Hotlink & Instant Hover Autoplay --------------------

  const VIDEO_PREVIEW_UNSUPPORTED_FMTS = new Set([
    'FLV', 'MKV', 'AVI', 'WMV', 'ASF', 'RM', 'RMVB', 'VOB',
    'TS', 'M2TS', 'MTS', 'M4S', 'H264', 'H265', 'HEVC'
  ]);
  const VIDEO_THUMB_MAX_CONCURRENT = 4;
  const MAX_LIVE_VIDEO_PLAYERS = 20;
  const IMAGE_FALLBACK_MAX_CONCURRENT = 3;
  const MAX_CACHE_ENTRIES = 180;
  const HOVER_AUTOPLAY_COLD_DELAY_MS = 35;

  /** @type {Map<string, { posterUrl: string, width: number, height: number, duration: number, failed: boolean }>} */
  const videoMetaCache = new Map();
  /** @type {Map<string, { cardEl: HTMLElement, videoEl: HTMLVideoElement }>} LRU pool to stay well under Chromium WebMediaPlayer cap */
  const liveVideoPlayerPool = new Map();
  /** @type {Map<string, string>} key -> dataUrl */
  const imageFallbackCache = new Map();
  const imageFallbackQueue = [];
  const imageFallbackInFlight = new Set();
  let imageFallbackActiveCount = 0;

  /** @type {Map<string, { cardEl: HTMLElement, item: object }>} */
  const videoThumbQueue = new Map();
  const videoThumbInFlight = new Set();
  /** @type {Map<string, ReturnType<typeof setTimeout>>} */
  const videoThumbTimers = new Map();

  let videoCardObserver = null;
  let hoveredCardKey = '';
  let hoverPlayTimer = null;
  let activePlayingState = null; // { key, cardEl, videoEl }
  let mediaRefreshTimer = null;
  let lastSyncedPreviewTabKey = '';

  function setLruCache(map, key, value) {
    if (map.has(key)) map.delete(key);
    map.set(key, value);
    if (map.size > MAX_CACHE_ENTRIES) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) map.delete(oldestKey);
    }
  }

  function isDirectPreviewableVideo(item) {
    if (!item || item.category !== 'video' || item.isSegment) return false;
    const url = String(item.url || '');
    if (!url || url.startsWith('blob:') || url.startsWith('virtual:')) return false;
    if (!/^https?:/i.test(url) && !url.startsWith('data:video/')) return false;
    const fmt = String(item.format || '').toUpperCase();
    if (VIDEO_PREVIEW_UNSUPPORTED_FMTS.has(fmt)) return false;
    return true;
  }

  async function syncPreviewRefererRulesForItems(tabUrl, items) {
    if (!tabUrl || !/^https?:/i.test(tabUrl)) return;
    const list = Array.isArray(items) ? items : [];
    const urls = [];
    // Prioritize videos first so their CDN origins always get DNR rules immediately
    for (const it of list) {
      if (it && it.category === 'video' && typeof it.url === 'string' && /^https?:/i.test(it.url)) {
        urls.push(it.url);
      }
      if (it && typeof it.poster === 'string' && /^https?:/i.test(it.poster)) {
        urls.push(it.poster);
      }
    }
    for (const it of list) {
      if (it && it.category === 'image' && typeof it.url === 'string' && /^https?:/i.test(it.url)) {
        urls.push(it.url);
      }
    }
    if (!urls.length) return;
    await chrome.runtime
      .sendMessage({
        type: 'SYNC_PREVIEW_REFERER_RULES',
        tabUrl,
        urls
      })
      .catch(() => {});
  }

  function getCardItemByKey(key) {
    return allItems.find((i) => i.key === key) || null;
  }

  function ensureVideoObserver() {
    if (videoCardObserver || typeof IntersectionObserver !== 'function') return videoCardObserver;
    videoCardObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const cardEl = entry.target;
          const key = cardEl.dataset.key;
          if (!key) continue;
          const item = getCardItemByKey(key);
          if (!item || !isDirectPreviewableVideo(item)) continue;
          const cached = videoMetaCache.get(key);
          if (cached && cached.posterUrl) continue;
          if (cardEl.classList.contains('has-video-frame')) continue;
          enqueueVideoThumbLoad(cardEl, item, false);
        }
      },
      {
        root: contentArea || null,
        rootMargin: '280px 0px',
        threshold: 0.01
      }
    );
    return videoCardObserver;
  }

  function releaseVideoThumbSlot(key) {
    if (videoThumbTimers.has(key)) {
      clearTimeout(videoThumbTimers.get(key));
      videoThumbTimers.delete(key);
    }
    videoThumbInFlight.delete(key);
    videoThumbQueue.delete(key);
    drainVideoThumbQueue();
  }

  function enqueueVideoThumbLoad(cardEl, item, highPriority = false) {
    if (!cardEl || !item || !isDirectPreviewableVideo(item)) return;
    const key = item.key;
    if (videoThumbInFlight.has(key)) return;
    if (highPriority) {
      videoThumbQueue.delete(key);
      startCardVideoMediaLoad(cardEl, item, true);
      return;
    }
    if (videoThumbInFlight.size < VIDEO_THUMB_MAX_CONCURRENT) {
      startCardVideoMediaLoad(cardEl, item, false);
    } else if (!videoThumbQueue.has(key)) {
      videoThumbQueue.set(key, { cardEl, item });
    }
  }

  function drainVideoThumbQueue() {
    while (videoThumbInFlight.size < VIDEO_THUMB_MAX_CONCURRENT && videoThumbQueue.size > 0) {
      const nextEntry = videoThumbQueue.entries().next().value;
      if (!nextEntry) break;
      const [key, payload] = nextEntry;
      videoThumbQueue.delete(key);
      if (!payload || !payload.cardEl || !payload.cardEl.isConnected) continue;
      startCardVideoMediaLoad(payload.cardEl, payload.item, false);
    }
  }

  function updateCardMetaFromVideo(cardEl, item, video) {
    if (!cardEl || !item || !video) return;
    const vw = Number(video.videoWidth || 0);
    const vh = Number(video.videoHeight || 0);
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration) : 0;
    if (vw > 0 && vh > 0) {
      item.width = Math.max(Number(item.width || 0), vw);
      item.height = Math.max(Number(item.height || 0), vh);
    }
    if (dur > 0) {
      item.duration = Math.max(Number(item.duration || 0), dur);
    }
    const prev = videoMetaCache.get(item.key) || { posterUrl: '', width: 0, height: 0, duration: 0, failed: false };
    setLruCache(videoMetaCache, item.key, {
      ...prev,
      width: Math.max(prev.width || 0, vw),
      height: Math.max(prev.height || 0, vh),
      duration: Math.max(prev.duration || 0, dur),
      failed: false
    });
    const metaText = buildMetaSummary(item);
    const pill = cardEl.querySelector('.meta-pill');
    if (pill && metaText) {
      pill.textContent = metaText;
    } else if (!pill && metaText) {
      const thumb = cardEl.querySelector('.card-thumb');
      if (thumb) {
        const span = document.createElement('span');
        span.className = 'meta-pill';
        span.textContent = metaText;
        thumb.appendChild(span);
      }
    }
    const rowMeta = cardEl.querySelector('.row-meta-summary');
    if (rowMeta && metaText) {
      rowMeta.textContent = metaText;
    }
  }

  function tryCacheVideoPosterFromElement(item, video, forceUpdate = false) {
    if (!item || !video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return '';
    const existing = videoMetaCache.get(item.key);
    if (!forceUpdate && existing && existing.posterUrl) return existing.posterUrl;
    try {
      const maxW = 360;
      const scale = Math.min(1, maxW / Math.max(video.videoWidth, 1));
      const w = Math.max(1, Math.round(video.videoWidth * scale));
      const h = Math.max(1, Math.round(video.videoHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return '';
      ctx.drawImage(video, 0, 0, w, h);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
      if (!dataUrl || dataUrl.length < 240) return '';
      const prev = videoMetaCache.get(item.key) || { posterUrl: '', width: 0, height: 0, duration: 0, failed: false };
      setLruCache(videoMetaCache, item.key, {
        ...prev,
        posterUrl: dataUrl,
        width: Math.max(prev.width || 0, video.videoWidth),
        height: Math.max(prev.height || 0, video.videoHeight),
        duration: Math.max(prev.duration || 0, Number.isFinite(video.duration) ? Math.round(video.duration) : 0),
        failed: false
      });
      return dataUrl;
    } catch {
      // Cross-origin video taints canvas; the live <video> element still displays the decoded first frame cleanly
      return '';
    }
  }

  function touchLiveVideoPlayer(key, cardEl, videoEl) {
    if (!key || !videoEl) return;
    if (liveVideoPlayerPool.has(key)) liveVideoPlayerPool.delete(key);
    liveVideoPlayerPool.set(key, { cardEl, videoEl });

    if (liveVideoPlayerPool.size <= MAX_LIVE_VIDEO_PLAYERS) return;
    for (const [oldKey, rec] of liveVideoPlayerPool.entries()) {
      if (liveVideoPlayerPool.size <= MAX_LIVE_VIDEO_PLAYERS) break;
      if (oldKey === key || oldKey === hoveredCardKey) continue;
      if (activePlayingState && activePlayingState.key === oldKey) continue;
      if (videoThumbInFlight.has(oldKey)) continue;

      // Preserve cached static cover <img> before recycling the live <video> decoder slot
      const cached = videoMetaCache.get(oldKey);
      if (rec.cardEl && rec.cardEl.isConnected && cached && cached.posterUrl) {
        const thumb = rec.cardEl.querySelector('.card-thumb, .row-thumb');
        if (thumb && !thumb.querySelector('img.thumb-poster-img')) {
          const img = document.createElement('img');
          img.className = 'thumb-poster-img';
          img.loading = 'lazy';
          img.alt = '';
          img.src = cached.posterUrl;
          thumb.insertBefore(img, thumb.firstChild);
          rec.cardEl.classList.add('has-poster-img');
        }
      }
      if (rec.videoEl) {
        try {
          rec.videoEl.pause();
          rec.videoEl.removeAttribute('src');
          rec.videoEl.load();
          rec.videoEl.remove();
        } catch {}
      }
      if (rec.cardEl) {
        rec.cardEl.classList.remove('has-video-frame', 'is-hover-playing', 'is-hover-loading');
      }
      liveVideoPlayerPool.delete(oldKey);
    }
  }

  function ensureCardPreviewVideoEl(cardEl, item) {
    const thumb = cardEl.querySelector('.card-thumb, .row-thumb');
    if (!thumb) return null;
    let video = thumb.querySelector('video.card-preview-video');
    if (video) {
      touchLiveVideoPlayer(item.key, cardEl, video);
      return video;
    }

    video = document.createElement('video');
    video.className = 'card-preview-video';
    video.muted = true;
    video.defaultMuted = true;
    video.playsInline = true;
    video.loop = true;
    video.preload = 'none';
    video.disablePictureInPicture = true;

    const markFrameReady = (forcePosterRefresh = false) => {
      if (!cardEl.isConnected) {
        releaseVideoThumbSlot(item.key);
        return;
      }
      if (video.readyState >= 2 && video.videoWidth > 0) {
        cardEl.classList.add('has-video-frame');
        thumb.classList.remove('is-loading-cover');
        updateCardMetaFromVideo(cardEl, item, video);
        tryCacheVideoPosterFromElement(item, video, forcePosterRefresh);
        releaseVideoThumbSlot(item.key);
        if (hoveredCardKey === item.key && settings && settings.hoverAutoplayVideo !== false) {
          playCardVideoNow(cardEl, item, video);
        }
      }
    };

    video.addEventListener('loadedmetadata', () => {
      updateCardMetaFromVideo(cardEl, item, video);
      // Seek slightly past 0s to skip black intro frames when extracting static cover
      const isActivelyHovering = hoveredCardKey === item.key && settings && settings.hoverAutoplayVideo !== false;
      if (!isActivelyHovering && !video.dataset.seekedCover) {
        video.dataset.seekedCover = '1';
        if (Number.isFinite(video.duration) && video.duration > 0.35 && video.currentTime < 0.05) {
          try {
            video.currentTime = Math.min(0.18, video.duration * 0.04);
          } catch {
            // Ignore seek failure
          }
        }
      }
      if (video.readyState >= 2) markFrameReady(false);
    });

    video.addEventListener('loadeddata', () => markFrameReady(false));
    video.addEventListener('seeked', () => markFrameReady(true));

    video.addEventListener('canplay', () => {
      markFrameReady(false);
      if (hoveredCardKey === item.key && settings && settings.hoverAutoplayVideo !== false && video.paused) {
        playCardVideoNow(cardEl, item, video);
      }
    });

    video.addEventListener('playing', () => {
      cardEl.classList.add('has-video-frame', 'is-hover-playing');
      cardEl.classList.remove('is-hover-loading');
      thumb.classList.remove('is-loading-cover');
      releaseVideoThumbSlot(item.key);
    });

    video.addEventListener('timeupdate', () => {
      if (!activePlayingState || activePlayingState.key !== item.key) return;
      const fill = cardEl.querySelector('.thumb-progress-fill');
      if (fill && Number.isFinite(video.duration) && video.duration > 0) {
        const pct = Math.min(100, Math.max(0, (video.currentTime / video.duration) * 100));
        fill.style.width = `${pct.toFixed(1)}%`;
      }
    });

    video.addEventListener('error', () => {
      thumb.classList.remove('is-loading-cover');
      cardEl.classList.remove('is-hover-loading', 'is-hover-playing');
      const prev = videoMetaCache.get(item.key) || { posterUrl: '', width: 0, height: 0, duration: 0, failed: false };
      setLruCache(videoMetaCache, item.key, { ...prev, failed: true });
      releaseVideoThumbSlot(item.key);
    });

    thumb.appendChild(video);
    touchLiveVideoPlayer(item.key, cardEl, video);
    return video;
  }

  function startCardVideoMediaLoad(cardEl, item, isHoverTrigger = false) {
    if (!cardEl || !cardEl.isConnected || !item || !isDirectPreviewableVideo(item)) return;
    const video = ensureCardPreviewVideoEl(cardEl, item);
    if (!video) return;
    const thumb = cardEl.querySelector('.card-thumb, .row-thumb');

    if (!isHoverTrigger) {
      videoThumbInFlight.add(item.key);
      if (thumb && !cardEl.classList.contains('has-poster-img') && !cardEl.classList.contains('has-video-frame')) {
        thumb.classList.add('is-loading-cover');
      }
      const timeoutId = setTimeout(() => {
        if (thumb) thumb.classList.remove('is-loading-cover');
        releaseVideoThumbSlot(item.key);
      }, 8000);
      videoThumbTimers.set(item.key, timeoutId);
    }

    video.preload = isHoverTrigger ? 'auto' : 'metadata';
    if (!video.getAttribute('src')) {
      video.src = item.url;
      try {
        video.load();
      } catch {
        // Ignore load errors
      }
    } else if (isHoverTrigger && video.readyState < 2) {
      try {
        video.load();
      } catch {
        // Ignore
      }
    }
  }

  function stopActiveHoverPreview(exceptKey = '') {
    if (!activePlayingState) return;
    if (exceptKey && activePlayingState.key === exceptKey) return;
    const { cardEl, videoEl } = activePlayingState;
    activePlayingState = null;
    if (videoEl) {
      try {
        videoEl.pause();
      } catch {}
      videoEl.muted = true;
    }
    if (cardEl) {
      cardEl.classList.remove('is-hover-playing', 'is-hover-loading');
      const muteBtn = cardEl.querySelector('.thumb-mute-btn');
      if (muteBtn) muteBtn.textContent = '🔇';
      const fill = cardEl.querySelector('.thumb-progress-fill');
      if (fill) fill.style.width = '0%';
    }
  }

  function stopAllHoverVideoPreview() {
    clearTimeout(hoverPlayTimer);
    hoverPlayTimer = null;
    hoveredCardKey = '';
    stopActiveHoverPreview('');
  }

  function playCardVideoNow(cardEl, item, video) {
    if (!cardEl || !cardEl.isConnected || !video) return;
    stopActiveHoverPreview(item.key);
    activePlayingState = { key: item.key, cardEl, videoEl: video };
    video.preload = 'auto';
    if (Number.isFinite(video.duration) && video.duration > 0.5 && video.currentTime >= video.duration - 0.15) {
      try {
        video.currentTime = 0;
      } catch {}
    }
    const p = video.play();
    if (p && typeof p.then === 'function') {
      p.then(() => {
        if (hoveredCardKey !== item.key) {
          video.pause();
          return;
        }
        cardEl.classList.add('has-video-frame', 'is-hover-playing');
        cardEl.classList.remove('is-hover-loading');
      }).catch(() => {
        cardEl.classList.remove('is-hover-loading');
      });
    }
  }

  function handleVideoThumbEnter(cardEl, item) {
    if (!settings || settings.hoverAutoplayVideo === false) return;
    if (!item || !isDirectPreviewableVideo(item)) return;
    hoveredCardKey = item.key;
    clearTimeout(hoverPlayTimer);

    const existingVideo = cardEl.querySelector('video.card-preview-video');
    // Zero-latency instant start if first frame is already decoded in memory!
    if (existingVideo && existingVideo.getAttribute('src') && existingVideo.readyState >= 2) {
      playCardVideoNow(cardEl, item, existingVideo);
      return;
    }

    // Tiny 35ms debounce only for cold videos so fast cursor sweeps don't spam streams
    hoverPlayTimer = setTimeout(() => {
      hoverPlayTimer = null;
      if (hoveredCardKey !== item.key || !cardEl.isConnected) return;
      stopActiveHoverPreview(item.key);
      cardEl.classList.add('is-hover-loading');
      const video = ensureCardPreviewVideoEl(cardEl, item);
      if (!video) return;
      startCardVideoMediaLoad(cardEl, item, true);
      playCardVideoNow(cardEl, item, video);
    }, HOVER_AUTOPLAY_COLD_DELAY_MS);
  }

  function handleVideoThumbLeave(cardEl, key) {
    if (hoveredCardKey === key) {
      hoveredCardKey = '';
      clearTimeout(hoverPlayTimer);
      hoverPlayTimer = null;
    }
    cardEl.classList.remove('is-hover-loading');
    if (activePlayingState && activePlayingState.key === key) {
      stopActiveHoverPreview('');
    }
  }

  function enqueueImageAntiHotlinkFallback(imgEl, item) {
    if (!imgEl || !item || !item.url || !/^https?:/i.test(item.url)) return false;
    const cached = imageFallbackCache.get(item.key);
    if (cached) {
      imgEl.src = cached;
      return true;
    }
    if (imgEl.dataset.fallbackRetried === '1') return false;
    imgEl.dataset.fallbackRetried = '1';
    if (imageFallbackInFlight.has(item.key)) return true;
    imageFallbackInFlight.add(item.key);
    imageFallbackQueue.push({ imgEl, item, referer: activeTab && activeTab.url ? activeTab.url : '' });
    drainImageFallbackQueue();
    return true;
  }

  function drainImageFallbackQueue() {
    while (imageFallbackActiveCount < IMAGE_FALLBACK_MAX_CONCURRENT && imageFallbackQueue.length > 0) {
      const task = imageFallbackQueue.shift();
      if (!task) break;
      imageFallbackActiveCount++;
      chrome.runtime
        .sendMessage({
          type: 'FETCH_AS_DATA_URL',
          url: task.item.url,
          referer: task.referer
        })
        .then((resp) => {
          if (resp && resp.ok && resp.dataUrl) {
            setLruCache(imageFallbackCache, task.item.key, resp.dataUrl);
            if (task.imgEl && task.imgEl.isConnected) {
              task.imgEl.src = resp.dataUrl;
              return;
            }
          }
          replaceImgWithPlaceholder(task.imgEl);
        })
        .catch(() => {
          replaceImgWithPlaceholder(task.imgEl);
        })
        .finally(() => {
          imageFallbackInFlight.delete(task.item.key);
          imageFallbackActiveCount--;
          drainImageFallbackQueue();
        });
    }
  }

  function replaceImgWithPlaceholder(imgEl) {
    if (!imgEl || !imgEl.isConnected) return;
    const fmt = imgEl.getAttribute('data-fallback-fmt') || 'MEDIA';
    const cardEl = imgEl.closest('.media-card, .media-row');
    if (cardEl) cardEl.classList.remove('has-poster-img');
    const isRow = Boolean(imgEl.closest('.row-thumb'));
    const box = document.createElement(isRow ? 'span' : 'div');
    if (isRow) {
      box.className = 'inline-badge thumb-placeholder-mini';
      box.textContent = fmt;
    } else {
      box.className = 'thumb-placeholder';
      box.innerHTML = `<div class="big-fmt">${escapeHtml(fmt)}</div><div class="sub-hint">需下载查看</div>`;
    }
    imgEl.replaceWith(box);
  }

  function bindImageFallbackOnEl(imgEl, item) {
    if (!imgEl || imgEl.dataset.fallbackBound === '1') return;
    imgEl.dataset.fallbackBound = '1';
    imgEl.addEventListener('error', () => {
      if (item && item.category === 'image' && enqueueImageAntiHotlinkFallback(imgEl, item)) {
        return;
      }
      replaceImgWithPlaceholder(imgEl);
    });
  }

  function cleanupRemovedCard(node) {
    if (!node) return;
    const key = node.dataset && node.dataset.key;
    if (videoCardObserver) {
      try {
        videoCardObserver.unobserve(node);
      } catch {}
    }
    if (key) {
      videoThumbQueue.delete(key);
      liveVideoPlayerPool.delete(key);
      if (activePlayingState && activePlayingState.key === key) {
        stopActiveHoverPreview('');
      }
    }
    const video = node.querySelector && node.querySelector('video.card-preview-video');
    if (video) {
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch {}
    }
  }

  function clearMediaContainerSafely() {
    stopAllHoverVideoPreview();
    videoThumbQueue.clear();
    for (const timer of videoThumbTimers.values()) clearTimeout(timer);
    videoThumbTimers.clear();
    videoThumbInFlight.clear();
    mediaContainer.querySelectorAll('.media-card, .media-row').forEach(cleanupRemovedCard);
    mediaContainer.innerHTML = '';
  }

  function syncHoverDownloadUi() {
    const globalEnabled = Boolean(settings && settings.showHoverDownload);
    const siteBlocked = Boolean(activeHost && settings && settings.hoverDisabledHosts && settings.hoverDisabledHosts[activeHost]);
    const effectiveOn = globalEnabled && !siteBlocked;
    if (chipHoverDownload) {
      chipHoverDownload.classList.toggle('on', effectiveOn);
      chipHoverDownload.textContent = siteBlocked ? '悬停(本站屏蔽)' : '悬停下载';
      chipHoverDownload.title = siteBlocked
        ? `当前站点 (${activeHost}) 已屏蔽悬停下载条，点击立即恢复`
        : effectiveOn
        ? '网页图片/视频悬停快捷下载框：已开启（点击关闭）'
        : '网页图片/视频悬停快捷下载框：已关闭（点击开启）';
    }
    if (chipDedupe) {
      const dedupeOn = !settings || settings.dedupeSimilarImages !== false;
      chipDedupe.classList.toggle('on', dedupeOn);
    }
    const optHover = $('optHoverDownload');
    if (optHover) optHover.checked = globalEnabled;
  }

  function markItemDownloaded(key) {
    if (!key) return;
    downloadedKeys.add(key);
    const nodes = mediaContainer.querySelectorAll(`[data-key]`);
    for (const n of nodes) {
      if (n.dataset.key !== key) continue;
      const dlBtn = n.querySelector('[data-action="download"]');
      if (dlBtn) {
        dlBtn.classList.add('is-downloaded');
        dlBtn.textContent = '✓ 已下载';
      }
    }
  }

  function renderMedia() {
    updateCounters();
    renderBatchDock();
    syncHoverDownloadUi();
    if (btnSettings) btnSettings.classList.toggle('active', currentTab === 'settings');

    if (currentTab === 'settings') {
      stopAllHoverVideoPreview();
      mediaToolbar.style.display = 'none';
      mediaContainer.style.display = 'none';
      devtoolsView.style.display = 'none';
      settingsView.style.display = 'flex';
      renderSettingsView();
      return;
    }

    if (currentTab === 'devtools') {
      stopAllHoverVideoPreview();
      mediaToolbar.style.display = 'none';
      mediaContainer.style.display = 'none';
      settingsView.style.display = 'none';
      devtoolsView.style.display = 'flex';
      applyToolboxFilter();
      renderAudioHubControls();
      renderUaControls();
      renderCleanLinkControls();
      renderEditorControls();
      renderCookieList();
      return;
    }

    mediaToolbar.style.display = 'flex';
    mediaContainer.style.display = 'block';
    devtoolsView.style.display = 'none';
    settingsView.style.display = 'none';

    if (activeTab && isRestrictedUrl(activeTab.url)) {
      clearMediaContainerSafely();
      mediaContainer.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">🔒</div>
          <div class="empty-title">当前为浏览器受保护页面</div>
          <div class="empty-desc">切换到任意普通网页（或打开我们附带的本地测试页），轻羽嗅探会自动识别其中的视频、图片与奇葩格式。</div>
        </div>
      `;
      return;
    }

    const items = getFilteredItems();
    currentRenderedItems = items;
    if (!items.length) {
      clearMediaContainerSafely();
      mediaContainer.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="11" cy="11" r="8"></circle>
              <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
            </svg>
          </div>
          <div class="empty-title">暂未匹配到媒体资源</div>
          <div class="empty-desc">播放页面视频、向下滚动加载更多内容，或点击右上角刷新按钮深度扫描（若被小图过滤可取消“隐藏小图标”）。</div>
        </div>
      `;
      return;
    }

    const viewMode = (settings && settings.viewMode) || 'grid';
    if (viewMode === 'list') {
      renderListView(items);
    } else {
      renderGridView(items);
    }
  }

  function buildMetaSummary(item) {
    const cached = videoMetaCache.get(item.key);
    const width = Math.max(Number(item.width || 0), Number((cached && cached.width) || 0));
    const height = Math.max(Number(item.height || 0), Number((cached && cached.height) || 0));
    const duration = Math.max(Number(item.duration || 0), Number((cached && cached.duration) || 0));
    const parts = [];
    const hasMeaningfulDims =
      width > 0 &&
      height > 0 &&
      !(item.category === 'stream' && width <= 16 && height <= 16);
    if (hasMeaningfulDims) parts.push(`${width}×${height}`);
    if (duration > 0) parts.push(formatDuration(duration));
    if (item.size > 0) parts.push(formatBytes(item.size));
    return parts.join(' · ');
  }

  function resolvePreviewSrcForItem(item) {
    if (!item) return '';
    if (item.previewDataUrl) return item.previewDataUrl;
    if (item.poster) return item.poster;
    const cachedVid = videoMetaCache.get(item.key);
    if (cachedVid && cachedVid.posterUrl) return cachedVid.posterUrl;
    const cachedImg = imageFallbackCache.get(item.key);
    if (cachedImg) return cachedImg;
    if (canRenderPreviewImg(item)) return item.url;
    return '';
  }

  function createGridCardElement(item) {
    const selected = selectedKeys.has(item.key);
    const isDownloaded = downloadedKeys.has(item.key);
    const isActivePlaying = Boolean(activePlayingVideoKey && item.key === activePlayingVideoKey);
    const name = getDisplayName(item);
    const meta = buildMetaSummary(item);
    const isStream = isM3u8StreamItem(item);
    const isDashMpd = isDashMpdItem(item);
    const dashPair = dashPairByVideoKey.get(item.key) || null;
    const isDashMergeable = Boolean(isDashMpd || dashPair);
    const relatedForBlob = isMediaSourceBlobCandidate(item) ? resolveRelatedStreamForBlob(item, allItems) : null;
    const isBlobLinkedM3u8 = Boolean(relatedForBlob && relatedForBlob.kind === 'm3u8');
    const isImg = item.category === 'image';
    const isAudio = item.category === 'audio';
    const isAsset3d = item.category === 'asset3d';
    const canVideoPreview = isDirectPreviewableVideo(item);
    const previewSrc = resolvePreviewSrcForItem(item);

    let thumbInner = '';
    if (previewSrc) {
      thumbInner = `<img class="thumb-poster-img" src="${escapeHtml(previewSrc)}" loading="lazy" alt="" data-fallback-fmt="${escapeHtml(item.format)}" />`;
    } else {
      const placeholderSub = isAsset3d
        ? item.assetKind === 'animation'
          ? '动效资产 · 点击播放'
          : '3D 模型 · 点击旋转预览'
        : isAudio
        ? '音频轨 · 点击试听下载'
        : isDashMergeable
        ? 'DASH 音画分离 · 点击合并'
        : item.category === 'stream'
        ? '流媒体清单'
        : isBlobLinkedM3u8
        ? '视频流 · 已关联 M3U8'
        : canVideoPreview
        ? '加载封面中 · 悬停秒播'
        : item.category === 'video'
        ? '视频流'
        : '特殊格式原件';
      thumbInner = `
        <div class="thumb-placeholder">
          <div class="big-fmt">${isAudio ? '♪ ' : ''}${escapeHtml(item.format)}</div>
          <div class="sub-hint">${placeholderSub}</div>
        </div>
      `;
    }

    const playOverlay =
      item.category === 'video' || item.category === 'stream'
        ? '<div class="play-overlay">▶</div>'
        : isAudio
        ? '<div class="play-overlay">♪</div>'
        : isAsset3d
        ? `<div class="play-overlay play-overlay-3d">${item.assetKind === 'animation' ? '▶' : '3D'}</div>`
        : '';

    const videoHoverControls = canVideoPreview
      ? `<button class="thumb-mute-btn" type="button" data-action="toggle-mute" title="开启或静音悬停预览声音">🔇</button>
         <span class="thumb-loading-badge">加载中</span>
         <div class="thumb-scrub-tip">0:00</div>
         <div class="thumb-progress"><div class="thumb-progress-fill"></div></div>`
      : '';

    const livePill = isActivePlaying
      ? '<span class="thumb-live-pill">当前正在看</span>'
      : item.isPlaying
      ? '<span class="thumb-live-pill">正在播放</span>'
      : '';

    const variantPill =
      !canVideoPreview && (item.variantCount > 1 || item.originalUrl)
        ? `<span class="thumb-variant-pill">${item.variantCount > 1 ? `含${item.variantCount}档` : 'HD原图'}</span>`
        : '';

    const typeLabel = isAsset3d
      ? item.assetKind === 'animation'
        ? '前端动效'
        : '3D 模型'
      : isAudio
      ? '音频'
      : isDashMergeable
      ? 'DASH 双轨'
      : isBlobLinkedM3u8
      ? '关联流'
      : item.exotic
      ? '特殊格式'
      : item.category === 'video'
      ? '视频'
      : '图片';

    const subSourceText = isBlobLinkedM3u8
      ? 'MediaSource · 关联 M3U8'
      : isDashMergeable
      ? '已配对独立音频轨'
      : item.mime || item.source || 'detected';

    const dlBtnLabel = isDownloaded ? '✓ 已下载' : item.originalUrl ? '下原图' : '下载';

    const tpl = document.createElement('template');
    tpl.innerHTML = `
      <article class="media-card ${selected ? 'selected' : ''} ${isActivePlaying ? 'is-active-playing' : ''} ${previewSrc ? 'has-poster-img' : ''}" data-key="${escapeHtml(item.key)}" data-video-preview="${canVideoPreview ? '1' : '0'}" data-blob-m3u8="${isBlobLinkedM3u8 ? '1' : '0'}" data-dash-merge="${isDashMergeable ? '1' : '0'}">
        <div class="card-thumb" data-action="preview">
          <button class="card-check" type="button" data-action="select" title="选择">${selected ? '✓' : ''}</button>
          ${livePill}
          ${variantPill}
          ${thumbInner}
          ${playOverlay}
          ${videoHoverControls}
          <span class="fmt-badge ${getBadgeClass(item)}">${escapeHtml(item.format)}</span>
          ${meta ? `<span class="meta-pill">${escapeHtml(meta)}</span>` : ''}
        </div>
        <div class="card-body">
          <div class="card-name" title="${escapeHtml(name)}">${escapeHtml(name)}</div>
          <div class="card-sub">
            <span>${escapeHtml(subSourceText)}</span>
            <span>${typeLabel}</span>
          </div>
          <div class="card-actions">
            ${
              isStream
                ? `<button class="btn btn-stream btn-grow" data-action="m3u8" type="button">解析合并</button>`
                : isDashMergeable
                ? `<button class="btn btn-stream btn-grow" data-action="dash-merge" type="button" title="查看并下载/合并 DASH 音视频双轨">音画合并</button>`
                : isBlobLinkedM3u8
                ? `<button class="btn btn-stream btn-grow" data-action="blob-stream" type="button" title="已自动关联本页 M3U8 流，点击合并下载">合并下载</button>`
                : `<button class="btn btn-primary btn-grow ${isDownloaded ? 'is-downloaded' : ''}" data-action="download" type="button">${dlBtnLabel}</button>`
            }
            ${
              isImg
                ? `<button class="btn" data-action="to-png" type="button" title="将此图无损转为通用 PNG 保存">转PNG</button>`
                : isAsset3d
                ? `<button class="btn" data-action="preview" type="button" title="打开交互式 3D / 动效灯箱预览">预览</button>`
                : ''
            }
            <button class="btn btn-icon-sm" data-action="locate" type="button" title="在网页中闪烁高亮定位此元素">◎</button>
            <button class="btn btn-icon-sm" data-action="copy" type="button" title="复制链接">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
                <rect x="9" y="9" width="13" height="13" rx="2"></rect>
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
              </svg>
            </button>
          </div>
        </div>
      </article>
    `.trim();

    const cardEl = tpl.content.firstElementChild;
    const imgEl = cardEl.querySelector('img[data-fallback-fmt]');
    if (imgEl) bindImageFallbackOnEl(imgEl, item);

    if (canVideoPreview) {
      const thumbEl = cardEl.querySelector('.card-thumb');
      if (thumbEl) {
        thumbEl.addEventListener('mouseenter', () => {
          const liveItem = getCardItemByKey(item.key) || item;
          handleVideoThumbEnter(cardEl, liveItem);
        });
        thumbEl.addEventListener('mousemove', (ev) => {
          if (!activePlayingState || activePlayingState.key !== item.key) {
            cardEl.classList.remove('is-scrubbing');
            return;
          }
          const video = activePlayingState.videoEl;
          if (!video || !Number.isFinite(video.duration) || video.duration <= 0.5) return;
          const rect = thumbEl.getBoundingClientRect();
          const distFromBottom = rect.bottom - ev.clientY;
          // Bottom 26px strip acts as instant scrub bar (slide horizontally to skim full video!)
          if (distFromBottom >= 0 && distFromBottom <= 26) {
            const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(rect.width, 1)));
            const targetSec = ratio * video.duration;
            cardEl.classList.add('is-scrubbing');
            try {
              if (Math.abs(video.currentTime - targetSec) > 0.12) {
                video.currentTime = targetSec;
              }
            } catch {}
            const fill = cardEl.querySelector('.thumb-progress-fill');
            if (fill) fill.style.width = `${(ratio * 100).toFixed(1)}%`;
            const tip = cardEl.querySelector('.thumb-scrub-tip');
            if (tip) {
              tip.textContent = `${formatDuration(targetSec) || '0:00'} / ${formatDuration(video.duration)}`;
              const clampedPct = Math.max(16, Math.min(84, ratio * 100));
              tip.style.left = `${clampedPct.toFixed(1)}%`;
            }
          } else if (cardEl.classList.contains('is-scrubbing')) {
            cardEl.classList.remove('is-scrubbing');
          }
        });
        thumbEl.addEventListener('mouseleave', () => {
          cardEl.classList.remove('is-scrubbing');
          handleVideoThumbLeave(cardEl, item.key);
        });
      }
      const obs = ensureVideoObserver();
      if (obs && !previewSrc) {
        obs.observe(cardEl);
      } else if (!obs && !previewSrc) {
        enqueueVideoThumbLoad(cardEl, item, false);
      }
    }
    return cardEl;
  }

  function patchExistingGridCard(cardEl, item) {
    const selected = selectedKeys.has(item.key);
    const isActivePlaying = Boolean(activePlayingVideoKey && item.key === activePlayingVideoKey);
    cardEl.classList.toggle('selected', selected);
    cardEl.classList.toggle('is-active-playing', isActivePlaying);
    const chk = cardEl.querySelector('.card-check');
    if (chk) chk.textContent = selected ? '✓' : '';

    const dlBtn = cardEl.querySelector('[data-action="download"]');
    if (dlBtn) {
      const done = downloadedKeys.has(item.key);
      dlBtn.classList.toggle('is-downloaded', done);
      dlBtn.textContent = done ? '✓ 已下载' : item.originalUrl ? '下原图' : '下载';
    }

    const name = getDisplayName(item);
    const nameEl = cardEl.querySelector('.card-name');
    if (nameEl && nameEl.textContent !== name) {
      nameEl.textContent = name;
      nameEl.title = name;
    }

    const meta = buildMetaSummary(item);
    const pill = cardEl.querySelector('.meta-pill');
    if (meta) {
      if (pill) {
        if (pill.textContent !== meta) pill.textContent = meta;
      } else {
        const thumb = cardEl.querySelector('.card-thumb');
        if (thumb) {
          const span = document.createElement('span');
          span.className = 'meta-pill';
          span.textContent = meta;
          thumb.appendChild(span);
        }
      }
    }

    // Upgrade newly arrived poster without touching any live <video>
    if (!cardEl.classList.contains('has-poster-img') && !cardEl.classList.contains('has-video-frame')) {
      const previewSrc = resolvePreviewSrcForItem(item);
      if (previewSrc) {
        const thumb = cardEl.querySelector('.card-thumb');
        const placeholder = thumb && thumb.querySelector('.thumb-placeholder');
        if (thumb && placeholder) {
          const img = document.createElement('img');
          img.className = 'thumb-poster-img';
          img.loading = 'lazy';
          img.alt = '';
          img.setAttribute('data-fallback-fmt', item.format || 'MEDIA');
          img.src = previewSrc;
          bindImageFallbackOnEl(img, item);
          placeholder.replaceWith(img);
          cardEl.classList.add('has-poster-img');
          thumb.classList.remove('is-loading-cover');
        }
      }
    }

    const showLiveText = isActivePlaying ? '当前正在看' : item.isPlaying ? '正在播放' : '';
    const existingLive = cardEl.querySelector('.thumb-live-pill');
    if (showLiveText) {
      if (existingLive) {
        if (existingLive.textContent !== showLiveText) existingLive.textContent = showLiveText;
      } else {
        const thumb = cardEl.querySelector('.card-thumb');
        if (thumb) {
          const lp = document.createElement('span');
          lp.className = 'thumb-live-pill';
          lp.textContent = showLiveText;
          thumb.appendChild(lp);
        }
      }
    } else if (existingLive) {
      existingLive.remove();
    }
  }

  function createListRowElement(item) {
    const selected = selectedKeys.has(item.key);
    const isDownloaded = downloadedKeys.has(item.key);
    const name = getDisplayName(item);
    const meta = buildMetaSummary(item);
    const isStream = isM3u8StreamItem(item);
    const isDashMergeable = Boolean(isDashMpdItem(item) || dashPairByVideoKey.has(item.key));
    const relatedForBlob = isMediaSourceBlobCandidate(item) ? resolveRelatedStreamForBlob(item, allItems) : null;
    const isBlobLinkedM3u8 = Boolean(relatedForBlob && relatedForBlob.kind === 'm3u8');
    const isImg = item.category === 'image';
    const isAsset3d = item.category === 'asset3d';
    const canVideoPreview = isDirectPreviewableVideo(item);
    const inlineCls = getInlineBadgeClass(item);
    const previewSrc = resolvePreviewSrcForItem(item);

    const tpl = document.createElement('template');
    tpl.innerHTML = `
      <div class="media-row ${selected ? 'selected' : ''} ${previewSrc ? 'has-poster-img' : ''}" data-key="${escapeHtml(item.key)}" data-video-preview="${canVideoPreview ? '1' : '0'}" data-blob-m3u8="${isBlobLinkedM3u8 ? '1' : '0'}" data-dash-merge="${isDashMergeable ? '1' : '0'}">
        <input type="checkbox" data-action="select" ${selected ? 'checked' : ''} />
        <div class="row-thumb" data-action="preview">
          ${
            previewSrc
              ? `<img class="thumb-poster-img" src="${escapeHtml(previewSrc)}" loading="lazy" alt="" data-fallback-fmt="${escapeHtml(item.format)}" />`
              : `<span class="inline-badge thumb-placeholder-mini ${inlineCls}">${escapeHtml(item.format)}</span>`
          }
          ${canVideoPreview ? '<div class="thumb-progress"><div class="thumb-progress-fill"></div></div>' : ''}
        </div>
        <div class="row-info" data-action="preview" style="cursor:pointer;">
          <div class="row-title" title="${escapeHtml(name)}">${escapeHtml(name)}</div>
          <div class="row-meta">
            <span class="inline-badge ${inlineCls}">${escapeHtml(item.format)}</span>
            <span class="row-meta-summary">${escapeHtml(meta)}</span>
            <span>${escapeHtml(isBlobLinkedM3u8 ? '关联 M3U8' : isDashMergeable ? 'DASH 双轨' : item.source || '')}</span>
          </div>
        </div>
        <div class="card-actions">
          ${
            isStream
              ? `<button class="btn btn-stream" data-action="m3u8" type="button">合并</button>`
              : isDashMergeable
              ? `<button class="btn btn-stream" data-action="dash-merge" type="button">合并</button>`
              : isBlobLinkedM3u8
              ? `<button class="btn btn-stream" data-action="blob-stream" type="button" title="已自动关联本页 M3U8 流">合并</button>`
              : `<button class="btn btn-primary ${isDownloaded ? 'is-downloaded' : ''}" data-action="download" type="button">${isDownloaded ? '✓ 已下载' : '下载'}</button>`
          }
          ${isImg ? `<button class="btn" data-action="to-png" type="button">PNG</button>` : isAsset3d ? `<button class="btn" data-action="preview" type="button">预览</button>` : ''}
          <button class="btn btn-icon-sm" data-action="locate" type="button" title="在网页中定位">◎</button>
          <button class="btn btn-icon-sm" data-action="copy" type="button" title="复制链接">⧉</button>
        </div>
      </div>
    `.trim();

    const rowEl = tpl.content.firstElementChild;
    const imgEl = rowEl.querySelector('img[data-fallback-fmt]');
    if (imgEl) bindImageFallbackOnEl(imgEl, item);

    if (canVideoPreview) {
      const thumbEl = rowEl.querySelector('.row-thumb');
      if (thumbEl) {
        thumbEl.addEventListener('mouseenter', () => {
          const liveItem = getCardItemByKey(item.key) || item;
          handleVideoThumbEnter(rowEl, liveItem);
        });
        thumbEl.addEventListener('mouseleave', () => {
          handleVideoThumbLeave(rowEl, item.key);
        });
      }
      const obs = ensureVideoObserver();
      if (obs && !previewSrc) {
        obs.observe(rowEl);
      } else if (!obs && !previewSrc) {
        enqueueVideoThumbLoad(rowEl, item, false);
      }
    }
    return rowEl;
  }

  function patchExistingListRow(rowEl, item) {
    const selected = selectedKeys.has(item.key);
    rowEl.classList.toggle('selected', selected);
    const chk = rowEl.querySelector('input[type="checkbox"][data-action="select"]');
    if (chk) chk.checked = selected;
    const titleEl = rowEl.querySelector('.row-title');
    const name = getDisplayName(item);
    if (titleEl && titleEl.textContent !== name) {
      titleEl.textContent = name;
      titleEl.title = name;
    }
    const metaEl = rowEl.querySelector('.row-meta-summary');
    const meta = buildMetaSummary(item);
    if (metaEl && metaEl.textContent !== meta) {
      metaEl.textContent = meta;
    }
  }

  /**
   * Keyed DOM reconciliation: reuses existing card/row elements so images,
   * decoded video covers, and active hover previews never flicker or restart
   * when background MEDIA_UPDATED events arrive.
   */
  function reconcileMediaView(containerClass, items, createNode, patchNode) {
    let wrap = mediaContainer.firstElementChild;
    if (!wrap || !wrap.classList.contains(containerClass)) {
      clearMediaContainerSafely();
      wrap = document.createElement('div');
      wrap.className = containerClass;
      mediaContainer.appendChild(wrap);
    }

    const existingMap = new Map();
    for (const child of Array.from(wrap.children)) {
      if (child.dataset && child.dataset.key) {
        existingMap.set(child.dataset.key, child);
      }
    }

    const nextKeySet = new Set(items.map((it) => it.key));
    for (const [k, oldNode] of existingMap.entries()) {
      if (!nextKeySet.has(k)) {
        cleanupRemovedCard(oldNode);
        oldNode.remove();
        existingMap.delete(k);
      }
    }

    let cursor = wrap.firstElementChild;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      let node = existingMap.get(item.key);
      if (node) {
        // If a blob card just got linked to an M3U8 stream, recreate its action button cleanly
        const related = isMediaSourceBlobCandidate(item) ? resolveRelatedStreamForBlob(item, allItems) : null;
        const nowBlobM3u8 = related && related.kind === 'm3u8' ? '1' : '0';
        const nowDashMerge = isDashMpdItem(item) || dashPairByVideoKey.has(item.key) ? '1' : '0';
        if (node.dataset.blobM3u8 !== nowBlobM3u8 || node.dataset.dashMerge !== nowDashMerge) {
          const replacement = createNode(item);
          cleanupRemovedCard(node);
          node.replaceWith(replacement);
          node = replacement;
          existingMap.set(item.key, node);
        } else {
          patchNode(node, item);
        }
      } else {
        node = createNode(item);
      }

      if (node === cursor) {
        cursor = cursor.nextElementSibling;
      } else {
        wrap.insertBefore(node, cursor);
        // Resume playback immediately if DOM reordering paused the active hover video
        if (
          activePlayingState &&
          activePlayingState.cardEl === node &&
          activePlayingState.videoEl &&
          activePlayingState.videoEl.paused &&
          hoveredCardKey === item.key
        ) {
          activePlayingState.videoEl.play().catch(() => {});
        }
      }
    }
  }

  function renderGridView(items) {
    reconcileMediaView('media-grid', items, createGridCardElement, patchExistingGridCard);
  }

  function renderListView(items) {
    reconcileMediaView('media-list', items, createListRowElement, patchExistingListRow);
  }

  // -------------------- Actions: Download / Convert / Copy / Preview / M3U8 --------------------

  function buildCurrentTabMeta() {
    return {
      url: activeTab ? activeTab.url || '' : '',
      title: activeTab ? activeTab.title || '' : ''
    };
  }

  async function downloadItemOriginal(item, batchIndex = 1, opts = {}) {
    const isBatch = Boolean(opts && opts.batch);
    const filename = item.filenameHint || deriveFilename(item.url, item);
    const tabMeta = buildCurrentTabMeta();
    try {
      if (item.url.startsWith('virtual:') || item.url.startsWith('blob:')) {
        const preRelated = isMediaSourceBlobCandidate(item) ? resolveRelatedStreamForBlob(item, allItems) : null;
        if (item.mseCodecs && preRelated && preRelated.kind === 'm3u8') {
          if (isBatch) return { ok: false, skippedStream: true };
          openRelatedM3u8FromBlob(item, preRelated.item);
          return { ok: true, delegated: 'm3u8' };
        }
        if (!isBatch) showToast('正在提取页面内资源...');
        try {
          const dataUrl = await resolveImageDataUrl(item, activeTab ? activeTab.id : undefined, activeTab && activeTab.url);
          const resp = await chrome.runtime.sendMessage({
            type: 'DOWNLOAD_MEDIA',
            url: dataUrl,
            filename,
            item,
            tabMeta,
            batchIndex,
            tabId: activeTab ? activeTab.id : undefined
          });
          if (!resp || !resp.ok) throw new Error((resp && resp.error) || '保存失败');
          if (!isBatch) showToast(`已开始下载 ${resp.filename || filename}`);
          return { ok: true };
        } catch (blobErr) {
          const looksLikeMse =
            Boolean(blobErr && blobErr.isMediaSource) ||
            /MediaSource/i.test((blobErr && blobErr.message) || '') ||
            isMediaSourceBlobCandidate(item);
          if (looksLikeMse) {
            const related = resolveRelatedStreamForBlob(item, allItems);
            if (related && related.kind === 'm3u8') {
              if (isBatch) return { ok: false, skippedStream: true };
              openRelatedM3u8FromBlob(item, related.item);
              return { ok: true, delegated: 'm3u8' };
            }
            if (related && related.kind === 'video') {
              if (!isBatch) showToast('已自动切换为本页直链视频下载');
              return downloadItemOriginal(related.item, batchIndex, opts);
            }
            if (related && related.kind === 'mpd') {
              if (isBatch) return { ok: false, skippedStream: true };
              openLightbox(related.item);
              showToast('此视频为 DASH (MPD) 流，已定位 MPD 清单（可复制链接或用百宝箱音画录制）', 4400);
              return { ok: false, delegated: 'mpd' };
            }
            if (!isBatch) {
              showToast('此视频为 MediaSource 流容器，无法直接下载；请刷新重嗅 M3U8 或使用「百宝箱 → 音画录制」', 4400);
            }
            return { ok: false, skippedStream: true };
          }
          throw blobErr;
        }
      }

      const resp = await chrome.runtime.sendMessage({
        type: 'DOWNLOAD_MEDIA',
        url: item.originalUrl && (!settings || settings.dedupeSimilarImages !== false) && !opts.useExactUrl ? item.originalUrl : item.url,
        filename,
        item,
        tabMeta,
        batchIndex,
        tabId: activeTab ? activeTab.id : undefined
      });
      if (!resp || !resp.ok) {
        // If upgraded original URL failed (e.g. CDN signature mismatch), transparently retry captured URL
        if (item.originalUrl && !opts.useExactUrl && item.originalUrl !== item.url) {
          return downloadItemOriginal(item, batchIndex, { ...opts, useExactUrl: true });
        }
        throw new Error((resp && resp.error) || '下载失败');
      }
      markItemDownloaded(item.key);
      if (!isBatch) showToast(`已开始下载 ${resp.filename || filename}`);
      return { ok: true };
    } catch (err) {
      if (!isBatch) showToast(`下载失败：${err.message || '受限资源'}`, 4000);
      return { ok: false };
    }
  }

  async function downloadItemConverted(item, targetFmt, batchIndex = 1) {
    try {
      showToast(`正在转码为 ${targetFmt.toUpperCase()}...`);
      const res = await convertImageItem(item, targetFmt, activeTab ? activeTab.id : undefined, activeTab && activeTab.url);
      const base = (item.filenameHint || deriveFilename(item.url, item)).replace(/\.[a-z0-9]+$/i, '');
      const filename = `${base}.${res.ext}`;
      const resp = await chrome.runtime.sendMessage({
        type: 'DOWNLOAD_MEDIA',
        url: res.dataUrl,
        filename,
        item: {
          ...item,
          ext: res.ext,
          format: res.ext.toUpperCase(),
          width: res.width,
          height: res.height
        },
        tabMeta: buildCurrentTabMeta(),
        batchIndex,
        tabId: activeTab ? activeTab.id : undefined
      });
      if (!resp || !resp.ok) throw new Error((resp && resp.error) || '保存失败');
      markItemDownloaded(item.key);
      showToast(`已转为 ${targetFmt.toUpperCase()} (${res.width}×${res.height})`);
    } catch (err) {
      showToast(err.message || '格式转换失败');
    }
  }

  async function locateItemInPage(item) {
    if (!activeTab || isRestrictedUrl(activeTab.url)) {
      showToast('当前页面不支持定位');
      return;
    }
    const resp = await chrome.runtime
      .sendMessage({
        type: 'HIGHLIGHT_MEDIA_IN_PAGE',
        tabId: activeTab.id,
        url: item.url,
        poster: item.poster || '',
        category: item.category || '',
        isActiveVideo: Boolean(activePlayingVideoKey && item.key === activePlayingVideoKey)
      })
      .catch(() => null);
    if (resp && resp.ok) {
      showToast('已在网页中高亮定位该媒体');
    } else {
      showToast((resp && resp.error) || '未在当前可见网页中找到该元素');
    }
  }

  async function fetchItemBinaryForZip(item) {
    const filename = item.filenameHint || deriveFilename(item.url, item);
    if (item.url.startsWith('data:')) {
      return { name: filename, data: ZipBuilder.dataUrlToUint8Array(item.url) };
    }
    if (item.url.startsWith('virtual:') || item.url.startsWith('blob:')) {
      const dataUrl = await resolveImageDataUrl(item, activeTab ? activeTab.id : undefined, activeTab && activeTab.url);
      return { name: filename, data: ZipBuilder.dataUrlToUint8Array(dataUrl) };
    }
    const targetUrl =
      item.category === 'image' && item.originalUrl && (!settings || settings.dedupeSimilarImages !== false)
        ? item.originalUrl
        : item.url;
    let resp = await chrome.runtime.sendMessage({
      type: 'FETCH_AS_DATA_URL',
      url: targetUrl,
      referer: activeTab && activeTab.url
    });
    if ((!resp || !resp.ok || !resp.dataUrl) && targetUrl !== item.url) {
      resp = await chrome.runtime.sendMessage({
        type: 'FETCH_AS_DATA_URL',
        url: item.url,
        referer: activeTab && activeTab.url
      });
    }
    if (!resp || !resp.ok || !resp.dataUrl) {
      throw new Error((resp && resp.error) || '拉取失败');
    }
    return { name: filename, data: ZipBuilder.dataUrlToUint8Array(resp.dataUrl) };
  }

  async function batchDownloadAsZip(chosen) {
    if (!ZipBuilder || typeof ZipBuilder.createZipArchive !== 'function') {
      showToast('ZIP 打包引擎未就绪');
      return;
    }
    const candidates = chosen.filter((it) => it && !isM3u8StreamItem(it) && !isDashMpdItem(it));
    if (!candidates.length) {
      showToast('所选资源均为流媒体清单，请单独点击合并下载');
      return;
    }
    showToast(`正在抓取 ${candidates.length} 项并打包 ZIP...`, 4000);
    const entries = [];
    let failed = 0;
    const queue = candidates.slice();
    const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (queue.length > 0) {
        const cur = queue.shift();
        if (!cur) break;
        try {
          const entry = await fetchItemBinaryForZip(cur);
          if (entry && entry.data && entry.data.byteLength > 0) {
            entries.push({ ...entry, key: cur.key });
          } else {
            failed++;
          }
        } catch {
          failed++;
        }
      }
    });
    await Promise.all(workers);

    if (!entries.length) {
      showToast('未能成功提取所选文件，请尝试单条下载', 3600);
      return;
    }
    const zipBytes = ZipBuilder.createZipArchive(entries);
    const blob = new Blob([zipBytes], { type: 'application/zip' });
    const blobUrl = URL.createObjectURL(blob);
    const hostPart = (activeHost || 'media').replace(/[^a-z0-9._-]/gi, '_');
    const ts = new Date().toISOString().replace(/[:.T-]/g, '').slice(0, 12);
    const zipName = `轻羽嗅探_${hostPart}_${entries.length}项_${ts}.zip`;
    try {
      const resp = await chrome.runtime.sendMessage({
        type: 'DOWNLOAD_MEDIA',
        url: blobUrl,
        filename: zipName,
        useSmartPath: false,
        tabMeta: buildCurrentTabMeta(),
        tabId: activeTab ? activeTab.id : undefined
      });
      if (!resp || !resp.ok) throw new Error((resp && resp.error) || '保存 ZIP 失败');
      for (const e of entries) markItemDownloaded(e.key);
      showToast(
        failed > 0
          ? `已打包下载 ${entries.length} 项（${failed} 项受限跳过）`
          : `已无损打包 ${entries.length} 项为 ${zipName}`,
        4000
      );
    } finally {
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
    }
  }

  async function openDashMergeModal(item) {
    const body = $('m3u8Body');
    const foot = $('m3u8Footer');
    const modalHeadTitle = m3u8Modal.querySelector('.modal-title');
    if (modalHeadTitle) modalHeadTitle.textContent = 'DASH 音画双轨解析与合并';
    const pageReferer = activeTab && activeTab.url ? activeTab.url : '';
    const pair = dashPairByVideoKey.get(item.key) || null;
    m3u8Modal.classList.add('open');

    if (pair && pair.video && pair.audio) {
      const cmd = MediaIntel.buildDashFfmpegCommand(pair.video.url, pair.audio.url, getDisplayName(pair.video), pageReferer);
      body.innerHTML = `
        <div class="meta-grid">
          <div class="meta-cell"><div class="meta-cell-k">视频轨</div><div class="meta-cell-v">${escapeHtml(pair.video.format)} · ${formatBytes(pair.video.size) || '流媒体'}</div></div>
          <div class="meta-cell"><div class="meta-cell-k">已配对音频轨</div><div class="meta-cell-v">${escapeHtml(pair.audio.format)} · ${formatBytes(pair.audio.size) || '流媒体'}</div></div>
        </div>
        <div class="setting-hint">已自动配对同源分离音画轨，可一键打包双轨 ZIP 或复制 FFmpeg 无损混流命令：</div>
        <div class="url-box">${escapeHtml(cmd)}</div>
      `;
      foot.innerHTML = `
        <button id="dashCopyFfmpeg" class="btn" type="button">复制 FFmpeg 合并命令</button>
        <button id="dashZipPair" class="btn btn-stream" type="button">双轨打包 ZIP</button>
        <button id="dashDlBoth" class="btn btn-primary" type="button">一键下载双轨</button>
      `;
      $('dashCopyFfmpeg').addEventListener('click', () => copyText(cmd, '已复制 DASH 无损合并 FFmpeg 命令'));
      $('dashZipPair').addEventListener('click', () => batchDownloadAsZip([pair.video, pair.audio]));
      $('dashDlBoth').addEventListener('click', async () => {
        await downloadItemOriginal(pair.video, 1);
        await new Promise((r) => setTimeout(r, 200));
        await downloadItemOriginal(pair.audio, 2);
      });
      return;
    }

    body.innerHTML = `<div class="setting-hint">正在解析 DASH (MPD) 清单：${escapeHtml(item.url)} ...</div>`;
    foot.innerHTML = '';
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'FETCH_TEXT', url: item.url, referer: pageReferer });
      if (!resp || !resp.ok) throw new Error((resp && resp.error) || '无法拉取 MPD 清单');
      const parsed = MediaIntel.parseMpdManifest(resp.text, resp.finalUrl || item.url);
      if (!parsed.ok) throw new Error('清单中未找到可解析的音视频轨');
      const bestV = parsed.videoTracks[0] || null;
      const bestA = parsed.audioTracks[0] || null;
      const cmd =
        bestV && bestA && bestV.url && bestA.url
          ? MediaIntel.buildDashFfmpegCommand(bestV.url, bestA.url, getDisplayName(item), pageReferer)
          : '';
      body.innerHTML = `
        <div class="meta-grid">
          <div class="meta-cell"><div class="meta-cell-k">视频轨数量</div><div class="meta-cell-v">${parsed.videoTracks.length} 档${bestV && bestV.height ? ` (最高 ${bestV.width}×${bestV.height})` : ''}</div></div>
          <div class="meta-cell"><div class="meta-cell-k">音频轨数量</div><div class="meta-cell-v">${parsed.audioTracks.length} 档</div></div>
        </div>
        ${cmd ? `<div class="url-box">${escapeHtml(cmd)}</div>` : `<div class="url-box">${escapeHtml(item.url)}</div>`}
      `;
      foot.innerHTML = `
        <button id="dashCopyMpd" class="btn" type="button">复制 MPD 链接</button>
        ${cmd ? '<button id="dashCopyFfmpeg2" class="btn btn-primary" type="button">复制 FFmpeg 合并命令</button>' : ''}
        <button id="dashRecFallback" class="btn btn-stream" type="button">百宝箱音画内录</button>
      `;
      $('dashCopyMpd').addEventListener('click', () => copyText(item.url, '已复制 MPD 链接'));
      if (cmd) $('dashCopyFfmpeg2').addEventListener('click', () => copyText(cmd, '已复制 FFmpeg 合并命令'));
      $('dashRecFallback').addEventListener('click', () => {
        closeM3u8Modal();
        openAudioRecorderToolbox();
      });
    } catch (err) {
      body.innerHTML = `
        <div class="setting-name" style="color:var(--accent-red);">MPD 解析失败：${escapeHtml(err.message)}</div>
        <div class="url-box">${escapeHtml(item.url)}</div>
      `;
      foot.innerHTML = `
        <button id="dashCopyErr" class="btn" type="button">复制 MPD 链接</button>
        <button id="dashRecErr" class="btn btn-stream" type="button">百宝箱音画内录</button>
      `;
      $('dashCopyErr').addEventListener('click', () => copyText(item.url, '已复制 MPD 链接'));
      $('dashRecErr').addEventListener('click', () => {
        closeM3u8Modal();
        openAudioRecorderToolbox();
      });
    }
  }

  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(label || '已复制到剪贴板');
    } catch {
      showToast('复制失败，请手动复制');
    }
  }

  async function loadAsset3dPreviewIntoStage(stage, item, reqSeq) {
    const fmtUpper = (item.format || '').toUpperCase();
    const extLower = (item.ext || '').toLowerCase();
    const isDotLottieZip = extLower === 'lottie' || /\.lottie(\?|$|#)/i.test(item.url || '');
    const preferTextFetch = !isDotLottieZip && (fmtUpper === 'LOTTIE' || fmtUpper === 'GLTF' || fmtUpper === 'OBJ');

    try {
      let fetchedData = null;
      if (item.url.startsWith('data:')) {
        fetchedData = { dataUrl: item.url, mime: item.mime || '', size: item.size || 0 };
      } else if (item.url.startsWith('blob:') || item.url.startsWith('virtual:')) {
        const resp = await chrome.runtime.sendMessage({
          type: 'EXTRACT_BLOB_IN_TAB',
          tabId: item.tabId != null ? item.tabId : (activeTab ? activeTab.id : undefined),
          frameId: item.frameId || 0,
          url: item.url
        });
        if (!resp || !resp.ok || !resp.dataUrl) {
          throw new Error((resp && resp.error) || '无法提取页面内资产数据');
        }
        fetchedData = resp;
      } else if (preferTextFetch) {
        const resp = await chrome.runtime.sendMessage({ type: 'FETCH_TEXT', url: item.url });
        if (!resp || !resp.ok) throw new Error((resp && resp.error) || '拉取文本资产失败');
        fetchedData = resp;
      } else {
        const resp = await chrome.runtime.sendMessage({
          type: 'FETCH_AS_DATA_URL',
          url: item.url,
          referer: activeTab && activeTab.url
        });
        if (!resp || !resp.ok) throw new Error((resp && resp.error) || '拉取二进制资产失败');
        fetchedData = resp;
      }

      if (reqSeq !== lightboxRequestSeq || !lightboxModal.classList.contains('open')) return;

      if (AssetPreviewer && typeof AssetPreviewer.renderAssetPreview === 'function') {
        AssetPreviewer.renderAssetPreview(stage, item, fetchedData, {
          onDownload: () => downloadItemOriginal(item)
        });
      } else {
        stage.innerHTML = `<div class="thumb-placeholder"><div class="big-fmt">${escapeHtml(item.format)}</div><div class="sub-hint">预览器未就绪，请直接下载原件</div></div>`;
      }
    } catch (err) {
      if (reqSeq !== lightboxRequestSeq || !lightboxModal.classList.contains('open')) return;
      stage.innerHTML = `<div class="thumb-placeholder"><div class="big-fmt">${escapeHtml(item.format)}</div><div class="sub-hint">加载预览失败：${escapeHtml(err.message || '资源受防盗链限制，可直接下载原件')}</div></div>`;
    }
  }

  // Lightbox Modal (supports ←/→ navigation, Space play/pause, D download, Esc close)
  function updateLightboxNavUi() {
    const badge = $('lbIndexBadge');
    const prevBtn = $('lbPrev');
    const nextBtn = $('lbNext');
    const total = currentRenderedItems.length;
    const valid = currentLightboxIndex >= 0 && total > 1;
    if (badge) {
      badge.style.display = valid ? 'inline-flex' : 'none';
      if (valid) badge.textContent = `${currentLightboxIndex + 1}/${total}`;
    }
    if (prevBtn) prevBtn.style.display = valid ? 'inline-flex' : 'none';
    if (nextBtn) nextBtn.style.display = valid ? 'inline-flex' : 'none';
  }

  function stepLightbox(delta) {
    if (!lightboxModal.classList.contains('open') || !currentRenderedItems.length) return;
    const total = currentRenderedItems.length;
    const nextIdx = ((currentLightboxIndex < 0 ? 0 : currentLightboxIndex) + delta + total) % total;
    openLightbox(currentRenderedItems[nextIdx]);
  }

  function openLightbox(item) {
    stopAllHoverVideoPreview();
    lightboxRequestSeq += 1;
    const reqSeq = lightboxRequestSeq;
    currentLightboxIndex = currentRenderedItems.findIndex((x) => x && x.key === item.key);
    updateLightboxNavUi();
    const name = getDisplayName(item);
    $('lbTitle').textContent = name;
    const stage = $('lbStage');
    if (AssetPreviewer && typeof AssetPreviewer.destroyAssetPreview === 'function') {
      AssetPreviewer.destroyAssetPreview(stage);
    }
    stage.innerHTML = '';
    stage.classList.toggle('preview-stage--asset3d', item.category === 'asset3d');

    if (item.category === 'asset3d') {
      stage.innerHTML = `<div class="thumb-placeholder"><div class="big-fmt">${escapeHtml(item.format)}</div><div class="sub-hint">正在解析 ${escapeHtml(item.format)} 交互预览...</div></div>`;
      loadAsset3dPreviewIntoStage(stage, item, reqSeq);
    } else if (item.category === 'video' && !item.url.startsWith('blob:')) {
      const video = document.createElement('video');
      video.src = item.url;
      video.controls = true;
      video.playsInline = true;
      if (item.poster) video.poster = item.poster;
      stage.appendChild(video);
    } else if (item.category === 'audio' && !item.url.startsWith('blob:')) {
      const audio = document.createElement('audio');
      audio.src = item.url;
      audio.controls = true;
      stage.appendChild(audio);
    } else if (item.category === 'image' && (item.previewDataUrl || canRenderPreviewImg(item))) {
      const img = document.createElement('img');
      img.src = item.previewDataUrl || item.url;
      img.alt = name;
      img.onerror = () => {
        stage.innerHTML = `<div class="thumb-placeholder"><div class="big-fmt">${escapeHtml(item.format)}</div><div class="sub-hint">浏览器无法直接预览此特殊格式，可直接下载原件</div></div>`;
      };
      stage.appendChild(img);
    } else {
      stage.innerHTML = `<div class="thumb-placeholder"><div class="big-fmt">${escapeHtml(item.format)}</div><div class="sub-hint">${escapeHtml(item.mseCodecs || '特殊流媒体/容器格式')}</div></div>`;
    }

    const cells = [
      ['检测格式', `${item.format}${item.category === 'asset3d' ? (item.assetKind === 'animation' ? ' (前端动效)' : ' (3D 模型)') : item.exotic ? ' (特殊/非标准)' : ''}`],
      ['真实 MIME', item.mime || '未知'],
      ['分辨率 / 时长', [item.width && item.height ? `${item.width}×${item.height}` : '', formatDuration(item.duration)].filter(Boolean).join(' / ') || '未知'],
      ['文件体积 / 来源', `${formatBytes(item.size) || '未知'} · ${(item.sources || [item.source]).join('+')}`]
    ];
    $('lbMetaGrid').innerHTML = cells
      .map(
        ([k, v]) => `
        <div class="meta-cell">
          <div class="meta-cell-k">${escapeHtml(k)}</div>
          <div class="meta-cell-v">${escapeHtml(v)}</div>
        </div>
      `
      )
      .join('');

    $('lbUrlBox').textContent = item.originalUrl || item.url;
    if (Array.isArray(item.variants) && item.variants.length > 1) {
      const vBar = document.createElement('div');
      vBar.className = 'variant-chips-bar';
      item.variants.forEach((v, idx) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `mini-chip ${idx === 0 ? 'on' : ''}`;
        const dims = v.width && v.height ? `${v.width}×${v.height}` : formatBytes(v.size) || `#${idx + 1}`;
        b.textContent = `${v.format || 'IMG'} · ${dims}`;
        b.title = v.url;
        b.addEventListener('click', () => downloadItemOriginal(v, 1, { useExactUrl: true }));
        vBar.appendChild(b);
      });
      $('lbMetaGrid').appendChild(vBar);
    }

    const foot = $('lbFooter');
    foot.innerHTML = '';

    const addBtn = (text, cls, onClick) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `btn ${cls || ''}`;
      b.textContent = text;
      b.addEventListener('click', onClick);
      foot.appendChild(b);
    };

    addBtn('网页定位', '', () => locateItemInPage(item));
    addBtn('复制链接', '', () => copyText(item.originalUrl || item.url, '已复制资源链接'));
    if (item.url.startsWith('http')) {
      addBtn('新标签打开', '', () => chrome.tabs.create({ url: item.originalUrl || item.url }));
    }
    if (item.category === 'image') {
      addBtn('转 PNG', '', () => downloadItemConverted(item, 'png'));
      addBtn('转 JPG', '', () => downloadItemConverted(item, 'jpg'));
    }
    const relatedForBlob = isMediaSourceBlobCandidate(item) ? resolveRelatedStreamForBlob(item, allItems) : null;
    if (isM3u8StreamItem(item)) {
      addBtn('解析合并下载', 'btn-stream', () => {
        closeLightbox();
        openM3u8Modal(item);
      });
    } else if (isDashMpdItem(item) || dashPairByVideoKey.has(item.key)) {
      addBtn('DASH 音画合并', 'btn-stream', () => {
        closeLightbox();
        openDashMergeModal(item);
      });
    } else if (relatedForBlob && relatedForBlob.kind === 'm3u8') {
      addBtn('合并下载 (关联 M3U8)', 'btn-stream', () => {
        closeLightbox();
        openRelatedM3u8FromBlob(item, relatedForBlob.item);
      });
    } else if (relatedForBlob && relatedForBlob.kind === 'video') {
      addBtn('下载关联视频', 'btn-primary', () => {
        closeLightbox();
        downloadItemOriginal(relatedForBlob.item);
      });
    } else if (isMediaSourceBlobCandidate(item)) {
      addBtn('百宝箱音画内录', 'btn-stream', () => {
        openAudioRecorderToolbox();
      });
      addBtn('尝试提取原件', '', () => downloadItemOriginal(item));
    } else {
      addBtn(item.originalUrl ? '下载高清原图' : '下载原件', 'btn-primary', () => downloadItemOriginal(item));
    }

    lightboxModal.classList.add('open');
  }

  function closeLightbox() {
    lightboxRequestSeq += 1;
    currentLightboxIndex = -1;
    const stage = $('lbStage');
    if (AssetPreviewer && typeof AssetPreviewer.destroyAssetPreview === 'function') {
      AssetPreviewer.destroyAssetPreview(stage);
    }
    stage.classList.remove('preview-stage--asset3d');
    lightboxModal.classList.remove('open');
    stage.innerHTML = '';
  }

  function safeBuildFfmpegCommand(url, filename) {
    try {
      return buildFfmpegCommand(url, filename);
    } catch {
      return '';
    }
  }

  // -------------------- Background Persistent M3U8 Jobs Sync --------------------

  function findBgJobForUrl(url) {
    if (!url || !Array.isArray(bgM3u8Jobs)) return null;
    const running = bgM3u8Jobs.find(
      (j) => j && j.url === url && (j.status === 'running' || j.status === 'saving')
    );
    if (running) return running;
    return bgM3u8Jobs.find((j) => j && j.url === url) || null;
  }

  function renderBgJobsBar() {
    if (!bgJobsBar) return;
    const runningJobs = bgM3u8Jobs.filter((j) => j && (j.status === 'running' || j.status === 'saving'));
    const recentDone = bgM3u8Jobs
      .filter((j) => j && j.status !== 'running' && j.status !== 'saving')
      .slice(0, 1);
    const visibleJobs = [...runningJobs, ...recentDone];

    if (!visibleJobs.length) {
      bgJobsBar.style.display = 'none';
      bgJobsBar.innerHTML = '';
      return;
    }

    const hasRunning = runningJobs.length > 0;
    bgJobsBar.style.display = 'flex';
    bgJobsBar.innerHTML =
      visibleJobs
        .map((job) => {
          const pct = Math.max(0, Math.min(100, Number(job.pct || 0)));
          const sizeStr = job.totalBytes > 0 ? formatBytes(job.totalBytes) : '0 B';
          const modeTag = job.storageMode === 'opfs' ? '磁盘流式' : '内存模式';
          let metaText = '';
          if (job.status === 'running') {
            metaText = `已抓取 ${job.completed}/${job.total} 分片 (${pct}%) · ${sizeStr} · ${modeTag}`;
          } else if (job.status === 'saving') {
            metaText = `分片合并完成 (${sizeStr})，正在写入本地下载目录...`;
          } else if (job.status === 'completed') {
            metaText = `已完成保存 (${sizeStr}) · ${job.filename || ''}`;
          } else if (job.status === 'cancelled') {
            metaText = '已取消后台下载';
          } else {
            metaText = `后台合并失败：${job.error || '未知错误'}`;
          }

          const actionBtn =
            job.status === 'running'
              ? `<button class="bg-job-btn danger" data-bg-job-act="cancel" data-job-id="${escapeHtml(job.jobId)}" type="button">取消</button>`
              : job.status === 'saving'
              ? ''
              : `<button class="bg-job-btn" data-bg-job-act="dismiss" data-job-id="${escapeHtml(job.jobId)}" type="button">清除</button>`;

          return `
            <div class="bg-job-row ${escapeHtml(job.status)}">
              <div class="bg-job-head">
                <div class="bg-job-title-wrap">
                  <span class="bg-job-dot"></span>
                  <span class="bg-job-title" title="${escapeHtml(job.filename || job.title || job.url)}">${escapeHtml(job.title || job.filename || 'M3U8 后台合并')}</span>
                </div>
                <div class="bg-job-actions">${actionBtn}</div>
              </div>
              <div class="bg-job-meta" title="${escapeHtml(metaText)}">${escapeHtml(metaText)}</div>
              ${
                job.status === 'running' || job.status === 'saving'
                  ? `<div class="progress-track"><div class="progress-fill" style="width:${job.status === 'saving' ? 100 : pct}%"></div></div>`
                  : ''
              }
            </div>
          `;
        })
        .join('') +
      (hasRunning ? '<div class="bg-job-note">后台持久合并中 · 切换网页、标签页或关闭弹窗都不会中断</div>' : '');
  }

  function syncActiveM3u8ModalJobUI() {
    if (!m3u8Modal || !m3u8Modal.classList.contains('open')) return;
    const job =
      (activeM3u8ModalJobId && bgM3u8Jobs.find((j) => j && j.jobId === activeM3u8ModalJobId)) ||
      findBgJobForUrl(activeM3u8ModalUrl);
    if (!job) return;

    activeM3u8ModalJobId = job.jobId;
    const pBox = $('m3u8ProgressBox');
    const pText = $('m3u8ProgressText');
    const pFill = $('m3u8ProgressFill');
    const startBtn = $('m3u8StartMerge');
    if (!pBox || !pText || !pFill || !startBtn) return;

    pBox.style.display = 'flex';
    const pct = Math.max(0, Math.min(100, Number(job.pct || 0)));
    const sizeStr = job.totalBytes > 0 ? formatBytes(job.totalBytes) : '0 B';
    const modeTag = job.storageMode === 'opfs' ? 'OPFS 磁盘流式' : '内存模式';

    if (job.status === 'running') {
      pFill.style.width = `${pct}%`;
      pText.textContent = `后台合并中 (${modeTag})：${job.completed} / ${job.total} 分片 (${pct}%) · ${sizeStr} — 切换网页或关闭弹窗不会中断`;
      startBtn.textContent = '取消后台下载';
      startBtn.disabled = false;
    } else if (job.status === 'saving') {
      pFill.style.width = '100%';
      pText.textContent = `合并完成 (${sizeStr})，正在写入下载目录，请稍候...`;
      startBtn.textContent = '正在写入磁盘...';
      startBtn.disabled = true;
    } else if (job.status === 'completed') {
      pFill.style.width = '100%';
      pText.textContent = `后台合并完成！共 ${sizeStr}，已保存为 ${job.filename || ''}`;
      startBtn.textContent = '重新后台合并';
      startBtn.disabled = false;
    } else if (job.status === 'cancelled') {
      pText.textContent = '已取消后台下载';
      startBtn.textContent = '后台流式合并下载';
      startBtn.disabled = false;
    } else {
      pText.textContent = `已停止：${job.error || '抓取失败（可尝试复制 FFmpeg 命令下载）'}`;
      startBtn.textContent = '重试后台合并';
      startBtn.disabled = false;
    }
  }

  async function syncBgM3u8Jobs() {
    try {
      const resp = await chrome.runtime.sendMessage({ type: AudioProto.MSG.M3U8_BG_GET_JOBS });
      if (resp && resp.ok && Array.isArray(resp.jobs)) {
        bgM3u8Jobs = resp.jobs;
        for (const j of bgM3u8Jobs) {
          if (j && j.status === 'completed') notifiedCompletedJobIds.add(j.jobId);
        }
        renderBgJobsBar();
        syncActiveM3u8ModalJobUI();
      }
    } catch {
      // Ignore
    }
  }

  // M3U8 Stream Resolver Modal
  async function openM3u8Modal(item, overrideUrl) {
    m3u8RequestSeq += 1;
    const reqSeq = m3u8RequestSeq;
    const targetUrl = overrideUrl || item.url;
    activeM3u8ModalUrl = targetUrl;
    activeM3u8ModalJobId = '';
    const pageReferer = activeTab && activeTab.url ? activeTab.url : '';
    const body = $('m3u8Body');
    const foot = $('m3u8Footer');
    body.innerHTML = `<div class="setting-hint">正在解析流媒体清单：${escapeHtml(targetUrl)} ...</div>`;
    foot.innerHTML = '';
    m3u8Modal.classList.add('open');

    try {
      const resp = await chrome.runtime.sendMessage({ type: 'FETCH_TEXT', url: targetUrl, referer: pageReferer });
      if (reqSeq !== m3u8RequestSeq || !m3u8Modal.classList.contains('open')) return;
      if (!resp || !resp.ok) throw new Error((resp && resp.error) || '无法拉取 M3U8 清单');

      const parsed = parseM3u8(resp.text, resp.finalUrl || targetUrl);
      const ffmpegCmd = safeBuildFfmpegCommand(targetUrl, getDisplayName(item));

      if (parsed.type === 'master') {
        body.innerHTML = `
          <div class="setting-name">检测到多清晰度主播放列表（共 ${parsed.variants.length} 档）</div>
          <div class="setting-hint">请选择一个清晰度进入分片合并：</div>
          <div class="variant-list">
            ${parsed.variants
              .map(
                (v, i) => `
              <div class="variant-item" data-variant-idx="${i}">
                <div>
                  <div class="setting-name">${escapeHtml(v.resolution)}</div>
                  <div class="setting-hint">${v.bandwidth ? `${(v.bandwidth / 1000000).toFixed(2)} Mbps` : ''} ${escapeHtml(v.codecs)}</div>
                </div>
                <span class="btn btn-primary">选择</span>
              </div>
            `
              )
              .join('')}
          </div>
          <div class="url-box">${escapeHtml(ffmpegCmd)}</div>
        `;
        body.querySelectorAll('[data-variant-idx]').forEach((el) => {
          el.addEventListener('click', () => {
            const v = parsed.variants[Number(el.dataset.variantIdx)];
            if (v) openM3u8Modal(item, v.url);
          });
        });
        foot.innerHTML = `
          <button id="m3u8CopyLink" class="btn" type="button">复制 M3U8 链接</button>
          <button id="m3u8CopyFfmpeg" class="btn btn-primary" type="button">复制 FFmpeg 命令</button>
        `;
        $('m3u8CopyLink').addEventListener('click', () => copyText(targetUrl, '已复制 M3U8 链接'));
        $('m3u8CopyFfmpeg').addEventListener('click', () => copyText(ffmpegCmd, '已复制 FFmpeg 下载命令'));
        return;
      }

      body.innerHTML = `
        <div class="meta-grid">
          <div class="meta-cell"><div class="meta-cell-k">分片总数</div><div class="meta-cell-v">${parsed.segments.length} 个</div></div>
          <div class="meta-cell"><div class="meta-cell-k">估算总时长</div><div class="meta-cell-v">${formatDuration(parsed.totalDuration) || '未知'}</div></div>
          <div class="meta-cell"><div class="meta-cell-k">加密状态</div><div class="meta-cell-v">${escapeHtml(parsed.encryptionMethod)}</div></div>
          <div class="meta-cell"><div class="meta-cell-k">输出封装</div><div class="meta-cell-v">${parsed.initMapUrl ? 'fMP4 (.mp4)' : 'MPEG-TS (.ts)'} · 后台流式</div></div>
        </div>
        <div id="m3u8ProgressBox" style="display:none;flex-direction:column;gap:5px;">
          <div id="m3u8ProgressText" class="setting-hint">准备启动后台流式合并...</div>
          <div class="progress-track"><div id="m3u8ProgressFill" class="progress-fill"></div></div>
        </div>
        <div class="url-box">${escapeHtml(ffmpegCmd)}</div>
      `;

      foot.innerHTML = `
        <button id="m3u8CopyLink" class="btn" type="button">复制链接</button>
        <button id="m3u8CopyFfmpeg" class="btn" type="button">复制 FFmpeg</button>
        <button id="m3u8StartMerge" class="btn btn-stream" type="button">后台流式合并下载</button>
      `;

      $('m3u8CopyLink').addEventListener('click', () => copyText(targetUrl, '已复制 M3U8 链接'));
      $('m3u8CopyFfmpeg').addEventListener('click', () => copyText(ffmpegCmd, '已复制 FFmpeg 命令'));

      // Reflect existing background job immediately if this URL is already downloading
      syncActiveM3u8ModalJobUI();

      $('m3u8StartMerge').addEventListener('click', async () => {
        const startBtn = $('m3u8StartMerge');
        const pBox = $('m3u8ProgressBox');
        const pText = $('m3u8ProgressText');
        const pFill = $('m3u8ProgressFill');

        const existingRunning = bgM3u8Jobs.find(
          (j) => j && j.status === 'running' && (j.jobId === activeM3u8ModalJobId || j.url === targetUrl)
        );
        if (existingRunning) {
          startBtn.disabled = true;
          const cancelRes = await chrome.runtime
            .sendMessage({ type: AudioProto.MSG.M3U8_BG_CANCEL, jobId: existingRunning.jobId })
            .catch(() => null);
          if (cancelRes && Array.isArray(cancelRes.jobs)) {
            bgM3u8Jobs = cancelRes.jobs;
            renderBgJobsBar();
            syncActiveM3u8ModalJobUI();
          }
          startBtn.disabled = false;
          showToast('已取消后台合并下载');
          return;
        }

        const outExt = parsed.initMapUrl ? 'mp4' : 'ts';
        const flatFilename = deriveFilename(targetUrl, { ext: outExt, format: outExt.toUpperCase() }, 'lumina_stream');
        const smartEnabled = settings && settings.useSmartDownloadPath !== false;
        const targetFilename =
          smartEnabled && DownloadPath
            ? DownloadPath.buildDownloadPath(
                settings.downloadTemplate || DownloadPath.DEFAULT_DOWNLOAD_TEMPLATE,
                {
                  ...item,
                  url: targetUrl,
                  category: 'stream',
                  ext: outExt,
                  format: outExt.toUpperCase(),
                  filenameHint: flatFilename
                },
                buildCurrentTabMeta(),
                1
              )
            : flatFilename;

        startBtn.disabled = true;
        startBtn.textContent = '启动后台引擎...';
        pBox.style.display = 'flex';
        pFill.style.width = '0%';
        pText.textContent = `正在启动后台流式合并（共 ${parsed.segments.length} 个分片）...`;

        try {
          const startRes = await chrome.runtime.sendMessage({
            type: AudioProto.MSG.M3U8_BG_START,
            url: targetUrl,
            parsed,
            title: getDisplayName(item) || flatFilename,
            targetFilename,
            fallbackFilename: flatFilename,
            referer: pageReferer,
            item,
            tabMeta: buildCurrentTabMeta(),
            concurrency: 6
          });
          if (!startRes || !startRes.ok || !startRes.job) {
            throw new Error((startRes && startRes.error) || '无法启动后台流式合并');
          }
          activeM3u8ModalJobId = startRes.job.jobId;
          if (Array.isArray(startRes.jobs)) {
            bgM3u8Jobs = startRes.jobs;
          }
          renderBgJobsBar();
          syncActiveM3u8ModalJobUI();
          showToast('已转入后台 OPFS 磁盘流式下载，切换网页或关闭弹窗不会中断', 4000);
        } catch (err) {
          pText.textContent = `启动失败：${(err && err.message) || '未知错误'}`;
          startBtn.textContent = '后台流式合并下载';
          startBtn.disabled = false;
          showToast((err && err.message) || '后台合并启动失败', 4000);
        }
      });
    } catch (err) {
      if (reqSeq !== m3u8RequestSeq || !m3u8Modal.classList.contains('open')) return;
      const fallbackCmd = safeBuildFfmpegCommand(targetUrl, getDisplayName(item));
      body.innerHTML = `
        <div class="setting-name" style="color:var(--accent-red);">清单解析失败：${escapeHtml(err.message)}</div>
        <div class="setting-hint">部分站点带有防盗链校验，可复制链接或 FFmpeg 命令配合 Cookie/Referer 下载：</div>
        <div class="url-box">${escapeHtml(fallbackCmd || targetUrl)}</div>
      `;
      foot.innerHTML = `<button id="m3u8CopyLinkErr" class="btn btn-primary" type="button">复制 M3U8 链接</button>`;
      $('m3u8CopyLinkErr').addEventListener('click', () => copyText(targetUrl, '已复制链接'));
    }
  }

  function closeM3u8Modal() {
    m3u8RequestSeq += 1;
    // Closing the modal never cancels background Offscreen M3U8 jobs!
    activeM3u8ModalUrl = '';
    activeM3u8ModalJobId = '';
    m3u8Modal.classList.remove('open');
  }

  // -------------------- Settings View --------------------

  function renderSmartDownloadSettings() {
    if (!settings || !DownloadPath) return;
    const chk = $('optUseSmartDownloadPath');
    const wrap = $('smartDownloadConfigWrap');
    const inp = $('inpDownloadTemplate');
    const presetBox = $('dlPresetChips');
    const tokenBox = $('dlPlaceholderChips');
    const previewEl = $('dlTemplatePreview');

    const enabled = settings.useSmartDownloadPath !== false;
    const tpl = settings.downloadTemplate || DownloadPath.DEFAULT_DOWNLOAD_TEMPLATE;

    if (chk) chk.checked = enabled;
    if (wrap) wrap.classList.toggle('disabled', !enabled);
    if (inp && document.activeElement !== inp) {
      inp.value = tpl;
    }
    if (previewEl) {
      const currentVal = inp ? inp.value : tpl;
      previewEl.textContent = DownloadPath.previewDownloadTemplate(currentVal);
    }

    if (presetBox) {
      const activeVal = (inp ? inp.value : tpl).trim();
      presetBox.innerHTML = DownloadPath.PRESET_TEMPLATES.map(
        (p) => `
          <button class="dl-preset-chip ${activeVal === p.template ? 'active' : ''}" data-dl-preset="${escapeHtml(p.id)}" type="button" title="${escapeHtml(p.description)}">
            ${escapeHtml(p.label)}
          </button>
        `
      ).join('');
    }

    if (tokenBox && !tokenBox.dataset.rendered) {
      tokenBox.dataset.rendered = '1';
      tokenBox.innerHTML = DownloadPath.SUPPORTED_PLACEHOLDERS.map(
        (ph) => `
          <button class="dl-token-chip" data-dl-token="${escapeHtml(ph.token)}" type="button" title="${escapeHtml(ph.description)} (${escapeHtml(ph.alias)})">
            ${escapeHtml(ph.token)}
          </button>
        `
      ).join('');
    }
  }

  function renderSettingsView() {
    if (!settings) return;
    renderSmartDownloadSettings();
    const rule = resolveEffectiveUnlockRule(settings, activeHost);
    $('optCleanClipboard').checked = Boolean(rule.cleanClipboard);
    $('optAggressive').checked = Boolean(rule.aggressive);
    $('optGlobalUnlock').checked = Boolean(settings.globalUnlock);
    $('optOpenSidePanelOnClick').checked = settings.openSidePanelOnClick !== false;
    $('optFloatCapsule').checked = Boolean(settings.showFloatCapsule);
    $('optHoverDownload').checked = Boolean(settings.showHoverDownload);
    const optHoverAuto = $('optHoverAutoplayVideo');
    if (optHoverAuto) optHoverAuto.checked = settings.hoverAutoplayVideo !== false;
    const optDedupe = $('optDedupeSimilarImages');
    if (optDedupe) optDedupe.checked = settings.dedupeSimilarImages !== false;
    const optSpaClear = $('optAutoClearOnSpaRoute');
    if (optSpaClear) optSpaClear.checked = Boolean(settings.autoClearOnSpaRoute);
    $('optTinyThreshold').value = String(settings.tinyThreshold || 64);

    const hoverDisListEl = $('hoverDisabledList');
    if (hoverDisListEl) {
      const blockedHosts = Object.keys(settings.hoverDisabledHosts || {}).filter((h) => settings.hoverDisabledHosts[h]);
      if (!blockedHosts.length) {
        hoverDisListEl.innerHTML = '<div class="setting-hint">暂无单独屏蔽的网站（在网页悬停条点击 ⊘ 即可按站点屏蔽）。</div>';
      } else {
        hoverDisListEl.innerHTML = blockedHosts
          .map(
            (host) => `
            <div class="site-rule-item">
              <span class="site-rule-host">${escapeHtml(host)} · 已屏蔽悬停下载</span>
              <button class="text-action" data-unblock-hover-host="${escapeHtml(host)}" type="button">恢复</button>
            </div>
          `
          )
          .join('');
        hoverDisListEl.querySelectorAll('[data-unblock-hover-host]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const h = btn.dataset.unblockHoverHost;
            delete settings.hoverDisabledHosts[h];
            settings = await saveSettings(settings);
            syncHoverDownloadUi();
            renderSettingsView();
            await chrome.runtime.sendMessage({ type: 'SETTINGS_UPDATED' });
            showToast(`已恢复 ${h} 的悬停快捷下载条`);
          });
        });
      }
    }

    const listEl = $('siteRulesList');
    const entries = Object.entries(settings.siteRules || {});
    if (!entries.length) {
      listEl.innerHTML = '<div class="setting-hint">暂无站点独立规则，点击上方开关即可按域名自动记住。</div>';
    } else {
      listEl.innerHTML = entries
        .map(
          ([host, r]) => `
          <div class="site-rule-item">
            <span class="site-rule-host">${escapeHtml(host)} · ${r.enabled ? '已解锁' : '已关闭'}</span>
            <button class="text-action" data-del-host="${escapeHtml(host)}" type="button">移除</button>
          </div>
        `
        )
        .join('');
      listEl.querySelectorAll('[data-del-host]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const h = btn.dataset.delHost;
          delete settings.siteRules[h];
          settings = await saveSettings(settings);
          renderUnlockDeck();
          renderSettingsView();
          await chrome.runtime.sendMessage({ type: 'SETTINGS_UPDATED' });
          showToast(`已移除 ${h} 的独立规则`);
        });
      });
    }
  }

  // -------------------- Toolbox Hub: Audio/EQ, Per-Tab UA, Clean Links --------------------

  function applyToolboxFilter() {
    document.querySelectorAll('[data-tool-filter]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.toolFilter === toolboxFilter);
    });
    document.querySelectorAll('.tool-card[data-tool-group]').forEach((card) => {
      const hidden = toolboxFilter !== 'all' && card.dataset.toolGroup !== toolboxFilter;
      card.classList.toggle('hidden-group', hidden);
    });
  }

  function formatRecTimer(ms) {
    const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    const pad = (n) => (n < 10 ? `0${n}` : String(n));
    return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }

  function formatEqDb(db) {
    const n = Number(db) || 0;
    const fixed = Number.isInteger(n) ? String(n) : n.toFixed(1);
    return `${n > 0 ? '+' : ''}${fixed} dB`;
  }

  function updateToolboxRecordingIndicator() {
    const toolboxSegBtn = document.querySelector('.seg-btn[data-tab="devtools"]');
    if (toolboxSegBtn) {
      toolboxSegBtn.textContent = audioState && audioState.recording ? '百宝箱 ●' : '百宝箱';
    }
  }

  function stopRecClock() {
    if (recClockTimer) {
      clearInterval(recClockTimer);
      recClockTimer = null;
    }
    recPollTick = 0;
  }

  async function pollRecordingBytesSilently() {
    if (recPollInFlight || !activeTab || isRestrictedUrl(activeTab.url)) return;
    const targetTabId = activeTab.id;
    recPollInFlight = true;
    try {
      const resp = await chrome.runtime
        .sendMessage({
          type: AudioProto.MSG.AUDIO_TAB_GET_STATE,
          tabId: targetTabId
        })
        .catch(() => null);
      if (!activeTab || activeTab.id !== targetTabId) return;
      if (resp && resp.ok && resp.state) {
        if (!resp.state.recording) {
          audioState = resp.state;
          stopRecClock();
          updateToolboxRecordingIndicator();
          if (currentTab === 'devtools') renderAudioHubControls();
          return;
        }
        audioState.recordedBytes = resp.state.recordedBytes || 0;
        audioState.chunksCount = resp.state.chunksCount || 0;
        if (resp.state.startedAt) audioState.startedAt = resp.state.startedAt;
        const recSizeBadge = $('recSizeBadge');
        if (recSizeBadge) {
          recSizeBadge.textContent = formatBytes(audioState.recordedBytes || 0) || '0 KB';
        }
      }
    } finally {
      recPollInFlight = false;
    }
  }

  function updateRecordingClock() {
    const timerEl = $('recTimer');
    const badgeEl = $('audioStatusBadge');
    if (!audioState || !audioState.recording) {
      stopRecClock();
      return;
    }
    const elapsed = audioState.startedAt ? Date.now() - audioState.startedAt : 0;
    const text = formatRecTimer(elapsed);
    if (timerEl) timerEl.textContent = text;
    if (badgeEl) badgeEl.textContent = `● 录制中 ${text}`;
    recPollTick += 1;
    if (recPollTick % 4 === 0) {
      pollRecordingBytesSilently();
    }
  }

  function renderAudioHubControls() {
    const restricted = !activeTab || isRestrictedUrl(activeTab.url);
    const st = audioState || AudioProto.createDefaultTabAudioState(0);
    const gain = AudioProto.clampGainPercent(st.gainPercent);
    const bass = AudioProto.clampEqDb(st.bass);
    const mid = AudioProto.clampEqDb(st.mid);
    const treble = AudioProto.clampEqDb(st.treble);

    const statusBadge = $('audioStatusBadge');
    const recIdleRow = $('recIdleRow');
    const recActiveBar = $('recActiveBar');
    const recModeLabel = $('recModeLabel');
    const recSizeBadge = $('recSizeBadge');
    const btnRecAudio = $('btnRecAudio');
    const btnRecVideo = $('btnRecVideo');
    const rngGain = $('rngGain');
    const gainValueBadge = $('gainValueBadge');
    const gainWarnHint = $('gainWarnHint');
    const btnAudioReset = $('btnAudioReset');
    const eqPresetChips = $('eqPresetChips');

    if (btnRecAudio) btnRecAudio.disabled = restricted;
    if (btnRecVideo) btnRecVideo.disabled = restricted;
    if (rngGain) {
      rngGain.disabled = restricted;
      rngGain.value = String(gain);
    }
    if (btnAudioReset) btnAudioReset.disabled = restricted;

    const eqIds = [
      ['rngEqBass', 'valEqBass', bass],
      ['rngEqMid', 'valEqMid', mid],
      ['rngEqTreble', 'valEqTreble', treble]
    ];
    for (const [inpId, valId, val] of eqIds) {
      const inp = $(inpId);
      const lbl = $(valId);
      if (inp) {
        inp.disabled = restricted;
        inp.value = String(val);
      }
      if (lbl) lbl.textContent = formatEqDb(val);
    }

    if (gainValueBadge) {
      gainValueBadge.textContent = `${gain}%`;
      gainValueBadge.className = 'gain-badge ' + (
        gain === 0
          ? 'gain-muted'
          : gain <= 100
          ? 'gain-normal'
          : gain <= 300
          ? 'gain-boost'
          : gain <= 450
          ? 'gain-warn'
          : 'gain-danger'
      );
    }
    if (gainWarnHint) {
      gainWarnHint.style.display = gain > 300 ? 'block' : 'none';
    }

    if (eqPresetChips) {
      eqPresetChips.innerHTML = AudioProto.EQ_PRESET_LIST.map(
        (preset) => `
          <button class="eq-chip ${st.eqPreset === preset.id ? 'active' : ''}" data-eq-preset="${escapeHtml(preset.id)}" type="button" title="${escapeHtml(preset.description)}" ${restricted ? 'disabled' : ''}>
            ${escapeHtml(preset.name)}
          </button>
        `
      ).join('');
    }

    if (st.recording) {
      if (recIdleRow) recIdleRow.style.display = 'none';
      if (recActiveBar) recActiveBar.style.display = 'flex';
      if (recModeLabel) recModeLabel.textContent = st.recordingMode === 'video' ? '音画录制' : '纯音录制';
      if (recSizeBadge) recSizeBadge.textContent = formatBytes(st.recordedBytes || 0) || '0 KB';
      if (statusBadge) {
        statusBadge.classList.add('active');
      }
      updateRecordingClock();
      if (!recClockTimer) {
        recClockTimer = setInterval(updateRecordingClock, 500);
      }
    } else {
      stopRecClock();
      if (recIdleRow) recIdleRow.style.display = 'flex';
      if (recActiveBar) recActiveBar.style.display = 'none';
      if (statusBadge) {
        if (restricted) {
          statusBadge.textContent = '受限页面';
          statusBadge.classList.remove('active');
        } else if (st.active || !AudioProto.isDefaultAudioConfig(st)) {
          const presetObj = AudioProto.EQ_PRESETS[st.eqPreset];
          const eqName = presetObj ? presetObj.name : '自定义';
          statusBadge.textContent = gain !== 100 ? `音量 ${gain}%` : `EQ · ${eqName}`;
          statusBadge.classList.add('active');
        } else {
          statusBadge.textContent = '待机';
          statusBadge.classList.remove('active');
        }
      }
    }

    updateToolboxRecordingIndicator();
  }

  async function syncTabAudioState() {
    if (!activeTab || isRestrictedUrl(activeTab.url)) {
      audioState = AudioProto.createDefaultTabAudioState(0);
      renderAudioHubControls();
      return;
    }
    const resp = await chrome.runtime
      .sendMessage({
        type: AudioProto.MSG.AUDIO_TAB_GET_STATE,
        tabId: activeTab.id
      })
      .catch(() => null);
    if (resp && resp.ok && resp.state) {
      audioState = resp.state;
    } else {
      audioState = AudioProto.createDefaultTabAudioState(activeTab.id);
    }
    renderAudioHubControls();
  }

  function scheduleAudioBoostSend(patch) {
    if (!activeTab || isRestrictedUrl(activeTab.url)) {
      showToast('当前受限页面不支持音频增强');
      return;
    }
    const merged = AudioProto.normalizeAudioConfig({
      gainPercent: patch.gainPercent != null ? patch.gainPercent : audioState.gainPercent,
      eqPreset: patch.eqPreset !== undefined ? patch.eqPreset : audioState.eqPreset,
      bass: patch.bass != null ? patch.bass : audioState.bass,
      mid: patch.mid != null ? patch.mid : audioState.mid,
      treble: patch.treble != null ? patch.treble : audioState.treble
    });
    audioState = { ...audioState, ...merged };
    renderAudioHubControls();

    clearTimeout(audioBoostTimer);
    const targetTabId = activeTab.id;
    audioBoostTimer = setTimeout(async () => {
      const resp = await chrome.runtime
        .sendMessage({
          type: AudioProto.MSG.AUDIO_TAB_SET_BOOST,
          tabId: targetTabId,
          ...merged
        })
        .catch((err) => ({ ok: false, error: err && err.message }));
      if (resp && resp.ok && resp.state) {
        audioState = resp.state;
        renderAudioHubControls();
      } else if (resp && !resp.ok) {
        showToast(resp.error || '调节音量失败（请确认标签页正在播放或可捕获）');
        await syncTabAudioState();
      }
    }, 45);
  }

  // ---- Per-Tab UA Controls ----

  function renderUaControls() {
    const grid = $('uaPresetGrid');
    const badge = $('uaActiveBadge');
    const preview = $('uaCurrentPreview');
    const restricted = !activeTab || isRestrictedUrl(activeTab.url);
    const currentPreset = UaPresets.getUaPreset(activeUaPresetId);

    if (badge) {
      if (restricted) {
        badge.textContent = '受限页面';
        badge.classList.remove('active');
      } else if (currentPreset.id === 'default') {
        badge.textContent = '原生浏览器';
        badge.classList.remove('active');
      } else {
        badge.textContent = `已伪装 · ${currentPreset.shortLabel}`;
        badge.classList.add('active');
      }
    }

    if (preview) {
      const uaText = currentPreset.userAgent || '当前标签页使用浏览器原生 User-Agent';
      preview.textContent = uaText;
      preview.title = uaText;
    }

    if (grid) {
      grid.innerHTML = UaPresets.UA_PRESETS.map((p) => {
        const isActive = p.id === currentPreset.id;
        return `
          <button class="ua-chip ${isActive ? 'active' : ''}" data-ua-preset="${escapeHtml(p.id)}" type="button" title="${escapeHtml(p.label)}" ${restricted ? 'disabled' : ''}>
            <div class="ua-chip-top">
              <span class="ua-chip-name">${escapeHtml(p.shortLabel)}</span>
              <span class="ua-chip-badge">${escapeHtml(p.badge)}</span>
            </div>
            <div class="ua-chip-sub">${escapeHtml(p.id === 'default' ? '还原默认' : p.isMobile ? '移动端视图' : '桌面爬虫')}</div>
          </button>
        `;
      }).join('');
    }
  }

  async function syncTabUaState() {
    if (!activeTab || isRestrictedUrl(activeTab.url)) {
      activeUaPresetId = 'default';
      renderUaControls();
      return;
    }
    const resp = await chrome.runtime
      .sendMessage({
        type: 'GET_TAB_UA_PRESET',
        tabId: activeTab.id
      })
      .catch(() => null);
    activeUaPresetId = (resp && resp.ok && resp.presetId) || 'default';
    renderUaControls();
  }

  // ---- Clean Link & Redirect Guardian Controls ----

  function renderCleanLinkControls() {
    if (!settings || !UrlCleaner) return;
    const chkBypass = $('optAutoBypassRedirects');
    const chkCleanCopy = $('optAutoCleanCopiedLinks');
    const badge = $('cleanUrlStatusBadge');
    const output = $('cleanUrlOutput');
    const chipsBox = $('cleanUrlRemovedChips');
    const btnCopy = $('btnCopyCleanPageUrl');

    if (chkBypass) chkBypass.checked = settings.autoBypassRedirects !== false;
    if (chkCleanCopy) chkCleanCopy.checked = settings.autoCleanCopiedLinks !== false;

    const url = activeTab && activeTab.url ? activeTab.url : '';
    if (!url || !UrlCleaner.isSafeHttpUrl(url)) {
      if (badge) {
        badge.textContent = '非网页';
        badge.classList.remove('active');
      }
      if (output) output.textContent = '切换到普通 http / https 网页后可实时预览并复制清爽链接';
      if (chipsBox) chipsBox.innerHTML = '';
      if (btnCopy) btnCopy.disabled = true;
      return;
    }

    const res = UrlCleaner.cleanAndUnwrapUrl(url);
    const removed = Array.isArray(res.removedParams) ? res.removedParams : [];
    if (output) output.textContent = res.url;
    if (btnCopy) btnCopy.disabled = false;

    if (removed.length > 0 || res.unwrapped) {
      if (badge) {
        badge.textContent =
          removed.length > 0 ? `可去 ${removed.length} 项追踪` : '已解包中转';
        badge.classList.add('active');
      }
      if (chipsBox) {
        const pills = [];
        if (res.unwrapped) {
          pills.push('<span class="param-removed-pill">↪ 已直达原链</span>');
        }
        for (const p of removed) {
          pills.push(`<span class="param-removed-pill">− ${escapeHtml(p)}</span>`);
        }
        chipsBox.innerHTML = pills.join('');
      }
    } else {
      if (badge) {
        badge.textContent = '已清爽';
        badge.classList.remove('active');
      }
      if (chipsBox) {
        chipsBox.innerHTML = '<span class="param-clean-ok">✓ 当前网址很清爽，未检测到多余追踪参数</span>';
      }
    }
  }

  // -------------------- No-F12 Page Editor & Cookie Inspector --------------------

  function renderEditorControls() {
    const chk = $('chkDesignMode');
    const badge = $('editorEditBadge');
    const pickBtn = $('btnPickElement');
    const restricted = !activeTab || isRestrictedUrl(activeTab.url);
    if (chk) {
      chk.checked = Boolean(editorState.designMode);
      chk.disabled = restricted;
    }
    if (pickBtn) {
      pickBtn.disabled = restricted;
      pickBtn.textContent = editorState.pickerMode ? '⏹ 取消拾取模式' : '🎯 精准拾取元素改字 / 隐藏';
    }
    if (badge) {
      if (restricted) {
        badge.textContent = '受限页面';
        badge.classList.remove('active');
      } else if (editorState.designMode) {
        badge.textContent = '编辑中';
        badge.classList.add('active');
      } else if (editorState.editCount > 0) {
        badge.textContent = `已改动 ${editorState.editCount} 处`;
        badge.classList.add('active');
      } else {
        badge.textContent = '未修改';
        badge.classList.remove('active');
      }
    }
  }

  async function syncPageEditorState() {
    if (!activeTab || isRestrictedUrl(activeTab.url)) {
      editorState = { designMode: false, pickerMode: false, editCount: 0 };
      renderEditorControls();
      return;
    }
    try {
      const resp = await chrome.tabs.sendMessage(activeTab.id, { type: 'EDITOR_GET_STATE' });
      if (resp && resp.ok && resp.state) {
        editorState = resp.state;
      }
    } catch {
      editorState = { designMode: false, pickerMode: false, editCount: 0 };
    }
    renderEditorControls();
  }

  async function refreshTabCookies() {
    if (!activeTab || !activeTab.url || !/^https?:/i.test(activeTab.url)) {
      cookieData = { cookies: [], headerString: '', hostname: '', rootDomain: '' };
      renderCookieList();
      return;
    }
    const resp = await chrome.runtime.sendMessage({
      type: 'GET_TAB_COOKIES',
      url: activeTab.url
    }).catch(() => null);
    if (resp && resp.ok) {
      cookieData = resp;
    } else {
      cookieData = { cookies: [], headerString: '', hostname: '', rootDomain: '' };
    }
    renderCookieList();
  }

  function getFilteredCookies() {
    const q = cookieSearch.trim().toLowerCase();
    return (cookieData.cookies || []).filter((c) => {
      if (cookieFilter === 'auth' && !c.isAuthKey) return false;
      if (cookieFilter === 'httponly' && !c.httpOnly) return false;
      if (q) {
        const hay = `${c.name} ${c.value} ${c.domain}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderCookieList() {
    const listEl = $('cookieList');
    const countBadge = $('cookieCountBadge');
    if (!listEl || !countBadge) return;

    const total = (cookieData.cookies || []).length;
    const httpOnlyCnt = (cookieData.cookies || []).filter((c) => c.httpOnly).length;
    countBadge.textContent = httpOnlyCnt > 0 ? `${total} 条 · ${httpOnlyCnt} HttpOnly` : `${total} 条`;

    if (!activeTab || !activeTab.url || !/^https?:/i.test(activeTab.url)) {
      listEl.innerHTML = '<div class="setting-hint">请切换到普通 http / https 网页查看和管理 Cookie。</div>';
      return;
    }

    const filtered = getFilteredCookies();
    if (!filtered.length) {
      listEl.innerHTML = '<div class="setting-hint">当前筛选条件下暂无 Cookie。</div>';
      return;
    }

    listEl.innerHTML = filtered
      .map((c, idx) => {
        const expText = c.session
          ? '会话期'
          : c.expirationDate
          ? new Date(c.expirationDate * 1000).toLocaleDateString()
          : '持久';
        const valPreview = c.value.length > 180 ? `${c.value.slice(0, 180)}...` : c.value;
        return `
          <div class="cookie-item ${c.isAuthKey ? 'auth-key' : ''}" data-ck-idx="${idx}">
            <div class="cookie-top">
              <div class="cookie-name-wrap">
                <span class="cookie-name">${escapeHtml(c.name)}</span>
                ${c.isAuthKey ? '<span class="ck-tag auth">核心</span>' : ''}
                ${c.httpOnly ? '<span class="ck-tag http">HttpOnly</span>' : ''}
                ${c.secure ? '<span class="ck-tag sec">Secure</span>' : ''}
              </div>
              <div class="cookie-actions">
                <button class="text-action" data-ck-act="copy-kv" type="button" title="复制 name=value">复制</button>
                <button class="text-action" data-ck-act="edit" type="button" title="编辑此 Cookie">编辑</button>
                <button class="text-action" data-ck-act="delete" type="button" style="color:var(--accent-red);" title="删除">删</button>
              </div>
            </div>
            <div class="cookie-val" data-ck-act="copy-val" title="点击直接复制 Value">${escapeHtml(valPreview || '(空值)')}</div>
            <div class="cookie-meta">
              <span>${escapeHtml(c.domain)}${escapeHtml(c.path)}</span>
              <span>${escapeHtml(expText)}</span>
            </div>
          </div>
        `;
      })
      .join('');
  }

  function openCookieEditModal(existingCookie) {
    const isEdit = Boolean(existingCookie);
    $('cookieModalTitle').textContent = isEdit ? `编辑 Cookie · ${existingCookie.name}` : '导入或新增 Cookie';
    const body = $('cookieModalBody');
    const foot = $('cookieModalFooter');

    if (isEdit) {
      body.innerHTML = `
        <div class="form-field">
          <label class="form-label">名称 (Name)</label>
          <input id="ckEditName" class="search-input dt-input" type="text" value="${escapeHtml(existingCookie.name)}" />
        </div>
        <div class="form-field">
          <label class="form-label">值 (Value)</label>
          <textarea id="ckEditVal" class="form-textarea">${escapeHtml(existingCookie.value)}</textarea>
        </div>
        <div class="form-field">
          <label class="form-label">作用域 (Domain / Path)</label>
          <div class="replace-row">
            <input id="ckEditDomain" class="search-input dt-input" type="text" value="${escapeHtml(existingCookie.domain)}" />
            <input id="ckEditPath" class="search-input dt-input" type="text" value="${escapeHtml(existingCookie.path || '/')}" style="max-width:96px;" />
          </div>
        </div>
        <div class="form-check-row">
          <label><input id="ckEditHttpOnly" type="checkbox" ${existingCookie.httpOnly ? 'checked' : ''} /> HttpOnly</label>
          <label><input id="ckEditSecure" type="checkbox" ${existingCookie.secure ? 'checked' : ''} /> Secure</label>
        </div>
      `;
      foot.innerHTML = `
        <button id="ckModalCancel" class="btn" type="button">取消</button>
        <button id="ckModalSave" class="btn btn-primary" type="button">保存修改</button>
      `;
      $('ckModalCancel').addEventListener('click', closeCookieModal);
      $('ckModalSave').addEventListener('click', async () => {
        const resp = await chrome.runtime.sendMessage({
          type: 'SET_TAB_COOKIE',
          url: activeTab.url,
          cookie: {
            ...existingCookie,
            name: $('ckEditName').value.trim(),
            value: $('ckEditVal').value,
            domain: $('ckEditDomain').value.trim(),
            path: $('ckEditPath').value.trim() || '/',
            httpOnly: $('ckEditHttpOnly').checked,
            secure: $('ckEditSecure').checked
          }
        });
        if (resp && resp.ok) {
          closeCookieModal();
          await refreshTabCookies();
          showToast('Cookie 已保存生效');
        } else {
          showToast((resp && resp.error) || '保存失败');
        }
      });
    } else {
      body.innerHTML = `
        <div class="setting-hint">支持直接粘贴整段 <code>k1=v1; k2=v2</code> 字符串或 JSON，一键写入当前网站：</div>
        <textarea id="ckImportInput" class="form-textarea" placeholder="示例：web_session=040069...; a1=19abc...&#10;或粘贴 [{&quot;name&quot;:&quot;...&quot;,&quot;value&quot;:&quot;...&quot;}]"></textarea>
      `;
      foot.innerHTML = `
        <button id="ckModalCancel" class="btn" type="button">取消</button>
        <button id="ckModalImportBtn" class="btn btn-primary" type="button">一键导入当前网站</button>
      `;
      $('ckModalCancel').addEventListener('click', closeCookieModal);
      $('ckModalImportBtn').addEventListener('click', async () => {
        const rawText = $('ckImportInput').value;
        const resp = await chrome.runtime.sendMessage({
          type: 'IMPORT_TAB_COOKIES',
          url: activeTab.url,
          rawText
        });
        if (resp && resp.ok) {
          closeCookieModal();
          await refreshTabCookies();
          showToast(`成功写入 ${resp.imported} 条 Cookie${resp.failed ? `（${resp.failed} 条失败）` : ''}`);
        } else {
          showToast((resp && resp.error) || '导入失败');
        }
      });
    }

    cookieModal.classList.add('open');
  }

  function closeCookieModal() {
    cookieModal.classList.remove('open');
  }

  // -------------------- Data Sync --------------------

  async function refreshActiveTabAndMedia(triggerDomScan = false) {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const nextTab = tabs && tabs[0];
    const nextTabKey = nextTab ? `${nextTab.id}|${nextTab.url || ''}` : '';
    const tabChanged = Boolean(nextTabKey && nextTabKey !== lastSyncedPreviewTabKey);
    if (nextTab && (!activeTab || activeTab.id !== nextTab.id || activeTab.url !== nextTab.url)) {
      selectedKeys.clear();
      stopAllHoverVideoPreview();
    }
    activeTab = nextTab || null;
    activeHost = activeTab && activeTab.url ? getHostname(activeTab.url) : '';
    if (tabChanged) {
      lastSyncedPreviewTabKey = nextTabKey;
    }

    if (activeTab && activeTab.url) {
      hostPill.textContent = activeHost || activeTab.url;
      hostPill.title = activeTab.url;
    } else {
      hostPill.textContent = '未检测到活动标签页';
      hostPill.title = '';
    }

    renderUnlockDeck();

    if (!activeTab || isRestrictedUrl(activeTab.url)) {
      allItems = [];
      cookieData = { cookies: [], headerString: '', hostname: '', rootDomain: '' };
      editorState = { designMode: false, pickerMode: false, editCount: 0 };
      audioState = AudioProto.createDefaultTabAudioState(0);
      stopRecClock();
      updateToolboxRecordingIndicator();
      activeUaPresetId = 'default';
      renderMedia();
      return;
    }

    if (triggerDomScan) {
      await chrome.runtime.sendMessage({ type: 'REQUEST_DOM_RESCAN', tabId: activeTab.id }).catch(() => {});
      await new Promise((r) => setTimeout(r, 320));
    }

    const resp = await chrome.runtime.sendMessage({
      type: 'GET_TAB_MEDIA',
      tabId: activeTab.id
    }).catch(() => null);

    if (resp && resp.ok && Array.isArray(resp.items)) {
      allItems = resp.items;
      activeVideoSnapshot = resp.activeVideo || null;
    } else {
      allItems = [];
      activeVideoSnapshot = null;
    }
    // Sync DNR Referer rules BEFORE mounting <img> / <video> so covers & autoplay never hit 403
    if (activeTab && activeTab.url && allItems.length > 0) {
      await syncPreviewRefererRulesForItems(activeTab.url, allItems);
    }
    if (currentTab === 'devtools') {
      await Promise.all([
        syncPageEditorState(),
        refreshTabCookies(),
        syncTabAudioState(),
        syncTabUaState()
      ]);
      renderCleanLinkControls();
    }
    renderMedia();
  }

  // -------------------- Event Bindings --------------------

  function bindEvents() {
    btnTheme.addEventListener('click', async () => {
      const next = settings.theme === 'light' ? 'dark' : 'light';
      settings = await saveSettings({ ...settings, theme: next });
      applyTheme(next);
      await chrome.runtime.sendMessage({ type: 'SETTINGS_UPDATED' });
    });

    btnRescan.addEventListener('click', async () => {
      btnRescan.classList.add('spinning');
      await refreshActiveTabAndMedia(true);
      setTimeout(() => btnRescan.classList.remove('spinning'), 520);
      showToast(`扫描完成，共发现 ${allItems.length} 项媒体`);
    });

    btnSidePanel.addEventListener('click', async () => {
      const resp = await chrome.runtime.sendMessage({
        type: 'OPEN_SIDEPANEL',
        windowId: activeTab ? activeTab.windowId : undefined
      });
      if (resp && resp.ok) {
        window.close();
      } else {
        showToast((resp && resp.error) || '无法打开侧边栏');
      }
    });

    chkUnlockMaster.addEventListener('change', async () => {
      await commitUnlockChange({ enabled: chkUnlockMaster.checked });
      showToast(chkUnlockMaster.checked ? '已开启当前页解锁（右键/框选/复制）' : '已关闭当前页解锁');
    });

    document.querySelectorAll('[data-unlock-key]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const key = btn.dataset.unlockKey;
        const cur = resolveEffectiveUnlockRule(settings, activeHost);
        const nextVal = cur.enabled ? !cur[key] : true;
        await commitUnlockChange({ enabled: true, [key]: nextVal });
        showToast(`${btn.textContent}：${nextVal ? '已开启' : '已关闭'}`);
      });
    });

    btnGlobalUnlockChip.addEventListener('click', async () => {
      const next = !settings.globalUnlock;
      settings = await saveSettings({ ...settings, globalUnlock: next });
      renderUnlockDeck();
      renderSettingsView();
      await chrome.runtime.sendMessage({ type: 'SETTINGS_UPDATED' });
      showToast(next ? '已开启：所有网站默认自动解锁' : '已关闭全局自动解锁');
    });

    btnSettings.addEventListener('click', () => {
      if (currentTab === 'settings') {
        currentTab = lastNonSettingsTab || 'all';
        document.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === currentTab));
      } else {
        lastNonSettingsTab = currentTab;
        currentTab = 'settings';
        document.querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
      }
      renderMedia();
    });

    // Segmented tabs
    document.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        document.querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        currentTab = btn.dataset.tab;
        lastNonSettingsTab = currentTab;
        if (currentTab === 'video' || currentTab === 'image') {
          onlyAsset3d = false;
        }
        if (currentTab === 'devtools') {
          await Promise.all([
            syncPageEditorState(),
            refreshTabCookies(),
            syncTabAudioState(),
            syncTabUaState()
          ]);
          renderCleanLinkControls();
        }
        renderMedia();
      });
    });

    // Toolbox Sub-Pills Filter
    document.querySelectorAll('[data-tool-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        toolboxFilter = btn.dataset.toolFilter || 'all';
        applyToolboxFilter();
      });
    });

    // Card A: Pure Digital Tab Recorder & 600% Audio Booster / EQ
    $('btnRecAudio').addEventListener('click', async () => {
      if (!activeTab || isRestrictedUrl(activeTab.url)) {
        showToast('受限页面不支持标签页内录');
        return;
      }
      showToast('正在开启标签页纯数字音频内录...');
      const resp = await chrome.runtime
        .sendMessage({
          type: AudioProto.MSG.AUDIO_TAB_START_REC,
          tabId: activeTab.id,
          mode: 'audio',
          pageTitle: activeTab.title || '',
          pageUrl: activeTab.url || ''
        })
        .catch((err) => ({ ok: false, error: err && err.message }));
      if (resp && resp.ok && resp.state) {
        audioState = resp.state;
        renderAudioHubControls();
        showToast('纯音频内录已开始（无损采集标签页数字音轨）');
      } else {
        showToast((resp && resp.error) || '启动音频录制失败');
        await syncTabAudioState();
      }
    });

    $('btnRecVideo').addEventListener('click', async () => {
      if (!activeTab || isRestrictedUrl(activeTab.url)) {
        showToast('受限页面不支持标签页内录');
        return;
      }
      showToast('正在开启标签页音画同步录制...');
      const resp = await chrome.runtime
        .sendMessage({
          type: AudioProto.MSG.AUDIO_TAB_START_REC,
          tabId: activeTab.id,
          mode: 'video',
          pageTitle: activeTab.title || '',
          pageUrl: activeTab.url || ''
        })
        .catch((err) => ({ ok: false, error: err && err.message }));
      if (resp && resp.ok && resp.state) {
        audioState = resp.state;
        renderAudioHubControls();
        showToast('音画同步内录已开始');
      } else {
        showToast((resp && resp.error) || '启动音画录制失败');
        await syncTabAudioState();
      }
    });

    $('btnRecStop').addEventListener('click', async () => {
      if (!activeTab) return;
      showToast('正在封装并保存内录文件...');
      const resp = await chrome.runtime
        .sendMessage({
          type: AudioProto.MSG.AUDIO_TAB_STOP_REC,
          tabId: activeTab.id
        })
        .catch((err) => ({ ok: false, error: err && err.message }));
      if (resp && resp.state) {
        audioState = resp.state;
        renderAudioHubControls();
      } else {
        await syncTabAudioState();
      }
      if (resp && !resp.ok) {
        showToast(resp.error || '停止录制失败');
      }
    });

    $('rngGain').addEventListener('input', (e) => {
      scheduleAudioBoostSend({ gainPercent: Number(e.target.value) });
    });

    $('btnAudioReset').addEventListener('click', async () => {
      if (!activeTab || isRestrictedUrl(activeTab.url)) return;
      clearTimeout(audioBoostTimer);
      const resp = await chrome.runtime
        .sendMessage({
          type: AudioProto.MSG.AUDIO_TAB_RESET,
          tabId: activeTab.id
        })
        .catch((err) => ({ ok: false, error: err && err.message }));
      if (resp && resp.ok && resp.state) {
        audioState = resp.state;
        renderAudioHubControls();
        showToast('已恢复 100% 原声与平衡 EQ');
      } else {
        showToast((resp && resp.error) || '恢复原声失败');
      }
    });

    $('eqPresetChips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-eq-preset]');
      if (!btn || btn.disabled) return;
      const presetId = btn.dataset.eqPreset;
      const preset = AudioProto.EQ_PRESETS[presetId];
      if (!preset) return;
      scheduleAudioBoostSend({
        eqPreset: preset.id,
        bass: preset.bass,
        mid: preset.mid,
        treble: preset.treble
      });
      showToast(`EQ 已切换为：${preset.name}`);
    });

    $('rngEqBass').addEventListener('input', (e) => {
      scheduleAudioBoostSend({ eqPreset: 'custom', bass: Number(e.target.value) });
    });
    $('rngEqMid').addEventListener('input', (e) => {
      scheduleAudioBoostSend({ eqPreset: 'custom', mid: Number(e.target.value) });
    });
    $('rngEqTreble').addEventListener('input', (e) => {
      scheduleAudioBoostSend({ eqPreset: 'custom', treble: Number(e.target.value) });
    });

    // Card B: Per-Tab UA Spoofer
    $('uaPresetGrid').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-ua-preset]');
      if (!btn || btn.disabled) return;
      if (!activeTab || isRestrictedUrl(activeTab.url)) {
        showToast('当前受限页面不支持切换 UA');
        return;
      }
      const presetId = btn.dataset.uaPreset;
      const shouldReload = Boolean($('chkUaAutoReload') && $('chkUaAutoReload').checked);
      const resp = await chrome.runtime
        .sendMessage({
          type: 'SET_TAB_UA_PRESET',
          tabId: activeTab.id,
          presetId,
          reload: shouldReload
        })
        .catch((err) => ({ ok: false, error: err && err.message }));
      if (resp && resp.ok) {
        activeUaPresetId = resp.presetId;
        renderUaControls();
        const preset = UaPresets.getUaPreset(resp.presetId);
        showToast(
          preset.id === 'default'
            ? `已恢复原生浏览器${shouldReload ? '并刷新页面' : ''}`
            : `已伪装为 ${preset.shortLabel}${shouldReload ? '，正在刷新页面...' : ''}`
        );
      } else {
        showToast((resp && resp.error) || '切换 UA 失败');
      }
    });

    // Card C: External Redirect Auto-Bypass & Clean Link
    $('optAutoBypassRedirects').addEventListener('change', async (e) => {
      const checked = e.target.checked;
      settings = await saveSettings({ ...settings, autoBypassRedirects: checked });
      await chrome.runtime.sendMessage({ type: 'SETTINGS_UPDATED' });
      showToast(checked ? '已开启外链中转自动直达' : '已关闭外链中转自动直达');
    });

    $('optAutoCleanCopiedLinks').addEventListener('change', async (e) => {
      const checked = e.target.checked;
      settings = await saveSettings({ ...settings, autoCleanCopiedLinks: checked });
      await chrome.runtime.sendMessage({ type: 'SETTINGS_UPDATED' });
      showToast(checked ? '已开启复制网址自动去追踪' : '已关闭复制网址自动去追踪');
    });

    $('btnCopyCleanPageUrl').addEventListener('click', () => {
      if (!activeTab || !activeTab.url || !UrlCleaner.isSafeHttpUrl(activeTab.url)) {
        showToast('当前页面不是普通网址');
        return;
      }
      const res = UrlCleaner.cleanAndUnwrapUrl(activeTab.url);
      const cnt = res.removedParams ? res.removedParams.length : 0;
      copyText(
        res.url,
        cnt > 0 ? `已复制清爽链接（去除 ${cnt} 个追踪参数）` : '已复制当前页清爽链接'
      );
    });

    // Page Text Editor Controls
    $('chkDesignMode').addEventListener('change', async (e) => {
      if (!activeTab || isRestrictedUrl(activeTab.url)) return;
      const enabled = e.target.checked;
      try {
        const resp = await chrome.tabs.sendMessage(activeTab.id, { type: 'EDITOR_SET_DESIGN_MODE', enabled });
        if (resp && resp.state) editorState = resp.state;
        renderEditorControls();
        showToast(enabled ? '已开启自由改字：点网页文字即可直接修改' : '已退出自由改字模式');
      } catch {
        showToast('请先刷新一次网页再开启编辑');
      }
    });

    $('btnPickElement').addEventListener('click', async () => {
      if (!activeTab || isRestrictedUrl(activeTab.url)) return;
      const next = !editorState.pickerMode;
      try {
        const resp = await chrome.tabs.sendMessage(activeTab.id, { type: 'EDITOR_SET_PICKER_MODE', enabled: next });
        if (resp && resp.state) editorState = resp.state;
        renderEditorControls();
        if (next && !isSidePanel) {
          window.close();
        } else {
          showToast(next ? '已进入拾取模式，点击网页任意元素编辑' : '已取消拾取模式');
        }
      } catch {
        showToast('请先刷新一次网页后再拾取元素');
      }
    });

    $('btnRestoreText').addEventListener('click', async () => {
      if (!activeTab || isRestrictedUrl(activeTab.url)) return;
      try {
        const resp = await chrome.tabs.sendMessage(activeTab.id, { type: 'EDITOR_RESTORE_ALL' });
        if (resp && resp.state) editorState = resp.state;
        renderEditorControls();
        showToast('已还原全部网页文字与隐藏修改');
      } catch {
        showToast('当前页暂无可还原内容');
      }
    });

    $('btnFindReplace').addEventListener('click', async () => {
      if (!activeTab || isRestrictedUrl(activeTab.url)) return;
      const findStr = ($('inpFindText').value || '').trim();
      const repStr = $('inpReplaceText').value || '';
      if (!findStr) {
        showToast('请先输入要查找的文字');
        return;
      }
      try {
        const resp = await chrome.tabs.sendMessage(activeTab.id, {
          type: 'EDITOR_FIND_REPLACE',
          find: findStr,
          replace: repStr
        });
        if (resp && resp.state) editorState = resp.state;
        renderEditorControls();
        showToast(resp && resp.occurrences > 0 ? `已替换 ${resp.occurrences} 处文字` : '当前网页未找到该文字');
      } catch {
        showToast('请刷新网页后重试');
      }
    });

    // Cookie Inspector Controls
    $('btnRefreshCookies').addEventListener('click', async () => {
      await refreshTabCookies();
      showToast(`已刷新，共 ${(cookieData.cookies || []).length} 条 Cookie`);
    });

    $('btnCopyCookieHeader').addEventListener('click', () => {
      if (!cookieData.headerString) {
        showToast('当前网页暂无 Cookie 可复制');
        return;
      }
      copyText(cookieData.headerString, `已复制全部 ${(cookieData.cookies || []).length} 条 Cookie（含 HttpOnly）`);
    });

    $('btnCopyCookieJson').addEventListener('click', () => {
      const list = cookieData.cookies || [];
      if (!list.length) {
        showToast('当前网页暂无 Cookie 可复制');
        return;
      }
      copyText(JSON.stringify(list, null, 2), `已复制 ${list.length} 条 Cookie JSON`);
    });

    $('btnImportCookie').addEventListener('click', () => {
      if (!activeTab || !activeTab.url || !/^https?:/i.test(activeTab.url)) {
        showToast('请先切换到普通 http/https 网页');
        return;
      }
      openCookieEditModal(null);
    });

    $('cookieSearchInput').addEventListener('input', (e) => {
      cookieSearch = e.target.value;
      renderCookieList();
    });

    document.querySelectorAll('[data-ck-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('[data-ck-filter]').forEach((b) => b.classList.remove('on'));
        btn.classList.add('on');
        cookieFilter = btn.dataset.ckFilter;
        renderCookieList();
      });
    });

    $('cookieList').addEventListener('click', async (e) => {
      const actEl = e.target.closest('[data-ck-act]');
      const rowEl = e.target.closest('[data-ck-idx]');
      if (!actEl || !rowEl) return;
      const list = getFilteredCookies();
      const ck = list[Number(rowEl.dataset.ckIdx)];
      if (!ck) return;

      const act = actEl.dataset.ckAct;
      if (act === 'copy-val') {
        copyText(ck.value, `已复制 ${ck.name} 的值`);
      } else if (act === 'copy-kv') {
        copyText(`${ck.name}=${ck.value}`, `已复制 ${ck.name}=...`);
      } else if (act === 'edit') {
        openCookieEditModal(ck);
      } else if (act === 'delete') {
        const resp = await chrome.runtime.sendMessage({
          type: 'DELETE_TAB_COOKIE',
          url: activeTab.url,
          cookie: ck
        });
        if (resp && resp.ok) {
          await refreshTabCookies();
          showToast(`已删除 Cookie: ${ck.name}`);
        } else {
          showToast((resp && resp.error) || '删除失败');
        }
      }
    });

    $('cookieModalClose').addEventListener('click', closeCookieModal);
    cookieModal.addEventListener('click', (e) => {
      if (e.target === cookieModal) closeCookieModal();
    });

    searchInput.addEventListener('input', () => {
      searchQuery = searchInput.value;
      renderMedia();
    });

    sortSelect.addEventListener('change', () => {
      sortBy = sortSelect.value;
      renderMedia();
    });

    btnViewToggle.addEventListener('click', async () => {
      const next = settings.viewMode === 'list' ? 'grid' : 'list';
      settings = await saveSettings({ ...settings, viewMode: next });
      updateViewToggleIcon();
      renderMedia();
    });

    chipHideTiny.addEventListener('click', async () => {
      const next = !settings.hideTinyImages;
      settings = await saveSettings({ ...settings, hideTinyImages: next });
      chipHideTiny.classList.toggle('on', next);
      renderMedia();
    });

    chipHideSegments.addEventListener('click', () => {
      hideSegments = !hideSegments;
      chipHideSegments.classList.toggle('on', hideSegments);
      renderMedia();
    });

    chipOnlyAsset3d.addEventListener('click', () => {
      onlyAsset3d = !onlyAsset3d;
      if (onlyAsset3d && (currentTab === 'video' || currentTab === 'image')) {
        currentTab = 'exotic';
        lastNonSettingsTab = 'exotic';
        document.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === 'exotic'));
      }
      chipOnlyAsset3d.classList.toggle('on', onlyAsset3d);
      renderMedia();
    });

    if (chipDedupe) {
      chipDedupe.addEventListener('click', async () => {
        const next = !(settings.dedupeSimilarImages !== false);
        settings = await saveSettings({ ...settings, dedupeSimilarImages: next });
        syncHoverDownloadUi();
        renderMedia();
        showToast(next ? '已开启同图去重并优先下高清原图' : '已关闭去重，展示全部抓取原始条目');
      });
    }

    if (chipHoverDownload) {
      chipHoverDownload.addEventListener('click', async () => {
        const siteBlocked = Boolean(activeHost && settings.hoverDisabledHosts && settings.hoverDisabledHosts[activeHost]);
        if (siteBlocked) {
          const nextHosts = { ...(settings.hoverDisabledHosts || {}) };
          delete nextHosts[activeHost];
          settings = await saveSettings({ ...settings, showHoverDownload: true, hoverDisabledHosts: nextHosts });
          syncHoverDownloadUi();
          await chrome.runtime.sendMessage({ type: 'SETTINGS_UPDATED' });
          showToast(`已恢复 ${activeHost} 的网页悬停快捷下载框`);
          return;
        }
        const next = !Boolean(settings && settings.showHoverDownload);
        settings = await saveSettings({ ...settings, showHoverDownload: next });
        syncHoverDownloadUi();
        await chrome.runtime.sendMessage({ type: 'SETTINGS_UPDATED' });
        showToast(next ? '已开启网页图片/视频悬停快捷下载框' : '已关闭网页悬停快捷下载框');
      });
    }

    btnSelectAll.addEventListener('click', () => {
      const visible = getFilteredItems();
      const allSelected = visible.length > 0 && visible.every((i) => selectedKeys.has(i.key));
      if (allSelected) {
        visible.forEach((i) => selectedKeys.delete(i.key));
      } else {
        visible.forEach((i) => selectedKeys.add(i.key));
      }
      renderMedia();
    });

    btnClearList.addEventListener('click', async () => {
      if (!activeTab) return;
      await chrome.runtime.sendMessage({ type: 'CLEAR_TAB_MEDIA', tabId: activeTab.id });
      allItems = [];
      selectedKeys.clear();
      renderMedia();
      showToast('已清空当前页捕获记录');
    });

    // Delegated card / row clicks
    mediaContainer.addEventListener('click', (e) => {
      const actionEl = e.target.closest('[data-action]');
      const cardEl = e.target.closest('[data-key]');
      if (!actionEl || !cardEl) return;
      const key = cardEl.dataset.key;
      const item = currentRenderedItems.find((i) => i.key === key) || allItems.find((i) => i.key === key);
      if (!item) return;

      const action = actionEl.dataset.action;
      if (action === 'toggle-mute') {
        e.stopPropagation();
        const video = cardEl.querySelector('video.card-preview-video');
        if (video) {
          video.muted = !video.muted;
          actionEl.textContent = video.muted ? '🔇' : '🔊';
          actionEl.title = video.muted ? '点击开启预览声音' : '点击静音预览声音';
        }
      } else if (action === 'select') {
        e.stopPropagation();
        if (selectedKeys.has(key)) selectedKeys.delete(key);
        else selectedKeys.add(key);
        renderMedia();
      } else if (action === 'preview') {
        openLightbox(item);
      } else if (action === 'locate') {
        e.stopPropagation();
        locateItemInPage(item);
      } else if (action === 'download') {
        downloadItemOriginal(item);
      } else if (action === 'dash-merge') {
        openDashMergeModal(item);
      } else if (action === 'blob-stream') {
        const related = resolveRelatedStreamForBlob(item, allItems);
        if (related && related.kind === 'm3u8') {
          openRelatedM3u8FromBlob(item, related.item);
        } else {
          downloadItemOriginal(item);
        }
      } else if (action === 'to-png') {
        downloadItemConverted(item, 'png');
      } else if (action === 'm3u8') {
        const modalHeadTitle = m3u8Modal.querySelector('.modal-title');
        if (modalHeadTitle) modalHeadTitle.textContent = 'HLS 流媒体解析与合并下载';
        openM3u8Modal(item);
      } else if (action === 'copy') {
        copyText(item.originalUrl || item.url, '已复制媒体链接');
      }
    });

    // Batch actions
    $('btnBatchZip').addEventListener('click', async () => {
      const chosen = currentRenderedItems.filter((i) => selectedKeys.has(i.key));
      if (!chosen.length) return;
      await batchDownloadAsZip(chosen);
    });

    $('btnBatchCancel').addEventListener('click', () => {
      selectedKeys.clear();
      renderMedia();
    });

    $('btnBatchCopy').addEventListener('click', () => {
      const chosen = allItems.filter((i) => selectedKeys.has(i.key));
      const text = chosen.map((i) => i.url).join('\n');
      copyText(text, `已复制 ${chosen.length} 条链接`);
    });

    $('btnBatchDownload').addEventListener('click', async () => {
      const chosen = allItems.filter((i) => selectedKeys.has(i.key));
      if (!chosen.length) return;
      if (chosen.length === 1) {
        const only = chosen[0];
        if (isM3u8StreamItem(only)) {
          openM3u8Modal(only);
          return;
        }
        await downloadItemOriginal(only, 1);
        return;
      }
      showToast(`正在批量下载 ${chosen.length} 项...`);
      let started = 0;
      let skippedStreams = 0;
      for (let idx = 0; idx < chosen.length; idx++) {
        const cur = chosen[idx];
        if (isM3u8StreamItem(cur)) {
          skippedStreams++;
          continue;
        }
        const res = await downloadItemOriginal(cur, idx + 1, { batch: true });
        if (res && res.ok) started++;
        else if (res && res.skippedStream) skippedStreams++;
        await new Promise((r) => setTimeout(r, 180));
      }
      if (skippedStreams > 0) {
        showToast(`已启动 ${started} 项下载；另有 ${skippedStreams} 项流媒体需单独点击「合并下载」`, 4200);
      } else {
        showToast(`已发起 ${started} 项批量下载`);
      }
    });

    $('btnBatchPng').addEventListener('click', async () => {
      const chosen = allItems.filter((i) => selectedKeys.has(i.key) && i.category === 'image');
      if (!chosen.length) {
        showToast('所选项目中没有图片');
        return;
      }
      showToast(`正在批量转存 ${chosen.length} 张 PNG...`);
      for (let idx = 0; idx < chosen.length; idx++) {
        await downloadItemConverted(chosen[idx], 'png', idx + 1);
        await new Promise((r) => setTimeout(r, 220));
      }
    });

    // Settings controls — Smart Download Directory & Naming Template
    const commitDownloadTemplate = async (nextTpl, notify = false) => {
      const trimmed = String(nextTpl || '').trim() || DownloadPath.DEFAULT_DOWNLOAD_TEMPLATE;
      settings = await saveSettings({ ...settings, downloadTemplate: trimmed });
      renderSmartDownloadSettings();
      if (notify) showToast('智能下载模板已保存');
    };

    $('optUseSmartDownloadPath').addEventListener('change', async (e) => {
      const checked = e.target.checked;
      settings = await saveSettings({ ...settings, useSmartDownloadPath: checked });
      renderSmartDownloadSettings();
      showToast(checked ? '已开启智能分目录保存' : '已切换为平铺默认下载');
    });

    $('inpDownloadTemplate').addEventListener('input', (e) => {
      const val = e.target.value;
      const previewEl = $('dlTemplatePreview');
      if (previewEl && DownloadPath) {
        previewEl.textContent = DownloadPath.previewDownloadTemplate(val);
      }
      document.querySelectorAll('[data-dl-preset]').forEach((chip) => {
        const p = DownloadPath.PRESET_TEMPLATES.find((x) => x.id === chip.dataset.dlPreset);
        chip.classList.toggle('active', Boolean(p && p.template === val.trim()));
      });
      clearTimeout(dlTemplateSaveTimer);
      dlTemplateSaveTimer = setTimeout(() => commitDownloadTemplate(val, false), 260);
    });

    $('inpDownloadTemplate').addEventListener('change', (e) => {
      clearTimeout(dlTemplateSaveTimer);
      commitDownloadTemplate(e.target.value, false);
    });

    $('btnResetDownloadTemplate').addEventListener('click', async () => {
      const inp = $('inpDownloadTemplate');
      if (inp) inp.value = DownloadPath.DEFAULT_DOWNLOAD_TEMPLATE;
      await commitDownloadTemplate(DownloadPath.DEFAULT_DOWNLOAD_TEMPLATE, true);
    });

    $('dlPresetChips').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-dl-preset]');
      if (!btn) return;
      const preset = DownloadPath.PRESET_TEMPLATES.find((p) => p.id === btn.dataset.dlPreset);
      if (!preset) return;
      const inp = $('inpDownloadTemplate');
      if (inp) inp.value = preset.template;
      await commitDownloadTemplate(preset.template, false);
      showToast(`已应用模板：${preset.label}`);
    });

    $('dlPlaceholderChips').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-dl-token]');
      if (!btn) return;
      const token = btn.dataset.dlToken;
      const inp = $('inpDownloadTemplate');
      if (!inp || !token) return;
      const start = inp.selectionStart != null ? inp.selectionStart : inp.value.length;
      const end = inp.selectionEnd != null ? inp.selectionEnd : inp.value.length;
      const next = inp.value.slice(0, start) + token + inp.value.slice(end);
      inp.value = next;
      inp.focus();
      const caret = start + token.length;
      inp.setSelectionRange(caret, caret);
      const previewEl = $('dlTemplatePreview');
      if (previewEl) previewEl.textContent = DownloadPath.previewDownloadTemplate(next);
      await commitDownloadTemplate(next, false);
    });

    // Settings controls
    $('optCleanClipboard').addEventListener('change', async (e) => {
      const checked = e.target.checked;
      settings.globalRule.cleanClipboard = checked;
      settings = await saveSettings(settings);
      if (activeHost && !isRestrictedUrl(activeTab && activeTab.url)) {
        await commitUnlockChange({ cleanClipboard: checked });
      } else {
        await chrome.runtime.sendMessage({ type: 'SETTINGS_UPDATED' });
      }
      showToast(checked ? '已开启剪贴板净化' : '已关闭剪贴板净化');
    });

    $('optAggressive').addEventListener('change', async (e) => {
      const checked = e.target.checked;
      settings.globalRule.aggressive = checked;
      settings = await saveSettings(settings);
      if (activeHost && !isRestrictedUrl(activeTab && activeTab.url)) {
        await commitUnlockChange({ aggressive: checked });
      } else {
        await chrome.runtime.sendMessage({ type: 'SETTINGS_UPDATED' });
      }
      showToast(checked ? '已开启强力防劫持模式' : '已关闭强力防劫持模式');
    });

    $('optGlobalUnlock').addEventListener('change', async (e) => {
      settings = await saveSettings({ ...settings, globalUnlock: e.target.checked });
      renderUnlockDeck();
      await chrome.runtime.sendMessage({ type: 'SETTINGS_UPDATED' });
      showToast(e.target.checked ? '所有网站将默认自动解锁' : '已关闭全局自动解锁');
    });

    if (btnUnlockExpand) {
      btnUnlockExpand.addEventListener('click', () => {
        const currentlyOpen = !unlockDeck.classList.contains('collapsed');
        unlockChipsExpanded = !currentlyOpen;
        if (effectiveRule && effectiveRule.enabled && !unlockChipsExpanded) {
          unlockDeck.classList.add('collapsed');
          btnUnlockExpand.textContent = '选项 ▾';
          return;
        }
        renderUnlockDeck();
      });
    }

    $('optOpenSidePanelOnClick').addEventListener('change', async (e) => {
      const checked = e.target.checked;
      settings = await saveSettings({ ...settings, openSidePanelOnClick: checked });
      await chrome.runtime.sendMessage({ type: 'SETTINGS_UPDATED' });
      showToast(checked ? '已设为点击图标默认打开全高侧边栏' : '已切回点击图标打开 600px 气泡弹窗');
    });

    $('optFloatCapsule').addEventListener('change', async (e) => {
      settings = await saveSettings({ ...settings, showFloatCapsule: e.target.checked });
      await chrome.runtime.sendMessage({ type: 'SETTINGS_UPDATED' });
    });

    $('optHoverDownload').addEventListener('change', async (e) => {
      const next = e.target.checked;
      settings = await saveSettings({ ...settings, showHoverDownload: next });
      syncHoverDownloadUi();
      await chrome.runtime.sendMessage({ type: 'SETTINGS_UPDATED' });
      showToast(next ? '已开启网页图片/视频悬停快捷下载框' : '已关闭网页悬停快捷下载框');
    });

    const optHoverAutoplay = $('optHoverAutoplayVideo');
    if (optHoverAutoplay) {
      optHoverAutoplay.addEventListener('change', async (e) => {
        const next = e.target.checked;
        settings = await saveSettings({ ...settings, hoverAutoplayVideo: next });
        if (!next) stopAllHoverVideoPreview();
        showToast(next ? '已开启视频卡片悬停自动播放' : '已关闭视频卡片悬停自动播放');
      });
    }

    const optDedupe = $('optDedupeSimilarImages');
    if (optDedupe) {
      optDedupe.addEventListener('change', async (e) => {
        const next = e.target.checked;
        settings = await saveSettings({ ...settings, dedupeSimilarImages: next });
        syncHoverDownloadUi();
        renderMedia();
        showToast(next ? '已开启同图去重并自动升级高清原图' : '已关闭同图去重');
      });
    }

    const optSpaClear = $('optAutoClearOnSpaRoute');
    if (optSpaClear) {
      optSpaClear.addEventListener('change', async (e) => {
        const next = e.target.checked;
        settings = await saveSettings({ ...settings, autoClearOnSpaRoute: next });
        showToast(next ? '已开启单页切换作品自动清空旧列表' : '已关闭单页切换自动清空');
      });
    }

    $('optTinyThreshold').addEventListener('change', async (e) => {
      settings = await saveSettings({ ...settings, tinyThreshold: Number(e.target.value) || 64 });
      renderMedia();
    });

    // Modal closers & Lightbox keyboard navigation (←/→/Space/D/Esc)
    $('lbClose').addEventListener('click', closeLightbox);
    $('lbPrev').addEventListener('click', () => stepLightbox(-1));
    $('lbNext').addEventListener('click', () => stepLightbox(1));
    lightboxModal.addEventListener('click', (e) => {
      if (e.target === lightboxModal) closeLightbox();
    });

    document.addEventListener('keydown', (e) => {
      if (!lightboxModal.classList.contains('open')) return;
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeLightbox();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stepLightbox(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepLightbox(1);
      } else if (e.key === ' ' || e.code === 'Space') {
        const mediaEl = $('lbStage') && $('lbStage').querySelector('video, audio');
        if (mediaEl) {
          e.preventDefault();
          if (mediaEl.paused) mediaEl.play().catch(() => {});
          else mediaEl.pause();
        }
      } else if ((e.key === 'd' || e.key === 'D') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const curItem = currentRenderedItems[currentLightboxIndex];
        if (curItem) {
          e.preventDefault();
          downloadItemOriginal(curItem);
        }
      }
    });

    $('m3u8Close').addEventListener('click', closeM3u8Modal);
    m3u8Modal.addEventListener('click', (e) => {
      if (e.target === m3u8Modal) closeM3u8Modal();
    });

    const refreshMediaCountsSilently = async (tabId) => {
      if (tabId == null) return;
      const resp = await chrome.runtime
        .sendMessage({ type: 'GET_TAB_MEDIA', tabId })
        .catch(() => null);
      if (!activeTab || activeTab.id !== tabId) return;
      if (resp && resp.ok && Array.isArray(resp.items)) {
        allItems = resp.items;
        updateCounters();
      }
    };

    // Sync settings changes triggered from floating capsule or other panel views
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== 'local' || !changes || !changes[STORAGE_KEY]) return;
        const nextRaw = changes[STORAGE_KEY].newValue;
        if (!nextRaw) return;
        settings = mergeSettings(nextRaw);
        syncHoverDownloadUi();
        const optHoverAuto = $('optHoverAutoplayVideo');
        if (optHoverAuto) optHoverAuto.checked = settings.hoverAutoplayVideo !== false;
        if (settings.hoverAutoplayVideo === false) stopAllHoverVideoPreview();
        if (currentTab === 'settings') renderSettingsView();
      });
    }

    // Live updates from background service worker & offscreen audio hub
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg || !msg.type) return;
      if (msg.type === 'MEDIA_UPDATED' && activeTab && msg.tabId === activeTab.id) {
        if (currentTab === 'devtools' || currentTab === 'settings') {
          refreshMediaCountsSilently(activeTab.id);
        } else {
          // Coalesce bursty network updates so covers & hover playback stay rock-solid
          clearTimeout(mediaRefreshTimer);
          mediaRefreshTimer = setTimeout(() => {
            mediaRefreshTimer = null;
            refreshActiveTabAndMedia(false);
          }, 320);
        }
      } else if (msg.type === 'PAGE_EDITOR_STATE_CHANGED' && msg.state) {
        editorState = msg.state;
        if (currentTab === 'devtools') renderEditorControls();
      } else if (msg.type === AudioProto.MSG.AUDIO_STATE_CHANGED && activeTab && msg.tabId === activeTab.id && msg.state) {
        audioState = msg.state;
        updateToolboxRecordingIndicator();
        if (!audioState.recording) stopRecClock();
        if (currentTab === 'devtools') renderAudioHubControls();
      } else if (msg.type === AudioProto.MSG.AUDIO_REC_ERROR && activeTab && msg.tabId === activeTab.id) {
        showToast(`内录异常：${msg.error || '请重试'}`);
        syncTabAudioState();
      } else if (msg.type === 'AUDIO_RECORDING_SAVED' && activeTab && msg.tabId === activeTab.id) {
        showToast(`内录已保存：${msg.filename || '录音/录屏文件'}`);
      } else if (msg.type === AudioProto.MSG.M3U8_JOB_UPDATED) {
        if (Array.isArray(msg.jobs)) {
          bgM3u8Jobs = msg.jobs;
        }
        renderBgJobsBar();
        syncActiveM3u8ModalJobUI();
        if (msg.job && msg.job.status === 'completed' && !notifiedCompletedJobIds.has(msg.job.jobId)) {
          notifiedCompletedJobIds.add(msg.job.jobId);
          showToast(`后台流媒体已保存：${msg.job.filename || msg.job.title || '视频文件'}`, 3800);
        } else if (msg.job && msg.job.status === 'error' && !notifiedCompletedJobIds.has(msg.job.jobId)) {
          notifiedCompletedJobIds.add(msg.job.jobId);
          showToast(`后台合并失败：${msg.job.error || '请尝试复制 FFmpeg 命令'}`, 4200);
        }
      }
    });

    if (bgJobsBar) {
      bgJobsBar.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-bg-job-act]');
        if (!btn) return;
        const act = btn.dataset.bgJobAct;
        const jobId = btn.dataset.jobId;
        if (!jobId) return;
        if (act === 'cancel') {
          const res = await chrome.runtime
            .sendMessage({ type: AudioProto.MSG.M3U8_BG_CANCEL, jobId })
            .catch(() => null);
          if (res && Array.isArray(res.jobs)) {
            bgM3u8Jobs = res.jobs;
            renderBgJobsBar();
            syncActiveM3u8ModalJobUI();
          }
          showToast('已取消后台合并下载');
        } else if (act === 'dismiss') {
          const res = await chrome.runtime
            .sendMessage({ type: AudioProto.MSG.M3U8_BG_DISMISS_JOB, jobId })
            .catch(() => null);
          if (res && Array.isArray(res.jobs)) {
            bgM3u8Jobs = res.jobs;
            renderBgJobsBar();
          }
        }
      });
    }

    window.addEventListener('unload', () => {
      stopAllHoverVideoPreview();
      clearTimeout(mediaRefreshTimer);
      stopRecClock();
      clearTimeout(audioBoostTimer);
      clearTimeout(dlTemplateSaveTimer);
      if (videoCardObserver) {
        try {
          videoCardObserver.disconnect();
        } catch {}
      }
      if (AssetPreviewer && typeof AssetPreviewer.destroyAssetPreview === 'function') {
        AssetPreviewer.destroyAssetPreview($('lbStage'));
      }
    });

    // SidePanel automatically follows tab switches!
    if (isSidePanel && chrome.tabs) {
      chrome.tabs.onActivated.addListener(async () => {
        await refreshActiveTabAndMedia(false);
        if (currentTab !== 'devtools' && activeTab && !isRestrictedUrl(activeTab.url)) {
          syncTabAudioState();
        }
      });
      chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
        if (activeTab && tabId === activeTab.id && (changeInfo.status === 'complete' || changeInfo.url)) {
          refreshActiveTabAndMedia(false);
        }
      });
    }
  }

  function updateViewToggleIcon() {
    const icon = $('viewIcon');
    if (!icon) return;
    icon.innerHTML = settings.viewMode === 'list'
      ? '<rect x="3" y="3" width="7" height="7" rx="1"></rect><rect x="14" y="3" width="7" height="7" rx="1"></rect><rect x="3" y="14" width="7" height="7" rx="1"></rect><rect x="14" y="14" width="7" height="7" rx="1"></rect>'
      : '<line x1="8" y1="6" x2="21" y2="6"></line><line x1="8" y1="12" x2="21" y2="12"></line><line x1="8" y1="18" x2="21" y2="18"></line><line x1="3" y1="6" x2="3.01" y2="6"></line><line x1="3" y1="12" x2="3.01" y2="12"></line><line x1="3" y1="18" x2="3.01" y2="18"></line>';
  }

  async function boot() {
    settings = await loadSettings();
    applyTheme(settings.theme);
    chipHideTiny.classList.toggle('on', Boolean(settings.hideTinyImages));
    chipHideSegments.classList.toggle('on', hideSegments);
    syncHoverDownloadUi();
    updateViewToggleIcon();
    bindEvents();
    await refreshActiveTabAndMedia(true);
    await syncBgM3u8Jobs();
    if (activeTab && !isRestrictedUrl(activeTab.url)) {
      await Promise.all([syncTabAudioState(), syncTabUaState()]);
    }
  }

  boot().catch(() => {});
})();
