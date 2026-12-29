/* ==========================================================================
   Lumina Sniffer — Smart Download Directory & Naming Template Engine
   Safe Windows + Chrome relative download path builder & sanitizer
   ========================================================================== */
(function (root) {
  'use strict';

  const DEFAULT_DOWNLOAD_TEMPLATE = '轻羽嗅探/{域名}/{页面标题}/{序号}_{宽}x{高}.{ext}';

  const MAX_SEGMENT_LENGTH = 60;
  const MAX_TOTAL_PATH_LENGTH = 175;
  const MAX_EXT_LENGTH = 12;

  const PRESET_TEMPLATES = [
    {
      id: 'site_page',
      name: '按站点与页面分目录',
      label: '按站点与页面分目录',
      description: '按网站域名与网页标题自动建文件夹，按序号与分辨率命名',
      template: DEFAULT_DOWNLOAD_TEMPLATE
    },
    {
      id: 'date_category',
      name: '按日期与类型分目录',
      label: '按日期与类型分目录',
      description: '按下载日期与媒体分类（视频/图片/流媒体/3D动效）归档',
      template: '轻羽嗅探/{日期}/{类型}/{序号}_{原文件名}.{ext}'
    },
    {
      id: 'site_original',
      name: '保留原文件名按站点归类',
      label: '保留原文件名按站点归类',
      description: '按站点分目录并尽量保留原始文件名',
      template: '轻羽嗅探/{域名}/{原文件名}.{ext}'
    },
    {
      id: 'flat_minimal',
      name: '扁平极简命名',
      label: '扁平极简命名',
      description: '不建多层子目录，所有文件平铺归入轻羽嗅探目录',
      template: '轻羽嗅探/{域名}_{序号}_{分辨率}.{ext}'
    }
  ];

  const SUPPORTED_PLACEHOLDERS = [
    { token: '{域名}', alias: '{domain}', label: '域名', description: '当前网站域名（如 bilibili.com）' },
    { token: '{页面标题}', alias: '{title}', label: '页面标题', description: '当前标签页标题' },
    { token: '{日期}', alias: '{date}', label: '日期', description: '下载日期 YYYY-MM-DD' },
    { token: '{时间}', alias: '{time}', label: '时间', description: '下载时间 HHmmss' },
    { token: '{类型}', alias: '{category}', label: '类型', description: '视频 / 图片 / 流媒体 / 3D动效' },
    { token: '{格式}', alias: '{format}', label: '格式', description: '资源格式（如 MP4 / PNG / GLB）' },
    { token: '{宽}', alias: '{width}', label: '宽', description: '宽度像素（未知时智能折叠）' },
    { token: '{高}', alias: '{height}', label: '高', description: '高度像素（未知时智能折叠）' },
    { token: '{分辨率}', alias: '{res}', label: '分辨率', description: '智能分辨率 1920x1080（0x0 自动省略）' },
    { token: '{序号}', alias: '{index}', label: '序号', description: '3位补零序号（如 001）' },
    { token: '{原文件名}', alias: '{name}', label: '原文件名', description: '原始文件基础名（不含扩展名）' },
    { token: '{ext}', alias: '{扩展名}', label: '扩展名', description: '小写扩展名（如 mp4 / jpg）' }
  ];

  // Control chars, DEL, and Unicode bidi/zero-width spoofing chars
  const CONTROL_AND_BIDI_RE = /[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
  // Windows illegal path/filename characters (including path separators for single segments)
  const ILLEGAL_SEGMENT_CHARS_RE = /[<>:"/\\|?*]/g;
  // Windows reserved device names (case-insensitive, bare or before first dot)
  const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
  // Plausible file extension pattern (starts with letter, or known numeric-prefix media exts)
  const VALID_EXT_RE = /^(?:[a-z][a-z0-9]{0,11}|3gp|3g2|264|265|7z)$/i;
  // Common media/asset extensions recognized when checking hardcoded extensions in templates lacking {ext}
  const KNOWN_MEDIA_EXTS = new Set([
    'jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'heic', 'heif', 'jxl', 'svg', 'bmp', 'ico', 'tiff', 'tif', 'apng', 'psd',
    'mp4', 'm4v', 'webm', 'mov', 'ogv', 'ogg', 'mkv', 'avi', 'flv', 'wmv', 'ts', 'm4s', '3gp', 'mpg', 'mpeg',
    'mp3', 'wav', 'flac', 'aac', 'm4a', 'opus',
    'm3u8', 'mpd', 'f4m', 'ism',
    'glb', 'gltf', 'usdz', 'obj', 'fbx', 'stl', 'ply', 'splat', 'svga', 'pag', 'lottie', 'json', 'zip', 'bin'
  ]);

  const CATEGORY_LABELS = {
    video: '视频',
    image: '图片',
    stream: '流媒体',
    asset3d: '3D动效',
    '3d': '3D动效',
    model: '3D动效',
    animation: '3D动效',
    lottie: '3D动效',
    audio: '音频'
  };

  const MIME_EXT_FALLBACK = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/avif': 'avif',
    'image/svg+xml': 'svg',
    'image/heic': 'heic',
    'image/heif': 'heif',
    'image/jxl': 'jxl',
    'image/bmp': 'bmp',
    'image/x-icon': 'ico',
    'video/mp4': 'mp4',
    'video/webm': 'webm',
    'video/quicktime': 'mov',
    'video/x-flv': 'flv',
    'video/x-matroska': 'mkv',
    'video/mp2t': 'ts',
    'audio/webm': 'webm',
    'audio/mpeg': 'mp3',
    'audio/ogg': 'ogg',
    'audio/wav': 'wav',
    'audio/mp4': 'm4a',
    'application/vnd.apple.mpegurl': 'm3u8',
    'application/x-mpegurl': 'm3u8',
    'application/dash+xml': 'mpd',
    'model/gltf-binary': 'glb',
    'model/gltf+json': 'gltf',
    'model/vnd.usdz+zip': 'usdz',
    'model/obj': 'obj',
    'model/stl': 'stl',
    'application/json': 'json'
  };

  /**
   * Truncate string to at most maxLen UTF-16 code units without splitting surrogate pairs.
   */
  function safeSlice(str, maxLen) {
    const text = String(str || '');
    const limit = Math.max(0, Math.floor(Number(maxLen) || 0));
    if (limit <= 0) return '';
    if (text.length <= limit) return text;
    let out = text.slice(0, limit);
    const lastCode = out.charCodeAt(out.length - 1);
    // Avoid leaving an unpaired high surrogate at the end
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      out = out.slice(0, -1);
    }
    return out;
  }

  function normalizeExt(rawExt) {
    if (!rawExt) return '';
    const cleaned = String(rawExt)
      .trim()
      .replace(/^\.+/, '')
      .replace(/[^a-z0-9]/gi, '')
      .toLowerCase();
    if (!cleaned) return '';
    return cleaned.slice(0, MAX_EXT_LENGTH);
  }

  function isReservedWindowsName(seg) {
    if (!seg) return false;
    const firstPart = String(seg).split('.')[0].trim();
    return WINDOWS_RESERVED_NAME_RE.test(firstPart);
  }

  function protectReservedWindowsName(seg, maxLen) {
    if (!seg) return '';
    let out = seg;
    if (isReservedWindowsName(out)) {
      out = '_' + out;
      if (maxLen > 0 && out.length > maxLen) {
        out = safeSlice(out, maxLen).replace(/[\s.]+$/g, '');
      }
    }
    return out;
  }

  /**
   * Sanitize a single path segment (folder name or filename stem) for Windows + Chrome.
   * - Strips control & bidi chars
   * - Replaces <>:"/\|?* with "_"
   * - Neutralizes consecutive dots ("..") so path traversal tokens can never survive
   * - Strips leading/trailing dots and spaces
   * - Protects Windows reserved device names (CON, PRN, AUX, NUL, COM1-9, LPT1-9)
   * - Enforces maxLen (default 60)
   */
  function sanitizePathSegment(seg, maxLen) {
    const limit = Number.isFinite(Number(maxLen)) && Number(maxLen) > 0
      ? Math.floor(Number(maxLen))
      : MAX_SEGMENT_LENGTH;

    if (seg == null) return '';
    let clean = String(seg)
      .replace(CONTROL_AND_BIDI_RE, '')
      .trim();

    if (!clean) return '';

    // Pure dot segments (".", "..", "...") are never valid path segments
    if (/^\.+$/.test(clean)) return '';

    clean = clean
      .replace(ILLEGAL_SEGMENT_CHARS_RE, '_')
      .replace(/^[\s.]+|[\s.]+$/g, '')
      .replace(/\.{2,}/g, '_')
      .replace(/\s+/g, ' ')
      .replace(/_{2,}/g, '_')
      .replace(/^[\s.]+|[\s.]+$/g, '');

    if (!clean) return '';

    // Enforce maxLen before and after reserved-name check so truncation can't re-create CON/NUL
    clean = safeSlice(clean, limit).replace(/^[\s.]+|[\s.]+$/g, '');
    if (!clean) return '';

    clean = protectReservedWindowsName(clean, limit);
    clean = clean.replace(/[\s.]+$/g, '');

    return clean;
  }

  /**
   * Split raw filename into { base, ext } while handling dotfiles (".png") and preserving valid extensions.
   */
  function splitFilenameAndExt(rawFilename, fallbackExt) {
    const fallback = normalizeExt(fallbackExt);
    let cleaned = String(rawFilename || '')
      .replace(CONTROL_AND_BIDI_RE, '')
      .replace(ILLEGAL_SEGMENT_CHARS_RE, '_')
      .trim()
      .replace(/[\s.]+$/g, '');

    if (!cleaned || /^\.+$/.test(cleaned)) {
      return { base: '', ext: fallback };
    }

    const lastDot = cleaned.lastIndexOf('.');
    if (lastDot >= 0 && lastDot < cleaned.length - 1) {
      const candidateExt = cleaned.slice(lastDot + 1);
      if (VALID_EXT_RE.test(candidateExt)) {
        const rawBase = cleaned.slice(0, lastDot);
        return {
          base: rawBase,
          ext: normalizeExt(candidateExt) || fallback
        };
      }
    }

    return { base: cleaned, ext: fallback };
  }

  function computeTotalLength(dirs, filename) {
    if (!dirs.length) return filename.length;
    let total = filename.length;
    for (let i = 0; i < dirs.length; i++) {
      total += dirs[i].length + 1; // segment + '/'
    }
    return total;
  }

  /**
   * Shrink directory segments and/or filename stem to guarantee total relative path <= MAX_TOTAL_PATH_LENGTH
   * while ALWAYS preserving the final extension and Windows safety invariants.
   */
  function enforceTotalPathLimit(dirs, base, dotExt, maxTotal) {
    const limit = maxTotal || MAX_TOTAL_PATH_LENGTH;
    let outDirs = dirs.slice();
    let outBase = base || 'media';

    const buildFile = (b) => `${b || 'media'}${dotExt}`;

    if (computeTotalLength(outDirs, buildFile(outBase)) <= limit) {
      return { dirs: outDirs, filename: buildFile(outBase) };
    }

    // Stage 1: Iteratively trim the longest directory segment (keeping min 8 chars per dir)
    while (computeTotalLength(outDirs, buildFile(outBase)) > limit) {
      let longestIdx = -1;
      let longestLen = 8;
      for (let i = 0; i < outDirs.length; i++) {
        if (outDirs[i].length > longestLen) {
          longestLen = outDirs[i].length;
          longestIdx = i;
        }
      }
      if (longestIdx === -1) break;

      const overflow = computeTotalLength(outDirs, buildFile(outBase)) - limit;
      const targetLen = Math.max(8, outDirs[longestIdx].length - overflow);
      const trimmed = sanitizePathSegment(outDirs[longestIdx], targetLen);
      if (trimmed && trimmed.length < outDirs[longestIdx].length) {
        outDirs[longestIdx] = trimmed;
      } else {
        // Fallback shrink by 1 char if reserved-name protection prevented exact targetLen
        const harder = sanitizePathSegment(outDirs[longestIdx], Math.max(1, outDirs[longestIdx].length - 1));
        if (!harder || harder.length >= outDirs[longestIdx].length) break;
        outDirs[longestIdx] = harder;
      }
    }

    // Stage 2: Shrink filename base down to min 12 chars while preserving dotExt
    if (computeTotalLength(outDirs, buildFile(outBase)) > limit) {
      const overflow = computeTotalLength(outDirs, buildFile(outBase)) - limit;
      const targetBaseLen = Math.max(12, outBase.length - overflow);
      if (targetBaseLen < outBase.length) {
        outBase = sanitizePathSegment(outBase, targetBaseLen) || 'media';
      }
    }

    // Stage 3: Drop middle/last directory segments if many deeply nested folders still exceed limit
    while (outDirs.length > 0 && computeTotalLength(outDirs, buildFile(outBase)) > limit) {
      if (outDirs.length >= 3) {
        // Drop the deepest intermediate folder before dropping the root folder
        outDirs.splice(outDirs.length - 1, 1);
      } else {
        outDirs.pop();
      }
    }

    // Stage 4: Final clamp on filename base so total length NEVER exceeds limit
    if (computeTotalLength(outDirs, buildFile(outBase)) > limit) {
      const dirLen = outDirs.length ? outDirs.join('/').length + 1 : 0;
      const availableForBase = Math.max(1, limit - dirLen - dotExt.length);
      outBase = sanitizePathSegment(outBase, availableForBase) || safeSlice('media', availableForBase) || 'f';
      if (outBase.length > availableForBase) {
        outBase = safeSlice(outBase, availableForBase) || 'f';
      }
    }

    return { dirs: outDirs, filename: buildFile(outBase) };
  }

  /**
   * Sanitize an arbitrary relative path for chrome.downloads.download({ filename }).
   * Guarantees:
   * - Forward slashes only ("/"), no leading "/", no drive letters ("C:"), no ".." traversal
   * - No illegal Windows chars (<>:"|?*), no control/bidi chars, no trailing dots/spaces
   * - Windows reserved device names prefixed with "_" in every segment
   * - Every segment <= 60 chars, total relative path <= 175 chars, extension preserved
   */
  function sanitizeRelativeDownloadPath(rawPath, fallbackExt) {
    const extFallback = normalizeExt(fallbackExt);
    let normalized = String(rawPath == null ? '' : rawPath)
      .replace(CONTROL_AND_BIDI_RE, '')
      .replace(/\\/g, '/');

    // Strip file:// scheme, Windows extended path prefixes (//?/, //./), leading slashes, and drive prefixes (C:/ or C:)
    normalized = normalized
      .replace(/^file:\/+/i, '')
      .replace(/^\/+[?.]\//, '')
      .replace(/^\/+/, '')
      .replace(/^[a-zA-Z]:\/+/i, '')
      .replace(/^[a-zA-Z]:/i, '')
      .replace(/^\/+/, '');

    const rawParts = normalized.split('/');
    const validParts = [];

    for (let i = 0; i < rawParts.length; i++) {
      const part = rawParts[i].trim();
      if (!part) continue;
      if (part === '.' || part === '..' || /^\.+$/.test(part)) continue;
      if (/^[a-zA-Z]:$/.test(part)) continue;
      validParts.push(part);
    }

    if (!validParts.length) {
      const fallbackFile = extFallback ? `media.${extFallback}` : 'media';
      return fallbackFile;
    }

    const rawDirs = validParts.slice(0, -1);
    const rawFile = validParts[validParts.length - 1];

    const safeDirs = [];
    for (let i = 0; i < rawDirs.length; i++) {
      const seg = sanitizePathSegment(rawDirs[i], MAX_SEGMENT_LENGTH);
      if (seg) safeDirs.push(seg);
    }

    const { base: rawBase, ext } = splitFilenameAndExt(rawFile, extFallback);
    const dotExt = ext ? `.${ext}` : '';
    const maxBaseLen = Math.max(1, MAX_SEGMENT_LENGTH - dotExt.length);

    let safeBase = sanitizePathSegment(rawBase, maxBaseLen);
    if (!safeBase) safeBase = 'media';

    // Re-ensure base + dotExt fits within MAX_SEGMENT_LENGTH
    if (safeBase.length + dotExt.length > MAX_SEGMENT_LENGTH) {
      safeBase = sanitizePathSegment(safeBase, maxBaseLen) || 'media';
    }

    const finalParts = enforceTotalPathLimit(safeDirs, safeBase, dotExt, MAX_TOTAL_PATH_LENGTH);
    return finalParts.dirs.length
      ? `${finalParts.dirs.join('/')}/${finalParts.filename}`
      : finalParts.filename;
  }

  // -------------------- Template Context Resolution Helpers --------------------

  function pad2(n) {
    return n < 10 ? `0${n}` : String(n);
  }

  function formatIndex(batchIndex) {
    const n = Number(batchIndex);
    const safeNum = Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
    return String(safeNum).padStart(3, '0');
  }

  function extractDomain(item, tabMeta) {
    const candidates = [
      tabMeta && tabMeta.domain,
      tabMeta && tabMeta.hostname,
      tabMeta && tabMeta.url,
      item && item.pageUrl,
      item && item.url
    ];

    for (let i = 0; i < candidates.length; i++) {
      const raw = candidates[i];
      if (!raw || typeof raw !== 'string') continue;
      const trimmed = raw.trim();
      if (!trimmed) continue;

      // Handle blob:https://example.com/... URLs
      const unwrapped = trimmed.startsWith('blob:') ? trimmed.slice(5) : trimmed;
      if (unwrapped.startsWith('data:') || unwrapped.startsWith('virtual:')) continue;

      try {
        if (unwrapped.includes('://')) {
          const u = new URL(unwrapped);
          if (u.protocol === 'file:') return '本地文件';
          if (u.hostname) {
            return u.hostname.replace(/^www\.(?=[^.]+\.)/i, '');
          }
        } else {
          // Plain hostname passed directly
          const host = unwrapped.split('/')[0].split(':')[0];
          if (host) return host.replace(/^www\.(?=[^.]+\.)/i, '');
        }
      } catch {
        // Try next candidate
      }
    }

    return '未知站点';
  }

  function extractCategoryLabel(item) {
    if (!item || typeof item !== 'object') return '媒体';
    if (item.assetKind === '3d' || item.assetKind === 'animation') {
      return '3D动效';
    }
    const cat = String(item.category || '').trim().toLowerCase();
    if (cat && CATEGORY_LABELS[cat]) {
      return CATEGORY_LABELS[cat];
    }
    return '媒体';
  }

  function extractFormatLabel(item) {
    if (!item || typeof item !== 'object') return { label: 'MEDIA', explicit: false };
    const raw = String(item.format || '').trim();
    if (raw) {
      const cleaned = raw.replace(/[^a-z0-9]/gi, '').toUpperCase();
      if (cleaned && cleaned !== 'MEDIA' && cleaned !== 'BIN') {
        return { label: cleaned.slice(0, 12), explicit: true };
      }
    }
    const ext = resolveItemExt(item);
    if (ext && ext !== 'bin') {
      return { label: ext.toUpperCase(), explicit: false };
    }
    return { label: 'MEDIA', explicit: false };
  }

  function extractExtFromPathLike(str) {
    if (!str || typeof str !== 'string') return '';
    const cleaned = str.split('?')[0].split('#')[0];
    const lastSeg = cleaned.split('/').pop() || '';
    const withoutCdn = lastSeg.replace(/[~!@].*$/, '');
    const dotIdx = withoutCdn.lastIndexOf('.');
    if (dotIdx > 0 && dotIdx < withoutCdn.length - 1) {
      const cand = withoutCdn.slice(dotIdx + 1);
      if (VALID_EXT_RE.test(cand)) {
        return normalizeExt(cand);
      }
    }
    return '';
  }

  function resolveItemExt(item) {
    if (!item || typeof item !== 'object') return 'bin';

    const direct = normalizeExt(item.ext);
    if (direct) return direct;

    const fromHint = extractExtFromPathLike(item.filenameHint || item.filename || '');
    if (fromHint) return fromHint;

    const mime = String(item.mime || '').split(';')[0].trim().toLowerCase();
    if (mime && MIME_EXT_FALLBACK[mime]) {
      return MIME_EXT_FALLBACK[mime];
    }

    if (item.url && typeof item.url === 'string') {
      if (item.url.startsWith('data:')) {
        const m = item.url.match(/^data:([^;,]+)/i);
        const dm = m ? m[1].trim().toLowerCase() : '';
        if (dm && MIME_EXT_FALLBACK[dm]) return MIME_EXT_FALLBACK[dm];
      } else {
        try {
          const u = new URL(item.url.startsWith('blob:') ? item.url.slice(5) : item.url);
          const fromUrl = extractExtFromPathLike(u.pathname);
          if (fromUrl) return fromUrl;
        } catch {
          const fromRaw = extractExtFromPathLike(item.url);
          if (fromRaw) return fromRaw;
        }
      }
    }

    const fmt = normalizeExt(item.format);
    if (fmt && fmt.length >= 2 && fmt.length <= 6 && !/^(media|stream|blob|img|video|image|canvas)$/.test(fmt)) {
      return fmt;
    }

    return 'bin';
  }

  function stripTrailingExtension(name) {
    const str = String(name || '').trim();
    const lastDot = str.lastIndexOf('.');
    if (lastDot > 0 && lastDot < str.length - 1) {
      const cand = str.slice(lastDot + 1);
      if (VALID_EXT_RE.test(cand)) {
        return str.slice(0, lastDot);
      }
    }
    return str;
  }

  function extractOriginalBaseName(item) {
    if (!item || typeof item !== 'object') {
      return { name: 'media', meaningful: false };
    }

    // 1. Explicit filename hints
    const hintCandidates = [item.filenameHint, item.filename, item.name];
    for (let i = 0; i < hintCandidates.length; i++) {
      const h = hintCandidates[i];
      if (!h || typeof h !== 'string') continue;
      const lastSeg = h.replace(/\\/g, '/').split('/').pop() || '';
      const stem = sanitizePathSegment(stripTrailingExtension(lastSeg), 48);
      if (stem) return { name: stem, meaningful: true };
    }

    // 2. URL pathname stem
    if (item.url && typeof item.url === 'string' && !item.url.startsWith('data:') && !item.url.startsWith('blob:') && !item.url.startsWith('virtual:')) {
      try {
        const u = new URL(item.url);
        let seg = u.pathname.split('/').pop() || '';
        try {
          seg = decodeURIComponent(seg);
        } catch {
          // Keep raw segment if malformed percent encoding
        }
        seg = seg.replace(/[~!@].*$/, '');
        const stem = sanitizePathSegment(stripTrailingExtension(seg), 48);
        if (stem && stem.length >= 2) {
          return { name: stem, meaningful: true };
        }
      } catch {
        // Ignore unparseable URL
      }
    }

    // 3. Alt text
    if (item.alt && typeof item.alt === 'string') {
      const altStem = sanitizePathSegment(item.alt, 48);
      if (altStem && altStem.length >= 2) {
        return { name: altStem, meaningful: true };
      }
    }

    // 4. Fallback to format or 'media'
    const fmt = extractFormatLabel(item);
    return {
      name: fmt.label && fmt.label !== 'MEDIA' ? fmt.label : 'media',
      meaningful: false
    };
  }

  /**
   * Clean ugly dangling separators introduced when optional placeholders (like {分辨率} or {宽}x{高})
   * collapse to empty strings.
   */
  function cleanCollapsedSeparators(str) {
    return String(str || '')
      .replace(/\(\s*\)|\[\s*\]|【\s*】|\{\s*\}/g, '')
      .replace(/_{2,}/g, '_')
      .replace(/-{2,}/g, '-')
      .replace(/\s*[-_]\s*[-_]\s*/g, '_')
      .replace(/\s{2,}/g, ' ')
      .replace(/^[\s._-]+|[\s._-]+$/g, '');
  }

  function buildPlaceholderValues(item, tabMeta, batchIndex) {
    const now = tabMeta && tabMeta.now ? new Date(tabMeta.now) : new Date();
    const safeDate = Number.isNaN(now.getTime()) ? new Date() : now;

    const dateStr = `${safeDate.getFullYear()}-${pad2(safeDate.getMonth() + 1)}-${pad2(safeDate.getDate())}`;
    const timeStr = `${pad2(safeDate.getHours())}${pad2(safeDate.getMinutes())}${pad2(safeDate.getSeconds())}`;

    const domain = sanitizePathSegment(extractDomain(item, tabMeta), 50) || '未知站点';
    const rawTitle = (tabMeta && tabMeta.title) || (item && item.pageTitle) || '';
    const title = sanitizePathSegment(rawTitle, 55) || '未命名页面';

    const category = sanitizePathSegment(extractCategoryLabel(item), 20) || '媒体';
    const fmtInfo = extractFormatLabel(item);
    const format = sanitizePathSegment(fmtInfo.label, 12) || 'MEDIA';
    const hasExplicitFormat = Boolean(fmtInfo.explicit);
    const ext = resolveItemExt(item);

    const wNum = Number(item && item.width);
    const hNum = Number(item && item.height);
    const width = Number.isFinite(wNum) && wNum > 0 ? Math.round(wNum) : 0;
    const height = Number.isFinite(hNum) && hNum > 0 ? Math.round(hNum) : 0;
    const hasResolution = width > 0 && height > 0;

    const index = formatIndex(batchIndex);
    const orig = extractOriginalBaseName(item);

    return {
      domain,
      title,
      date: dateStr,
      time: timeStr,
      category,
      format,
      hasExplicitFormat,
      width,
      height,
      hasResolution,
      res: hasResolution ? `${width}x${height}` : '',
      index,
      name: orig.name,
      hasMeaningfulOrigName: orig.meaningful,
      ext
    };
  }

  function renderTemplateSegment(segTpl, ctx, isFilenameSegment) {
    let working = String(segTpl || '');
    let hadEmptyPlaceholder = false;

    const hasOrigNameToken = /\{(?:原文件名|name)\}/i.test(working);
    const hasFormatToken = /\{(?:格式|format)\}/i.test(working);

    // 1. Handle compound {宽}x{高} / {width}x{height} smartly so 0x0 never looks broken
    const dimPairRe = /\{(?:宽|width)\}\s*([xX×])\s*\{(?:高|height)\}/gi;
    working = working.replace(dimPairRe, (_match, sep) => {
      if (ctx.hasResolution) {
        return `${ctx.width}${sep}${ctx.height}`;
      }
      if (!isFilenameSegment) {
        hadEmptyPlaceholder = true;
        return '';
      }
      // Filename smart fallback when dimensions are 0x0
      if (!hasOrigNameToken && ctx.hasMeaningfulOrigName) {
        return safeSlice(ctx.name, 32);
      }
      if (!hasOrigNameToken && !hasFormatToken && ctx.hasExplicitFormat && ctx.format && ctx.format !== 'MEDIA') {
        return ctx.format;
      }
      hadEmptyPlaceholder = true;
      return '';
    });

    // 2. Replace all individual Chinese & English placeholders
    const tokenMap = {
      域名: ctx.domain,
      domain: ctx.domain,
      页面标题: ctx.title,
      title: ctx.title,
      日期: ctx.date,
      date: ctx.date,
      时间: ctx.time,
      time: ctx.time,
      类型: ctx.category,
      category: ctx.category,
      格式: ctx.format,
      format: ctx.format,
      宽: ctx.width > 0 ? String(ctx.width) : '',
      width: ctx.width > 0 ? String(ctx.width) : '',
      高: ctx.height > 0 ? String(ctx.height) : '',
      height: ctx.height > 0 ? String(ctx.height) : '',
      分辨率: ctx.res,
      res: ctx.res,
      序号: ctx.index,
      index: ctx.index,
      原文件名: ctx.name,
      name: ctx.name,
      ext: ctx.ext,
      扩展名: ctx.ext
    };

    working = working.replace(/\{([^{}]+)\}/g, (full, rawKey) => {
      const key = String(rawKey || '').trim();
      const lowerKey = key.toLowerCase();
      let val;
      if (Object.prototype.hasOwnProperty.call(tokenMap, key)) {
        val = tokenMap[key];
      } else if (Object.prototype.hasOwnProperty.call(tokenMap, lowerKey)) {
        val = tokenMap[lowerKey];
      } else {
        return full;
      }
      if (!val) {
        hadEmptyPlaceholder = true;
        return '';
      }
      return val;
    });

    // 3. Collapse leftover dangling separators (e.g. "001_.mp4" -> "001.mp4", "_001.mp4" -> "001.mp4")
    if (hadEmptyPlaceholder) {
      if (isFilenameSegment) {
        const { base, ext } = splitFilenameAndExt(working, '');
        const cleanedBase = cleanCollapsedSeparators(base);
        if (cleanedBase) {
          working = ext ? `${cleanedBase}.${ext}` : cleanedBase;
        } else {
          // If filename stem collapsed completely (e.g. template was "{分辨率}.{ext}" with 0x0),
          // fall back to original name or format instead of producing ".ext"
          const fallbackStem = ctx.hasMeaningfulOrigName
            ? safeSlice(ctx.name, 36)
            : (ctx.format && ctx.format !== 'MEDIA' ? ctx.format : 'media');
          working = ext ? `${fallbackStem}.${ext}` : fallbackStem;
        }
      } else {
        working = cleanCollapsedSeparators(working);
      }
    }

    return working;
  }

  /**
   * Build a Chrome-safe relative download path from a template, media item, tab metadata, and 1-based batchIndex.
   */
  function buildDownloadPath(template, item, tabMeta, batchIndex) {
    const rawTpl = typeof template === 'string' && template.trim()
      ? template.trim()
      : DEFAULT_DOWNLOAD_TEMPLATE;

    const ctx = buildPlaceholderValues(item || {}, tabMeta || {}, batchIndex);

    // Normalize separators and strip leading slashes/drive letters on template structure
    let normTpl = rawTpl
      .replace(CONTROL_AND_BIDI_RE, '')
      .replace(/\\/g, '/')
      .replace(/^file:\/+/i, '')
      .replace(/^\/+/, '')
      .replace(/^[a-zA-Z]:\/+/i, '')
      .replace(/^[a-zA-Z]:/i, '')
      .replace(/^\/+/, '');

    // If user typed a trailing slash (directory-only template), append a clean default filename pattern
    if (normTpl.endsWith('/')) {
      normTpl += '{序号}_{原文件名}.{ext}';
    }

    const segTemplates = normTpl
      .split('/')
      .map((s) => s.trim())
      .filter((s) => s && s !== '.' && s !== '..' && !/^\.+$/.test(s) && !/^[a-zA-Z]:$/.test(s));

    if (!segTemplates.length) {
      return sanitizeRelativeDownloadPath(`${ctx.index}_${ctx.name}.${ctx.ext}`, ctx.ext);
    }

    const renderedSegments = [];
    for (let i = 0; i < segTemplates.length; i++) {
      const isLast = i === segTemplates.length - 1;
      let rendered = renderTemplateSegment(segTemplates[i], ctx, isLast);
      if (isLast) {
        if (!rendered) {
          rendered = `${ctx.index}_${ctx.name}.${ctx.ext}`;
        } else if (!/\{(?:ext|扩展名)\}/i.test(segTemplates[i]) && ctx.ext) {
          // Template omitted {ext}: ensure real extension is appended unless a known media extension was hardcoded
          const lower = rendered.toLowerCase();
          const dotIdx = lower.lastIndexOf('.');
          const tailExt = dotIdx > 0 ? lower.slice(dotIdx + 1) : '';
          if (tailExt !== ctx.ext && !KNOWN_MEDIA_EXTS.has(tailExt)) {
            rendered = `${rendered}.${ctx.ext}`;
          }
        }
        renderedSegments.push(rendered);
      } else if (rendered) {
        renderedSegments.push(rendered);
      }
    }

    return sanitizeRelativeDownloadPath(renderedSegments.join('/'), ctx.ext);
  }

  /**
   * Render a live preview path string for the Settings UI using realistic sample media & tab metadata.
   */
  function previewDownloadTemplate(template, sampleOverride) {
    const defaultItem = {
      url: 'https://cdn.bilibili.com/media/spring_hero_4k.mp4',
      category: 'video',
      format: 'MP4',
      ext: 'mp4',
      width: 1920,
      height: 1080,
      filenameHint: 'spring_hero_4k.mp4'
    };
    const defaultTabMeta = {
      url: 'https://www.bilibili.com/video/BV1Lumina2026',
      title: '2026 轻羽极光设计发布会精选'
    };

    const item = sampleOverride && sampleOverride.item
      ? { ...defaultItem, ...sampleOverride.item }
      : defaultItem;
    const tabMeta = sampleOverride && sampleOverride.tabMeta
      ? { ...defaultTabMeta, ...sampleOverride.tabMeta }
      : defaultTabMeta;
    const batchIndex = sampleOverride && sampleOverride.batchIndex != null
      ? sampleOverride.batchIndex
      : 1;

    return buildDownloadPath(template, item, tabMeta, batchIndex);
  }

  const api = {
    DEFAULT_DOWNLOAD_TEMPLATE,
    PRESET_TEMPLATES,
    SUPPORTED_PLACEHOLDERS,
    MAX_SEGMENT_LENGTH,
    MAX_TOTAL_PATH_LENGTH,
    sanitizePathSegment,
    sanitizeRelativeDownloadPath,
    buildDownloadPath,
    previewDownloadTemplate
  };

  root.LuminaDownloadPath = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
