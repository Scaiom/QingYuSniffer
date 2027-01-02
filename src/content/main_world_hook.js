/* ==========================================================================
   Lumina Sniffer — Main World Hook (document_start, world: MAIN)
   1. Hooks URL.createObjectURL / MediaSource / fetch / XHR to expose blob & MSE media
   2. Protects native contextmenu / selectstart / copy / clipboard from hostile scripts
   ========================================================================== */
(function () {
  'use strict';

  if (window.__LUMINA_MAIN_HOOK_INSTALLED__) return;
  window.__LUMINA_MAIN_HOOK_INSTALLED__ = true;

  const CHANNEL = '__LUMINA_SNIFFER_BRIDGE__';

  let unlockRule = {
    enabled: false,
    contextMenu: true,
    selection: true,
    copy: true,
    cleanClipboard: true,
    pierceOverlays: false,
    aggressive: false
  };

  const mediaSourceMap = new WeakMap(); // MediaSource -> { blobUrl, codecs: Set }
  const reportedUrls = new Set();

  function postToIsolated(kind, payload) {
    try {
      window.postMessage({ channel: CHANNEL, direction: 'to-isolated', kind, payload }, '*');
    } catch {
      // Ignore postMessage restrictions in sandboxed iframes
    }
  }

  // Receive unlock rule updates from isolated content script
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.channel !== CHANNEL || data.direction !== 'to-main') return;
    if (data.kind === 'UNLOCK_RULE' && data.payload) {
      unlockRule = { ...unlockRule, ...data.payload };
      if (unlockRule.enabled) {
        clearInlineHandlers();
      }
    }
  });

  // -------------------- 1. Media Runtime Hooks --------------------

  // Hook URL.createObjectURL to catch blob: images, videos, and MediaSource streams
  const origCreateObjectURL = URL.createObjectURL;
  if (typeof origCreateObjectURL === 'function') {
    URL.createObjectURL = function (obj) {
      const url = origCreateObjectURL.apply(this, arguments);
      try {
        if (typeof MediaSource !== 'undefined' && obj instanceof MediaSource) {
          mediaSourceMap.set(obj, { blobUrl: url, codecs: new Set() });
          postToIsolated('HOOK_MEDIA', {
            url,
            category: 'video',
            format: 'MSE',
            ext: 'mp4',
            mime: 'video/mp4',
            exotic: true,
            isBlob: true,
            source: 'hook',
            mseCodecs: 'MediaSource 流媒体容器'
          });
        } else if (typeof Blob !== 'undefined' && obj instanceof Blob) {
          const mime = (obj.type || '').toLowerCase();
          const size = Number(obj.size || 0);
          if (
            mime.startsWith('video/') ||
            mime.startsWith('audio/') ||
            mime.startsWith('image/') ||
            mime.includes('mpegurl') ||
            mime.includes('dash+xml') ||
            (size >= 16384 && (mime === '' || mime === 'application/octet-stream'))
          ) {
            postToIsolated('HOOK_MEDIA', {
              url,
              mime,
              size,
              isBlob: true,
              exotic: true,
              source: 'hook'
            });
          }
        }
      } catch {
        // Never break host page
      }
      return url;
    };
  }

  // Hook MediaSource.prototype.addSourceBuffer to enrich MSE codec metadata
  if (typeof MediaSource !== 'undefined' && MediaSource.prototype && MediaSource.prototype.addSourceBuffer) {
    const origAddSourceBuffer = MediaSource.prototype.addSourceBuffer;
    MediaSource.prototype.addSourceBuffer = function (mimeType) {
      try {
        const entry = mediaSourceMap.get(this);
        if (entry && mimeType) {
          entry.codecs.add(String(mimeType));
          postToIsolated('HOOK_MEDIA', {
            url: entry.blobUrl,
            category: 'video',
            format: 'MSE',
            ext: mimeType.includes('webm') ? 'webm' : 'mp4',
            mime: String(mimeType).split(';')[0].trim(),
            exotic: true,
            isBlob: true,
            source: 'hook',
            mseCodecs: Array.from(entry.codecs).join(' + ')
          });
        }
      } catch {
        // Ignore
      }
      return origAddSourceBuffer.apply(this, arguments);
    };
  }

  function inspectNetworkUrl(url, mime) {
    if (!url || typeof url !== 'string' || reportedUrls.size > 400) return;
    if (reportedUrls.has(url)) return;
    const lower = url.toLowerCase();
    const lowerMime = (mime || '').toLowerCase();
    if (
      lowerMime.startsWith('video/') ||
      lowerMime.startsWith('audio/') ||
      lowerMime.startsWith('image/') ||
      lowerMime.includes('mpegurl') ||
      lowerMime.includes('dash+xml') ||
      /\.(m3u8|mpd|flv|f4v|mp4|webm|mov|mkv|mp3|m4a|flac|wav|aac|opus|avif|heic|heif|jxl|webp|awebp)(\?|$)/i.test(lower)
    ) {
      reportedUrls.add(url);
      postToIsolated('HOOK_MEDIA', {
        url,
        mime: lowerMime,
        source: 'hook'
      });
    }
  }

  // Non-destructive Fetch observer
  if (typeof window.fetch === 'function') {
    const origFetch = window.fetch;
    window.fetch = function (input, init) {
      let reqUrl = '';
      try {
        reqUrl = typeof input === 'string' ? input : (input && input.url) || '';
        if (reqUrl) reqUrl = new URL(reqUrl, location.href).href;
      } catch {
        reqUrl = '';
      }
      const promise = origFetch.apply(this, arguments);
      if (reqUrl) {
        promise.then((resp) => {
          try {
            if (resp && resp.ok) {
              const ct = resp.headers ? resp.headers.get('content-type') || '' : '';
              inspectNetworkUrl(resp.url || reqUrl, ct);
            }
          } catch {
            // Ignore
          }
        }).catch(() => {});
      }
      return promise;
    };
  }

  // Non-destructive XHR observer
  if (typeof XMLHttpRequest !== 'undefined' && XMLHttpRequest.prototype) {
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url) {
      try {
        this.__luminaUrl = new URL(String(url), location.href).href;
      } catch {
        this.__luminaUrl = String(url || '');
      }
      return origOpen.apply(this, arguments);
    };

    XMLHttpRequest.prototype.send = function () {
      try {
        this.addEventListener('readystatechange', function () {
          if (this.readyState === 2 || this.readyState === 4) {
            try {
              const ct = this.getResponseHeader('content-type') || '';
              inspectNetworkUrl(this.responseURL || this.__luminaUrl, ct);
            } catch {
              // Ignore
            }
          }
        });
      } catch {
        // Ignore
      }
      return origSend.apply(this, arguments);
    };
  }

  // Lightweight SPA route observer (pushState / replaceState / popstate)
  let lastSpaRouteSig = `${location.pathname}${location.search}`;
  function notifySpaRouteIfChanged() {
    try {
      const nextSig = `${location.pathname}${location.search}`;
      if (nextSig !== lastSpaRouteSig) {
        lastSpaRouteSig = nextSig;
        postToIsolated('SPA_ROUTE_CHANGED', { url: location.href });
      }
    } catch {
      // Ignore
    }
  }
  if (typeof history !== 'undefined' && history) {
    if (typeof history.pushState === 'function') {
      const origPushState = history.pushState;
      history.pushState = function () {
        const ret = origPushState.apply(this, arguments);
        notifySpaRouteIfChanged();
        return ret;
      };
    }
    if (typeof history.replaceState === 'function') {
      const origReplaceState = history.replaceState;
      history.replaceState = function () {
        const ret = origReplaceState.apply(this, arguments);
        notifySpaRouteIfChanged();
        return ret;
      };
    }
  }
  window.addEventListener('popstate', notifySpaRouteIfChanged, true);

  // -------------------- 2. Main World Unlocker Defenses --------------------

  const PROTECTED_BY_FLAG = {
    contextmenu: 'contextMenu',
    selectstart: 'selection',
    copy: 'copy',
    cut: 'copy',
    beforecopy: 'copy',
    dragstart: 'copy'
  };

  function isFormTextControl(target) {
    if (!target || typeof target !== 'object') return false;
    const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : '';
    return tag === 'INPUT' || tag === 'TEXTAREA';
  }

  function isEditableTarget(el) {
    if (!el || typeof el !== 'object') return false;
    if (isFormTextControl(el)) return true;
    if (el.isContentEditable) return true;
    if (typeof el.closest === 'function') {
      try {
        if (
          el.closest(
            'input, textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"], .CodeMirror, .monaco-editor, .ace_editor, .ProseMirror, .ql-editor, .tox-edit-area'
          )
        ) {
          return true;
        }
      } catch {
        // Ignore selector errors on non-element nodes
      }
    }
    return false;
  }

  function isEventGuarded(type) {
    if (!unlockRule.enabled) return false;
    const flag = PROTECTED_BY_FLAG[type];
    return Boolean(flag && unlockRule[flag]);
  }

  function clearInlineHandlers() {
    const props = [];
    if (unlockRule.contextMenu) props.push('oncontextmenu');
    if (unlockRule.selection) props.push('onselectstart');
    if (unlockRule.copy) props.push('oncopy', 'oncut', 'ondragstart');

    const targets = [window, document, document.documentElement, document.body];
    for (const t of targets) {
      if (!t) continue;
      for (const p of props) {
        try {
          if (t[p]) t[p] = null;
        } catch {
          // Ignore readonly properties
        }
      }
    }
  }

  // Intercept hostile addEventListener registrations when aggressive mode is active
  const origAddEventListener = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, listener, options) {
    const lowerType = String(type).toLowerCase();
    // Never intercept native form <input>/<textarea> select events
    if (lowerType === 'select' && isFormTextControl(this)) {
      return origAddEventListener.call(this, type, listener, options);
    }
    if (unlockRule.enabled && unlockRule.aggressive && isEventGuarded(lowerType)) {
      // Allow our own capture listeners by tagging via symbol, block site hostile ones
      if (!listener || !listener.__luminaInternal) {
        return undefined;
      }
    }
    return origAddEventListener.call(this, type, listener, options);
  };

  // High-priority capture phase handlers in MAIN world (runs before site scripts!)
  function makeGuardedHandler(eventName) {
    const fn = function (e) {
      if (!isEventGuarded(eventName)) return;
      if (eventName === 'copy') {
        if (unlockRule.cleanClipboard) {
          // Stop hostile site copy listeners from injecting copyright suffixes or blocking copy
          e.stopImmediatePropagation();
        }
        return;
      }
      e.stopImmediatePropagation();
    };
    fn.__luminaInternal = true;
    return fn;
  }

  ['contextmenu', 'selectstart', 'copy', 'cut', 'beforecopy', 'dragstart'].forEach((evt) => {
    origAddEventListener.call(window, evt, makeGuardedHandler(evt), true);
  });

  // Guard standard copy/select-all keyboard shortcuts against site keydown blockers
  const keydownGuard = function (e) {
    if (!unlockRule.enabled || !unlockRule.copy) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = (e.key || '').toLowerCase();
    // Preserve site's own Ctrl+S save shortcut inside editable inputs / rich-text / code editors
    if (mod && key === 's' && (isEditableTarget(e.target) || isEditableTarget(document.activeElement))) {
      return;
    }
    const isProtectedShortcut =
      (mod && (key === 'c' || key === 'x' || key === 'a' || key === 's')) ||
      (e.key === 'F12');
    if (isProtectedShortcut) {
      e.stopImmediatePropagation();
    }
  };
  keydownGuard.__luminaInternal = true;
  origAddEventListener.call(window, 'keydown', keydownGuard, true);

  // Guard right-button mousedown hijacks
  const mousedownGuard = function (e) {
    if (!unlockRule.enabled || !unlockRule.contextMenu) return;
    if (e.button === 2) {
      e.stopImmediatePropagation();
    }
  };
  mousedownGuard.__luminaInternal = true;
  origAddEventListener.call(window, 'mousedown', mousedownGuard, true);
})();
