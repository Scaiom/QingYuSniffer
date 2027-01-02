import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const formats = require(path.join(rootDir, 'src/shared/formats.js'));
const storage = require(path.join(rootDir, 'src/shared/storage.js'));
const downloadPath = require(path.join(rootDir, 'src/shared/download_path.js'));
const audioProtocol = require(path.join(rootDir, 'src/shared/audio_protocol.js'));
const urlCleaner = require(path.join(rootDir, 'src/shared/url_cleaner.js'));
const uaPresets = require(path.join(rootDir, 'src/shared/ua_presets.js'));
const m3u8 = require(path.join(rootDir, 'src/ui/m3u8_downloader.js'));
const assetPreviewer = require(path.join(rootDir, 'src/ui/asset_previewer.js'));
const audioRecorder = require(path.join(rootDir, 'src/offscreen/audio_recorder.js'));

// ============================================================================
// 1. P0-1 & P0-3: Service Worker wake-up race, segment count, timer cleanup,
//    sender privilege gating, and streaming fetchAsDataUrl cap
// ============================================================================
console.log('=== 1. Testing Service Worker race lock, sender gating & streaming cap ===');

{
  const sessionStore = new Map();
  sessionStore.set('lumina_tab_media_42', [
    {
      id: 'old_1',
      key: 'https://cdn.example.com/old_video.mp4',
      url: 'https://cdn.example.com/old_video.mp4',
      category: 'video',
      format: 'MP4',
      ext: 'mp4',
      isSegment: false,
      timestamp: 1000,
      updatedAt: 1000
    },
    {
      id: 'old_seg',
      key: 'https://cdn.example.com/seg_1.ts',
      url: 'https://cdn.example.com/seg_1.ts',
      category: 'stream',
      format: 'TS',
      ext: 'ts',
      isSegment: true,
      timestamp: 1001,
      updatedAt: 1001
    }
  ]);

  let headersListener = null;
  let tabRemovedListener = null;
  let messageListener = null;
  let determiningFilenameListener = null;
  const downloadCalls = [];
  const sidePanelBehaviors = [];
  let sessionGetCalls = 0;
  let clearedTimers = 0;
  const realClearTimeout = clearTimeout;
  const dnrRules = new Map();

  const chromeMock = {
    runtime: {
      id: 'test-ext-id',
      getURL: (p) => `chrome-extension://test-ext-id/${p}`,
      onMessage: { addListener: (fn) => { messageListener = fn; } },
      onInstalled: { addListener: () => {} },
      onStartup: { addListener: () => {} },
      sendMessage: () => Promise.resolve({ ok: true })
    },
    storage: {
      local: { get: async () => ({}), set: async () => {} },
      session: {
        get: async (key) => {
          sessionGetCalls++;
          await new Promise((r) => setTimeout(r, 25));
          return { [key]: sessionStore.get(key) };
        },
        set: async (obj) => {
          for (const [k, v] of Object.entries(obj)) sessionStore.set(k, v);
        },
        remove: async (key) => {
          sessionStore.delete(key);
        }
      }
    },
    webRequest: {
      onHeadersReceived: { addListener: (fn) => { headersListener = fn; } }
    },
    tabs: {
      onUpdated: { addListener: () => {} },
      onRemoved: { addListener: (fn) => { tabRemovedListener = fn; } },
      onActivated: { addListener: () => {} },
      get: async (id) => ({ id, url: 'https://example.com/' }),
      sendMessage: () => Promise.resolve(),
      query: async () => []
    },
    action: {
      setBadgeText: async () => {},
      setBadgeBackgroundColor: async () => {},
      setBadgeTextColor: async () => {}
    },
    contextMenus: {
      removeAll: (cb) => cb && cb(),
      create: () => {},
      onClicked: { addListener: () => {} }
    },
    commands: { onCommand: { addListener: () => {} } },
    downloads: {
      onChanged: { addListener: () => {} },
      onDeterminingFilename: { addListener: (fn) => { determiningFilenameListener = fn; } },
      download: (opts, cb) => {
        const nextId = 500 + downloadCalls.length;
        downloadCalls.push({ id: nextId, opts });
        if (cb) cb(nextId);
      }
    },
    sidePanel: {
      setPanelBehavior: async (cfg) => {
        sidePanelBehaviors.push(cfg);
      }
    },
    cookies: { getAll: async () => [] },
    declarativeNetRequest: {
      updateSessionRules: async ({ removeRuleIds = [], addRules = [] }) => {
        for (const id of removeRuleIds) dnrRules.delete(id);
        for (const r of addRules) dnrRules.set(r.id, r);
      }
    }
  };

  let abortedStreamFetch = false;
  const mockFetch = async (url, init) => {
    if (url.includes('infinite-chunked')) {
      let chunkIdx = 0;
      const signal = init && init.signal;
      if (signal) {
        signal.addEventListener('abort', () => { abortedStreamFetch = true; });
      }
      return {
        ok: true,
        status: 200,
        url,
        headers: {
          get: (k) => (k.toLowerCase() === 'content-type' ? 'image/png' : null)
        },
        body: {
          getReader() {
            return {
              async read() {
                if (chunkIdx++ >= 10) return { done: true };
                return { done: false, value: new Uint8Array(4096) };
              },
              async cancel() {
                abortedStreamFetch = true;
              },
              releaseLock() {}
            };
          }
        }
      };
    }
    throw new Error('unexpected fetch: ' + url);
  };

  const swCode = fs.readFileSync(path.join(rootDir, 'src/background/service_worker.js'), 'utf8');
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
    clearTimeout: (t) => { clearedTimers++; return realClearTimeout(t); },
    fetch: mockFetch,
    chrome: chromeMock,
    importScripts: () => {},
    LuminaFormats: formats,
    LuminaStorage: storage,
    LuminaDownloadPath: downloadPath,
    LuminaAudioProtocol: audioProtocol,
    LuminaUrlCleaner: urlCleaner,
    LuminaUaPresets: uaPresets
  };
  swSandbox.globalThis = swSandbox;
  swSandbox.self = swSandbox;
  vm.createContext(swSandbox);
  vm.runInContext(swCode, swSandbox, { filename: 'service_worker.js' });

  // 1a. Concurrent onHeadersReceived on cold-started SW must await session restore once and preserve old records
  headersListener({
    tabId: 42,
    frameId: 0,
    url: 'https://cdn.example.com/new_pic.jpg',
    statusCode: 200,
    type: 'image',
    responseHeaders: [
      { name: 'Content-Type', value: 'image/jpeg' },
      { name: 'Content-Length', value: '50000' }
    ]
  });
  headersListener({
    tabId: 42,
    frameId: 1,
    url: 'https://cdn.example.com/seg_2.ts',
    statusCode: 200,
    type: 'xmlhttprequest',
    responseHeaders: [
      { name: 'Content-Type', value: 'video/mp2t' },
      { name: 'Content-Length', value: '120000' }
    ]
  });

  await new Promise((r) => setTimeout(r, 80));
  assert.equal(sessionGetCalls, 1, 'ensureTabStoreLoaded should deduplicate concurrent session loads');

  const getMediaResp = await new Promise((resolve) => {
    messageListener(
      { type: 'GET_TAB_MEDIA', tabId: 42 },
      { id: 'test-ext-id', url: 'chrome-extension://test-ext-id/src/ui/panel.html' },
      resolve
    );
  });
  assert.equal(getMediaResp.ok, true);
  assert.equal(getMediaResp.items.length, 4, 'Historical items from session must NOT be overwritten on wake-up');
  assert.equal(
    vm.runInContext('tabSegmentCount.get(42)', swSandbox),
    2,
    'tabSegmentCount must be recomputed from restored session + new segment'
  );

  // 1b. Eviction of segment items at MAX_ITEMS_PER_TAB decrements tabSegmentCount
  vm.runInContext(`
    const m = tabMediaMap.get(42);
    m.clear();
    tabSegmentCount.set(42, 0);
    // Insert a segment first so it is oldest, then fill remaining slots with large images
    upsertMedia(42, { url: 'https://cdn.example.com/evict_me.ts', category: 'stream', format: 'TS', ext: 'ts', size: 50000 });
    for (let i = 0; i < MAX_ITEMS_PER_TAB - 1; i++) {
      upsertMedia(42, { url: 'https://cdn.example.com/big_' + i + '.jpg', category: 'image', format: 'JPG', ext: 'jpg', width: 800, height: 600, size: 50000 });
    }
    // One more item should evict the oldest (evict_me.ts) and decrement tabSegmentCount back to 0
    upsertMedia(42, { url: 'https://cdn.example.com/overflow.jpg', category: 'image', format: 'JPG', ext: 'jpg', width: 800, height: 600, size: 50000 });
  `, swSandbox);
  assert.equal(
    vm.runInContext('tabSegmentCount.get(42)', swSandbox),
    0,
    'Evicting a segment at MAX_ITEMS_PER_TAB must decrement tabSegmentCount'
  );

  // 1c. tabs.onRemoved must clear pending persistTimers & broadcastTimers
  const beforeCleared = clearedTimers;
  tabRemovedListener(42);
  assert.ok(clearedTimers >= beforeCleared + 2, 'tabs.onRemoved must clearTimeout both persist and broadcast timers');

  // 1d. Sender privilege gating: content script (has sender.tab) must be rejected for privileged messages
  const contentScriptSender = {
    id: 'test-ext-id',
    tab: { id: 99, url: 'https://evil.example.com/' },
    url: 'https://evil.example.com/'
  };
  const privilegedUiSender = {
    id: 'test-ext-id',
    url: 'chrome-extension://test-ext-id/src/ui/panel.html?mode=popup'
  };
  const privilegedTypes = [
    'GET_TAB_COOKIES',
    'SET_TAB_COOKIE',
    'IMPORT_TAB_COOKIES',
    'DELETE_TAB_COOKIE',
    'SET_TAB_UA_PRESET',
    'GET_TAB_UA_PRESET',
    'CLEAR_TAB_MEDIA',
    audioProtocol.MSG.AUDIO_TAB_GET_STATE,
    audioProtocol.MSG.AUDIO_TAB_SET_BOOST,
    audioProtocol.MSG.AUDIO_TAB_RESET,
    audioProtocol.MSG.AUDIO_TAB_START_REC,
    audioProtocol.MSG.AUDIO_TAB_STOP_REC
  ];
  for (const type of privilegedTypes) {
    const denied = await new Promise((resolve) => {
      messageListener({ type, tabId: 99, url: 'https://example.com/' }, contentScriptSender, resolve);
    });
    assert.equal(denied.ok, false, `Content script must be denied privileged message: ${type}`);
  }
  const allowedCookies = await new Promise((resolve) => {
    messageListener({ type: 'GET_TAB_COOKIES', url: 'https://example.com/' }, privilegedUiSender, resolve);
  });
  assert.equal(allowedCookies.ok, true, 'Privileged extension UI page must be allowed GET_TAB_COOKIES');

  // 1e. fetchAsDataUrl streaming cap without Content-Length aborts immediately
  const streamCapRes = await vm.runInContext(
    `fetchAsDataUrl('https://cdn.example.com/infinite-chunked.png', 'https://example.com/', 6000)`,
    swSandbox
  );
  assert.equal(streamCapRes.tooLarge, true);
  assert.equal(abortedStreamFetch, true);

  // 1f. Temporary M3U8 DNR header rule install & cleanup
  const m3u8Install = await new Promise((resolve) => {
    messageListener(
      {
        type: 'INSTALL_M3U8_HEADER_RULES',
        urls: ['https://cdn1.example.com/a.ts', 'https://cdn2.example.com/b.ts', 'https://cdn1.example.com/c.ts'],
        referer: 'https://video.example.com/watch'
      },
      privilegedUiSender,
      resolve
    );
  });
  assert.equal(m3u8Install.ok, true);
  assert.equal(m3u8Install.ruleIds.length, 2, 'Should install one DNR rule per unique segment origin');
  assert.equal(dnrRules.size, 2);
  await new Promise((resolve) => {
    messageListener({ type: 'REMOVE_M3U8_HEADER_RULES', ruleIds: m3u8Install.ruleIds }, privilegedUiSender, resolve);
  });
  assert.equal(dnrRules.size, 0, 'M3U8 DNR rules must be cleaned up');

  // 1g. onDeterminingFilename locks extension download filename against Chrome .txt mis-sniffing
  assert.ok(typeof determiningFilenameListener === 'function', 'SW must register downloads.onDeterminingFilename');
  const blobDownloadUrl = 'blob:chrome-extension://test-ext-id/fake-opfs-mp4';
  const dlStart = await vm.runInContext(
    `triggerDownload(${JSON.stringify(blobDownloadUrl)}, '轻羽嗅探/site/test/001_1920x1080.mp4', false, '645fc7-h.mp4')`,
    swSandbox
  );
  let suggested = null;
  determiningFilenameListener(
    {
      id: dlStart.downloadId,
      byExtensionId: 'test-ext-id',
      url: blobDownloadUrl,
      filename: 'download.txt',
      mime: 'text/plain'
    },
    (patch) => {
      suggested = patch;
    }
  );
  assert.equal(
    suggested && suggested.filename,
    '轻羽嗅探/site/test/001_1920x1080.mp4',
    'onDeterminingFilename must override Chrome .txt mis-sniff with locked .mp4 filename'
  );
  assert.equal(suggested && suggested.conflictAction, 'uniquify');

  // Unrelated browser downloads must NOT be intercepted
  let foreignSuggested = false;
  determiningFilenameListener(
    {
      id: 99999,
      byExtensionId: '',
      url: 'https://other-site.example/doc.txt',
      filename: 'doc.txt',
      mime: 'text/plain'
    },
    () => {
      foreignSuggested = true;
    }
  );
  assert.equal(foreignSuggested, false, 'onDeterminingFilename must never interfere with non-extension downloads');

  // 1h. Action icon defaults to opening full-height Side Panel
  assert.equal(storage.DEFAULT_SETTINGS.openSidePanelOnClick, true, 'openSidePanelOnClick must default to true');
  assert.ok(
    sidePanelBehaviors.some((b) => b && b.openPanelOnActionClick === true),
    'SW startup must enable openPanelOnActionClick: true by default'
  );
}
console.log('Service Worker race lock, sender gating & streaming cap assertions: OK');

// ============================================================================
// 2. P0-2 & P1-8: FFmpeg command injection defense & M3U8 encrypted initMap,
//    fail-fast abort, memory cap
// ============================================================================
console.log('\n=== 2. Testing FFmpeg injection defense & M3U8 hardening ===');

{
  // 2a. Reject control chars, newlines, and non-http schemes
  assert.throws(() => m3u8.buildFfmpegCommand('https://cdn.example.com/a.m3u8\nrm -rf /', 'v'));
  assert.throws(() => m3u8.buildFfmpegCommand('https://cdn.example.com/a.m3u8\r\ncalc', 'v'));
  assert.throws(() => m3u8.buildFfmpegCommand('file:///etc/passwd', 'v'));
  assert.throws(() => m3u8.buildFfmpegCommand('javascript:alert(1)', 'v'));

  // 2b. Shell metacharacters in URL and filename must be encoded/sanitized
  const cmd = m3u8.buildFfmpegCommand(
    'https://cdn.example.com/play.m3u8?a="quoted"&b=$(whoami)&c=`id`&d=\\x',
    'evil";$(rm -rf /)`id`.mp4'
  );
  assert.ok(!cmd.includes('$(whoami)'));
  assert.ok(!cmd.includes('`id`'));
  assert.ok(cmd.includes('%22') && cmd.includes('%24') && cmd.includes('%60') && cmd.includes('%5C'));
  // Exactly 4 double quotes total (two around URL, two around output filename)
  assert.equal((cmd.match(/"/g) || []).length, 4);
  assert.ok(!cmd.includes('$(rm'));

  // 2c. Encrypted #EXT-X-MAP when #EXT-X-KEY precedes #EXT-X-MAP
  const encInitPlaylist = `#EXTM3U
#EXT-X-VERSION:7
#EXT-X-MEDIA-SEQUENCE:5
#EXT-X-KEY:METHOD=AES-128,URI="https://cdn.example.com/enc.key",IV=0x00000000000000000000000000000005
#EXT-X-MAP:URI="init.mp4"
#EXTINF:4.0,
seg_5.m4s
#EXT-X-ENDLIST`;
  const parsedEnc = m3u8.parseM3u8(encInitPlaylist, 'https://cdn.example.com/hls/index.m3u8');
  assert.equal(parsedEnc.initMapUrl, 'https://cdn.example.com/hls/init.mp4');
  assert.equal(parsedEnc.initMapKey?.method, 'AES-128');
  assert.equal(parsedEnc.initMapKey?.uri, 'https://cdn.example.com/enc.key');
  assert.equal(parsedEnc.initMapSeq, 5);

  // 2d. Fail-fast abort on worker error & memory cap enforcement
  const origFetch = globalThis.fetch;
  try {
    let inFlightAborted = false;
    globalThis.fetch = (url, opts) => {
      if (url.endsWith('seg_fail.ts')) {
        return Promise.resolve({ ok: false, status: 403 });
      }
      return new Promise((_resolve, reject) => {
        if (opts && opts.signal) {
          opts.signal.addEventListener('abort', () => {
            inFlightAborted = true;
            reject(new Error('Aborted'));
          });
        }
      });
    };
    const parsedFail = {
      type: 'media',
      baseUrl: 'https://cdn.example.com/index.m3u8',
      initMapUrl: '',
      segments: [
        { url: 'https://cdn.example.com/seg_fail.ts', seq: 0, key: null },
        { url: 'https://cdn.example.com/seg_slow.ts', seq: 1, key: null }
      ],
      encrypted: false,
      encryptionMethod: 'NONE'
    };
    await assert.rejects(
      () => m3u8.downloadAndMergeM3u8(parsedFail, { concurrency: 2 }),
      /HTTP 403/
    );
    assert.equal(inFlightAborted, true, 'Failure in one worker must abort other in-flight segment fetches');

    // Memory cap check
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new Uint8Array(2048).buffer
    });
    const parsedCap = {
      type: 'media',
      baseUrl: 'https://cdn.example.com/index.m3u8',
      initMapUrl: '',
      segments: [
        { url: 'https://cdn.example.com/s1.ts', seq: 0, key: null },
        { url: 'https://cdn.example.com/s2.ts', seq: 1, key: null }
      ],
      encrypted: false,
      encryptionMethod: 'NONE'
    };
    await assert.rejects(
      () => m3u8.downloadAndMergeM3u8(parsedCap, { concurrency: 1, maxTotalBytes: 3000 }),
      /内存上限/
    );
  } finally {
    globalThis.fetch = origFetch;
  }
}
console.log('FFmpeg injection defense & M3U8 hardening assertions: OK');

// ============================================================================
// 3. P1-5: URL Cleaner protections, UTF-8 Base64 decode & qq_mail/unwrap fix
// ============================================================================
console.log('\n=== 3. Testing URL cleaner & redirect unwrapper fixes ===');

{
  // 3a. share_token protected & xsec_source preserved
  const xhsUrl = 'https://www.xiaohongshu.com/explore/123?xsec_token=abc&xsec_source=pc_feed&share_token=tok999&utm_source=test';
  const cleanedXhs = urlCleaner.cleanTrackingUrl(xhsUrl);
  assert.ok(cleanedXhs.url.includes('xsec_token=abc'));
  assert.ok(cleanedXhs.url.includes('xsec_source=pc_feed'));
  assert.ok(cleanedXhs.url.includes('share_token=tok999'));
  assert.ok(!cleanedXhs.url.includes('utm_source='));

  // 3b. Code hosting sites keep `ref`, non-code sites strip `ref`
  const ghUrl = 'https://github.com/org/repo/blob/main/file.js?ref=v1.2.3&utm_medium=social';
  const cleanedGh = urlCleaner.cleanTrackingUrl(ghUrl);
  assert.ok(cleanedGh.url.includes('ref=v1.2.3'), 'github.com must preserve ref param');
  assert.ok(!cleanedGh.url.includes('utm_medium'));

  const glUrl = 'https://gitlab.com/org/repo/-/raw/main/a.txt?ref=release-2';
  assert.equal(urlCleaner.cleanTrackingUrl(glUrl).url, glUrl);

  const giteeUrl = 'https://gitee.com/org/repo/raw/master/a.txt?ref=dev';
  assert.equal(urlCleaner.cleanTrackingUrl(giteeUrl).url, giteeUrl);

  const codebergUrl = 'https://codeberg.org/org/repo/src/file?ref=main';
  assert.equal(urlCleaner.cleanTrackingUrl(codebergUrl).url, codebergUrl);

  const blogUrl = 'https://blog.example.com/post?ref=twitter&id=10';
  const cleanedBlog = urlCleaner.cleanTrackingUrl(blogUrl);
  assert.ok(!cleanedBlog.url.includes('ref=twitter'), 'Non-code hosting site should still strip ref');
  assert.ok(cleanedBlog.url.includes('id=10'));

  // 3c. UTF-8 multibyte Base64 URL decode (no Latin-1 mojibake)
  const utf8Target = 'https://example.com/文章/测试?q=轻羽嗅探';
  const b64Utf8 = Buffer.from(utf8Target, 'utf8').toString('base64');
  const wrappedB64 = `https://link.zhihu.com/?target=${encodeURIComponent(b64Utf8)}`;
  const unwrappedUtf8 = urlCleaner.unwrapRedirectUrl(wrappedB64);
  assert.equal(unwrappedUtf8, utf8Target, 'Base64 UTF-8 URL must decode without mojibake');

  // 3d. qq_mail login page gourl must NOT be unwrapped, while redirect path MUST unwrap
  const qqLogin = 'https://mail.qq.com/cgi-bin/loginpage?gourl=https%3A%2F%2Fmail.qq.com%2Fcgi-bin%2Fframe_html';
  assert.equal(urlCleaner.unwrapRedirectUrlDetail(qqLogin).unwrapped, false);

  const qqRedirect = 'https://mail.qq.com/cgi-bin/readtemplate?gourl=https%3A%2F%2Fexample.com%2Fdoc';
  assert.equal(urlCleaner.unwrapRedirectUrl(qqRedirect), 'https://example.com/doc');

  // 3e. unwrapSingleHop `continue` does not shadow subsequent same-host rule
  // qq_mail has params:['gourl']; qq_mail_template has params:['gourl','url','target'].
  // If gourl is invalid/non-URL on readtemplate, qq_mail_template should still match `url` param!
  const qqFallback = 'https://mail.qq.com/cgi-bin/readtemplate?gourl=not_a_url&url=https%3A%2F%2Fexample.org%2Fok';
  assert.equal(urlCleaner.unwrapRedirectUrl(qqFallback), 'https://example.org/ok');
}
console.log('URL cleaner & redirect unwrapper fix assertions: OK');

// ============================================================================
// 4. P1-6 & P2-10: Offscreen streaming cap, SVGA Zlib Bomb cap, glTF OOB index
// ============================================================================
console.log('\n=== 4. Testing Offscreen streaming cap, SVGA Zlib Bomb & glTF OOB index ===');

{
  // 4a. Offscreen fetchMediaToBlobUrl streaming cap without Content-Length
  let streamAborted = false;
  const hub = audioRecorder.createAudioHubManager({
    fetch: async (_url, init) => {
      if (init && init.signal) {
        init.signal.addEventListener('abort', () => { streamAborted = true; });
      }
      let sent = 0;
      return {
        ok: true,
        status: 200,
        url: 'https://cdn.example.com/live.ts',
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'video/mp2t' : null) },
        body: {
          getReader() {
            return {
              async read() {
                if (sent++ >= 10) return { done: true };
                return { done: false, value: new Uint8Array(2048) };
              },
              async cancel() { streamAborted = true; },
              releaseLock() {}
            };
          }
        }
      };
    },
    Blob,
    createObjectURL: () => 'blob:mock',
    revokeObjectURL: () => {}
  });
  const offRes = await hub.fetchMediaToBlobUrl({
    url: 'https://cdn.example.com/live.ts',
    maxBytes: 4096
  });
  assert.equal(offRes.ok, false);
  assert.equal(offRes.tooLarge, true);
  assert.equal(streamAborted, true);

  // 4b. SVGA DecompressionStream bomb cap
  if (typeof DecompressionStream === 'function') {
    const bigZeros = Buffer.alloc(256 * 1024, 0x41);
    const compressed = zlib.deflateSync(bigZeros);
    await assert.rejects(
      () => assetPreviewer.decompressSvgaBytes(new Uint8Array(compressed), 32 * 1024),
      /安全上限/
    );
  }

  // 4c. glTF out-of-bounds triangle indices must be dropped instead of causing NaN
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]); // 3 vertices (0, 1, 2)
  const indices = new Uint16Array([0, 1, 2, 0, 1, 999]); // 1 valid tri + 1 OOB tri
  const bin = new Uint8Array(positions.byteLength + indices.byteLength);
  bin.set(new Uint8Array(positions.buffer), 0);
  bin.set(new Uint8Array(indices.buffer), positions.byteLength);
  const gltf = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.byteLength, uri: 'data:application/octet-stream;base64,' + Buffer.from(bin).toString('base64') }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: indices.byteLength }
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5123, count: 6, type: 'SCALAR' }
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 4 }] }]
  };
  const gltfRes = assetPreviewer.parseGltfJsonSummary(gltf);
  assert.equal(gltfRes.valid, true);
  assert.equal(gltfRes.geometry.indices.length, 3, 'Out-of-bounds triangle (idx 999) must be discarded');
}
console.log('Offscreen streaming cap, SVGA Zlib Bomb & glTF OOB index assertions: OK');

// ============================================================================
// 5. P1-7: UA spoof on Navigator.prototype & main_world_hook compatibility
// ============================================================================
console.log('\n=== 5. Testing UA prototype spoofing & main_world_hook compatibility ===');

{
  // 5a. Navigator.prototype override & clean restore
  class FakeNavigator {}
  Object.defineProperties(FakeNavigator.prototype, {
    userAgent: { get() { return 'NativeUA/1.0'; }, configurable: true, enumerable: true },
    appVersion: { get() { return '1.0'; }, configurable: true, enumerable: true },
    platform: { get() { return 'Win32'; }, configurable: true, enumerable: true },
    vendor: { get() { return 'Google Inc.'; }, configurable: true, enumerable: true },
    maxTouchPoints: { get() { return 0; }, configurable: true, enumerable: true }
  });
  const fakeNav = new FakeNavigator();
  const listeners = [];
  const uaSandbox = {
    Navigator: FakeNavigator,
    navigator: fakeNav,
    window: {
      name: '',
      sessionStorage: {
        getItem: (k) => (k === '__LUMINA_UA_SPOOF__' ? 'iphone_safari' : null),
        removeItem: () => {}
      },
      addEventListener: (ev, fn) => listeners.push({ ev, fn })
    }
  };
  uaSandbox.window.window = uaSandbox.window;
  uaSandbox.globalThis = uaSandbox;
  vm.createContext(uaSandbox);
  const uaCode = fs.readFileSync(path.join(rootDir, 'src/content/ua_spoof_main.js'), 'utf8');
  vm.runInContext(uaCode, uaSandbox, { filename: 'ua_spoof_main.js' });

  assert.ok(fakeNav.userAgent.includes('iPhone'), 'Spoofed UA should be active');
  assert.equal(
    Object.prototype.hasOwnProperty.call(fakeNav, 'userAgent'),
    false,
    'Spoof must live on Navigator.prototype, not as own property on navigator'
  );

  // Restore to default via bridge message
  const msgHandler = listeners.find((l) => l.ev === 'message');
  msgHandler.fn({
    source: uaSandbox.window,
    data: { channel: '__LUMINA_SNIFFER_BRIDGE__', direction: 'to-main', kind: 'UA_SPOOF_PRESET', payload: 'default' }
  });
  assert.equal(fakeNav.userAgent, 'NativeUA/1.0', 'Original Navigator.prototype descriptor must be restored');
  assert.equal(Object.prototype.hasOwnProperty.call(fakeNav, 'userAgent'), false);

  // 5b. main_world_hook.js: cleanClipboard=false, form <input> select, editable Ctrl+S
  class FakeEventTarget {
    constructor(tagName = '') {
      this.tagName = tagName;
      this._listeners = new Map();
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
  }
  const win = new FakeEventTarget('WINDOW');
  const doc = { documentElement: {}, body: {}, activeElement: null };
  const hookSandbox = {
    EventTarget: FakeEventTarget,
    window: win,
    document: doc,
    URL,
    location: { href: 'https://example.com/' }
  };
  hookSandbox.window.window = win;
  hookSandbox.window.postMessage = () => {};
  hookSandbox.globalThis = hookSandbox;
  vm.createContext(hookSandbox);
  const hookCode = fs.readFileSync(path.join(rootDir, 'src/content/main_world_hook.js'), 'utf8');
  vm.runInContext(hookCode, hookSandbox, { filename: 'main_world_hook.js' });

  // Activate unlock rule with cleanClipboard: false, aggressive: true
  const bridgeListener = win._listeners.get('message')[0];
  bridgeListener({
    source: win,
    data: {
      channel: '__LUMINA_SNIFFER_BRIDGE__',
      direction: 'to-main',
      kind: 'UNLOCK_RULE',
      payload: { enabled: true, copy: true, selection: true, cleanClipboard: false, aggressive: true }
    }
  });

  // copy event with cleanClipboard: false must NOT call stopImmediatePropagation
  let copyStopped = false;
  const copyGuard = win._listeners.get('copy')[0];
  copyGuard({ stopImmediatePropagation: () => { copyStopped = true; } });
  assert.equal(copyStopped, false, 'copy event should not stopImmediatePropagation when cleanClipboard is false');

  // <input> select listener must NOT be blocked in aggressive mode
  const inputEl = new FakeEventTarget('INPUT');
  const userSelectFn = () => {};
  inputEl.addEventListener('select', userSelectFn);
  assert.equal((inputEl._listeners.get('select') || []).length, 1, 'Aggressive mode must not block <input> select event');

  // Ctrl+S inside editable element must NOT call stopImmediatePropagation
  let saveStopped = false;
  const keydownGuard = win._listeners.get('keydown')[0];
  keydownGuard({
    ctrlKey: true,
    key: 's',
    target: { tagName: 'TEXTAREA', isContentEditable: false },
    stopImmediatePropagation: () => { saveStopped = true; }
  });
  assert.equal(saveStopped, false, 'Ctrl+S inside editable textarea should pass through to page editor');
}
console.log('UA prototype spoofing & main_world_hook compatibility assertions: OK');

// ============================================================================
// 6. P1-4, P2-9, P2-12: media_scanner.js, page_editor.js, pack_chrome.py, .gitignore
// ============================================================================
console.log('\n=== 6. Testing media_scanner, page_editor, pack_chrome.py & .gitignore ===');

{
  // 6a. media_scanner.js static checks for WeakSet, incremental observer & canvas snapshot guard
  const scannerSrc = fs.readFileSync(path.join(rootDir, 'src/content/media_scanner.js'), 'utf8');
  assert.ok(scannerSrc.includes('new WeakSet()'), 'media_scanner.js must use WeakSet');
  assert.ok(scannerSrc.includes('capturedCanvases'), 'media_scanner.js must guard repeated canvas snapshots');
  assert.ok(scannerSrc.includes('pendingAddedRoots') && scannerSrc.includes('pendingAttrElements'), 'media_scanner.js must use incremental mutation queues');

  // 6b. page_editor.js: `$&` / `$$` literal replacement & keydown listener cleanup
  const editorSrc = fs.readFileSync(path.join(rootDir, 'src/content/page_editor.js'), 'utf8');
  assert.ok(
    editorSrc.includes("text.replace(re, () => String(replaceStr || ''))"),
    'findAndReplaceText must use callback replacement to avoid $&/$$ expansion'
  );
  assert.ok(
    editorSrc.includes("document.removeEventListener('keydown', onEditorKeyDown, true)"),
    'setPickerMode(false) must remove keydown listener'
  );

  // 6c. pack_chrome.py rmtree cleanup & .gitignore ignoring dist/*.pem
  const packSrc = fs.readFileSync(path.join(rootDir, 'pack_chrome.py'), 'utf8');
  assert.ok(packSrc.includes('shutil.rmtree(stage_dir, ignore_errors=True)'), 'pack_chrome.py must clean stage_dir before copying');

  const gitignorePath = path.join(rootDir, '.gitignore');
  assert.ok(fs.existsSync(gitignorePath), '.gitignore must exist');
  const gitignoreSrc = fs.readFileSync(gitignorePath, 'utf8');
  assert.ok(gitignoreSrc.includes('dist/*.pem'), '.gitignore must ignore dist/*.pem');
}
console.log('media_scanner, page_editor, pack_chrome.py & .gitignore assertions: OK');

// ============================================================================
// 7. v1.2.6: MediaSource Blob -> M3U8/Video/MPD auto-linking & Toast wrapping
// ============================================================================
console.log('\n=== 7. Testing MediaSource Blob stream resolver & Toast wrapping ===');

{
  const blobVideo = {
    key: 'blob:https://video.example.com/111',
    url: 'blob:https://video.example.com/111',
    category: 'video',
    format: 'BLOB',
    width: 1920,
    height: 1080,
    duration: 1005,
    frameId: 0,
    updatedAt: 10000
  };
  const adM3u8 = {
    key: 'https://ads.example.com/preroll/ad.m3u8',
    url: 'https://ads.example.com/preroll/ad.m3u8',
    category: 'stream',
    format: 'M3U8',
    size: 400,
    frameId: 0,
    updatedAt: 9500
  };
  const mainM3u8 = {
    key: 'https://cdn.example.com/hls/1080p/index.m3u8',
    url: 'https://cdn.example.com/hls/1080p/index.m3u8',
    category: 'stream',
    format: 'M3U8',
    size: 32150,
    frameId: 0,
    updatedAt: 9900
  };
  const tsSeg = {
    key: 'https://cdn.example.com/hls/seg_01.ts',
    url: 'https://cdn.example.com/hls/seg_01.ts',
    category: 'stream',
    format: 'TS',
    isSegment: true,
    frameId: 0,
    updatedAt: 9950
  };
  const directMp4 = {
    key: 'https://cdn.example.com/video/full.mp4',
    url: 'https://cdn.example.com/video/full.mp4',
    category: 'video',
    format: 'MP4',
    size: 5_000_000,
    frameId: 0,
    updatedAt: 9920
  };
  const dashMpd = {
    key: 'https://cdn.example.com/dash/manifest.mpd',
    url: 'https://cdn.example.com/dash/manifest.mpd',
    category: 'stream',
    format: 'MPD',
    size: 4200,
    frameId: 0,
    updatedAt: 9910
  };

  // 7a. Prefer main M3U8 over ad M3U8, segments, and direct video
  const pickM3u8 = m3u8.resolveRelatedStreamForBlob(blobVideo, [blobVideo, tsSeg, adM3u8, directMp4, mainM3u8]);
  assert.equal(pickM3u8?.kind, 'm3u8');
  assert.equal(pickM3u8?.item.url, mainM3u8.url, 'Must pick main M3U8 playlist over ad playlist or segment');

  // 7b. Fallback to direct HTTP MP4 when no M3U8 exists
  const pickVideo = m3u8.resolveRelatedStreamForBlob(blobVideo, [blobVideo, tsSeg, directMp4, dashMpd]);
  assert.equal(pickVideo?.kind, 'video');
  assert.equal(pickVideo?.item.url, directMp4.url);

  // 7c. Fallback to MPD when neither M3U8 nor direct HTTP video exists
  const pickMpd = m3u8.resolveRelatedStreamForBlob(blobVideo, [blobVideo, tsSeg, dashMpd]);
  assert.equal(pickMpd?.kind, 'mpd');
  assert.equal(pickMpd?.item.url, dashMpd.url);

  // 7d. Image blob must NOT be treated as MediaSource stream candidate
  const imgBlob = { key: 'blob:https://site.com/pic', url: 'blob:https://site.com/pic', category: 'image', format: 'PNG' };
  assert.equal(m3u8.isMediaSourceBlobCandidate(imgBlob), false);
  assert.equal(m3u8.resolveRelatedStreamForBlob(imgBlob, [imgBlob, mainM3u8]), null);

  // 7e. No candidates returns null cleanly
  assert.equal(m3u8.resolveRelatedStreamForBlob(blobVideo, [blobVideo, tsSeg]), null);

  // 7f. panel.css .toast-banner must wrap text cleanly and cap width to avoid clipping
  const panelCss = fs.readFileSync(path.join(rootDir, 'src/ui/panel.css'), 'utf8');
  const toastBlock = panelCss.match(/\.toast-banner\s*\{[\s\S]*?\}/);
  assert.ok(toastBlock, '.toast-banner CSS rule must exist');
  assert.ok(toastBlock[0].includes('max-width: calc(100% - 24px)'), '.toast-banner must cap max-width inside popup/panel');
  assert.ok(toastBlock[0].includes('white-space: normal'), '.toast-banner must wrap long messages instead of clipping');
  assert.equal(toastBlock[0].includes('white-space: nowrap'), false, '.toast-banner must not force nowrap');
  assert.ok(panelCss.includes('.unlock-deck.collapsed .unlock-chips'), 'Unused unlock chips must collapse by default');
  assert.ok(panelCss.includes('.bg-job-meta') && panelCss.includes('text-overflow: ellipsis;'), 'Background job meta should stay compact single-line with ellipsis');
}
console.log('MediaSource Blob stream resolver & Toast wrapping assertions: OK');

// ============================================================================
// 8. v1.2.7: OPFS Disk-Streaming M3U8 Merge (>512MB), Retry, Cleanup & Offscreen BG Job
// ============================================================================
console.log('\n=== 8. Testing OPFS disk-streaming M3U8 merge, transient retry & Offscreen BG jobs ===');

{
  const origFetch = globalThis.fetch;
  try {
    // 8a. Mock OPFS directory verifying strict ordered writes across 24 out-of-order segments + initMap
    const opfsFiles = new Map();
    const removedFiles = [];
    const mockOpfsRoot = {
      async getFileHandle(name) {
        const chunks = [];
        const rec = { name, chunks, closed: false, aborted: false };
        opfsFiles.set(name, rec);
        return {
          async createWritable() {
            return {
              async write(buf) {
                chunks.push(Buffer.from(buf));
              },
              async close() {
                rec.closed = true;
              },
              async abort() {
                rec.aborted = true;
              }
            };
          },
          async getFile() {
            // Simulate real browser OPFS File whose .type is empty string ""
            return new Blob(chunks, { type: '' });
          }
        };
      },
      async removeEntry(name) {
        removedFiles.push(name);
        opfsFiles.delete(name);
      }
    };

    const segCount = 24;
    let flakyAttempt = 0;
    globalThis.fetch = async (url) => {
      if (url.endsWith('init.mp4')) {
        return { ok: true, status: 200, arrayBuffer: async () => Uint8Array.from([0xaa, 0xbb]).buffer };
      }
      const m = url.match(/seg_(\d+)\.m4s$/);
      const idx = Number(m[1]);
      // Segment 3 fails once with HTTP 503 to verify automatic transient retry
      if (idx === 3 && flakyAttempt++ === 0) {
        return { ok: false, status: 503 };
      }
      // Introduce deliberate out-of-order delays (earlier segments slower than later ones)
      const delay = idx === 0 ? 35 : idx % 4 === 0 ? 18 : 2;
      await new Promise((r) => setTimeout(r, delay));
      return { ok: true, status: 200, arrayBuffer: async () => Uint8Array.from([idx, idx + 100]).buffer };
    };

    const parsedOpfs = {
      type: 'media',
      baseUrl: 'https://cdn.example.com/hls/index.m3u8',
      initMapUrl: 'https://cdn.example.com/hls/init.mp4',
      segments: Array.from({ length: segCount }, (_, i) => ({
        url: `https://cdn.example.com/hls/seg_${i}.m4s`,
        seq: i,
        key: null
      })),
      encrypted: false,
      encryptionMethod: 'NONE'
    };

    const opfsRes = await m3u8.downloadAndMergeM3u8(parsedOpfs, {
      concurrency: 6,
      useOpfs: true,
      getOpfsRoot: async () => mockOpfsRoot,
      skipDnrRules: true
    });

    assert.equal(opfsRes.storageMode, 'opfs', 'Must use OPFS disk-streaming mode when available');
    assert.equal(opfsRes.ext, 'mp4');
    assert.equal(opfsRes.blob.type, 'video/mp4', 'OPFS merged output must carry explicit video/mp4 MIME type (never empty)');
    assert.ok(opfsRes.opfsFileName.startsWith('lumina_m3u8_') && opfsRes.opfsFileName.endsWith('.mp4'), 'OPFS temp file must end with .mp4');
    assert.ok(m3u8.DEFAULT_MAX_DISK_MERGE_BYTES >= 4 * 1024 * 1024 * 1024, 'Disk streaming ceiling must exceed 512MB (multi-GB)');
    assert.equal(flakyAttempt, 2, 'Transient HTTP 503 segment must be retried automatically');

    const writtenBytes = new Uint8Array(await opfsRes.blob.arrayBuffer());
    assert.equal(writtenBytes.length, 2 + segCount * 2);
    assert.equal(writtenBytes[0], 0xaa);
    assert.equal(writtenBytes[1], 0xbb);
    for (let i = 0; i < segCount; i++) {
      assert.equal(writtenBytes[2 + i * 2], i, `Segment ${i} must be written in strict sequential order`);
      assert.equal(writtenBytes[2 + i * 2 + 1], i + 100);
    }

    // Cleanup helper deletes OPFS temp file
    const cleaned = await m3u8.removeOpfsTempFile(opfsRes.opfsFileName, async () => mockOpfsRoot);
    assert.equal(cleaned, true);
    assert.ok(removedFiles.includes(opfsRes.opfsFileName));

    // 8b. Aborted OPFS job must immediately remove partial temp file (zero disk leak)
    const abortCtrl = new AbortController();
    globalThis.fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        if (init && init.signal) {
          init.signal.addEventListener('abort', () => reject(new Error('Aborted')));
        }
        setTimeout(() => abortCtrl.abort(), 15);
      });
    await assert.rejects(
      () =>
        m3u8.downloadAndMergeM3u8(
          {
            type: 'media',
            baseUrl: 'https://cdn.example.com/hls/a.m3u8',
            initMapUrl: '',
            segments: [{ url: 'https://cdn.example.com/hls/s0.ts', seq: 0, key: null }],
            encrypted: false,
            encryptionMethod: 'NONE'
          },
          { signal: abortCtrl.signal, useOpfs: true, getOpfsRoot: async () => mockOpfsRoot, skipDnrRules: true }
        ),
      /取消/
    );
    assert.equal(opfsFiles.size, 0, 'Aborted OPFS merge must delete partial temp file');

    // 8c. Offscreen hub OFFSCREEN_M3U8_START returns immediately & emits READY event asynchronously
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer
    });
    const emittedEvents = [];
    const revokedUrls = [];
    const offscreenHub = audioRecorder.createAudioHubManager({
      Blob,
      createObjectURL: () => 'blob:chrome-extension://test/m3u8-ready-1',
      revokeObjectURL: (u) => revokedUrls.push(u),
      sendRuntimeMessage: (payload) => {
        emittedEvents.push(payload);
        return Promise.resolve();
      }
    });
    const startAck = await offscreenHub.handleMessage({
      type: audioProtocol.MSG.OFFSCREEN_M3U8_START,
      jobId: 'job_bg_test_1',
      parsed: {
        type: 'media',
        baseUrl: 'https://cdn.example.com/bg.m3u8',
        initMapUrl: '',
        segments: [
          { url: 'https://cdn.example.com/s0.ts', seq: 0, key: null },
          { url: 'https://cdn.example.com/s1.ts', seq: 1, key: null }
        ],
        encrypted: false,
        encryptionMethod: 'NONE'
      }
    });
    assert.equal(startAck.ok, true, 'OFFSCREEN_M3U8_START must acknowledge immediately');

    // Wait briefly for background job completion
    for (let t = 0; t < 40 && !emittedEvents.some((e) => e.type === audioProtocol.MSG.M3U8_JOB_READY); t++) {
      await new Promise((r) => setTimeout(r, 15));
    }
    const readyEv = emittedEvents.find((e) => e.type === audioProtocol.MSG.M3U8_JOB_READY);
    assert.ok(readyEv, 'Offscreen background job must emit M3U8_JOB_READY when finished');
    assert.equal(readyEv.jobId, 'job_bg_test_1');
    assert.equal(readyEv.blobUrl, 'blob:chrome-extension://test/m3u8-ready-1');
    assert.equal(readyEv.totalBytes, 8);

    // Cleanup command revokes blobUrl cleanly
    await offscreenHub.handleMessage({
      type: audioProtocol.MSG.OFFSCREEN_M3U8_CLEANUP,
      blobUrl: readyEv.blobUrl
    });
    assert.ok(revokedUrls.includes('blob:chrome-extension://test/m3u8-ready-1'));
  } finally {
    globalThis.fetch = origFetch;
  }
}
console.log('OPFS disk-streaming M3U8 merge, transient retry & Offscreen BG job assertions: OK');

// ============================================================================
// 9. v1.2.10: Panel Preview Anti-Hotlink DNR, Hover Video Autoplay & Blob Download
// ============================================================================
console.log('\n=== 9. Testing v1.2.10 preview DNR rules, hover autoplay & Blob hover download ===');

{
  assert.equal(storage.DEFAULT_SETTINGS.hoverAutoplayVideo, true, 'hoverAutoplayVideo must default to true');
  assert.equal(storage.DEFAULT_SETTINGS.showHoverDownload, true, 'showHoverDownload must default to true');

  const dnrRules = new Map();
  let messageListener = null;
  let storedSettings = null;
  const tabMessages = [];
  const downloadCalls = [];

  const chromeMock = {
    runtime: {
      id: 'test-ext-id',
      getURL: (p) => `chrome-extension://test-ext-id/${p}`,
      onMessage: { addListener: (fn) => { messageListener = fn; } },
      onInstalled: { addListener: () => {} },
      onStartup: { addListener: () => {} },
      sendMessage: async (msg) => {
        if (msg && msg.type === audioProtocol.MSG.OFFSCREEN_FETCH_TO_BLOB) {
          return { ok: true, blobUrl: 'blob:chrome-extension://test-ext-id/vid-1', mime: 'video/mp4', size: 9400000 };
        }
        return { ok: true };
      }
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
      get: async (id) => ({ id, url: 'https://www.douyin.com/', title: '抖音测试' }),
      sendMessage: async (tabId, msg) => {
        tabMessages.push({ tabId, msg });
      },
      query: async () => [{ id: 77, url: 'https://www.douyin.com/', title: '抖音测试' }]
    },
    action: {
      setBadgeText: async () => {},
      setBadgeBackgroundColor: async () => {},
      setBadgeTextColor: async () => {}
    },
    contextMenus: {
      removeAll: (cb) => cb && cb(),
      create: () => {},
      onClicked: { addListener: () => {} }
    },
    commands: { onCommand: { addListener: () => {} } },
    downloads: {
      onChanged: { addListener: () => {} },
      onDeterminingFilename: { addListener: () => {} },
      download: (opts, cb) => {
        const id = 800 + downloadCalls.length;
        downloadCalls.push({ id, opts });
        if (cb) cb(id);
      }
    },
    offscreen: {
      hasDocument: async () => true,
      createDocument: async () => {}
    },
    sidePanel: { setPanelBehavior: async () => {} },
    cookies: { getAll: async () => [] },
    declarativeNetRequest: {
      getSessionRules: async () => Array.from(dnrRules.values()),
      updateSessionRules: async ({ removeRuleIds = [], addRules = [] }) => {
        for (const id of removeRuleIds) dnrRules.delete(id);
        for (const r of addRules) dnrRules.set(r.id, r);
      }
    }
  };

  const swCode = fs.readFileSync(path.join(rootDir, 'src/background/service_worker.js'), 'utf8');
  const storageCode = fs.readFileSync(path.join(rootDir, 'src/shared/storage.js'), 'utf8');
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
    fetch: async () => ({ ok: true, status: 200, headers: { get: () => 'video/mp4' }, arrayBuffer: async () => new ArrayBuffer(16) }),
    chrome: chromeMock,
    importScripts: () => {},
    LuminaFormats: formats,
    LuminaStorage: storage,
    LuminaDownloadPath: downloadPath,
    LuminaAudioProtocol: audioProtocol,
    LuminaUrlCleaner: urlCleaner,
    LuminaUaPresets: uaPresets
  };
  swSandbox.globalThis = swSandbox;
  swSandbox.self = swSandbox;
  vm.createContext(swSandbox);
  vm.runInContext(storageCode, swSandbox, { filename: 'storage.js' });
  vm.runInContext(swCode, swSandbox, { filename: 'service_worker.js' });

  const uiSender = { id: 'test-ext-id', url: 'chrome-extension://test-ext-id/src/ui/panel.html?mode=sidepanel' };
  const contentSender = { id: 'test-ext-id', tab: { id: 77, url: 'https://www.douyin.com/', title: '抖音测试' }, url: 'https://www.douyin.com/' };

  // 9a. SYNC_PREVIEW_REFERER_RULES must be privileged (denied to content scripts)
  const deniedSync = await new Promise((resolve) => {
    messageListener(
      { type: 'SYNC_PREVIEW_REFERER_RULES', tabUrl: 'https://www.douyin.com/', urls: ['https://v26-web-prime.douyinvod.com/a.mp4'] },
      contentSender,
      resolve
    );
  });
  assert.equal(deniedSync.ok, false, 'Content scripts must not install preview DNR rules');

  // 9b. Privileged UI installs preview DNR rules scoped strictly to tabIds: [-1] with Referer + Origin removal
  const syncRes = await new Promise((resolve) => {
    messageListener(
      {
        type: 'SYNC_PREVIEW_REFERER_RULES',
        tabUrl: 'https://www.douyin.com/discover',
        urls: [
          'https://v26-web-prime.douyinvod.com/video/1.mp4',
          'https://v26-web-prime.douyinvod.com/video/2.mp4',
          'https://p3-sign.douyinpic.com/cover.webp'
        ]
      },
      uiSender,
      resolve
    );
  });
  assert.equal(syncRes.ok, true);
  assert.equal(syncRes.count, 2, 'Should deduplicate preview DNR rules per unique media origin');
  assert.equal(dnrRules.size, 2);
  for (const rule of dnrRules.values()) {
    assert.ok(rule.id >= 90000 && rule.id <= 90999, 'Preview DNR rule IDs must stay in 90000..90999');
    assert.deepEqual(Array.from(rule.condition.tabIds), [-1], 'Preview DNR rules must strictly target extension UI (tabIds: [-1])');
    assert.deepEqual(Array.from(rule.condition.resourceTypes), ['image', 'media']);
    const refHdr = rule.action.requestHeaders.find((h) => h.header === 'Referer');
    const orgHdr = rule.action.requestHeaders.find((h) => h.header === 'Origin');
    assert.equal(refHdr && refHdr.value, 'https://www.douyin.com/');
    assert.equal(orgHdr && orgHdr.operation, 'remove');
  }
  const clearPreviewRes = await new Promise((resolve) => {
    messageListener({ type: 'CLEAR_PREVIEW_REFERER_RULES' }, uiSender, resolve);
  });
  assert.equal(clearPreviewRes.ok, true);
  assert.equal(dnrRules.size, 0, 'CLEAR_PREVIEW_REFERER_RULES must remove all preview DNR rules');

  // 9c. RESOLVE_HOVER_VIDEO_DOWNLOAD matches best captured MP4 for hovered blob: <video> in same tab
  vm.runInContext(`
    upsertMedia(77, {
      url: 'https://v26-web-prime.douyinvod.com/clip_bg.mp4',
      category: 'video',
      format: 'MP4',
      ext: 'mp4',
      width: 720,
      height: 1280,
      duration: 15,
      size: 4200000,
      isPlaying: false
    });
    upsertMedia(77, {
      url: 'https://v26-web-prime.douyinvod.com/clip_active.mp4',
      category: 'video',
      format: 'MP4',
      ext: 'mp4',
      width: 1080,
      height: 1920,
      duration: 41,
      size: 9400000,
      isPlaying: true
    });
  `, swSandbox);

  const hoverDlRes = await new Promise((resolve) => {
    messageListener(
      { type: 'RESOLVE_HOVER_VIDEO_DOWNLOAD', width: 1080, height: 1920, duration: 41 },
      contentSender,
      resolve
    );
  });
  assert.equal(hoverDlRes.ok, true);
  assert.equal(hoverDlRes.mode, 'direct');
  assert.equal(hoverDlRes.totalCandidates, 2);
  assert.equal(downloadCalls.length, 1, 'Hovered Blob video must trigger real MP4 download');

  // 9d. TOGGLE_HOVER_DOWNLOAD persists setting and broadcasts APPLY_UNLOCK_RULE to tabs
  const toggleOff = await new Promise((resolve) => {
    messageListener({ type: 'TOGGLE_HOVER_DOWNLOAD', enabled: false }, contentSender, resolve);
  });
  assert.equal(toggleOff.ok, true);
  assert.equal(toggleOff.showHoverDownload, false);
  assert.equal(storedSettings.showHoverDownload, false);
  assert.ok(tabMessages.some((m) => m.tabId === 77 && m.msg.type === 'APPLY_UNLOCK_RULE' && m.msg.settings.showHoverDownload === false));

  // 9e. Panel UI contract checks: keyed DOM reconciliation, video cover queue, hover autoplay & toolbar switch
  const panelJsSrc = fs.readFileSync(path.join(rootDir, 'src/ui/panel.js'), 'utf8');
  const panelHtmlSrc = fs.readFileSync(path.join(rootDir, 'src/ui/panel.html'), 'utf8');
  assert.ok(panelHtmlSrc.includes('id="chipHoverDownload"'), 'Panel toolbar must expose visible Hover Download toggle chip');
  assert.ok(panelHtmlSrc.includes('id="optHoverAutoplayVideo"'), 'Settings must include video hover autoplay switch');
  assert.ok(panelJsSrc.includes('reconcileMediaView'), 'panel.js must use keyed DOM reconciliation instead of blind innerHTML rebuilds');
  assert.ok(panelJsSrc.includes('SYNC_PREVIEW_REFERER_RULES'), 'panel.js must sync preview anti-hotlink DNR rules before mounting thumbnails');
  assert.ok(panelJsSrc.includes('handleVideoThumbEnter'), 'panel.js must wire instant hover video autoplay');
  assert.ok(panelJsSrc.includes('MAX_LIVE_VIDEO_PLAYERS'), 'panel.js must cap live <video> decoder pool to avoid browser media exhaustion');
}
console.log('v1.2.10 preview DNR rules, hover autoplay & Blob hover download assertions: OK');

console.log('\nALL v1.2.10 REGRESSION TESTS PASSED (100%)!');
