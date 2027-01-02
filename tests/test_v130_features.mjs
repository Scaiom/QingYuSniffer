import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const formats = require(path.join(rootDir, 'src/shared/formats.js'));
const storage = require(path.join(rootDir, 'src/shared/storage.js'));
const mediaIntel = require(path.join(rootDir, 'src/shared/media_intel.js'));
const zipBuilder = require(path.join(rootDir, 'src/shared/zip_builder.js'));
const downloadPath = require(path.join(rootDir, 'src/shared/download_path.js'));
const audioProtocol = require(path.join(rootDir, 'src/shared/audio_protocol.js'));
const urlCleaner = require(path.join(rootDir, 'src/shared/url_cleaner.js'));
const uaPresets = require(path.join(rootDir, 'src/shared/ua_presets.js'));

// ============================================================================
// 1. Standalone Audio Sniffing (formats.js)
// ============================================================================
console.log('=== 1. Testing standalone audio detection (formats.js) ===');
{
  const audioCases = [
    { in: { url: 'https://music.example.com/track.mp3' }, fmt: 'MP3', ext: 'mp3' },
    { in: { url: 'https://music.example.com/lossless.flac' }, fmt: 'FLAC', ext: 'flac' },
    { in: { url: 'https://music.example.com/podcast.m4a' }, fmt: 'M4A', ext: 'm4a' },
    { in: { url: 'https://music.example.com/voice.opus' }, fmt: 'OPUS', ext: 'opus' },
    { in: { url: 'https://music.example.com/stream/991', mime: 'audio/mpeg' }, fmt: 'MP3', ext: 'mp3' },
    { in: { url: 'https://music.example.com/stream/992', mime: 'audio/ogg' }, fmt: 'OGG', ext: 'ogg' },
    { in: { url: 'https://music.example.com/stream/993', mime: 'audio/mp4' }, fmt: 'M4A', ext: 'm4a' },
    { in: { url: 'https://music.example.com/raw/audio_1', domHint: 'audio' }, fmt: 'AUDIO', ext: 'mp3' }
  ];
  for (const c of audioCases) {
    const res = formats.detectMedia(c.in);
    assert.ok(res, `Must detect audio: ${c.in.url}`);
    assert.equal(res.category, 'audio');
    assert.equal(res.format, c.fmt);
    assert.equal(res.ext, c.ext);
  }
}
console.log('Standalone audio sniffing assertions: OK');

// ============================================================================
// 2. CDN High-Res Original URL Upgrader & Image Deduplication
// ============================================================================
console.log('\n=== 2. Testing CDN original URL upgrader & duplicate image grouping ===');
{
  assert.equal(
    mediaIntel.upgradeToOriginalImageUrl('https://wx2.sinaimg.cn/orj360/006abc123.jpg').url,
    'https://wx2.sinaimg.cn/large/006abc123.jpg'
  );
  assert.equal(
    mediaIntel.upgradeToOriginalImageUrl('https://pbs.twimg.com/media/AbCdEfG?format=jpg&name=small').url,
    'https://pbs.twimg.com/media/AbCdEfG?format=jpg&name=orig'
  );
  assert.equal(
    mediaIntel.upgradeToOriginalImageUrl('https://i0.hdslb.com/bfs/archive/abc123.jpg@320w_200h_1c.webp').url,
    'https://i0.hdslb.com/bfs/archive/abc123.jpg'
  );
  assert.equal(
    mediaIntel.upgradeToOriginalImageUrl('https://img14.360buyimg.com/n7/jfs/t1/12345/a.jpg').url,
    'https://img14.360buyimg.com/n0/jfs/t1/12345/a.jpg'
  );
  assert.equal(
    mediaIntel.upgradeToOriginalImageUrl('https://oss.example.com/pic.png?x-oss-process=image/resize,w_400').url,
    'https://oss.example.com/pic.png'
  );

  // Signed OSS URL must NOT strip transform params if signature could break
  const signedOss = 'https://oss.example.com/pic.png?x-oss-process=image/resize,w_400&Signature=xyz123';
  assert.equal(mediaIntel.upgradeToOriginalImageUrl(signedOss).upgraded, false);

  // Group duplicate Weibo / Douyin / Bilibili image variants into 1 card keeping highest quality
  const grouped = mediaIntel.groupAndDedupeMediaItems([
    {
      key: 'k_small',
      url: 'https://wx1.sinaimg.cn/orj360/007hero.jpg',
      category: 'image',
      format: 'JPG',
      width: 360,
      height: 640,
      size: 28000,
      updatedAt: 100
    },
    {
      key: 'k_large',
      url: 'https://wx4.sinaimg.cn/large/007hero.jpg',
      category: 'image',
      format: 'JPG',
      width: 1440,
      height: 2560,
      size: 620000,
      updatedAt: 200
    },
    {
      key: 'k_dy_1',
      url: 'https://p3-sign.douyinpic.com/tos-cn-i-1/cover123~tplv-dy-resize-w:320.awebp',
      category: 'image',
      format: 'AWEBP',
      width: 320,
      height: 568,
      size: 15000,
      updatedAt: 150
    },
    {
      key: 'k_dy_2',
      url: 'https://p9-sign.douyinpic.com/tos-cn-i-1/cover123~tplv-dy-resize-w:1080.jpeg',
      category: 'image',
      format: 'JPG',
      width: 1080,
      height: 1920,
      size: 190000,
      updatedAt: 160
    }
  ], true);

  assert.equal(grouped.length, 2, '4 duplicate image variants across 2 photos must collapse into 2 cards');
  const wbCard = grouped.find((x) => x.key === 'k_large');
  assert.ok(wbCard, 'Must elect highest-resolution /large/ Weibo image as primary');
  assert.equal(wbCard.variantCount, 2);
  const dyCard = grouped.find((x) => x.key === 'k_dy_2');
  assert.ok(dyCard, 'Must elect 1080p Douyin image over 320w variant across CDN shards');
  assert.equal(dyCard.variantCount, 2);
}
console.log('CDN original URL upgrader & deduplication assertions: OK');

// ============================================================================
// 3. Active Playing Video Matcher & Pinning
// ============================================================================
console.log('\n=== 3. Testing active playing video matching & pinning ===');
{
  const items = [
    {
      key: 'v_preload_1',
      url: 'https://v26-web.douyinvod.com/preload_next.mp4',
      category: 'video',
      format: 'MP4',
      width: 720,
      height: 1280,
      duration: 19,
      size: 4500000,
      updatedAt: 10000
    },
    {
      key: 'v_current_real',
      url: 'https://v26-web.douyinvod.com/watching_now.mp4',
      category: 'video',
      format: 'MP4',
      width: 1080,
      height: 1920,
      duration: 41,
      size: 9400000,
      updatedAt: 11200
    },
    {
      key: 'v_blob_mse',
      url: 'blob:https://www.douyin.com/abc-123',
      category: 'video',
      format: 'MSE',
      width: 1080,
      height: 1920,
      duration: 41,
      updatedAt: 11300
    }
  ];
  const snapshot = {
    currentSrc: 'blob:https://www.douyin.com/abc-123',
    width: 1080,
    height: 1920,
    duration: 41,
    isPlaying: true,
    updatedAt: 11500
  };
  const activeKey = mediaIntel.findActivePlayingVideoKey(items, snapshot);
  assert.equal(activeKey, 'v_current_real', 'Must match real downloadable MP4 matching active player dims & duration over blob/preloads');
}
console.log('Active playing video matcher assertions: OK');

// ============================================================================
// 4. DASH (.mpd / .m4s) Parser, Audio+Video Pairer & Safe FFmpeg Command
// ============================================================================
console.log('\n=== 4. Testing DASH MPD parser, m4s track pairing & safe FFmpeg builder ===');
{
  const sampleMpd = `<?xml version="1.0"?>
  <MPD>
    <BaseURL>https://cdn.example.com/dash/</BaseURL>
    <Period>
      <AdaptationSet contentType="video" mimeType="video/mp4">
        <Representation id="v720" width="1280" height="720" bandwidth="2000000"><BaseURL>v720.m4s</BaseURL></Representation>
        <Representation id="v1080" width="1920" height="1080" bandwidth="5200000"><BaseURL>v1080.m4s</BaseURL></Representation>
      </AdaptationSet>
      <AdaptationSet contentType="audio" mimeType="audio/mp4">
        <Representation id="a128" bandwidth="128000"><BaseURL>a128.m4s</BaseURL></Representation>
      </AdaptationSet>
    </Period>
  </MPD>`;
  const parsed = mediaIntel.parseMpdManifest(sampleMpd, 'https://cdn.example.com/dash/manifest.mpd');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.videoTracks.length, 2);
  assert.equal(parsed.videoTracks[0].width, 1920);
  assert.equal(parsed.videoTracks[0].url, 'https://cdn.example.com/dash/v1080.m4s');
  assert.equal(parsed.audioTracks[0].url, 'https://cdn.example.com/dash/a128.m4s');

  // Pair Bilibili split m4s video (30080) + audio (30280)
  const pairs = mediaIntel.pairDashAudioVideoTracks([
    {
      key: 'b_vid',
      url: 'https://xy123.bilivideo.com/upgcxcode/12/34/30080.m4s?sign=1',
      category: 'video',
      format: 'M4S',
      size: 25000000,
      updatedAt: 5000
    },
    {
      key: 'b_aud',
      url: 'https://xy123.bilivideo.com/upgcxcode/12/34/30280.m4s?sign=1',
      category: 'video',
      format: 'M4S',
      size: 3200000,
      updatedAt: 5400
    }
  ]);
  assert.equal(pairs.length, 1, 'Must auto-pair Bilibili 30080.m4s video with 30280.m4s audio');
  assert.equal(pairs[0].video.key, 'b_vid');
  assert.equal(pairs[0].audio.key, 'b_aud');

  // Safe FFmpeg command injection defense
  const cmd = mediaIntel.buildDashFfmpegCommand(
    'https://cdn.example.com/v.m4s?x=$(whoami)',
    'https://cdn.example.com/a.m4s?y=`id`',
    'bad";rm -rf /;.mp4',
    'https://www.bilibili.com/'
  );
  assert.ok(!cmd.includes('$(whoami)'));
  assert.ok(!cmd.includes('`id`'));
  assert.ok(cmd.includes('-c copy'));
  assert.throws(() => mediaIntel.buildDashFfmpegCommand('javascript:alert(1)', 'https://cdn.example.com/a.m4s'));
}
console.log('DASH MPD parser, track pairer & FFmpeg hardening assertions: OK');

// ============================================================================
// 5. Zero-Dependency Store-ZIP Archive Builder (UTF-8 + CRC32)
// ============================================================================
console.log('\n=== 5. Testing zero-dependency Store-ZIP archive builder ===');
{
  // Standard IEEE CRC-32 test vector: crc32("123456789") === 0xCBF43926
  const vecBytes = new TextEncoder().encode('123456789');
  assert.equal(zipBuilder.crc32(vecBytes), 0xcbf43926, 'CRC-32 must match IEEE 802.3 standard vector');

  const archive = zipBuilder.createZipArchive([
    { name: '测试图片.png', data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
    { name: '测试图片.png', data: new Uint8Array([1, 2, 3]) }, // duplicate filename auto-deduped!
    { name: '../../evil/a.txt', data: 'hello zip' }
  ]);
  assert.ok(archive instanceof Uint8Array && archive.length > 100);
  const dv = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  // Local file header magic PK\x03\x04
  assert.equal(dv.getUint32(0, true), 0x04034b50, 'ZIP must start with local file header magic');
  // UTF-8 flag bit 0x0800 set
  assert.equal(dv.getUint16(6, true), 0x0800, 'ZIP must set UTF-8 flag 0x0800 for Chinese filenames');
  // End of Central Directory signature at tail PK\x05\x06
  assert.equal(dv.getUint32(archive.length - 22, true), 0x06054b50, 'ZIP must end with EOCD record');
  assert.equal(dv.getUint16(archive.length - 12, true), 3, 'EOCD must record 3 archive entries');

  // Verify dataUrlToUint8Array helper
  const decoded = zipBuilder.dataUrlToUint8Array('data:text/plain;base64,SGVsbG8=');
  assert.equal(new TextDecoder().decode(decoded), 'Hello');
}
console.log('Zero-dependency Store-ZIP archive builder assertions: OK');

// ============================================================================
// 6. Service Worker v1.3.0 Messages (Active Video, SPA Route Clear, Host Block)
// ============================================================================
console.log('\n=== 6. Testing Service Worker v1.3.0 message routes ===');
{
  let messageListener = null;
  let storedSettings = null;
  const tabMessages = [];

  const chromeMock = {
    runtime: {
      id: 'test-ext-id',
      getURL: (p) => `chrome-extension://test-ext-id/${p}`,
      onMessage: { addListener: (fn) => { messageListener = fn; } },
      onInstalled: { addListener: () => {} },
      onStartup: { addListener: () => {} },
      sendMessage: async () => ({ ok: true })
    },
    storage: {
      local: {
        get: async () => (storedSettings ? { [storage.STORAGE_KEY]: storedSettings } : {}),
        set: async (obj) => {
          if (obj && obj[storage.STORAGE_KEY]) storedSettings = obj[storage.STORAGE_KEY];
        }
      },
      session: {
        get: async () => ({}),
        set: async () => {},
        remove: async () => {}
      }
    },
    webRequest: { onHeadersReceived: { addListener: () => {} } },
    tabs: {
      onUpdated: { addListener: () => {} },
      onRemoved: { addListener: () => {} },
      onActivated: { addListener: () => {} },
      get: async (id) => ({ id, url: 'https://www.douyin.com/video/1', title: '抖音' }),
      sendMessage: async (tabId, msg) => {
        tabMessages.push({ tabId, msg });
        return { ok: true, matched: 'video' };
      },
      query: async () => [{ id: 88, url: 'https://www.douyin.com/video/1', title: '抖音' }]
    },
    action: {
      setBadgeText: async () => {},
      setBadgeBackgroundColor: async () => {},
      setBadgeTextColor: async () => {}
    },
    contextMenus: { removeAll: (cb) => cb && cb(), create: () => {}, onClicked: { addListener: () => {} } },
    commands: { onCommand: { addListener: () => {} } },
    downloads: { onChanged: { addListener: () => {} }, onDeterminingFilename: { addListener: () => {} }, download: (_o, cb) => cb && cb(1) },
    sidePanel: { setPanelBehavior: async () => {} },
    cookies: { getAll: async () => [] },
    declarativeNetRequest: { getSessionRules: async () => [], updateSessionRules: async () => {} }
  };

  const swSandbox = {
    console,
    URL,
    URLSearchParams,
    Uint8Array,
    ArrayBuffer,
    DataView,
    TextDecoder,
    TextEncoder,
    AbortController,
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    setTimeout,
    clearTimeout,
    fetch: async () => ({ ok: true, status: 200, headers: { get: () => '' }, arrayBuffer: async () => new ArrayBuffer(0) }),
    chrome: chromeMock,
    importScripts: () => {},
    LuminaFormats: formats,
    LuminaStorage: storage,
    LuminaDownloadPath: downloadPath,
    LuminaAudioProtocol: audioProtocol,
    LuminaUrlCleaner: urlCleaner,
    LuminaUaPresets: uaPresets,
    LuminaMediaIntel: mediaIntel
  };
  swSandbox.globalThis = swSandbox;
  swSandbox.self = swSandbox;
  vm.createContext(swSandbox);
  vm.runInContext(fs.readFileSync(path.join(rootDir, 'src/shared/storage.js'), 'utf8'), swSandbox);
  vm.runInContext(fs.readFileSync(path.join(rootDir, 'src/background/service_worker.js'), 'utf8'), swSandbox);

  const contentSender = { id: 'test-ext-id', tab: { id: 88, url: 'https://www.douyin.com/video/1' }, url: 'https://www.douyin.com/video/1' };
  const uiSender = { id: 'test-ext-id', url: 'chrome-extension://test-ext-id/src/ui/panel.html?mode=sidepanel' };

  // 6a. REPORT_ACTIVE_VIDEO is returned alongside GET_TAB_MEDIA
  await new Promise((resolve) => {
    messageListener(
      { type: 'REPORT_ACTIVE_VIDEO', snapshot: { currentSrc: 'https://v.douyinvod.com/now.mp4', width: 1080, height: 1920, duration: 30, isPlaying: true } },
      contentSender,
      resolve
    );
  });
  const mediaResp = await new Promise((resolve) => {
    messageListener({ type: 'GET_TAB_MEDIA', tabId: 88 }, uiSender, resolve);
  });
  assert.equal(mediaResp.ok, true);
  assert.equal(mediaResp.activeVideo && mediaResp.activeVideo.duration, 30);

  // 6b. SET_HOVER_HOST_DISABLED persists domain blocklist and broadcasts
  const blockRes = await new Promise((resolve) => {
    messageListener({ type: 'SET_HOVER_HOST_DISABLED', host: 'https://figma.com/file/1', disabled: true }, contentSender, resolve);
  });
  assert.equal(blockRes.ok, true);
  assert.equal(storedSettings.hoverDisabledHosts['figma.com'], true);

  // 6c. SPA_ROUTE_CHANGED clears tab media when autoClearOnSpaRoute is enabled
  vm.runInContext(`upsertMedia(88, { url: 'https://cdn.example.com/a.mp4', category: 'video', format: 'MP4', ext: 'mp4' });`, swSandbox);
  storedSettings = { ...storedSettings, autoClearOnSpaRoute: true };
  const spaRes = await new Promise((resolve) => {
    messageListener({ type: 'SPA_ROUTE_CHANGED', url: 'https://www.douyin.com/video/2' }, contentSender, resolve);
  });
  assert.equal(spaRes.ok, true);
  assert.equal(spaRes.cleared, true);
  assert.equal(vm.runInContext('tabMediaMap.get(88).size', swSandbox), 0);

  // 6d. HIGHLIGHT_MEDIA_IN_PAGE forwards to tab content script
  const hlRes = await new Promise((resolve) => {
    messageListener({ type: 'HIGHLIGHT_MEDIA_IN_PAGE', tabId: 88, url: 'https://cdn.example.com/a.jpg', category: 'image' }, uiSender, resolve);
  });
  assert.equal(hlRes.ok, true);
  assert.ok(tabMessages.some((m) => m.tabId === 88 && m.msg.type === 'HIGHLIGHT_MEDIA_ELEMENT'));

  // 6e. UI & content contracts check
  const floatSrc = fs.readFileSync(path.join(rootDir, 'src/content/float_widget.js'), 'utf8');
  const panelJsSrc = fs.readFileSync(path.join(rootDir, 'src/ui/panel.js'), 'utf8');
  const panelHtmlSrc = fs.readFileSync(path.join(rootDir, 'src/ui/panel.html'), 'utf8');
  assert.ok(floatSrc.includes('copyImageUrlToClipboard') && floatSrc.includes('dl-mute-site'));
  assert.ok(panelHtmlSrc.includes('id="cntAudio"') && panelHtmlSrc.includes('id="btnBatchZip"') && panelHtmlSrc.includes('id="chipDedupe"'));
  assert.ok(panelJsSrc.includes('batchDownloadAsZip') && panelJsSrc.includes('openDashMergeModal') && panelJsSrc.includes('is-scrubbing') && panelJsSrc.includes('stepLightbox'));
}
console.log('Service Worker v1.3.0 routes & UI contracts assertions: OK');

console.log('\nALL v1.3.0 FEATURE TESTS PASSED (100%)!');
