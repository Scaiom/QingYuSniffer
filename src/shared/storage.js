/* ==========================================================================
   Lumina Sniffer — Settings & Per-Site Rule Storage Helper
   ========================================================================== */
(function (root) {
  'use strict';

  const STORAGE_KEY = 'lumina_settings_v1';

  const DEFAULT_UNLOCK_RULE = {
    enabled: false,
    contextMenu: true,
    selection: true,
    copy: true,
    cleanClipboard: true,
    pierceOverlays: false,
    aggressive: false
  };

  const DEFAULT_SETTINGS = {
    theme: 'dark', // 'dark' | 'light'
    viewMode: 'grid', // 'grid' | 'list'
    globalUnlock: false,
    globalRule: { ...DEFAULT_UNLOCK_RULE, enabled: true },
    siteRules: {}, // { [hostname]: UnlockRule }
    showFloatCapsule: true,
    showHoverDownload: true,
    hoverDisabledHosts: {}, // { [hostname]: true }
    hoverAutoplayVideo: true,
    dedupeSimilarImages: true,
    autoClearOnSpaRoute: false,
    openSidePanelOnClick: true,
    hideTinyImages: true,
    tinyThreshold: 64,
    defaultConvertExoticToPng: false,
    autoScanDom: true,
    downloadTemplate: '轻羽嗅探/{域名}/{页面标题}/{序号}_{宽}x{高}.{ext}',
    useSmartDownloadPath: true,
    autoBypassRedirects: true,
    autoCleanCopiedLinks: true
  };

  function getHostname(urlOrHost) {
    if (!urlOrHost) return '';
    try {
      if (urlOrHost.includes('://')) {
        const u = new URL(urlOrHost);
        return u.hostname || u.protocol.replace(':', '');
      }
      return urlOrHost;
    } catch {
      return '';
    }
  }

  function mergeSettings(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
      ...DEFAULT_SETTINGS,
      ...src,
      globalRule: {
        ...DEFAULT_SETTINGS.globalRule,
        ...(src.globalRule || {})
      },
      siteRules: {
        ...(src.siteRules || {})
      },
      hoverDisabledHosts: {
        ...(src.hoverDisabledHosts || {})
      }
    };
  }

  async function loadSettings() {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        const res = await chrome.storage.local.get(STORAGE_KEY);
        return mergeSettings(res[STORAGE_KEY]);
      }
    } catch {
      // Fallback to default in non-extension environments
    }
    return mergeSettings(null);
  }

  async function saveSettings(nextSettings) {
    const merged = mergeSettings(nextSettings);
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      await chrome.storage.local.set({ [STORAGE_KEY]: merged });
    }
    return merged;
  }

  function resolveEffectiveUnlockRule(settings, hostname) {
    const s = mergeSettings(settings);
    const host = getHostname(hostname);
    if (host && s.siteRules[host]) {
      return {
        ...DEFAULT_UNLOCK_RULE,
        ...s.siteRules[host],
        scope: 'site'
      };
    }
    if (s.globalUnlock) {
      return {
        ...DEFAULT_UNLOCK_RULE,
        ...s.globalRule,
        enabled: true,
        scope: 'global'
      };
    }
    return {
      ...DEFAULT_UNLOCK_RULE,
      enabled: false,
      scope: 'off'
    };
  }

  async function updateSiteRule(hostname, patch) {
    const settings = await loadSettings();
    const host = getHostname(hostname);
    if (!host) return settings;
    const prev = settings.siteRules[host] || { ...DEFAULT_UNLOCK_RULE };
    settings.siteRules[host] = { ...prev, ...patch };
    return saveSettings(settings);
  }

  const api = {
    STORAGE_KEY,
    DEFAULT_UNLOCK_RULE,
    DEFAULT_SETTINGS,
    getHostname,
    mergeSettings,
    loadSettings,
    saveSettings,
    resolveEffectiveUnlockRule,
    updateSiteRule
  };

  root.LuminaStorage = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
