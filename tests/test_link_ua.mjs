import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

// ============================================================================
// 1. Syntax check all owned JS modules
// ============================================================================
console.log('=== 1. Syntax checking Link Unwrapper & UA Spoofer JS modules ===');
const ownedFiles = [
  'src/shared/url_cleaner.js',
  'src/content/link_guardian.js',
  'src/shared/ua_presets.js',
  'src/content/ua_spoof_main.js'
];
for (const rel of ownedFiles) {
  const full = path.join(rootDir, rel);
  assert.ok(fs.existsSync(full), `Missing file: ${rel}`);
  execFileSync(process.execPath, ['--check', full], { stdio: 'pipe' });
}
console.log(`Syntax check passed for all ${ownedFiles.length} modules: OK`);

const urlCleaner = require(path.join(rootDir, 'src/shared/url_cleaner.js'));
const uaPresets = require(path.join(rootDir, 'src/shared/ua_presets.js'));

// ============================================================================
// 2. External Redirect / Jump-Page Unwrapper (25+ real sites + generic)
// ============================================================================
console.log('\n=== 2. Testing 25+ redirect jump-page unwrappers ===');
assert.ok(
  urlCleaner.REDIRECT_RULES.length >= 25,
  `Expected >= 25 redirect rules, got ${urlCleaner.REDIRECT_RULES.length}`
);

const target = 'https://docs.example.org/guide/start?lang=zh&page=2#install';
const enc = encodeURIComponent(target);
const doubleEnc = encodeURIComponent(enc);

const redirectCases = [
  ['Zhihu', `https://link.zhihu.com/?target=${enc}`, target],
  ['CSDN', `https://link.csdn.net/?target=${enc}`, target],
  ['Jianshu', `https://www.jianshu.com/go-wild?ac=2&url=${enc}`, target],
  ['Juejin', `https://link.juejin.cn/?target=${enc}`, target],
  ['Weibo (u=)', `https://weibo.cn/sinaurl?u=${enc}`, target],
  ['Weibo (url=)', `https://weibo.cn/sinaurl?url=${enc}`, target],
  ['Bilibili link', `https://link.bilibili.com/?target=${enc}`, target],
  ['Bilibili www', `https://www.bilibili.com/read/redirect?url=${enc}`, target],
  ['QQ middlem', `https://c.pc.qq.com/middlem.html?pfurl=${enc}&type=0`, target],
  ['QQMail gourl', `https://mail.qq.com/cgi-bin/readtemplate?t=safety&gourl=${enc}`, target],
  ['WeChat weixin110', `https://weixin110.qq.com/cgi-bin/mmspamsupport-bin/newredirectconfirmcgi?url=${enc}`, target],
  ['Douban link2', `https://www.douban.com/link2/?url=${enc}&link2key=abc`, target],
  ['Gitee', `https://gitee.com/link?target=${enc}`, target],
  ['OSChina', `https://www.oschina.net/action/GoToLink?url=${enc}`, target],
  ['SSPai', `https://sspai.com/link?target=${enc}`, target],
  ['Yuque', `https://www.yuque.com/r/goto?url=${enc}`, target],
  ['Feishu', `https://security.feishu.cn/link/safety?target=${enc}&scene=ccm`, target],
  ['Lark', `https://security.larksuite.com/link/safety?target=${enc}`, target],
  ['YouTube', `https://www.youtube.com/redirect?event=video_description&q=${enc}`, target],
  ['Steam (u=)', `https://steamcommunity.com/linkfilter/?u=${enc}`, target],
  ['Steam (url=)', `https://steamcommunity.com/linkfilter/?url=${enc}`, target],
  ['Google /url', `https://www.google.com/url?sa=t&q=${enc}`, target],
  ['Facebook l.php', `https://l.facebook.com/l.php?u=${enc}&h=AT123`, target],
  ['Instagram l.php', `https://l.instagram.com/l.php?u=${enc}`, target],
  ['Reddit out', `https://out.reddit.com/t3_abc123?url=${enc}`, target],
  ['Twitter/X', `https://x.com/i/redirect?url=${enc}`, target],
  ['Tencent Docs', `https://docs.qq.com/scenario/link.html?url=${enc}`, target],
  ['SegmentFault', `https://link.segmentfault.com/?target=${enc}`, target],
  ['InfoQ', `https://link.infoq.cn/?target=${enc}`, target],
  ['51CTO bare query', `https://blog.51cto.com/transfer?${target}`, target],
  ['Tencent Cloud', `https://cloud.tencent.com/developer/tools/blog-entry?target=${enc}`, target],
  ['Tieba', `https://jump2.bdimg.com/safecheck/index?url=${enc}`, target],
  ['Nowcoder', `https://hd.nowcoder.com/link.html?target=${enc}`, target],
  ['LinkedIn', `https://www.linkedin.com/safety/go?url=${enc}`, target],
  ['Slack', `https://slack-redir.net/link?url=${enc}`, target],
  ['VK', `https://vk.com/away.php?to=${enc}`, target],
  ['Generic /redirect', `https://portal.demo.net/redirect?url=${enc}`, target],
  ['Generic /jump', `https://forum.demo.net/jump?target=${enc}`, target],
  ['Generic /go', `https://blog.demo.net/go?to=${enc}`, target],
  ['Generic /out', `https://news.demo.net/out?link=${enc}`, target],
  ['Double-encoded target', `https://link.zhihu.com/?target=${doubleEnc}`, target]
];

for (const [label, input, expected] of redirectCases) {
  const actual = urlCleaner.unwrapRedirectUrl(input);
  assert.equal(actual, expected, `Unwrap failed for ${label}: got ${actual}`);
  assert.equal(urlCleaner.isRedirectUrl(input), true, `isRedirectUrl should be true for ${label}`);
}
console.log(`Passed all ${redirectCases.length} redirect jump-page unwrapper cases: OK`);

// ============================================================================
// 3. Multi-Layer Nested Unwrapping & Non-Redirect Preservation
// ============================================================================
console.log('\n=== 3. Testing multi-layer nested unwrapping (up to 4 hops) & loop/OAuth safety ===');
const hop1 = `https://link.juejin.cn/?target=${encodeURIComponent(target)}`;
const hop2 = `https://link.csdn.net/?target=${encodeURIComponent(hop1)}`;
const hop3 = `https://link.zhihu.com/?target=${encodeURIComponent(hop2)}`;
const hop4 = `https://c.pc.qq.com/middlem.html?pfurl=${encodeURIComponent(hop3)}`;
const hop5 = `https://www.youtube.com/redirect?q=${encodeURIComponent(hop4)}`;

const detail4 = urlCleaner.unwrapRedirectUrlDetail(hop4);
assert.equal(detail4.unwrapped, true);
assert.equal(detail4.hops, 4);
assert.equal(detail4.url, target);
assert.deepEqual(detail4.matchedRules, ['qq_pc', 'zhihu', 'csdn', 'juejin']);

// 5-hop chain must stop safely at 4 hops (default cap)
const detail5 = urlCleaner.unwrapRedirectUrlDetail(hop5);
assert.equal(detail5.hops, 4);
assert.equal(detail5.url, hop1);

// OAuth / SSO / Login URLs must NEVER be falsely unwrapped
const nonRedirectUrls = [
  'https://accounts.example.com/oauth/authorize?redirect_uri=https%3A%2F%2Fapp.example.com%2Fcallback',
  'https://auth.site.com/login?redirect=https%3A%2F%2Fapp.site.com%2Fhome',
  'https://sso.corp.com/sso/go?target=https%3A%2F%2Finternal.corp.com%2F',
  'https://www.example.com/articles/123?page=2&tab=comments',
  'https://web.archive.org/web/20250101/https://example.com'
];
for (const u of nonRedirectUrls) {
  assert.equal(urlCleaner.unwrapRedirectUrl(u), u, `Should NOT unwrap non-redirect/OAuth URL: ${u}`);
  assert.equal(urlCleaner.isRedirectUrl(u), false);
}
console.log('Nested 4-hop unwrapping, max-hop cap, and OAuth/non-redirect safety: OK');

// ============================================================================
// 4. SECURITY CRITICAL: Open-Redirect XSS & Dangerous Scheme Rejection
// ============================================================================
console.log('\n=== 4. Testing XSS & dangerous protocol rejection ===');
const dangerousTargets = [
  'javascript:alert(document.cookie)',
  'JaVaScRiPt:alert(1)',
  '   javascript:alert(1)',
  '\tjavascript:alert(1)',
  'java\nscript:alert(1)',
  'data:text/html,<script>alert(1)</script>',
  'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
  'vbscript:msgbox(1)',
  'file:///C:/Windows/System32/drivers/etc/hosts',
  'blob:https://evil.example/1234-5678',
  'chrome://settings',
  'chrome-extension://abcdef/panel.html'
];

for (const payload of dangerousTargets) {
  const zhihuAttack = `https://link.zhihu.com/?target=${encodeURIComponent(payload)}`;
  const doubleAttack = `https://link.csdn.net/?target=${encodeURIComponent(encodeURIComponent(payload))}`;
  const nestedAttack = `https://link.zhihu.com/?target=${encodeURIComponent(zhihuAttack)}`;
  const genericAttack = `https://site.demo/redirect?url=${encodeURIComponent(payload)}`;

  for (const attackUrl of [zhihuAttack, doubleAttack, nestedAttack, genericAttack]) {
    const res = urlCleaner.unwrapRedirectUrlDetail(attackUrl);
    assert.equal(res.unwrapped, false, `Must reject dangerous unwrap for ${attackUrl}`);
    assert.equal(res.blockedUnsafe, true, `blockedUnsafe must be true for ${attackUrl}`);
    assert.equal(res.url, attackUrl, `Must preserve safe original URL instead of returning payload`);
    assert.equal(urlCleaner.unwrapRedirectUrl(attackUrl), attackUrl);
    assert.equal(urlCleaner.isSafeHttpUrl(payload), false);
  }
}
console.log(`Rejected all ${dangerousTargets.length * 4} XSS / dangerous-scheme redirect attempts: OK`);

// ============================================================================
// 5. Tracking Parameter Purifier (60+ params) & Auth/Content Preservation
// ============================================================================
console.log('\n=== 5. Testing 60+ tracking parameter stripping & auth-param protection ===');
assert.ok(
  urlCleaner.TRACKING_PARAMS.length >= 60,
  `Expected >= 60 tracking params, got ${urlCleaner.TRACKING_PARAMS.length}`
);

// Verify all required tracking params strip cleanly across batches
const requiredTrackers = [
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id', 'utm_custom_xyz',
  'spm', 'spm_id_from', 'vd_source', 'from_spmid', 'buvid', 'is_story_h5',
  'share_source', 'share_medium', 'share_plat', 'share_session_id', 'share_tag', 'share_from', 'bbid',
  'fbclid', 'gclid', 'dclid', 'msclkid', 'yclid', 'twclid', 'igshid', 'igsh', 'si',
  '_hsenc', '_hsmi', 'mc_cid', 'mc_eid', 'ref', 'ref_src', 'ref_url',
  'wbraid', 'gbraid', 'tt_from', 'u_code', 'source_id'
];
{
  const u = new URL('https://example.com/post');
  for (const key of requiredTrackers) {
    u.searchParams.set(key, 'track_val');
  }
  const cleaned = urlCleaner.cleanTrackingUrl(u.toString());
  assert.equal(cleaned.cleaned, true);
  assert.equal(cleaned.url, 'https://example.com/post');
  assert.equal(cleaned.removedParams.length, requiredTrackers.length);
}

// Verify EVERY parameter in TRACKING_PARAMS is actually removed when tested
{
  const u = new URL('https://example.org/item?id=999');
  for (const key of urlCleaner.TRACKING_PARAMS) {
    u.searchParams.set(key, '1');
  }
  const res = urlCleaner.cleanTrackingUrl(u.toString());
  assert.equal(res.cleaned, true);
  assert.equal(res.url, 'https://example.org/item?id=999');
  assert.equal(res.removedParams.length, urlCleaner.TRACKING_PARAMS.length);
}

// SAFETY CRITICAL: Auth & Content params must NEVER be stripped
const essentialParams = [
  'xsec_token', 'share_token', 'xsec_source', 'token', 'sign', 'sig', 'signature', 'expires', 'key', 'auth',
  'id', 'v', 'p', 't', 'q', 'query', 'keyword', 'page', 'tab', 'note_id', 'bvid', 'aid'
];
{
  const u = new URL('https://www.xiaohongshu.com/explore/66abc123');
  for (const key of essentialParams) {
    u.searchParams.set(key, `keep_${key}`);
  }
  u.searchParams.set('utm_source', 'share');
  u.searchParams.set('spm_id_from', '333.1007');

  const res = urlCleaner.cleanTrackingUrl(u.toString());
  assert.equal(res.cleaned, true);
  assert.deepEqual(res.removedParams.sort(), ['spm_id_from', 'utm_source']);

  const parsedOut = new URL(res.url);
  for (const key of essentialParams) {
    assert.equal(
      parsedOut.searchParams.get(key),
      `keep_${key}`,
      `Essential parameter "${key}" MUST be preserved!`
    );
  }
}

// Real-world Bilibili + Xiaohongshu + YouTube examples
{
  const bili =
    'https://www.bilibili.com/video/BV1xx411c7mD/?p=2&t=45&spm_id_from=333.1007.tianma.1-1-1.click&vd_source=abcdef123456&buvid=XY123&share_source=copy_web&bbid=999';
  const res = urlCleaner.cleanTrackingUrl(bili);
  assert.equal(res.cleaned, true);
  assert.equal(res.url, 'https://www.bilibili.com/video/BV1xx411c7mD/?p=2&t=45');
  assert.equal(res.removedParams.length, 5);
}
{
  const yt = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s&si=AbCdEfGh123456&utm_source=twitter';
  const res = urlCleaner.cleanTrackingUrl(yt);
  assert.equal(res.cleaned, true);
  assert.equal(res.url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s');
}
{
  const alreadyClean = 'https://github.com/openai/codex?tab=readme-ov-file#usage';
  const res = urlCleaner.cleanTrackingUrl(alreadyClean);
  assert.equal(res.cleaned, false);
  assert.equal(res.url, alreadyClean);
  assert.deepEqual(res.removedParams, []);
}

// Combined cleanAndUnwrapUrl pipeline
{
  const wrappedDirty = `https://link.zhihu.com/?target=${encodeURIComponent(
    'https://www.xiaohongshu.com/explore/note99?xsec_token=SECRET_OK&xsec_source=pc_share&utm_campaign=spring&note_id=note99'
  )}`;
  const res = urlCleaner.cleanAndUnwrapUrl(wrappedDirty);
  assert.equal(res.unwrapped, true);
  assert.equal(res.cleaned, true);
  assert.equal(res.changed, true);
  assert.equal(res.blockedUnsafe, false);
  assert.equal(res.url, 'https://www.xiaohongshu.com/explore/note99?xsec_token=SECRET_OK&xsec_source=pc_share&note_id=note99');
  assert.deepEqual(res.removedParams.sort(), ['utm_campaign']);
}
console.log(`Tracking purifier (${urlCleaner.TRACKING_PARAMS.length} explicit params + prefixes) & auth whitelist: OK`);

// ============================================================================
// 6. Per-Tab UA Presets & DNR Session Rule Validation
// ============================================================================
console.log('\n=== 6. Testing UA presets & MV3 DNR session rule builder ===');
const expectedPresetIds = [
  'default',
  'iphone_safari',
  'android_chrome',
  'wechat_ios',
  'wechat_android',
  'googlebot'
];
const requiredPresetFields = [
  'id', 'label', 'shortLabel', 'badge',
  'userAgent', 'platform', 'vendor', 'maxTouchPoints',
  'secChUa', 'secChUaMobile', 'secChUaPlatform', 'isMobile'
];

assert.equal(uaPresets.UA_PRESETS.length, expectedPresetIds.length);
for (const id of expectedPresetIds) {
  const preset = uaPresets.getUaPreset(id);
  assert.equal(preset.id, id);
  for (const field of requiredPresetFields) {
    assert.ok(Object.prototype.hasOwnProperty.call(preset, field), `Preset ${id} missing field ${field}`);
  }
  if (id !== 'default') {
    assert.ok(preset.userAgent.length > 20, `Preset ${id} must define non-empty userAgent`);
    assert.ok(preset.platform.length > 0, `Preset ${id} must define platform`);
  }
}

assert.equal(uaPresets.getUaPreset('iphone_safari').isMobile, true);
assert.equal(uaPresets.getUaPreset('android_chrome').isMobile, true);
assert.equal(uaPresets.getUaPreset('wechat_ios').isMobile, true);
assert.equal(uaPresets.getUaPreset('wechat_android').isMobile, true);
assert.equal(uaPresets.getUaPreset('googlebot').isMobile, false);
assert.equal(uaPresets.getUaPreset('default').isMobile, false);

// Rule ID validation: positive integer & collision-free across typical tab IDs
const seenRuleIds = new Set();
for (const tabId of [1, 2, 15, 42, 1024, 9999, 79999, 123456]) {
  const rid = uaPresets.computeTabUaRuleId(tabId);
  assert.ok(Number.isInteger(rid) && rid > 0, `Rule ID must be positive integer, got ${rid}`);
  assert.ok(!seenRuleIds.has(rid), `Duplicate rule ID ${rid} for tabId ${tabId}`);
  seenRuleIds.add(rid);
}

// Default preset returns null (caller removes rule)
assert.equal(uaPresets.buildTabUaDnrRule(42, null, 'default'), null);
assert.equal(uaPresets.serializePresetForTab('default'), null);

// Android Chrome DNR rule sets User-Agent + Sec-CH-UA* headers strictly for tabIds: [42]
const androidRule = uaPresets.buildTabUaDnrRule(42, undefined, 'android_chrome');
assert.ok(androidRule);
assert.equal(androidRule.id, uaPresets.computeTabUaRuleId(42));
assert.equal(androidRule.action.type, 'modifyHeaders');
assert.deepEqual(androidRule.condition.tabIds, [42]);
assert.deepEqual(androidRule.condition.resourceTypes, [
  'main_frame', 'sub_frame', 'xmlhttprequest', 'media', 'image', 'script', 'stylesheet', 'other'
]);
const androidHeaders = new Map(androidRule.action.requestHeaders.map((h) => [h.header, h]));
assert.equal(androidHeaders.get('User-Agent').operation, 'set');
assert.ok(androidHeaders.get('User-Agent').value.includes('Android 15'));
assert.equal(androidHeaders.get('Sec-CH-UA').operation, 'set');
assert.equal(androidHeaders.get('Sec-CH-UA-Mobile').value, '?1');
assert.equal(androidHeaders.get('Sec-CH-UA-Platform').value, '"Android"');

// iPhone Safari DNR rule sets User-Agent and REMOVES desktop Chromium Sec-CH-UA headers
const iphoneRule = uaPresets.buildTabUaDnrRule(77, 15077, 'iphone_safari');
assert.equal(iphoneRule.id, 15077);
assert.deepEqual(iphoneRule.condition.tabIds, [77]);
const iphoneHeaders = new Map(iphoneRule.action.requestHeaders.map((h) => [h.header, h]));
assert.equal(iphoneHeaders.get('User-Agent').operation, 'set');
assert.ok(iphoneHeaders.get('User-Agent').value.includes('iPhone'));
assert.equal(iphoneHeaders.get('Sec-CH-UA').operation, 'remove');
assert.equal(iphoneHeaders.get('Sec-CH-UA-Mobile').operation, 'remove');
assert.equal(iphoneHeaders.get('Sec-CH-UA-Platform').operation, 'remove');

// Googlebot DNR rule
const botRule = uaPresets.buildTabUaDnrRule(88, null, 'googlebot');
assert.deepEqual(botRule.condition.tabIds, [88]);
assert.ok(botRule.action.requestHeaders[0].value.includes('Googlebot'));
console.log('UA presets completeness & DNR session rule structure checks: OK');

// ============================================================================
// 7. MAIN-world ua_spoof_main.js Runtime Sandbox Verification
// ============================================================================
console.log('\n=== 7. Simulating ua_spoof_main.js in Node VM sandbox ===');
const spoofSrc = fs.readFileSync(path.join(rootDir, 'src/content/ua_spoof_main.js'), 'utf8');

function runSpoofSandbox(storedValue, windowName = '') {
  const store = new Map();
  if (storedValue !== null && storedValue !== undefined) {
    store.set(uaPresets.SPOOF_STORAGE_KEY, storedValue);
  }
  const protoNav = {};
  Object.defineProperties(protoNav, {
    userAgent: { get: () => 'Mozilla/5.0 (Windows NT 10.0) NativeChrome/134.0', configurable: true, enumerable: true },
    appVersion: { get: () => '5.0 (Windows NT 10.0)', configurable: true, enumerable: true },
    platform: { get: () => 'Win32', configurable: true, enumerable: true },
    vendor: { get: () => 'Google Inc.', configurable: true, enumerable: true },
    maxTouchPoints: { get: () => 0, configurable: true, enumerable: true },
    userAgentData: {
      get: () => ({ brands: [{ brand: 'Native', version: '134' }], mobile: false, platform: 'Windows' }),
      configurable: true,
      enumerable: true
    }
  });
  const nav = Object.create(protoNav);
  const listeners = [];
  const win = {
    name: windowName,
    navigator: nav,
    sessionStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    },
    addEventListener: (evt, fn) => listeners.push({ evt, fn })
  };
  win.window = win;
  const ctx = vm.createContext({ window: win, navigator: nav, Object, Promise, JSON, Array, Number, String, Boolean });
  vm.runInContext(spoofSrc, ctx);
  return { win, nav, store, listeners };
}

// Case A: default (empty storage) leaves native navigator untouched
{
  const { nav } = runSpoofSandbox(null);
  assert.ok(nav.userAgent.includes('NativeChrome'));
  assert.equal(nav.platform, 'Win32');
  assert.equal(nav.maxTouchPoints, 0);
  assert.equal(nav.userAgentData.mobile, false);
}

// Case B: iPhone Safari via serialized JSON in sessionStorage
{
  const payload = JSON.stringify(uaPresets.serializePresetForTab('iphone_safari'));
  const { nav } = runSpoofSandbox(payload);
  assert.ok(nav.userAgent.includes('iPhone OS 18_3'));
  assert.equal(nav.platform, 'iPhone');
  assert.equal(nav.vendor, 'Apple Computer, Inc.');
  assert.equal(nav.maxTouchPoints, 5);
  assert.equal(nav.userAgentData.mobile, true);
  assert.equal(nav.userAgentData.platform, 'iOS');
  const high = await nav.userAgentData.getHighEntropyValues(['model', 'platformVersion']);
  assert.equal(high.model, 'iPhone');
  assert.equal(high.platformVersion, '18.3.0');
}

// Case C: Android Chrome via window.name fallback
{
  const payload = `__LUMINA_UA_SPOOF__:${JSON.stringify(uaPresets.serializePresetForTab('android_chrome'))}`;
  const { nav } = runSpoofSandbox(null, payload);
  assert.ok(nav.userAgent.includes('Android 15'));
  assert.equal(nav.platform, 'Linux armv81');
  assert.equal(nav.maxTouchPoints, 5);
  assert.equal(nav.userAgentData.mobile, true);
  assert.equal(nav.userAgentData.platform, 'Android');
  assert.ok(nav.userAgentData.brands.some((b) => b.brand === 'Google Chrome'));
}

// Case D: Explicit 'default' in sessionStorage overrides stale window.name
{
  const stale = `__LUMINA_UA_SPOOF__:${JSON.stringify(uaPresets.serializePresetForTab('iphone_safari'))}`;
  const { nav } = runSpoofSandbox('default', stale);
  assert.ok(nav.userAgent.includes('NativeChrome'));
  assert.equal(nav.platform, 'Win32');
}

console.log('MAIN-world navigator spoofing sandbox checks: OK');

// ============================================================================
// 8. ISOLATED-world link_guardian.js Runtime Sandbox Verification
// ============================================================================
console.log('\n=== 8. Simulating link_guardian.js in Node VM sandbox ===');
const guardianSrc = fs.readFileSync(path.join(rootDir, 'src/content/link_guardian.js'), 'utf8');

async function runGuardianSandbox(initialHref, initialSettings, sessionMap = new Map(), selectionText = '') {
  const docListeners = new Map();
  const winListeners = new Map();
  const runtimeListeners = [];
  let replacedWith = null;
  let currentSelection = selectionText;

  const loc = {
    href: initialHref,
    replace(next) {
      replacedWith = next;
    }
  };

  const doc = {
    addEventListener(type, fn, capture) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push({ fn, capture: Boolean(capture) });
    },
    querySelectorAll() {
      return [];
    }
  };

  const win = {
    sessionStorage: {
      getItem: (k) => (sessionMap.has(k) ? sessionMap.get(k) : null),
      setItem: (k, v) => sessionMap.set(k, String(v))
    },
    addEventListener(type, fn, capture) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push({ fn, capture: Boolean(capture) });
    },
    getSelection: () => ({ toString: () => currentSelection })
  };
  win.window = win;
  win.top = win;

  const chromeMock = {
    runtime: {
      onMessage: {
        addListener: (fn) => runtimeListeners.push(fn)
      }
    },
    storage: {
      onChanged: {
        addListener: () => {}
      }
    }
  };

  const sandboxGlobal = {
    window: win,
    document: doc,
    location: loc,
    chrome: chromeMock,
    URL,
    Set,
    Array,
    Object,
    Date,
    JSON,
    Promise,
    LuminaUrlCleaner: urlCleaner,
    LuminaStorage: {
      STORAGE_KEY: 'lumina_settings_v1',
      loadSettings: async () => initialSettings
    }
  };
  sandboxGlobal.globalThis = sandboxGlobal;

  vm.runInContext(guardianSrc, vm.createContext(sandboxGlobal));
  await new Promise((resolve) => setTimeout(resolve, 10));
  return {
    getReplaced: () => replacedWith,
    setSelection: (txt) => { currentSelection = txt; },
    docListeners,
    winListeners,
    runtimeListeners,
    sessionMap
  };
}

// Case A: Auto-bypass jump page on document_start + clean tracker on target
{
  const session = new Map();
  const jumpUrl = `https://link.zhihu.com/?target=${encodeURIComponent(
    'https://example.org/docs?id=7&utm_source=zhihu'
  )}`;
  const g1 = await runGuardianSandbox(jumpUrl, { autoBypassRedirects: true }, session);
  assert.equal(g1.getReplaced(), 'https://example.org/docs?id=7');

  // Loop protection: repeating same jump URL immediately must be blocked
  const g2 = await runGuardianSandbox(jumpUrl, { autoBypassRedirects: true }, session);
  assert.equal(g2.getReplaced(), null, 'Loop protection must stop repeated redirect');
}

// Case B: XSS jump page must NEVER call location.replace
{
  const xssUrl = `https://link.zhihu.com/?target=${encodeURIComponent('javascript:alert(1)')}`;
  const g = await runGuardianSandbox(xssUrl, { autoBypassRedirects: true });
  assert.equal(g.getReplaced(), null);
}

// Case C: Capture-phase anchor click rewrites jump-page href + stops propagation
{
  const g = await runGuardianSandbox('https://www.zhihu.com/question/123', { autoBypassRedirects: true });
  const attrs = { href: 'https://link.zhihu.com/?target=https%3A%2F%2Fexample.com%2Fp%3Futm_medium%3Dfeed%26v%3D1' };
  const fakeAnchor = {
    nodeType: 1,
    tagName: 'A',
    target: '_blank',
    href: attrs.href,
    dataset: {},
    hasAttribute: (k) => k === 'href',
    getAttribute: (k) => attrs[k] || null,
    setAttribute: (k, v) => { attrs[k] = v; }
  };
  let stopped = false;
  const clickEvent = {
    type: 'click',
    defaultPrevented: false,
    composedPath: () => [fakeAnchor],
    stopPropagation: () => { stopped = true; }
  };
  for (const { fn } of g.docListeners.get('click') || []) {
    fn(clickEvent);
  }
  assert.equal(fakeAnchor.href, 'https://example.com/p?v=1');
  assert.equal(stopped, true);
  assert.ok(attrs.rel.includes('noopener'));

  // Live toggle via APPLY_LINK_GUARDIAN_SETTINGS
  let resp = null;
  g.runtimeListeners[0](
    { type: 'APPLY_LINK_GUARDIAN_SETTINGS', settings: { autoBypassRedirects: false, autoCleanCopiedLinks: true } },
    {},
    (r) => { resp = r; }
  );
  assert.equal(resp.ok, true);
  assert.equal(resp.settings.autoBypassRedirects, false);
  assert.equal(resp.settings.autoCleanCopiedLinks, true);
}

// Case D: Copy purification runs on window capture (before unlocker.js stopPropagation)
{
  const dirtyJumpUrl = `https://link.zhihu.com/?target=${encodeURIComponent(
    'https://www.bilibili.com/video/BV1xx411c7mD/?p=2&spm_id_from=333.1007&vd_source=abc123&xsec_token=KEEP_ME'
  )}`;
  const g = await runGuardianSandbox(
    'https://www.zhihu.com/question/456',
    { autoBypassRedirects: true, autoCleanCopiedLinks: true },
    new Map(),
    dirtyJumpUrl
  );

  // Confirm 'copy' and 'contextmenu' are registered on window in capture phase
  const copyEntries = g.winListeners.get('copy') || [];
  assert.equal(copyEntries.length, 1, 'copy listener must be attached on window');
  assert.equal(copyEntries[0].capture, true, 'copy listener must use capture phase');
  assert.equal((g.docListeners.get('copy') || []).length, 0, 'copy listener should not rely on document bubble');

  const ctxEntries = g.winListeners.get('contextmenu') || [];
  assert.equal(ctxEntries.length, 1, 'contextmenu listener must be attached on window');
  assert.equal(ctxEntries[0].capture, true, 'contextmenu listener must use capture phase');

  // Simulate unlocker.js registering a subsequent window capture listener that calls stopPropagation()
  let propagationStopped = false;
  let clipboardText = null;
  let prevented = false;
  const copyEvent = {
    clipboardData: {
      setData: (mime, val) => {
        if (mime === 'text/plain') clipboardText = val;
      }
    },
    preventDefault: () => { prevented = true; },
    stopPropagation: () => { propagationStopped = true; }
  };

  // Run link_guardian's window capture handler first, then simulated unlocker.js handler
  copyEntries[0].fn(copyEvent);
  copyEvent.stopPropagation();

  assert.equal(propagationStopped, true);
  assert.equal(prevented, true);
  assert.equal(
    clipboardText,
    'https://www.bilibili.com/video/BV1xx411c7mD/?p=2&xsec_token=KEEP_ME',
    'Copied URL must be unwrapped and stripped of trackers while keeping p & xsec_token'
  );

  // Normal non-URL text selection must NOT be touched
  clipboardText = null;
  prevented = false;
  g.setSelection('普通段落文字 https://example.com/?utm_source=1');
  copyEntries[0].fn(copyEvent);
  assert.equal(clipboardText, null);
  assert.equal(prevented, false);

  // When autoCleanCopiedLinks is disabled, standalone URL must NOT be intercepted
  g.runtimeListeners[0](
    { type: 'APPLY_LINK_GUARDIAN_SETTINGS', settings: { autoCleanCopiedLinks: false } },
    {},
    () => {}
  );
  g.setSelection(dirtyJumpUrl);
  copyEntries[0].fn(copyEvent);
  assert.equal(clipboardText, null);
  assert.equal(prevented, false);
}

console.log('ISOLATED-world link_guardian.js sandbox checks: OK');
console.log('\nALL LINK UNWRAPPER & UA SPOOFER TESTS PASSED 100%!');
