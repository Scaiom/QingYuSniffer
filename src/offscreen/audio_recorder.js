/* ==========================================================================
   Lumina Sniffer — MV3 Offscreen Tab Audio Booster, 3-Band EQ & Pure Recorder
   Manages per-tab chrome.tabCapture MediaStreams, WebAudio processing chains
   (always preserving live audio playback), and pure digital MediaRecorder.
   ========================================================================== */
(function (root) {
  'use strict';

  const protocol =
    root.LuminaAudioProtocol ||
    (typeof require === 'function' ? require('../shared/audio_protocol.js') : null);

  if (!protocol) {
    throw new Error('LuminaAudioProtocol must be loaded before audio_recorder.js');
  }

  let m3u8Module = root.LuminaM3u8 || null;
  if (!m3u8Module && typeof require === 'function') {
    try {
      m3u8Module = require('../ui/m3u8_downloader.js');
    } catch {
      m3u8Module = null;
    }
  }

  const {
    MSG,
    TARGET_OFFSCREEN,
    TARGET_SERVICE_WORKER,
    EQ_BAND_CONFIG,
    COMPRESSOR_CONFIG,
    RECORDING_BITRATES,
    normalizeAudioConfig,
    isDefaultAudioConfig,
    gainPercentToLinear,
    normalizeRecordingMode,
    createDefaultTabAudioState,
    buildRecordingFilename,
    isOffscreenCommand
  } = protocol;

  const BLOB_AUTO_REVOKE_MS = 5 * 60 * 1000; // 5-minute safety TTL if SW never calls revoke
  const RECORDER_STOP_TIMEOUT_MS = 8000;
  const RECORDER_TIMESLICE_MS = 1000;

  const AUDIO_MIME_CANDIDATES = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/ogg'
  ];

  const VIDEO_MIME_CANDIDATES = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=h264,opus',
    'video/webm'
  ];

  function mimeToExtension(mimeType, mode) {
    const m = String(mimeType || '').toLowerCase();
    if (m.includes('ogg')) return 'ogg';
    if (m.includes('mp4')) return mode === 'video' ? 'mp4' : 'm4a';
    return 'webm';
  }

  function pickSupportedMimeType(mode, MediaRecorderCtor) {
    const candidates = mode === 'video' ? VIDEO_MIME_CANDIDATES : AUDIO_MIME_CANDIDATES;
    if (!MediaRecorderCtor || typeof MediaRecorderCtor.isTypeSupported !== 'function') {
      return candidates[0];
    }
    for (const mime of candidates) {
      try {
        if (MediaRecorderCtor.isTypeSupported(mime)) return mime;
      } catch {
        // Ignore unsupported MIME query errors
      }
    }
    return '';
  }

  function setAudioParamSmooth(param, value, currentTime) {
    if (!param) return;
    try {
      if (typeof param.setTargetAtTime === 'function' && Number.isFinite(currentTime)) {
        param.setTargetAtTime(value, currentTime, 0.015);
        return;
      }
    } catch {
      // Fallback to direct assignment
    }
    param.value = value;
  }

  function createAudioHubManager(deps = {}) {
    const getUserMediaFn =
      deps.getUserMedia ||
      ((constraints) => {
        if (
          typeof navigator === 'undefined' ||
          !navigator.mediaDevices ||
          typeof navigator.mediaDevices.getUserMedia !== 'function'
        ) {
          return Promise.reject(new Error('当前环境不支持 navigator.mediaDevices.getUserMedia'));
        }
        return navigator.mediaDevices.getUserMedia(constraints);
      });

    const AudioContextCtor =
      deps.AudioContext ||
      (typeof AudioContext !== 'undefined'
        ? AudioContext
        : typeof webkitAudioContext !== 'undefined'
          ? webkitAudioContext
          : null);

    const MediaStreamCtor =
      deps.MediaStream || (typeof MediaStream !== 'undefined' ? MediaStream : null);

    const MediaRecorderCtor =
      deps.MediaRecorder || (typeof MediaRecorder !== 'undefined' ? MediaRecorder : null);

    const BlobCtor = deps.Blob || (typeof Blob !== 'undefined' ? Blob : null);

    const createObjectURLFn =
      deps.createObjectURL || ((blob) => URL.createObjectURL(blob));

    const revokeObjectURLFn =
      deps.revokeObjectURL || ((url) => URL.revokeObjectURL(url));

    const sendRuntimeMessageFn =
      deps.sendRuntimeMessage ||
      ((payload) => {
        if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
          return chrome.runtime.sendMessage(payload).catch(() => {});
        }
        return Promise.resolve();
      });

    const fetchFn =
      deps.fetch ||
      ((input, init) => {
        if (typeof fetch !== 'function') {
          return Promise.reject(new Error('当前环境不支持 fetch'));
        }
        return fetch(input, init);
      });

    /** @type {Map<number, object>} */
    const sessions = new Map();

    /** @type {Map<string, { tabId: number, opfsFileName?: string, createdAt: number, timerId: any }>} */
    const activeBlobUrls = new Map();

    /** @type {Map<string, { jobId: string, controller: any, cancelled: boolean }>} */
    const m3u8Jobs = new Map();
    const activeOpfsFiles = new Set();

    let recordingSeq = 0;

    function mergeAudioConfig(baseConfig, incoming) {
      const base = normalizeAudioConfig(baseConfig);
      if (!incoming || typeof incoming !== 'object') return base;

      const hasGain = incoming.gainPercent !== undefined;
      const hasPreset = incoming.eqPreset !== undefined;
      const hasBandPatch =
        incoming.bass !== undefined ||
        incoming.mid !== undefined ||
        incoming.treble !== undefined;

      if (!hasGain && !hasPreset && !hasBandPatch) {
        return base;
      }

      const mergedInput = {
        gainPercent: hasGain ? incoming.gainPercent : base.gainPercent
      };

      if (hasPreset && !hasBandPatch) {
        mergedInput.eqPreset = incoming.eqPreset;
      } else {
        if (hasPreset) mergedInput.eqPreset = incoming.eqPreset;
        mergedInput.bass = incoming.bass !== undefined ? incoming.bass : base.bass;
        mergedInput.mid = incoming.mid !== undefined ? incoming.mid : base.mid;
        mergedInput.treble = incoming.treble !== undefined ? incoming.treble : base.treble;
      }

      return normalizeAudioConfig(mergedInput);
    }

    function buildStateSnapshot(tabId, session) {
      if (!session) {
        return createDefaultTabAudioState(tabId);
      }
      const rec = session.recorderState;
      const cfg = session.config;
      const liveVideoTracks =
        session.stream && typeof session.stream.getVideoTracks === 'function'
          ? session.stream.getVideoTracks().filter((t) => t.readyState !== 'ended')
          : [];
      return {
        tabId: session.tabId,
        active: Boolean(session.active),
        hasVideoTrack: liveVideoTracks.length > 0,
        gainPercent: cfg.gainPercent,
        eqPreset: cfg.eqPreset,
        bass: cfg.bass,
        mid: cfg.mid,
        treble: cfg.treble,
        recording: Boolean(rec && rec.active),
        recordingMode: rec && rec.active ? rec.mode : null,
        startedAt: rec && rec.active ? rec.startedAt : null,
        mimeType: rec && rec.active ? rec.mimeType : '',
        recordedBytes: rec ? rec.bytes : 0,
        chunksCount: rec ? rec.chunks.length : 0
      };
    }

    function emitStateChanged(tabId) {
      const session = sessions.get(tabId) || null;
      const state = buildStateSnapshot(tabId, session);
      sendRuntimeMessageFn({
        target: TARGET_SERVICE_WORKER,
        type: MSG.AUDIO_STATE_CHANGED,
        tabId,
        state
      });
      return state;
    }

    function registerBlobUrl(blobUrl, tabId, extra = {}) {
      const ttlMs = Number(extra.ttlMs) > 0 ? Number(extra.ttlMs) : BLOB_AUTO_REVOKE_MS;
      const opfsFileName = extra.opfsFileName || '';
      if (opfsFileName) activeOpfsFiles.add(opfsFileName);
      const timerId = setTimeout(() => {
        revokeBlobUrl(blobUrl);
      }, ttlMs);
      if (timerId && typeof timerId.unref === 'function') {
        timerId.unref();
      }
      activeBlobUrls.set(blobUrl, {
        tabId,
        opfsFileName,
        createdAt: Date.now(),
        timerId
      });
    }

    function revokeBlobUrl(blobUrl) {
      if (!blobUrl || typeof blobUrl !== 'string') return false;
      const entry = activeBlobUrls.get(blobUrl);
      if (entry) {
        if (entry.timerId) clearTimeout(entry.timerId);
        activeBlobUrls.delete(blobUrl);
        if (entry.opfsFileName) {
          activeOpfsFiles.delete(entry.opfsFileName);
          const downloader = m3u8Module || root.LuminaM3u8;
          if (downloader && typeof downloader.removeOpfsTempFile === 'function') {
            downloader.removeOpfsTempFile(entry.opfsFileName).catch(() => {});
          }
        }
      }
      try {
        revokeObjectURLFn(blobUrl);
        return true;
      } catch {
        return false;
      }
    }

    function revokeAllBlobUrls() {
      for (const blobUrl of Array.from(activeBlobUrls.keys())) {
        revokeBlobUrl(blobUrl);
      }
    }

    function applyConfigToGraph(session, nextConfig) {
      const normalized = normalizeAudioConfig(nextConfig);
      session.config = normalized;
      if (!session.audioCtx) return normalized;

      const now = session.audioCtx.currentTime;
      setAudioParamSmooth(session.bassFilter && session.bassFilter.gain, normalized.bass, now);
      setAudioParamSmooth(session.midFilter && session.midFilter.gain, normalized.mid, now);
      setAudioParamSmooth(session.trebleFilter && session.trebleFilter.gain, normalized.treble, now);
      setAudioParamSmooth(
        session.gainNode && session.gainNode.gain,
        gainPercentToLinear(normalized.gainPercent),
        now
      );

      if (session.audioCtx.state === 'suspended' && typeof session.audioCtx.resume === 'function') {
        session.audioCtx.resume().catch(() => {});
      }
      return normalized;
    }

    function buildAudioGraph(stream, initialConfig) {
      if (!AudioContextCtor) {
        throw new Error('当前浏览器不支持 WebAudio AudioContext');
      }
      const audioTracks = stream.getAudioTracks();
      if (!audioTracks.length) {
        throw new Error('未能从标签页获取到音轨，请确认页面允许音频捕获');
      }

      const audioCtx = new AudioContextCtor();
      const audioOnlyStream = MediaStreamCtor ? new MediaStreamCtor(audioTracks) : stream;
      const sourceNode = audioCtx.createMediaStreamSource(audioOnlyStream);

      // 3-Band EQ: Bass (lowshelf 120Hz) -> Mid (peaking 1000Hz, Q=1.0) -> Treble (highshelf 8000Hz)
      const bassFilter = audioCtx.createBiquadFilter();
      bassFilter.type = EQ_BAND_CONFIG.bass.type;
      bassFilter.frequency.value = EQ_BAND_CONFIG.bass.frequency;
      bassFilter.gain.value = initialConfig.bass;

      const midFilter = audioCtx.createBiquadFilter();
      midFilter.type = EQ_BAND_CONFIG.mid.type;
      midFilter.frequency.value = EQ_BAND_CONFIG.mid.frequency;
      midFilter.Q.value = EQ_BAND_CONFIG.mid.Q;
      midFilter.gain.value = initialConfig.mid;

      const trebleFilter = audioCtx.createBiquadFilter();
      trebleFilter.type = EQ_BAND_CONFIG.treble.type;
      trebleFilter.frequency.value = EQ_BAND_CONFIG.treble.frequency;
      trebleFilter.gain.value = initialConfig.treble;

      // Volume Gain (0.0 .. 6.0 for 0% .. 600%)
      const gainNode = audioCtx.createGain();
      gainNode.gain.value = gainPercentToLinear(initialConfig.gainPercent);

      // Soft limiter DynamicsCompressorNode to prevent harsh clipping / speaker blowouts
      const compressorNode = audioCtx.createDynamicsCompressor();
      compressorNode.threshold.value = COMPRESSOR_CONFIG.threshold;
      compressorNode.knee.value = COMPRESSOR_CONFIG.knee;
      compressorNode.ratio.value = COMPRESSOR_CONFIG.ratio;
      compressorNode.attack.value = COMPRESSOR_CONFIG.attack;
      compressorNode.release.value = COMPRESSOR_CONFIG.release;

      // CRITICAL MV3 tabCapture passthrough chain:
      // source -> bass -> mid -> treble -> gain -> compressor -> audioCtx.destination
      sourceNode.connect(bassFilter);
      bassFilter.connect(midFilter);
      midFilter.connect(trebleFilter);
      trebleFilter.connect(gainNode);
      gainNode.connect(compressorNode);
      compressorNode.connect(audioCtx.destination);

      if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
        audioCtx.resume().catch(() => {});
      }

      return {
        audioCtx,
        sourceNode,
        bassFilter,
        midFilter,
        trebleFilter,
        gainNode,
        compressorNode
      };
    }

    async function acquireTabStream(streamId, includeVideo) {
      if (!streamId || typeof streamId !== 'string') {
        throw new Error('缺少有效的 tabCapture streamId');
      }
      const constraints = {
        audio: {
          mandatory: {
            chromeMediaSource: 'tab',
            chromeMediaSourceId: streamId
          }
        },
        video: includeVideo
          ? {
              mandatory: {
                chromeMediaSource: 'tab',
                chromeMediaSourceId: streamId,
                maxWidth: 1920,
                maxHeight: 1080,
                maxFrameRate: 30
              }
            }
          : false
      };
      return getUserMediaFn(constraints);
    }

    function teardownSessionResources(session) {
      if (!session) return;
      session.active = false;

      if (session.trackEndedCleanups) {
        for (const cleanup of session.trackEndedCleanups) {
          try {
            cleanup();
          } catch {
            // Ignore cleanup listener removal errors
          }
        }
        session.trackEndedCleanups = [];
      }

      // Disconnect WebAudio graph nodes safely
      const nodes = [
        session.sourceNode,
        session.bassFilter,
        session.midFilter,
        session.trebleFilter,
        session.gainNode,
        session.compressorNode,
        session.processedDestNode
      ];
      for (const node of nodes) {
        if (node && typeof node.disconnect === 'function') {
          try {
            node.disconnect();
          } catch {
            // Ignore disconnect errors
          }
        }
      }

      // Close AudioContext
      if (session.audioCtx && typeof session.audioCtx.close === 'function') {
        try {
          if (session.audioCtx.state !== 'closed') {
            Promise.resolve(session.audioCtx.close()).catch(() => {});
          }
        } catch {
          // Ignore close errors
        }
      }

      // Stop all MediaStream tracks so Chrome releases tab capture indicator cleanly
      if (session.stream && typeof session.stream.getTracks === 'function') {
        for (const track of session.stream.getTracks()) {
          try {
            track.stop();
          } catch {
            // Ignore stop errors
          }
        }
      }

      session.audioCtx = null;
      session.sourceNode = null;
      session.bassFilter = null;
      session.midFilter = null;
      session.trebleFilter = null;
      session.gainNode = null;
      session.compressorNode = null;
      session.processedDestNode = null;
      session.stream = null;
    }

    function stopVideoTracksOnly(session) {
      if (!session || !session.stream) return;
      const videoTracks = session.stream.getVideoTracks();
      for (const track of videoTracks) {
        try {
          track.stop();
          if (typeof session.stream.removeTrack === 'function') {
            session.stream.removeTrack(track);
          }
        } catch {
          // Ignore
        }
      }
      session.hasVideoTrack = false;
    }

    function attachTrackEndedListeners(session) {
      session.trackEndedCleanups = [];
      const tracks = session.stream ? session.stream.getTracks() : [];
      for (const track of tracks) {
        if (!track || typeof track.addEventListener !== 'function') continue;
        const onEnded = () => {
          if (sessions.get(session.tabId) !== session) return;

          const liveAudio = session.stream
            ? session.stream.getAudioTracks().filter((t) => t.readyState !== 'ended')
            : [];
          const liveVideo = session.stream
            ? session.stream.getVideoTracks().filter((t) => t.readyState !== 'ended')
            : [];

          const rec = session.recorderState;
          const recordingLostRequiredTrack =
            rec &&
            rec.active &&
            (liveAudio.length === 0 || (rec.mode === 'video' && liveVideo.length === 0));

          if (recordingLostRequiredTrack) {
            // Gracefully finalize recording before releasing so chunks are preserved
            stopRecording(session.tabId, { emitReadyEvent: true, releaseAfterIfDefault: false })
              .catch(() => {})
              .finally(() => {
                if (liveAudio.length === 0 && sessions.get(session.tabId) === session) {
                  teardownSessionResources(session);
                  sessions.delete(session.tabId);
                  emitStateChanged(session.tabId);
                }
              });
            return;
          }

          if (liveAudio.length === 0) {
            teardownSessionResources(session);
            sessions.delete(session.tabId);
            emitStateChanged(session.tabId);
          }
        };
        track.addEventListener('ended', onEnded);
        session.trackEndedCleanups.push(() => {
          if (typeof track.removeEventListener === 'function') {
            track.removeEventListener('ended', onEnded);
          }
        });
      }
    }

    async function createOrReplaceSession(tabId, streamId, includeVideo, initialConfig) {
      const normalizedConfig = normalizeAudioConfig(initialConfig);
      const existing = sessions.get(tabId);
      let toreDownExisting = false;
      if (existing) {
        if (existing.recorderState && existing.recorderState.active) {
          throw new Error('该标签页正在录制中，请先停止录制再重建捕获会话');
        }
        teardownSessionResources(existing);
        sessions.delete(tabId);
        toreDownExisting = true;
      }

      let stream;
      try {
        stream = await acquireTabStream(streamId, includeVideo);
      } catch (err) {
        if (toreDownExisting) emitStateChanged(tabId);
        throw err;
      }

      let graph;
      try {
        graph = buildAudioGraph(stream, normalizedConfig);
      } catch (err) {
        // Ensure acquired tracks are not leaked if AudioContext setup fails
        if (stream && typeof stream.getTracks === 'function') {
          for (const t of stream.getTracks()) {
            try {
              t.stop();
            } catch {
              // Ignore
            }
          }
        }
        if (toreDownExisting) emitStateChanged(tabId);
        throw err;
      }

      const session = {
        tabId,
        active: true,
        stream,
        hasVideoTrack:
          typeof stream.getVideoTracks === 'function' ? stream.getVideoTracks().length > 0 : false,
        config: normalizedConfig,
        ...graph,
        processedDestNode: null,
        recorderState: null,
        trackEndedCleanups: []
      };

      attachTrackEndedListeners(session);
      sessions.set(tabId, session);
      emitStateChanged(tabId);
      return session;
    }

    function hasLiveAudioTrack(session) {
      if (!session || !session.stream || typeof session.stream.getAudioTracks !== 'function') {
        return false;
      }
      return session.stream.getAudioTracks().some((t) => t.readyState !== 'ended');
    }

    function hasLiveVideoTrack(session) {
      if (!session || !session.stream || typeof session.stream.getVideoTracks !== 'function') {
        return false;
      }
      return session.stream.getVideoTracks().some((t) => t.readyState !== 'ended');
    }

    async function setTabBoost(payload) {
      const tabId = Number(payload && payload.tabId);
      if (!Number.isInteger(tabId) || tabId < 0) {
        return { ok: false, error: '无效的 tabId' };
      }

      let session = sessions.get(tabId) || null;
      const baseConfig = session ? session.config : normalizeAudioConfig(null);
      const incoming = payload && typeof payload === 'object' ? payload : {};
      const nextConfig = mergeAudioConfig(baseConfig, incoming);
      const isDefault = isDefaultAudioConfig(nextConfig);
      const isRecording = Boolean(session && session.recorderState && session.recorderState.active);

      // Cleanly release tab when returning to 100% + flat EQ and not recording
      if (isDefault && !isRecording) {
        if (session) {
          teardownSessionResources(session);
          sessions.delete(tabId);
          emitStateChanged(tabId);
        }
        return {
          ok: true,
          released: true,
          state: buildStateSnapshot(tabId, null)
        };
      }

      // If no live session yet, acquire stream using streamId
      if (!session || !hasLiveAudioTrack(session)) {
        if (!incoming.streamId) {
          return {
            ok: false,
            needStreamId: true,
            error: '当前标签页尚未建立捕获会话，需要提供 streamId',
            state: buildStateSnapshot(tabId, null)
          };
        }
        try {
          session = await createOrReplaceSession(tabId, incoming.streamId, false, nextConfig);
        } catch (err) {
          return {
            ok: false,
            error: (err && err.message) || '启动标签页音频捕获失败',
            state: buildStateSnapshot(tabId, null)
          };
        }
        return {
          ok: true,
          released: false,
          state: buildStateSnapshot(tabId, session)
        };
      }

      applyConfigToGraph(session, nextConfig);
      const state = emitStateChanged(tabId);
      return { ok: true, released: false, state };
    }

    async function startRecording(payload) {
      const tabId = Number(payload && payload.tabId);
      if (!Number.isInteger(tabId) || tabId < 0) {
        return { ok: false, error: '无效的 tabId' };
      }
      if (!MediaRecorderCtor) {
        return { ok: false, error: '当前浏览器不支持 MediaRecorder 录制' };
      }

      const mode = normalizeRecordingMode(payload && payload.mode);
      const includeVideo = mode === 'video';
      const pageTitle = (payload && payload.pageTitle) || '';
      const pageUrl = (payload && payload.pageUrl) || '';
      const recordProcessedAudio = Boolean(payload && payload.recordProcessedAudio);

      let session = sessions.get(tabId) || null;
      if (session && session.recorderState && session.recorderState.active) {
        return {
          ok: false,
          error: '该标签页已经在录制中',
          state: buildStateSnapshot(tabId, session)
        };
      }

      // Preserve any existing audio boost/EQ settings while applying optional overrides
      const hasConfigPatch =
        payload &&
        (payload.gainPercent !== undefined ||
          payload.eqPreset !== undefined ||
          payload.bass !== undefined ||
          payload.mid !== undefined ||
          payload.treble !== undefined);
      const initialConfig = mergeAudioConfig(
        session ? session.config : normalizeAudioConfig(null),
        payload
      );

      const needsNewStream =
        !session ||
        !hasLiveAudioTrack(session) ||
        (includeVideo && !hasLiveVideoTrack(session));

      if (needsNewStream) {
        if (!payload || !payload.streamId) {
          return {
            ok: false,
            needStreamId: true,
            requireReleaseFirst: Boolean(session && includeVideo && !hasLiveVideoTrack(session)),
            error: includeVideo
              ? '音画同步录制需要包含视频轨的 streamId'
              : '开始录制需要提供 tabCapture streamId',
            state: buildStateSnapshot(tabId, session)
          };
        }
        try {
          session = await createOrReplaceSession(tabId, payload.streamId, includeVideo, initialConfig);
        } catch (err) {
          return {
            ok: false,
            error: (err && err.message) || '获取标签页媒体流失败',
            state: buildStateSnapshot(tabId, sessions.get(tabId) || null)
          };
        }
      } else if (hasConfigPatch) {
        applyConfigToGraph(session, initialConfig);
      }

      // Build clean digital recording MediaStream (pure audio or video + clean audio)
      let audioTracksForRec = session.stream.getAudioTracks().filter((t) => t.readyState !== 'ended');
      if (
        recordProcessedAudio &&
        session.audioCtx &&
        typeof session.audioCtx.createMediaStreamDestination === 'function' &&
        session.compressorNode
      ) {
        if (!session.processedDestNode) {
          session.processedDestNode = session.audioCtx.createMediaStreamDestination();
          session.compressorNode.connect(session.processedDestNode);
        }
        audioTracksForRec = session.processedDestNode.stream.getAudioTracks();
      }

      function cleanupIfNewlyCreatedDefault() {
        if (needsNewStream && sessions.get(tabId) === session && isDefaultAudioConfig(session.config)) {
          teardownSessionResources(session);
          sessions.delete(tabId);
          emitStateChanged(tabId);
        }
      }

      if (!audioTracksForRec.length) {
        cleanupIfNewlyCreatedDefault();
        return {
          ok: false,
          error: '当前捕获流中未检测到可用音轨',
          state: buildStateSnapshot(tabId, sessions.get(tabId) || null)
        };
      }

      let recordTracks = [...audioTracksForRec];
      if (includeVideo) {
        const videoTracksForRec = session.stream
          .getVideoTracks()
          .filter((t) => t.readyState !== 'ended');
        if (!videoTracksForRec.length) {
          cleanupIfNewlyCreatedDefault();
          return {
            ok: false,
            error: '当前捕获流中未检测到可用视频轨',
            state: buildStateSnapshot(tabId, sessions.get(tabId) || null)
          };
        }
        recordTracks = [...videoTracksForRec, ...audioTracksForRec];
      }

      const recordStream = MediaStreamCtor ? new MediaStreamCtor(recordTracks) : session.stream;
      const mimeType = pickSupportedMimeType(mode, MediaRecorderCtor);
      const recorderOptions = {
        audioBitsPerSecond: RECORDING_BITRATES.audioBitsPerSecond
      };
      if (mimeType) recorderOptions.mimeType = mimeType;
      if (includeVideo) {
        recorderOptions.videoBitsPerSecond = RECORDING_BITRATES.videoBitsPerSecond;
      }

      let recorder;
      try {
        recorder = new MediaRecorderCtor(recordStream, recorderOptions);
      } catch (err) {
        // Fallback without explicit mimeType if browser rejected codec string
        try {
          const fallbackOptions = {
            audioBitsPerSecond: RECORDING_BITRATES.audioBitsPerSecond
          };
          if (includeVideo) {
            fallbackOptions.videoBitsPerSecond = RECORDING_BITRATES.videoBitsPerSecond;
          }
          recorder = new MediaRecorderCtor(recordStream, fallbackOptions);
        } catch (err2) {
          cleanupIfNewlyCreatedDefault();
          return {
            ok: false,
            error: (err2 && err2.message) || (err && err.message) || '初始化 MediaRecorder 失败',
            state: buildStateSnapshot(tabId, sessions.get(tabId) || null)
          };
        }
      }

      const recState = {
        id: `rec_${Date.now().toString(36)}_${++recordingSeq}`,
        active: true,
        stopping: false,
        discard: false,
        emitReadyEvent: true,
        mode,
        mimeType: recorder.mimeType || mimeType || (includeVideo ? 'video/webm' : 'audio/webm'),
        startedAt: Date.now(),
        chunks: [],
        bytes: 0,
        pageTitle,
        pageUrl,
        recorder,
        stopPromise: null,
        resolveStop: null
      };

      recorder.ondataavailable = (ev) => {
        if (ev && ev.data && ev.data.size > 0) {
          recState.chunks.push(ev.data);
          recState.bytes += ev.data.size;
        }
      };

      recorder.onerror = (ev) => {
        const message =
          (ev && ev.error && ev.error.message) ||
          (ev && ev.message) ||
          '录制过程中发生异常';
        sendRuntimeMessageFn({
          target: TARGET_SERVICE_WORKER,
          type: MSG.AUDIO_REC_ERROR,
          tabId,
          mode,
          error: message
        });
      };

      recorder.onstop = () => {
        const endedAt = Date.now();
        recState.active = false;
        const durationMs = Math.max(0, endedAt - recState.startedAt);
        const finalMime =
          recorder.mimeType || recState.mimeType || (mode === 'video' ? 'video/webm' : 'audio/webm');

        let recordingResult = null;
        if (!recState.discard && recState.chunks.length > 0 && BlobCtor) {
          const blob = new BlobCtor(recState.chunks, { type: finalMime });
          if (blob.size > 0) {
            const blobUrl = createObjectURLFn(blob);
            registerBlobUrl(blobUrl, tabId);
            const ext = mimeToExtension(finalMime, mode);
            recordingResult = {
              recordingId: recState.id,
              tabId,
              blobUrl,
              mimeType: finalMime,
              ext,
              size: blob.size,
              durationMs,
              mode,
              startedAt: recState.startedAt,
              endedAt,
              pageTitle: recState.pageTitle,
              pageUrl: recState.pageUrl,
              suggestedFilename: buildRecordingFilename(mode, recState.pageTitle, ext, endedAt)
            };
          }
        }

        // Release chunk references promptly after assembling Blob
        recState.chunks = [];

        if (session.recorderState === recState) {
          session.recorderState = null;
        }

        // If recording stopped and audio config is flat 100%, auto-release capture cleanly
        if (sessions.get(tabId) === session && recState.releaseAfterIfDefault !== false) {
          if (isDefaultAudioConfig(session.config)) {
            teardownSessionResources(session);
            sessions.delete(tabId);
          } else if (mode === 'video') {
            // Keep audio boost alive, but stop grabbing unnecessary video frames
            stopVideoTracksOnly(session);
          }
        }

        if (recordingResult && recState.emitReadyEvent) {
          sendRuntimeMessageFn({
            target: TARGET_SERVICE_WORKER,
            type: MSG.AUDIO_REC_READY,
            ...recordingResult
          });
        }

        emitStateChanged(tabId);

        if (typeof recState.resolveStop === 'function') {
          recState.resolveStop(recordingResult);
          recState.resolveStop = null;
        }
      };

      session.recorderState = recState;

      try {
        recorder.start(RECORDER_TIMESLICE_MS);
      } catch (err) {
        session.recorderState = null;
        if (isDefaultAudioConfig(session.config)) {
          teardownSessionResources(session);
          sessions.delete(tabId);
        }
        emitStateChanged(tabId);
        return {
          ok: false,
          error: (err && err.message) || '启动 MediaRecorder 失败',
          state: buildStateSnapshot(tabId, sessions.get(tabId) || null)
        };
      }

      const state = emitStateChanged(tabId);
      return {
        ok: true,
        recordingId: recState.id,
        state
      };
    }

    async function stopRecording(tabIdInput, options = {}) {
      const tabId = Number(tabIdInput);
      if (!Number.isInteger(tabId) || tabId < 0) {
        return { ok: false, error: '无效的 tabId' };
      }

      const session = sessions.get(tabId);
      const recState = session && session.recorderState;
      if (!session || !recState || !recState.active) {
        return {
          ok: false,
          error: '当前标签页没有正在进行的录制',
          state: buildStateSnapshot(tabId, session || null)
        };
      }

      if (options.discard === true) {
        recState.discard = true;
      }
      if (options.emitReadyEvent === false) {
        recState.emitReadyEvent = false;
      }
      if (options.releaseAfterIfDefault === false) {
        recState.releaseAfterIfDefault = false;
      }

      if (recState.stopPromise) {
        const recording = await recState.stopPromise;
        return {
          ok: true,
          recording,
          state: buildStateSnapshot(tabId, sessions.get(tabId) || null)
        };
      }

      recState.stopping = true;
      recState.stopPromise = new Promise((resolve) => {
        let settled = false;
        const finish = (result) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(result);
        };
        const timer = setTimeout(() => {
          // Safety net if MediaRecorder fails to emit onstop
          recState.active = false;
          if (session.recorderState === recState) {
            session.recorderState = null;
          }
          finish(null);
        }, RECORDER_STOP_TIMEOUT_MS);
        if (timer && typeof timer.unref === 'function') {
          timer.unref();
        }

        recState.resolveStop = finish;

        try {
          if (recState.recorder && recState.recorder.state !== 'inactive') {
            if (typeof recState.recorder.requestData === 'function') {
              try {
                recState.recorder.requestData();
              } catch {
                // Ignore requestData errors on browsers that disallow before stop
              }
            }
            recState.recorder.stop();
          } else if (typeof recState.recorder.onstop === 'function') {
            recState.recorder.onstop();
          } else {
            finish(null);
          }
        } catch {
          finish(null);
        }
      });

      const recording = await recState.stopPromise;
      return {
        ok: true,
        recording,
        state: buildStateSnapshot(tabId, sessions.get(tabId) || null)
      };
    }

    async function releaseTab(tabIdInput, options = {}) {
      const tabId = Number(tabIdInput);
      if (!Number.isInteger(tabId) || tabId < 0) {
        return { ok: false, error: '无效的 tabId' };
      }

      const session = sessions.get(tabId);
      if (!session) {
        return {
          ok: true,
          released: true,
          state: buildStateSnapshot(tabId, null)
        };
      }

      let recording = null;
      if (session.recorderState && session.recorderState.active) {
        const stopRes = await stopRecording(tabId, {
          discard: Boolean(options.discardRecording),
          emitReadyEvent: options.emitReadyEvent !== false,
          releaseAfterIfDefault: false
        });
        recording = stopRes.recording || null;
      }

      if (sessions.get(tabId) === session) {
        teardownSessionResources(session);
        sessions.delete(tabId);
      }

      const state = emitStateChanged(tabId);
      return {
        ok: true,
        released: true,
        recording,
        state
      };
    }

    function getTabState(tabIdInput) {
      if (tabIdInput == null) {
        const states = {};
        for (const [id, session] of sessions.entries()) {
          states[id] = buildStateSnapshot(id, session);
        }
        return {
          ok: true,
          activeCount: sessions.size,
          states
        };
      }

      const tabId = Number(tabIdInput);
      if (!Number.isInteger(tabId) || tabId < 0) {
        return { ok: false, error: '无效的 tabId', state: createDefaultTabAudioState(null) };
      }
      const session = sessions.get(tabId) || null;
      return {
        ok: true,
        state: buildStateSnapshot(tabId, session)
      };
    }

    async function releaseAllTabs(options = {}) {
      const ids = Array.from(sessions.keys());
      for (const id of ids) {
        await releaseTab(id, options);
      }
      revokeAllBlobUrls();
    }

    function isHtmlErrorResponse(contentType, expectedCategory) {
      const ct = String(contentType || '').toLowerCase();
      if (!ct) return false;
      if (expectedCategory === 'text') return false;
      return ct.includes('text/html') || ct.includes('application/xhtml+xml');
    }

    function parseContentRangeHeader(raw) {
      const m = String(raw || '').trim().match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i);
      if (!m) return null;
      const start = Number(m[1]);
      const end = Number(m[2]);
      const total = m[3] === '*' ? -1 : Number(m[3]);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
      return { start, end, total };
    }

    function isRetryableChunkStatus(status) {
      return status === 403 || status === 429 || status === 502 || status === 503 || status === 504;
    }

    async function fetchRemainingRangeChunks(url, firstChunkBlob, firstRange, credentials, maxBytes, expectedMime) {
      const total = firstRange.total;
      if (!Number.isFinite(total) || total <= 0) {
        return { ok: false, error: '分片响应缺少总大小信息' };
      }
      if (maxBytes > 0 && total > maxBytes) {
        return { ok: false, tooLarge: true, size: total, mime: expectedMime };
      }

      const chunks = [firstChunkBlob];
      let offset = firstRange.end + 1;
      const maxChunkRetries = 4;
      let guard = 0;

      while (offset < total && guard < 200) {
        guard += 1;
        let chunkOk = false;
        let lastStatus = 0;

        for (let attempt = 0; attempt < maxChunkRetries; attempt++) {
          try {
            const resp = await fetchFn(url, {
              credentials,
              cache: 'no-store',
              headers: { Range: `bytes=${offset}-` }
            });
            lastStatus = Number(resp && resp.status ? resp.status : 0);
            if (!resp || !resp.ok) {
              if (isRetryableChunkStatus(lastStatus) && attempt + 1 < maxChunkRetries) {
                await new Promise((r) => setTimeout(r, 120 * (attempt + 1)));
                continue;
              }
              return { ok: false, status: lastStatus, error: `分片拉取失败 HTTP ${lastStatus}` };
            }
            const nextRange = parseContentRangeHeader(
              resp.headers && typeof resp.headers.get === 'function' && resp.headers.get('content-range')
            );
            const part = await resp.blob();
            const partSize = Number(part && part.size ? part.size : 0);
            if (!part || partSize <= 0) {
              if (attempt + 1 < maxChunkRetries) {
                await new Promise((r) => setTimeout(r, 120 * (attempt + 1)));
                continue;
              }
              return { ok: false, status: lastStatus, empty: true, error: '分片返回空数据' };
            }
            if (resp.status === 200 && offset > 0) {
              // Server ignored Range and sent full file
              return { ok: true, blob: part };
            }
            chunks.push(part);
            offset = nextRange ? nextRange.end + 1 : offset + partSize;
            chunkOk = true;
            break;
          } catch {
            if (attempt + 1 < maxChunkRetries) {
              await new Promise((r) => setTimeout(r, 140 * (attempt + 1)));
            }
          }
        }
        if (!chunkOk) {
          return { ok: false, status: lastStatus, error: `分片拉取重试耗尽 (HTTP ${lastStatus || 'ERR'})` };
        }
      }

      if (offset < total) {
        return { ok: false, error: '视频分片数量超出单次组装上限' };
      }
      if (!BlobCtor) {
        return { ok: false, error: '当前环境不支持 Blob 组装' };
      }
      const merged = new BlobCtor(chunks, { type: expectedMime || 'application/octet-stream' });
      return { ok: true, blob: merged };
    }

    async function readResponseToBlobWithLimit(resp, maxBytes, expectedMime, controller) {
      if (resp && resp.body && typeof resp.body.getReader === 'function') {
        const reader = resp.body.getReader();
        const chunks = [];
        let total = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.byteLength) {
              total += value.byteLength;
              if (maxBytes > 0 && total > maxBytes) {
                try {
                  await reader.cancel();
                } catch {}
                if (controller) {
                  try { controller.abort(); } catch {}
                }
                return { tooLarge: true, size: total };
              }
              chunks.push(value);
            }
          }
        } finally {
          try {
            reader.releaseLock();
          } catch {}
        }
        if (!BlobCtor) {
          throw new Error('当前环境不支持 Blob 组装');
        }
        const blob = new BlobCtor(chunks, { type: expectedMime || 'application/octet-stream' });
        return { tooLarge: false, blob, size: total };
      }

      const blob = await resp.blob();
      const size = Number(blob && blob.size ? blob.size : 0);
      if (maxBytes > 0 && size > maxBytes) {
        if (controller) {
          try { controller.abort(); } catch {}
        }
        return { tooLarge: true, size };
      }
      return { tooLarge: false, blob, size };
    }

    async function fetchMediaToBlobUrl(msg = {}) {
      const url = String(msg.url || '').trim();
      if (!/^https?:/i.test(url)) {
        return { ok: false, error: '仅支持 http/https 资源拉取' };
      }
      const maxBytes = Number(msg.maxBytes || 0);
      const expectBinary = msg.expectBinary !== false;
      const expectedCategory = msg.expectedCategory || '';
      const rangeHeader = typeof msg.rangeHeader === 'string' && msg.rangeHeader.trim() ? msg.rangeHeader.trim() : '';
      const requestedCreds = msg.credentials === 'omit' ? 'omit' : 'include';
      const credAttempts = requestedCreds === 'include' ? ['include', 'omit'] : ['omit'];

      let lastErr = null;
      for (const credentials of credAttempts) {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        try {
          const init = {
            credentials,
            cache: 'no-store'
          };
          if (rangeHeader) {
            init.headers = { Range: rangeHeader };
          }
          if (controller) {
            init.signal = controller.signal;
          }

          const resp = await fetchFn(url, init);
          const status = Number(resp && resp.status ? resp.status : 0);
          if (!resp || !resp.ok) {
            if (controller) {
              try { controller.abort(); } catch {}
            }
            return {
              ok: false,
              status,
              error: `HTTP ${status || 'FETCH_ERROR'}`
            };
          }

          const ct = (resp.headers && typeof resp.headers.get === 'function' && resp.headers.get('content-type')) || '';
          if (expectBinary && isHtmlErrorResponse(ct, expectedCategory)) {
            if (controller) {
              try { controller.abort(); } catch {}
            }
            return {
              ok: false,
              status,
              isHtmlError: true,
              mime: ct,
              error: '服务器返回了防盗链提示页 (HTML)'
            };
          }

          const contentRange =
            status === 206
              ? parseContentRangeHeader(
                  resp.headers && typeof resp.headers.get === 'function' && resp.headers.get('content-range')
                )
              : null;
          const contentLength = Number(
            (resp.headers && typeof resp.headers.get === 'function' && resp.headers.get('content-length')) || 0
          );
          const expectedTotalSize =
            contentRange && contentRange.total > 0 ? contentRange.total : contentLength;

          if (maxBytes > 0 && expectedTotalSize > maxBytes) {
            if (controller) {
              try { controller.abort(); } catch {}
            }
            return {
              ok: false,
              tooLarge: true,
              status,
              size: expectedTotalSize,
              mime: ct
            };
          }

          const readRes = await readResponseToBlobWithLimit(resp, maxBytes, ct, controller);
          if (readRes.tooLarge) {
            return {
              ok: false,
              tooLarge: true,
              status,
              size: readRes.size,
              mime: ct
            };
          }

          let blob = readRes.blob;
          const firstBlobSize = Number(blob && blob.size ? blob.size : 0);
          if (!blob || firstBlobSize <= 0) {
            return {
              ok: false,
              status,
              empty: true,
              error: '服务器返回空文件 (0 bytes)'
            };
          }

          // If server returned a capped 206 Partial Content slice, stitch remaining chunks cleanly
          if (status === 206 && contentRange && contentRange.total > 0 && contentRange.end + 1 < contentRange.total) {
            const stitched = await fetchRemainingRangeChunks(
              url,
              blob,
              contentRange,
              credentials,
              maxBytes,
              (blob && blob.type) || ct
            );
            if (!stitched.ok) {
              return stitched;
            }
            blob = stitched.blob;
          }

          const blobSize = Number(blob && blob.size ? blob.size : 0);
          if (maxBytes > 0 && blobSize > maxBytes) {
            return {
              ok: false,
              tooLarge: true,
              status,
              size: blobSize,
              mime: (blob && blob.type) || ct
            };
          }

          const blobUrl = createObjectURLFn(blob);
          registerBlobUrl(blobUrl, -1);
          return {
            ok: true,
            blobUrl,
            mime: (blob && blob.type) || ct || 'application/octet-stream',
            size: blobSize,
            status,
            finalUrl: (resp && resp.url) || url
          };
        } catch (err) {
          lastErr = err;
          // Retry with credentials: 'omit' only when credentials: 'include' fails at network/CORS layer
          if (credentials === 'include' && credAttempts.length > 1) {
            continue;
          }
        }
      }

      return {
        ok: false,
        networkError: true,
        error: (lastErr && lastErr.message) || '离屏拉取媒体失败'
      };
    }

    async function startM3u8BackgroundJob(msg) {
      const downloader = m3u8Module || root.LuminaM3u8;
      if (!downloader || typeof downloader.downloadAndMergeM3u8 !== 'function') {
        return { ok: false, error: 'Offscreen M3U8 合并引擎未就绪' };
      }
      const jobId = String(msg.jobId || '').trim();
      const parsed = msg.parsed;
      if (!jobId || !parsed || parsed.type !== 'media' || !Array.isArray(parsed.segments) || !parsed.segments.length) {
        return { ok: false, error: '缺少有效的 M3U8 分片列表' };
      }
      if (m3u8Jobs.has(jobId)) {
        return { ok: true, alreadyRunning: true, jobId };
      }

      if (typeof downloader.sweepOrphanOpfsTempFiles === 'function') {
        downloader.sweepOrphanOpfsTempFiles(activeOpfsFiles).catch(() => {});
      }

      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const jobRec = {
        jobId,
        controller,
        cancelled: false
      };
      m3u8Jobs.set(jobId, jobRec);

      const total = parsed.segments.length;
      let lastEmitAt = 0;

      (async () => {
        try {
          const result = await downloader.downloadAndMergeM3u8(parsed, {
            signal: controller ? controller.signal : undefined,
            concurrency: Number(msg.concurrency) || 6,
            referer: msg.referer || '',
            useOpfs: true,
            skipDnrRules: true,
            maxRetries: 2,
            onProgress: ({ completed, total: tot, totalBytes, storageMode }) => {
              const now = Date.now();
              if (completed === tot || now - lastEmitAt >= 320) {
                lastEmitAt = now;
                sendRuntimeMessageFn({
                  target: TARGET_SERVICE_WORKER,
                  type: MSG.M3U8_JOB_PROGRESS,
                  jobId,
                  completed,
                  total: tot || total,
                  totalBytes,
                  storageMode: storageMode || 'opfs'
                });
              }
            }
          });

          const blobUrl = createObjectURLFn(result.blob);
          registerBlobUrl(blobUrl, -1, {
            ttlMs: 20 * 60 * 1000,
            opfsFileName: result.opfsFileName || ''
          });

          sendRuntimeMessageFn({
            target: TARGET_SERVICE_WORKER,
            type: MSG.M3U8_JOB_READY,
            jobId,
            blobUrl,
            ext: result.ext || 'ts',
            mime: result.mime || '',
            totalBytes: result.totalBytes || 0,
            storageMode: result.storageMode || 'opfs',
            opfsFileName: result.opfsFileName || ''
          });
        } catch (err) {
          const cancelled = Boolean(jobRec.cancelled || (controller && controller.signal && controller.signal.aborted));
          sendRuntimeMessageFn({
            target: TARGET_SERVICE_WORKER,
            type: MSG.M3U8_JOB_ERROR,
            jobId,
            cancelled,
            error: cancelled ? '已取消下载' : (err && err.message) || 'M3U8 后台合并失败'
          });
        } finally {
          m3u8Jobs.delete(jobId);
        }
      })();

      return { ok: true, jobId };
    }

    function cancelM3u8BackgroundJob(jobId) {
      const rec = m3u8Jobs.get(String(jobId || ''));
      if (!rec) return { ok: true, existed: false };
      rec.cancelled = true;
      if (rec.controller) {
        try {
          rec.controller.abort();
        } catch {
          // Ignore
        }
      }
      return { ok: true, existed: true };
    }

    async function cleanupM3u8JobArtifacts(msg) {
      const blobUrl = msg && msg.blobUrl ? String(msg.blobUrl) : '';
      const opfsFileName = msg && msg.opfsFileName ? String(msg.opfsFileName) : '';
      let revoked = false;
      if (blobUrl) {
        revoked = revokeBlobUrl(blobUrl);
      }
      if (opfsFileName) {
        activeOpfsFiles.delete(opfsFileName);
        const downloader = m3u8Module || root.LuminaM3u8;
        if (downloader && typeof downloader.removeOpfsTempFile === 'function') {
          await downloader.removeOpfsTempFile(opfsFileName).catch(() => {});
        }
      }
      return { ok: true, revoked };
    }

    async function handleMessage(msg) {
      if (!msg || typeof msg !== 'object') {
        return { ok: false, error: '无效消息' };
      }

      switch (msg.type) {
        case MSG.AUDIO_OFFSCREEN_PING:
          return {
            ok: true,
            activeCount: sessions.size,
            m3u8JobCount: m3u8Jobs.size,
            tabIds: Array.from(sessions.keys()),
            pendingBlobUrls: activeBlobUrls.size
          };

        case MSG.AUDIO_OFFSCREEN_GET_STATE:
          return getTabState(msg.tabId);

        case MSG.AUDIO_OFFSCREEN_SET_BOOST:
          return setTabBoost(msg);

        case MSG.AUDIO_OFFSCREEN_START_REC:
          return startRecording(msg);

        case MSG.AUDIO_OFFSCREEN_STOP_REC:
          return stopRecording(msg.tabId, {
            discard: Boolean(msg.discard),
            emitReadyEvent: msg.emitReadyEvent !== false
          });

        case MSG.AUDIO_OFFSCREEN_RELEASE_TAB:
          return releaseTab(msg.tabId, {
            discardRecording: Boolean(msg.discardRecording),
            emitReadyEvent: msg.emitReadyEvent !== false
          });

        case MSG.AUDIO_OFFSCREEN_REVOKE_BLOB:
          return {
            ok: true,
            revoked: revokeBlobUrl(msg.blobUrl)
          };

        case MSG.OFFSCREEN_FETCH_TO_BLOB:
          return fetchMediaToBlobUrl(msg);

        case MSG.OFFSCREEN_M3U8_START:
          return startM3u8BackgroundJob(msg);

        case MSG.OFFSCREEN_M3U8_CANCEL:
          return cancelM3u8BackgroundJob(msg.jobId);

        case MSG.OFFSCREEN_M3U8_CLEANUP:
          return cleanupM3u8JobArtifacts(msg);

        default:
          return { ok: false, error: `未知的音频控制消息: ${msg.type}` };
      }
    }

    return {
      sessions,
      activeBlobUrls,
      m3u8Jobs,
      setTabBoost,
      startRecording,
      stopRecording,
      releaseTab,
      releaseAllTabs,
      getTabState,
      revokeBlobUrl,
      revokeAllBlobUrls,
      fetchMediaToBlobUrl,
      startM3u8BackgroundJob,
      cancelM3u8BackgroundJob,
      cleanupM3u8JobArtifacts,
      handleMessage
    };
  }

  // Auto-wire MV3 offscreen document runtime listener when running inside Chrome extension context
  let defaultManager = null;
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    defaultManager = createAudioHubManager();

    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || typeof msg.type !== 'string') return false;
      // Strictly ignore messages addressed to other targets (e.g. service_worker / panel)
      if (msg.target && msg.target !== TARGET_OFFSCREEN) return false;
      if (!isOffscreenCommand(msg.type)) return false;

      defaultManager
        .handleMessage(msg)
        .then((res) => sendResponse(res))
        .catch((err) => {
          sendResponse({
            ok: false,
            error: (err && err.message) || 'Offscreen 音频处理异常'
          });
        });

      return true;
    });

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      const cleanupOnDocumentClose = () => {
        if (!defaultManager) return;
        for (const session of defaultManager.sessions.values()) {
          if (session.stream && typeof session.stream.getTracks === 'function') {
            for (const track of session.stream.getTracks()) {
              try {
                track.stop();
              } catch {
                // Ignore
              }
            }
          }
          if (session.audioCtx && typeof session.audioCtx.close === 'function') {
            try {
              session.audioCtx.close();
            } catch {
              // Ignore
            }
          }
        }
        defaultManager.sessions.clear();
        if (defaultManager.m3u8Jobs) {
          for (const rec of defaultManager.m3u8Jobs.values()) {
            rec.cancelled = true;
            if (rec.controller) {
              try { rec.controller.abort(); } catch {}
            }
          }
          defaultManager.m3u8Jobs.clear();
        }
        defaultManager.revokeAllBlobUrls();
      };
      window.addEventListener('pagehide', cleanupOnDocumentClose);
      window.addEventListener('unload', cleanupOnDocumentClose);
    }
  }

  const api = {
    createAudioHubManager,
    pickSupportedMimeType,
    mimeToExtension,
    AUDIO_MIME_CANDIDATES,
    VIDEO_MIME_CANDIDATES,
    getDefaultManager: () => defaultManager
  };

  root.LuminaAudioRecorder = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
