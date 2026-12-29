/* ==========================================================================
   Lumina Sniffer — Link Guardian (ISOLATED world, run_at: document_start)
   Feature 4:
   1. Auto-bypass external redirect jump pages via immediate location.replace
      (with loop protection and strict http/https XSS guard)
   2. Rewrite & unwrap jump-page <a href> clicks cleanly in capture phase
   3. Optional auto-clean copied standalone URLs when enabled
   ========================================================================== */
(function () {
  'use strict';

  if (window.__LUMINA_LINK_GUARDIAN_INSTALLED__) return;
  window.__LUMINA_LINK_GUARDIAN_INSTALLED__ = true;

  const cleaner = globalThis.LuminaUrlCleaner;
  const storage = globalThis.LuminaStorage;
  if (!cleaner) return;

  const {
    isSafeHttpUrl,
    unwrapRedirectUrl,
    unwrapRedirectUrlDetail,
    cleanTrackingUrl,
    cleanAndUnwrapUrl
  } = cleaner;

  const REDIRECT_GUARD_KEY = '__LUMINA_REDIRECT_GUARD__';
  const REDIRECT_LOOP_WINDOW_MS = 12000;
  const MAX_REDIRECTS_IN_WINDOW = 3;

  const state = {
    autoBypassRedirects: true,
    autoCleanCopiedLinks: false
  };

  function resolveSettings(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
      autoBypassRedirects:
        typeof src.autoBypassRedirects === 'boolean' ? src.autoBypassRedirects : true,
      autoCleanCopiedLinks:
        typeof src.autoCleanCopiedLinks === 'boolean' ? src.autoCleanCopiedLinks : false
    };
  }

  function isTopWindow() {
    try {
      return window.top === window;
    } catch {
      return false;
    }
  }

  // -------------------- Redirect Loop Protection --------------------

  function readRedirectHistory() {
    try {
      const raw = window.sessionStorage.getItem(REDIRECT_GUARD_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const now = Date.now();
      return parsed.filter(
        (entry) =>
          entry &&
          typeof entry.ts === 'number' &&
          now - entry.ts < REDIRECT_LOOP_WINDOW_MS
      );
    } catch {
      return [];
    }
  }

  function recordRedirectAttempt(fromUrl, toUrl) {
    try {
      const list = readRedirectHistory();
      list.push({ from: fromUrl, to: toUrl, ts: Date.now() });
      window.sessionStorage.setItem(REDIRECT_GUARD_KEY, JSON.stringify(list.slice(-8)));
    } catch {
      // Ignore sandboxed / opaque origin sessionStorage restrictions
    }
  }

  function shouldBlockRedirectLoop(fromUrl, toUrl) {
    const history = readRedirectHistory();
    if (history.length >= MAX_REDIRECTS_IN_WINDOW) return true;
    for (const item of history) {
      if (item.from === fromUrl || item.to === fromUrl || item.from === toUrl) {
        return true;
      }
    }
    return false;
  }

  // -------------------- Document-Start Jump Page Bypass --------------------

  function tryBypassCurrentJumpPage() {
    if (!state.autoBypassRedirects) return false;
    if (!isTopWindow()) return false;

    const currentHref = location.href;
    if (!isSafeHttpUrl(currentHref)) return false;

    const detail = unwrapRedirectUrlDetail(currentHref);
    if (!detail.unwrapped || detail.blockedUnsafe) return false;

    const rawTarget = unwrapRedirectUrl(currentHref);
    if (!isSafeHttpUrl(rawTarget) || rawTarget === currentHref) return false;

    const cleanedTarget = cleanTrackingUrl(rawTarget).url;
    const finalTarget = isSafeHttpUrl(cleanedTarget) ? cleanedTarget : rawTarget;
    if (finalTarget === currentHref) return false;

    if (shouldBlockRedirectLoop(currentHref, finalTarget)) {
      return false;
    }

    recordRedirectAttempt(currentHref, finalTarget);
    try {
      location.replace(finalTarget);
      return true;
    } catch {
      return false;
    }
  }

  // -------------------- Anchor Link Unwrap & Rewrite --------------------

  function findAnchorFromEvent(event) {
    if (!event) return null;
    if (typeof event.composedPath === 'function') {
      const path = event.composedPath();
      for (const node of path) {
        if (node && node.nodeType === 1 && node.tagName === 'A' && node.hasAttribute('href')) {
          return node;
        }
      }
    }
    const target = event.target;
    if (target && typeof target.closest === 'function') {
      return target.closest('a[href]');
    }
    if (target && target.parentElement && typeof target.parentElement.closest === 'function') {
      return target.parentElement.closest('a[href]');
    }
    return null;
  }

  function rewriteAnchorIfJumpLink(anchor) {
    if (!anchor || !state.autoBypassRedirects) return null;
    const rawAttr = anchor.getAttribute('href');
    if (!rawAttr || rawAttr.startsWith('#') || /^(?:javascript|mailto|tel|data|vbscript):/i.test(rawAttr.trim())) {
      return null;
    }

    const resolvedHref = anchor.href;
    if (!isSafeHttpUrl(resolvedHref)) return null;

    const detail = unwrapRedirectUrlDetail(resolvedHref);
    if (!detail.unwrapped || detail.blockedUnsafe) return null;
    if (!isSafeHttpUrl(detail.url) || detail.url === resolvedHref) return null;

    const cleaned = cleanTrackingUrl(detail.url).url;
    const finalUrl = isSafeHttpUrl(cleaned) ? cleaned : detail.url;
    if (finalUrl === resolvedHref) return null;

    if (!anchor.dataset.luminaOrigHref) {
      anchor.dataset.luminaOrigHref = resolvedHref;
    }
    anchor.href = finalUrl;
    if (anchor.target === '_blank') {
      const relParts = new Set(
        (anchor.getAttribute('rel') || '')
          .split(/\s+/)
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
      );
      relParts.add('noopener');
      relParts.add('noreferrer');
      anchor.setAttribute('rel', Array.from(relParts).join(' '));
    }
    return finalUrl;
  }

  function restoreRewrittenAnchors() {
    try {
      const nodes = document.querySelectorAll('a[data-lumina-orig-href]');
      for (const a of nodes) {
        const orig = a.dataset.luminaOrigHref;
        if (orig) a.href = orig;
        delete a.dataset.luminaOrigHref;
      }
    } catch {
      // Ignore
    }
  }

  function onPointerOrClickCapture(event) {
    if (!state.autoBypassRedirects) return;
    if (event.defaultPrevented) return;
    const anchor = findAnchorFromEvent(event);
    if (!anchor) return;

    const alreadyRewritten = Boolean(anchor.dataset && anchor.dataset.luminaOrigHref);
    const rewritten = rewriteAnchorIfJumpLink(anchor);
    if (!rewritten && !alreadyRewritten) return;

    // On click of an external jump link, prevent hostile site click
    // trackers from hijacking or reverting the already-rewritten direct link.
    if (event.type === 'click') {
      event.stopPropagation();
    }
  }

  // -------------------- Optional Auto-Clean Copied URLs --------------------

  function onCopyCapture(event) {
    if (!state.autoCleanCopiedLinks) return;
    if (!event || !event.clipboardData) return;
    try {
      const sel = window.getSelection ? window.getSelection() : null;
      const selected = sel ? sel.toString().trim() : '';
      // Only touch clipboard if user strictly selected a single standalone http(s) URL
      if (!selected || /\s/.test(selected) || !isSafeHttpUrl(selected)) return;
      const res = cleanAndUnwrapUrl(selected);
      if (res.changed && !res.blockedUnsafe && isSafeHttpUrl(res.url)) {
        event.clipboardData.setData('text/plain', res.url);
        event.preventDefault();
      }
    } catch {
      // Never interfere with normal copying
    }
  }

  // -------------------- Settings & Message Handling --------------------

  function applySettings(patch) {
    const prevBypass = state.autoBypassRedirects;
    const next = resolveSettings({
      autoBypassRedirects:
        patch && typeof patch.autoBypassRedirects === 'boolean'
          ? patch.autoBypassRedirects
          : state.autoBypassRedirects,
      autoCleanCopiedLinks:
        patch && typeof patch.autoCleanCopiedLinks === 'boolean'
          ? patch.autoCleanCopiedLinks
          : state.autoCleanCopiedLinks
    });

    state.autoBypassRedirects = next.autoBypassRedirects;
    state.autoCleanCopiedLinks = next.autoCleanCopiedLinks;

    if (!state.autoBypassRedirects && prevBypass) {
      restoreRewrittenAnchors();
    } else if (state.autoBypassRedirects) {
      tryBypassCurrentJumpPage();
    }
  }

  function attachListeners() {
    document.addEventListener('click', onPointerOrClickCapture, true);
    document.addEventListener('auxclick', onPointerOrClickCapture, true);
    document.addEventListener('mousedown', onPointerOrClickCapture, true);
    window.addEventListener('contextmenu', onPointerOrClickCapture, true);
    window.addEventListener('copy', onCopyCapture, true);

    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
      chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (!msg || !msg.type) return false;
        if (msg.type === 'APPLY_LINK_GUARDIAN_SETTINGS') {
          applySettings(msg.settings || msg);
          sendResponse({ ok: true, settings: { ...state } });
          return true;
        }
        if (msg.type === 'GET_LINK_GUARDIAN_STATE') {
          sendResponse({ ok: true, settings: { ...state } });
          return true;
        }
        if (msg.type === 'GET_CLEAN_PAGE_URL') {
          sendResponse({ ok: true, ...cleanAndUnwrapUrl(location.href) });
          return true;
        }
        return false;
      });
    }

    if (
      typeof chrome !== 'undefined' &&
      chrome.storage &&
      chrome.storage.onChanged &&
      storage &&
      storage.STORAGE_KEY
    ) {
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== 'local') return;
        const entry = changes[storage.STORAGE_KEY];
        if (entry && entry.newValue) {
          applySettings(entry.newValue);
        }
      });
    }
  }

  async function init() {
    attachListeners();
    try {
      const loaded = storage && typeof storage.loadSettings === 'function'
        ? await storage.loadSettings()
        : null;
      const resolved = resolveSettings(loaded);
      state.autoBypassRedirects = resolved.autoBypassRedirects;
      state.autoCleanCopiedLinks = resolved.autoCleanCopiedLinks;
    } catch {
      // Keep safe defaults (true / false)
    }

    if (state.autoBypassRedirects) {
      tryBypassCurrentJumpPage();
    }
  }

  init().catch(() => {});
})();
