/* ==========================================================================
   Lumina Sniffer — Deep DOM / Shadow DOM / CSS / SVG / Canvas Media Scanner
   Captures standard & exotic media plus virtual inline SVGs and Canvases
   ========================================================================== */
(function () {
  'use strict';

  if (window.__LUMINA_SCANNER_INSTALLED__) return;
  window.__LUMINA_SCANNER_INSTALLED__ = true;

  const { detectMedia, pickBestFromSrcset, normalizeMediaKey } = globalThis.LuminaFormats;
  const CHANNEL = '__LUMINA_SNIFFER_BRIDGE__';

  const LAZY_IMG_ATTRS = [
    'data-original',
    'data-src',
    'data-lazy-src',
    'data-actualsrc',
    'data-hi-res-src',
    'data-zoom-image',
    'data-url',
    'data-img',
    'data-echo',
    'data-bg',
    'data-background-image'
  ];

  /** @type {Map<string, { type: 'svg'|'canvas', dataUrl: string, mime: string, size: number }>} */
  const virtualRegistry = new Map();
  const pendingBatch = new Map();
  const scannedCssElements = new WeakSet();
  const capturedCanvases = new WeakSet();
  const capturedVideoThumbs = new WeakMap();
  const pendingAddedRoots = new Set();
  const pendingAttrElements = new Set();
  const cssIdleQueue = [];
  let cssIdleScheduled = false;
  let flushTimer = null;
  let mutationTimer = null;
  let virtualSeq = 1;

  const CSS_CONTAINER_TAGS = new Set(['DIV', 'SECTION', 'FIGURE', 'A', 'SPAN', 'LI', 'HEADER']);
  const scheduleIdle =
    typeof window.requestIdleCallback === 'function'
      ? (cb) => window.requestIdleCallback(cb, { timeout: 600 })
      : (cb) => setTimeout(() => cb({ timeRemaining: () => 8, didTimeout: false }), 16);

  function toAbsUrl(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const trimmed = raw.trim().replace(/^['"]|['"]$/g, '');
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('javascript:')) return '';
    if (trimmed.startsWith('data:') || trimmed.startsWith('blob:') || trimmed.startsWith('virtual:')) {
      return trimmed;
    }
    try {
      return new URL(trimmed, location.href).href;
    } catch {
      return '';
    }
  }

  function queueItem(rawItem) {
    if (!rawItem || !rawItem.url) return;
    if (rawItem.url.startsWith('chrome-extension://')) return;
    const key = normalizeMediaKey(rawItem.url);
    if (!key) return;
    const prev = pendingBatch.get(key);
    pendingBatch.set(key, prev ? { ...prev, ...rawItem } : rawItem);
    if (!flushTimer) {
      flushTimer = setTimeout(flushBatch, 280);
    }
  }

  function flushBatch() {
    flushTimer = null;
    if (pendingBatch.size === 0) return;
    const items = Array.from(pendingBatch.values());
    pendingBatch.clear();
    try {
      chrome.runtime.sendMessage({
        type: 'REPORT_MEDIA_BATCH',
        items
      }).catch(() => {});
    } catch {
      // Extension context may be invalidated after reload
    }
  }

  function extractCssUrls(value) {
    if (!value || value === 'none' || !value.includes('url(')) return [];
    const results = [];
    const re = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;
    let m;
    while ((m = re.exec(value)) !== null) {
      const abs = toAbsUrl(m[2]);
      if (abs) results.push(abs);
    }
    return results;
  }

  function scanImageElement(img) {
    const urls = new Set();
    if (img.currentSrc) urls.add(toAbsUrl(img.currentSrc));
    if (img.src) urls.add(toAbsUrl(img.src));
    if (img.srcset) {
      const best = pickBestFromSrcset(img.srcset, location.href);
      if (best) urls.add(best);
    }
    for (const attr of LAZY_IMG_ATTRS) {
      const val = img.getAttribute(attr);
      if (val) {
        const abs = toAbsUrl(val);
        if (abs) urls.add(abs);
      }
    }

    const rect = img.getBoundingClientRect();
    const width = img.naturalWidth || Math.round(rect.width) || 0;
    const height = img.naturalHeight || Math.round(rect.height) || 0;
    const alt = (img.alt || img.title || '').trim().slice(0, 80);

    for (const url of urls) {
      if (!url) continue;
      const det = detectMedia({ url, domHint: 'img' });
      if (!det) continue;
      queueItem({
        url,
        ...det,
        width,
        height,
        alt,
        source: 'dom'
      });
    }
  }

  function findNearbyVideoPoster(video, videoRect) {
    if (!video || !video.parentElement || !videoRect || videoRect.width < 40 || videoRect.height < 40) {
      return '';
    }
    let container = video.parentElement;
    for (let depth = 0; depth < 3 && container && container !== document.body && container !== document.documentElement; depth++) {
      const imgs = container.querySelectorAll('img');
      let bestUrl = '';
      let bestArea = 0;
      for (const img of imgs) {
        if (img.closest('#lumina-float-host')) continue;
        const src = toAbsUrl(img.currentSrc || img.src || img.getAttribute('data-src') || '');
        if (!src || src.startsWith('data:image/svg')) continue;
        const r = img.getBoundingClientRect();
        if (r.width < 40 || r.height < 40) continue;
        // Require poster image to overlap/match the video player box rather than tiny avatars/icons
        const widthRatio = r.width / Math.max(videoRect.width, 1);
        const heightRatio = r.height / Math.max(videoRect.height, 1);
        if (widthRatio >= 0.55 && widthRatio <= 1.55 && heightRatio >= 0.55 && heightRatio <= 1.55) {
          const area = r.width * r.height;
          if (area > bestArea) {
            bestArea = area;
            bestUrl = src;
          }
        }
      }
      if (bestUrl) return bestUrl;
      // Also check CSS background-image on poster divs inside modern players (e.g. xgplayer-poster)
      const posterDiv = container.querySelector('[class*="poster"], [class*="cover"]');
      if (posterDiv) {
        try {
          const bg = window.getComputedStyle(posterDiv).backgroundImage;
          const urls = extractCssUrls(bg);
          if (urls.length) return urls[0];
        } catch {
          // Ignore computed style issues
        }
      }
      container = container.parentElement;
    }
    return '';
  }

  function tryCaptureVideoFrameThumb(video) {
    try {
      if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return '';
      const srcKey = video.currentSrc || video.src || '';
      const cached = capturedVideoThumbs.get(video);
      if (cached && cached.srcKey === srcKey) return cached.dataUrl;
      const maxW = 320;
      const scale = Math.min(1, maxW / Math.max(video.videoWidth, 1));
      const w = Math.max(1, Math.round(video.videoWidth * scale));
      const h = Math.max(1, Math.round(video.videoHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return '';
      ctx.drawImage(video, 0, 0, w, h);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
      if (!dataUrl || dataUrl.length < 200 || dataUrl.length > 120000) return '';
      capturedVideoThumbs.set(video, { srcKey, dataUrl });
      return dataUrl;
    } catch {
      // Cross-origin tainted video cannot be read by canvas; panel-side <video> will render first frame directly
      return '';
    }
  }

  function scanVideoElement(video) {
    const urls = new Set();
    if (video.currentSrc) urls.add(toAbsUrl(video.currentSrc));
    if (video.src) urls.add(toAbsUrl(video.src));

    const sources = video.querySelectorAll('source');
    for (const s of sources) {
      const u = toAbsUrl(s.src || s.getAttribute('src') || s.getAttribute('data-src'));
      if (u) urls.add(u);
    }

    const rect = video.getBoundingClientRect();
    let poster = toAbsUrl(video.poster || video.getAttribute('poster') || '');
    if (!poster) {
      poster = findNearbyVideoPoster(video, rect);
    }
    const frameThumb = !poster ? tryCaptureVideoFrameThumb(video) : '';
    const width = video.videoWidth || Math.round(rect.width) || 0;
    const height = video.videoHeight || Math.round(rect.height) || 0;
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration) : 0;
    const isPlaying = Boolean(!video.paused && !video.ended && video.readyState >= 2);

    for (const url of urls) {
      if (!url) continue;
      const det = detectMedia({ url, domHint: 'video' });
      if (!det) continue;
      queueItem({
        url,
        ...det,
        width,
        height,
        duration,
        poster,
        previewDataUrl: frameThumb,
        isPlaying,
        alt: (video.title || video.getAttribute('aria-label') || '').trim().slice(0, 80),
        source: 'dom'
      });
    }

    // Also capture poster image separately
    if (poster) {
      const detPoster = detectMedia({ url: poster, domHint: 'img' });
      if (detPoster) {
        queueItem({
          url: poster,
          ...detPoster,
          width,
          height,
          alt: '视频封面',
          source: 'dom'
        });
      }
    }
  }

  function scanAudioElement(audio) {
    const urls = new Set();
    if (audio.currentSrc) urls.add(toAbsUrl(audio.currentSrc));
    if (audio.src) urls.add(toAbsUrl(audio.src));
    const sources = audio.querySelectorAll('source');
    for (const s of sources) {
      const u = toAbsUrl(s.src || s.getAttribute('src') || s.getAttribute('data-src'));
      if (u) urls.add(u);
    }
    const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? Math.round(audio.duration) : 0;
    for (const url of urls) {
      if (!url) continue;
      const det = detectMedia({ url, domHint: 'audio' });
      if (!det) continue;
      queueItem({
        url,
        ...det,
        duration,
        alt: (audio.title || audio.getAttribute('aria-label') || '').trim().slice(0, 80),
        source: 'dom'
      });
    }
  }

  function scanPictureElement(picture) {
    const sources = picture.querySelectorAll('source');
    for (const s of sources) {
      const srcset = s.getAttribute('srcset');
      const mime = s.getAttribute('type') || '';
      const best = srcset ? pickBestFromSrcset(srcset, location.href) : toAbsUrl(s.getAttribute('src'));
      if (!best) continue;
      const det = detectMedia({ url: best, mime, domHint: 'img' });
      if (det) {
        queueItem({
          url: best,
          ...det,
          source: 'dom'
        });
      }
    }
  }

  function scanInlineSvg(svg) {
    // Skip extension's own UI icons or invisible/tiny icon glyphs
    if (svg.closest('#lumina-float-host')) return;
    const rect = svg.getBoundingClientRect();
    const width = Math.round(rect.width);
    const height = Math.round(rect.height);
    if (width < 36 || height < 36) return;

    let vid = svg.dataset.luminaVirtualId;
    if (!vid) {
      vid = `virtual:svg:${virtualSeq++}`;
      svg.dataset.luminaVirtualId = vid;
    }

    try {
      const clone = svg.cloneNode(true);
      if (!clone.getAttribute('xmlns')) {
        clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      }
      if (!clone.getAttribute('viewBox') && width > 0 && height > 0) {
        clone.setAttribute('viewBox', `0 0 ${width} ${height}`);
      }
      if (!clone.getAttribute('width')) clone.setAttribute('width', String(width));
      if (!clone.getAttribute('height')) clone.setAttribute('height', String(height));

      const xml = new XMLSerializer().serializeToString(clone);
      if (!xml || xml.length > 500000) return;
      const dataUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
      const size = new Blob([xml]).size;

      virtualRegistry.set(vid, { type: 'svg', dataUrl, mime: 'image/svg+xml', size });

      queueItem({
        url: vid,
        category: 'image',
        format: 'SVG',
        ext: 'svg',
        mime: 'image/svg+xml',
        exotic: true,
        isVirtual: true,
        width,
        height,
        size,
        previewDataUrl: dataUrl.length < 180000 ? dataUrl : '',
        alt: (svg.getAttribute('aria-label') || '内联矢量 SVG').slice(0, 60),
        source: 'svg'
      });
    } catch {
      // Ignore serialization issues
    }
  }

  function scanCanvasElement(canvas, forceSnapshot = false) {
    if (canvas.closest('#lumina-float-host')) return;
    if (!forceSnapshot && capturedCanvases.has(canvas)) return;
    const width = canvas.width || Math.round(canvas.getBoundingClientRect().width);
    const height = canvas.height || Math.round(canvas.getBoundingClientRect().height);
    if (width < 64 || height < 64) return;

    let vid = canvas.dataset.luminaVirtualId;
    if (!vid) {
      vid = `virtual:canvas:${virtualSeq++}`;
      canvas.dataset.luminaVirtualId = vid;
    }

    try {
      const dataUrl = canvas.toDataURL('image/png');
      if (!dataUrl || dataUrl.length < 180) return;
      capturedCanvases.add(canvas);
      const approxBytes = Math.round((dataUrl.length * 3) / 4);
      virtualRegistry.set(vid, { type: 'canvas', dataUrl, mime: 'image/png', size: approxBytes });

      queueItem({
        url: vid,
        category: 'image',
        format: 'CANVAS',
        ext: 'png',
        mime: 'image/png',
        exotic: true,
        isVirtual: true,
        width,
        height,
        size: approxBytes,
        previewDataUrl: dataUrl.length < 300000 ? dataUrl : '',
        alt: (canvas.getAttribute('aria-label') || canvas.id || 'Canvas 画布渲染图').slice(0, 60),
        source: 'canvas'
      });
    } catch {
      // Cross-origin tainted canvas: mark as visited so we don't retry on every mutation
      capturedCanvases.add(canvas);
    }
  }

  function scanCssBackgrounds(el, force = false) {
    if (!el || el.nodeType !== 1 || el.id === 'lumina-float-host') return;
    if (!force && scannedCssElements.has(el)) return;
    scannedCssElements.add(el);
    try {
      const styles = [
        window.getComputedStyle(el),
        window.getComputedStyle(el, '::before'),
        window.getComputedStyle(el, '::after')
      ];
      let cachedRect = null;

      for (const st of styles) {
        if (!st) continue;
        const rawList = [st.backgroundImage, st.maskImage, st.webkitMaskImage, st.content];
        for (const val of rawList) {
          if (!val || val === 'none' || !val.includes('url(')) continue;
          const urls = extractCssUrls(val);
          if (!urls.length) continue;
          if (!cachedRect) {
            const rect = el.getBoundingClientRect();
            cachedRect = {
              width: Math.round(rect.width) || 0,
              height: Math.round(rect.height) || 0
            };
          }
          for (const url of urls) {
            const det = detectMedia({ url, domHint: 'css' });
            if (!det) continue;
            queueItem({
              url,
              ...det,
              width: cachedRect.width,
              height: cachedRect.height,
              alt: 'CSS 背景/装饰图',
              source: 'css'
            });
          }
        }
      }
    } catch {
      // Ignore
    }
  }

  function drainCssIdleQueue(deadline) {
    cssIdleScheduled = false;
    let processed = 0;
    while (cssIdleQueue.length > 0 && processed < 120) {
      if (deadline && typeof deadline.timeRemaining === 'function' && deadline.timeRemaining() <= 1 && processed > 0) {
        break;
      }
      const item = cssIdleQueue.shift();
      if (item && item.el && item.el.isConnected) {
        scanCssBackgrounds(item.el, item.force);
      }
      processed++;
    }
    if (cssIdleQueue.length > 0 && !cssIdleScheduled) {
      cssIdleScheduled = true;
      scheduleIdle(drainCssIdleQueue);
    }
  }

  function enqueueCssScan(el, force = false) {
    if (!el || el.id === 'lumina-float-host') return;
    if (!force && scannedCssElements.has(el)) return;
    if (cssIdleQueue.length >= 2500) return;
    cssIdleQueue.push({ el, force });
    if (!cssIdleScheduled) {
      cssIdleScheduled = true;
      scheduleIdle(drainCssIdleQueue);
    }
  }

  function scanMetaTags() {
    const metas = document.querySelectorAll(
      'meta[property="og:image"], meta[name="twitter:image"], meta[property="og:video"], meta[property="og:video:url"], link[rel~="icon"]'
    );
    for (const m of metas) {
      const raw = m.getAttribute('content') || m.getAttribute('href');
      const url = toAbsUrl(raw);
      if (!url) continue;
      const isVid = (m.getAttribute('property') || '').includes('video');
      const det = detectMedia({ url, domHint: isVid ? 'video' : 'img' });
      if (det) {
        queueItem({
          url,
          ...det,
          alt: isVid ? '页面元数据视频' : '页面元信息图片',
          source: 'dom'
        });
      }
    }
  }

  function isCandidateCssElement(el) {
    if (!el || el.nodeType !== 1 || el.id === 'lumina-float-host') return false;
    if (el.style && (el.style.backgroundImage || el.style.background || el.style.maskImage)) {
      return true;
    }
    return CSS_CONTAINER_TAGS.has(el.tagName);
  }

  function scanSingleElement(el, options = {}) {
    if (!el || el.nodeType !== 1) return;
    if (el.id === 'lumina-float-host' || (el.closest && el.closest('#lumina-float-host'))) return;
    const force = Boolean(options.force);
    const tag = el.tagName;
    if (tag === 'IMG') scanImageElement(el);
    else if (tag === 'PICTURE') scanPictureElement(el);
    else if (tag === 'VIDEO') scanVideoElement(el);
    else if (tag === 'AUDIO') scanAudioElement(el);
    else if (tag === 'SVG' || tag === 'svg') scanInlineSvg(el);
    else if (tag === 'CANVAS') scanCanvasElement(el, force);

    if (el.shadowRoot) {
      scanRoot(el.shadowRoot, options);
    }
    if (isCandidateCssElement(el)) {
      if (force) {
        scanCssBackgrounds(el, true);
      } else {
        enqueueCssScan(el, false);
      }
    }
  }

  function scanRoot(rootNode, options = {}) {
    if (!rootNode) return;
    const force = Boolean(options.force);

    if (rootNode.nodeType === 1) {
      scanSingleElement(rootNode, options);
    }

    if (typeof rootNode.querySelectorAll !== 'function') return;

    const imgs = rootNode.querySelectorAll('img');
    for (const img of imgs) scanImageElement(img);

    const pics = rootNode.querySelectorAll('picture');
    for (const pic of pics) scanPictureElement(pic);

    const videos = rootNode.querySelectorAll('video');
    for (const v of videos) scanVideoElement(v);

    const audios = rootNode.querySelectorAll('audio');
    for (const a of audios) scanAudioElement(a);

    const svgs = rootNode.querySelectorAll('svg');
    for (const svg of svgs) scanInlineSvg(svg);

    const canvases = rootNode.querySelectorAll('canvas');
    for (const c of canvases) scanCanvasElement(c, force);

    // Scan CSS background images & traverse open Shadow DOMs
    const allEls = rootNode.querySelectorAll('*');
    const limit = Math.min(allEls.length, 2500);
    for (let i = 0; i < limit; i++) {
      const el = allEls[i];
      if (el.id === 'lumina-float-host') continue;
      if (el.shadowRoot) {
        scanRoot(el.shadowRoot, options);
      }
      if (isCandidateCssElement(el)) {
        if (force) {
          scanCssBackgrounds(el, true);
        } else {
          enqueueCssScan(el, false);
        }
      }
    }
  }

  function scanAll(options = {}) {
    if (!document.documentElement) return;
    scanMetaTags();
    scanRoot(document, options);
    flushBatch();
  }

  function flushIncrementalMutations() {
    mutationTimer = null;
    const attrEls = Array.from(pendingAttrElements);
    pendingAttrElements.clear();
    const addedRoots = Array.from(pendingAddedRoots);
    pendingAddedRoots.clear();

    for (const el of attrEls) {
      if (!el || !el.isConnected) continue;
      const tag = el.tagName;
      if (tag === 'IMG') scanImageElement(el);
      else if (tag === 'VIDEO') scanVideoElement(el);
      else if (tag === 'AUDIO') scanAudioElement(el);
      else if (tag === 'PICTURE') scanPictureElement(el);
      else if (tag === 'SOURCE' && el.parentElement) {
        if (el.parentElement.tagName === 'VIDEO') scanVideoElement(el.parentElement);
        else if (el.parentElement.tagName === 'AUDIO') scanAudioElement(el.parentElement);
        else if (el.parentElement.tagName === 'PICTURE') scanPictureElement(el.parentElement);
      } else if (isCandidateCssElement(el)) {
        enqueueCssScan(el, true);
      }
    }

    for (const rootEl of addedRoots) {
      if (!rootEl || !rootEl.isConnected) continue;
      scanRoot(rootEl, { force: false });
    }
  }

  function scheduleIncrementalFlush() {
    if (mutationTimer) return;
    mutationTimer = setTimeout(flushIncrementalMutations, 450);
  }

  // Active playing video tracker & webpage element highlighter (v1.3.0)
  let lastActiveVideoSig = '';
  let activeVideoReportTimer = null;

  function findPrimaryActiveVideoEl() {
    const videos = Array.from(document.querySelectorAll('video'));
    if (!videos.length) return null;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    let bestEl = null;
    let bestScore = -1;

    for (const v of videos) {
      if (!v || !v.isConnected) continue;
      const r = v.getBoundingClientRect();
      if (r.width < 60 || r.height < 60) continue;
      const visW = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
      const visH = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
      const visArea = visW * visH;
      if (visArea < 2400) continue;
      const isPlaying = !v.paused && !v.ended && v.readyState >= 2;
      const score = (isPlaying ? 1000000 : 0) + visArea + (v.currentTime > 0 ? 50000 : 0);
      if (score > bestScore) {
        bestScore = score;
        bestEl = v;
      }
    }
    return bestEl;
  }

  function reportActiveVideoSnapshot(force = false) {
    const v = findPrimaryActiveVideoEl();
    if (!v) return;
    const rect = v.getBoundingClientRect();
    const currentSrc = toAbsUrl(v.currentSrc || v.src || '');
    const poster = toAbsUrl(v.poster || v.getAttribute('poster') || '') || findNearbyVideoPoster(v, rect);
    const width = v.videoWidth || Math.round(rect.width) || 0;
    const height = v.videoHeight || Math.round(rect.height) || 0;
    const duration = Number.isFinite(v.duration) && v.duration > 0 ? Math.round(v.duration) : 0;
    const isPlaying = Boolean(!v.paused && !v.ended && v.readyState >= 2);
    const sig = `${currentSrc}|${poster}|${width}x${height}|${duration}|${isPlaying ? 1 : 0}`;
    if (!force && sig === lastActiveVideoSig) return;
    lastActiveVideoSig = sig;
    try {
      chrome.runtime.sendMessage({
        type: 'REPORT_ACTIVE_VIDEO',
        snapshot: { currentSrc, poster, width, height, duration, isPlaying }
      }).catch(() => {});
    } catch {
      // Extension context may be invalidated
    }
  }

  function scheduleActiveVideoReport(force = false) {
    clearTimeout(activeVideoReportTimer);
    activeVideoReportTimer = setTimeout(() => reportActiveVideoSnapshot(force), 160);
  }

  function flashHighlightElement(el) {
    if (!el || !(el instanceof Element)) return false;
    try {
      el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    } catch {}

    const showRing = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) return;
      const old = document.getElementById('__lumina_locate_ring__');
      if (old) old.remove();
      const ring = document.createElement('div');
      ring.id = '__lumina_locate_ring__';
      ring.style.cssText =
        `position:fixed;left:${Math.max(2, rect.left - 3)}px;top:${Math.max(2, rect.top - 3)}px;` +
        `width:${Math.min(window.innerWidth - 4, rect.width + 6)}px;height:${Math.min(window.innerHeight - 4, rect.height + 6)}px;` +
        'border:3px solid #0a84ff;border-radius:10px;box-shadow:0 0 0 4px rgba(10,132,255,0.28),0 0 28px rgba(94,92,230,0.6);' +
        'pointer-events:none;z-index:2147483647;transition:opacity 0.35s ease;';
      const badge = document.createElement('div');
      badge.textContent = '轻羽已定位';
      badge.style.cssText =
        'position:absolute;left:8px;top:8px;padding:3px 9px;border-radius:999px;background:linear-gradient(135deg,#0a84ff,#5e5ce6);' +
        'color:#fff;font:600 11px/1.3 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;box-shadow:0 4px 12px rgba(0,0,0,0.35);';
      ring.appendChild(badge);
      (document.body || document.documentElement).appendChild(ring);
      setTimeout(() => {
        ring.style.opacity = '0';
        setTimeout(() => ring.remove(), 380);
      }, 2100);
    };
    setTimeout(showRing, 180);
    return true;
  }

  function highlightMediaInPage(msg) {
    const targetUrl = String((msg && msg.url) || '').trim();
    const targetPoster = String((msg && msg.poster) || '').trim();
    const isActiveVideo = Boolean(msg && msg.isActiveVideo);

    if (targetUrl) {
      for (const img of document.querySelectorAll('img')) {
        const candidates = [img.currentSrc, img.src, img.getAttribute('data-src'), img.getAttribute('data-original')]
          .map((u) => toAbsUrl(u || ''));
        if (candidates.includes(targetUrl)) {
          return { ok: flashHighlightElement(img), matched: 'img' };
        }
      }
      for (const v of document.querySelectorAll('video')) {
        const vUrls = [toAbsUrl(v.currentSrc), toAbsUrl(v.src)];
        for (const s of v.querySelectorAll('source')) vUrls.push(toAbsUrl(s.src || s.getAttribute('src') || ''));
        if (vUrls.includes(targetUrl) || (targetPoster && toAbsUrl(v.poster) === targetPoster)) {
          return { ok: flashHighlightElement(v), matched: 'video' };
        }
      }
    }
    if (isActiveVideo || (msg && msg.category === 'video')) {
      const primary = findPrimaryActiveVideoEl();
      if (primary) {
        return { ok: flashHighlightElement(primary), matched: 'active-video' };
      }
    }
    return { ok: false, error: '当前页面未找到可见对应元素（可能已翻页或为后台预加载流）' };
  }

  // Receive runtime media & SPA route events from main_world_hook.js
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.channel !== CHANNEL || data.direction !== 'to-isolated') return;
    if (data.kind === 'SPA_ROUTE_CHANGED') {
      lastActiveVideoSig = '';
      try {
        chrome.runtime.sendMessage({ type: 'SPA_ROUTE_CHANGED', url: location.href }).then((res) => {
          if (res && res.cleared) {
            setTimeout(() => scanAll({ force: false }), 350);
          }
        }).catch(() => {});
      } catch {}
      scheduleActiveVideoReport(true);
      return;
    }
    if (data.kind === 'HOOK_MEDIA' && data.payload && data.payload.url) {
      const p = data.payload;
      const det = p.category
        ? p
        : detectMedia({
            url: p.url,
            mime: p.mime,
            size: p.size,
            domHint: p.mime && p.mime.startsWith('video/') ? 'video' : p.mime && p.mime.startsWith('audio/') ? 'audio' : ''
          });
      if (!det) return;
      queueItem({
        ...det,
        url: p.url,
        size: p.size || det.size || 0,
        mseCodecs: p.mseCodecs || '',
        source: 'hook'
      });
    }
  });

  // Read page-local blob: or virtual: URL when requested by UI for download / preview
  async function readBlobOrVirtual(url) {
    if (virtualRegistry.has(url)) {
      const entry = virtualRegistry.get(url);
      return { ok: true, dataUrl: entry.dataUrl, mime: entry.mime, size: entry.size };
    }
    if (url.startsWith('blob:')) {
      try {
        const resp = await fetch(url);
        const blob = await resp.blob();
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(new Error('读取 Blob 失败'));
          reader.readAsDataURL(blob);
        });
        return { ok: true, dataUrl, mime: blob.type || 'application/octet-stream', size: blob.size };
      } catch (err) {
        return {
          ok: false,
          isMediaSource: true,
          error: '此 Blob 为 MediaSource 流媒体容器，请使用关联的 M3U8/MPD 或百宝箱音画录制下载'
        };
      }
    }
    return { ok: false, error: '未找到本地虚拟资源，请刷新后重试' };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return false;
    if (msg.type === 'TRIGGER_DOM_SCAN') {
      scanAll({ force: true });
      reportActiveVideoSnapshot(true);
      sendResponse({ ok: true });
      return true;
    }
    if (msg.type === 'READ_BLOB_OR_VIRTUAL') {
      readBlobOrVirtual(msg.url).then(sendResponse);
      return true;
    }
    if (msg.type === 'HIGHLIGHT_MEDIA_ELEMENT') {
      sendResponse(highlightMediaInPage(msg));
      return true;
    }
    return false;
  });

  function hasInlineBgUrl(el) {
    if (!el || !el.style) return false;
    const bg = el.style.backgroundImage || el.style.background || el.style.maskImage || el.style.webkitMaskImage || '';
    return Boolean(bg && bg.includes('url('));
  }

  // Initial scan + dynamic incremental observer
  function bootScanner() {
    scanAll({ force: false });
    scheduleActiveVideoReport(true);
    // Second pass after lazy-loaded media settles (non-forced: skips already-scanned static nodes & canvases)
    setTimeout(() => {
      scanAll({ force: false });
      reportActiveVideoSnapshot(false);
    }, 1600);

    // Track active playing video smoothly on play/loadedmetadata/scroll
    document.addEventListener(
      'play',
      (e) => {
        if (e.target && e.target.tagName === 'VIDEO') {
          scanVideoElement(e.target);
          scheduleActiveVideoReport(true);
        }
      },
      true
    );
    document.addEventListener(
      'loadedmetadata',
      (e) => {
        if (e.target && e.target.tagName === 'VIDEO') {
          scanVideoElement(e.target);
          scheduleActiveVideoReport(false);
        }
      },
      true
    );
    window.addEventListener('scroll', () => scheduleActiveVideoReport(false), { passive: true });

    const observer = new MutationObserver((mutations) => {
      let queued = false;
      for (const m of mutations) {
        if (m.type === 'childList' && m.addedNodes.length > 0) {
          for (const node of m.addedNodes) {
            if (!node || node.nodeType !== 1) continue;
            if (node.id === 'lumina-float-host' || (node.closest && node.closest('#lumina-float-host'))) continue;
            pendingAddedRoots.add(node);
            queued = true;
          }
        } else if (m.type === 'attributes' && m.target && m.target.nodeType === 1) {
          const target = m.target;
          if (target.id === 'lumina-float-host' || (target.closest && target.closest('#lumina-float-host'))) continue;
          if (m.attributeName === 'style') {
            // Only re-scan elements whose inline style actually introduces a url(...) background/mask
            if (hasInlineBgUrl(target)) {
              scannedCssElements.delete(target);
              pendingAttrElements.add(target);
              queued = true;
            }
          } else {
            pendingAttrElements.add(target);
            queued = true;
          }
        }
      }
      if (queued) {
        scheduleIncrementalFlush();
      }
    });

    if (document.body) {
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['src', 'srcset', 'data-src', 'style']
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootScanner, { once: true });
  } else {
    bootScanner();
  }
})();
