/* ==========================================================================
   Lumina Sniffer — Tab Audio Booster, 3-Band EQ & Pure Digital Capture Protocol
   Shared between Service Worker, UI Panel, and MV3 Offscreen Document.
   ========================================================================== */
(function (root) {
  'use strict';

  const OFFSCREEN_DOCUMENT_PATH = 'src/offscreen/audio_recorder.html';
  const OFFSCREEN_REASONS = Object.freeze(['USER_MEDIA', 'AUDIO_PLAYBACK', 'BLOBS']);
  const OFFSCREEN_JUSTIFICATION =
    'Capture active tab audio/video stream for WebAudio volume boost, 3-band EQ, audio playback passthrough, pure digital recording, and anti-hotlink Blob URL media downloads.';

  const TARGET_OFFSCREEN = 'offscreen';
  const TARGET_SERVICE_WORKER = 'service_worker';

  const MIN_GAIN_PERCENT = 0;
  const DEFAULT_GAIN_PERCENT = 100;
  const MAX_GAIN_PERCENT = 600;

  const MIN_EQ_DB = -12;
  const MAX_EQ_DB = 12;

  const EQ_BAND_CONFIG = Object.freeze({
    bass: Object.freeze({ type: 'lowshelf', frequency: 120 }),
    mid: Object.freeze({ type: 'peaking', frequency: 1000, Q: 1.0 }),
    treble: Object.freeze({ type: 'highshelf', frequency: 8000 })
  });

  // Soft-knee safety limiter to prevent harsh clipping and speaker blowouts up to 600%
  const COMPRESSOR_CONFIG = Object.freeze({
    threshold: -6,
    knee: 12,
    ratio: 12,
    attack: 0.003,
    release: 0.15
  });

  const RECORDING_BITRATES = Object.freeze({
    audioBitsPerSecond: 192000,
    videoBitsPerSecond: 5000000
  });

  const MSG = Object.freeze({
    // Service Worker -> Offscreen commands
    AUDIO_OFFSCREEN_SET_BOOST: 'AUDIO_OFFSCREEN_SET_BOOST',
    AUDIO_OFFSCREEN_GET_STATE: 'AUDIO_OFFSCREEN_GET_STATE',
    AUDIO_OFFSCREEN_START_REC: 'AUDIO_OFFSCREEN_START_REC',
    AUDIO_OFFSCREEN_STOP_REC: 'AUDIO_OFFSCREEN_STOP_REC',
    AUDIO_OFFSCREEN_RELEASE_TAB: 'AUDIO_OFFSCREEN_RELEASE_TAB',
    AUDIO_OFFSCREEN_REVOKE_BLOB: 'AUDIO_OFFSCREEN_REVOKE_BLOB',
    AUDIO_OFFSCREEN_PING: 'AUDIO_OFFSCREEN_PING',
    OFFSCREEN_FETCH_TO_BLOB: 'OFFSCREEN_FETCH_TO_BLOB',
    OFFSCREEN_M3U8_START: 'OFFSCREEN_M3U8_START',
    OFFSCREEN_M3U8_CANCEL: 'OFFSCREEN_M3U8_CANCEL',
    OFFSCREEN_M3U8_CLEANUP: 'OFFSCREEN_M3U8_CLEANUP',

    // Offscreen -> Service Worker / UI notifications
    AUDIO_REC_READY: 'AUDIO_REC_READY',
    AUDIO_REC_ERROR: 'AUDIO_REC_ERROR',
    AUDIO_STATE_CHANGED: 'AUDIO_STATE_CHANGED',
    M3U8_JOB_PROGRESS: 'M3U8_JOB_PROGRESS',
    M3U8_JOB_READY: 'M3U8_JOB_READY',
    M3U8_JOB_ERROR: 'M3U8_JOB_ERROR',
    M3U8_JOB_UPDATED: 'M3U8_JOB_UPDATED',

    // UI Panel -> Service Worker bridge commands
    AUDIO_TAB_SET_BOOST: 'AUDIO_TAB_SET_BOOST',
    AUDIO_TAB_GET_STATE: 'AUDIO_TAB_GET_STATE',
    AUDIO_TAB_START_REC: 'AUDIO_TAB_START_REC',
    AUDIO_TAB_STOP_REC: 'AUDIO_TAB_STOP_REC',
    AUDIO_TAB_RESET: 'AUDIO_TAB_RESET',
    M3U8_BG_START: 'M3U8_BG_START',
    M3U8_BG_CANCEL: 'M3U8_BG_CANCEL',
    M3U8_BG_GET_JOBS: 'M3U8_BG_GET_JOBS',
    M3U8_BG_DISMISS_JOB: 'M3U8_BG_DISMISS_JOB'
  });

  const OFFSCREEN_COMMAND_TYPES = Object.freeze([
    MSG.AUDIO_OFFSCREEN_SET_BOOST,
    MSG.AUDIO_OFFSCREEN_GET_STATE,
    MSG.AUDIO_OFFSCREEN_START_REC,
    MSG.AUDIO_OFFSCREEN_STOP_REC,
    MSG.AUDIO_OFFSCREEN_RELEASE_TAB,
    MSG.AUDIO_OFFSCREEN_REVOKE_BLOB,
    MSG.AUDIO_OFFSCREEN_PING,
    MSG.OFFSCREEN_FETCH_TO_BLOB,
    MSG.OFFSCREEN_M3U8_START,
    MSG.OFFSCREEN_M3U8_CANCEL,
    MSG.OFFSCREEN_M3U8_CLEANUP
  ]);

  const EQ_PRESETS = Object.freeze({
    flat: Object.freeze({
      id: 'flat',
      name: '原声平衡',
      label: '原声平衡',
      description: '零染色还原原始音频',
      bass: 0,
      mid: 0,
      treble: 0
    }),
    voice: Object.freeze({
      id: 'voice',
      name: '人声清晰',
      label: '人声清晰 / 网课',
      description: '增强人声中频，收敛低频闷响，适合网课与播客',
      bass: -3,
      mid: 5,
      treble: 2
    }),
    bass: Object.freeze({
      id: 'bass',
      name: '重低音增强',
      label: '重低音增强',
      description: '加强低频下潜与律动感，适合音乐与现场',
      bass: 8,
      mid: -1,
      treble: 1
    }),
    treble: Object.freeze({
      id: 'treble',
      name: '清晰高音',
      label: '清晰高音',
      description: '提亮高频细节与空间通透感',
      bass: -1,
      mid: 1,
      treble: 7
    }),
    cinema: Object.freeze({
      id: 'cinema',
      name: '影院动态',
      label: '影院动态',
      description: '低频震撼与高频临场感并重，适合影视大片',
      bass: 6,
      mid: -2,
      treble: 5
    })
  });

  const EQ_PRESET_LIST = Object.freeze([
    EQ_PRESETS.flat,
    EQ_PRESETS.voice,
    EQ_PRESETS.bass,
    EQ_PRESETS.treble,
    EQ_PRESETS.cinema
  ]);

  function hasNumericValue(val) {
    return val !== undefined && val !== null && val !== '' && typeof val !== 'boolean';
  }

  function clampGainPercent(pct) {
    if (!hasNumericValue(pct)) return DEFAULT_GAIN_PERCENT;
    const num = Number(pct);
    if (Number.isNaN(num)) return DEFAULT_GAIN_PERCENT;
    if (num <= MIN_GAIN_PERCENT) return MIN_GAIN_PERCENT;
    if (num >= MAX_GAIN_PERCENT) return MAX_GAIN_PERCENT;
    const rounded = Math.round(num);
    return rounded === 0 ? 0 : rounded;
  }

  function clampEqDb(db) {
    if (!hasNumericValue(db)) return 0;
    const num = Number(db);
    if (Number.isNaN(num)) return 0;
    if (num <= MIN_EQ_DB) return MIN_EQ_DB;
    if (num >= MAX_EQ_DB) return MAX_EQ_DB;
    const rounded = Math.round(num * 10) / 10;
    return rounded === 0 ? 0 : rounded;
  }

  function gainPercentToLinear(pct) {
    return clampGainPercent(pct) / 100;
  }

  function findMatchingEqPreset(bass, mid, treble, preferredPresetId) {
    const b = clampEqDb(bass);
    const m = clampEqDb(mid);
    const t = clampEqDb(treble);

    if (preferredPresetId && Object.prototype.hasOwnProperty.call(EQ_PRESETS, preferredPresetId)) {
      const pref = EQ_PRESETS[preferredPresetId];
      if (pref.bass === b && pref.mid === m && pref.treble === t) {
        return pref.id;
      }
    }

    for (const preset of EQ_PRESET_LIST) {
      if (preset.bass === b && preset.mid === m && preset.treble === t) {
        return preset.id;
      }
    }
    return 'custom';
  }

  function normalizeAudioConfig(cfg) {
    const src = cfg && typeof cfg === 'object' ? cfg : {};
    const gainPercent = clampGainPercent(src.gainPercent);

    const rawPreset = typeof src.eqPreset === 'string' ? src.eqPreset.trim().toLowerCase() : '';
    const presetObj = Object.prototype.hasOwnProperty.call(EQ_PRESETS, rawPreset)
      ? EQ_PRESETS[rawPreset]
      : null;

    const hasBass = hasNumericValue(src.bass);
    const hasMid = hasNumericValue(src.mid);
    const hasTreble = hasNumericValue(src.treble);
    const hasExplicitBands = hasBass || hasMid || hasTreble;

    let bass;
    let mid;
    let treble;
    let eqPreset;

    if (presetObj && !hasExplicitBands) {
      bass = presetObj.bass;
      mid = presetObj.mid;
      treble = presetObj.treble;
      eqPreset = presetObj.id;
    } else {
      const base = presetObj || EQ_PRESETS.flat;
      bass = hasBass ? clampEqDb(src.bass) : base.bass;
      mid = hasMid ? clampEqDb(src.mid) : base.mid;
      treble = hasTreble ? clampEqDb(src.treble) : base.treble;
      eqPreset = findMatchingEqPreset(bass, mid, treble, presetObj ? presetObj.id : '');
    }

    return {
      gainPercent,
      eqPreset,
      bass,
      mid,
      treble
    };
  }

  function isDefaultAudioConfig(cfg) {
    const normalized = normalizeAudioConfig(cfg);
    return (
      normalized.gainPercent === DEFAULT_GAIN_PERCENT &&
      normalized.bass === 0 &&
      normalized.mid === 0 &&
      normalized.treble === 0
    );
  }

  function normalizeRecordingMode(mode) {
    return String(mode || '').trim().toLowerCase() === 'video' ? 'video' : 'audio';
  }

  function createDefaultTabAudioState(tabId) {
    return {
      tabId: tabId != null ? Number(tabId) : null,
      active: false,
      hasVideoTrack: false,
      gainPercent: DEFAULT_GAIN_PERCENT,
      eqPreset: 'flat',
      bass: 0,
      mid: 0,
      treble: 0,
      recording: false,
      recordingMode: null,
      startedAt: null,
      mimeType: '',
      recordedBytes: 0,
      chunksCount: 0
    };
  }

  const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

  function sanitizeTitleForFilename(title) {
    let clean = String(title || '')
      .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[.\s_]+|[.\s_]+$/g, '');
    if (clean.length > 48) {
      clean = clean.slice(0, 48).replace(/[.\s_]+$/g, '');
    }
    if (!clean) return '标签页';
    if (WINDOWS_RESERVED_RE.test(clean)) {
      clean = '_' + clean;
    }
    return clean;
  }

  function formatTimestampCompact(ts) {
    const d = new Date(Number.isFinite(ts) ? ts : Date.now());
    const pad = (n) => String(n).padStart(2, '0');
    return (
      `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_` +
      `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
    );
  }

  function buildRecordingFilename(mode, pageTitle, ext, timestamp) {
    const safeMode = normalizeRecordingMode(mode);
    const prefix = safeMode === 'video' ? '轻羽内录_录屏' : '轻羽内录_音频';
    const safeTitle = sanitizeTitleForFilename(pageTitle);
    const stamp = formatTimestampCompact(timestamp);
    const safeExt = String(ext || 'webm').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'webm';
    return `${prefix}_${safeTitle}_${stamp}.${safeExt}`;
  }

  function isOffscreenCommand(type) {
    return OFFSCREEN_COMMAND_TYPES.includes(type);
  }

  const api = {
    // Constants
    OFFSCREEN_DOCUMENT_PATH,
    OFFSCREEN_REASONS,
    OFFSCREEN_JUSTIFICATION,
    TARGET_OFFSCREEN,
    TARGET_SERVICE_WORKER,
    MIN_GAIN_PERCENT,
    DEFAULT_GAIN_PERCENT,
    MAX_GAIN_PERCENT,
    MIN_EQ_DB,
    MAX_EQ_DB,
    EQ_BAND_CONFIG,
    COMPRESSOR_CONFIG,
    RECORDING_BITRATES,

    // Messages (grouped and top-level for convenience)
    MSG,
    OFFSCREEN_COMMAND_TYPES,
    ...MSG,

    // Presets
    EQ_PRESETS,
    EQ_PRESET_LIST,

    // Helpers
    clampGainPercent,
    clampEqDb,
    gainPercentToLinear,
    findMatchingEqPreset,
    normalizeAudioConfig,
    isDefaultAudioConfig,
    normalizeRecordingMode,
    createDefaultTabAudioState,
    buildRecordingFilename,
    isOffscreenCommand
  };

  root.LuminaAudioProtocol = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
