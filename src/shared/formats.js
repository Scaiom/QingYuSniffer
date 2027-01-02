/* ==========================================================================
   Lumina Sniffer — Comprehensive Media Format Detection & Normalization
   Supports standard & exotic image/video/stream/extensionless media formats
   ========================================================================== */
(function (root) {
  'use strict';

  const IMAGE_EXTS = new Set([
    'jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'svgz', 'ico', 'bmp', 'dib',
    'avif', 'heic', 'heif', 'jxl', 'apng', 'awebp', 'tif', 'tiff', 'jfif',
    'pjpeg', 'pjp', 'cur', 'dds', 'tga', 'exr', 'hdr', 'psd', 'qoi', 'xbm',
    'jp2', 'j2k', 'jpx', 'jxr', 'wdp', 'hdp', 'raw', 'dng', 'cr2', 'nef',
    'arw', 'orf', 'rw2', 'pcx', 'ppm', 'pgm', 'pbm', 'icns', 'image'
  ]);

  const STANDARD_IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'ico']);

  const VIDEO_EXTS = new Set([
    'mp4', 'm4v', 'webm', 'ogv', 'ogg', 'mov', 'qt', 'mkv', 'avi', 'wmv',
    'asf', 'flv', 'f4v', '3gp', '3g2', 'rm', 'rmvb', 'vob', 'mpg', 'mpeg',
    'm2v', 'mp2v', 'ts', 'm2ts', 'mts', 'm4s', 'fmp4', 'y4m', 'nut', 'divx',
    'xvid', 'bik', 'hevc', 'h264', 'h265', '264', '265'
  ]);

  const STANDARD_VIDEO_EXTS = new Set(['mp4', 'm4v', 'webm', 'mov', 'ogv']);

  const AUDIO_EXTS = new Set([
    'mp3', 'm4a', 'aac', 'wav', 'flac', 'oga', 'opus', 'wma', 'weba',
    'amr', 'aiff', 'aif', 'mid', 'midi', 'caf', 'alac', 'ape', 'mka'
  ]);

  const STANDARD_AUDIO_EXTS = new Set(['mp3', 'm4a', 'aac', 'wav', 'flac', 'opus', 'oga']);

  const STREAM_EXTS = new Set(['m3u8', 'm3u', 'mpd', 'f4m', 'ism', 'ismc']);

  const MODEL3D_EXTS = new Set(['glb', 'gltf', 'usdz', 'obj', 'fbx', 'stl', 'ply', 'splat']);

  const ANIMATION_EXTS = new Set(['svga', 'pag', 'lottie']);

  const ASSET3D_EXTS = new Set([...MODEL3D_EXTS, ...ANIMATION_EXTS]);

  const IGNORED_EXTS = new Set([
    'js', 'mjs', 'cjs', 'css', 'html', 'htm', 'xhtml', 'json', 'xml', 'txt',
    'woff', 'woff2', 'ttf', 'otf', 'eot', 'map', 'wasm', 'vtt', 'srt', 'ass',
    'ssa', 'pdf', 'zip', 'rar', '7z', 'gz', 'tar', 'exe', 'dll', 'apk', 'dmg'
  ]);

  const NON_MEDIA_MIMES = new Set([
    'text/html',
    'application/xhtml+xml',
    'text/css',
    'application/javascript',
    'text/javascript',
    'application/ecmascript'
  ]);

  const STRUCTURED_TEXT_MIMES = new Set([
    'application/json',
    'text/json',
    'application/xml',
    'text/xml',
    'text/plain'
  ]);

  const MIME_TO_INFO = {
    // Images - standard
    'image/jpeg': { category: 'image', format: 'JPG', ext: 'jpg', exotic: false },
    'image/jpg': { category: 'image', format: 'JPG', ext: 'jpg', exotic: false },
    'image/pjpeg': { category: 'image', format: 'PJPEG', ext: 'jpg', exotic: true },
    'image/png': { category: 'image', format: 'PNG', ext: 'png', exotic: false },
    'image/gif': { category: 'image', format: 'GIF', ext: 'gif', exotic: false },
    'image/webp': { category: 'image', format: 'WEBP', ext: 'webp', exotic: false },
    'image/bmp': { category: 'image', format: 'BMP', ext: 'bmp', exotic: false },
    'image/x-ms-bmp': { category: 'image', format: 'BMP', ext: 'bmp', exotic: false },
    'image/x-icon': { category: 'image', format: 'ICO', ext: 'ico', exotic: false },
    'image/vnd.microsoft.icon': { category: 'image', format: 'ICO', ext: 'ico', exotic: false },
    // Images - exotic / modern / professional
    'image/avif': { category: 'image', format: 'AVIF', ext: 'avif', exotic: true },
    'image/avif-sequence': { category: 'image', format: 'AVIFS', ext: 'avif', exotic: true },
    'image/heic': { category: 'image', format: 'HEIC', ext: 'heic', exotic: true },
    'image/heif': { category: 'image', format: 'HEIF', ext: 'heif', exotic: true },
    'image/heic-sequence': { category: 'image', format: 'HEICS', ext: 'heic', exotic: true },
    'image/heif-sequence': { category: 'image', format: 'HEIFS', ext: 'heif', exotic: true },
    'image/jxl': { category: 'image', format: 'JXL', ext: 'jxl', exotic: true },
    'image/apng': { category: 'image', format: 'APNG', ext: 'apng', exotic: true },
    'image/svg+xml': { category: 'image', format: 'SVG', ext: 'svg', exotic: true },
    'image/tiff': { category: 'image', format: 'TIFF', ext: 'tiff', exotic: true },
    'image/x-tiff': { category: 'image', format: 'TIFF', ext: 'tiff', exotic: true },
    'image/jp2': { category: 'image', format: 'JP2', ext: 'jp2', exotic: true },
    'image/jpx': { category: 'image', format: 'JPX', ext: 'jpx', exotic: true },
    'image/jxr': { category: 'image', format: 'JXR', ext: 'jxr', exotic: true },
    'image/vnd.ms-photo': { category: 'image', format: 'JXR', ext: 'jxr', exotic: true },
    'image/vnd.adobe.photoshop': { category: 'image', format: 'PSD', ext: 'psd', exotic: true },
    'image/x-dds': { category: 'image', format: 'DDS', ext: 'dds', exotic: true },
    'image/x-tga': { category: 'image', format: 'TGA', ext: 'tga', exotic: true },
    'image/x-exr': { category: 'image', format: 'EXR', ext: 'exr', exotic: true },
    'image/qoi': { category: 'image', format: 'QOI', ext: 'qoi', exotic: true },
    'image/x-xbitmap': { category: 'image', format: 'XBM', ext: 'xbm', exotic: true },
    // Videos - standard
    'video/mp4': { category: 'video', format: 'MP4', ext: 'mp4', exotic: false },
    'video/webm': { category: 'video', format: 'WEBM', ext: 'webm', exotic: false },
    'video/ogg': { category: 'video', format: 'OGV', ext: 'ogv', exotic: false },
    'video/quicktime': { category: 'video', format: 'MOV', ext: 'mov', exotic: false },
    'video/x-m4v': { category: 'video', format: 'M4V', ext: 'm4v', exotic: false },
    // Videos - exotic / legacy / segment
    'video/x-flv': { category: 'video', format: 'FLV', ext: 'flv', exotic: true },
    'video/flv': { category: 'video', format: 'FLV', ext: 'flv', exotic: true },
    'video/x-matroska': { category: 'video', format: 'MKV', ext: 'mkv', exotic: true },
    'video/matroska': { category: 'video', format: 'MKV', ext: 'mkv', exotic: true },
    'video/x-msvideo': { category: 'video', format: 'AVI', ext: 'avi', exotic: true },
    'video/avi': { category: 'video', format: 'AVI', ext: 'avi', exotic: true },
    'video/x-ms-wmv': { category: 'video', format: 'WMV', ext: 'wmv', exotic: true },
    'video/x-ms-asf': { category: 'video', format: 'ASF', ext: 'asf', exotic: true },
    'video/3gpp': { category: 'video', format: '3GP', ext: '3gp', exotic: true },
    'video/3gpp2': { category: 'video', format: '3G2', ext: '3g2', exotic: true },
    'video/mpeg': { category: 'video', format: 'MPEG', ext: 'mpg', exotic: true },
    'video/mp2t': { category: 'video', format: 'TS', ext: 'ts', exotic: true },
    'video/iso.segment': { category: 'video', format: 'M4S', ext: 'm4s', exotic: true },
    'video/h264': { category: 'video', format: 'H264', ext: 'h264', exotic: true },
    'video/h265': { category: 'video', format: 'HEVC', ext: 'hevc', exotic: true },
    'video/hevc': { category: 'video', format: 'HEVC', ext: 'hevc', exotic: true },
    // Audio - standard & lossless/modern
    'audio/mpeg': { category: 'audio', format: 'MP3', ext: 'mp3', exotic: false },
    'audio/mp3': { category: 'audio', format: 'MP3', ext: 'mp3', exotic: false },
    'audio/mp4': { category: 'audio', format: 'M4A', ext: 'm4a', exotic: false },
    'audio/x-m4a': { category: 'audio', format: 'M4A', ext: 'm4a', exotic: false },
    'audio/aac': { category: 'audio', format: 'AAC', ext: 'aac', exotic: false },
    'audio/aacp': { category: 'audio', format: 'AAC', ext: 'aac', exotic: false },
    'audio/wav': { category: 'audio', format: 'WAV', ext: 'wav', exotic: false },
    'audio/x-wav': { category: 'audio', format: 'WAV', ext: 'wav', exotic: false },
    'audio/wave': { category: 'audio', format: 'WAV', ext: 'wav', exotic: false },
    'audio/flac': { category: 'audio', format: 'FLAC', ext: 'flac', exotic: false },
    'audio/x-flac': { category: 'audio', format: 'FLAC', ext: 'flac', exotic: false },
    'audio/ogg': { category: 'audio', format: 'OGG', ext: 'ogg', exotic: false },
    'audio/opus': { category: 'audio', format: 'OPUS', ext: 'opus', exotic: false },
    'audio/webm': { category: 'audio', format: 'WEBA', ext: 'weba', exotic: false },
    'audio/x-ms-wma': { category: 'audio', format: 'WMA', ext: 'wma', exotic: true },
    'audio/aiff': { category: 'audio', format: 'AIFF', ext: 'aiff', exotic: true },
    'audio/x-aiff': { category: 'audio', format: 'AIFF', ext: 'aiff', exotic: true },
    'audio/amr': { category: 'audio', format: 'AMR', ext: 'amr', exotic: true },
    'audio/midi': { category: 'audio', format: 'MIDI', ext: 'mid', exotic: true },
    // Streams
    'application/vnd.apple.mpegurl': { category: 'stream', format: 'M3U8', ext: 'm3u8', exotic: true },
    'application/x-mpegurl': { category: 'stream', format: 'M3U8', ext: 'm3u8', exotic: true },
    'audio/mpegurl': { category: 'stream', format: 'M3U8', ext: 'm3u8', exotic: true },
    'audio/x-mpegurl': { category: 'stream', format: 'M3U8', ext: 'm3u8', exotic: true },
    'application/dash+xml': { category: 'stream', format: 'MPD', ext: 'mpd', exotic: true },
    'application/f4m+xml': { category: 'stream', format: 'F4M', ext: 'f4m', exotic: true },
    'application/vnd.ms-sstr+xml': { category: 'stream', format: 'ISM', ext: 'ism', exotic: true },
    // 3D Models
    'model/gltf-binary': { category: 'asset3d', assetKind: '3d', format: 'GLB', ext: 'glb', exotic: true },
    'model/gltf+json': { category: 'asset3d', assetKind: '3d', format: 'GLTF', ext: 'gltf', exotic: true },
    'model/vnd.usdz+zip': { category: 'asset3d', assetKind: '3d', format: 'USDZ', ext: 'usdz', exotic: true },
    'model/vnd.pixar.usd': { category: 'asset3d', assetKind: '3d', format: 'USDZ', ext: 'usdz', exotic: true },
    'model/obj': { category: 'asset3d', assetKind: '3d', format: 'OBJ', ext: 'obj', exotic: true },
    'model/stl': { category: 'asset3d', assetKind: '3d', format: 'STL', ext: 'stl', exotic: true },
    'application/sla': { category: 'asset3d', assetKind: '3d', format: 'STL', ext: 'stl', exotic: true },
    'application/vnd.ms-pki.stl': { category: 'asset3d', assetKind: '3d', format: 'STL', ext: 'stl', exotic: true },
    'model/fbx': { category: 'asset3d', assetKind: '3d', format: 'FBX', ext: 'fbx', exotic: true },
    'model/ply': { category: 'asset3d', assetKind: '3d', format: 'PLY', ext: 'ply', exotic: true },
    // Front-end Animations
    'application/x-svga': { category: 'asset3d', assetKind: 'animation', format: 'SVGA', ext: 'svga', exotic: true },
    'application/x-pag': { category: 'asset3d', assetKind: 'animation', format: 'PAG', ext: 'pag', exotic: true },
    'application/dotlottie+zip': { category: 'asset3d', assetKind: 'animation', format: 'LOTTIE', ext: 'lottie', exotic: true },
    'application/x-lottie': { category: 'asset3d', assetKind: 'animation', format: 'LOTTIE', ext: 'lottie', exotic: true },
    'application/lottie+json': { category: 'asset3d', assetKind: 'animation', format: 'LOTTIE', ext: 'json', exotic: true }
  };

  function cleanMime(rawMime) {
    if (!rawMime || typeof rawMime !== 'string') return '';
    return rawMime.split(';')[0].trim().toLowerCase();
  }

  /**
   * Extract extension hints from standard paths AND exotic CDN patterns:
   * - ?wx_fmt=webp, ?format=avif, ?tp=heic, ?fmt=jxl
   * - /format,webp or /format/avif (OSS / Qiniu / Cloudflare)
   * - ~tplv-xxx.awebp / ~noop.image / !webp / @1080w.avif
   */
  function extractExtensionHints(urlStr) {
    if (!urlStr || typeof urlStr !== 'string') return [];
    const hints = [];

    // 1. data: URL
    if (urlStr.startsWith('data:')) {
      const m = urlStr.match(/^data:([^;,]+)/i);
      if (m) hints.push({ type: 'mime', value: cleanMime(m[1]) });
      return hints;
    }

    let pathname = '';
    let searchParams = null;
    try {
      const u = new URL(urlStr);
      pathname = u.pathname || '';
      searchParams = u.searchParams;
    } catch {
      const parts = urlStr.split('?');
      pathname = parts[0] || '';
    }

    // 2. Query parameter format hints (WeChat, OSS, Qiniu, Twitter, etc.)
    if (searchParams) {
      const paramKeys = ['wx_fmt', 'format', 'fmt', 'tp', 'f', 'ext', 'type', 'mime'];
      for (const key of paramKeys) {
        const v = (searchParams.get(key) || '').trim().toLowerCase();
        if (v && /^[a-z0-9]{2,6}$/.test(v)) {
          hints.push({ type: 'param', value: v });
        }
      }
      // Aliyun OSS / Qiniu / Tencent COS pipeline params
      const rawQuery = urlStr.split('?')[1] || '';
      const pipeMatch = rawQuery.match(/(?:format[,/]|imageMogr2[^&]*\/format\/)([a-z0-9]{2,6})/i);
      if (pipeMatch) {
        hints.push({ type: 'cdn', value: pipeMatch[1].toLowerCase() });
      }
    }

    // 3. Exotic suffix patterns in pathname: !webp, @800w.avif, ~tplv-xxx.awebp, _fmt.heic
    const bangMatch = pathname.match(/[!@]([a-z0-9_.-]*?)(avif|webp|awebp|heic|heif|jxl|apng|tiff?|png|jpe?g|gif|svg|mp4|webm|m3u8)\b/i);
    if (bangMatch) {
      hints.push({ type: 'cdn', value: bangMatch[2].toLowerCase() });
    }

    const tildeMatch = pathname.match(/~[^/]*\.([a-z0-9]{2,6})$/i);
    if (tildeMatch) {
      hints.push({ type: 'cdn', value: tildeMatch[1].toLowerCase() });
    }

    // 4. Standard filename extension
    const cleanPath = pathname.replace(/[~!@].*$/, '');
    const fileSegment = cleanPath.split('/').pop() || '';
    const dotIdx = fileSegment.lastIndexOf('.');
    if (dotIdx > 0 && dotIdx < fileSegment.length - 1) {
      const ext = fileSegment.slice(dotIdx + 1).toLowerCase().replace(/[^a-z0-9]/g, '');
      if (ext.length >= 2 && ext.length <= 6) {
        hints.push({ type: 'ext', value: ext });
      }
    }

    return hints;
  }

  function classifyByExt(ext, isCdnDisguised) {
    if (!ext) return null;
    if (STREAM_EXTS.has(ext)) {
      return {
        category: 'stream',
        format: ext.toUpperCase(),
        ext: ext === 'm3u' ? 'm3u8' : ext,
        exotic: true
      };
    }
    if (MODEL3D_EXTS.has(ext)) {
      return {
        category: 'asset3d',
        assetKind: '3d',
        format: ext.toUpperCase(),
        ext,
        exotic: true
      };
    }
    if (ANIMATION_EXTS.has(ext)) {
      return {
        category: 'asset3d',
        assetKind: 'animation',
        format: ext.toUpperCase(),
        ext,
        exotic: true
      };
    }
    if (VIDEO_EXTS.has(ext)) {
      return {
        category: 'video',
        format: ext.toUpperCase(),
        ext: ext === 'fmp4' ? 'mp4' : ext,
        exotic: !STANDARD_VIDEO_EXTS.has(ext) || !!isCdnDisguised
      };
    }
    if (AUDIO_EXTS.has(ext)) {
      const normExt = ext === 'aif' ? 'aiff' : ext === 'midi' ? 'mid' : ext;
      return {
        category: 'audio',
        format: ext.toUpperCase(),
        ext: normExt,
        exotic: !STANDARD_AUDIO_EXTS.has(ext) || !!isCdnDisguised
      };
    }
    if (IMAGE_EXTS.has(ext)) {
      const normExt = ext === 'jpeg' ? 'jpg' : ext === 'awebp' ? 'webp' : ext === 'image' ? 'webp' : ext;
      return {
        category: 'image',
        format: ext === 'image' ? 'IMG*' : ext.toUpperCase(),
        ext: normExt,
        exotic: !STANDARD_IMAGE_EXTS.has(ext) || !!isCdnDisguised
      };
    }
    return null;
  }

  /**
   * Detect whether a JSON string or parsed object matches the Lottie / Bodymovin schema
   * (requires v, fr, ip, op, w, h, layers array) without false-positives on API JSON.
   */
  function detectLottieJson(textOrObj) {
    let obj = textOrObj;
    if (typeof textOrObj === 'string') {
      const trimmed = textOrObj.trim();
      if (!trimmed || trimmed[0] !== '{' || trimmed.indexOf('"layers"') === -1) {
        return false;
      }
      try {
        obj = JSON.parse(trimmed);
      } catch {
        return false;
      }
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      return false;
    }
    if (typeof obj.v !== 'string' || !/^\d+\.\d+/.test(obj.v.trim())) {
      return false;
    }
    if (typeof obj.fr !== 'number' || !Number.isFinite(obj.fr) || obj.fr <= 0 || obj.fr > 240) {
      return false;
    }
    if (typeof obj.ip !== 'number' || !Number.isFinite(obj.ip)) {
      return false;
    }
    if (typeof obj.op !== 'number' || !Number.isFinite(obj.op) || obj.op <= obj.ip) {
      return false;
    }
    if (typeof obj.w !== 'number' || !Number.isFinite(obj.w) || obj.w <= 0) {
      return false;
    }
    if (typeof obj.h !== 'number' || !Number.isFinite(obj.h) || obj.h <= 0) {
      return false;
    }
    if (!Array.isArray(obj.layers)) {
      return false;
    }
    if (obj.layers.length > 0) {
      const hasValidLayer = obj.layers.every((l) => l && typeof l === 'object' && !Array.isArray(l));
      if (!hasValidLayer) return false;
    }
    return true;
  }

  /**
   * Detect whether a URL strongly indicates a Lottie JSON animation asset
   * while rejecting ordinary REST/config/i18n JSON endpoints.
   */
  function isLottieUrlHint(urlStr) {
    if (!urlStr || typeof urlStr !== 'string') return false;
    let host = '';
    let pathname = '';
    try {
      const u = new URL(urlStr);
      host = (u.hostname || '').toLowerCase();
      pathname = (u.pathname || '').toLowerCase();
    } catch {
      pathname = urlStr.split('?')[0].toLowerCase();
    }

    // Require .json suffix for URL-only heuristic; extensionless streams rely on detectLottieJson(payload)
    if (!/\.json$/i.test(pathname)) return false;

    // Exclude typical REST / GraphQL / config / i18n endpoints and non-animation filenames FIRST
    if (/\/(api|v\d+|graphql|rest|rpc|i18n|locales?|lang|config|schema|manifest)\//i.test(pathname)) {
      return false;
    }
    const fileSegment = pathname.split('/').pop() || '';
    if (/^(manifest|package|tsconfig|composer|config|settings|data|index|schema|meta|feed|status)\.json$/i.test(fileSegment)) {
      return false;
    }

    // Explicit Lottie / Bodymovin keywords (host or path)
    if (/lottiefiles\.com$/i.test(host)) return true;
    if (/(?:^|[\/._-])(lottie|bodymovin|dotlottie)(?:$|[\/._0-9-])/i.test(pathname)) {
      return true;
    }

    // Animation directory or animation-suffixed JSON filename
    if (/\/(anim|anims|animation|animations|lottie_anim|ae_anim|motion)\//i.test(pathname)) {
      return true;
    }
    if (/(?:^|[_-])(anim|animation|lottie|bodymovin)(?:[_-]?\d*)?\.json$/i.test(fileSegment)) {
      return true;
    }
    return false;
  }

  /**
   * Normalize binary input to Uint8Array without throwing.
   */
  function toUint8Array(input) {
    if (!input) return null;
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) {
      return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    return null;
  }

  /**
   * Sniff binary asset magic signatures for extensionless / octet-stream assets:
   * - GLB: 'glTF' (0x67 0x6C 0x54 0x46)
   * - PAG: 'PAG' (0x50 0x41 0x47)
   * - ZIP / dotLottie / USDZ: 'PK\x03\x04' (0x50 0x4B 0x03 0x04)
   * - zlib / SVGA: 0x78 + (0x9C | 0xDA | 0x01 | 0x5E)
   * - FBX binary / PLY ASCII
   */
  function sniffBinaryAssetMagic(uint8Array) {
    const b = toUint8Array(uint8Array);
    if (!b || b.length < 3) return null;

    // 1. GLB ('glTF')
    if (b.length >= 4 && b[0] === 0x67 && b[1] === 0x6c && b[2] === 0x54 && b[3] === 0x46) {
      return {
        category: 'asset3d',
        assetKind: '3d',
        format: 'GLB',
        ext: 'glb',
        mime: 'model/gltf-binary',
        exotic: true,
        magic: 'glTF'
      };
    }

    // 2. PAG ('PAG')
    if (b[0] === 0x50 && b[1] === 0x41 && b[2] === 0x47) {
      return {
        category: 'asset3d',
        assetKind: 'animation',
        format: 'PAG',
        ext: 'pag',
        mime: 'application/x-pag',
        exotic: true,
        magic: 'PAG'
      };
    }

    // 3. ZIP container: dotLottie (.lottie) or USDZ (.usdz)
    if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) {
      let headerAscii = '';
      const scanLen = Math.min(b.length, 256);
      for (let i = 0; i < scanLen; i++) {
        const c = b[i];
        headerAscii += c >= 32 && c <= 126 ? String.fromCharCode(c) : ' ';
      }
      if (/\.usd[ac]?\b/i.test(headerAscii)) {
        return {
          category: 'asset3d',
          assetKind: '3d',
          format: 'USDZ',
          ext: 'usdz',
          mime: 'model/vnd.usdz+zip',
          exotic: true,
          magic: 'PK',
          container: 'zip'
        };
      }
      if (/(?:\.lottie\b|manifest\.json\b|animations\/)/i.test(headerAscii)) {
        return {
          category: 'asset3d',
          assetKind: 'animation',
          format: 'LOTTIE',
          ext: 'lottie',
          mime: 'application/dotlottie+zip',
          exotic: true,
          magic: 'PK',
          container: 'zip'
        };
      }
      return null;
    }

    // 4. zlib stream / SVGA (0x78 0x9c / 0xda / 0x01 / 0x5e)
    if (b[0] === 0x78 && (b[1] === 0x9c || b[1] === 0xda || b[1] === 0x01 || b[1] === 0x5e)) {
      return {
        category: 'asset3d',
        assetKind: 'animation',
        format: 'SVGA',
        ext: 'svga',
        mime: 'application/x-svga',
        exotic: true,
        magic: 'zlib'
      };
    }

    // 5. Kaydara FBX Binary ('Kaydara FBX Binary  \0')
    if (b.length >= 18) {
      const fbxSig = 'Kaydara FBX Binary';
      let matchFbx = true;
      for (let i = 0; i < fbxSig.length; i++) {
        if (b[i] !== fbxSig.charCodeAt(i)) {
          matchFbx = false;
          break;
        }
      }
      if (matchFbx) {
        return {
          category: 'asset3d',
          assetKind: '3d',
          format: 'FBX',
          ext: 'fbx',
          mime: 'model/fbx',
          exotic: true,
          magic: 'FBX'
        };
      }
    }

    // 6. PLY header ('ply\n' or 'ply\r\n')
    if (b.length >= 4 && b[0] === 0x70 && b[1] === 0x6c && b[2] === 0x79 && (b[3] === 0x0a || b[3] === 0x0d)) {
      return {
        category: 'asset3d',
        assetKind: '3d',
        format: 'PLY',
        ext: 'ply',
        mime: 'model/ply',
        exotic: true,
        magic: 'ply'
      };
    }

    return null;
  }

  /**
   * Main detection entry point.
   * Combines Content-Type header, URL extension/CDN clues, content-range, size, and resourceType.
   */
  function detectMedia(input) {
    const url = (input && input.url) || '';
    const mime = cleanMime(input && input.mime);
    const size = Number((input && input.size) || 0);
    const resourceType = ((input && input.resourceType) || '').toLowerCase();
    const contentRange = (input && input.contentRange) || '';
    const domHint = ((input && input.domHint) || '').toLowerCase(); // 'img' | 'video' | 'svg' | 'canvas' | 'css' | 'asset3d'
    const payload = input && (input.body !== undefined ? input.body : input.json !== undefined ? input.json : input.text);
    const rawBytes = input && input.bytes;

    if (!url) return null;

    // 1. Blob URLs
    if (url.startsWith('blob:')) {
      if (mime && MIME_TO_INFO[mime]) {
        const info = MIME_TO_INFO[mime];
        return {
          ...info,
          mime,
          exotic: true,
          isBlob: true,
          tag: 'BLOB'
        };
      }
      if (domHint === 'video' || (mime && mime.startsWith('video/'))) {
        return { category: 'video', format: 'BLOB', ext: 'mp4', mime: mime || 'video/mp4', exotic: true, isBlob: true };
      }
      if (domHint === 'audio' || (mime && mime.startsWith('audio/'))) {
        return { category: 'audio', format: 'AUDIO', ext: 'mp3', mime: mime || 'audio/mpeg', exotic: true, isBlob: true };
      }
      if (domHint === 'img' || (mime && mime.startsWith('image/'))) {
        return { category: 'image', format: 'BLOB', ext: 'png', mime: mime || 'image/png', exotic: true, isBlob: true };
      }
      if (domHint === 'asset3d' || (mime && mime.startsWith('model/'))) {
        return { category: 'asset3d', assetKind: '3d', format: 'GLB', ext: 'glb', mime: mime || 'model/gltf-binary', exotic: true, isBlob: true };
      }
      return null;
    }

    // 2. Data URLs
    if (url.startsWith('data:')) {
      const m = url.match(/^data:([^;,]+)/i);
      const dataMime = cleanMime(m ? m[1] : mime);
      if (dataMime && MIME_TO_INFO[dataMime]) {
        return { ...MIME_TO_INFO[dataMime], mime: dataMime, exotic: true, isDataUrl: true };
      }
      if (dataMime.startsWith('image/')) {
        const sub = dataMime.slice(6).replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'img';
        return { category: 'image', format: sub.toUpperCase(), ext: sub === 'svgxml' ? 'svg' : 'png', mime: dataMime, exotic: true, isDataUrl: true };
      }
      if (dataMime.startsWith('video/')) {
        const sub = dataMime.slice(6).replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'mp4';
        return { category: 'video', format: sub.toUpperCase(), ext: 'mp4', mime: dataMime, exotic: true, isDataUrl: true };
      }
      if (dataMime.startsWith('audio/')) {
        const sub = dataMime.slice(6).replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'mp3';
        return { category: 'audio', format: sub.toUpperCase(), ext: 'mp3', mime: dataMime, exotic: true, isDataUrl: true };
      }
      if (dataMime.startsWith('model/')) {
        const sub = dataMime.slice(6).replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'glb';
        return { category: 'asset3d', assetKind: '3d', format: sub.toUpperCase(), ext: 'glb', mime: dataMime, exotic: true, isDataUrl: true };
      }
      return null;
    }

    // 3. Inline virtual types (Canvas / Inline SVG)
    if (domHint === 'canvas') {
      return { category: 'image', format: 'CANVAS', ext: 'png', mime: 'image/png', exotic: true, isVirtual: true };
    }
    if (domHint === 'svg') {
      return { category: 'image', format: 'SVG', ext: 'svg', mime: 'image/svg+xml', exotic: true, isVirtual: true };
    }

    // 3.5 Explicit Lottie JSON detection (via payload inspection or unambiguous Lottie URL cues)
    if (payload !== undefined && detectLottieJson(payload)) {
      return {
        category: 'asset3d',
        assetKind: 'animation',
        format: 'LOTTIE',
        ext: 'json',
        mime: mime || 'application/json',
        exotic: true
      };
    }

    const hints = extractExtensionHints(url);
    const stdExtHint = hints.find((h) => h.type === 'ext');
    const cdnHint = hints.find((h) => h.type === 'cdn' || h.type === 'param');

    const isJsonCandidate =
      (stdExtHint && stdExtHint.value === 'json') ||
      mime === 'application/json' ||
      mime === 'text/json' ||
      !mime;

    if (isJsonCandidate && isLottieUrlHint(url)) {
      return {
        category: 'asset3d',
        assetKind: 'animation',
        format: 'LOTTIE',
        ext: 'json',
        mime: mime || 'application/json',
        exotic: true
      };
    }

    // Quick reject obvious non-media assets when no media MIME overrides them
    if (
      stdExtHint &&
      IGNORED_EXTS.has(stdExtHint.value) &&
      !mime.startsWith('image/') &&
      !mime.startsWith('video/') &&
      !mime.startsWith('audio/') &&
      !mime.startsWith('model/') &&
      !MIME_TO_INFO[mime]
    ) {
      return null;
    }

    // 4. Authoritative MIME match first (handles extensionless / disguised CDN streams!)
    if (mime && MIME_TO_INFO[mime]) {
      const info = MIME_TO_INFO[mime];
      const noExt = !stdExtHint || !classifyByExt(stdExtHint.value);
      const isAwebp = cdnHint && cdnHint.value === 'awebp';
      const out = {
        category: info.category,
        format: isAwebp ? 'AWEBP' : info.format,
        ext: info.ext,
        mime,
        exotic: info.exotic || noExt || !!cdnHint,
        extensionless: noExt
      };
      if (info.assetKind) out.assetKind = info.assetKind;
      return out;
    }

    // Wildcard image/*, video/*, or model/* exotic MIME not in table
    if (mime.startsWith('image/')) {
      const sub = mime.slice(6).replace(/^x-/, '').split('+')[0].replace(/[^a-z0-9]/gi, '') || 'img';
      return {
        category: 'image',
        format: sub.toUpperCase().slice(0, 8),
        ext: sub.slice(0, 6) || 'png',
        mime,
        exotic: true
      };
    }
    if (mime.startsWith('video/')) {
      const sub = mime.slice(6).replace(/^x-/, '').split('+')[0].replace(/[^a-z0-9]/gi, '') || 'mp4';
      return {
        category: 'video',
        format: sub.toUpperCase().slice(0, 8),
        ext: sub.slice(0, 6) || 'mp4',
        mime,
        exotic: true
      };
    }
    if (mime.startsWith('audio/')) {
      const sub = mime.slice(6).replace(/^x-/, '').split('+')[0].replace(/[^a-z0-9]/gi, '') || 'mp3';
      return {
        category: 'audio',
        format: sub.toUpperCase().slice(0, 8),
        ext: sub.slice(0, 6) || 'mp3',
        mime,
        exotic: true
      };
    }
    if (mime.startsWith('model/')) {
      const sub = mime.slice(6).replace(/^vnd\./, '').replace(/^x-/, '').split('+')[0].replace(/[^a-z0-9]/gi, '') || 'glb';
      return {
        category: 'asset3d',
        assetKind: '3d',
        format: sub.toUpperCase().slice(0, 8),
        ext: sub.slice(0, 6) || 'glb',
        mime,
        exotic: true
      };
    }

    // Reject explicit non-media document/script/style/font MIMEs before URL hint fallback
    if (mime && (NON_MEDIA_MIMES.has(mime) || mime.startsWith('font/'))) {
      return null;
    }

    // 5. URL extension & CDN hints (especially useful for DOM scan / pre-header / octet-stream)
    const isStructuredTextMime = Boolean(mime && STRUCTURED_TEXT_MIMES.has(mime));
    for (const h of hints) {
      if (isStructuredTextMime && h.type !== 'ext') {
        continue;
      }
      if (h.type === 'mime' && MIME_TO_INFO[h.value]) {
        return { ...MIME_TO_INFO[h.value], mime: h.value, exotic: true };
      }
      const byExt = classifyByExt(h.value, h.type !== 'ext');
      if (byExt) {
        return { ...byExt, mime: mime || '' };
      }
    }

    // 6. Disguised binary / octet-stream media detection
    const isBinaryLike =
      !mime ||
      mime === 'application/octet-stream' ||
      mime === 'binary/octet-stream' ||
      mime === 'application/force-download';

    if (isBinaryLike) {
      if (rawBytes) {
        const sniffed = sniffBinaryAssetMagic(rawBytes);
        if (sniffed) {
          return { ...sniffed, extensionless: !stdExtHint };
        }
      }
      const lowerUrl = url.toLowerCase();
      if (/(\/m3u8|[?&]m3u8|playlist\.m3u8|index\.m3u8)/i.test(lowerUrl)) {
        return { category: 'stream', format: 'M3U8', ext: 'm3u8', mime: mime || 'application/vnd.apple.mpegurl', exotic: true };
      }
      if (/(\/mpd|[?&]mpd|manifest\.mpd)/i.test(lowerUrl)) {
        return { category: 'stream', format: 'MPD', ext: 'mpd', mime: mime || 'application/dash+xml', exotic: true };
      }
      // Range-served large binary video chunks (typical of encrypted/extensionless video CDNs)
      const isMediaReq = resourceType === 'media' || domHint === 'video';
      const hasRangeVideoCue =
        Boolean(contentRange) &&
        size >= 120 * 1024 &&
        /(video|media|stream|play|vod|clip|chunk|mp4|flv|avc|hevc|mime=video)/i.test(lowerUrl);

      if (isMediaReq || hasRangeVideoCue) {
        return {
          category: 'video',
          format: 'STREAM',
          ext: 'mp4',
          mime: mime || 'video/mp4',
          exotic: true,
          extensionless: true
        };
      }
      if (resourceType === 'image' || domHint === 'img' || domHint === 'css') {
        return {
          category: 'image',
          format: 'IMG*',
          ext: 'png',
          mime: mime || 'image/png',
          exotic: true,
          extensionless: true
        };
      }
    }

    // 7. DOM hint fallback (e.g. <img src="https://cdn.site/abc123"> with no extension)
    if (domHint === 'audio') {
      return { category: 'audio', format: 'AUDIO', ext: 'mp3', mime: mime || 'audio/mpeg', exotic: true, extensionless: true };
    }
    if (domHint === 'video' || resourceType === 'media') {
      return { category: 'video', format: 'VIDEO', ext: 'mp4', mime: mime || 'video/mp4', exotic: true, extensionless: true };
    }
    if (domHint === 'img' || domHint === 'css' || resourceType === 'image') {
      return { category: 'image', format: 'IMG*', ext: 'png', mime: mime || 'image/png', exotic: true, extensionless: true };
    }

    return null;
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return '';
    const units = ['B', 'KB', 'MB', 'GB'];
    let val = n;
    let idx = 0;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx++;
    }
    return `${val >= 100 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
  }

  function sanitizeFilename(name, fallbackExt) {
    let clean = String(name || 'media')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^\.+|\.+$/g, '');
    if (!clean) clean = 'media';
    if (clean.length > 90) clean = clean.slice(0, 90).trim();
    const ext = (fallbackExt || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
    if (ext && !clean.toLowerCase().endsWith('.' + ext)) {
      clean = `${clean}.${ext}`;
    }
    return clean;
  }

  function deriveFilename(url, formatInfo, prefix) {
    const ext = (formatInfo && formatInfo.ext) || 'bin';
    if (!url || url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('virtual:')) {
      const ts = new Date().toISOString().replace(/[:.T-]/g, '').slice(0, 14);
      return sanitizeFilename(`${prefix || 'lumina'}_${(formatInfo && formatInfo.format) || 'media'}_${ts}`, ext);
    }
    try {
      const u = new URL(url);
      let base = decodeURIComponent(u.pathname.split('/').pop() || '');
      base = base.replace(/[~!@].*$/, '').replace(/\.[a-z0-9]{2,6}$/i, '');
      if (!base || base.length < 2) {
        base = `${u.hostname.replace(/^www\./, '')}_${Date.now().toString(36)}`;
      }
      return sanitizeFilename(base, ext);
    } catch {
      return sanitizeFilename(`${prefix || 'media'}_${Date.now().toString(36)}`, ext);
    }
  }

  function normalizeMediaKey(url) {
    if (!url) return '';
    if (url.startsWith('data:')) {
      return `data:${url.length}:${url.slice(0, 80)}:${url.slice(-32)}`;
    }
    if (url.startsWith('blob:') || url.startsWith('virtual:')) {
      return url;
    }
    try {
      const u = new URL(url);
      u.hash = '';
      return u.href;
    } catch {
      return url;
    }
  }

  /**
   * Parse srcset string and pick the highest resolution URL.
   */
  function pickBestFromSrcset(srcset, baseUrl) {
    if (!srcset || typeof srcset !== 'string') return '';
    const candidates = srcset
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((entry) => {
        const tokens = entry.split(/\s+/);
        const rawUrl = tokens[0];
        const desc = tokens[1] || '1x';
        let weight = 1;
        if (desc.endsWith('w')) weight = parseFloat(desc) || 1;
        else if (desc.endsWith('x')) weight = (parseFloat(desc) || 1) * 1000;
        return { rawUrl, weight };
      })
      .sort((a, b) => b.weight - a.weight);

    if (!candidates.length) return '';
    try {
      return new URL(candidates[0].rawUrl, baseUrl).href;
    } catch {
      return candidates[0].rawUrl;
    }
  }

  const api = {
    IMAGE_EXTS,
    VIDEO_EXTS,
    AUDIO_EXTS,
    STREAM_EXTS,
    MODEL3D_EXTS,
    ANIMATION_EXTS,
    ASSET3D_EXTS,
    MIME_TO_INFO,
    cleanMime,
    extractExtensionHints,
    detectLottieJson,
    isLottieUrlHint,
    sniffBinaryAssetMagic,
    detectMedia,
    formatBytes,
    sanitizeFilename,
    deriveFilename,
    normalizeMediaKey,
    pickBestFromSrcset
  };

  root.LuminaFormats = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
