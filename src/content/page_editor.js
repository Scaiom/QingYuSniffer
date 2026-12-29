/* ==========================================================================
   Lumina Sniffer — No-F12 Visual Page Text Editor & Element Picker
   1. Full-page direct editing (document.designMode) with instant undo/restore
   2. F12-style hover element picker: edit text, change style, hide element
   3. Safe text find & replace across the entire page with full restoration
   ========================================================================== */
(function () {
  'use strict';

  if (window !== window.top) return;
  if (window.__LUMINA_PAGE_EDITOR_INSTALLED__) return;
  window.__LUMINA_PAGE_EDITOR_INSTALLED__ = true;

  let designModeActive = false;
  let pickerActive = false;
  let hoveredEl = null;
  let selectedEl = null;

  // Snapshots for clean one-click restoration
  /** @type {Map<Text, string>} */
  const originalTextNodes = new Map();
  /** @type {Map<Element, { html: string, display: string, color: string, fontSize: string, contentEditable: string | null }>} */
  const originalElements = new Map();
  let editCount = 0;

  // Shadow DOM UI elements
  let uiHost = null;
  let shadow = null;
  let bannerEl = null;
  let bannerTextEl = null;
  let highlightEl = null;
  let highlightTagEl = null;
  let popBarEl = null;
  let popInputEl = null;

  function ensureUiMounted() {
    if (uiHost || !document.body) return;
    uiHost = document.createElement('div');
    uiHost.id = 'lumina-editor-host';
    uiHost.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
    shadow = uiHost.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = `
      * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei UI", sans-serif; }
      .banner {
        position: fixed;
        top: 16px;
        left: 50%;
        transform: translateX(-50%) translateY(-12px);
        display: none;
        align-items: center;
        gap: 8px;
        padding: 7px 10px 7px 14px;
        border-radius: 999px;
        background: rgba(16, 16, 22, 0.88);
        border: 1px solid rgba(255, 255, 255, 0.18);
        box-shadow: 0 14px 36px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.24);
        backdrop-filter: blur(18px) saturate(180%);
        color: #f5f5f7;
        font-size: 12px;
        font-weight: 600;
        pointer-events: auto;
        user-select: none;
        transition: transform 0.22s cubic-bezier(0.32, 0.72, 0, 1), opacity 0.2s ease;
        opacity: 0;
      }
      .banner.visible {
        display: inline-flex;
        opacity: 1;
        transform: translateX(-50%) translateY(0);
      }
      .dot {
        width: 8px; height: 8px; border-radius: 50%;
        background: #30d158;
        box-shadow: 0 0 10px #30d158;
      }
      .dot.picker {
        background: #0a84ff;
        box-shadow: 0 0 10px #0a84ff;
      }
      .b-btn {
        appearance: none;
        border: 1px solid rgba(255, 255, 255, 0.16);
        background: rgba(255, 255, 255, 0.1);
        color: #f5f5f7;
        font-size: 11px;
        font-weight: 600;
        padding: 4px 9px;
        border-radius: 999px;
        cursor: pointer;
        transition: all 0.15s ease;
      }
      .b-btn:hover { background: rgba(255, 255, 255, 0.2); }
      .b-btn.danger { background: rgba(255, 69, 58, 0.22); border-color: rgba(255, 69, 58, 0.45); color: #ff6961; }
      .b-btn.primary { background: linear-gradient(135deg, #0a84ff, #5e5ce6); border-color: transparent; color: #fff; }

      .highlight-box {
        position: fixed;
        display: none;
        border: 2px solid #0a84ff;
        background: rgba(10, 132, 255, 0.14);
        border-radius: 6px;
        pointer-events: none;
        transition: all 0.06s ease-out;
      }
      .highlight-tag {
        position: absolute;
        left: -2px;
        top: -24px;
        padding: 2px 7px;
        border-radius: 6px;
        background: #0a84ff;
        color: #fff;
        font-family: "SF Mono", Consolas, monospace;
        font-size: 10.5px;
        font-weight: 700;
        white-space: nowrap;
        box-shadow: 0 4px 12px rgba(10, 132, 255, 0.35);
      }

      .pop-bar {
        position: fixed;
        display: none;
        flex-direction: column;
        gap: 7px;
        width: 310px;
        padding: 10px;
        border-radius: 14px;
        background: rgba(18, 18, 25, 0.94);
        border: 1px solid rgba(255, 255, 255, 0.18);
        box-shadow: 0 20px 54px rgba(0, 0, 0, 0.56), inset 0 1px 0 rgba(255, 255, 255, 0.2);
        backdrop-filter: blur(20px) saturate(180%);
        color: #f5f5f7;
        pointer-events: auto;
      }
      .pop-bar.visible { display: flex; }
      .pop-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 11px;
        color: rgba(245, 245, 247, 0.7);
        font-family: "SF Mono", Consolas, monospace;
      }
      .pop-textarea {
        width: 100%;
        min-height: 62px;
        max-height: 140px;
        resize: vertical;
        padding: 7px 9px;
        border-radius: 9px;
        border: 1px solid rgba(255, 255, 255, 0.16);
        background: rgba(255, 255, 255, 0.07);
        color: #f5f5f7;
        font-size: 12.5px;
        line-height: 1.45;
        outline: none;
      }
      .pop-textarea:focus { border-color: #0a84ff; }
      .pop-actions {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 5px;
        flex-wrap: wrap;
      }
      .pop-group {
        display: flex;
        align-items: center;
        gap: 4px;
      }
    `;

    bannerEl = document.createElement('div');
    bannerEl.className = 'banner';
    bannerEl.innerHTML = `
      <span class="dot" id="bDot"></span>
      <span id="bText">文字编辑模式已开启</span>
      <button class="b-btn" id="bRestore" type="button">还原全部</button>
      <button class="b-btn primary" id="bExit" type="button">完成退出</button>
    `;

    highlightEl = document.createElement('div');
    highlightEl.className = 'highlight-box';
    highlightTagEl = document.createElement('div');
    highlightTagEl.className = 'highlight-tag';
    highlightEl.appendChild(highlightTagEl);

    popBarEl = document.createElement('div');
    popBarEl.className = 'pop-bar';
    popBarEl.innerHTML = `
      <div class="pop-head">
        <span id="pTag">element</span>
        <button class="b-btn" id="pClose" type="button" style="padding:2px 7px;">✕</button>
      </div>
      <textarea id="pInput" class="pop-textarea" placeholder="直接修改元素文字..."></textarea>
      <div class="pop-actions">
        <div class="pop-group">
          <button class="b-btn" id="pInline" type="button" title="在原网页位置直接光标编辑">原地编辑</button>
          <button class="b-btn danger" id="pHide" type="button" title="隐藏此元素（如广告/水印/遮罩）">隐藏元素</button>
        </div>
        <div class="pop-group">
          <button class="b-btn primary" id="pApply" type="button">应用文字</button>
        </div>
      </div>
    `;

    shadow.append(style, highlightEl, bannerEl, popBarEl);
    document.body.appendChild(uiHost);

    bannerTextEl = shadow.getElementById('bText');
    popInputEl = shadow.getElementById('pInput');

    shadow.getElementById('bRestore').addEventListener('click', () => {
      restoreAllEdits();
    });
    shadow.getElementById('bExit').addEventListener('click', () => {
      setDesignMode(false);
      setPickerMode(false);
      closePopBar();
    });

    shadow.getElementById('pClose').addEventListener('click', () => closePopBar());

    shadow.getElementById('pApply').addEventListener('click', () => {
      if (!selectedEl) return;
      snapshotElement(selectedEl);
      selectedEl.textContent = popInputEl.value;
      editCount++;
      closePopBar();
      notifyStateChanged();
    });

    shadow.getElementById('pInline').addEventListener('click', () => {
      if (!selectedEl) return;
      const target = selectedEl;
      snapshotElement(target);
      target.setAttribute('contenteditable', 'true');
      target.style.outline = '2px dashed #0a84ff';
      target.focus();
      editCount++;
      closePopBar();
      const cleanup = () => {
        target.style.outline = '';
        target.removeEventListener('blur', cleanup);
      };
      target.addEventListener('blur', cleanup);
      notifyStateChanged();
    });

    shadow.getElementById('pHide').addEventListener('click', () => {
      if (!selectedEl) return;
      snapshotElement(selectedEl);
      selectedEl.style.setProperty('display', 'none', 'important');
      editCount++;
      closePopBar();
      notifyStateChanged();
    });
  }

  function snapshotElement(el) {
    if (!el || originalElements.has(el)) return;
    originalElements.set(el, {
      html: el.innerHTML,
      display: el.style.getPropertyValue('display'),
      color: el.style.getPropertyValue('color'),
      fontSize: el.style.getPropertyValue('font-size'),
      contentEditable: el.getAttribute('contenteditable')
    });
  }

  function snapshotVisibleTextNodes() {
    if (!document.body) return;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    let count = 0;
    while ((node = walker.nextNode()) && count < 12000) {
      count++;
      if (!originalTextNodes.has(node)) {
        const parent = node.parentElement;
        if (!parent) continue;
        const tag = parent.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') continue;
        originalTextNodes.set(node, node.nodeValue || '');
      }
    }
  }

  function updateBanner() {
    ensureUiMounted();
    if (!bannerEl) return;
    const dot = shadow.getElementById('bDot');
    if (pickerActive) {
      bannerEl.classList.add('visible');
      dot.className = 'dot picker';
      bannerTextEl.textContent = '元素拾取模式 · 点击网页任意文字或区块编辑（ESC 退出）';
    } else if (designModeActive) {
      bannerEl.classList.add('visible');
      dot.className = 'dot';
      bannerTextEl.textContent = '自由改字模式已开启 · 点击任意文字直接敲键盘修改';
    } else {
      bannerEl.classList.remove('visible');
    }
  }

  function closePopBar() {
    selectedEl = null;
    if (popBarEl) popBarEl.classList.remove('visible');
    if (highlightEl) highlightEl.style.display = 'none';
  }

  function isOwnUi(target) {
    if (!target || !(target instanceof Node)) return false;
    const el = target instanceof Element ? target : target.parentElement;
    if (!el) return false;
    return Boolean(el.closest('#lumina-editor-host') || el.closest('#lumina-float-host'));
  }

  function describeElement(el) {
    if (!el) return '';
    const tag = (el.tagName || '').toLowerCase();
    const id = el.id ? `#${el.id}` : '';
    const cls = typeof el.className === 'string' && el.className.trim()
      ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.')
      : '';
    const r = el.getBoundingClientRect();
    return `${tag}${id}${cls} · ${Math.round(r.width)}×${Math.round(r.height)}`;
  }

  function updateHighlight(el) {
    ensureUiMounted();
    if (!highlightEl) return;
    if (!el || isOwnUi(el)) {
      highlightEl.style.display = 'none';
      return;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      highlightEl.style.display = 'none';
      return;
    }
    highlightEl.style.display = 'block';
    highlightEl.style.left = `${rect.left}px`;
    highlightEl.style.top = `${rect.top}px`;
    highlightEl.style.width = `${rect.width}px`;
    highlightEl.style.height = `${rect.height}px`;
    highlightTagEl.textContent = describeElement(el);
    highlightTagEl.style.top = rect.top < 28 ? `${rect.height + 4}px` : '-24px';
  }

  function openPopBarForElement(el) {
    ensureUiMounted();
    selectedEl = el;
    updateHighlight(el);

    const tagEl = shadow.getElementById('pTag');
    tagEl.textContent = describeElement(el);
    popInputEl.value = (el.textContent || '').trim();

    const rect = el.getBoundingClientRect();
    const barW = 310;
    const barH = 175;
    let left = Math.min(window.innerWidth - barW - 14, Math.max(12, rect.left));
    let top = rect.bottom + 10;
    if (top + barH > window.innerHeight - 12) {
      top = Math.max(12, rect.top - barH - 10);
    }

    popBarEl.style.left = `${left}px`;
    popBarEl.style.top = `${top}px`;
    popBarEl.classList.add('visible');
    popInputEl.focus();
    popInputEl.select();
  }

  function onPickerMouseMove(e) {
    if (!pickerActive) return;
    const target = document.elementFromPoint(e.clientX, e.clientY);
    if (!target || isOwnUi(target)) return;
    if (target !== hoveredEl) {
      hoveredEl = target;
      updateHighlight(target);
    }
  }

  function onPickerClick(e) {
    if (!pickerActive) return;
    if (isOwnUi(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    const target = document.elementFromPoint(e.clientX, e.clientY) || e.target;
    if (target && target instanceof Element && !isOwnUi(target)) {
      setPickerMode(false);
      openPopBarForElement(target);
    }
  }

  function onEditorKeyDown(e) {
    if (e.key === 'Escape') {
      if (pickerActive) {
        setPickerMode(false);
      } else if (popBarEl && popBarEl.classList.contains('visible')) {
        closePopBar();
      }
    }
  }

  function setDesignMode(enabled) {
    const next = Boolean(enabled);
    if (next && !designModeActive) {
      snapshotVisibleTextNodes();
    }
    designModeActive = next;
    try {
      document.designMode = next ? 'on' : 'off';
    } catch {
      if (document.body) {
        document.body.contentEditable = next ? 'true' : 'inherit';
      }
    }
    if (next) {
      setPickerMode(false);
      closePopBar();
      editCount = Math.max(editCount, 1);
    }
    updateBanner();
    notifyStateChanged();
  }

  function setPickerMode(enabled) {
    const next = Boolean(enabled);
    if (next === pickerActive) return;
    pickerActive = next;
    if (next) {
      if (designModeActive) setDesignMode(false);
      closePopBar();
      document.addEventListener('mousemove', onPickerMouseMove, true);
      document.addEventListener('click', onPickerClick, true);
      document.addEventListener('keydown', onEditorKeyDown, true);
      document.documentElement.style.cursor = 'crosshair';
    } else {
      document.removeEventListener('mousemove', onPickerMouseMove, true);
      document.removeEventListener('click', onPickerClick, true);
      document.removeEventListener('keydown', onEditorKeyDown, true);
      document.documentElement.style.cursor = '';
      hoveredEl = null;
      if (!selectedEl && highlightEl) highlightEl.style.display = 'none';
    }
    updateBanner();
    notifyStateChanged();
  }

  function findAndReplaceText(findStr, replaceStr, caseSensitive = false) {
    const needle = String(findStr || '');
    if (!needle || !document.body) return { replacedNodes: 0, occurrences: 0 };

    const flags = caseSensitive ? 'g' : 'gi';
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escaped, flags);

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    let replacedNodes = 0;
    let occurrences = 0;

    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent || isOwnUi(parent)) continue;
      const tag = parent.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEXTAREA') continue;

      const text = node.nodeValue || '';
      if (!text) continue;
      const matches = text.match(re);
      if (!matches || !matches.length) continue;

      if (!originalTextNodes.has(node)) {
        originalTextNodes.set(node, text);
      }
      node.nodeValue = text.replace(re, () => String(replaceStr || ''));
      replacedNodes++;
      occurrences += matches.length;
    }

    if (occurrences > 0) {
      editCount += occurrences;
      notifyStateChanged();
    }
    return { replacedNodes, occurrences };
  }

  function restoreAllEdits() {
    for (const [node, origVal] of originalTextNodes.entries()) {
      try {
        if (node.isConnected) node.nodeValue = origVal;
      } catch {}
    }
    originalTextNodes.clear();

    for (const [el, snap] of originalElements.entries()) {
      try {
        if (!el.isConnected) continue;
        el.innerHTML = snap.html;
        if (snap.display) el.style.setProperty('display', snap.display);
        else el.style.removeProperty('display');
        if (snap.color) el.style.setProperty('color', snap.color);
        else el.style.removeProperty('color');
        if (snap.fontSize) el.style.setProperty('font-size', snap.fontSize);
        else el.style.removeProperty('font-size');
        if (snap.contentEditable != null) el.setAttribute('contenteditable', snap.contentEditable);
        else el.removeAttribute('contenteditable');
        el.style.outline = '';
      } catch {}
    }
    originalElements.clear();
    editCount = 0;
    closePopBar();
    setDesignMode(false);
    setPickerMode(false);
    notifyStateChanged();
  }

  function getEditorState() {
    return {
      designMode: designModeActive,
      pickerMode: pickerActive,
      editCount
    };
  }

  function notifyStateChanged() {
    try {
      chrome.runtime.sendMessage({
        type: 'PAGE_EDITOR_STATE_CHANGED',
        state: getEditorState()
      }).catch(() => {});
    } catch {}
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return false;
    switch (msg.type) {
      case 'EDITOR_GET_STATE':
        sendResponse({ ok: true, state: getEditorState() });
        return true;
      case 'EDITOR_SET_DESIGN_MODE':
        setDesignMode(Boolean(msg.enabled));
        sendResponse({ ok: true, state: getEditorState() });
        return true;
      case 'EDITOR_SET_PICKER_MODE':
        setPickerMode(Boolean(msg.enabled));
        sendResponse({ ok: true, state: getEditorState() });
        return true;
      case 'EDITOR_FIND_REPLACE': {
        const result = findAndReplaceText(msg.find, msg.replace, Boolean(msg.caseSensitive));
        sendResponse({ ok: true, ...result, state: getEditorState() });
        return true;
      }
      case 'EDITOR_RESTORE_ALL':
        restoreAllEdits();
        sendResponse({ ok: true, state: getEditorState() });
        return true;
      default:
        return false;
    }
  });
})();
