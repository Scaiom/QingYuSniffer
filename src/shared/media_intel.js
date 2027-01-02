/* ==========================================================================
   Lumina Sniffer — Media Intelligence Engine (v1.3.0)
   1. Image deduplication & CDN high-resolution original URL upgrader
   2. Active playing <video> matching & pinning scorer
   3. DASH (.mpd / .m4s) audio+video track pairing & safe FFmpeg command builder
   ========================================================================== */
(function (root) {
  'use strict';

  // -------------------- 1. CDN High-Res Original URL Upgrader --------------------

  const STRIP_IMG_TRANSFORM_PARAMS = [
    'x-oss-process',
    'imageView2',
    'imageMogr2',
    'x-bce-process',
    'x-cos-process',
    'watermark',
    'w',
    'h',
    'width',
    'height',
    'resize',
    'quality',
    'q',
    'dpr',
    'fit',
    'crop',
    'auto'
  ];

  function upgradeToOriginalImageUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string' || !/^https?:/i.test(rawUrl)) {
      return { url: rawUrl || '', upgraded: false, rule: '' };
    }
    try {
      const u = new URL(rawUrl);
      const host = u.hostname.toLowerCase();
      let pathname = u.pathname;
      let upgraded = false;
      let rule = '';

      // 1. Weibo (sinaimg.cn): /orj360/, /mw690/, /bmiddle/, /thumb150/, /wap360/ -> /large/
      if (/(?:^|\.)sinaimg\.cn$/i.test(host)) {
        const nextPath = pathname.replace(
          /^\/(orj\d+|mw\d+|bmiddle|thumbnail|thumb\d+|wap\d+|square|small)\//i,
          '/large/'
        );
        if (nextPath !== pathname) {
          u.pathname = nextPath;
          return { url: u.href, upgraded: true, rule: 'weibo-large' };
        }
      }

      // 2. X / Twitter (pbs.twimg.com): name=small|medium|360x360|large -> name=orig
      if (host === 'pbs.twimg.com' && u.pathname.includes('/media/')) {
        const curName = (u.searchParams.get('name') || '').toLowerCase();
        if (curName !== 'orig') {
          u.searchParams.set('name', 'orig');
          return { url: u.href, upgraded: true, rule: 'twitter-orig' };
        }
      }

      // 3. Bilibili (hdslb.com): strip @320w_200h_1c.webp suffix
      if (/(?:^|\.)hdslb\.com$/i.test(host) && /@[^/]+$/.test(pathname)) {
        u.pathname = pathname.replace(/@[^/]+$/, '');
        return { url: u.href, upgraded: true, rule: 'bili-orig' };
      }

      // 4. Taobao / Tmall / AliCDN: strip _200x200.jpg_.webp or _400x400q90.jpg
      if (/(?:^|\.)(alicdn\.com|tbcdn\.cn)$/i.test(host)) {
        const nextPath = pathname.replace(/_\d+x\d+(?:xz|q\d+)?(?:\.[a-z0-9]+)?(?:_\.webp)?$/i, '');
        if (nextPath !== pathname && /\.(jpe?g|png|webp|avif|gif)$/i.test(nextPath)) {
          u.pathname = nextPath;
          return { url: u.href, upgraded: true, rule: 'alicdn-orig' };
        }
      }

      // 5. JD (360buyimg.com): /n1/.. /n9/ or /s200x200_jfs/ -> /n0/ and /jfs/
      if (/(?:^|\.)360buyimg\.com$/i.test(host)) {
        const nextPath = pathname
          .replace(/\/n[1-9]\//i, '/n0/')
          .replace(/\/s\d+x\d+_jfs\//i, '/jfs/');
        if (nextPath !== pathname) {
          u.pathname = nextPath;
          return { url: u.href, upgraded: true, rule: 'jd-orig' };
        }
      }

      // 6. Aliyun OSS / Tencent COS / Qiniu / Baidu BOS transform query params
      if (
        u.searchParams.has('x-oss-process') ||
        u.searchParams.has('x-cos-process') ||
        u.searchParams.has('x-bce-process') ||
        /[?&](?:imageView2|imageMogr2)\//.test(u.search)
      ) {
        // Keep auth/signature params intact while removing pure resize/quality pipeline params
        const hasAuthSig =
          u.searchParams.has('Signature') ||
          u.searchParams.has('OSSAccessKeyId') ||
          u.searchParams.has('sign') ||
          u.searchParams.has('q-signature') ||
          u.searchParams.has('token');
        if (!hasAuthSig) {
          for (const k of ['x-oss-process', 'x-cos-process', 'x-bce-process']) {
            if (u.searchParams.has(k)) {
              u.searchParams.delete(k);
              upgraded = true;
              rule = 'cloud-oss-orig';
            }
          }
          if (/[?&](?:imageView2|imageMogr2)\//.test(u.search)) {
            const cleanSearch = u.search
              .replace(/([?&])(?:imageView2|imageMogr2)\/[^&]*/gi, '$1')
              .replace(/[?&]+$/, '')
              .replace(/\?&/, '?');
            if (cleanSearch !== u.search) {
              u.search = cleanSearch;
              upgraded = true;
              rule = 'qiniu-cos-orig';
            }
          }
          if (upgraded) return { url: u.href, upgraded: true, rule };
        }
      }

      return { url: rawUrl, upgraded: false, rule: '' };
    } catch {
      return { url: rawUrl, upgraded: false, rule: '' };
    }
  }

  /**
   * Compute a canonical dedupe group key so different resize/format variants of
   * the same image (e.g. thumb vs large, @320w vs orig, ~tplv-resize vs raw,
   * !nd_dft_... vs orig, .webp vs .jpg) collapse into one card.
   */
  function computeMediaDedupeGroupKey(item) {
    if (!item || !item.url) return '';
    if (item.category !== 'image' || item.isVirtual || item.isDataUrl || item.isBlob) {
      return item.key || item.url;
    }
    const up = upgradeToOriginalImageUrl(item.url);
    const candidate = up.url || item.url;
    try {
      const u = new URL(candidate);
      const host = u.hostname.toLowerCase();
      let path = u.pathname;

      // Normalize CDN host shard prefixes (p1/p3/p9-sign.douyinpic.com, sns-webpic-qc, wx1..wx4.sinaimg.cn)
      const normHost = host
        .replace(/^(?:wx|tvax|tva)\d+\.sinaimg\.cn$/, 'sinaimg.cn')
        .replace(/^p\d+(?:-[a-z0-9]+)?\.douyinpic\.com$/, 'douyinpic.com')
        .replace(/^p\d+(?:-[a-z0-9]+)?\.byteimg\.com$/, 'byteimg.com')
        .replace(/^sns-webpic-[a-z0-9]+\.xhscdn\.com$/, 'xhscdn.com')
        .replace(/^i\d+\.hdslb\.com$/, 'hdslb.com')
        .replace(/^img\d+\.360buyimg\.com$/, '360buyimg.com');

      // Strip ByteDance ~tplv-... and Xiaohongshu !... and Bilibili @... variant suffixes
      path = path
        .replace(/~tplv-[^/]+$/i, '')
        .replace(/![^/]+$/i, '')
        .replace(/@[^/]+$/i, '')
        .replace(/_\d+x\d+(?:xz|q\d+)?(?:\.[a-z0-9]+)?(?:_\.webp)?$/i, '')
        .replace(/\.(jpe?g|png|webp|avif|awebp|gif|heic)$/i, '');

      // Keep identity query params (like id/media_id/wx_fmt excluded), strip pure resize/format params
      const kept = [];
      for (const [k, v] of u.searchParams.entries()) {
        const lk = k.toLowerCase();
        if (
          STRIP_IMG_TRANSFORM_PARAMS.includes(lk) ||
          lk === 'format' ||
          lk === 'fmt' ||
          lk === 'wx_fmt' ||
          lk === 'tp' ||
          lk === 'name' ||
          lk === 'x-expires' ||
          lk === 'x-signature' ||
          lk === 'from'
        ) {
          continue;
        }
        // Only keep short deterministic asset IDs, drop long expiring tokens for grouping
        if (v.length <= 48 && /^(id|pid|pic|img|file|key|hash|aid|mid|vid)$/i.test(lk)) {
          kept.push(`${lk}=${v}`);
        }
      }
      kept.sort();
      return `img:${normHost}${path}${kept.length ? '?' + kept.join('&') : ''}`;
    } catch {
      return item.key || item.url;
    }
  }

  function scoreImageVariantQuality(item) {
    if (!item) return 0;
    const pixels = Number(item.width || 0) * Number(item.height || 0);
    const size = Number(item.size || 0);
    let score = pixels * 10 + size;
    const up = upgradeToOriginalImageUrl(item.url);
    // Already-original URLs get a tie-breaking bonus over resized thumbs
    if (!up.upgraded) score += 50000;
    const fmt = String(item.format || '').toUpperCase();
    if (fmt === 'PNG' || fmt === 'JPG' || fmt === 'JPEG') score += 8000;
    if (fmt === 'AVIF' || fmt === 'WEBP') score += 4000;
    if (/orig|large|raw|full|master/i.test(item.url || '')) score += 25000;
    if (/thumb|small|tiny|mini|_s\.|orj360|wap360/i.test(item.url || '')) score -= 25000;
    return score;
  }

  /**
   * Collapse duplicate image variants into single representative items while
   * preserving `variants` and computing `originalUrl` for 1-click HD download.
   */
  function groupAndDedupeMediaItems(items, enabled = true) {
    const list = Array.isArray(items) ? items : [];
    if (!enabled) {
      return list.map((it) => {
        if (it && it.category === 'image') {
          const up = upgradeToOriginalImageUrl(it.url);
          return up.upgraded ? { ...it, originalUrl: up.url, originalUpgradeRule: up.rule, variants: [it] } : it;
        }
        return it;
      });
    }

    /** @type {Map<string, object[]>} */
    const imageGroups = new Map();
    const out = [];

    for (const item of list) {
      if (!item) continue;
      if (item.category !== 'image' || item.isVirtual || item.isDataUrl || item.isBlob) {
        out.push(item);
        continue;
      }
      const gKey = computeMediaDedupeGroupKey(item);
      if (!imageGroups.has(gKey)) {
        imageGroups.set(gKey, [item]);
        out.push({ __groupPlaceholder: gKey });
      } else {
        imageGroups.get(gKey).push(item);
      }
    }

    return out.map((entry) => {
      if (!entry || !entry.__groupPlaceholder) return entry;
      const group = imageGroups.get(entry.__groupPlaceholder) || [];
      const sorted = group.slice().sort((a, b) => scoreImageVariantQuality(b) - scoreImageVariantQuality(a));
      const best = sorted[0];
      const up = upgradeToOriginalImageUrl(best.url);
      // Preserve largest known dims/size and earliest/latest timestamps across merged variants
      let maxW = Number(best.width || 0);
      let maxH = Number(best.height || 0);
      let maxSize = Number(best.size || 0);
      let maxUpdatedAt = Number(best.updatedAt || best.timestamp || 0);
      for (const v of sorted) {
        if (Number(v.width || 0) * Number(v.height || 0) > maxW * maxH) {
          maxW = Number(v.width || 0);
          maxH = Number(v.height || 0);
        }
        if (Number(v.size || 0) > maxSize) maxSize = Number(v.size || 0);
        const ts = Number(v.updatedAt || v.timestamp || 0);
        if (ts > maxUpdatedAt) maxUpdatedAt = ts;
      }
      return {
        ...best,
        width: maxW,
        height: maxH,
        size: maxSize,
        updatedAt: maxUpdatedAt,
        originalUrl: up.upgraded ? up.url : '',
        originalUpgradeRule: up.upgraded ? up.rule : '',
        variants: sorted,
        variantCount: sorted.length
      };
    });
  }

  // -------------------- 2. Active Playing Video Matcher & Pinning --------------------

  function scoreActiveVideoMatch(item, activeVideoSnapshot) {
    if (!item || !activeVideoSnapshot) return 0;
    if (item.category !== 'video' && item.category !== 'stream') return 0;
    if (item.isSegment) return 0;

    let score = 0;
    const snap = activeVideoSnapshot;
    const snapSrc = String(snap.currentSrc || '');
    const itemUrl = String(item.url || '');

    // Exact URL match (non-blob direct video)
    if (snapSrc && !snapSrc.startsWith('blob:') && itemUrl && snapSrc === itemUrl) {
      score += 1000;
    }

    // Poster URL exact match
    if (snap.poster && item.poster && snap.poster === item.poster) {
      score += 240;
    }

    // Duration proximity match
    const sDur = Number(snap.duration || 0);
    const iDur = Number(item.duration || 0);
    if (sDur > 0 && iDur > 0) {
      const diff = Math.abs(sDur - iDur);
      if (diff <= 1.5) score += 140;
      else if (diff <= 3.5) score += 60;
      else if (diff > 10) score -= 40;
    }

    // Resolution / aspect ratio match
    const sW = Number(snap.width || 0);
    const sH = Number(snap.height || 0);
    const iW = Number(item.width || 0);
    const iH = Number(item.height || 0);
    if (sW > 0 && sH > 0 && iW > 0 && iH > 0) {
      if (Math.abs(sW - iW) <= 32 && Math.abs(sH - iH) <= 32) {
        score += 110;
      } else {
        const sRatio = sW / sH;
        const iRatio = iW / iH;
        if (Math.abs(sRatio - iRatio) <= 0.08) score += 40;
      }
    }

    if (item.isPlaying) score += 85;
    if (itemUrl.startsWith('http') && item.category === 'video') score += 35;

    // Recency relative to active video snapshot timestamp
    const snapTs = Number(snap.updatedAt || 0);
    const itemTs = Number(item.updatedAt || item.timestamp || 0);
    if (snapTs > 0 && itemTs > 0) {
      const dt = Math.abs(snapTs - itemTs);
      if (dt <= 6000) score += 55;
      else if (dt <= 20000) score += 25;
    }

    // Large real media > tiny teaser/ad clips
    if (Number(item.size || 0) >= 300 * 1024) score += 15;

    return score;
  }

  /**
   * Determine the single best item key corresponding to the user's currently
   * playing/primary <video> on the webpage.
   */
  function findActivePlayingVideoKey(items, activeVideoSnapshot) {
    const list = Array.isArray(items) ? items : [];
    if (!activeVideoSnapshot) {
      const marked = list.find((it) => it && it.isPlaying && !it.isSegment && it.category === 'video' && !String(it.url || '').startsWith('blob:'));
      return marked ? marked.key : '';
    }

    let bestKey = '';
    let bestScore = 0;
    for (const it of list) {
      if (!it || it.isSegment) continue;
      // Prefer real downloadable URL over raw blob placeholder if both exist
      const s = scoreActiveVideoMatch(it, activeVideoSnapshot);
      const effectiveScore = String(it.url || '').startsWith('blob:') ? s - 120 : s;
      if (effectiveScore > bestScore) {
        bestScore = effectiveScore;
        bestKey = it.key;
      }
    }
    return bestScore >= 70 ? bestKey : '';
  }

  // -------------------- 3. DASH (.mpd / .m4s) Parser & Track Pairer --------------------

  function resolveRelativeUrl(rel, base) {
    try {
      return new URL(rel, base).href;
    } catch {
      return rel || '';
    }
  }

  function decodeXmlEntities(str) {
    return String(str || '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
  }

  function parseXmlAttrs(tagStr) {
    const attrs = {};
    const re = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let m;
    while ((m = re.exec(tagStr)) !== null) {
      attrs[m[1]] = decodeXmlEntities(m[2] !== undefined ? m[2] : m[3]);
    }
    return attrs;
  }

  /**
   * Lightweight dependency-free DASH MPD manifest parser (works in Service Worker,
   * Browser UI, and Node tests without DOMParser).
   */
  function parseMpdManifest(xmlText, baseUrl) {
    const text = String(xmlText || '');
    const videoTracks = [];
    const audioTracks = [];
    if (!text.trim() || !/<MPD\b/i.test(text)) {
      return { ok: false, videoTracks, audioTracks, baseUrl };
    }

    const topBaseMatch = text.match(/<BaseURL[^>]*>([^<]+)<\/BaseURL>/i);
    const rootBase = topBaseMatch ? resolveRelativeUrl(decodeXmlEntities(topBaseMatch[1].trim()), baseUrl) : baseUrl;

    const adaptRe = /<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/gi;
    let adaptMatch;
    while ((adaptMatch = adaptRe.exec(text)) !== null) {
      const adaptAttrs = parseXmlAttrs(adaptMatch[1]);
      const adaptBody = adaptMatch[2];
      const adaptContentType = (adaptAttrs.contentType || '').toLowerCase();
      const adaptMime = (adaptAttrs.mimeType || '').toLowerCase();

      const repRe = /<Representation\b([^>]*)(?:\/>|>([\s\S]*?)<\/Representation>)/gi;
      let repMatch;
      while ((repMatch = repRe.exec(adaptBody)) !== null) {
        const repAttrs = parseXmlAttrs(repMatch[1]);
        const repBody = repMatch[2] || '';
        const mime = (repAttrs.mimeType || adaptMime || '').toLowerCase();
        const isVideo = adaptContentType === 'video' || mime.startsWith('video/') || Number(repAttrs.width || 0) > 0;
        const isAudio = !isVideo && (adaptContentType === 'audio' || mime.startsWith('audio/'));
        if (!isVideo && !isAudio) continue;

        const repBaseMatch = repBody.match(/<BaseURL[^>]*>([^<]+)<\/BaseURL>/i);
        const segTplMatch = (repBody + '\n' + adaptBody).match(/<SegmentTemplate\b([^>]*)/i);
        const segTplAttrs = segTplMatch ? parseXmlAttrs(segTplMatch[1]) : null;

        let url = '';
        let initUrl = '';
        if (repBaseMatch) {
          url = resolveRelativeUrl(decodeXmlEntities(repBaseMatch[1].trim()), rootBase);
        } else if (segTplAttrs && segTplAttrs.initialization) {
          const repId = repAttrs.id || '';
          const initRaw = segTplAttrs.initialization.replace(/\$RepresentationID\$/g, repId);
          initUrl = resolveRelativeUrl(initRaw, rootBase);
          url = initUrl;
        }

        const track = {
          id: repAttrs.id || '',
          kind: isVideo ? 'video' : 'audio',
          mime,
          codecs: repAttrs.codecs || adaptAttrs.codecs || '',
          bandwidth: Number(repAttrs.bandwidth || 0),
          width: Number(repAttrs.width || adaptAttrs.width || 0),
          height: Number(repAttrs.height || adaptAttrs.height || 0),
          url,
          initUrl
        };
        if (isVideo) videoTracks.push(track);
        else audioTracks.push(track);
      }
    }

    videoTracks.sort((a, b) => (b.width * b.height) - (a.width * a.height) || b.bandwidth - a.bandwidth);
    audioTracks.sort((a, b) => b.bandwidth - a.bandwidth);
    return {
      ok: videoTracks.length > 0 || audioTracks.length > 0,
      baseUrl: rootBase,
      videoTracks,
      audioTracks
    };
  }

  function classifyDashTrackKind(item) {
    if (!item) return '';
    const mime = String(item.mime || '').toLowerCase();
    const url = String(item.url || '');
    if (item.category === 'audio' || mime.startsWith('audio/')) return 'audio';
    // Bilibili DASH m4s ID conventions: 302xx = audio, 300xx / 1000xx = video
    if (/(?:^|[-_/])302\d{2}\.m4s(?:\?|$)/i.test(url)) return 'audio';
    if (/(?:^|[-_/])(?:300\d{2}|301\d{2}|1000\d{2})\.m4s(?:\?|$)/i.test(url)) return 'video';
    if (/mime=audio/i.test(url) || /[/_-]audio[/_.-]/i.test(url)) return 'audio';
    if (item.category === 'video' || mime.startsWith('video/')) return 'video';
    return '';
  }

  /**
   * Pair captured DASH split video & audio streams (e.g. Bilibili / YouTube .m4s or
   * separate audio+video streams from the same media CDN) so users can download or
   * merge them in one click.
   */
  function pairDashAudioVideoTracks(items) {
    const list = Array.isArray(items) ? items : [];
    const videos = [];
    const audios = [];

    for (const it of list) {
      if (!it || !it.url || !/^https?:/i.test(it.url)) continue;
      const fmt = String(it.format || '').toUpperCase();
      const isDashCandidate =
        fmt === 'M4S' ||
        fmt === 'MPD' ||
        /\.m4s(\?|$)/i.test(it.url) ||
        /bilivideo\.|googlevideo\.com|akamaized\.net/i.test(it.url);
      if (!isDashCandidate && it.category !== 'audio') continue;

      const kind = classifyDashTrackKind(it);
      if (kind === 'video' && fmt !== 'MPD') videos.push(it);
      else if (kind === 'audio') audios.push(it);
    }

    if (!videos.length || !audios.length) return [];

    const pairs = [];
    const usedAudioKeys = new Set();

    videos.sort((a, b) => (b.size || 0) - (a.size || 0) || (b.updatedAt || 0) - (a.updatedAt || 0));
    audios.sort((a, b) => (b.size || 0) - (a.size || 0) || (b.updatedAt || 0) - (a.updatedAt || 0));

    for (const v of videos) {
      let vHost = '';
      try { vHost = new URL(v.url).hostname; } catch {}
      let bestAudio = null;
      let bestScore = -1;
      for (const a of audios) {
        if (usedAudioKeys.has(a.key)) continue;
        let aHost = '';
        try { aHost = new URL(a.url).hostname; } catch {}
        let score = 0;
        if (vHost && aHost && vHost === aHost) score += 100;
        else if (vHost && aHost && vHost.split('.').slice(-2).join('.') === aHost.split('.').slice(-2).join('.')) score += 60;
        const dt = Math.abs(Number(v.updatedAt || v.timestamp || 0) - Number(a.updatedAt || a.timestamp || 0));
        if (dt <= 8000) score += 50;
        else if (dt <= 30000) score += 20;
        if (score > bestScore) {
          bestScore = score;
          bestAudio = a;
        }
      }
      if (bestAudio && bestScore >= 50) {
        usedAudioKeys.add(bestAudio.key);
        pairs.push({
          video: v,
          audio: bestAudio,
          score: bestScore
        });
      }
    }

    return pairs;
  }

  function sanitizeShellArgUrl(rawUrl) {
    const str = String(rawUrl || '').trim();
    if (!str || /[\r\n\0]/.test(str)) {
      throw new Error('URL 包含非法控制字符');
    }
    const u = new URL(str);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      throw new Error('仅支持 http/https 链接');
    }
    return u.href.replace(/["$`\\]/g, (ch) => encodeURIComponent(ch));
  }

  function buildDashFfmpegCommand(videoUrl, audioUrl, outputName = 'video_merged.mp4', referer = '') {
    const safeV = sanitizeShellArgUrl(videoUrl);
    const safeA = sanitizeShellArgUrl(audioUrl);
    const cleanOut = String(outputName || 'video_merged.mp4')
      .replace(/[\r\n\0"'`$\\|;&<>?*:/]/g, '_')
      .replace(/\.[a-z0-9]+$/i, '')
      .slice(0, 80) + '.mp4';
    let refOpt = '';
    if (referer && /^https?:/i.test(referer)) {
      try {
        const safeRef = sanitizeShellArgUrl(referer);
        refOpt = `-headers "Referer: ${safeRef}\\r\\n" `;
      } catch {}
    }
    return `ffmpeg ${refOpt}-i "${safeV}" ${refOpt}-i "${safeA}" -c copy "${cleanOut}"`;
  }

  const api = {
    upgradeToOriginalImageUrl,
    computeMediaDedupeGroupKey,
    scoreImageVariantQuality,
    groupAndDedupeMediaItems,
    scoreActiveVideoMatch,
    findActivePlayingVideoKey,
    parseMpdManifest,
    classifyDashTrackKind,
    pairDashAudioVideoTracks,
    buildDashFfmpegCommand
  };

  root.LuminaMediaIntel = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
