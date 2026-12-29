/* ==========================================================================
   Lumina Sniffer — Per-Tab User-Agent Presets & MV3 DNR Session Rule Builder
   Feature 5: Single-Tab UA Spoofing (HTTP Headers via DNR + Navigator Sync)
   ========================================================================== */
(function (root) {
  'use strict';

  const SPOOF_STORAGE_KEY = '__LUMINA_UA_SPOOF__';
  const RULE_ID_BASE = 10000;
  const RULE_ID_MOD = 80000;

  const DNR_RESOURCE_TYPES = [
    'main_frame',
    'sub_frame',
    'xmlhttprequest',
    'media',
    'image',
    'script',
    'stylesheet',
    'other'
  ];

  const CHROMIUM_CLIENT_HINT_HEADERS = [
    'Sec-CH-UA',
    'Sec-CH-UA-Mobile',
    'Sec-CH-UA-Platform',
    'Sec-CH-UA-Platform-Version',
    'Sec-CH-UA-Full-Version-List',
    'Sec-CH-UA-Model',
    'Sec-CH-UA-Arch'
  ];

  const UA_PRESETS = [
    {
      id: 'default',
      label: '原生浏览器',
      shortLabel: '原生',
      badge: 'DEFAULT',
      userAgent: '',
      platform: '',
      vendor: '',
      maxTouchPoints: 0,
      secChUa: null,
      secChUaMobile: null,
      secChUaPlatform: null,
      isMobile: false,
      uaDataBrands: null,
      uaDataPlatform: '',
      uaDataPlatformVersion: '',
      uaDataModel: ''
    },
    {
      id: 'iphone_safari',
      label: 'iPhone 16 Pro · iOS 18 Safari',
      shortLabel: 'iPhone',
      badge: 'iOS 18',
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
      vendor: 'Apple Computer, Inc.',
      maxTouchPoints: 5,
      secChUa: null,
      secChUaMobile: null,
      secChUaPlatform: null,
      isMobile: true,
      uaDataBrands: [],
      uaDataPlatform: 'iOS',
      uaDataPlatformVersion: '18.3.0',
      uaDataModel: 'iPhone'
    },
    {
      id: 'android_chrome',
      label: 'Android 15 · Chrome Mobile',
      shortLabel: 'Android',
      badge: 'AND 15',
      userAgent:
        'Mozilla/5.0 (Linux; Android 15; Pixel 9 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.6998.135 Mobile Safari/537.36',
      platform: 'Linux armv81',
      vendor: 'Google Inc.',
      maxTouchPoints: 5,
      secChUa: '"Chromium";v="134", "Not:A-Brand";v="24", "Google Chrome";v="134"',
      secChUaMobile: '?1',
      secChUaPlatform: '"Android"',
      isMobile: true,
      uaDataBrands: [
        { brand: 'Chromium', version: '134' },
        { brand: 'Not:A-Brand', version: '24' },
        { brand: 'Google Chrome', version: '134' }
      ],
      uaDataPlatform: 'Android',
      uaDataPlatformVersion: '15.0.0',
      uaDataModel: 'Pixel 9 Pro'
    },
    {
      id: 'wechat_ios',
      label: '微信内置浏览器 · iOS',
      shortLabel: '微信 iOS',
      badge: 'WX iOS',
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.56(0x18003830) NetType/WIFI Language/zh_CN',
      platform: 'iPhone',
      vendor: 'Apple Computer, Inc.',
      maxTouchPoints: 5,
      secChUa: null,
      secChUaMobile: null,
      secChUaPlatform: null,
      isMobile: true,
      uaDataBrands: [],
      uaDataPlatform: 'iOS',
      uaDataPlatformVersion: '18.3.0',
      uaDataModel: 'iPhone'
    },
    {
      id: 'wechat_android',
      label: '微信内置浏览器 · Android',
      shortLabel: '微信安卓',
      badge: 'WX AND',
      userAgent:
        'Mozilla/5.0 (Linux; Android 15; Pixel 9 Pro Build/AP3A.241105.008; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/134.0.6998.135 Mobile Safari/537.36 XWEB/1340055 MMWEBSDK/20250201 MicroMessenger/8.0.56.2800(0x28003859) WeChat/arm64 Weixin NetType/WIFI Language/zh_CN ABI/arm64',
      platform: 'Linux armv81',
      vendor: 'Google Inc.',
      maxTouchPoints: 5,
      secChUa: '"Chromium";v="134", "Not:A-Brand";v="24", "Android WebView";v="134"',
      secChUaMobile: '?1',
      secChUaPlatform: '"Android"',
      isMobile: true,
      uaDataBrands: [
        { brand: 'Chromium', version: '134' },
        { brand: 'Not:A-Brand', version: '24' },
        { brand: 'Android WebView', version: '134' }
      ],
      uaDataPlatform: 'Android',
      uaDataPlatformVersion: '15.0.0',
      uaDataModel: 'Pixel 9 Pro'
    },
    {
      id: 'googlebot',
      label: 'Googlebot 桌面爬虫',
      shortLabel: 'Googlebot',
      badge: 'BOT',
      userAgent:
        'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      platform: 'Linux x86_64',
      vendor: 'Google Inc.',
      maxTouchPoints: 0,
      secChUa: null,
      secChUaMobile: null,
      secChUaPlatform: null,
      isMobile: false,
      uaDataBrands: [],
      uaDataPlatform: 'Linux',
      uaDataPlatformVersion: '',
      uaDataModel: ''
    }
  ];

  const UA_PRESET_MAP = Object.create(null);
  for (const preset of UA_PRESETS) {
    UA_PRESET_MAP[preset.id] = preset;
  }

  function getUaPreset(presetId) {
    if (typeof presetId !== 'string') return UA_PRESET_MAP.default;
    return UA_PRESET_MAP[presetId] || UA_PRESET_MAP.default;
  }

  /**
   * Compute a collision-free positive integer DNR session rule ID for a tabId.
   * Range: [10000, 89999].
   */
  function computeTabUaRuleId(tabId) {
    const num = Number(tabId);
    if (!Number.isFinite(num) || num < 0) {
      throw new RangeError(`Invalid tabId for DNR rule ID: ${tabId}`);
    }
    const normalized = Math.trunc(num);
    return RULE_ID_BASE + (normalized % RULE_ID_MOD);
  }

  /**
   * Build a Chrome MV3 declarativeNetRequest session rule strictly scoped
   * to a single tabId. Returns null for the 'default' preset (meaning remove rule).
   *
   * @param {number} tabId
   * @param {number|undefined|null} ruleId
   * @param {string} presetId
   * @returns {object|null}
   */
  function buildTabUaDnrRule(tabId, ruleId, presetId) {
    const numTabId = Number(tabId);
    if (!Number.isInteger(numTabId) || numTabId < 0) {
      throw new RangeError(`Invalid tabId for DNR rule: ${tabId}`);
    }

    const preset = getUaPreset(presetId);
    if (!preset || preset.id === 'default' || !preset.userAgent) {
      return null;
    }

    const resolvedRuleId =
      Number.isInteger(ruleId) && ruleId > 0 ? ruleId : computeTabUaRuleId(numTabId);

    const requestHeaders = [
      {
        header: 'User-Agent',
        operation: 'set',
        value: preset.userAgent
      }
    ];

    if (preset.secChUa) {
      requestHeaders.push({
        header: 'Sec-CH-UA',
        operation: 'set',
        value: preset.secChUa
      });
      if (preset.secChUaMobile) {
        requestHeaders.push({
          header: 'Sec-CH-UA-Mobile',
          operation: 'set',
          value: preset.secChUaMobile
        });
      }
      if (preset.secChUaPlatform) {
        requestHeaders.push({
          header: 'Sec-CH-UA-Platform',
          operation: 'set',
          value: preset.secChUaPlatform
        });
      }
    } else {
      // Remove desktop Chromium Client Hints so Safari / iOS / Googlebot spoofing
      // never leaks Windows/Chrome Sec-CH-UA headers.
      for (const headerName of CHROMIUM_CLIENT_HINT_HEADERS) {
        requestHeaders.push({
          header: headerName,
          operation: 'remove'
        });
      }
    }

    return {
      id: resolvedRuleId,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders
      },
      condition: {
        tabIds: [numTabId],
        resourceTypes: [...DNR_RESOURCE_TYPES]
      }
    };
  }

  /**
   * Produce a minimal JSON-serializable payload suitable for writing into
   * sessionStorage['__LUMINA_UA_SPOOF__'] (or window.name) before reload.
   * Returns null for 'default' (caller should remove the storage entry).
   */
  function serializePresetForTab(presetId) {
    const preset = getUaPreset(presetId);
    if (!preset || preset.id === 'default' || !preset.userAgent) {
      return null;
    }
    return {
      __luminaUaSpoof: true,
      id: preset.id,
      userAgent: preset.userAgent,
      platform: preset.platform,
      vendor: preset.vendor,
      maxTouchPoints: preset.maxTouchPoints,
      isMobile: preset.isMobile,
      secChUa: preset.secChUa,
      secChUaMobile: preset.secChUaMobile,
      secChUaPlatform: preset.secChUaPlatform,
      uaDataBrands: preset.uaDataBrands ? preset.uaDataBrands.map((b) => ({ ...b })) : [],
      uaDataPlatform: preset.uaDataPlatform || '',
      uaDataPlatformVersion: preset.uaDataPlatformVersion || '',
      uaDataModel: preset.uaDataModel || ''
    };
  }

  const api = {
    SPOOF_STORAGE_KEY,
    DNR_RESOURCE_TYPES,
    UA_PRESETS,
    UA_PRESET_MAP,
    getUaPreset,
    computeTabUaRuleId,
    buildTabUaDnrRule,
    serializePresetForTab
  };

  root.LuminaUaPresets = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
