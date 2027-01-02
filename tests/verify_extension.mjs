import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

console.log('=== 1. Validating manifest.json (v1.2.x / v1.3.x) & referenced files ===');
const manifestPath = path.join(rootDir, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
assert.equal(manifest.manifest_version, 3, 'manifest_version must be 3');
assert.match(manifest.version, /^1\.(2|3)\.\d+$/, 'manifest version must be 1.2.x or 1.3.x');

const requiredPermissions = [
  'storage',
  'tabs',
  'activeTab',
  'webRequest',
  'downloads',
  'scripting',
  'contextMenus',
  'sidePanel',
  'cookies',
  'tabCapture',
  'offscreen',
  'declarativeNetRequest'
];
for (const perm of requiredPermissions) {
  assert.ok(manifest.permissions.includes(perm), `Permission must be declared: ${perm}`);
}

assert.ok(manifest.background?.service_worker);
assert.ok(manifest.action?.default_popup);
assert.ok(manifest.side_panel?.default_path);
assert.ok(
  manifest.content_security_policy?.extension_pages?.includes("script-src 'self'"),
  'Strict MV3 extension_pages CSP must enforce script-src self'
);

const mainWorldCs = manifest.content_scripts.find((cs) => cs.world === 'MAIN');
assert.ok(mainWorldCs, 'MAIN world content_scripts entry must exist');
assert.ok(mainWorldCs.js.includes('src/content/ua_spoof_main.js'), 'ua_spoof_main.js must be registered in MAIN world');
assert.ok(mainWorldCs.js.includes('src/content/main_world_hook.js'), 'main_world_hook.js must be registered in MAIN world');
assert.ok(
  mainWorldCs.js.indexOf('src/content/ua_spoof_main.js') < mainWorldCs.js.indexOf('src/content/main_world_hook.js'),
  'ua_spoof_main.js should run before main_world_hook.js'
);

const isolatedStartCs = manifest.content_scripts.find((cs) => !cs.world && cs.run_at === 'document_start');
assert.ok(isolatedStartCs, 'ISOLATED document_start content_scripts entry must exist');
assert.ok(isolatedStartCs.js.includes('src/shared/url_cleaner.js'), 'url_cleaner.js must be registered in ISOLATED document_start');
assert.ok(isolatedStartCs.js.includes('src/content/link_guardian.js'), 'link_guardian.js must be registered in ISOLATED document_start');
assert.ok(
  isolatedStartCs.js.indexOf('src/shared/url_cleaner.js') < isolatedStartCs.js.indexOf('src/content/link_guardian.js'),
  'url_cleaner.js must load before link_guardian.js'
);
assert.ok(
  isolatedStartCs.js.indexOf('src/content/link_guardian.js') < isolatedStartCs.js.indexOf('src/content/unlocker.js'),
  'link_guardian.js must load before unlocker.js so copy/contextmenu capture runs first'
);

const filesToCheck = [
  ...Object.values(manifest.icons),
  manifest.background.service_worker,
  manifest.action.default_popup.split('?')[0],
  manifest.side_panel.default_path.split('?')[0],
  ...manifest.content_scripts.flatMap((cs) => cs.js || []),
  'src/offscreen/audio_recorder.html',
  'src/offscreen/audio_recorder.js',
  'src/ui/asset_previewer.js',
  'src/shared/download_path.js',
  'src/shared/audio_protocol.js',
  'src/shared/ua_presets.js',
  'src/shared/media_intel.js',
  'src/shared/zip_builder.js'
];

for (const rel of filesToCheck) {
  const full = path.join(rootDir, rel);
  assert.ok(fs.existsSync(full), `Missing referenced file: ${rel}`);
}
console.log(`Checked ${filesToCheck.length} manifest & v1.2.0 file references: OK`);

console.log('\n=== 2. Syntax checking ALL JavaScript files ===');
const jsFiles = [
  'src/shared/formats.js',
  'src/shared/storage.js',
  'src/shared/download_path.js',
  'src/shared/audio_protocol.js',
  'src/shared/url_cleaner.js',
  'src/shared/ua_presets.js',
  'src/shared/media_intel.js',
  'src/shared/zip_builder.js',
  'src/background/service_worker.js',
  'src/offscreen/audio_recorder.js',
  'src/content/ua_spoof_main.js',
  'src/content/main_world_hook.js',
  'src/content/link_guardian.js',
  'src/content/unlocker.js',
  'src/content/media_scanner.js',
  'src/content/float_widget.js',
  'src/content/page_editor.js',
  'src/ui/image_converter.js',
  'src/ui/m3u8_downloader.js',
  'src/ui/asset_previewer.js',
  'src/ui/panel.js'
];
for (const rel of jsFiles) {
  const full = path.join(rootDir, rel);
  assert.ok(fs.existsSync(full), `Missing JS file: ${rel}`);
  execFileSync(process.execPath, ['--check', full], { stdio: 'pipe' });
}
console.log(`Syntax check passed for all ${jsFiles.length} JS modules: OK`);

console.log('\n=== 3. MV3 CSP, importScripts & Panel DOM ID integrity audit ===');
// 3A. Verify all HTML extension pages have zero inline scripts, inline handlers, or external URLs
for (const relHtml of ['src/ui/panel.html', 'src/offscreen/audio_recorder.html']) {
  const fullHtml = path.join(rootDir, relHtml);
  const htmlText = fs.readFileSync(fullHtml, 'utf8');
  assert.equal(
    /<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/i.test(htmlText),
    false,
    `${relHtml} must not contain inline <script>`
  );
  assert.equal(/\son[a-z]+\s*=/i.test(htmlText), false, `${relHtml} must not contain inline event handlers`);
  assert.equal(/https?:\/\//i.test(htmlText), false, `${relHtml} must not reference external URLs/CDNs`);

  // Verify every <script src="..."> and <link href="..."> resolves to a local file
  const htmlDir = path.dirname(fullHtml);
  for (const m of htmlText.matchAll(/<(?:script|link)\b[^>]+(?:src|href)="([^"]+)"/gi)) {
    const targetPath = path.resolve(htmlDir, m[1].split('?')[0]);
    assert.ok(fs.existsSync(targetPath), `${relHtml} references missing local asset: ${m[1]}`);
  }
}

// 3B. Verify zero eval / new Function across all src JS modules
for (const rel of jsFiles) {
  const src = fs.readFileSync(path.join(rootDir, rel), 'utf8');
  assert.equal(/\beval\s*\(/.test(src), false, `${rel} must not use eval()`);
  assert.equal(/\bnew\s+Function\b/.test(src), false, `${rel} must not use new Function`);
}

// 3C. Verify service_worker.js importScripts targets all exist
const swSrc = fs.readFileSync(path.join(rootDir, 'src/background/service_worker.js'), 'utf8');
const importMatch = swSrc.match(/importScripts\s*\(([\s\S]*?)\)/);
assert.ok(importMatch, 'service_worker.js must call importScripts(...)');
const importedScripts = [...importMatch[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
assert.ok(importedScripts.length >= 6, `Expected >= 6 importScripts entries, got ${importedScripts.length}`);
for (const imp of importedScripts) {
  const resolved = path.resolve(rootDir, 'src/background', imp);
  assert.ok(fs.existsSync(resolved), `service_worker.js importScripts target missing: ${imp}`);
}

// 3D. Verify every $('id') lookup in panel.js matches an ID in panel.html or panel.js modal templates
const panelHtml = fs.readFileSync(path.join(rootDir, 'src/ui/panel.html'), 'utf8');
const panelJs = fs.readFileSync(path.join(rootDir, 'src/ui/panel.js'), 'utf8');
const staticIds = new Set([...panelHtml.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
const dynamicIds = new Set([...panelJs.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
const referencedIds = [...new Set([...panelJs.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]))];
const missingDomIds = referencedIds.filter((id) => !staticIds.has(id) && !dynamicIds.has(id));
assert.deepEqual(missingDomIds, [], `Missing DOM IDs referenced by panel.js: ${missingDomIds.join(', ')}`);
console.log(
  `MV3 CSP audit, ${importedScripts.length} SW importScripts & ${referencedIds.length} panel.js DOM IDs verified: OK`
);

console.log('\n=== 4. Unit testing formats.js (v1.1.0 zero-regression checks) ===');
const formats = require(path.join(rootDir, 'src/shared/formats.js'));

const cases = [
  // Standard
  { in: { url: 'https://cdn.example.com/photo.jpg' }, cat: 'image', fmt: 'JPG', exotic: false },
  { in: { url: 'https://cdn.example.com/clip.mp4' }, cat: 'video', fmt: 'MP4', exotic: false },
  // Exotic images
  { in: { url: 'https://img.site.com/pic.avif' }, cat: 'image', fmt: 'AVIF', exotic: true },
  { in: { url: 'https://img.site.com/apple.heic' }, cat: 'image', fmt: 'HEIC', exotic: true },
  { in: { url: 'https://img.site.com/nextgen.jxl' }, cat: 'image', fmt: 'JXL', exotic: true },
  { in: { url: 'https://img.site.com/design.psd' }, cat: 'image', fmt: 'PSD', exotic: true },
  // Disguised CDN patterns
  { in: { url: 'https://mmbiz.qpic.cn/mmbiz_png/abc123/640?wx_fmt=webp&tp=webp' }, cat: 'image', fmt: 'WEBP', exotic: true },
  { in: { url: 'https://p3-sign.douyinpic.com/tos-cn/abc~tplv-dy-resize.awebp' }, cat: 'image', fmt: 'AWEBP', exotic: true },
  { in: { url: 'https://oss.site.com/pic/123?x-oss-process=image/format,avif' }, cat: 'image', fmt: 'AVIF', exotic: true },
  { in: { url: 'https://cdn.site.com/pic/hero@1280w.heic' }, cat: 'image', fmt: 'HEIC', exotic: true },
  // Extensionless MIME detection
  { in: { url: 'https://api.site.com/media/stream/99812', mime: 'image/avif; charset=binary' }, cat: 'image', fmt: 'AVIF', exotic: true },
  { in: { url: 'https://api.site.com/media/v/44123', mime: 'video/x-flv' }, cat: 'video', fmt: 'FLV', exotic: true },
  // Disguised octet-stream range video
  {
    in: {
      url: 'https://vod.site.com/chunk/video_play?token=xyz',
      mime: 'application/octet-stream',
      contentRange: 'bytes 0-1048575/9823421',
      size: 9823421
    },
    cat: 'video',
    fmt: 'STREAM',
    exotic: true
  },
  // Streams
  { in: { url: 'https://hls.site.com/live/master.m3u8?auth=1' }, cat: 'stream', fmt: 'M3U8', exotic: true },
  { in: { url: 'https://dash.site.com/vod/manifest.mpd' }, cat: 'stream', fmt: 'MPD', exotic: true },
  { in: { url: 'https://stream.site.com/get_list', mime: 'application/vnd.apple.mpegurl' }, cat: 'stream', fmt: 'M3U8', exotic: true },
  // Blob / Data / Virtual
  { in: { url: 'blob:https://video.site.com/abc-123', mime: 'video/webm' }, cat: 'video', fmt: 'WEBM', exotic: true },
  { in: { url: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }, cat: 'image', fmt: 'SVG', exotic: true },
  { in: { url: 'virtual:canvas:1', domHint: 'canvas' }, cat: 'image', fmt: 'CANVAS', exotic: true }
];

for (const c of cases) {
  const res = formats.detectMedia(c.in);
  assert.ok(res, `Expected media detection for ${c.in.url}`);
  assert.equal(res.category, c.cat, `Category mismatch for ${c.in.url}`);
  assert.equal(res.format, c.fmt, `Format mismatch for ${c.in.url}`);
  assert.equal(Boolean(res.exotic), c.exotic, `Exotic flag mismatch for ${c.in.url}`);
}

// Ensure non-media assets are rejected
for (const nonMedia of [
  { url: 'https://site.com/app.bundle.js', mime: 'application/javascript' },
  { url: 'https://site.com/style.css', mime: 'text/css' },
  { url: 'https://site.com/subtitle.vtt', mime: 'text/vtt' },
  { url: 'https://site.com/api/data.json', mime: 'application/json' },
  { url: 'https://api.site.com/v2/items?type=obj', mime: 'application/json' },
  { url: 'https://site.com/search?type=image', mime: 'text/html; charset=utf-8' }
]) {
  assert.equal(formats.detectMedia(nonMedia), null, `Should not classify non-media: ${nonMedia.url}`);
}

// Filename sanitization & srcset picking
assert.equal(formats.sanitizeFilename('a<b>c:d/e?f*', 'png'), 'a_b_c_d_e_f_.png');
assert.equal(
  formats.pickBestFromSrcset('/small.jpg 320w, /hd.avif 1920w, /mid.webp 800w', 'https://example.com/page'),
  'https://example.com/hd.avif'
);
console.log(`Passed all ${cases.length + 8} format detection assertions: OK`);

console.log('\n=== 5. Unit testing m3u8_downloader.js ===');
const m3u8 = require(path.join(rootDir, 'src/ui/m3u8_downloader.js'));

const masterText = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720,CODECS="avc1.4d401f"
720p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080,CODECS="avc1.640028"
1080p/index.m3u8
`;
const parsedMaster = m3u8.parseM3u8(masterText, 'https://cdn.example.com/vod/master.m3u8');
assert.equal(parsedMaster.type, 'master');
assert.equal(parsedMaster.variants.length, 2);
assert.equal(parsedMaster.variants[0].resolution, '1920x1080');
assert.equal(parsedMaster.variants[0].url, 'https://cdn.example.com/vod/1080p/index.m3u8');

const mediaText = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-MEDIA-SEQUENCE:10
#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x00000000000000000000000000000001
#EXTINF:5.5,
seg_10.ts
#EXTINF:6.5,
seg_11.ts
#EXT-X-ENDLIST
`;
const parsedMedia = m3u8.parseM3u8(mediaText, 'https://cdn.example.com/vod/1080p/index.m3u8');
assert.equal(parsedMedia.type, 'media');
assert.equal(parsedMedia.segments.length, 2);
assert.equal(parsedMedia.totalDuration, 12);
assert.equal(parsedMedia.encrypted, true);
assert.equal(parsedMedia.encryptionMethod, 'AES-128');
assert.equal(parsedMedia.segments[0].key.uri, 'https://cdn.example.com/vod/1080p/key.bin');
assert.equal(parsedMedia.segments[1].seq, 11);
console.log('M3U8 master & encrypted media playlist parser assertions: OK');

console.log('\n=== 6. Unit testing storage.js (v1.1.0 + v1.2.0 defaults) ===');
const storage = require(path.join(rootDir, 'src/shared/storage.js'));
const s = storage.mergeSettings({
  globalUnlock: true,
  siteRules: {
    'blocked.example.com': { enabled: false, contextMenu: true, selection: true, copy: true }
  }
});
assert.equal(storage.resolveEffectiveUnlockRule(s, 'https://any.site.org/a').enabled, true);
assert.equal(storage.resolveEffectiveUnlockRule(s, 'https://any.site.org/a').scope, 'global');
assert.equal(storage.resolveEffectiveUnlockRule(s, 'https://blocked.example.com/x').enabled, false);
assert.equal(storage.resolveEffectiveUnlockRule(s, 'https://blocked.example.com/x').scope, 'site');
assert.equal(s.downloadTemplate, '轻羽嗅探/{域名}/{页面标题}/{序号}_{宽}x{高}.{ext}');
assert.equal(s.useSmartDownloadPath, true);
assert.equal(s.autoBypassRedirects, true);
assert.equal(s.autoCleanCopiedLinks, true);
console.log('Storage rule resolution & v1.2.0 defaults assertions: OK');

console.log('\n=== 7. Running all v1.2.0 specialist unit test suites ===');
const specialistSuites = [
  'tests/test_assets3d.mjs',
  'tests/test_download_path.mjs',
  'tests/test_audio_protocol.mjs',
  'tests/test_link_ua.mjs',
  'tests/test_v123_regressions.mjs',
  'tests/test_hover_placement.mjs',
  'tests/test_v130_features.mjs'
];
for (const suite of specialistSuites) {
  const fullSuite = path.join(rootDir, suite);
  assert.ok(fs.existsSync(fullSuite), `Missing specialist test suite: ${suite}`);
  console.log(`\n--- Running ${suite} ---`);
  execFileSync(process.execPath, [fullSuite], { stdio: 'inherit' });
}

console.log('\n=======================================================');
console.log(`ALL v${manifest.version} EXTENSION VERIFICATION CHECKS PASSED (100%)!`);
console.log('=======================================================');
