/* ==========================================================================
   Lumina Sniffer — External Redirect Unwrapper & URL Tracking Purifier
   Feature 4A: 25+ real jump-page redirect unwrappers (multi-hop + XSS guard)
   Feature 4B: 120+ tracking parameter purifier (with strict auth-param guard)
   ========================================================================== */
(function (root) {
  'use strict';

  const MAX_UNWRAP_HOPS = 4;
  const MAX_DECODE_PASSES = 3;

  // -------------------- Security Guard --------------------

  const DANGEROUS_SCHEME_RE = /^\s*(?:javascript|data|vbscript|file|blob|about|chrome|chrome-extension|edge|moz-extension|filesystem|view-source):/i;
  const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

  /**
   * Strictly validate that a candidate string is a safe http: or https: URL.
   * Rejects javascript:, data:, vbscript:, file:, blob:, control chars, etc.
   */
  function isSafeHttpUrl(candidate) {
    if (typeof candidate !== 'string') return false;
    const trimmed = candidate.trim();
    if (!trimmed || trimmed.length > 8192) return false;
    if (CONTROL_CHAR_RE.test(trimmed)) return false;
    if (DANGEROUS_SCHEME_RE.test(trimmed)) return false;
    if (!/^https?:\/\//i.test(trimmed)) return false;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      if (!parsed.hostname) return false;
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Detect whether a decoded candidate explicitly attempts a dangerous scheme
   * (used for telemetry / test assertions on blocked XSS attempts).
   */
  function isDangerousScheme(candidate) {
    if (typeof candidate !== 'string') return false;
    const stripped = candidate.replace(/[\u0000-\u0020\u007F]+/g, '');
    return DANGEROUS_SCHEME_RE.test(stripped);
  }

  function decodeHtmlEntities(str) {
    return str
      .replace(/&amp;/gi, '&')
      .replace(/&#x2f;/gi, '/')
      .replace(/&#47;/g, '/')
      .replace(/&#x3a;/gi, ':')
      .replace(/&#58;/g, ':');
  }

  /**
   * Try to safely decode base64 ONLY when the token starts with standard
   * base64 prefixes for "http://" (aHR0cDovLw) or "https://" (aHR0cHM6Ly8).
   */
  function tryDecodeBase64HttpUrl(raw) {
    if (typeof raw !== 'string') return null;
    const clean = raw.trim().replace(/-/g, '+').replace(/_/g, '/');
    if (!/^(?:aHR0cDovL[w-z0-9+/]|aHR0cHM6Ly[89+/])[A-Za-z0-9+/=]+$/.test(clean)) return null;
    try {
      const padded = clean.length % 4 === 0 ? clean : clean + '='.repeat(4 - (clean.length % 4));
      let decoded = '';
      if (typeof atob === 'function') {
        const bin = atob(padded);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) {
          bytes[i] = bin.charCodeAt(i);
        }
        if (typeof TextDecoder === 'function') {
          decoded = new TextDecoder('utf-8').decode(bytes);
        } else {
          decoded = bin;
        }
      } else if (typeof Buffer !== 'undefined') {
        decoded = Buffer.from(padded, 'base64').toString('utf8');
      } else {
        return null;
      }
      return decoded;
    } catch {
      return null;
    }
  }

  /**
   * Safely percent-decode a redirect parameter value up to MAX_DECODE_PASSES
   * times to handle double/triple-encoded URLs without throwing on malformed %.
   */
  function safeDecodeCandidate(rawVal) {
    if (typeof rawVal !== 'string') return '';
    let current = decodeHtmlEntities(rawVal.trim());

    // Handle Base64-encoded http(s):// payloads if encountered
    const b64 = tryDecodeBase64HttpUrl(current);
    if (b64) {
      current = b64.trim();
    }

    for (let i = 0; i < MAX_DECODE_PASSES; i++) {
      if (isSafeHttpUrl(current) || isDangerousScheme(current)) break;
      if (!/%[0-9A-Fa-f]{2}/.test(current)) break;
      try {
        const next = decodeURIComponent(current);
        if (next === current) break;
        current = next.trim();
      } catch {
        // Fallback: decode only valid percent sequences without breaking lone %
        const partial = current.replace(/%(?:25)*([0-9A-Fa-f]{2})/g, (match) => {
          try {
            return decodeURIComponent(match);
          } catch {
            return match;
          }
        });
        if (partial === current) break;
        current = partial.trim();
      }
    }

    return current;
  }

  /**
   * Extract raw query parameter value preserving literal '+' when appropriate,
   * while falling back to URLSearchParams.
   */
  function extractParamValues(parsedUrl, paramNames) {
    const results = [];
    for (const name of paramNames) {
      const val = parsedUrl.searchParams.get(name);
      if (val !== null && val !== '') {
        results.push(val);
      }
    }
    // Some jump pages (e.g. 51CTO /transfer?https://...) pass target as bare query string
    if (results.length === 0 && parsedUrl.search && parsedUrl.search.length > 1) {
      const bare = parsedUrl.search.slice(1) + (parsedUrl.hash || '');
      if (/^(?:https?(?::\/\/|%3a%2f%2f|%253a%252f%252f))/i.test(bare)) {
        results.push(bare);
      }
    }
    return results;
  }

  // -------------------- Feature 4A: Redirect Rules (25+ Real Sites) --------------------

  const REDIRECT_RULES = [
    {
      id: 'zhihu',
      name: '知乎外链中转',
      hostRe: /^link\.zhihu\.com$/i,
      params: ['target', 'url']
    },
    {
      id: 'csdn',
      name: 'CSDN 外链中转',
      hostRe: /^link\.csdn\.net$/i,
      params: ['target', 'url']
    },
    {
      id: 'jianshu',
      name: '简书外链中转',
      hostRe: /^(?:www\.)?jianshu\.com$/i,
      pathRe: /^\/go-wild(?:\/|$)/i,
      params: ['url', 'target']
    },
    {
      id: 'juejin',
      name: '掘金外链中转',
      hostRe: /^link\.juejin\.cn$/i,
      params: ['target', 'url']
    },
    {
      id: 'weibo',
      name: '微博外链中转',
      hostRe: /^(?:www\.|m\.|security\.)?weibo\.(?:cn|com)$/i,
      pathRe: /^\/(?:sinaurl|link)(?:\/|$)/i,
      params: ['u', 'url', 'toasturl', 'goto']
    },
    {
      id: 'bilibili',
      name: 'B站外链中转',
      hostRe: /^link\.bilibili\.com$/i,
      params: ['target', 'url', 'jump']
    },
    {
      id: 'bilibili_www',
      name: 'B站主站外链中转',
      hostRe: /^www\.bilibili\.com$/i,
      pathRe: /^\/(?:link|jump|read\/redirect|blackboard\/link)(?:\/|$)/i,
      params: ['target', 'url', 'jump']
    },
    {
      id: 'qq_pc',
      name: 'QQ 安全提示中转',
      hostRe: /^(?:c\d*\.pc|urlsec)\.qq\.com$/i,
      params: ['pfurl', 'url', 'target']
    },
    {
      id: 'qq_mail',
      name: 'QQ 邮箱外链中转',
      hostRe: /^(?:wx\.|ex)?mail\.qq\.com$/i,
      pathRe: /^\/(?:cgi-bin\/(?:readtemplate|redirect|mail_spam)|redirect|link|go)(?:\/|$)/i,
      params: ['gourl']
    },
    {
      id: 'qq_mail_template',
      name: 'QQ 邮箱安全提示页',
      hostRe: /^(?:wx\.|ex)?mail\.qq\.com$/i,
      pathRe: /(?:readtemplate|redirect|link)/i,
      params: ['gourl', 'url', 'target']
    },
    {
      id: 'wechat',
      name: '微信外链拦截提示',
      hostRe: /^weixin110\.qq\.com$/i,
      params: ['url', 'target', 'pfurl']
    },
    {
      id: 'douban',
      name: '豆瓣外链中转',
      hostRe: /^(?:www\.)?douban\.com$/i,
      pathRe: /^\/link2(?:\/|$)/i,
      params: ['url', 'target']
    },
    {
      id: 'gitee',
      name: 'Gitee 外链中转',
      hostRe: /^gitee\.com$/i,
      pathRe: /^\/link(?:\/|$)/i,
      params: ['target', 'url']
    },
    {
      id: 'oschina',
      name: '开源中国外链中转',
      hostRe: /^(?:www\.)?oschina\.net$/i,
      pathRe: /^\/action\/GoToLink(?:\/|$)/i,
      params: ['url', 'target']
    },
    {
      id: 'sspai',
      name: '少数派外链中转',
      hostRe: /^(?:www\.)?sspai\.com$/i,
      pathRe: /^\/link(?:\/|$)/i,
      params: ['target', 'url']
    },
    {
      id: 'yuque',
      name: '语雀外链中转',
      hostRe: /^(?:www\.)?yuque\.com$/i,
      pathRe: /^\/(?:r\/goto|go|redirect)(?:\/|$)/i,
      params: ['url', 'target']
    },
    {
      id: 'feishu',
      name: '飞书 / Lark 外链中转',
      hostRe: /^(?:security|link|open)\.(?:feishu\.cn|larksuite\.com)$/i,
      pathRe: /^\/(?:link\/safety|safety|redirect)(?:\/|$)/i,
      params: ['target', 'url']
    },
    {
      id: 'youtube',
      name: 'YouTube 外链中转',
      hostRe: /^(?:www\.|m\.)?youtube\.com$/i,
      pathRe: /^\/redirect(?:\/|$)/i,
      params: ['q', 'url']
    },
    {
      id: 'steam',
      name: 'Steam LinkFilter',
      hostRe: /^steamcommunity\.com$/i,
      pathRe: /^\/linkfilter(?:\/|$)/i,
      params: ['u', 'url']
    },
    {
      id: 'google',
      name: 'Google 外链跳转',
      hostRe: /^(?:www\.)?google(?:\.[a-z]{2,3}){1,2}$/i,
      pathRe: /^\/url(?:\/|$)/i,
      params: ['q', 'url']
    },
    {
      id: 'facebook_meta',
      name: 'Facebook / Instagram 外链中转',
      hostRe: /^lm?\.(?:facebook|instagram|messenger)\.com$/i,
      pathRe: /^\/l\.php$/i,
      params: ['u', 'url']
    },
    {
      id: 'reddit',
      name: 'Reddit 外链中转',
      hostRe: /^(?:out|www)\.reddit\.com$/i,
      pathRe: /^\/(?:t3_|out|$)/i,
      params: ['url', 'u']
    },
    {
      id: 'twitter_x',
      name: 'Twitter / X 外链中转',
      hostRe: /^(?:www\.|mobile\.)?(?:twitter|x)\.com$/i,
      pathRe: /^\/(?:i\/)?redirect(?:\/|$)/i,
      params: ['url', 'target']
    },
    {
      id: 'tencent_docs',
      name: '腾讯文档外链中转',
      hostRe: /^docs\.qq\.com$/i,
      pathRe: /^\/scenario\/link\.html$/i,
      params: ['url', 'u', 'target']
    },
    {
      id: 'segmentfault',
      name: 'SegmentFault 思否外链中转',
      hostRe: /^(?:link\.|www\.)?segmentfault\.com$/i,
      pathRe: /^(?:\/$|\/link(?:\/|$))/i,
      params: ['target', 'url']
    },
    {
      id: 'infoq',
      name: 'InfoQ 外链中转',
      hostRe: /^(?:link|xie)\.infoq\.cn$/i,
      pathRe: /^(?:\/$|\/link(?:\/|$))/i,
      params: ['target', 'url']
    },
    {
      id: '51cto',
      name: '51CTO 外链中转',
      hostRe: /^(?:www\.|blog\.)?51cto\.com$/i,
      pathRe: /^\/transfer(?:\/|$)/i,
      params: ['url', 'target']
    },
    {
      id: 'tencent_cloud',
      name: '腾讯云开发者社区外链中转',
      hostRe: /^cloud\.tencent\.com$/i,
      pathRe: /^\/developer\/tools\/blog-entry(?:\/|$)/i,
      params: ['target', 'url']
    },
    {
      id: 'tieba',
      name: '百度贴吧外链中转',
      hostRe: /^(?:tieba\.baidu\.com|jump2?\.bdimg\.com)$/i,
      pathRe: /^\/(?:safecheck\/index|mo\/q\/checkurl)(?:\/|$)/i,
      params: ['url', 'target']
    },
    {
      id: 'nowcoder',
      name: '牛客网外链中转',
      hostRe: /^(?:hd\.|www\.)?nowcoder\.com$/i,
      pathRe: /^\/link(?:\.html)?(?:\/|$)/i,
      params: ['target', 'url']
    },
    {
      id: 'linkedin',
      name: 'LinkedIn 外链中转',
      hostRe: /^(?:www\.)?linkedin\.com$/i,
      pathRe: /^\/safety\/go(?:\/|$)/i,
      params: ['url']
    },
    {
      id: 'slack',
      name: 'Slack 外链中转',
      hostRe: /^slack-redir\.net$/i,
      pathRe: /^\/link(?:\/|$)/i,
      params: ['url']
    },
    {
      id: 'vk',
      name: 'VK 外链中转',
      hostRe: /^(?:www\.|m\.)?vk\.com$/i,
      pathRe: /^\/away\.php$/i,
      params: ['to', 'url']
    },
    {
      id: 'ld246',
      name: '链滴外链中转',
      hostRe: /^(?:link\.)?ld246\.com$/i,
      pathRe: /^(?:\/$|\/forward(?:\/|$))/i,
      params: ['goto', 'url', 'target']
    },
    {
      id: 'afdian',
      name: '爱发电外链中转',
      hostRe: /^(?:www\.)?afdian\.(?:com|net)$/i,
      pathRe: /^\/link(?:\/|$)/i,
      params: ['target', 'url']
    }
  ];

  // Generic redirect safety guards (never touch OAuth/SSO/login/share/archive)
  const GENERIC_EXCLUDED_HOST_RE = /(?:^|\.)(?:archive\.org|translate\.google\.|webcache\.googleusercontent\.|accounts\.|auth\.|oauth\.|sso\.|login\.|passport\.|id\.)/i;
  const GENERIC_EXCLUDED_PATH_RE = /\/(?:oauth\d*|auth|authorize|login|signin|sign-in|logout|signout|sso|passport|account|session|callback|share|sharer|intent|embed|player|proxy)(?:\/|$)/i;
  const GENERIC_REDIRECT_PATH_RE = /(?:^|\/)(?:redirect|redirector|jump|jump2|go|go-wild|goto|gotolink|link|link2|linkfilter|out|away|leave|exit|forward|transfer|safelink)(?:\.(?:html?|php|jsp|aspx?|cgi))?(?:\/|$)/i;
  const GENERIC_REDIRECT_HOST_RE = /^(?:link|out|jump|redir|redirect|go)\./i;
  const GENERIC_REDIRECT_PARAMS = ['target', 'url', 'u', 'to', 'q', 'goto', 'dest', 'destination', 'redirect', 'redirect_url', 'link', 'href', 'pfurl', 'gourl', 'out'];

  /**
   * Single-hop redirect extraction.
   * Returns { matched, ruleId, targetUrl, blockedUnsafe }.
   */
  function unwrapSingleHop(urlStr) {
    if (!isSafeHttpUrl(urlStr)) {
      return { matched: false, ruleId: null, targetUrl: null, blockedUnsafe: false };
    }
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch {
      return { matched: false, ruleId: null, targetUrl: null, blockedUnsafe: false };
    }

    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname || '/';

    // 1. Check explicit curated rules first
    for (const rule of REDIRECT_RULES) {
      if (!rule.hostRe.test(host)) continue;
      if (rule.pathRe && !rule.pathRe.test(pathname)) continue;
      // For generic host-only rules like bilibili/segmentfault/infoq, avoid non-redirect paths
      const rawCandidates = extractParamValues(parsed, rule.params);
      if (rawCandidates.length === 0) continue;

      for (const raw of rawCandidates) {
        const decoded = safeDecodeCandidate(raw);
        if (isDangerousScheme(decoded)) {
          return { matched: true, ruleId: rule.id, targetUrl: null, blockedUnsafe: true };
        }
        if (isSafeHttpUrl(decoded)) {
          return { matched: true, ruleId: rule.id, targetUrl: decoded, blockedUnsafe: false };
        }
      }
      continue;
    }

    // 2. Generic safe redirect detection (strictly gated)
    if (GENERIC_EXCLUDED_HOST_RE.test(host) || GENERIC_EXCLUDED_PATH_RE.test(pathname)) {
      return { matched: false, ruleId: null, targetUrl: null, blockedUnsafe: false };
    }
    const looksLikeRedirect = GENERIC_REDIRECT_PATH_RE.test(pathname) || GENERIC_REDIRECT_HOST_RE.test(host);
    if (!looksLikeRedirect) {
      return { matched: false, ruleId: null, targetUrl: null, blockedUnsafe: false };
    }

    const rawCandidates = extractParamValues(parsed, GENERIC_REDIRECT_PARAMS);
    for (const raw of rawCandidates) {
      const decoded = safeDecodeCandidate(raw);
      if (isDangerousScheme(decoded)) {
        return { matched: true, ruleId: 'generic', targetUrl: null, blockedUnsafe: true };
      }
      // Generic rule requires the decoded value to be a full http(s):// URL
      if (!isSafeHttpUrl(decoded)) continue;
      try {
        const targetHost = new URL(decoded).hostname.toLowerCase();
        // Avoid self-bouncing generic routes on the exact same host unless subdomain is a dedicated link.* host
        if (targetHost === host && !GENERIC_REDIRECT_HOST_RE.test(host)) {
          continue;
        }
      } catch {
        continue;
      }
      return { matched: true, ruleId: 'generic', targetUrl: decoded, blockedUnsafe: false };
    }

    return { matched: false, ruleId: null, targetUrl: null, blockedUnsafe: false };
  }

  /**
   * Unwrap multi-layer nested redirect URLs up to maxHops (default 4).
   * Returns full detail object for UI, content scripts, and tests.
   */
  function unwrapRedirectUrlDetail(urlStr, options) {
    const originalUrl = typeof urlStr === 'string' ? urlStr : '';
    const maxHops = Math.max(1, Math.min(8, Number(options && options.maxHops) || MAX_UNWRAP_HOPS));

    if (!isSafeHttpUrl(originalUrl)) {
      return {
        url: originalUrl,
        originalUrl,
        unwrapped: false,
        hops: 0,
        matchedRules: [],
        blockedUnsafe: isDangerousScheme(originalUrl)
      };
    }

    let current = originalUrl;
    const visited = new Set([current]);
    const matchedRules = [];
    let hops = 0;
    let blockedUnsafe = false;

    for (let i = 0; i < maxHops; i++) {
      const step = unwrapSingleHop(current);
      if (step.blockedUnsafe) {
        blockedUnsafe = true;
        // Abort entire chain if any hop attempts a dangerous scheme (XSS defense)
        return {
          url: originalUrl,
          originalUrl,
          unwrapped: false,
          hops: 0,
          matchedRules: [],
          blockedUnsafe: true
        };
      }
      if (!step.matched || !step.targetUrl) break;
      if (!isSafeHttpUrl(step.targetUrl)) {
        blockedUnsafe = true;
        return {
          url: originalUrl,
          originalUrl,
          unwrapped: false,
          hops: 0,
          matchedRules: [],
          blockedUnsafe: true
        };
      }
      if (visited.has(step.targetUrl)) {
        // Cycle protection
        break;
      }
      visited.add(step.targetUrl);
      current = step.targetUrl;
      hops++;
      if (step.ruleId) matchedRules.push(step.ruleId);
    }

    return {
      url: current,
      originalUrl,
      unwrapped: hops > 0 && current !== originalUrl,
      hops,
      matchedRules,
      blockedUnsafe
    };
  }

  /**
   * Unwrap external redirect / jump-page URLs safely.
   * Returns final http(s) URL string, or original string if unchanged / unsafe.
   */
  function unwrapRedirectUrl(urlStr, options) {
    return unwrapRedirectUrlDetail(urlStr, options).url;
  }

  /**
   * Quick check whether a URL is a known safe redirect jump page.
   */
  function isRedirectUrl(urlStr) {
    const detail = unwrapRedirectUrlDetail(urlStr, { maxHops: 1 });
    return detail.unwrapped && !detail.blockedUnsafe;
  }

  // -------------------- Feature 4B: Tracking Parameter Purifier --------------------

  /**
   * SAFETY CRITICAL: Essential auth, signature, search, pagination, and content
   * parameters that must NEVER be removed under any circumstances.
   */
  const PROTECTED_PARAMS = [
    'xsec_token', 'share_token', 'token', 'access_token', 'refresh_token', 'id_token', 'auth_token',
    'csrf_token', 'xsrf_token', 'verify_token', 'oauth_token', 'oauth_verifier',
    'sign', 'sig', 'signature', 's', 'sn', 'hash', 'hmac', 'mac', 'digest', 'checksum', 'chk',
    'expires', 'expire', 'exp', 'e', 'timestamp', 'ts', 'nonce', 'salt',
    'key', 'apikey', 'api_key', 'access_key', 'secret', 'auth', 'authorization',
    'ticket', 'pass_ticket', 'exportkey', 'code', 'state', 'session', 'session_id', 'sid',
    'uid', 'uin', 'openid', 'unionid',
    'id', 'v', 'p', 't', 'q', 'query', 'keyword', 'keywords', 'kw', 'wd', 'word', 'search',
    'page', 'page_num', 'pn', 'offset', 'limit', 'size', 'sort', 'order', 'filter',
    'tab', 'type', 'cat', 'category', 'lang', 'locale', 'hl', 'lr',
    'note_id', 'bvid', 'aid', 'avid', 'cid', 'epid', 'ssid', 'mid', 'idx', 'biz', '__biz',
    'item_id', 'product_id', 'goods_id', 'sku', 'sku_id', 'article_id', 'post_id',
    'video_id', 'room_id', 'live_id', 'user_id', 'channel_id', 'list', 'index', 'start', 'end', 'time'
  ];

  const PROTECTED_PARAM_SET = new Set(PROTECTED_PARAMS);

  /**
   * 120+ known tracking / analytics / share-fingerprinting parameters.
   */
  const TRACKING_PARAMS = [
    // UTM family
    'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
    'utm_source_platform', 'utm_creative_format', 'utm_marketing_tactic', 'utm_name',
    'utm_cid', 'utm_reader', 'utm_viz_id', 'utm_pubreferrer', 'utm_swu',
    'utm_referrer', 'utm_social', 'utm_social-type', 'utm_psn',

    // Bilibili & Chinese video/share trackers
    'spm_id_from', 'vd_source', 'from_spmid', 'buvid', 'is_story_h5',
    'share_source', 'share_medium', 'share_plat', 'share_session_id',
    'share_tag', 'share_from', 'share_times', 'bbid', 'plat_id', 'unique_k',
    'seid', 'launch_id', 'msource', 'from_source', 'live_from', 'refer_from',

    // Alibaba / Taobao / Tmall / AliExpress
    'spm', 'scm', 'pvid', 'algo_pvid', 'algo_exp_id', 'algo_expid',
    'utparam', 'ali_trackid', 'ali_refid', 'tracelog', 'ut_sk', 'bc_fl_src',
    'share_crt_v',

    // Meta / Facebook / Instagram
    'fbclid', 'fb_action_ids', 'fb_action_types', 'fb_source', 'fb_ref',
    'igshid', 'igsh', 'ig_rid', 'ig_mid',

    // Google / YouTube / Ads
    'gclid', 'dclid', 'gbraid', 'wbraid', 'gclsrc', 'si',
    'gad_source', 'gad_campaignid', 'srsltid', '_gl', '_ga', '_gid',

    // Microsoft / Yandex / Twitter / TikTok / LinkedIn / Pinterest / Reddit / Affiliate
    'msclkid', 'yclid', 'ymclid', 'ysclid', 'twclid', 'ttclid', 'li_fat_id',
    'sccid', 'epik', 'rdt_cid', 'irclickid', 'cjevent', 'sclid', 'wmcid',

    // HubSpot / Mailchimp / Marketo / Email & CRM trackers
    '_hsenc', '_hsmi', 'hsctatracking', '__hstc', '__hssc', '__hsfp',
    'hsa_acc', 'hsa_cam', 'hsa_grp', 'hsa_ad', 'hsa_src', 'hsa_net',
    'hsa_ver', 'hsa_la', 'hsa_ol', 'hsa_kw', 'hsa_mt', 'hsa_tgt',
    'mc_cid', 'mc_eid', 'mkt_tok', 'oly_enc_id', 'oly_anon_id',
    'vero_id', 'vero_conv', 'wickedid', 'rb_clickid',
    's_cid', 'icid', 'ocid', 'ncid', 'cmpid', '_openstat',

    // Referrer & generic tracking
    'ref', 'ref_src', 'ref_url', 'ref_noscript', 'referer', 'referrer',
    'click_id', 'track_id', 'tracking_id', 'trk', 'trkcampaign', 'trkinfo', 'trackingid',

    // Chinese social / Xiaohongshu / Douyin / WeChat / Weibo / Baidu
    'tt_from', 'u_code', 'source_id',
    'xhsshare', 'appuid', 'apptime', 'share_id', 'share_type', 'share_way',
    'share_user_id', 'share_link_id', 'share_uid', 'share_app_name',
    'share_copy_from', 'share_scene', 'share_channel',
    'mpshare', 'sharer_sharetime', 'sharer_shareid', 'srcid',
    'enter_from', 'enter_method', 'is_from_webapp', 'sender_device', 'sender_web_id',
    'bd_vid', 'hmsr', 'hmpl', 'hmcu', 'hmkw', 'hmci', 'eqid',
    'from_wecom', 'from_weibo', 's_channel', 's_trans', 'author_share',
    'from_channel', 'from_page', 'from_app', 'from_share',

    // Yahoo / Verizon / Matomo / Piwik
    'guccounter', 'guce_referrer', 'guce_referrer_sig',
    'mtm_source', 'mtm_medium', 'mtm_campaign', 'mtm_keyword', 'mtm_content',
    'pk_source', 'pk_medium', 'pk_campaign', 'pk_kwd', 'pk_content'
  ];

  const TRACKING_PARAM_SET = new Set(TRACKING_PARAMS);

  const TRACKING_PARAM_PREFIXES = ['utm_', 'mtm_', 'pk_', 'stm_', 'hsa_'];
  const CODE_HOSTING_HOST_RE =
    /(?:^|\.)(?:github\.com|gitlab\.com|gitee\.com|codeberg\.org|bitbucket\.org|sr\.ht|gitea\.com|gitcode\.com|gitcode\.net)$/i;

  function isTrackingParam(paramName, hostname) {
    if (typeof paramName !== 'string' || !paramName) return false;
    const lower = paramName.toLowerCase();
    // Strict safety guard always wins
    if (PROTECTED_PARAM_SET.has(lower)) return false;
    // Preserve branch/tag `ref` query parameter on code hosting sites
    if (lower === 'ref' && hostname && CODE_HOSTING_HOST_RE.test(String(hostname).toLowerCase())) {
      return false;
    }
    if (TRACKING_PARAM_SET.has(lower)) return true;
    for (const prefix of TRACKING_PARAM_PREFIXES) {
      if (lower.startsWith(prefix)) return true;
    }
    return false;
  }

  /**
   * Strip tracking query parameters from an http(s) URL while preserving
   * essential authentication, content, search, and pagination parameters.
   *
   * @param {string} urlStr
   * @returns {{ url: string, originalUrl: string, cleaned: boolean, removedParams: string[] }}
   */
  function cleanTrackingUrl(urlStr) {
    const originalUrl = typeof urlStr === 'string' ? urlStr : '';
    if (!isSafeHttpUrl(originalUrl)) {
      return {
        url: originalUrl,
        originalUrl,
        cleaned: false,
        removedParams: []
      };
    }

    let parsed;
    try {
      parsed = new URL(originalUrl);
    } catch {
      return {
        url: originalUrl,
        originalUrl,
        cleaned: false,
        removedParams: []
      };
    }

    if (!parsed.search) {
      return {
        url: originalUrl,
        originalUrl,
        cleaned: false,
        removedParams: []
      };
    }

    const keysToDelete = [];
    const removedParams = [];
    const seenKeys = new Set();

    const host = parsed.hostname.toLowerCase();
    for (const [key] of parsed.searchParams.entries()) {
      if (isTrackingParam(key, host)) {
        removedParams.push(key);
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          keysToDelete.push(key);
        }
      }
    }

    if (keysToDelete.length === 0) {
      return {
        url: originalUrl,
        originalUrl,
        cleaned: false,
        removedParams: []
      };
    }

    for (const key of keysToDelete) {
      parsed.searchParams.delete(key);
    }

    return {
      url: parsed.toString(),
      originalUrl,
      cleaned: true,
      removedParams
    };
  }

  /**
   * Combined pipeline: unwrap external redirect jump-pages first,
   * then strip tracking parameters from the resulting safe target URL.
   */
  function cleanAndUnwrapUrl(urlStr, options) {
    const originalUrl = typeof urlStr === 'string' ? urlStr : '';
    const unwrapRes = unwrapRedirectUrlDetail(originalUrl, options);

    if (unwrapRes.blockedUnsafe) {
      return {
        url: originalUrl,
        originalUrl,
        unwrapped: false,
        unwrappedUrl: originalUrl,
        cleaned: false,
        changed: false,
        removedParams: [],
        hops: 0,
        matchedRules: [],
        blockedUnsafe: true
      };
    }

    const cleanRes = cleanTrackingUrl(unwrapRes.url);
    return {
      url: cleanRes.url,
      originalUrl,
      unwrapped: unwrapRes.unwrapped,
      unwrappedUrl: unwrapRes.url,
      cleaned: cleanRes.cleaned,
      changed: unwrapRes.unwrapped || cleanRes.cleaned,
      removedParams: cleanRes.removedParams,
      hops: unwrapRes.hops,
      matchedRules: unwrapRes.matchedRules,
      blockedUnsafe: false
    };
  }

  const api = {
    MAX_UNWRAP_HOPS,
    REDIRECT_RULES,
    TRACKING_PARAMS,
    TRACKING_PARAM_PREFIXES,
    PROTECTED_PARAMS,
    isSafeHttpUrl,
    isRedirectUrl,
    isTrackingParam,
    unwrapRedirectUrl,
    unwrapRedirectUrlDetail,
    cleanTrackingUrl,
    cleanAndUnwrapUrl
  };

  root.LuminaUrlCleaner = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
