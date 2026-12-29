import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const modPath = path.join(rootDir, 'src/shared/download_path.js');
const dl = require(modPath);

const WINDOWS_ILLEGAL_RE = /[<>:"\\|?*\x00-\x1f\x7f]/;
const WINDOWS_RESERVED_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function hasUnpairedSurrogate(str) {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = str.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function assertSafeRelativePath(relPath, expectedExt) {
  assert.equal(typeof relPath, 'string', 'Path must be a string');
  assert.ok(relPath.length > 0, 'Path must not be empty');
  assert.ok(relPath.length <= 175, `Path exceeds 175 chars (${relPath.length}): ${relPath}`);
  assert.ok(!relPath.startsWith('/'), `Path must not start with '/': ${relPath}`);
  assert.ok(!relPath.includes('\\'), `Path must not contain backslash: ${relPath}`);
  assert.ok(!relPath.includes('..'), `Path must not contain '..': ${relPath}`);
  assert.ok(!relPath.includes('//'), `Path must not contain '//': ${relPath}`);
  assert.ok(!WINDOWS_ILLEGAL_RE.test(relPath), `Path contains Windows illegal char: ${relPath}`);
  assert.ok(!hasUnpairedSurrogate(relPath), `Path contains unpaired UTF-16 surrogate: ${relPath}`);

  const segments = relPath.split('/');
  for (const seg of segments) {
    assert.ok(seg.length > 0, `Empty segment in: ${relPath}`);
    assert.ok(seg.length <= 60, `Segment exceeds 60 chars (${seg.length}): ${seg}`);
    assert.ok(!/^[\s.]|[\s.]$/.test(seg), `Segment has leading/trailing dot or space: "${seg}" in ${relPath}`);
    const firstPart = seg.split('.')[0];
    assert.ok(!WINDOWS_RESERVED_RE.test(firstPart), `Windows reserved device name leaked: "${seg}" in ${relPath}`);
  }

  if (expectedExt) {
    assert.ok(
      relPath.toLowerCase().endsWith(`.${expectedExt.toLowerCase()}`),
      `Expected path "${relPath}" to end with ".${expectedExt}"`
    );
  }
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  [PASS] ${name}`);
}

console.log('=== Testing src/shared/download_path.js ===');

test('Exports globalThis.LuminaDownloadPath and module.exports with required APIs', () => {
  assert.strictEqual(globalThis.LuminaDownloadPath, dl);
  assert.equal(dl.DEFAULT_DOWNLOAD_TEMPLATE, '轻羽嗅探/{域名}/{页面标题}/{序号}_{宽}x{高}.{ext}');
  assert.ok(Array.isArray(dl.PRESET_TEMPLATES) && dl.PRESET_TEMPLATES.length >= 4);
  assert.ok(Array.isArray(dl.SUPPORTED_PLACEHOLDERS) && dl.SUPPORTED_PLACEHOLDERS.length >= 12);
  assert.equal(typeof dl.sanitizePathSegment, 'function');
  assert.equal(typeof dl.sanitizeRelativeDownloadPath, 'function');
  assert.equal(typeof dl.buildDownloadPath, 'function');
  assert.equal(typeof dl.previewDownloadTemplate, 'function');
});

test('Default template renders cleanly with known dimensions', () => {
  const item = {
    url: 'https://cdn.example.com/media/hero_banner.webp',
    category: 'image',
    format: 'WEBP',
    ext: 'webp',
    width: 1920,
    height: 1080
  };
  const tabMeta = {
    url: 'https://www.bilibili.com/video/BV1xx411c7mD',
    title: '轻羽嗅探 4K 演示页面'
  };
  const out = dl.buildDownloadPath(dl.DEFAULT_DOWNLOAD_TEMPLATE, item, tabMeta, 1);
  assertSafeRelativePath(out, 'webp');
  assert.equal(out, '轻羽嗅探/bilibili.com/轻羽嗅探 4K 演示页面/001_1920x1080.webp');
});

test('All 4 curated PRESET_TEMPLATES exist and render safely (both 1920x1080 and 0x0)', () => {
  const names = dl.PRESET_TEMPLATES.map((p) => p.name);
  assert.ok(names.includes('按站点与页面分目录'));
  assert.ok(names.includes('按日期与类型分目录'));
  assert.ok(names.includes('保留原文件名按站点归类'));
  assert.ok(names.includes('扁平极简命名'));

  const knownItem = {
    url: 'https://cdn.site.com/clip_intro.mp4',
    category: 'video',
    format: 'MP4',
    ext: 'mp4',
    width: 1920,
    height: 1080
  };
  const zeroItem = {
    url: 'https://cdn.site.com/astronaut.glb',
    category: 'asset3d',
    assetKind: '3d',
    format: 'GLB',
    ext: 'glb',
    width: 0,
    height: 0
  };
  const tabMeta = {
    url: 'https://www.sketchfab.com/3d-models/demo',
    title: '宇航员 3D 模型',
    now: new Date(2026, 11, 8, 9, 5, 3)
  };

  for (const preset of dl.PRESET_TEMPLATES) {
    assert.ok(preset.id && preset.name && preset.template);
    const outKnown = dl.buildDownloadPath(preset.template, knownItem, tabMeta, 3);
    assertSafeRelativePath(outKnown, 'mp4');

    const outZero = dl.buildDownloadPath(preset.template, zeroItem, tabMeta, 3);
    assertSafeRelativePath(outZero, 'glb');
    assert.ok(!outZero.includes('0x0'), `Preset "${preset.name}" leaked 0x0: ${outZero}`);
  }
});

test('All Chinese and English placeholder aliases match identically', () => {
  const fixedNow = new Date(2026, 4, 9, 8, 7, 6); // 2026-05-09 080706
  const item = {
    url: 'https://cdn.example.com/assets/rocket_anim.json',
    category: 'asset3d',
    assetKind: 'animation',
    format: 'LOTTIE',
    ext: 'json',
    width: 800,
    height: 600,
    filenameHint: 'rocket_anim.json'
  };
  const tabMeta = {
    url: 'https://www.lottiefiles.com/showcase/rocket',
    title: '火箭动效素材',
    now: fixedNow
  };

  const zhTpl = '轻羽嗅探/{域名}/{页面标题}/{日期}_{时间}_{类型}_{格式}_{宽}x{高}_{分辨率}_{序号}_{原文件名}.{ext}';
  const enTpl = '轻羽嗅探/{domain}/{title}/{date}_{time}_{category}_{format}_{width}x{height}_{res}_{index}_{name}.{ext}';

  const zhOut = dl.buildDownloadPath(zhTpl, item, tabMeta, 12);
  const enOut = dl.buildDownloadPath(enTpl, item, tabMeta, 12);
  assert.equal(zhOut, enOut);
  assertSafeRelativePath(zhOut, 'json');
  assert.ok(zhOut.includes('lottiefiles.com'));
  assert.ok(zhOut.includes('火箭动效素材'));
  assert.ok(zhOut.includes('2026-05-09_080706_3D动效_LOTTIE'));
});

test('Category placeholders map video/image/stream/asset3d/audio correctly', () => {
  const tabMeta = { url: 'https://example.com', title: 'Test' };
  const expected = [
    [{ category: 'video', ext: 'mp4' }, '视频'],
    [{ category: 'image', ext: 'png' }, '图片'],
    [{ category: 'stream', ext: 'm3u8' }, '流媒体'],
    [{ category: 'asset3d', ext: 'glb' }, '3D动效'],
    [{ category: 'other', assetKind: 'animation', ext: 'svga' }, '3D动效'],
    [{ category: 'audio', ext: 'webm' }, '音频']
  ];
  for (const [item, label] of expected) {
    const out = dl.buildDownloadPath('轻羽嗅探/{类型}/{序号}.{ext}', item, tabMeta, 1);
    assertSafeRelativePath(out, item.ext);
    assert.equal(out, `轻羽嗅探/${label}/001.${item.ext}`);
  }
});

test('Windows illegal chars, control chars, bidi RLO, and leading/trailing dots & spaces are stripped', () => {
  const dirty = '  ..a<b>c:d"e/f\\g|h?i*j\x00\x1f\x7f\u202e...  ';
  const seg = dl.sanitizePathSegment(dirty);
  assert.ok(!WINDOWS_ILLEGAL_RE.test(seg));
  assert.ok(!seg.includes('\u202e'));
  assert.ok(!seg.includes('..'));
  assert.ok(!/^[\s.]|[\s.]$/.test(seg));
  assert.equal(seg, 'a_b_c_d_e_f_g_h_i_j');

  const pathOut = dl.sanitizeRelativeDownloadPath('  ..dir:one* / ...file<name>?.png..  ', 'png');
  assertSafeRelativePath(pathOut, 'png');
  assert.equal(pathOut, 'dir_one_/file_name_.png');
});

test('Windows reserved device names (CON/PRN/AUX/NUL/COM1-9/LPT1-9) are prefixed with "_"', () => {
  const reservedList = [
    'CON', 'con', 'PRN', 'prn', 'AUX', 'aux', 'NUL', 'nul',
    'COM1', 'com5', 'COM9', 'LPT1', 'lpt4', 'LPT9'
  ];

  for (const name of reservedList) {
    assert.equal(dl.sanitizePathSegment(name), `_${name}`, `Bare reserved name failed: ${name}`);
    const dotted = dl.sanitizePathSegment(`${name}.txt`);
    assert.equal(dotted, `_${name}.txt`, `Dotted reserved name failed: ${name}.txt`);

    const asDir = dl.sanitizeRelativeDownloadPath(`轻羽嗅探/${name}/photo.jpg`, 'jpg');
    assertSafeRelativePath(asDir, 'jpg');
    assert.equal(asDir, `轻羽嗅探/_${name}/photo.jpg`);

    const asFile = dl.sanitizeRelativeDownloadPath(`轻羽嗅探/${name}.png`, 'png');
    assertSafeRelativePath(asFile, 'png');
    assert.equal(asFile, `轻羽嗅探/_${name}.png`);

    const asMultiDotFile = dl.sanitizeRelativeDownloadPath(`轻羽嗅探/${name}.tar.gz`, 'gz');
    assertSafeRelativePath(asMultiDotFile, 'gz');
    assert.ok(asMultiDotFile.endsWith(`/_${name}.tar.gz`));
  }

  // Non-reserved lookalikes should NOT be prefixed
  assert.equal(dl.sanitizePathSegment('console'), 'console');
  assert.equal(dl.sanitizePathSegment('null'), 'null');
  assert.equal(dl.sanitizeRelativeDownloadPath('轻羽嗅探/console/null.png', 'png'), '轻羽嗅探/console/null.png');

  // Truncation turning a longer name into a reserved name is also protected
  const truncReserved = dl.sanitizePathSegment('console_video', 3);
  assert.ok(truncReserved.length <= 3);
  assert.ok(!WINDOWS_RESERVED_RE.test(truncReserved));
});

test('Path traversal, absolute paths, drive letters, and UNC paths are neutralized', () => {
  const attacks = [
    ['../../etc/passwd', 'txt'],
    ['..\\..\\Windows\\System32\\cmd.exe', 'exe'],
    ['/etc/shadow', 'bin'],
    ['///root//secret.mp4', 'mp4'],
    ['C:\\Users\\Alice\\Desktop\\evil.png', 'png'],
    ['D:/hidden/video.webm', 'webm'],
    ['c:relative_drive.jpg', 'jpg'],
    ['file:///C:/Windows/win.ini', 'ini'],
    ['\\\\server\\share\\media\\pic.webp', 'webp'],
    ['轻羽嗅探/../../outside/../../../hack.glb', 'glb'],
    ['../../../', 'png'],
    ['...', 'jpg']
  ];

  for (const [raw, ext] of attacks) {
    const out = dl.sanitizeRelativeDownloadPath(raw, ext);
    assertSafeRelativePath(out, ext);
    assert.ok(!/^[a-zA-Z]:/.test(out), `Drive letter survived: ${out}`);
  }

  // Traversal injected via tab title & filenameHint inside buildDownloadPath
  const injected = dl.buildDownloadPath(
    dl.DEFAULT_DOWNLOAD_TEMPLATE,
    { url: 'https://evil.site/../../CON.png', filenameHint: '../../../NUL.png', ext: 'png', width: 0, height: 0 },
    { url: 'https://evil.site/page', title: '../../etc/passwd' },
    1
  );
  assertSafeRelativePath(injected, 'png');
  assert.ok(injected.startsWith('轻羽嗅探/evil.site/'));
  assert.equal(injected.split('/').length, 4, 'Malicious title must not inject extra subdirectories');
});

test('0x0 and partial dimension graceful collapse across default & custom templates', () => {
  const tabMeta = { url: 'https://example.com/p', title: '示例页' };

  // 1. Default template + 0x0 + meaningful original name -> falls back to original name
  const d1 = dl.buildDownloadPath(
    dl.DEFAULT_DOWNLOAD_TEMPLATE,
    { url: 'https://cdn.example.com/spaceship_model.glb', category: 'asset3d', format: 'GLB', ext: 'glb', width: 0, height: 0 },
    tabMeta,
    1
  );
  assertSafeRelativePath(d1, 'glb');
  assert.equal(d1, '轻羽嗅探/example.com/示例页/001_spaceship_model.glb');

  // 2. Default template + 0x0 + blob URL (no original name) -> falls back to format
  const d2 = dl.buildDownloadPath(
    dl.DEFAULT_DOWNLOAD_TEMPLATE,
    { url: 'blob:https://example.com/550e8400', category: 'video', format: 'MP4', ext: 'mp4', width: 0, height: 0 },
    tabMeta,
    2
  );
  assertSafeRelativePath(d2, 'mp4');
  assert.equal(d2, '轻羽嗅探/example.com/示例页/002_MP4.mp4');

  // 3. Default template + 0x0 + no name & no format -> collapses "_0x0" cleanly to "003.bin"
  const d3 = dl.buildDownloadPath(
    dl.DEFAULT_DOWNLOAD_TEMPLATE,
    { width: 0, height: 0 },
    tabMeta,
    3
  );
  assertSafeRelativePath(d3, 'bin');
  assert.equal(d3, '轻羽嗅探/example.com/示例页/003.bin');

  // 4. Template already containing {原文件名} + {宽}x{高} with 0x0 -> omits cleanly without duplicating name
  const d4 = dl.buildDownloadPath(
    '轻羽嗅探/{域名}/{序号}_{原文件名}_{宽}x{高}.{ext}',
    { url: 'https://cdn.example.com/sunset.avif', format: 'AVIF', ext: 'avif', width: 0, height: 0 },
    tabMeta,
    4
  );
  assertSafeRelativePath(d4, 'avif');
  assert.equal(d4, '轻羽嗅探/example.com/004_sunset.avif');

  // 5. Prefix {宽}x{高}_{序号}.{ext} with 0x0 and no name/format -> collapses leading "_"
  const d5 = dl.buildDownloadPath(
    '轻羽嗅探/{宽}x{高}_{序号}.{ext}',
    { ext: 'png', width: 0, height: 0 },
    tabMeta,
    5
  );
  assertSafeRelativePath(d5, 'png');
  assert.equal(d5, '轻羽嗅探/005.png');

  // 6. {分辨率} / {res} omitted cleanly when 0x0 (including trailing "_" collapse)
  const d6 = dl.buildDownloadPath(
    '轻羽嗅探/{域名}_{序号}_{分辨率}.{ext}',
    { url: 'https://cdn.example.com/pic.jpg', ext: 'jpg', width: 0, height: 0 },
    tabMeta,
    6
  );
  assertSafeRelativePath(d6, 'jpg');
  assert.equal(d6, '轻羽嗅探/example.com_006.jpg');

  // 7. Filename containing ONLY {分辨率}.{ext} with 0x0 never produces ".jpg"
  const d7 = dl.buildDownloadPath(
    '轻羽嗅探/{分辨率}.{ext}',
    { url: 'https://cdn.example.com/poster.jpg', ext: 'jpg', width: 0, height: 0 },
    tabMeta,
    7
  );
  assertSafeRelativePath(d7, 'jpg');
  assert.equal(d7, '轻羽嗅探/poster.jpg');

  // 8. Partial dimension (1920x0 or 0x1080) does NOT emit broken 1920x0 / 0x1080
  const d8 = dl.buildDownloadPath(
    '轻羽嗅探/{域名}/{序号}_{分辨率}.{ext}',
    { url: 'https://cdn.example.com/clip.webm', ext: 'webm', width: 1920, height: 0 },
    tabMeta,
    8
  );
  assertSafeRelativePath(d8, 'webm');
  assert.ok(!d8.includes('1920x0'));
  assert.equal(d8, '轻羽嗅探/example.com/008.webm');

  // 9. Directory segment with {分辨率} or {宽}x{高} when 0x0 is cleanly omitted
  const d9 = dl.buildDownloadPath(
    '轻羽嗅探/{域名}/{分辨率}/{序号}_{原文件名}.{ext}',
    { url: 'https://cdn.example.com/logo.svg', ext: 'svg', width: 0, height: 0 },
    tabMeta,
    9
  );
  assertSafeRelativePath(d9, 'svg');
  assert.equal(d9, '轻羽嗅探/example.com/009_logo.svg');
});

test('Ultra-long Chinese titles, emojis, and deeply nested paths obey <=60 seg & <=175 total while keeping ext', () => {
  const longChineseTitle = '超长中文网页标题测试用于验证单段六十字符截断与总路径一百七十五字符限制绝对不能破坏最终扩展名以及高保真素材归档体验'.repeat(3);
  const longEmojiName = '极光发布会宣传片🚀🎬✨高清原画无损版_'.repeat(6);

  const out1 = dl.buildDownloadPath(
    '轻羽嗅探/{域名}/{页面标题}/{页面标题}/{序号}_{原文件名}.{ext}',
    {
      url: 'https://sub.very-long-media-cdn-example-domain-name.co.uk/v/video.mp4',
      filenameHint: `${longEmojiName}.mp4`,
      ext: 'mp4',
      width: 3840,
      height: 2160
    },
    {
      url: 'https://sub.very-long-media-cdn-example-domain-name.co.uk/watch/123',
      title: longChineseTitle
    },
    108
  );
  assertSafeRelativePath(out1, 'mp4');

  // Adversarial 35 nested folders
  const deepRaw = `${Array.from({ length: 35 }, (_, i) => `folder_${String(i + 1).padStart(2, '0')}_segment`).join('/')}/final_archive_asset.svga`;
  const out2 = dl.sanitizeRelativeDownloadPath(deepRaw, 'svga');
  assertSafeRelativePath(out2, 'svga');
});

test('Missing fields, exotic formats (IMG*), omitted {ext}, trailing slash, and batchIndex normalization', () => {
  // Completely null/undefined inputs
  const emptyOut = dl.buildDownloadPath(null, null, null, undefined);
  assertSafeRelativePath(emptyOut, 'bin');

  // Exotic format with illegal "*" character (IMG*) and malformed percent-encoding URL
  const exoticOut = dl.buildDownloadPath(
    '轻羽嗅探/{域名}/{格式}_{序号}_{原文件名}.{ext}',
    { url: 'https://cdn.site.com/bad%ZZname~tplv.awebp', format: 'IMG*', ext: 'webp' },
    null,
    0
  );
  assertSafeRelativePath(exoticOut, 'webp');
  assert.ok(exoticOut.includes('IMG_001_'));

  // Template omitting .{ext} where filename ends with a domain ".com"
  const noExtTplOut = dl.buildDownloadPath(
    '轻羽嗅探/{序号}_{域名}',
    { url: 'https://cdn.bilibili.com/v.mp4', mime: 'video/mp4' },
    { url: 'https://www.bilibili.com/video/1' },
    7
  );
  assertSafeRelativePath(noExtTplOut, 'mp4');
  assert.equal(noExtTplOut, '轻羽嗅探/007_bilibili.com.mp4');

  // Directory-only template ending with "/"
  const dirOnlyOut = dl.buildDownloadPath(
    '轻羽嗅探/{域名}/{页面标题}/',
    { url: 'https://example.com/cat.png', ext: 'png' },
    { url: 'https://example.com/gallery', title: '猫咪图集' },
    42
  );
  assertSafeRelativePath(dirOnlyOut, 'png');
  assert.equal(dirOnlyOut, '轻羽嗅探/example.com/猫咪图集/042_cat.png');

  // batchIndex > 999 keeps all digits
  const bigIdxOut = dl.buildDownloadPath(
    '轻羽嗅探/{序号}.{ext}',
    { ext: 'jpg' },
    { url: 'https://example.com' },
    1234
  );
  assert.equal(bigIdxOut, '轻羽嗅探/1234.jpg');
});

test('previewDownloadTemplate produces clean live UI previews for default, presets, and unsafe inputs', () => {
  const defPreview = dl.previewDownloadTemplate(dl.DEFAULT_DOWNLOAD_TEMPLATE);
  assertSafeRelativePath(defPreview, 'mp4');
  assert.equal(defPreview, '轻羽嗅探/bilibili.com/2026 轻羽极光设计发布会精选/001_1920x1080.mp4');

  const emptyPreview = dl.previewDownloadTemplate('');
  assert.equal(emptyPreview, defPreview);

  for (const preset of dl.PRESET_TEMPLATES) {
    const p = dl.previewDownloadTemplate(preset.template);
    assertSafeRelativePath(p, 'mp4');
  }

  const unsafePreview = dl.previewDownloadTemplate('C:\\..\\..\\CON/{域名}/{页面标题}/{序号}.{ext}');
  assertSafeRelativePath(unsafePreview, 'mp4');
});

console.log(`\nALL ${passed} DOWNLOAD PATH TESTS PASSED!`);
