/* ==========================================================================
   Lumina Sniffer — HLS (.m3u8) Parser & Browser-Side Merger Downloader
   Supports Master Playlists, Media Segments, #EXT-X-MAP, and AES-128-CBC
   ========================================================================== */
(function (root) {
  'use strict';

  function resolveUrl(rel, base) {
    try {
      return new URL(rel, base).href;
    } catch {
      return rel;
    }
  }

  function parseAttrList(raw) {
    const out = {};
    const re = /([A-Z0-9-]+)=("([^"]*)"|([^,]*))/g;
    let m;
    while ((m = re.exec(raw)) !== null) {
      out[m[1]] = m[3] !== undefined ? m[3] : m[4];
    }
    return out;
  }

  function parseM3u8(text, baseUrl) {
    const lines = String(text || '')
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);

    const isMaster = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'));
    if (isMaster) {
      const variants = [];
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].startsWith('#EXT-X-STREAM-INF:')) {
          const attrs = parseAttrList(lines[i].slice('#EXT-X-STREAM-INF:'.length));
          let nextUrl = '';
          for (let j = i + 1; j < lines.length; j++) {
            if (!lines[j].startsWith('#')) {
              nextUrl = resolveUrl(lines[j], baseUrl);
              i = j;
              break;
            }
          }
          if (nextUrl) {
            variants.push({
              url: nextUrl,
              resolution: attrs.RESOLUTION || '未知分辨率',
              bandwidth: Number(attrs.BANDWIDTH || 0),
              codecs: attrs.CODECS || ''
            });
          }
        }
      }
      variants.sort((a, b) => b.bandwidth - a.bandwidth);
      return { type: 'master', baseUrl, variants };
    }

    const segments = [];
    let currentKey = null;
    let initMapUrl = '';
    let initMapKey = null;
    let initMapSeq = 0;
    let mediaSeq = 0;
    let pendingDuration = 0;
    let totalDuration = 0;

    for (const line of lines) {
      if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
        mediaSeq = parseInt(line.split(':')[1], 10) || 0;
      } else if (line.startsWith('#EXT-X-MAP:')) {
        const attrs = parseAttrList(line.slice('#EXT-X-MAP:'.length));
        if (attrs.URI) {
          initMapUrl = resolveUrl(attrs.URI, baseUrl);
          initMapKey = currentKey ? { ...currentKey } : null;
          initMapSeq = mediaSeq;
        }
      } else if (line.startsWith('#EXT-X-KEY:')) {
        const attrs = parseAttrList(line.slice('#EXT-X-KEY:'.length));
        if (attrs.METHOD === 'NONE') {
          currentKey = null;
        } else {
          currentKey = {
            method: attrs.METHOD || 'UNKNOWN',
            uri: attrs.URI ? resolveUrl(attrs.URI, baseUrl) : '',
            iv: attrs.IV || ''
          };
        }
      } else if (line.startsWith('#EXTINF:')) {
        const d = parseFloat(line.slice('#EXTINF:'.length).split(',')[0]);
        pendingDuration = Number.isFinite(d) ? d : 0;
      } else if (!line.startsWith('#')) {
        const seq = mediaSeq + segments.length;
        segments.push({
          url: resolveUrl(line, baseUrl),
          duration: pendingDuration,
          seq,
          key: currentKey ? { ...currentKey } : null
        });
        totalDuration += pendingDuration;
        pendingDuration = 0;
      }
    }

    const hasInitEncryption = Boolean(initMapKey && initMapKey.method && initMapKey.method !== 'NONE');
    const encrypted = hasInitEncryption || segments.some((s) => s.key && s.key.method && s.key.method !== 'NONE');
    const encryptionMethod = encrypted
      ? (segments.find((s) => s.key)?.key.method || (initMapKey && initMapKey.method) || 'AES-128')
      : 'NONE';

    return {
      type: 'media',
      baseUrl,
      initMapUrl,
      initMapKey,
      initMapSeq,
      segments,
      totalDuration: Math.round(totalDuration),
      encrypted,
      encryptionMethod
    };
  }

  function hexToIv(hexStr, seq) {
    const out = new Uint8Array(16);
    if (hexStr) {
      const clean = hexStr.replace(/^0x/i, '').padStart(32, '0').slice(-32);
      for (let i = 0; i < 16; i++) {
        out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
      }
      return out;
    }
    // Standard HLS spec: default IV is 128-bit big-endian media sequence number
    const view = new DataView(out.buffer);
    view.setUint32(12, seq >>> 0, false);
    return out;
  }

  function sleepAbortable(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        reject(new Error('已取消下载'));
        return;
      }
      const timer = setTimeout(() => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      function onAbort() {
        clearTimeout(timer);
        reject(new Error('已取消下载'));
      }
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  function isNonRetryableHttpStatus(status) {
    return status === 400 || status === 401 || status === 403 || status === 404 || status === 410 || status === 451;
  }

  async function fetchArrayBuffer(url, signal, maxRetries = 2) {
    let lastErr = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (signal && signal.aborted) throw new Error('已取消下载');
      try {
        let resp;
        try {
          resp = await fetch(url, { credentials: 'include', signal });
        } catch (credErr) {
          if (signal && signal.aborted) throw new Error('已取消下载');
          // Some CDNs send Access-Control-Allow-Origin: * which rejects credentials: 'include'
          resp = await fetch(url, { credentials: 'omit', signal });
        }
        if (!resp.ok) {
          const httpErr = new Error(`HTTP ${resp.status}`);
          httpErr.status = resp.status;
          if (isNonRetryableHttpStatus(resp.status) || attempt >= maxRetries) {
            throw httpErr;
          }
          lastErr = httpErr;
          await sleepAbortable(450 * (attempt + 1), signal);
          continue;
        }
        return await resp.arrayBuffer();
      } catch (err) {
        if ((signal && signal.aborted) || (err && err.name === 'AbortError')) {
          throw new Error('已取消下载');
        }
        if (err && isNonRetryableHttpStatus(Number(err.status))) {
          throw err;
        }
        lastErr = err;
        if (attempt >= maxRetries) throw err;
        await sleepAbortable(450 * (attempt + 1), signal);
      }
    }
    throw lastErr || new Error('抓取分片失败');
  }

  const DEFAULT_MAX_MEMORY_MERGE_BYTES = 1024 * 1024 * 1024; // 1GB fallback when OPFS is unavailable
  const DEFAULT_MAX_DISK_MERGE_BYTES = 8 * 1024 * 1024 * 1024; // 8GB ceiling in OPFS disk-streaming mode

  async function openOpfsDiskWriter(opfsRootProvider, prefix = 'lumina_m3u8', ext = 'mp4') {
    let rootDir = null;
    try {
      if (typeof opfsRootProvider === 'function') {
        rootDir = await opfsRootProvider();
      } else if (
        typeof navigator !== 'undefined' &&
        navigator.storage &&
        typeof navigator.storage.getDirectory === 'function'
      ) {
        rootDir = await navigator.storage.getDirectory();
      }
    } catch {
      return null;
    }
    if (!rootDir || typeof rootDir.getFileHandle !== 'function') return null;

    const safeExt = String(ext || 'mp4').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'mp4';
    const fileName = `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${safeExt}`;
    let fileHandle = null;
    let writable = null;
    let closed = false;
    let removed = false;

    try {
      fileHandle = await rootDir.getFileHandle(fileName, { create: true });
      if (typeof fileHandle.createWritable !== 'function') {
        try { await rootDir.removeEntry(fileName); } catch {}
        return null;
      }
      writable = await fileHandle.createWritable();
    } catch {
      try { await rootDir.removeEntry(fileName); } catch {}
      return null;
    }

    return {
      fileName,
      async write(chunk) {
        await writable.write(chunk);
      },
      async finish(mimeType = '') {
        if (!closed) {
          closed = true;
          await writable.close();
        }
        const file = await fileHandle.getFile();
        // Zero-copy typed slice ensures Chrome receives exact video/mp4 or video/mp2t MIME instead of "" (which Chrome may rename to .txt)
        if (mimeType && file && typeof file.slice === 'function') {
          return file.slice(0, file.size, mimeType);
        }
        return file;
      },
      async abortAndRemove() {
        if (!closed) {
          closed = true;
          try {
            if (typeof writable.abort === 'function') await writable.abort();
            else await writable.close();
          } catch {
            // Ignore
          }
        }
        if (!removed) {
          removed = true;
          try {
            await rootDir.removeEntry(fileName);
          } catch {
            // Ignore
          }
        }
      }
    };
  }

  async function installTempM3u8DnrRules(parsed, referer) {
    if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
      return [];
    }
    const urls = [];
    if (parsed.baseUrl) urls.push(parsed.baseUrl);
    if (parsed.initMapUrl) urls.push(parsed.initMapUrl);
    if (parsed.initMapKey && parsed.initMapKey.uri) urls.push(parsed.initMapKey.uri);
    for (const seg of parsed.segments || []) {
      if (seg.url) urls.push(seg.url);
      if (seg.key && seg.key.uri) urls.push(seg.key.uri);
    }
    if (!urls.length) return [];
    try {
      const resp = await chrome.runtime.sendMessage({
        type: 'INSTALL_M3U8_HEADER_RULES',
        urls,
        referer: referer || ''
      });
      return resp && Array.isArray(resp.ruleIds) ? resp.ruleIds : [];
    } catch {
      return [];
    }
  }

  async function removeTempM3u8DnrRules(ruleIds) {
    if (!Array.isArray(ruleIds) || !ruleIds.length) return;
    if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
      return;
    }
    try {
      await chrome.runtime.sendMessage({
        type: 'REMOVE_M3U8_HEADER_RULES',
        ruleIds
      });
    } catch {
      // Ignore cleanup failures
    }
  }

  async function downloadAndMergeM3u8(parsed, options) {
    const opts = options || {};
    const {
      onProgress,
      signal: externalSignal,
      concurrency = 6,
      referer = '',
      useOpfs = true,
      skipDnrRules = false,
      getOpfsRoot = null,
      maxRetries = 2
    } = opts;

    if (!parsed || parsed.type !== 'media' || !parsed.segments.length) {
      throw new Error('没有可下载的流媒体分片');
    }

    if (parsed.encrypted && parsed.encryptionMethod !== 'AES-128') {
      throw new Error(`此流使用 ${parsed.encryptionMethod} DRM 加密，建议使用专业工具处理`);
    }

    const internalController = typeof AbortController === 'function' ? new AbortController() : null;
    const effectiveSignal = internalController ? internalController.signal : externalSignal;
    let onExternalAbort = null;
    if (externalSignal && internalController) {
      if (externalSignal.aborted) {
        internalController.abort();
      } else {
        onExternalAbort = () => internalController.abort();
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    const keyCache = new Map();
    async function getCryptoKey(uri) {
      if (keyCache.has(uri)) return keyCache.get(uri);
      const rawKey = await fetchArrayBuffer(uri, effectiveSignal, maxRetries);
      const key = await crypto.subtle.importKey('raw', rawKey, { name: 'AES-CBC' }, false, ['decrypt']);
      keyCache.set(uri, key);
      return key;
    }

    const outExt = parsed.initMapUrl ? 'mp4' : 'ts';
    const outMime = parsed.initMapUrl ? 'video/mp4' : 'video/mp2t';
    const dnrRuleIds = skipDnrRules ? [] : await installTempM3u8DnrRules(parsed, referer);
    const diskWriter = useOpfs ? await openOpfsDiskWriter(getOpfsRoot, 'lumina_m3u8', outExt) : null;
    const storageMode = diskWriter ? 'opfs' : 'memory';
    const hasExplicitLimit = opts.maxTotalBytes !== undefined && opts.maxTotalBytes !== null;
    const maxTotalBytes = hasExplicitLimit
      ? Number(opts.maxTotalBytes)
      : diskWriter
      ? DEFAULT_MAX_DISK_MERGE_BYTES
      : DEFAULT_MAX_MEMORY_MERGE_BYTES;

    let succeeded = false;
    try {
      const total = parsed.segments.length;
      const memoryBuffers = diskWriter ? null : new Array(total);
      const pendingDiskChunks = diskWriter ? new Map() : null;
      const maxAheadWindow = Math.max(concurrency * 3, 18);
      const slotWaiters = [];
      let nextWriteIdx = 0;
      let flushChain = Promise.resolve();
      let flushError = null;
      let completed = 0;
      let totalBytes = 0;
      let cursor = 0;

      function wakeSlotWaiters() {
        const snapshot = slotWaiters.splice(0, slotWaiters.length);
        for (const fn of snapshot) {
          fn();
        }
      }

      if (effectiveSignal) {
        effectiveSignal.addEventListener('abort', wakeSlotWaiters, { once: true });
      }

      function waitForWindowSlot(idx) {
        if (!diskWriter || idx < nextWriteIdx + maxAheadWindow) return Promise.resolve();
        return new Promise((resolve) => {
          const check = () => {
            if (
              flushError ||
              (effectiveSignal && effectiveSignal.aborted) ||
              idx < nextWriteIdx + maxAheadWindow
            ) {
              resolve();
            } else {
              slotWaiters.push(check);
            }
          };
          slotWaiters.push(check);
        });
      }

      function scheduleDiskFlush() {
        if (!diskWriter) return;
        flushChain = flushChain.then(async () => {
          while (pendingDiskChunks.has(nextWriteIdx)) {
            if (effectiveSignal && effectiveSignal.aborted) {
              throw new Error('已取消下载');
            }
            const chunk = pendingDiskChunks.get(nextWriteIdx);
            pendingDiskChunks.delete(nextWriteIdx);
            await diskWriter.write(chunk);
            nextWriteIdx++;
            wakeSlotWaiters();
          }
        }).catch((err) => {
          flushError = err;
          if (internalController && !internalController.signal.aborted) {
            internalController.abort();
          }
          wakeSlotWaiters();
        });
      }

      let initBuffer = null;
      if (parsed.initMapUrl) {
        if (effectiveSignal && effectiveSignal.aborted) throw new Error('已取消下载');
        initBuffer = await fetchArrayBuffer(parsed.initMapUrl, effectiveSignal, maxRetries);
        if (parsed.initMapKey && parsed.initMapKey.method === 'AES-128' && parsed.initMapKey.uri) {
          const cryptoKey = await getCryptoKey(parsed.initMapKey.uri);
          const iv = hexToIv(parsed.initMapKey.iv, parsed.initMapSeq || 0);
          initBuffer = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, cryptoKey, initBuffer);
        }
        totalBytes += initBuffer.byteLength;
        if (maxTotalBytes > 0 && totalBytes > maxTotalBytes) {
          if (internalController) internalController.abort();
          throw new Error(
            `流媒体体积超出浏览器合并${diskWriter ? '存储' : '内存'}上限 (${Math.round(maxTotalBytes / (1024 * 1024))}MB)，请改用 FFmpeg 命令下载`
          );
        }
        if (diskWriter) {
          await diskWriter.write(initBuffer);
          initBuffer = null;
        }
      }

      async function worker() {
        while (cursor < total) {
          if (flushError) throw flushError;
          if (effectiveSignal && effectiveSignal.aborted) {
            throw new Error('已取消下载');
          }
          const idx = cursor++;
          if (diskWriter && idx >= nextWriteIdx + maxAheadWindow) {
            await waitForWindowSlot(idx);
            if (flushError) throw flushError;
            if (effectiveSignal && effectiveSignal.aborted) {
              throw new Error('已取消下载');
            }
          }

          const seg = parsed.segments[idx];
          let buf;
          try {
            buf = await fetchArrayBuffer(seg.url, effectiveSignal, maxRetries);

            if (seg.key && seg.key.method === 'AES-128' && seg.key.uri) {
              const cryptoKey = await getCryptoKey(seg.key.uri);
              const iv = hexToIv(seg.key.iv, seg.seq);
              buf = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, cryptoKey, buf);
            }
          } catch (err) {
            if (internalController && !internalController.signal.aborted) {
              internalController.abort();
            }
            wakeSlotWaiters();
            throw err;
          }

          totalBytes += buf.byteLength;
          if (maxTotalBytes > 0 && totalBytes > maxTotalBytes) {
            if (internalController && !internalController.signal.aborted) {
              internalController.abort();
            }
            wakeSlotWaiters();
            throw new Error(
              `流媒体体积超出浏览器合并${diskWriter ? '存储' : '内存'}上限 (${Math.round(maxTotalBytes / (1024 * 1024))}MB)，请改用 FFmpeg 命令下载`
            );
          }

          if (diskWriter) {
            pendingDiskChunks.set(idx, buf);
            scheduleDiskFlush();
          } else {
            memoryBuffers[idx] = buf;
          }

          completed++;
          if (onProgress) {
            onProgress({ completed, total, totalBytes, storageMode });
          }
        }
      }

      const workers = [];
      const poolSize = Math.min(concurrency, total);
      for (let i = 0; i < poolSize; i++) workers.push(worker());
      await Promise.all(workers);

      if (diskWriter) {
        await flushChain;
        if (flushError) throw flushError;
      }

      const ext = outExt;
      const mime = outMime;
      let blob;
      if (diskWriter) {
        blob = await diskWriter.finish(mime);
      } else {
        const parts = initBuffer ? [initBuffer, ...memoryBuffers] : memoryBuffers;
        blob = new Blob(parts, { type: mime });
      }
      succeeded = true;
      return {
        blob,
        ext,
        mime,
        totalBytes,
        storageMode,
        opfsFileName: diskWriter ? diskWriter.fileName : ''
      };
    } finally {
      if (!succeeded && diskWriter) {
        await diskWriter.abortAndRemove();
      }
      if (externalSignal && onExternalAbort) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
      if (!skipDnrRules) {
        await removeTempM3u8DnrRules(dnrRuleIds);
      }
    }
  }

  function sanitizeFfmpegUrl(rawUrl) {
    const raw = String(rawUrl || '').trim();
    if (!raw || /[\x00-\x1f\x7f]/.test(raw)) {
      throw new Error('无效的流媒体 URL（包含非法控制字符或换行）');
    }
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error('无效的流媒体 URL');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('仅支持 http/https 流媒体 URL');
    }
    return parsed.href
      .replace(/\\/g, '%5C')
      .replace(/"/g, '%22')
      .replace(/`/g, '%60')
      .replace(/\$/g, '%24');
  }

  function sanitizeFfmpegOutputName(filename) {
    const base = String(filename || 'video')
      .replace(/[\x00-\x1f\x7f]/g, '')
      .replace(/\.[a-z0-9]{1,12}$/i, '')
      .replace(/[<>:"/\\|?*$`!;()[\]{}&^~']/g, '_')
      .replace(/\s+/g, '_')
      .replace(/^\.+|\.+$/g, '')
      .slice(0, 80);
    return (base || 'video') + '.mp4';
  }

  function buildFfmpegCommand(url, filename) {
    const safeUrl = sanitizeFfmpegUrl(url);
    const safeOut = sanitizeFfmpegOutputName(filename);
    return `ffmpeg -i "${safeUrl}" -c copy -bsf:a aac_adtstoasc "${safeOut}"`;
  }

  function isM3u8StreamItem(item) {
    if (!item || !item.url || item.isSegment) return false;
    if (item.url.startsWith('blob:') || item.url.startsWith('virtual:') || item.url.startsWith('data:')) return false;
    const fmt = String(item.format || '').toUpperCase();
    return (
      item.category === 'stream' &&
      (fmt === 'M3U8' || fmt === 'M3U' || /\.m3u8(\?|$|#)/i.test(item.url) || /\/m3u8(\?|$|\/)/i.test(item.url))
    );
  }

  function isMpdStreamItem(item) {
    if (!item || !item.url || item.isSegment) return false;
    if (item.url.startsWith('blob:') || item.url.startsWith('virtual:') || item.url.startsWith('data:')) return false;
    const fmt = String(item.format || '').toUpperCase();
    return item.category === 'stream' && (fmt === 'MPD' || /\.mpd(\?|$|#)/i.test(item.url));
  }

  function isDirectHttpVideoItem(item) {
    if (!item || !item.url || item.isSegment) return false;
    return item.category === 'video' && /^https?:/i.test(item.url);
  }

  function isMediaSourceBlobCandidate(item) {
    if (!item || typeof item.url !== 'string' || !item.url.startsWith('blob:')) return false;
    return item.category === 'video' || item.category === 'stream' || Boolean(item.mseCodecs);
  }

  /**
   * Resolve the best downloadable real stream/video in the same tab for a MediaSource blob: container.
   * Priority: M3U8 playlist > direct HTTP video > MPD manifest.
   */
  function resolveRelatedStreamForBlob(blobItem, items) {
    if (!isMediaSourceBlobCandidate(blobItem) || !Array.isArray(items) || !items.length) {
      return null;
    }

    const blobTs = Number(blobItem.updatedAt || blobItem.timestamp || 0);
    const blobFrame = blobItem.frameId;
    const adRe = /(?:^|[/?&._-])(ad|ads|advert|preroll|midroll|sponsor)(?:$|[/?&._-])/i;
    const masterRe = /(master|playlist|index|manifest|1080|720|4k|uhd|hd)/i;

    function scoreCandidate(cand, kind) {
      let score = 0;
      if (blobFrame != null && cand.frameId != null && cand.frameId === blobFrame) score += 30;
      if (!adRe.test(cand.url)) score += 14;
      if (kind === 'm3u8') {
        if (masterRe.test(cand.url)) score += 15;
        if ((cand.size || 0) >= 512) score += 10;
      } else if (kind === 'video') {
        if ((cand.size || 0) >= 100 * 1024) score += 16;
        if (blobItem.width && cand.width && blobItem.width === cand.width) score += 12;
      }
      const candTs = Number(cand.updatedAt || cand.timestamp || 0);
      if (blobTs > 0 && candTs > 0) {
        const diffSec = Math.abs(blobTs - candTs) / 1000;
        if (diffSec <= 15) score += 12;
        else if (diffSec <= 60) score += 6;
      }
      return score;
    }

    function pickBest(list, kind) {
      if (!list.length) return null;
      const ranked = list
        .map((cand) => ({ cand, score: scoreCandidate(cand, kind), ts: Number(cand.updatedAt || cand.timestamp || 0) }))
        .sort((a, b) => b.score - a.score || (b.cand.size || 0) - (a.cand.size || 0) || b.ts - a.ts);
      return ranked[0].cand;
    }

    const m3u8s = items.filter((it) => it && it.key !== blobItem.key && isM3u8StreamItem(it));
    const bestM3u8 = pickBest(m3u8s, 'm3u8');
    if (bestM3u8) return { kind: 'm3u8', item: bestM3u8 };

    const videos = items.filter((it) => it && it.key !== blobItem.key && isDirectHttpVideoItem(it));
    const bestVideo = pickBest(videos, 'video');
    if (bestVideo) return { kind: 'video', item: bestVideo };

    const mpds = items.filter((it) => it && it.key !== blobItem.key && isMpdStreamItem(it));
    const bestMpd = pickBest(mpds, 'mpd');
    if (bestMpd) return { kind: 'mpd', item: bestMpd };

    return null;
  }

  async function removeOpfsTempFile(fileName, opfsRootProvider) {
    if (!fileName) return false;
    try {
      const rootDir =
        typeof opfsRootProvider === 'function'
          ? await opfsRootProvider()
          : typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.getDirectory === 'function'
          ? await navigator.storage.getDirectory()
          : null;
      if (!rootDir || typeof rootDir.removeEntry !== 'function') return false;
      await rootDir.removeEntry(fileName);
      return true;
    } catch {
      return false;
    }
  }

  async function sweepOrphanOpfsTempFiles(activeNames, opfsRootProvider, prefix = 'lumina_m3u8_') {
    try {
      const rootDir =
        typeof opfsRootProvider === 'function'
          ? await opfsRootProvider()
          : typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.getDirectory === 'function'
          ? await navigator.storage.getDirectory()
          : null;
      if (!rootDir || typeof rootDir.entries !== 'function') return 0;
      const keep = activeNames instanceof Set ? activeNames : new Set(activeNames || []);
      let removed = 0;
      for await (const [name] of rootDir.entries()) {
        if (typeof name === 'string' && name.startsWith(prefix) && !keep.has(name)) {
          try {
            await rootDir.removeEntry(name);
            removed++;
          } catch {
            // Ignore locked or already deleted entries
          }
        }
      }
      return removed;
    } catch {
      return 0;
    }
  }

  const api = {
    parseM3u8,
    downloadAndMergeM3u8,
    buildFfmpegCommand,
    isM3u8StreamItem,
    isMediaSourceBlobCandidate,
    resolveRelatedStreamForBlob,
    removeOpfsTempFile,
    sweepOrphanOpfsTempFiles,
    DEFAULT_MAX_MEMORY_MERGE_BYTES,
    DEFAULT_MAX_DISK_MERGE_BYTES
  };

  root.LuminaM3u8 = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
