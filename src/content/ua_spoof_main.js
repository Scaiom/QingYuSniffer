/* ==========================================================================
   Lumina Sniffer — Per-Tab Navigator UA Spoofer (MAIN world, document_start)
   Reads active preset from sessionStorage['__LUMINA_UA_SPOOF__'] (with safe
   window.name fallback) and overrides navigator properties cleanly before
   site scripts run.
   ========================================================================== */
(function () {
  'use strict';

  if (window.__LUMINA_UA_SPOOF_INSTALLED__) return;
  window.__LUMINA_UA_SPOOF_INSTALLED__ = true;

  const STORAGE_KEY = '__LUMINA_UA_SPOOF__';
  const WINDOW_NAME_PREFIX = '__LUMINA_UA_SPOOF__:';
  const CHANNEL = '__LUMINA_SNIFFER_BRIDGE__';

  // Compact built-in preset lookup in case the caller stored only a preset ID string
  const FALLBACK_PRESETS = {
    iphone_safari: {
      id: 'iphone_safari',
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
      vendor: 'Apple Computer, Inc.',
      maxTouchPoints: 5,
      isMobile: true,
      uaDataBrands: [],
      uaDataPlatform: 'iOS',
      uaDataPlatformVersion: '18.3.0',
      uaDataModel: 'iPhone'
    },
    android_chrome: {
      id: 'android_chrome',
      userAgent:
        'Mozilla/5.0 (Linux; Android 15; Pixel 9 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.6998.135 Mobile Safari/537.36',
      platform: 'Linux armv81',
      vendor: 'Google Inc.',
      maxTouchPoints: 5,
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
    wechat_ios: {
      id: 'wechat_ios',
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.56(0x18003830) NetType/WIFI Language/zh_CN',
      platform: 'iPhone',
      vendor: 'Apple Computer, Inc.',
      maxTouchPoints: 5,
      isMobile: true,
      uaDataBrands: [],
      uaDataPlatform: 'iOS',
      uaDataPlatformVersion: '18.3.0',
      uaDataModel: 'iPhone'
    },
    wechat_android: {
      id: 'wechat_android',
      userAgent:
        'Mozilla/5.0 (Linux; Android 15; Pixel 9 Pro Build/AP3A.241105.008; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/134.0.6998.135 Mobile Safari/537.36 XWEB/1340055 MMWEBSDK/20250201 MicroMessenger/8.0.56.2800(0x28003859) WeChat/arm64 Weixin NetType/WIFI Language/zh_CN ABI/arm64',
      platform: 'Linux armv81',
      vendor: 'Google Inc.',
      maxTouchPoints: 5,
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
    googlebot: {
      id: 'googlebot',
      userAgent:
        'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      platform: 'Linux x86_64',
      vendor: 'Google Inc.',
      maxTouchPoints: 0,
      isMobile: false,
      uaDataBrands: [],
      uaDataPlatform: 'Linux',
      uaDataPlatformVersion: '',
      uaDataModel: ''
    }
  };

  const OVERRIDDEN_PROPS = [
    'userAgent',
    'appVersion',
    'platform',
    'maxTouchPoints',
    'vendor',
    'userAgentData'
  ];

  function parseRawPreset(raw) {
    if (!raw) return null;
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (!trimmed || trimmed === 'default') return null;
      if (FALLBACK_PRESETS[trimmed]) return FALLBACK_PRESETS[trimmed];
      try {
        const parsed = JSON.parse(trimmed);
        return parseRawPreset(parsed);
      } catch {
        return null;
      }
    }
    if (typeof raw === 'object') {
      if (raw.id === 'default') return null;
      const fallback = raw.id && FALLBACK_PRESETS[raw.id] ? FALLBACK_PRESETS[raw.id] : null;
      const merged = fallback ? { ...fallback, ...raw } : { ...raw };
      if (!merged.userAgent || typeof merged.userAgent !== 'string') return null;
      return merged;
    }
    return null;
  }

  function readStoredPreset() {
    // 1. Primary: sessionStorage['__LUMINA_UA_SPOOF__']
    try {
      if (window.sessionStorage) {
        const raw = window.sessionStorage.getItem(STORAGE_KEY);
        if (raw) {
          // Explicit 'default' in sessionStorage always wins over any stale window.name
          return parseRawPreset(raw);
        }
      }
    } catch {
      // Sandboxed iframe / opaque origin
    }

    // 2. Fallback: window.name (survives cross-origin navigations within the same tab)
    try {
      if (typeof window.name === 'string' && window.name) {
        if (window.name.startsWith(WINDOW_NAME_PREFIX)) {
          const raw = window.name.slice(WINDOW_NAME_PREFIX.length);
          const parsed = parseRawPreset(raw);
          if (parsed) return parsed;
        } else if (window.name.startsWith('{') && window.name.includes('"__luminaUaSpoof"')) {
          const parsed = parseRawPreset(window.name);
          if (parsed && parsed.__luminaUaSpoof) return parsed;
        }
      }
    } catch {
      // Ignore
    }

    return null;
  }

  function buildSpoofedUserAgentData(preset) {
    const brands = Array.isArray(preset.uaDataBrands)
      ? preset.uaDataBrands.map((b) => Object.freeze({ brand: String(b.brand), version: String(b.version) }))
      : [];
    const mobile = Boolean(preset.isMobile);
    const platform =
      typeof preset.uaDataPlatform === 'string' && preset.uaDataPlatform
        ? preset.uaDataPlatform
        : preset.platform === 'iPhone'
          ? 'iOS'
          : preset.platform && preset.platform.includes('Android')
            ? 'Android'
            : 'Linux';
    const platformVersion = String(preset.uaDataPlatformVersion || '');
    const model = String(preset.uaDataModel || '');
    const chromeMatch = String(preset.userAgent || '').match(/Chrome\/([\d.]+)/);
    const uaFullVersion = chromeMatch ? chromeMatch[1] : '';
    const fullVersionList = brands.map((b) =>
      Object.freeze({
        brand: b.brand,
        version: uaFullVersion || `${b.version}.0.0.0`
      })
    );

    const highEntropyMap = {
      architecture: mobile ? 'arm' : 'x86',
      bitness: '64',
      brands,
      formFactors: [mobile ? 'Mobile' : 'Desktop'],
      fullVersionList,
      mobile,
      model,
      platform,
      platformVersion,
      uaFullVersion,
      wow64: false
    };

    const uaData = {
      get brands() {
        return brands.map((b) => ({ ...b }));
      },
      get mobile() {
        return mobile;
      },
      get platform() {
        return platform;
      },
      getHighEntropyValues(hints) {
        const result = {
          brands: brands.map((b) => ({ ...b })),
          mobile,
          platform
        };
        if (Array.isArray(hints)) {
          for (const hint of hints) {
            if (Object.prototype.hasOwnProperty.call(highEntropyMap, hint)) {
              const val = highEntropyMap[hint];
              result[hint] = Array.isArray(val) ? val.map((x) => (typeof x === 'object' ? { ...x } : x)) : val;
            }
          }
        }
        return Promise.resolve(result);
      },
      toJSON() {
        return {
          brands: brands.map((b) => ({ ...b })),
          mobile,
          platform
        };
      }
    };

    return Object.freeze(uaData);
  }

  const originalProtoDescriptors = new Map();
  const originalOwnDescriptors = new Map();

  function getNavigatorProto() {
    if (typeof Navigator !== 'undefined' && Navigator && Navigator.prototype) {
      return Navigator.prototype;
    }
    if (typeof navigator !== 'undefined' && navigator) {
      const proto = Object.getPrototypeOf(navigator);
      if (proto && proto !== Object.prototype) {
        return proto;
      }
    }
    return null;
  }

  function defineNavigatorProp(propName, getterFn) {
    if (typeof navigator === 'undefined' || !navigator) return;
    const navProto = getNavigatorProto();
    if (navProto) {
      try {
        if (!originalProtoDescriptors.has(propName)) {
          originalProtoDescriptors.set(
            propName,
            Object.getOwnPropertyDescriptor(navProto, propName) || null
          );
        }
        // Remove any own shadowing property on navigator instance so hasOwnProperty(navigator, prop) stays false
        if (Object.prototype.hasOwnProperty.call(navigator, propName)) {
          if (!originalOwnDescriptors.has(propName)) {
            originalOwnDescriptors.set(
              propName,
              Object.getOwnPropertyDescriptor(navigator, propName) || null
            );
          }
          try {
            delete navigator[propName];
          } catch {
            // Fall through if own property cannot be deleted
          }
        }
        Object.defineProperty(navProto, propName, {
          get: getterFn,
          configurable: true,
          enumerable: true
        });
        return;
      } catch {
        // Fallback to defining on navigator instance if prototype is non-configurable
      }
    }
    try {
      if (!originalOwnDescriptors.has(propName)) {
        originalOwnDescriptors.set(
          propName,
          Object.getOwnPropertyDescriptor(navigator, propName) || null
        );
      }
      Object.defineProperty(navigator, propName, {
        get: getterFn,
        configurable: true,
        enumerable: true
      });
    } catch {
      // Ignore non-configurable environments without throwing
    }
  }

  function restoreNavigatorDefaults() {
    if (typeof navigator === 'undefined' || !navigator) return;
    const navProto = getNavigatorProto();
    for (const prop of OVERRIDDEN_PROPS) {
      try {
        if (navProto && originalProtoDescriptors.has(prop)) {
          const origProtoDesc = originalProtoDescriptors.get(prop);
          if (origProtoDesc) {
            Object.defineProperty(navProto, prop, origProtoDesc);
          } else {
            delete navProto[prop];
          }
          originalProtoDescriptors.delete(prop);
        }
        if (originalOwnDescriptors.has(prop)) {
          const origOwnDesc = originalOwnDescriptors.get(prop);
          if (origOwnDesc) {
            Object.defineProperty(navigator, prop, origOwnDesc);
          } else if (Object.prototype.hasOwnProperty.call(navigator, prop)) {
            delete navigator[prop];
          }
          originalOwnDescriptors.delete(prop);
        } else if (Object.prototype.hasOwnProperty.call(navigator, prop)) {
          delete navigator[prop];
        }
      } catch {
        // Ignore
      }
    }
    try {
      window.__LUMINA_UA_SPOOF_ACTIVE__ = 'default';
    } catch {
      // Ignore
    }
  }

  function applyUaPreset(preset) {
    if (!preset || !preset.userAgent) {
      restoreNavigatorDefaults();
      return;
    }

    const ua = String(preset.userAgent);
    const appVersion = ua.replace(/^Mozilla\//i, '');
    const platform = typeof preset.platform === 'string' ? preset.platform : '';
    const vendor = typeof preset.vendor === 'string' ? preset.vendor : '';
    const maxTouchPoints =
      typeof preset.maxTouchPoints === 'number' && Number.isFinite(preset.maxTouchPoints)
        ? preset.maxTouchPoints
        : preset.isMobile
          ? 5
          : 0;

    defineNavigatorProp('userAgent', () => ua);
    defineNavigatorProp('appVersion', () => appVersion);
    if (platform) {
      defineNavigatorProp('platform', () => platform);
    }
    defineNavigatorProp('maxTouchPoints', () => maxTouchPoints);
    defineNavigatorProp('vendor', () => vendor);

    // Override navigator.userAgentData only if present on navigator
    if (typeof navigator !== 'undefined' && navigator && 'userAgentData' in navigator) {
      const spoofedUaData = buildSpoofedUserAgentData(preset);
      defineNavigatorProp('userAgentData', () => spoofedUaData);
    }

    try {
      window.__LUMINA_UA_SPOOF_ACTIVE__ = preset.id || 'custom';
    } catch {
      // Ignore
    }
  }

  // Apply synchronously at document_start before any host script executes
  const initialPreset = readStoredPreset();
  if (initialPreset) {
    applyUaPreset(initialPreset);
  }

  // Listen for live sync messages from isolated scripts / service worker bridge
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.channel !== CHANNEL || data.direction !== 'to-main') return;
    if (data.kind === 'UA_SPOOF_PRESET') {
      const next = parseRawPreset(data.payload);
      try {
        if (next) {
          const serialized = JSON.stringify({ __luminaUaSpoof: true, ...next });
          if (window.sessionStorage) window.sessionStorage.setItem(STORAGE_KEY, serialized);
        } else {
          if (window.sessionStorage) window.sessionStorage.removeItem(STORAGE_KEY);
          if (typeof window.name === 'string' && window.name.startsWith(WINDOW_NAME_PREFIX)) {
            window.name = '';
          }
        }
      } catch {
        // Ignore storage restrictions
      }
      applyUaPreset(next);
    }
  });
})();
