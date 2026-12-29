/* ==========================================================================
   Lumina Sniffer — Page Restriction Unlocker (ISOLATED world, document_start)
   Unlocks right-click, text selection, copy/cut, drag, and transparent overlays
   ========================================================================== */
(function () {
  'use strict';

  if (window.__LUMINA_UNLOCKER_INSTALLED__) return;
  window.__LUMINA_UNLOCKER_INSTALLED__ = true;

  const { loadSettings, resolveEffectiveUnlockRule } = globalThis.LuminaStorage;
  const CHANNEL = '__LUMINA_SNIFFER_BRIDGE__';
  const STYLE_ID = 'lumina-unlock-injected-style';

  let currentRule = {
    enabled: false,
    contextMenu: true,
    selection: true,
    copy: true,
    cleanClipboard: true,
    pierceOverlays: false,
    aggressive: false
  };

  const piercedElements = new Map(); // Element -> original pointerEvents inline value
  let overlayTimer = null;

  function syncRuleToMainWorld(rule) {
    try {
      window.postMessage(
        {
          channel: CHANNEL,
          direction: 'to-main',
          kind: 'UNLOCK_RULE',
          payload: rule
        },
        '*'
      );
    } catch {
      // Ignore
    }
  }

  function buildUnlockCss(rule) {
    if (!rule.enabled) return '';
    const chunks = [];
    if (rule.selection) {
      chunks.push(`
        html, body, body *, article, section, main, p, span, div, pre, code, td, th, li, h1, h2, h3, h4, h5, h6 {
          -webkit-user-select: text !important;
          -moz-user-select: text !important;
          -ms-user-select: text !important;
          user-select: text !important;
          -webkit-touch-callout: default !important;
        }
        button, input[type="button"], input[type="submit"], select {
          user-select: auto !important;
        }
      `);
    }
    if (rule.copy) {
      chunks.push(`
        img, video, picture {
          -webkit-user-drag: auto !important;
          pointer-events: auto !important;
        }
      `);
    }
    return chunks.join('\n');
  }

  function applyStyleToRoot(rootNode, cssText) {
    if (!rootNode) return;
    const existing = rootNode.querySelector ? rootNode.querySelector(`#${STYLE_ID}`) : null;
    if (!cssText) {
      if (existing) existing.remove();
      return;
    }
    if (existing) {
      if (existing.textContent !== cssText) existing.textContent = cssText;
      return;
    }
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = cssText;
    const mount = rootNode === document ? (document.head || document.documentElement) : rootNode;
    if (mount) mount.appendChild(style);
  }

  function applyUnlockStyles(rule) {
    const cssText = buildUnlockCss(rule);
    applyStyleToRoot(document, cssText);

    // Penetrate open ShadowRoots
    if (document.body) {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
      let node;
      let count = 0;
      while ((node = walker.nextNode()) && count < 1500) {
        count++;
        if (node.shadowRoot) {
          applyStyleToRoot(node.shadowRoot, cssText);
        }
      }
    }
  }

  function stripInlineAttributes(rule) {
    if (!rule.enabled || !document.documentElement) return;
    const attrs = [];
    if (rule.contextMenu) attrs.push('oncontextmenu');
    if (rule.selection) attrs.push('onselectstart', 'unselectable');
    if (rule.copy) attrs.push('oncopy', 'oncut', 'ondragstart');
    if (!attrs.length) return;

    const selector = attrs.map((a) => `[${a}]`).join(',');
    try {
      const nodes = document.querySelectorAll(selector);
      for (const el of nodes) {
        for (const a of attrs) {
          if (el.hasAttribute(a)) el.removeAttribute(a);
        }
      }
    } catch {
      // Ignore
    }
  }

  function restorePiercedOverlays() {
    for (const [el, prevVal] of piercedElements.entries()) {
      try {
        if (prevVal) el.style.setProperty('pointer-events', prevVal);
        else el.style.removeProperty('pointer-events');
        el.removeAttribute('data-lumina-pierced');
      } catch {
        // Element detached
      }
    }
    piercedElements.clear();
  }

  /**
   * Detect transparent anti-theft overlay shields placed directly over images/videos/text
   * and disable their pointer interception so users can select text or right-click real media.
   */
  function pierceTransparentOverlays() {
    if (!currentRule.enabled || !currentRule.pierceOverlays || !document.body) {
      restorePiercedOverlays();
      return;
    }

    const candidates = document.querySelectorAll('div, span, a, section');
    const maxScan = Math.min(candidates.length, 1200);

    for (let i = 0; i < maxScan; i++) {
      const el = candidates[i];
      if (el.id && el.id.startsWith('lumina-')) continue;
      if (piercedElements.has(el)) continue;

      const style = window.getComputedStyle(el);
      if (style.position !== 'absolute' && style.position !== 'fixed') continue;
      if (style.pointerEvents === 'none') continue;
      if (style.display === 'none' || style.visibility === 'hidden') continue;

      // Must be virtually empty (no readable text, no controls, no direct media inside)
      if ((el.textContent || '').trim().length > 0) continue;
      if (el.querySelector('img, video, canvas, svg, input, button, a, textarea')) continue;

      const rect = el.getBoundingClientRect();
      if (rect.width < 60 || rect.height < 60) continue;

      // Check visual transparency
      const opacity = parseFloat(style.opacity || '1');
      const bg = style.backgroundColor || '';
      const bgImg = style.backgroundImage || 'none';
      const isTransparentBg =
        opacity < 0.08 ||
        (bgImg === 'none' && (bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)' || /rgba\([^)]*,\s*0(\.0\d*)?\)/.test(bg)));

      if (!isTransparentBg) continue;

      // Confirm there is actual content (media or text block) underneath or sibling in same container
      const parent = el.parentElement;
      const hasProtectedSibling = parent && parent.querySelector('img, video, canvas, p, article, pre');
      const zIndex = parseInt(style.zIndex || '0', 10);
      if (hasProtectedSibling || zIndex >= 5) {
        piercedElements.set(el, el.style.getPropertyValue('pointer-events'));
        el.style.setProperty('pointer-events', 'none', 'important');
        el.setAttribute('data-lumina-pierced', '1');
      }
    }
  }

  function applyRule(rule) {
    currentRule = { ...currentRule, ...(rule || {}) };
    syncRuleToMainWorld(currentRule);
    applyUnlockStyles(currentRule);
    if (currentRule.enabled) {
      stripInlineAttributes(currentRule);
      if (currentRule.pierceOverlays) {
        pierceTransparentOverlays();
      } else {
        restorePiercedOverlays();
      }
    } else {
      restorePiercedOverlays();
    }

    // Inform float widget in same page
    window.dispatchEvent(new CustomEvent('lumina:unlock-state', { detail: currentRule }));
  }

  // Isolated-world backup capture listeners
  function attachBackupGuards() {
    window.addEventListener(
      'contextmenu',
      (e) => {
        if (currentRule.enabled && currentRule.contextMenu) {
          e.stopPropagation();
        }
      },
      true
    );
    window.addEventListener(
      'selectstart',
      (e) => {
        if (currentRule.enabled && currentRule.selection) {
          e.stopPropagation();
        }
      },
      true
    );
    window.addEventListener(
      'copy',
      (e) => {
        if (currentRule.enabled && currentRule.copy) {
          e.stopPropagation();
        }
      },
      true
    );
    window.addEventListener(
      'dragstart',
      (e) => {
        if (currentRule.enabled && currentRule.copy) {
          e.stopPropagation();
        }
      },
      true
    );
  }

  async function init() {
    attachBackupGuards();
    const settings = await loadSettings();
    const rule = resolveEffectiveUnlockRule(settings, location.href);
    applyRule(rule);

    const onDomReady = () => {
      if (currentRule.enabled) {
        applyUnlockStyles(currentRule);
        stripInlineAttributes(currentRule);
        if (currentRule.pierceOverlays) pierceTransparentOverlays();
      }
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', onDomReady, { once: true });
    } else {
      onDomReady();
    }

    // Re-check dynamic inline restrictions or overlays when DOM mutates
    const observer = new MutationObserver(() => {
      if (!currentRule.enabled) return;
      if (overlayTimer) return;
      overlayTimer = setTimeout(() => {
        overlayTimer = null;
        stripInlineAttributes(currentRule);
        if (currentRule.pierceOverlays) pierceTransparentOverlays();
      }, 650);
    });

    const startObserving = () => {
      if (document.documentElement) {
        observer.observe(document.documentElement, { childList: true, subtree: true });
      }
    };
    startObserving();
  }

  // Listen for live updates from popup / sidepanel / background
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return false;
    if (msg.type === 'APPLY_UNLOCK_RULE') {
      applyRule(msg.rule);
      sendResponse({ ok: true, rule: currentRule });
      return true;
    }
    if (msg.type === 'GET_UNLOCK_STATE') {
      sendResponse({ ok: true, rule: currentRule });
      return true;
    }
    return false;
  });

  // Expose helper for float widget
  window.__LUMINA_GET_UNLOCK_RULE__ = () => currentRule;

  init().catch(() => {});
})();
