/* ==========================================================================
   Lumina Sniffer — Isolated Shadow DOM Floating Capsule & Smart Hover Bar
   - Outside-first zero-occlusion placement (floats cleanly above/below media)
   - Multi-layer QR code / CAPTCHA auto-suppression (semantic + pixel finder)
   - Real bar measurement, transparent hover bridge & pointer-leave guard
   - 220ms anti-accidental-trigger delay + slot cycle & session dismiss
   - Edge-dockable smoked-glass capsule so bottom-right page buttons stay clear
   - Passes full Referer + tabMeta + dimensions to anti-hotlink download engine
   ========================================================================== */
(function (root) {
  'use strict';

  const OUTSIDE_SLOTS = [
    'outside-top-left',
    'outside-bottom-left',
    'outside-top-right',
    'outside-bottom-right'
  ];
  const INSIDE_SLOTS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
  const SLOT_ORDER = [...OUTSIDE_SLOTS, ...INSIDE_SLOTS];
  const OUTSIDE_GAP = 6;
  const INSIDE_PAD = 8;
  const DEFAULT_CAPSULE_DOCKED = true;
  const DOCKED_BALL_SIZE = 34;
  const DOCKED_BALL_OFFSET = -(DOCKED_BALL_SIZE / 2);
  const HOVER_MIN_W = 96;
  const HOVER_MIN_H = 80;
  const HOVER_MIN_LONG_SIDE = 120;
  const LAZY_HOVER_IMG_ATTRS = [
    'data-original',
    'data-src',
    'data-lazy-src',
    'data-actualsrc',
    'data-hi-res-src',
    'data-zoom-image'
  ];

  // -------------------- Pure Helpers (exported for unit tests) --------------------

  const STRONG_QR_CAPTCHA_EN_RE =
    /(?:^|[^a-z])(qr[-_]?code|qrcode|erweima|wxlogin|weblogin|scan[-_]?login|login[-_]?qr|pay[-_]?qr|auth[-_]?qr|bind[-_]?qr|captcha|vcode|verify[-_]?code|check[-_]?code|sec[-_]?code|auth[-_]?code|geetest|recaptcha|turnstile)(?:[^a-z]|$)/i;
  const STRONG_QR_CAPTCHA_ZH_RE =
    /(二维码|扫一扫|扫码登录|扫码支付|收款码|付款码|小程序码|公众号码|验证码|图形验证)/;
  const SQUARE_QR_WORD_RE = /(?:^|[^a-z0-9])qr(?:[^a-z0-9]|$)/i;
  const SQUARE_AUTH_HINT_RE =
    /(?:^|[^a-z])(login|signin|sign[-_]?in|pay|payment|auth|2fa|totp|mfa|bind|scan|wechat|weixin|alipay)(?:[^a-z]|$)/i;
  const SQUARE_CODE_WORD_RE = /(?:^|[^a-z])(code|barcode)(?:[^a-z]|$)/i;
  const NEARBY_QR_TEXT_RE =
    /(扫一扫|扫码|扫描.{0,8}二维码|二维码.{0,8}(登录|支付|绑定|有效|失效|刷新)|登录二维码|付款码|收款码|小程序码|验证码|图形验证|scan\s+(?:the\s+|this\s+)?qr|qr\s*code|authenticator|two[- ]factor|2fa|verification\s+code)/i;

  function isOutsideSlot(slot) {
    return typeof slot === 'string' && slot.startsWith('outside-');
  }

  function isRatioNearSquare(width, height, minRatio = 0.78, maxRatio = 1.28) {
    if (!width || !height || width <= 0 || height <= 0) return false;
    const ratio = width / height;
    return ratio >= minRatio && ratio <= maxRatio;
  }

  function matchQrOrCaptchaMetadata({
    src = '',
    alt = '',
    title = '',
    ariaLabel = '',
    id = '',
    className = '',
    ancestorTokens = '',
    nearbyText = '',
    width = 0,
    height = 0
  } = {}) {
    // Exclude huge base64 payloads from regex scan
    const safeSrc = src && !src.startsWith('data:') ? String(src).slice(0, 320) : '';
    let decodedSrc = safeSrc;
    try {
      if (safeSrc.includes('%')) decodedSrc = decodeURIComponent(safeSrc);
    } catch {
      decodedSrc = safeSrc;
    }

    const ownCombined = [decodedSrc, alt, title, ariaLabel, id, className].filter(Boolean).join(' ');
    const fullCombined = [ownCombined, ancestorTokens].filter(Boolean).join(' ');

    if (STRONG_QR_CAPTCHA_EN_RE.test(fullCombined) || STRONG_QR_CAPTCHA_ZH_RE.test(fullCombined)) {
      return { matched: true, reason: 'strong-attr' };
    }

    const maxDim = Math.max(width || 0, height || 0);
    const nearSquare = isRatioNearSquare(width, height, 0.78, 1.28);

    if (nearSquare && maxDim > 0 && maxDim <= 520) {
      if (SQUARE_QR_WORD_RE.test(fullCombined)) {
        return { matched: true, reason: 'square-qr-token' };
      }
      if (SQUARE_CODE_WORD_RE.test(ownCombined) && SQUARE_AUTH_HINT_RE.test(fullCombined)) {
        return { matched: true, reason: 'square-auth-code' };
      }
    }

    if (isRatioNearSquare(width, height, 0.82, 1.22) && maxDim >= 80 && maxDim <= 460 && nearbyText) {
      const compact = String(nearbyText).replace(/\s+/g, ' ').trim();
      if (compact.length > 0 && compact.length <= 240 && NEARBY_QR_TEXT_RE.test(compact)) {
        return { matched: true, reason: 'nearby-text' };
      }
    }

    return { matched: false, reason: '' };
  }

  function isFinderRatio(c0, c1, c2, c3, c4, maxTotal) {
    const total = c0 + c1 + c2 + c3 + c4;
    if (total < 7 || total > maxTotal) return false;
    const unit = total / 7;
    if (unit < 1.0) return false;
    // Center dark module (3u) must clearly stand out from surrounding 1u modules
    if (c2 < c0 * 1.65 || c2 < c1 * 1.65 || c2 < c3 * 1.65 || c2 < c4 * 1.65) return false;
    const tol = Math.max(unit * 0.58, 1.25);
    return (
      Math.abs(c0 - unit) <= tol &&
      Math.abs(c1 - unit) <= tol &&
      Math.abs(c2 - 3 * unit) <= tol * 1.5 &&
      Math.abs(c3 - unit) <= tol &&
      Math.abs(c4 - unit) <= tol
    );
  }

  function verifyVerticalFinder(bits, w, h, cx, cy, expectedTotal) {
    if (cx < 0 || cx >= w || cy < 0 || cy >= h) return 0;
    if (bits[cy * w + cx] !== 1) return 0;

    let yTop = cy;
    while (yTop > 0 && bits[(yTop - 1) * w + cx] === 1) yTop--;
    let yBot = cy;
    while (yBot < h - 1 && bits[(yBot + 1) * w + cx] === 1) yBot++;
    const v2 = yBot - yTop + 1;

    let y = yTop - 1;
    let v1 = 0;
    while (y >= 0 && bits[y * w + cx] === 0) {
      v1++;
      y--;
    }
    let v0 = 0;
    while (y >= 0 && bits[y * w + cx] === 1) {
      v0++;
      y--;
    }

    y = yBot + 1;
    let v3 = 0;
    while (y < h && bits[y * w + cx] === 0) {
      v3++;
      y++;
    }
    let v4 = 0;
    while (y < h && bits[y * w + cx] === 1) {
      v4++;
      y++;
    }

    if (!v0 || !v1 || !v3 || !v4) return 0;
    const vTotal = v0 + v1 + v2 + v3 + v4;
    if (!isFinderRatio(v0, v1, v2, v3, v4, h * 0.44)) return 0;
    const ratio = vTotal / expectedTotal;
    if (ratio < 0.65 || ratio > 1.52) return 0;
    return vTotal;
  }

  function scanFinderQuadrants(bits, w, h) {
    const maxTotal = Math.min(w, h) * 0.44;
    const quadrants = {
      TL: [],
      TR: [],
      BL: [],
      BR: []
    };

    for (let y = 1; y < h - 1; y++) {
      // QR finder centers live in the top ~42% or bottom ~42% bands
      if (y > h * 0.44 && y < h * 0.56) continue;

      const rowOff = y * w;
      const runs = [];
      const vals = [];
      let curVal = bits[rowOff];
      let curLen = 1;
      for (let x = 1; x < w; x++) {
        const v = bits[rowOff + x];
        if (v === curVal) {
          curLen++;
        } else {
          runs.push(curLen);
          vals.push(curVal);
          curVal = v;
          curLen = 1;
        }
      }
      runs.push(curLen);
      vals.push(curVal);

      if (runs.length < 5) continue;

      let xStart = 0;
      for (let i = 0; i <= runs.length - 5; i++) {
        if (vals[i] === 1) {
          const c0 = runs[i];
          const c1 = runs[i + 1];
          const c2 = runs[i + 2];
          const c3 = runs[i + 3];
          const c4 = runs[i + 4];
          if (isFinderRatio(c0, c1, c2, c3, c4, maxTotal)) {
            const total = c0 + c1 + c2 + c3 + c4;
            const cx = Math.round(xStart + c0 + c1 + c2 * 0.5);
            const vTotal = verifyVerticalFinder(bits, w, h, cx, y, total);
            if (vTotal > 0) {
              const size = (total + vTotal) * 0.5;
              if (cx < w * 0.45 && y < h * 0.45) quadrants.TL.push(size);
              else if (cx > w * 0.55 && y < h * 0.45) quadrants.TR.push(size);
              else if (cx < w * 0.45 && y > h * 0.55) quadrants.BL.push(size);
              else if (cx > w * 0.55 && y > h * 0.55) quadrants.BR.push(size);
            }
          }
        }
        xStart += runs[i];
      }
    }

    const keys = ['TL', 'TR', 'BL', 'BR'];
    const confirmed = {};
    for (const k of keys) {
      const list = quadrants[k];
      // Require at least 2 scanlines confirming a finder box to reject single-pixel noise
      if (list.length >= 2) {
        list.sort((a, b) => a - b);
        confirmed[k] = list[Math.floor(list.length / 2)];
      }
    }
    return confirmed;
  }

  /**
   * Fast pure-JS QR code visual detector on downsampled RGBA ImageData (e.g. 96x96 ~ 128x128).
   * Detects both normal (dark-on-light) and inverted (light-on-dark) QR codes,
   * tolerates transparent backgrounds, rounded corners, quiet-zone margins, and center logos.
   */
  function detectQrPatternFromImageData(rgba, width, height) {
    if (!rgba || !width || !height || width < 32 || height < 32) {
      return { isQr: false, score: 0, corners: [] };
    }
    if (!isRatioNearSquare(width, height, 0.78, 1.28)) {
      return { isQr: false, score: 0, corners: [] };
    }

    const totalPixels = width * height;
    const lums = new Uint8Array(totalPixels);
    const opaqueFlags = new Uint8Array(totalPixels);

    let opaqueSum = 0;
    let opaqueCount = 0;
    for (let i = 0, p = 0; i < totalPixels; i++, p += 4) {
      const a = rgba[p + 3];
      if (a >= 128) {
        const lum = (77 * rgba[p] + 150 * rgba[p + 1] + 29 * rgba[p + 2]) >> 8;
        lums[i] = lum;
        opaqueFlags[i] = 1;
        opaqueSum += lum;
        opaqueCount++;
      }
    }

    if (opaqueCount < totalPixels * 0.12) {
      return { isQr: false, score: 0, corners: [] };
    }

    // Transparent pixels take the contrasting background luminance so transparent-bg QR codes work cleanly
    const transparentFill = opaqueSum / opaqueCount < 128 ? 255 : 0;
    let minLum = 255;
    let maxLum = 0;
    const xLogo0 = width * 0.32;
    const xLogo1 = width * 0.68;
    const yLogo0 = height * 0.32;
    const yLogo1 = height * 0.68;

    for (let y = 0; y < height; y++) {
      const rowOff = y * width;
      for (let x = 0; x < width; x++) {
        const idx = rowOff + x;
        if (!opaqueFlags[idx]) lums[idx] = transparentFill;
        const lum = lums[idx];
        // Measure contrast primarily outside center logo area
        const inCenterLogo = x >= xLogo0 && x <= xLogo1 && y >= yLogo0 && y <= yLogo1;
        if (!inCenterLogo) {
          if (lum < minLum) minLum = lum;
          if (lum > maxLum) maxLum = lum;
        }
      }
    }

    const contrast = maxLum - minLum;
    if (contrast < 68) {
      return { isQr: false, score: 0, corners: [] };
    }

    const thr = Math.round((minLum + maxLum) * 0.5);
    const band = Math.max(14, Math.round(contrast * 0.18));
    let outerCount = 0;
    let bimodalCount = 0;
    let borderSum = 0;
    let borderCount = 0;

    for (let y = 0; y < height; y++) {
      const rowOff = y * width;
      const isBorderY = y < 2 || y >= height - 2;
      for (let x = 0; x < width; x++) {
        const lum = lums[rowOff + x];
        if (isBorderY || x < 2 || x >= width - 2) {
          borderSum += lum;
          borderCount++;
        }
        const inCenterLogo = x >= xLogo0 && x <= xLogo1 && y >= yLogo0 && y <= yLogo1;
        if (!inCenterLogo) {
          outerCount++;
          if (Math.abs(lum - thr) >= band) bimodalCount++;
        }
      }
    }

    const bimodalRatio = outerCount > 0 ? bimodalCount / outerCount : 0;
    // Natural color/grayscale photos rarely have strong bimodal outer distribution
    if (bimodalRatio < 0.68) {
      return { isQr: false, score: 0, corners: [] };
    }

    const borderMean = borderCount > 0 ? borderSum / borderCount : 255;
    // Order polarities so normal dark-on-light is tested first unless border is clearly dark
    const polarities = borderMean < thr ? [true, false] : [false, true];
    const bits = new Uint8Array(totalPixels);

    for (const inverted of polarities) {
      for (let i = 0; i < totalPixels; i++) {
        bits[i] = inverted ? (lums[i] > thr ? 1 : 0) : (lums[i] < thr ? 1 : 0);
      }

      const confirmed = scanFinderQuadrants(bits, width, height);
      const corners = Object.keys(confirmed);
      if (corners.length < 2) continue;

      // Filter corners whose finder sizes agree with each other (a true QR code has identical finder sizes)
      const sizes = corners.map((k) => confirmed[k]);
      const medianSize = sizes.slice().sort((a, b) => a - b)[Math.floor(sizes.length / 2)];
      const consistentCorners = corners.filter((k) => {
        const ratio = confirmed[k] / medianSize;
        return ratio >= 0.68 && ratio <= 1.48;
      });

      // Standard QR code has 3 consistent finder corners (TL, TR, BL — or any 3 if rotated)
      if (consistentCorners.length === 3) {
        return { isQr: true, score: 1, corners: consistentCorners, inverted };
      }
      // If 2 consistent corners (e.g. one corner slightly clipped/occluded) + very high bimodal contrast & QR-like module transitions
      if (consistentCorners.length === 2 && bimodalRatio >= 0.8) {
        // Count bit transitions along the middle rows to distinguish real QR data modules from simple geometric frames
        let transitions = 0;
        const midY1 = Math.floor(height * 0.45);
        const midY2 = Math.floor(height * 0.55);
        for (const my of [midY1, midY2]) {
          const off = my * width;
          for (let x = 1; x < width; x++) {
            if (bits[off + x] !== bits[off + x - 1]) transitions++;
          }
        }
        if (transitions >= 22) {
          return { isQr: true, score: 0.85, corners: consistentCorners, inverted };
        }
      }
    }

    return { isQr: false, score: 0, corners: [] };
  }

  function computeSlotCoords(slot, rect, barW, barH, viewport) {
    const vw = viewport.width;
    const vh = viewport.height;
    let left = rect.left + INSIDE_PAD;
    let top = rect.top + INSIDE_PAD;

    if (slot === 'outside-top-left') {
      left = Math.min(vw - barW - 6, Math.max(6, rect.left));
      top = rect.top - barH - OUTSIDE_GAP;
    } else if (slot === 'outside-bottom-left') {
      left = Math.min(vw - barW - 6, Math.max(6, rect.left));
      top = rect.bottom + OUTSIDE_GAP;
    } else if (slot === 'outside-top-right') {
      left = Math.min(vw - barW - 6, Math.max(6, rect.right - barW));
      top = rect.top - barH - OUTSIDE_GAP;
    } else if (slot === 'outside-bottom-right') {
      left = Math.min(vw - barW - 6, Math.max(6, rect.right - barW));
      top = rect.bottom + OUTSIDE_GAP;
    } else if (slot === 'top-left') {
      left = rect.left + INSIDE_PAD;
      top = rect.top + INSIDE_PAD;
    } else if (slot === 'bottom-left') {
      left = rect.left + INSIDE_PAD;
      top = rect.bottom - barH - INSIDE_PAD;
    } else if (slot === 'top-right') {
      left = rect.right - barW - INSIDE_PAD;
      top = rect.top + INSIDE_PAD;
    } else if (slot === 'bottom-right') {
      left = rect.right - barW - INSIDE_PAD;
      top = rect.bottom - barH - INSIDE_PAD;
    }

    if (!isOutsideSlot(slot)) {
      left = Math.min(vw - barW - 6, Math.max(6, left));
      top = Math.min(vh - barH - 6, Math.max(6, top));
    }

    return { left: Math.round(left), top: Math.round(top) };
  }

  function boxesOverlap(a, b) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }

  function getPlacementKind(slot) {
    if (slot === 'outside-top-left' || slot === 'outside-top-right') return 'outside-top';
    if (slot === 'outside-bottom-left' || slot === 'outside-bottom-right') return 'outside-bottom';
    return 'inside';
  }

  function chooseBestHoverSlot({
    rect,
    barW,
    barH,
    viewport,
    isVideo = false,
    pointer = null,
    forcedSlotIdx = null,
    evaluateObstaclePenalty = () => 0
  }) {
    const slotCount = SLOT_ORDER.length;

    if (forcedSlotIdx != null) {
      const startIdx = ((forcedSlotIdx % slotCount) + slotCount) % slotCount;
      // Pick the first slot from startIdx onward that fits in viewport (avoid pushing outside bar off-screen)
      for (let offset = 0; offset < slotCount; offset++) {
        const idx = (startIdx + offset) % slotCount;
        const slot = SLOT_ORDER[idx];
        const coords = computeSlotCoords(slot, rect, barW, barH, viewport);
        const fitsViewport =
          coords.left >= 4 &&
          coords.top >= 4 &&
          coords.left + barW <= viewport.width - 4 &&
          coords.top + barH <= viewport.height - 4;
        if (fitsViewport || !isOutsideSlot(slot)) {
          return {
            slotIndex: idx,
            slot,
            placement: getPlacementKind(slot),
            left: Math.min(viewport.width - barW - 6, Math.max(6, coords.left)),
            top: Math.min(viewport.height - barH - 6, Math.max(6, coords.top))
          };
        }
      }
    }

    let bestScore = Infinity;
    let chosenIdx = 0;
    let chosenCoords = null;

    for (let i = 0; i < slotCount; i++) {
      const slot = SLOT_ORDER[i];
      const outside = isOutsideSlot(slot);
      const coords = computeSlotCoords(slot, rect, barW, barH, viewport);
      const box = {
        left: coords.left,
        top: coords.top,
        right: coords.left + barW,
        bottom: coords.top + barH
      };

      let score = 0;

      // Hard penalty if out of viewport bounds
      if (box.left < 4 || box.top < 4 || box.right > viewport.width - 4 || box.bottom > viewport.height - 4) {
        score += 220;
      }

      if (outside) {
        // Guard against weird geometry where outside slot still overlaps media
        if (boxesOverlap(box, rect)) {
          score += 180;
        }
      } else {
        // Inside slots always incur an occlusion penalty so clean outside placement wins by default
        const heavyOcclusion = barW > rect.width * 0.56 || barH > rect.height * 0.26;
        score += heavyOcclusion ? 160 : 48;

        // Avoid bottom video player controls when forced inside
        if (isVideo && (slot === 'bottom-left' || slot === 'bottom-right')) {
          score += 36;
        }

        // Avoid popping up directly under the user's pointer when forced inside
        if (
          pointer &&
          pointer.x >= box.left - 10 &&
          pointer.x <= box.right + 10 &&
          pointer.y >= box.top - 10 &&
          pointer.y <= box.bottom + 10
        ) {
          score += 28;
        }
      }

      score += evaluateObstaclePenalty(coords.left, coords.top, barW, barH, slot);

      // Gentle tie-breaking bias in SLOT_ORDER preference
      const weighted = score + i * 0.5;
      if (weighted < bestScore) {
        bestScore = weighted;
        chosenIdx = i;
        chosenCoords = coords;
        if (outside && score === 0) break;
      }
    }

    const chosenSlot = SLOT_ORDER[chosenIdx];
    const finalLeft = Math.min(viewport.width - barW - 6, Math.max(6, chosenCoords.left));
    const finalTop = Math.min(viewport.height - barH - 6, Math.max(6, chosenCoords.top));

    return {
      slotIndex: chosenIdx,
      slot: chosenSlot,
      placement: getPlacementKind(chosenSlot),
      left: Math.round(finalLeft),
      top: Math.round(finalTop),
      score: bestScore
    };
  }

  function isHoverEligibleRect(rect) {
    if (!rect) return false;
    const w = Number(rect.width || 0);
    const h = Number(rect.height || 0);
    return w >= HOVER_MIN_W && h >= HOVER_MIN_H && Math.max(w, h) >= HOVER_MIN_LONG_SIDE;
  }

  function isBlankPlaceholderUrl(raw) {
    if (!raw || typeof raw !== 'string') return true;
    const s = raw.trim();
    if (!s || s === 'about:blank' || s.startsWith('#') || s.startsWith('javascript:')) return true;
    if (/^data:image\/gif;base64,R0lGODlhAQAB/i.test(s)) return true;
    if (/^data:image\/svg\+xml/i.test(s) && s.length < 180) return true;
    return false;
  }

  function resolveUrlForHover(raw, baseHref) {
    if (isBlankPlaceholderUrl(raw)) return '';
    const trimmed = String(raw).trim().replace(/^['"]|['"]$/g, '');
    if (trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return trimmed;
    try {
      return new URL(trimmed, baseHref || (typeof location !== 'undefined' ? location.href : 'https://example.com/')).href;
    } catch {
      return /^https?:/i.test(trimmed) ? trimmed : '';
    }
  }

  function extractCssBgImageUrl(bgValue, baseHref) {
    if (!bgValue || bgValue === 'none' || !bgValue.includes('url(')) return '';
    const re = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;
    let m;
    while ((m = re.exec(bgValue)) !== null) {
      const abs = resolveUrlForHover(m[2], baseHref);
      if (abs && /^https?:/i.test(abs)) return abs;
    }
    return '';
  }

  function parseCssAlpha(colorStr) {
    if (!colorStr || colorStr === 'transparent' || colorStr === 'none') return 0;
    const rgba = String(colorStr).match(/rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/i);
    if (rgba) return Number(rgba[1]) || 0;
    if (/^rgb\(/i.test(colorStr)) return 1;
    const slash = String(colorStr).match(/\/\s*([\d.]+)(%?)\s*\)/);
    if (slash) {
      const v = Number(slash[1]) || 0;
      return slash[2] === '%' ? v / 100 : v;
    }
    return 1;
  }

  /**
   * Pure helper for resolving the best media candidate from a pointer hit stack
   * (top-most element first, matching document.elementsFromPoint order).
   * Pierces transparent overlays, player masks, and full-card wrapper links while
   * stopping at real opaque modals/popovers or small native interactive buttons.
   */
  function pickMediaCandidateFromStack(entries, viewport = { width: 1440, height: 900 }) {
    if (!Array.isArray(entries) || !entries.length) return null;
    const vw = Number(viewport.width || 1440);
    const vh = Number(viewport.height || 900);
    const topEntry = entries[0];

    // If top-most hit is an explicit form/slider control, never interfere
    if (topEntry && topEntry.isHardControl) return null;

    let fallbackBg = null;
    const opaqueBlockersAbove = [];
    const maxDepth = Math.min(entries.length, 18);

    const isBlockedByOpaqueLayer = (candidateEntry) => {
      for (const blk of opaqueBlockersAbove) {
        if (blk.el && candidateEntry.el && typeof blk.el.contains === 'function' && blk.el.contains(candidateEntry.el)) {
          continue;
        }
        return true;
      }
      return false;
    };

    for (let i = 0; i < maxDepth; i++) {
      const entry = entries[i];
      if (!entry || entry.ignore) continue;

      if (entry.kind === 'video' || entry.kind === 'image') {
        if (!isHoverEligibleRect(entry.rect)) continue;
        if (!entry.url && entry.kind !== 'video') continue;
        if (isBlockedByOpaqueLayer(entry)) return null;
        // If user is pointing specifically at a small button/icon sitting on top of the media, yield to the button
        if (i > 0 && topEntry && topEntry.isClickableControl && topEntry.rect) {
          const ctrlW = Number(topEntry.rect.width || 0);
          const ctrlH = Number(topEntry.rect.height || 0);
          const mW = Number(entry.rect.width || 1);
          const mH = Number(entry.rect.height || 1);
          const isSmallBtnOnMedia =
            (ctrlW > 0 && ctrlH > 0 && ctrlW <= 140 && ctrlH <= 72) ||
            (ctrlW < mW * 0.62 && ctrlH < mH * 0.62);
          if (isSmallBtnOnMedia) return null;
        }
        return entry;
      }

      if (entry.kind === 'bg-image' && !fallbackBg && entry.url && isHoverEligibleRect(entry.rect)) {
        if (!isBlockedByOpaqueLayer(entry)) {
          const area = Number(entry.rect.width || 0) * Number(entry.rect.height || 0);
          const vpArea = Math.max(1, vw * vh);
          if (area < vpArea * 0.92) {
            fallbackBg = entry;
          }
        }
      }

      // Record independent opaque surfaces (like a solid dialog/header) above deeper elements
      if (entry.isOpaqueBlocker) {
        opaqueBlockersAbove.push(entry);
      }
    }

    if (fallbackBg) {
      if (topEntry && topEntry.isClickableControl && topEntry.rect && topEntry !== fallbackBg) {
        const ctrlW = Number(topEntry.rect.width || 0);
        const ctrlH = Number(topEntry.rect.height || 0);
        const mW = Number(fallbackBg.rect.width || 1);
        const mH = Number(fallbackBg.rect.height || 1);
        if ((ctrlW <= 140 && ctrlH <= 72) || (ctrlW < mW * 0.62 && ctrlH < mH * 0.62)) {
          return null;
        }
      }
      return fallbackBg;
    }

    return null;
  }

  const hoverPlacementApi = {
    OUTSIDE_SLOTS,
    INSIDE_SLOTS,
    SLOT_ORDER,
    OUTSIDE_GAP,
    INSIDE_PAD,
    DEFAULT_CAPSULE_DOCKED,
    DOCKED_BALL_SIZE,
    DOCKED_BALL_OFFSET,
    HOVER_MIN_W,
    HOVER_MIN_H,
    HOVER_MIN_LONG_SIDE,
    isOutsideSlot,
    isRatioNearSquare,
    isHoverEligibleRect,
    isBlankPlaceholderUrl,
    extractCssBgImageUrl,
    parseCssAlpha,
    pickMediaCandidateFromStack,
    matchQrOrCaptchaMetadata,
    detectQrPatternFromImageData,
    computeSlotCoords,
    chooseBestHoverSlot,
    getPlacementKind
  };

  root.LuminaHoverPlacement = hoverPlacementApi;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = hoverPlacementApi;
  }

  // -------------------- Browser Content Script Runtime --------------------
  if (typeof window === 'undefined' || typeof document === 'undefined' || !globalThis.LuminaStorage) {
    return;
  }
  if (window !== window.top) return;
  if (window.__LUMINA_WIDGET_INSTALLED__) return;
  window.__LUMINA_WIDGET_INSTALLED__ = true;

  const { loadSettings, resolveEffectiveUnlockRule, STORAGE_KEY, getHostname } = globalThis.LuminaStorage;
  const { detectMedia, deriveFilename, pickBestFromSrcset } = globalThis.LuminaFormats;

  const HOVER_SHOW_DELAY_MS = 120;
  const HOVER_HIDE_DELAY_MS = 220;
  const POINTER_SCAN_THROTTLE_MS = 48;

  let settings = null;
  let unlockRule = { enabled: false };
  let stats = { total: 0, videos: 0, images: 0, streams: 0, asset3d: 0, exotic: 0 };
  let hiddenManually = false;
  let hoverMutedForPage = false;
  let capsuleDocked = DEFAULT_CAPSULE_DOCKED;

  let hostEl = null;
  let shadow = null;
  let capsuleEl = null;
  let countLabelEl = null;
  let lockBtnEl = null;
  let hoverToggleBtnEl = null;
  let dockBtnEl = null;
  let toastEl = null;
  let hoverBarEl = null;

  let activeHoverTarget = null;
  let pendingHoverTarget = null;
  let activeHoverUrl = '';
  let activeHoverKind = 'image'; // 'image' | 'video' | 'bg-image'
  let activeHoverIsBlob = false;
  let activeHoverInfo = null;
  let currentSlotIndex = 0;
  let showHoverTimer = null;
  let hideHoverTimer = null;
  let lastPointer = { x: -9999, y: -9999 };
  let lastPointerScanTs = 0;

  // Cache QR/CAPTCHA classification per <img> so hover checks stay <0.1ms
  const qrCheckCache = new WeakMap();
  let qrProbeCanvas = null;
  let qrProbeCtx = null;

  function showToast(text) {
    if (!toastEl) return;
    toastEl.textContent = text;
    toastEl.classList.add('show');
    clearTimeout(toastEl._timer);
    toastEl._timer = setTimeout(() => {
      toastEl.classList.remove('show');
    }, 2200);
  }

  function isHoverDisabledForCurrentHost(s) {
    const cfg = s || settings;
    if (!cfg || !cfg.hoverDisabledHosts) return false;
    const host = getHostname(location.href);
    return Boolean(host && cfg.hoverDisabledHosts[host]);
  }

  function isHoverEnabledHere() {
    return Boolean(settings && settings.showHoverDownload) && !hoverMutedForPage && !isHoverDisabledForCurrentHost(settings);
  }

  function renderCapsuleState() {
    if (!capsuleEl) return;
    if (!settings || !settings.showFloatCapsule || hiddenManually) {
      capsuleEl.style.display = 'none';
      return;
    }
    capsuleEl.style.display = 'inline-flex';
    const isLight = settings.theme === 'light';
    const isUnlocked = Boolean(unlockRule && unlockRule.enabled);
    capsuleEl.classList.toggle('light', isLight);
    capsuleEl.classList.toggle('docked', capsuleDocked);
    capsuleEl.classList.toggle('has-unlock', isUnlocked);
    capsuleEl.setAttribute('aria-expanded', String(!capsuleDocked));
    if (hoverBarEl) hoverBarEl.classList.toggle('light', isLight);
    if (toastEl) toastEl.classList.toggle('light', isLight);

    const mediaCount = (stats.videos || 0) + (stats.streams || 0);
    countLabelEl.innerHTML = `<span class="num">${mediaCount}</span> 视 · <span class="num">${stats.images || 0}</span> 图`;

    if (capsuleDocked) {
      capsuleEl.style.right = '';
      capsuleEl.title = `轻羽嗅探 · ${mediaCount} 视 · ${stats.images || 0} 图（点击展开，可上下拖动）`;
    } else {
      capsuleEl.title = '';
    }

    lockBtnEl.classList.toggle('unlocked', isUnlocked);
    lockBtnEl.title = isUnlocked
      ? '已解锁右键/框选/复制（点击关闭）'
      : '点击一键解锁当前网页右键/框选/复制';

    if (hoverToggleBtnEl) {
      const siteBlocked = isHoverDisabledForCurrentHost(settings);
      const hoverOn = isHoverEnabledHere();
      hoverToggleBtnEl.classList.toggle('active-blue', hoverOn);
      hoverToggleBtnEl.title = siteBlocked
        ? '本网站已屏蔽悬停下载条（点击恢复开启）'
        : hoverOn
        ? '图片/视频悬停快捷下载条：已开启（点击关闭）'
        : '图片/视频悬停快捷下载条：已关闭（点击开启）';
    }

    if (dockBtnEl) {
      dockBtnEl.title = capsuleDocked ? '展开悬浮胶囊' : '收起为右侧半露小黑球';
    }
  }

  function buildMediaPayload(url, info, mediaEl) {
    const isVideo = mediaEl && mediaEl.tagName === 'VIDEO';
    const width = mediaEl
      ? (isVideo ? mediaEl.videoWidth : mediaEl.naturalWidth) || Math.round(mediaEl.getBoundingClientRect().width) || 0
      : 0;
    const height = mediaEl
      ? (isVideo ? mediaEl.videoHeight : mediaEl.naturalHeight) || Math.round(mediaEl.getBoundingClientRect().height) || 0
      : 0;
    const det = info || detectMedia({ url, domHint: isVideo ? 'video' : 'img' }) || { ext: 'bin', format: 'MEDIA' };
    return {
      item: {
        url,
        ...det,
        width,
        height,
        alt: mediaEl ? (mediaEl.alt || mediaEl.title || '').trim().slice(0, 60) : ''
      },
      tabMeta: {
        url: location.href,
        title: document.title || ''
      }
    };
  }

  async function copyImageUrlToClipboard(url) {
    try {
      if (typeof ClipboardItem === 'undefined' || !navigator.clipboard || !navigator.clipboard.write) {
        throw new Error('当前浏览器环境不支持直接复制图片');
      }
      showToast('正在复制图片到剪贴板...');
      const resp = await chrome.runtime.sendMessage({
        type: 'FETCH_AS_DATA_URL',
        url,
        referer: location.href
      });
      if (!resp || !resp.ok || !resp.dataUrl) {
        throw new Error((resp && resp.error) || '拉取图片失败');
      }
      const img = new Image();
      img.crossOrigin = 'anonymous';
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error('图片解码失败，请直接下载原件'));
        img.src = resp.dataUrl;
      });
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width || 1;
      canvas.height = img.naturalHeight || img.height || 1;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const pngBlob = await new Promise((resolve, reject) => {
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('生成 PNG 失败'))), 'image/png');
      });
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
      showToast('已复制图片到剪贴板（可直接 Ctrl+V 粘贴）');
    } catch (err) {
      showToast(`复制失败: ${(err && err.message) || '请直接下载'}`);
    }
  }

  async function convertImageUrlToPngAndDownload(url, info, mediaEl) {
    try {
      showToast('正在转存 PNG...');
      const resp = await chrome.runtime.sendMessage({
        type: 'FETCH_AS_DATA_URL',
        url,
        referer: location.href
      });
      if (!resp || !resp.ok || !resp.dataUrl) {
        throw new Error(resp && resp.error ? resp.error : '拉取图片失败');
      }
      const img = new Image();
      img.crossOrigin = 'anonymous';
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error('当前格式浏览器无法直接解码'));
        img.src = resp.dataUrl;
      });
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width || 1;
      canvas.height = img.naturalHeight || img.height || 1;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const pngUrl = canvas.toDataURL('image/png');
      const { item, tabMeta } = buildMediaPayload(url, info, mediaEl);
      const filename = deriveFilename(url, { ...item, ext: 'png', format: 'PNG' }, 'lumina');
      const dl = await chrome.runtime.sendMessage({
        type: 'DOWNLOAD_MEDIA',
        url: pngUrl,
        filename,
        referer: location.href,
        item: { ...item, ext: 'png', format: 'PNG', width: canvas.width, height: canvas.height },
        tabMeta
      });
      if (dl && dl.ok) showToast('已转为 PNG 保存');
      else throw new Error((dl && dl.error) || '保存失败');
    } catch (err) {
      showToast(`转存失败: ${err.message || '未知错误'}`);
    }
  }

  async function downloadDirect(url, info, mediaEl, isBlobVideo = false) {
    const isVideo = Boolean(mediaEl && mediaEl.tagName === 'VIDEO');
    if (isVideo && (isBlobVideo || !url || String(url).startsWith('blob:'))) {
      const width = mediaEl.videoWidth || Math.round(mediaEl.getBoundingClientRect().width) || 0;
      const height = mediaEl.videoHeight || Math.round(mediaEl.getBoundingClientRect().height) || 0;
      const duration = Number.isFinite(mediaEl.duration) && mediaEl.duration > 0 ? Math.round(mediaEl.duration) : 0;
      showToast('正在匹配当前视频流...');
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'RESOLVE_HOVER_VIDEO_DOWNLOAD',
          width,
          height,
          duration,
          referer: location.href,
          pageTitle: document.title || ''
        });
        if (res && res.ok && res.mode === 'direct') {
          showToast(
            res.totalCandidates > 1
              ? `已开始下载视频（若本页有多个视频，可在右侧栏预览核对）`
              : `已开始下载 ${res.filename || '视频'}`
          );
          return;
        }
        if (res && res.ok && res.mode === 'm3u8') {
          showToast('检测到 M3U8 流媒体，已打开侧边栏合并下载');
          chrome.runtime.sendMessage({ type: 'OPEN_SIDEPANEL' }).catch(() => {});
          return;
        }
        showToast((res && res.error) || '已打开侧边栏查看本页捕获的视频');
        chrome.runtime.sendMessage({ type: 'OPEN_SIDEPANEL' }).catch(() => {});
      } catch {
        showToast('请打开轻羽嗅探侧边栏查看并下载该流媒体视频');
      }
      return;
    }

    const { item, tabMeta } = buildMediaPayload(url, info, mediaEl);
    const filename = deriveFilename(url, item, 'lumina');
    showToast('正在提取原件...');
    const dl = await chrome.runtime.sendMessage({
      type: 'DOWNLOAD_MEDIA',
      url,
      filename,
      referer: location.href,
      item,
      tabMeta
    });
    if (dl && dl.ok) showToast('已开始下载');
    else showToast(`下载失败: ${(dl && dl.error) || '受限链接'}`);
  }

  // -------------------- QR / CAPTCHA Auto-Suppression --------------------

  function collectElementTokens(el) {
    if (!el || !(el instanceof Element)) return '';
    const parts = [];
    if (el.id) parts.push(el.id);
    if (typeof el.className === 'string' && el.className) parts.push(el.className);
    const attrs = ['aria-label', 'title', 'name', 'data-testid', 'data-type', 'data-role'];
    for (const a of attrs) {
      const v = el.getAttribute(a);
      if (v) parts.push(v);
    }
    return parts.join(' ');
  }

  function collectQrContext(imgEl, rect) {
    const ancestorTokens = [];
    let nearbyText = '';
    let node = imgEl.parentElement;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;

    for (let depth = 0; depth < 3 && node && node !== document.body && node !== document.documentElement; depth++) {
      const pRect = node.getBoundingClientRect();
      // Stop climbing once container is clearly a full-page layout wrapper
      if (pRect.width > vw * 0.75 && pRect.height > vh * 0.75) break;

      const t = collectElementTokens(node);
      if (t) ancestorTokens.push(t);

      if (
        !nearbyText &&
        pRect.width <= rect.width * 2.8 + 200 &&
        pRect.height <= rect.height * 2.8 + 240
      ) {
        const txt = (node.textContent || '').replace(/\s+/g, ' ').trim();
        if (txt.length >= 2 && txt.length <= 240) {
          nearbyText = txt;
        }
      }
      node = node.parentElement;
    }

    return {
      ancestorTokens: ancestorTokens.join(' '),
      nearbyText
    };
  }

  function probeImageQrPixels(imgEl) {
    try {
      if (!imgEl.complete || !imgEl.naturalWidth || !imgEl.naturalHeight) return false;
      if (imgEl.naturalWidth < 48 || imgEl.naturalHeight < 48) return false;
      if (!isRatioNearSquare(imgEl.naturalWidth, imgEl.naturalHeight, 0.8, 1.25)) return false;

      if (!qrProbeCanvas) {
        qrProbeCanvas = document.createElement('canvas');
        qrProbeCtx = qrProbeCanvas.getContext('2d', { willReadFrequently: true });
      }
      if (!qrProbeCtx) return false;

      const sampleSize = 140;
      qrProbeCanvas.width = sampleSize;
      qrProbeCanvas.height = sampleSize;
      qrProbeCtx.imageSmoothingEnabled = false;
      qrProbeCtx.clearRect(0, 0, sampleSize, sampleSize);
      qrProbeCtx.drawImage(imgEl, 0, 0, sampleSize, sampleSize);

      const imageData = qrProbeCtx.getImageData(0, 0, sampleSize, sampleSize);
      const res = detectQrPatternFromImageData(imageData.data, sampleSize, sampleSize);
      return Boolean(res && res.isQr);
    } catch {
      // Cross-origin image taints canvas — fall back cleanly to metadata + outside placement
      return false;
    }
  }

  function shouldSuppressHoverForMedia(mediaEl, rect) {
    if (!mediaEl || mediaEl.tagName !== 'IMG') return false;

    const src = mediaEl.currentSrc || mediaEl.src || '';
    const cacheKey = `${src}|${mediaEl.naturalWidth || 0}x${mediaEl.naturalHeight || 0}|${Math.round(rect.width)}x${Math.round(rect.height)}`;
    const cached = qrCheckCache.get(mediaEl);
    if (cached && cached.key === cacheKey) {
      return cached.suppress;
    }

    const { ancestorTokens, nearbyText } = collectQrContext(mediaEl, rect);
    const metaMatch = matchQrOrCaptchaMetadata({
      src,
      alt: mediaEl.alt || '',
      title: mediaEl.title || '',
      ariaLabel: mediaEl.getAttribute('aria-label') || '',
      id: mediaEl.id || '',
      className: typeof mediaEl.className === 'string' ? mediaEl.className : '',
      ancestorTokens,
      nearbyText,
      width: rect.width,
      height: rect.height
    });

    let suppress = metaMatch.matched;
    if (!suppress) {
      const maxDim = Math.max(rect.width, rect.height);
      if (maxDim <= 520 && isRatioNearSquare(rect.width, rect.height, 0.8, 1.25)) {
        suppress = probeImageQrPixels(mediaEl);
      }
    }

    qrCheckCache.set(mediaEl, { key: cacheKey, suppress });
    return suppress;
  }

  // -------------------- Smart Zero-Occlusion Hover Positioning --------------------

  function classifyObstacle(el, mediaEl, outside) {
    if (!el || el === mediaEl || el === document.body || el === document.documentElement) return 0;
    if (el.id === 'lumina-float-host' || el.id === 'lumina-editor-host') return 0;
    // Ancestor wrappers (e.g., dark card container around an image) are background surfaces, not obstacles
    if (el.contains(mediaEl)) return 0;

    const style = window.getComputedStyle(el);
    if (style.pointerEvents === 'none' || style.visibility === 'hidden' || style.display === 'none') {
      return 0;
    }
    const opacity = parseFloat(style.opacity || '1');
    if (opacity < 0.05) return 0;

    const tag = (el.tagName || '').toUpperCase();
    if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
      return 26;
    }
    const role = (el.getAttribute && el.getAttribute('role')) || '';
    if (/button|link|menuitem|tab|switch|checkbox|textbox|combobox/i.test(role)) {
      return 24;
    }
    if (tag === 'A' || style.cursor === 'pointer') {
      const eRect = el.getBoundingClientRect();
      const mRect = mediaEl.getBoundingClientRect();
      // Ignore full-card wrapper links when testing outside; avoid real clickable buttons/links
      if (outside || (eRect.width < mRect.width * 0.78 && eRect.height < mRect.height * 0.68)) {
        return 22;
      }
    }
    if (tag === 'SVG' || tag === 'PATH') {
      return 20;
    }

    const mRect = mediaEl.getBoundingClientRect();
    const eRect = el.getBoundingClientRect();
    const textLen = (el.textContent || '').trim().length;

    if (outside) {
      // Avoid overlapping visible headings/labels right above or below the image when another side is blank
      if (textLen > 0 && eRect.height > 0 && eRect.height <= 80) {
        return 11;
      }
      return 0;
    }

    const isOverlayChip =
      eRect.width > 0 &&
      eRect.height > 0 &&
      eRect.width < mRect.width * 0.72 &&
      eRect.height < mRect.height * 0.6;

    if (isOverlayChip && textLen > 0) return 20;
    if (
      isOverlayChip &&
      style.backgroundColor &&
      style.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
      style.backgroundColor !== 'transparent'
    ) {
      return 20;
    }
    return 0;
  }

  function evaluateDomObstacles(left, top, width, height, mediaEl, slot) {
    let score = 0;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const outside = isOutsideSlot(slot);

    const pts = [
      [left + 6, top + 6],
      [left + width - 6, top + 6],
      [left + 6, top + height - 6],
      [left + width - 6, top + height - 6],
      [left + width * 0.5, top + height * 0.5]
    ];

    for (const [px, py] of pts) {
      if (px < 0 || py < 0 || px >= vw || py >= vh) {
        score += 12;
        continue;
      }
      let stack = [];
      try {
        stack = document.elementsFromPoint(px, py) || [];
      } catch {
        stack = [];
      }
      for (const node of stack) {
        if (node === mediaEl) break; // Reached the media itself; elements beneath don't matter
        const penalty = classifyObstacle(node, mediaEl, outside);
        if (penalty > 0) {
          score += penalty;
          break;
        }
      }
    }
    return score;
  }

  function measureHoverBarSize(isVideo) {
    const fallbackW = isVideo ? 118 : 178;
    const fallbackH = 30;
    if (!hoverBarEl) return { width: fallbackW, height: fallbackH };

    const wasVisible = hoverBarEl.classList.contains('visible');
    if (!wasVisible) {
      hoverBarEl.style.visibility = 'hidden';
      hoverBarEl.classList.add('visible');
    }
    const rect = hoverBarEl.getBoundingClientRect();
    const width = Math.ceil(rect.width) || fallbackW;
    const height = Math.ceil(rect.height) || fallbackH;
    if (!wasVisible) {
      hoverBarEl.classList.remove('visible');
      hoverBarEl.style.visibility = '';
    }
    return { width, height };
  }

  function positionHoverBar(el, forcedSlotIdx = null) {
    if (!hoverBarEl || !el || hoverMutedForPage) return;
    const rect = el.getBoundingClientRect();
    if (!isHoverEligibleRect(rect)) return;

    const isVideo = el.tagName === 'VIDEO' || activeHoverKind === 'video';
    const pngBtn = hoverBarEl.querySelector('.dl-png');
    const copyImgBtn = hoverBarEl.querySelector('.dl-copy-img');
    const origBtn = hoverBarEl.querySelector('.dl-orig');
    if (pngBtn) pngBtn.style.display = isVideo ? 'none' : 'inline-block';
    if (copyImgBtn) copyImgBtn.style.display = isVideo ? 'none' : 'inline-block';
    if (origBtn) {
      origBtn.textContent = isVideo ? '下载视频' : '下载';
    }

    const { width: barW, height: barH } = measureHoverBarSize(isVideo);
    const chosen = chooseBestHoverSlot({
      rect,
      barW,
      barH,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      isVideo,
      pointer: lastPointer.x > -9000 ? lastPointer : null,
      forcedSlotIdx,
      evaluateObstaclePenalty: (l, t, w, h, slot) => evaluateDomObstacles(l, t, w, h, el, slot)
    });

    currentSlotIndex = chosen.slotIndex;
    hoverBarEl.dataset.placement = chosen.placement;
    hoverBarEl.style.left = `${chosen.left}px`;
    hoverBarEl.style.top = `${chosen.top}px`;
    hoverBarEl.classList.add('visible');
  }

  function mountWidget() {
    if (hostEl || !document.body) return;
    hostEl = document.createElement('div');
    hostEl.id = 'lumina-float-host';
    hostEl.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;';
    shadow = hostEl.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = `
      * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei UI", sans-serif; }
      .capsule {
        position: fixed;
        right: 16px;
        bottom: 20px;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 4px 6px 4px 10px;
        border-radius: 999px;
        background: rgba(18, 18, 24, 0.78);
        border: 1px solid rgba(255, 255, 255, 0.16);
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.42), inset 0 1px 0 rgba(255, 255, 255, 0.22);
        backdrop-filter: blur(18px) saturate(180%);
        -webkit-backdrop-filter: blur(18px) saturate(180%);
        color: #f5f5f7;
        font-size: 12px;
        pointer-events: auto;
        user-select: none;
        cursor: grab;
        transition: transform 0.24s cubic-bezier(0.32, 0.72, 0, 1), opacity 0.2s ease, box-shadow 0.2s ease, right 0.24s cubic-bezier(0.32, 0.72, 0, 1);
        opacity: 0.9;
      }
      .capsule:hover { opacity: 1; transform: translateY(-1px); box-shadow: 0 16px 38px rgba(0, 0, 0, 0.52), inset 0 1px 0 rgba(255, 255, 255, 0.28); }
      .capsule.dragging { cursor: grabbing; transition: none; opacity: 1; }
      /* Default docked mode: compact black sphere half-hidden on the far right edge; click to expand */
      .capsule.docked {
        right: -17px !important;
        width: 34px;
        height: 34px;
        padding: 0;
        gap: 0;
        justify-content: flex-start;
        border-radius: 50%;
        background: rgba(14, 14, 18, 0.88);
        border: 1px solid rgba(255, 255, 255, 0.22);
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.2);
        opacity: 0.8;
        cursor: pointer;
        overflow: hidden;
      }
      .capsule.docked.light {
        background: rgba(18, 18, 24, 0.86);
        border-color: rgba(255, 255, 255, 0.34);
        box-shadow: 0 6px 18px rgba(15, 15, 35, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.24);
      }
      .capsule.docked:hover {
        right: -15px !important;
        opacity: 0.96;
        transform: none;
        box-shadow: 0 8px 22px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.28);
      }
      .capsule.docked.dragging {
        right: -17px !important;
        cursor: grabbing;
        opacity: 1;
      }
      .capsule.docked > :not(.brand-dot) {
        display: none !important;
      }
      .capsule.docked .brand-dot {
        width: 6px;
        height: 6px;
        margin-left: 5px;
        opacity: 0.9;
        cursor: pointer;
      }
      .capsule.docked.has-unlock .brand-dot {
        background: linear-gradient(135deg, #34d399, #30d158);
        box-shadow: 0 0 8px rgba(48, 209, 88, 0.8);
      }
      .capsule.light {
        background: rgba(255, 255, 255, 0.86);
        border-color: rgba(15, 15, 25, 0.12);
        color: #111114;
        box-shadow: 0 10px 28px rgba(15, 15, 35, 0.14), inset 0 1px 0 rgba(255, 255, 255, 0.95);
      }
      .brand-dot {
        width: 8px; height: 8px; border-radius: 50%;
        background: linear-gradient(135deg, #0a84ff, #5e5ce6);
        box-shadow: 0 0 10px rgba(10, 132, 255, 0.7);
        flex-shrink: 0;
        cursor: pointer;
      }
      .counts {
        cursor: pointer;
        padding: 2px 4px;
        border-radius: 8px;
        color: inherit;
        white-space: nowrap;
        font-weight: 500;
        letter-spacing: 0.1px;
      }
      .counts:hover { background: rgba(255, 255, 255, 0.1); }
      .capsule.light .counts:hover { background: rgba(15, 15, 25, 0.06); }
      .counts .num { font-variant-numeric: tabular-nums; font-weight: 600; color: #409cff; }
      .capsule.light .counts .num { color: #0071e3; }
      .icon-btn {
        appearance: none;
        border: 0;
        width: 24px;
        height: 24px;
        border-radius: 999px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        background: rgba(255, 255, 255, 0.09);
        color: rgba(245, 245, 247, 0.85);
        transition: background 0.16s ease, color 0.16s ease, transform 0.16s ease;
        padding: 0;
      }
      .capsule.light .icon-btn {
        background: rgba(15, 15, 25, 0.06);
        color: rgba(17, 17, 20, 0.72);
      }
      .icon-btn:hover { background: rgba(255, 255, 255, 0.18); color: #fff; transform: scale(1.06); }
      .capsule.light .icon-btn:hover { background: rgba(15, 15, 25, 0.12); color: #000; }
      .icon-btn.unlocked {
        background: rgba(48, 209, 88, 0.22);
        color: #30d158;
        box-shadow: inset 0 0 0 1px rgba(48, 209, 88, 0.45);
      }
      .capsule.light .icon-btn.unlocked {
        background: rgba(40, 205, 65, 0.16);
        color: #189643;
      }
      .icon-btn.active-blue {
        background: rgba(10, 132, 255, 0.24);
        color: #5ac8fa;
        box-shadow: inset 0 0 0 1px rgba(10, 132, 255, 0.48);
      }
      .capsule.light .icon-btn.active-blue {
        background: rgba(0, 113, 227, 0.14);
        color: #0071e3;
      }
      .mini-icon-btn { width: 20px; height: 20px; background: transparent; opacity: 0.6; font-size: 11px; }
      .mini-icon-btn:hover { opacity: 1; }
      .close-btn:hover { opacity: 1; background: rgba(255, 69, 58, 0.2); color: #ff453a; }

      .hover-bar {
        position: fixed;
        display: none;
        align-items: center;
        gap: 3px;
        padding: 3px 4px;
        border-radius: 9px;
        background: rgba(16, 16, 22, 0.84);
        border: 1px solid rgba(255, 255, 255, 0.18);
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.36);
        backdrop-filter: blur(14px) saturate(170%);
        -webkit-backdrop-filter: blur(14px) saturate(170%);
        pointer-events: auto;
        z-index: 2;
        animation: hoverFadeIn 0.14s ease-out;
      }
      /* Transparent pointer bridge so moving from media to outside bar never drops hover */
      .hover-bar[data-placement="outside-top"]::after,
      .hover-bar[data-placement="outside-bottom"]::after {
        content: "";
        position: absolute;
        left: -4px;
        right: -4px;
        height: 10px;
        background: transparent;
      }
      .hover-bar[data-placement="outside-top"]::after {
        top: 100%;
      }
      .hover-bar[data-placement="outside-bottom"]::after {
        bottom: 100%;
      }
      @keyframes hoverFadeIn {
        from { opacity: 0; transform: scale(0.95); }
        to { opacity: 1; transform: scale(1); }
      }
      .hover-bar.visible { display: inline-flex; }
      .hover-bar.light {
        background: rgba(255, 255, 255, 0.92);
        border-color: rgba(15, 15, 25, 0.14);
        box-shadow: 0 6px 18px rgba(15, 15, 35, 0.16);
      }
      .hover-btn {
        appearance: none;
        border: 0;
        border-radius: 6px;
        padding: 3px 7px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        color: #f5f5f7;
        background: rgba(255, 255, 255, 0.12);
        transition: background 0.15s ease, opacity 0.15s ease;
        white-space: nowrap;
        line-height: 1.3;
      }
      .hover-btn.primary {
        background: linear-gradient(135deg, #0a84ff, #5e5ce6);
        color: #fff;
      }
      .hover-btn.subtle {
        padding: 3px 5px;
        background: transparent;
        opacity: 0.65;
        font-size: 11px;
      }
      .hover-btn.subtle:hover { opacity: 1; background: rgba(255, 255, 255, 0.14); }
      .hover-bar.light .hover-btn:not(.primary) {
        background: rgba(15, 15, 25, 0.08);
        color: #111114;
      }
      .hover-bar.light .hover-btn.subtle {
        background: transparent;
      }
      .hover-btn:hover { filter: brightness(1.12); }

      .toast {
        position: fixed;
        right: 20px;
        bottom: 66px;
        max-width: min(340px, calc(100vw - 32px));
        padding: 7px 13px;
        border-radius: 10px;
        background: rgba(18, 18, 24, 0.92);
        border: 1px solid rgba(255, 255, 255, 0.16);
        color: #f5f5f7;
        font-size: 12px;
        font-weight: 500;
        line-height: 1.45;
        white-space: normal;
        word-break: break-word;
        box-shadow: 0 12px 30px rgba(0, 0, 0, 0.45);
        backdrop-filter: blur(14px);
        opacity: 0;
        transform: translateY(6px);
        transition: opacity 0.2s ease, transform 0.2s ease;
        pointer-events: none;
      }
      .toast.light {
        background: rgba(255, 255, 255, 0.96);
        color: #111114;
        border-color: rgba(15, 15, 25, 0.12);
      }
      .toast.show { opacity: 1; transform: translateY(0); }
    `;

    capsuleEl = document.createElement('div');
    capsuleEl.className = capsuleDocked ? 'capsule docked' : 'capsule';
    capsuleEl.innerHTML = `
      <span class="brand-dot" title="点击收起为右侧小黑球"></span>
      <span class="counts" title="点击打开轻羽嗅探常驻侧边栏">0 视 · 0 图</span>
      <button class="icon-btn hover-toggle-btn" type="button" title="开关图片/视频悬停快捷下载条">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
          <polyline points="7 10 12 15 17 10"></polyline>
          <line x1="12" y1="15" x2="12" y2="3"></line>
        </svg>
      </button>
      <button class="icon-btn lock-btn" type="button" title="一键解锁当前网页">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
          <path d="M7 11V7a5 5 0 0 1 9.9-1"></path>
        </svg>
      </button>
      <button class="icon-btn mini-icon-btn dock-btn" type="button" title="收起为右侧半露小黑球">›</button>
      <button class="icon-btn mini-icon-btn close-btn" type="button" title="本次浏览隐藏悬浮球">✕</button>
    `;

    hoverBarEl = document.createElement('div');
    hoverBarEl.className = 'hover-bar';
    hoverBarEl.innerHTML = `
      <button class="hover-btn primary dl-orig" type="button">下载</button>
      <button class="hover-btn dl-copy-img" type="button" title="直接复制图片到系统剪贴板（免保存）">复制</button>
      <button class="hover-btn dl-png" type="button">转PNG</button>
      <button class="hover-btn subtle dl-move" type="button" title="切换外侧/角落位置，避免挡住内容">⇄</button>
      <button class="hover-btn subtle dl-mute-site" type="button" title="在本网站永久关闭悬停下载条">⊘</button>
      <button class="hover-btn subtle dl-hide" type="button" title="仅本次浏览隐藏本页悬停下载条">✕</button>
    `;

    toastEl = document.createElement('div');
    toastEl.className = 'toast';

    shadow.append(style, capsuleEl, hoverBarEl, toastEl);
    document.body.appendChild(hostEl);

    const brandDotEl = capsuleEl.querySelector('.brand-dot');
    countLabelEl = capsuleEl.querySelector('.counts');
    hoverToggleBtnEl = capsuleEl.querySelector('.hover-toggle-btn');
    lockBtnEl = capsuleEl.querySelector('.lock-btn');
    dockBtnEl = capsuleEl.querySelector('.dock-btn');
    const closeBtn = capsuleEl.querySelector('.close-btn');

    function expandCapsule() {
      if (!capsuleDocked) return;
      capsuleDocked = false;
      capsuleEl.style.right = '16px';
      renderCapsuleState();
    }

    function collapseCapsule() {
      if (capsuleDocked) return;
      capsuleDocked = true;
      capsuleEl.style.right = '';
      renderCapsuleState();
    }

    // Dragging & click-to-expand support for docked half-ball / expanded capsule
    let dragging = false;
    let dragStartedDocked = true;
    let moved = false;
    let suppressNextClick = false;
    let startX = 0;
    let startY = 0;
    let startRight = 16;
    let startBottom = 20;

    capsuleEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (!capsuleDocked && e.target.closest('button')) return;
      dragging = true;
      dragStartedDocked = capsuleDocked;
      moved = false;
      startX = e.clientX;
      startY = e.clientY;
      const rect = capsuleEl.getBoundingClientRect();
      startRight = Math.max(8, window.innerWidth - rect.right);
      startBottom = Math.max(12, window.innerHeight - rect.bottom);
      capsuleEl.classList.add('dragging');
      try { capsuleEl.setPointerCapture(e.pointerId); } catch {}
    });

    capsuleEl.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) moved = true;
      if (!moved) return;

      const nextBottom = Math.max(12, Math.min(window.innerHeight - 48, startBottom - dy));
      capsuleEl.style.bottom = `${nextBottom}px`;

      // While docked as half-ball, keep pinned to far right edge and only allow vertical drag
      if (!dragStartedDocked) {
        const capW = Math.max(160, Math.ceil(capsuleEl.getBoundingClientRect().width) + 8);
        const maxRight = Math.max(16, window.innerWidth - capW);
        const nextRight = Math.max(8, Math.min(maxRight, startRight - dx));
        capsuleEl.style.right = `${nextRight}px`;
      }
    });

    function finishCapsuleDrag(e, cancelled) {
      if (!dragging) return;
      dragging = false;
      capsuleEl.classList.remove('dragging');
      try { capsuleEl.releasePointerCapture(e.pointerId); } catch {}

      if (!cancelled && dragStartedDocked && !moved) {
        suppressNextClick = true;
        expandCapsule();
        setTimeout(() => {
          suppressNextClick = false;
        }, 0);
      }
    }

    capsuleEl.addEventListener('pointerup', (e) => finishCapsuleDrag(e, false));
    capsuleEl.addEventListener('pointercancel', (e) => finishCapsuleDrag(e, true));

    if (brandDotEl) {
      brandDotEl.addEventListener('click', () => {
        if (moved || suppressNextClick) return;
        if (!capsuleDocked) collapseCapsule();
      });
    }

    countLabelEl.addEventListener('click', () => {
      if (moved || suppressNextClick) return;
      chrome.runtime.sendMessage({ type: 'OPEN_SIDEPANEL' }).catch(() => {});
    });

    if (hoverToggleBtnEl) {
      hoverToggleBtnEl.addEventListener('click', async () => {
        if (suppressNextClick) return;
        const siteBlocked = isHoverDisabledForCurrentHost(settings);
        const curOn = isHoverEnabledHere();
        const nextOn = siteBlocked ? true : !curOn;
        try {
          const resp = await chrome.runtime.sendMessage({
            type: 'TOGGLE_HOVER_DOWNLOAD',
            enabled: nextOn,
            clearHost: siteBlocked ? location.href : ''
          });
          if (resp && resp.ok && resp.settings) {
            settings = resp.settings;
            hoverMutedForPage = false;
            if (!isHoverEnabledHere()) hideHoverBarNow();
            renderCapsuleState();
            showToast(
              siteBlocked
                ? '已恢复本网站的图片/视频悬停快捷下载条'
                : settings.showHoverDownload
                ? '已开启图片/视频悬停快捷下载条'
                : '已关闭悬停快捷下载条'
            );
          }
        } catch {
          // Ignore
        }
      });
    }

    lockBtnEl.addEventListener('click', async () => {
      if (suppressNextClick) return;
      try {
        const resp = await chrome.runtime.sendMessage({ type: 'TOGGLE_CURRENT_TAB_UNLOCK' });
        if (resp && resp.ok && resp.rule) {
          unlockRule = resp.rule;
          renderCapsuleState();
          showToast(unlockRule.enabled ? '已解锁：右键 / 框选 / 复制' : '已恢复网站默认行为');
        }
      } catch {
        // Ignore
      }
    });

    dockBtnEl.addEventListener('click', () => {
      if (suppressNextClick) return;
      if (capsuleDocked) expandCapsule();
      else collapseCapsule();
    });

    closeBtn.addEventListener('click', () => {
      if (suppressNextClick) return;
      hiddenManually = true;
      renderCapsuleState();
    });

    window.addEventListener(
      'resize',
      () => {
        if (!capsuleEl || !capsuleEl.style.bottom) return;
        const curBottom = parseFloat(capsuleEl.style.bottom);
        if (Number.isFinite(curBottom)) {
          const clamped = Math.max(12, Math.min(window.innerHeight - 48, curBottom));
          capsuleEl.style.bottom = `${clamped}px`;
        }
      },
      { passive: true }
    );

    // Hover bar button actions
    hoverBarEl.addEventListener('mouseenter', () => {
      clearTimeout(hideHoverTimer);
      clearTimeout(showHoverTimer);
    });
    hoverBarEl.addEventListener('mouseleave', () => scheduleHideHoverBar());

    hoverBarEl.querySelector('.dl-orig').addEventListener('click', () => {
      if (activeHoverUrl || activeHoverIsBlob) {
        downloadDirect(activeHoverUrl, activeHoverInfo, activeHoverTarget, activeHoverIsBlob);
      }
    });
    hoverBarEl.querySelector('.dl-copy-img').addEventListener('click', () => {
      if (activeHoverUrl && !activeHoverIsBlob) {
        copyImageUrlToClipboard(activeHoverUrl);
      }
    });
    hoverBarEl.querySelector('.dl-png').addEventListener('click', () => {
      if (activeHoverUrl && !activeHoverIsBlob) {
        convertImageUrlToPngAndDownload(activeHoverUrl, activeHoverInfo, activeHoverTarget);
      }
    });
    hoverBarEl.querySelector('.dl-move').addEventListener('click', () => {
      if (activeHoverTarget) positionHoverBar(activeHoverTarget, currentSlotIndex + 1);
    });
    hoverBarEl.querySelector('.dl-mute-site').addEventListener('click', async () => {
      hideHoverBarNow();
      try {
        const resp = await chrome.runtime.sendMessage({
          type: 'SET_HOVER_HOST_DISABLED',
          host: location.href,
          disabled: true
        });
        if (resp && resp.ok && resp.settings) {
          settings = resp.settings;
          renderCapsuleState();
          showToast(`已记住在本站 (${getHostname(location.href)}) 禁用悬停条，点击悬浮球或侧栏可恢复`);
        }
      } catch {
        hoverMutedForPage = true;
        renderCapsuleState();
      }
    });
    hoverBarEl.querySelector('.dl-hide').addEventListener('click', () => {
      hoverMutedForPage = true;
      hideHoverBarNow();
      renderCapsuleState();
      showToast('已暂时隐藏本页悬停下载条（点击悬浮球或侧栏「悬停下载」可恢复）');
    });

    renderCapsuleState();
  }

  function hideHoverBarNow() {
    clearTimeout(showHoverTimer);
    clearTimeout(hideHoverTimer);
    showHoverTimer = null;
    hideHoverTimer = null;
    pendingHoverTarget = null;
    if (hoverBarEl) hoverBarEl.classList.remove('visible');
    activeHoverTarget = null;
  }

  function scheduleHideHoverBar() {
    clearTimeout(showHoverTimer);
    clearTimeout(hideHoverTimer);
    showHoverTimer = null;
    pendingHoverTarget = null;
    hideHoverTimer = setTimeout(() => {
      hideHoverTimer = null;
      if (hoverBarEl) hoverBarEl.classList.remove('visible');
      activeHoverTarget = null;
    }, HOVER_HIDE_DELAY_MS);
  }

  function isPointerInBox(x, y, rect, pad = 0) {
    return x >= rect.left - pad && x <= rect.right + pad && y >= rect.top - pad && y <= rect.bottom + pad;
  }

  function extractDomMediaUrl(el) {
    if (!el || !(el instanceof Element)) return null;
    const tag = (el.tagName || '').toUpperCase();

    if (tag === 'IMG') {
      const candidates = [el.currentSrc, el.src];
      if (el.srcset && typeof pickBestFromSrcset === 'function') {
        const best = pickBestFromSrcset(el.srcset, location.href);
        if (best) candidates.push(best);
      }
      for (const attr of LAZY_HOVER_IMG_ATTRS) {
        const v = el.getAttribute(attr);
        if (v) candidates.push(v);
      }
      for (const raw of candidates) {
        const resolved = resolveUrlForHover(raw, location.href);
        if (resolved && !resolved.startsWith('blob:')) {
          return { url: resolved, kind: 'image', isBlob: false };
        }
      }
      return null;
    }

    if (tag === 'VIDEO') {
      const directCandidates = [el.currentSrc, el.src];
      const sources = el.querySelectorAll('source');
      for (const s of sources) {
        directCandidates.push(s.src, s.getAttribute('src'), s.getAttribute('data-src'));
      }
      for (const raw of directCandidates) {
        const resolved = resolveUrlForHover(raw, location.href);
        if (resolved && /^https?:/i.test(resolved)) {
          return { url: resolved, kind: 'video', isBlob: false };
        }
      }
      const blobSrc = [el.currentSrc, el.src].find((u) => typeof u === 'string' && u.startsWith('blob:'));
      if (blobSrc || el.readyState >= 1 || el.videoWidth > 0 || el.poster) {
        return { url: blobSrc || '', kind: 'video', isBlob: true };
      }
      return null;
    }

    if (tag !== 'BODY' && tag !== 'HTML') {
      try {
        const bg = window.getComputedStyle(el).backgroundImage;
        const bgUrl = extractCssBgImageUrl(bg, location.href);
        if (bgUrl) {
          return { url: bgUrl, kind: 'bg-image', isBlob: false };
        }
      } catch {
        // Ignore computed style issues
      }
    }
    return null;
  }

  function inspectPointerStackForMedia(clientX, clientY, eventTarget) {
    let rawStack = [];
    try {
      rawStack = document.elementsFromPoint(clientX, clientY) || [];
    } catch {
      rawStack = [];
    }
    if (!rawStack.length && eventTarget instanceof Element) {
      rawStack = [eventTarget];
    }

    const entries = [];
    const seenEls = new Set();
    const maxScan = Math.min(rawStack.length, 20);

    for (let i = 0; i < maxScan; i++) {
      let node = rawStack[i];
      if (!node || !(node instanceof Element)) continue;
      if (node.id === 'lumina-float-host' || node.id === 'lumina-editor-host') {
        entries.push({ el: node, ignore: true });
        continue;
      }
      if (node.tagName === 'PICTURE') {
        const innerImg = node.querySelector('img');
        if (innerImg) node = innerImg;
      }
      if (seenEls.has(node)) continue;
      seenEls.add(node);

      const tag = (node.tagName || '').toUpperCase();
      let style = null;
      try {
        style = window.getComputedStyle(node);
      } catch {
        style = null;
      }
      if (style && (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') < 0.05)) {
        entries.push({ el: node, ignore: true });
        continue;
      }

      const rect = node.getBoundingClientRect();
      const role = (node.getAttribute('role') || '').toLowerCase();
      const isHardControl =
        tag === 'INPUT' ||
        tag === 'SELECT' ||
        tag === 'TEXTAREA' ||
        role === 'slider' ||
        role === 'textbox' ||
        role === 'combobox';
      const isClickableControl =
        isHardControl ||
        tag === 'BUTTON' ||
        tag === 'A' ||
        tag === 'SVG' ||
        tag === 'PATH' ||
        role === 'button' ||
        role === 'menuitem' ||
        role === 'tab' ||
        role === 'switch';

      if (tag === 'IMG' || tag === 'VIDEO') {
        const mediaRes = extractDomMediaUrl(node);
        if (mediaRes) {
          entries.push({
            el: node,
            rect,
            kind: mediaRes.kind,
            url: mediaRes.url,
            isBlob: mediaRes.isBlob,
            isHardControl: false,
            isClickableControl: false,
            isOpaqueBlocker: false
          });
          continue;
        }
      }

      // Check for CSS background-image cards (e.g. gallery tiles without <img>)
      let bgRes = null;
      if (tag !== 'BODY' && tag !== 'HTML' && isHoverEligibleRect(rect)) {
        bgRes = extractDomMediaUrl(node);
      }

      // Detect independent solid modal/header surfaces that visually hide media behind them
      const bgAlpha = style ? parseCssAlpha(style.backgroundColor) : 0;
      const isOpaqueBlocker =
        !bgRes &&
        tag !== 'BODY' &&
        tag !== 'HTML' &&
        bgAlpha >= 0.88 &&
        rect.width >= 60 &&
        rect.height >= 36 &&
        style &&
        (style.position === 'fixed' || style.position === 'sticky' || Number(style.zIndex || 0) >= 10);

      entries.push({
        el: node,
        rect,
        kind: bgRes ? bgRes.kind : 'overlay',
        url: bgRes ? bgRes.url : '',
        isBlob: false,
        isHardControl,
        isClickableControl,
        isOpaqueBlocker
      });
    }

    return pickMediaCandidateFromStack(entries, {
      width: window.innerWidth || 1440,
      height: window.innerHeight || 900
    });
  }

  function considerHoverAtPointer(clientX, clientY, eventTarget) {
    if (!isHoverEnabledHere()) return;
    if (eventTarget === hostEl) return;

    // Keep bar alive while pointer is over the hover bar itself or its transparent bridge
    if (activeHoverTarget && hoverBarEl && hoverBarEl.classList.contains('visible')) {
      const bRect = hoverBarEl.getBoundingClientRect();
      if (isPointerInBox(clientX, clientY, bRect, OUTSIDE_GAP + 6)) {
        clearTimeout(hideHoverTimer);
        hideHoverTimer = null;
        return;
      }
    }

    const candidate = inspectPointerStackForMedia(clientX, clientY, eventTarget);
    if (!candidate || !candidate.el) {
      pendingHoverTarget = null;
      clearTimeout(showHoverTimer);
      showHoverTimer = null;
      if (activeHoverTarget && hoverBarEl && hoverBarEl.classList.contains('visible')) {
        const mRect = activeHoverTarget.getBoundingClientRect();
        const bRect = hoverBarEl.getBoundingClientRect();
        if (
          !isPointerInBox(clientX, clientY, mRect, 2) &&
          !isPointerInBox(clientX, clientY, bRect, OUTSIDE_GAP + 6)
        ) {
          scheduleHideHoverBar();
        }
      }
      return;
    }

    const media = candidate.el;
    const rect = candidate.rect || media.getBoundingClientRect();
    if (!isHoverEligibleRect(rect)) return;

    // Auto-suppress hover bar on QR codes & CAPTCHAs so scanning/verification is never occluded
    if (candidate.kind === 'image' && shouldSuppressHoverForMedia(media, rect)) {
      if (activeHoverTarget === media) hideHoverBarNow();
      pendingHoverTarget = null;
      clearTimeout(showHoverTimer);
      showHoverTimer = null;
      return;
    }

    clearTimeout(hideHoverTimer);
    hideHoverTimer = null;

    if (activeHoverTarget === media && hoverBarEl && hoverBarEl.classList.contains('visible')) {
      return;
    }
    // Avoid resetting countdown while pointer continues moving across the same target or its overlay
    if (pendingHoverTarget === media && showHoverTimer) {
      return;
    }

    pendingHoverTarget = media;
    clearTimeout(showHoverTimer);
    showHoverTimer = setTimeout(() => {
      showHoverTimer = null;
      if (!isHoverEnabledHere()) return;
      if (!media.isConnected) return;
      const liveRect = media.getBoundingClientRect();
      if (!isHoverEligibleRect(liveRect)) return;
      if (!isPointerInBox(lastPointer.x, lastPointer.y, liveRect, 6)) return;
      if (candidate.kind === 'image' && shouldSuppressHoverForMedia(media, liveRect)) return;

      activeHoverTarget = media;
      activeHoverKind = candidate.kind;
      activeHoverIsBlob = Boolean(candidate.isBlob);
      activeHoverUrl = candidate.url || '';
      activeHoverInfo = activeHoverUrl
        ? detectMedia({ url: activeHoverUrl, domHint: candidate.kind === 'video' ? 'video' : 'img' })
        : { category: 'video', format: 'VIDEO', ext: 'mp4' };
      positionHoverBar(media, null);
    }, HOVER_SHOW_DELAY_MS);
  }

  function setupHoverWatcher() {
    document.addEventListener(
      'mousemove',
      (e) => {
        lastPointer = { x: e.clientX, y: e.clientY };

        if (activeHoverTarget && hoverBarEl && hoverBarEl.classList.contains('visible')) {
          if (!activeHoverTarget.isConnected) {
            hideHoverBarNow();
            return;
          }
          const mRect = activeHoverTarget.getBoundingClientRect();
          if (mRect.width < 1 || mRect.height < 1) {
            hideHoverBarNow();
            return;
          }
          const bRect = hoverBarEl.getBoundingClientRect();
          const inMedia = isPointerInBox(e.clientX, e.clientY, mRect, 2);
          const inBarOrBridge = isPointerInBox(e.clientX, e.clientY, bRect, OUTSIDE_GAP + 6);
          if (!inMedia && !inBarOrBridge) {
            scheduleHideHoverBar();
          } else {
            clearTimeout(hideHoverTimer);
            hideHoverTimer = null;
          }
        }

        // Throttled pointer-stack scan catches media sitting under large transparent overlays/player masks
        const now = Date.now();
        if (now - lastPointerScanTs >= POINTER_SCAN_THROTTLE_MS) {
          lastPointerScanTs = now;
          considerHoverAtPointer(e.clientX, e.clientY, e.target);
        }
      },
      { passive: true, capture: true }
    );

    document.addEventListener(
      'mouseover',
      (e) => {
        if (!isHoverEnabledHere()) return;
        if (typeof e.clientX === 'number' && typeof e.clientY === 'number') {
          lastPointer = { x: e.clientX, y: e.clientY };
          lastPointerScanTs = Date.now();
          considerHoverAtPointer(e.clientX, e.clientY, e.target);
        }
      },
      true
    );

    document.addEventListener(
      'mouseleave',
      () => {
        scheduleHideHoverBar();
      },
      false
    );

    document.addEventListener(
      'mousedown',
      (e) => {
        if (!hoverBarEl || !hoverBarEl.classList.contains('visible')) return;
        const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
        if (e.target === hostEl || path.includes(hostEl) || path.includes(hoverBarEl)) return;
        hideHoverBarNow();
      },
      true
    );

    document.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape' && hoverBarEl && hoverBarEl.classList.contains('visible')) {
          hideHoverBarNow();
        }
      },
      true
    );

    window.addEventListener('scroll', hideHoverBarNow, { passive: true });
    window.addEventListener('resize', hideHoverBarNow, { passive: true });
  }

  window.addEventListener('lumina:unlock-state', (e) => {
    if (e.detail) {
      unlockRule = e.detail;
      renderCapsuleState();
    }
  });

  function applyUpdatedSettings(nextSettings) {
    if (!nextSettings) return;
    const prevHoverOn = Boolean(settings && settings.showHoverDownload);
    settings = nextSettings;
    if (!isHoverEnabledHere()) {
      hideHoverBarNow();
    } else if (!prevHoverOn && settings.showHoverDownload) {
      // Re-enabling the switch clears per-page temporary dismissal immediately
      hoverMutedForPage = false;
    }
    renderCapsuleState();
  }

  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes || !changes[STORAGE_KEY]) return;
      const nextRaw = changes[STORAGE_KEY].newValue;
      if (nextRaw && typeof globalThis.LuminaStorage.mergeSettings === 'function') {
        applyUpdatedSettings(globalThis.LuminaStorage.mergeSettings(nextRaw));
      }
    });
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || !msg.type) return;
    if (msg.type === 'TAB_MEDIA_STATS' && msg.stats) {
      stats = msg.stats;
      renderCapsuleState();
    } else if (msg.type === 'APPLY_UNLOCK_RULE') {
      if (msg.rule) unlockRule = msg.rule;
      if (msg.settings) {
        applyUpdatedSettings(msg.settings);
      } else {
        renderCapsuleState();
      }
    }
  });

  async function init() {
    settings = await loadSettings();
    unlockRule = window.__LUMINA_GET_UNLOCK_RULE__
      ? window.__LUMINA_GET_UNLOCK_RULE__()
      : resolveEffectiveUnlockRule(settings, location.href);
    mountWidget();
    setupHoverWatcher();
  }

  init().catch(() => {});
})(typeof globalThis !== 'undefined' ? globalThis : self);
