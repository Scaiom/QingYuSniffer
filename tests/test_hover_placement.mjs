import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const hover = require(path.join(rootDir, 'src/content/float_widget.js'));

// ---------------------------------------------------------------------------
// Helper: synthesize realistic QR code RGBA bitmaps of arbitrary version/style
// ---------------------------------------------------------------------------
function makeSyntheticQrRgba({
  modules = 29,
  quiet = 2,
  size = 140,
  fg = [12, 12, 12, 255],
  bg = [250, 250, 250, 255],
  centerLogo = false,
  occludeTopLeft = false,
  seed = 1337
} = {}) {
  const totalMods = modules + quiet * 2;
  const grid = Array.from({ length: totalMods }, () => new Uint8Array(totalMods));

  function drawFinder(ox, oy) {
    for (let dy = 0; dy < 7; dy++) {
      for (let dx = 0; dx < 7; dx++) {
        const isBorder = dx === 0 || dx === 6 || dy === 0 || dy === 6;
        const isCenter = dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4;
        grid[oy + dy][ox + dx] = isBorder || isCenter ? 1 : 0;
      }
    }
  }

  // Deterministic pseudo-random QR data payload
  let s = seed;
  function randBit() {
    s = (s * 1664525 + 1013904223) >>> 0;
    return (s >>> 31) & 1;
  }

  for (let y = 0; y < modules; y++) {
    for (let x = 0; x < modules; x++) {
      grid[quiet + y][quiet + x] = randBit();
    }
  }

  // Clear finder + separator zones (8x8 at TL, TR, BL)
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      grid[quiet + y][quiet + x] = 0;
      grid[quiet + y][quiet + modules - 1 - x] = 0;
      grid[quiet + modules - 1 - y][quiet + x] = 0;
    }
  }

  drawFinder(quiet, quiet);
  drawFinder(quiet + modules - 7, quiet);
  drawFinder(quiet, quiet + modules - 7);

  // Timing patterns
  for (let i = 8; i < modules - 8; i++) {
    grid[quiet + 6][quiet + i] = i % 2 === 0 ? 1 : 0;
    grid[quiet + i][quiet + 6] = i % 2 === 0 ? 1 : 0;
  }

  const rgba = new Uint8ClampedArray(size * size * 4);
  for (let py = 0; py < size; py++) {
    const my = Math.min(totalMods - 1, Math.floor((py * totalMods) / size));
    for (let px = 0; px < size; px++) {
      const mx = Math.min(totalMods - 1, Math.floor((px * totalMods) / size));
      const idx = (py * size + px) * 4;

      // Optional center colored brand logo (like WeChat/Alipay avatar)
      if (
        centerLogo &&
        px >= size * 0.37 &&
        px <= size * 0.63 &&
        py >= size * 0.37 &&
        py <= size * 0.63
      ) {
        rgba[idx] = 42;
        rgba[idx + 1] = 175;
        rgba[idx + 2] = 92;
        rgba[idx + 3] = 255;
        continue;
      }

      // Optional top-left occlusion simulating a dark overlay pill covering TL finder
      if (occludeTopLeft && px <= size * 0.45 && py <= size * 0.25) {
        rgba[idx] = 28;
        rgba[idx + 1] = 30;
        rgba[idx + 2] = 38;
        rgba[idx + 3] = 255;
        continue;
      }

      const color = grid[my][mx] ? fg : bg;
      rgba[idx] = color[0];
      rgba[idx + 1] = color[1];
      rgba[idx + 2] = color[2];
      rgba[idx + 3] = color[3];
    }
  }
  return rgba;
}

function makeGradientPhotoRgba(w = 140, h = 140) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      rgba[idx] = Math.round((x / w) * 230 + 15);
      rgba[idx + 1] = Math.round((y / h) * 210 + 20);
      rgba[idx + 2] = Math.round(((x + y) / (w + h)) * 180 + 40);
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

function makeVerticalStripesRgba(w = 140, h = 140, stripe = 5) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dark = Math.floor(x / stripe) % 2 === 0;
      const v = dark ? 15 : 245;
      const idx = (y * w + x) * 4;
      rgba[idx] = v;
      rgba[idx + 1] = v;
      rgba[idx + 2] = v;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

function makeCheckerboardRgba(w = 140, h = 140, cell = 10) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dark = (Math.floor(x / cell) + Math.floor(y / cell)) % 2 === 0;
      const v = dark ? 10 : 250;
      const idx = (y * w + x) * 4;
      rgba[idx] = v;
      rgba[idx + 1] = v;
      rgba[idx + 2] = v;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

function makeSimpleCardIconRgba(w = 140, h = 140) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const border = x < 8 || x >= w - 8 || y < 8 || y >= h - 8;
      const v = border ? 20 : 240;
      rgba[idx] = v;
      rgba[idx + 1] = v;
      rgba[idx + 2] = v;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

function boxesOverlap(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

// ============================================================================
// 1. Pixel-level QR Finder Pattern Detection Tests
// ============================================================================
console.log('=== 1. Testing pixel-level QR code finder detection ===');

{
  // 1a. Standard 29x29 QR with quiet zone
  const stdQr = hover.detectQrPatternFromImageData(makeSyntheticQrRgba({ modules: 29, quiet: 2 }), 140, 140);
  assert.equal(stdQr.isQr, true, 'Standard 29x29 QR code must be detected');
  assert.equal(stdQr.corners.length, 3, 'Standard QR should confirm all 3 finder corners');

  // 1b. Zero quiet zone (edge-to-edge QR like screenshot)
  const tightQr = hover.detectQrPatternFromImageData(makeSyntheticQrRgba({ modules: 29, quiet: 0 }), 140, 140);
  assert.equal(tightQr.isQr, true, 'Tight edge-to-edge QR code without quiet zone must be detected');

  // 1c. High-density Version 8 (49x49) QR
  const denseQr = hover.detectQrPatternFromImageData(makeSyntheticQrRgba({ modules: 49, quiet: 2 }), 140, 140);
  assert.equal(denseQr.isQr, true, 'High-density 49x49 QR code must be detected');

  // 1d. QR with centered colorful avatar/logo
  const logoQr = hover.detectQrPatternFromImageData(
    makeSyntheticQrRgba({ modules: 33, quiet: 2, centerLogo: true }),
    140,
    140
  );
  assert.equal(logoQr.isQr, true, 'QR code with center colored brand logo must be detected');

  // 1e. Inverted dark-mode QR (white modules on dark slate background)
  const invertedQr = hover.detectQrPatternFromImageData(
    makeSyntheticQrRgba({
      modules: 29,
      quiet: 2,
      fg: [242, 245, 250, 255],
      bg: [22, 24, 30, 255]
    }),
    140,
    140
  );
  assert.equal(invertedQr.isQr, true, 'Inverted light-on-dark QR code must be detected');

  // 1f. Transparent background PNG QR (alpha=0 background, black foreground)
  const transparentQr = hover.detectQrPatternFromImageData(
    makeSyntheticQrRgba({
      modules: 29,
      quiet: 1,
      fg: [0, 0, 0, 255],
      bg: [0, 0, 0, 0]
    }),
    140,
    140
  );
  assert.equal(transparentQr.isQr, true, 'Transparent-background QR PNG must be detected');

  // 1g. Partially occluded QR (TL finder covered, TR + BL intact)
  const occludedQr = hover.detectQrPatternFromImageData(
    makeSyntheticQrRgba({ modules: 29, quiet: 0, occludeTopLeft: true }),
    140,
    140
  );
  assert.equal(occludedQr.isQr, true, 'QR code with 2 intact finder corners + dense data area must still be detected');

  // 1h. Negative controls (must NOT false-positive on normal images)
  assert.equal(hover.detectQrPatternFromImageData(makeGradientPhotoRgba(), 140, 140).isQr, false, 'Gradient photo must NOT be flagged as QR');
  assert.equal(hover.detectQrPatternFromImageData(makeVerticalStripesRgba(), 140, 140).isQr, false, 'Vertical stripes must NOT be flagged as QR');
  assert.equal(hover.detectQrPatternFromImageData(makeCheckerboardRgba(), 140, 140).isQr, false, 'Checkerboard must NOT be flagged as QR');
  assert.equal(hover.detectQrPatternFromImageData(makeSimpleCardIconRgba(), 140, 140).isQr, false, 'Bordered UI card must NOT be flagged as QR');
  assert.equal(hover.detectQrPatternFromImageData(makeGradientPhotoRgba(160, 90), 160, 90).isQr, false, 'Widescreen 16:9 image must NOT be flagged as QR');
}
console.log('Pixel-level QR finder detection assertions: OK');

// ============================================================================
// 2. Metadata & Context Heuristic QR / CAPTCHA Suppression Tests
// ============================================================================
console.log('\n=== 2. Testing metadata & context QR/CAPTCHA heuristics ===');

{
  assert.equal(
    hover.matchQrOrCaptchaMetadata({
      src: 'https://open.weixin.qq.com/connect/qrcode/021abcXYZ',
      width: 240,
      height: 240
    }).matched,
    true,
    'WeChat qrcode URL must be suppressed'
  );

  assert.equal(
    hover.matchQrOrCaptchaMetadata({
      src: 'https://example.com/api/img?id=99182',
      alt: '登录二维码',
      width: 220,
      height: 220
    }).matched,
    true,
    'Chinese QR alt text must be suppressed'
  );

  assert.equal(
    hover.matchQrOrCaptchaMetadata({
      src: 'https://site.com/img/captcha?t=123',
      width: 180,
      height: 60
    }).matched,
    true,
    'CAPTCHA image URL must be suppressed'
  );

  assert.equal(
    hover.matchQrOrCaptchaMetadata({
      src: 'https://cdn.example.com/a1b2c3d4.png',
      ancestorTokens: 'modal-dialog login-qr-panel',
      width: 220,
      height: 220
    }).matched,
    true,
    'Ancestor login-qr class on square image must be suppressed'
  );

  assert.equal(
    hover.matchQrOrCaptchaMetadata({
      src: 'https://cdn.example.com/random-hash.png',
      nearbyText: '请使用微信扫一扫登录账号',
      width: 210,
      height: 210
    }).matched,
    true,
    'Cross-origin square image inside compact scan-to-login card must be suppressed'
  );

  assert.equal(
    hover.matchQrOrCaptchaMetadata({
      src: 'https://cdn.example.com/random-hash.png',
      nearbyText: 'Scan QR code with your authenticator app',
      width: 200,
      height: 200
    }).matched,
    true,
    'English 2FA Scan QR card must be suppressed'
  );

  // Negative controls: normal photos must NOT be suppressed
  assert.equal(
    hover.matchQrOrCaptchaMetadata({
      src: 'https://cdn.example.com/illustrations/cat_portrait.png',
      alt: '可爱猫猫立绘',
      nearbyText: '点击查看大图',
      width: 300,
      height: 300
    }).matched,
    false,
    'Normal square illustration must NOT be suppressed'
  );

  assert.equal(
    hover.matchQrOrCaptchaMetadata({
      src: 'https://cdn.example.com/blog/hero_banner.jpg',
      nearbyText: '本文介绍如何使用二维码和扫码登录功能' + '。'.repeat(240),
      width: 800,
      height: 450
    }).matched,
    false,
    'Widescreen article banner with long text mentioning QR must NOT be suppressed'
  );
}
console.log('Metadata & context QR/CAPTCHA heuristic assertions: OK');

// ============================================================================
// 3. Outside-First Zero-Occlusion Hover Bar Placement Tests
// ============================================================================
console.log('\n=== 3. Testing outside-first zero-occlusion placement ===');

{
  const viewport = { width: 1440, height: 900 };
  const barW = 178;
  const barH = 30;

  // 3a. Centered card image (like screenshot) -> must float cleanly ABOVE outside-top-left with 0 overlap
  const cardRect = { left: 560, top: 260, right: 820, bottom: 520, width: 260, height: 260 };
  const resCentered = hover.chooseBestHoverSlot({ rect: cardRect, barW, barH, viewport });
  assert.equal(resCentered.slot, 'outside-top-left', 'Centered image must place hover bar outside-top-left');
  assert.equal(resCentered.placement, 'outside-top');
  assert.equal(
    boxesOverlap(
      { left: resCentered.left, top: resCentered.top, right: resCentered.left + barW, bottom: resCentered.top + barH },
      cardRect
    ),
    false,
    'Hover bar must NOT overlap image pixels at all'
  );

  // 3b. Image hugging top viewport edge -> must fall to outside-bottom-left (still 0 overlap!)
  const topEdgeRect = { left: 400, top: 12, right: 700, bottom: 312, width: 300, height: 300 };
  const resTopEdge = hover.chooseBestHoverSlot({ rect: topEdgeRect, barW, barH, viewport });
  assert.equal(resTopEdge.slot, 'outside-bottom-left', 'Top-edge image must move bar to outside-bottom-left');
  assert.equal(resTopEdge.placement, 'outside-bottom');
  assert.equal(
    boxesOverlap(
      { left: resTopEdge.left, top: resTopEdge.top, right: resTopEdge.left + barW, bottom: resTopEdge.top + barH },
      topEdgeRect
    ),
    false,
    'Bottom outside bar must NOT overlap image'
  );

  // 3c. Obstacle directly above image (e.g. header button/title) -> automatically picks clean bottom outside slot
  const resTopBlocked = hover.chooseBestHoverSlot({
    rect: cardRect,
    barW,
    barH,
    viewport,
    evaluateObstaclePenalty: (_l, t, _w, _h, slot) => (slot.startsWith('outside-top') && t < cardRect.top ? 40 : 0)
  });
  assert.equal(resTopBlocked.slot, 'outside-bottom-left', 'Should pick outside-bottom-left when top outside is obstructed');
  assert.equal(
    boxesOverlap(
      {
        left: resTopBlocked.left,
        top: resTopBlocked.top,
        right: resTopBlocked.left + barW,
        bottom: resTopBlocked.top + barH
      },
      cardRect
    ),
    false
  );

  // 3d. Fullscreen lightbox image (neither top nor bottom outside fits in viewport) -> graceful inside fallback
  const fullRect = { left: 10, top: 10, right: 1430, bottom: 890, width: 1420, height: 880 };
  const resFull = hover.chooseBestHoverSlot({
    rect: fullRect,
    barW,
    barH,
    viewport,
    pointer: { x: 40, y: 30 } // pointer is at top-left, so it should dodge to top-right!
  });
  assert.equal(resFull.placement, 'inside');
  assert.equal(resFull.slot, 'top-right', 'Inside fallback should dodge pointer at top-left and pick top-right');

  // 3e. Fullscreen video with top-left obstacle -> should prefer top-right over bottom control bar
  const resVideo = hover.chooseBestHoverSlot({
    rect: fullRect,
    barW: 118,
    barH,
    viewport,
    isVideo: true,
    evaluateObstaclePenalty: (_l, _t, _w, _h, slot) => (slot === 'top-left' ? 50 : 0)
  });
  assert.equal(resVideo.slot, 'top-right', 'Video fallback must avoid top-left obstacle AND bottom player controls');

  // 3f. Narrow image near right edge of viewport -> clamped neatly inside viewport
  const rightEdgeRect = { left: 1300, top: 300, right: 1460, bottom: 500, width: 160, height: 200 };
  const resRightEdge = hover.chooseBestHoverSlot({ rect: rightEdgeRect, barW, barH, viewport });
  assert.ok(resRightEdge.left + barW <= viewport.width - 6, 'Bar must stay strictly inside right viewport boundary');
  assert.equal(resRightEdge.placement, 'outside-top');

  // 3g. Manual slot cycling (forcedSlotIdx) skips off-screen outside-top slots when image hugs top edge
  const forcedTop = hover.chooseBestHoverSlot({
    rect: topEdgeRect,
    barW,
    barH,
    viewport,
    forcedSlotIdx: 0 // outside-top-left is off-screen (top = -24), should advance to outside-bottom-left
  });
  assert.equal(forcedTop.slot, 'outside-bottom-left', 'Manual cycling must skip off-screen outside-top slots');
  assert.ok(forcedTop.top >= 4);
}
console.log('Outside-first zero-occlusion placement assertions: OK');

// ============================================================================
// 4. Docked Half-Ball Default Capsule Verification
// ============================================================================
console.log('\n=== 4. Testing default right-edge half-ball capsule configuration ===');

{
  assert.equal(hover.DEFAULT_CAPSULE_DOCKED, true, 'Floating capsule must default to docked half-ball state');
  assert.equal(hover.DOCKED_BALL_SIZE, 34, 'Docked black ball diameter should be 34px');
  assert.equal(
    hover.DOCKED_BALL_OFFSET,
    -hover.DOCKED_BALL_SIZE / 2,
    'Docked black ball must hide exactly half its width off the right edge'
  );

  const widgetSrc = fs.readFileSync(path.join(rootDir, 'src/content/float_widget.js'), 'utf8');
  assert.ok(widgetSrc.includes('let capsuleDocked = DEFAULT_CAPSULE_DOCKED;'), 'Runtime must initialize capsuleDocked from DEFAULT_CAPSULE_DOCKED');
  assert.ok(widgetSrc.includes('right: -17px !important;'), 'Docked ball CSS must stick half-off the right screen edge');
  assert.ok(widgetSrc.includes('border-radius: 50%;'), 'Docked ball CSS must render a circular black sphere');
  assert.ok(widgetSrc.includes('.capsule.docked > :not(.brand-dot)'), 'Docked ball must hide count/button labels until clicked');
  assert.equal(
    /\.capsule\.docked:hover\s*\{[^}]*right:\s*12px/.test(widgetSrc),
    false,
    'Hovering the docked black ball must NOT auto-expand it'
  );
  assert.ok(
    widgetSrc.includes('if (!cancelled && dragStartedDocked && !moved)') && widgetSrc.includes('expandCapsule();'),
    'Clicking (without dragging) the docked black ball must expand the capsule on demand'
  );
}
console.log('Default right-edge half-ball capsule assertions: OK');

// ============================================================================
// 5. Transparent Overlay Piercing, Blob Video Hover & Switch Sync Tests (v1.2.10)
// ============================================================================
console.log('\n=== 5. Testing overlay piercing, Blob video hover & toggle switch sync ===');

{
  // 5a. Transparent overlay on top of <img> (e.g. Douyin / Xiaohongshu / Pinterest mask) must pierce cleanly
  const imgEntry = {
    el: { tagName: 'IMG' },
    rect: { left: 100, top: 100, right: 420, bottom: 520, width: 320, height: 420 },
    kind: 'image',
    url: 'https://cdn.example.com/photo.webp',
    isBlob: false
  };
  const overlayEntry = {
    el: { tagName: 'DIV' },
    rect: { left: 100, top: 100, right: 420, bottom: 520, width: 320, height: 420 },
    kind: 'overlay',
    url: '',
    isHardControl: false,
    isClickableControl: false,
    isOpaqueBlocker: false
  };
  const piercedImg = hover.pickMediaCandidateFromStack([overlayEntry, imgEntry]);
  assert.equal(piercedImg, imgEntry, 'Transparent overlay over image must pierce through to <img>');

  // 5b. Full-card clickable wrapper (<a href> or <div role="button">) covering whole image must still allow hover bar
  const fullCardLink = {
    el: { tagName: 'A' },
    rect: { left: 100, top: 100, right: 420, bottom: 520, width: 320, height: 420 },
    kind: 'overlay',
    url: '',
    isHardControl: false,
    isClickableControl: true,
    isOpaqueBlocker: false
  };
  assert.equal(
    hover.pickMediaCandidateFromStack([fullCardLink, imgEntry]),
    imgEntry,
    'Full-card link covering the entire media must NOT suppress hover download bar'
  );

  // 5c. Small native action button sitting on top of media (e.g. like/close/mute) must suppress hover bar
  const smallLikeBtn = {
    el: { tagName: 'BUTTON' },
    rect: { left: 370, top: 260, right: 410, bottom: 300, width: 40, height: 40 },
    kind: 'overlay',
    url: '',
    isHardControl: false,
    isClickableControl: true,
    isOpaqueBlocker: false
  };
  assert.equal(
    hover.pickMediaCandidateFromStack([smallLikeBtn, imgEntry]),
    null,
    'Small native interactive button over media must yield immediately'
  );

  // 5d. Blob / MediaSource <video> under player gesture overlay (e.g. Douyin xgplayer) must pierce & trigger!
  const blobVideoEntry = {
    el: { tagName: 'VIDEO' },
    rect: { left: 80, top: 60, right: 560, bottom: 820, width: 480, height: 760 },
    kind: 'video',
    url: 'blob:https://www.douyin.com/1111-2222-3333',
    isBlob: true
  };
  const playerGestureMask = {
    el: { tagName: 'DIV' },
    rect: { left: 80, top: 60, right: 560, bottom: 820, width: 480, height: 760 },
    kind: 'overlay',
    url: '',
    isHardControl: false,
    isClickableControl: false,
    isOpaqueBlocker: false
  };
  const piercedVid = hover.pickMediaCandidateFromStack([playerGestureMask, blobVideoEntry]);
  assert.equal(piercedVid, blobVideoEntry, 'Player gesture overlay over Blob <video> must pierce through to video');

  // 5e. Independent opaque fixed header/modal above media must block piercing to hidden background image
  const solidModal = {
    el: { tagName: 'DIV', contains: () => false },
    rect: { left: 0, top: 0, right: 1440, bottom: 160, width: 1440, height: 160 },
    kind: 'overlay',
    url: '',
    isHardControl: false,
    isClickableControl: false,
    isOpaqueBlocker: true
  };
  assert.equal(
    hover.pickMediaCandidateFromStack([solidModal, imgEntry]),
    null,
    'Opaque fixed header/modal not containing the media must block piercing'
  );

  // 5f. Opaque ancestor container (e.g. dark lightbox wrapper containing the <video>) must NOT block its own child
  const lightboxAncestor = {
    el: { tagName: 'DIV', contains: (child) => child === blobVideoEntry.el },
    rect: { left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900 },
    kind: 'overlay',
    url: '',
    isHardControl: false,
    isClickableControl: false,
    isOpaqueBlocker: true
  };
  assert.equal(
    hover.pickMediaCandidateFromStack([lightboxAncestor, blobVideoEntry]),
    blobVideoEntry,
    'Opaque ancestor container wrapping the media must NOT block hover detection'
  );

  // 5g. CSS background-image card fallback works when no <img>/<video> is present
  const bgCard = {
    el: { tagName: 'DIV' },
    rect: { left: 50, top: 50, right: 350, bottom: 250, width: 300, height: 200 },
    kind: 'bg-image',
    url: 'https://cdn.example.com/gallery_cover.jpg',
    isBlob: false
  };
  assert.equal(
    hover.pickMediaCandidateFromStack([overlayEntry, bgCard]),
    bgCard,
    'CSS background-image gallery card should be picked as fallback when no <img>/<video> exists'
  );

  // 5h. Eligible rect check & CSS URL/alpha helpers
  assert.equal(hover.isHoverEligibleRect({ width: 120, height: 90 }), true);
  assert.equal(hover.isHoverEligibleRect({ width: 48, height: 48 }), false);
  assert.equal(hover.parseCssAlpha('rgba(0, 0, 0, 0)'), 0);
  assert.equal(hover.parseCssAlpha('rgba(16, 16, 22, 0.92)'), 0.92);
  assert.equal(hover.extractCssBgImageUrl('url("https://cdn.example.com/a.webp")'), 'https://cdn.example.com/a.webp');

  // 5i. Runtime contract: storage.onChanged sync, capsule hover toggle, and RESOLVE_HOVER_VIDEO_DOWNLOAD
  const widgetSrc = fs.readFileSync(path.join(rootDir, 'src/content/float_widget.js'), 'utf8');
  assert.ok(widgetSrc.includes('chrome.storage.onChanged.addListener'), 'float_widget must live-sync settings via chrome.storage.onChanged');
  assert.ok(widgetSrc.includes('RESOLVE_HOVER_VIDEO_DOWNLOAD'), 'float_widget must support downloading hovered Blob/MSE videos');
  assert.ok(widgetSrc.includes('TOGGLE_HOVER_DOWNLOAD'), 'float_widget capsule must expose quick toggle for hover download bar');
  assert.ok(widgetSrc.includes('document.elementsFromPoint'), 'float_widget must use elementsFromPoint to pierce overlays');
}
console.log('Overlay piercing, Blob video hover & toggle switch sync assertions: OK');

console.log('\nALL HOVER PLACEMENT & QR SUPPRESSION TESTS PASSED (100%)!');
