import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const protocolPath = path.join(rootDir, 'src/shared/audio_protocol.js');
const offscreenHtmlPath = path.join(rootDir, 'src/offscreen/audio_recorder.html');
const offscreenJsPath = path.join(rootDir, 'src/offscreen/audio_recorder.js');

console.log('=== 1. Syntax checking audio_protocol.js & audio_recorder.js ===');
for (const filePath of [protocolPath, offscreenJsPath]) {
  assert.ok(fs.existsSync(filePath), `File must exist: ${filePath}`);
  execFileSync(process.execPath, ['--check', filePath], { stdio: 'pipe' });
}
console.log('node --check passed for audio_protocol.js & audio_recorder.js: OK');

console.log('\n=== 2. Verifying MV3 CSP compliance of audio_recorder.html ===');
assert.ok(fs.existsSync(offscreenHtmlPath), 'audio_recorder.html must exist');
const html = fs.readFileSync(offscreenHtmlPath, 'utf8');
assert.ok(html.includes('<script src="../shared/audio_protocol.js"></script>'), 'Must load audio_protocol.js');
assert.ok(html.includes('<script src="audio_recorder.js"></script>'), 'Must load audio_recorder.js');
assert.ok(
  html.indexOf('../shared/audio_protocol.js') < html.indexOf('audio_recorder.js'),
  'audio_protocol.js must load before audio_recorder.js'
);
assert.equal(/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/i.test(html), false, 'Must not contain inline scripts');
assert.equal(/\son[a-z]+\s*=/i.test(html), false, 'Must not contain inline event handlers');
assert.equal(/https?:\/\//i.test(html), false, 'Must not reference external URLs/CDNs');
console.log('audio_recorder.html MV3 CSP & script order checks: OK');

console.log('\n=== 3. Unit testing audio_protocol.js ===');
const proto = require(protocolPath);
assert.strictEqual(globalThis.LuminaAudioProtocol, proto, 'Must export globalThis.LuminaAudioProtocol');

// Required message types
const requiredMsgs = [
  'AUDIO_OFFSCREEN_SET_BOOST',
  'AUDIO_OFFSCREEN_GET_STATE',
  'AUDIO_OFFSCREEN_START_REC',
  'AUDIO_OFFSCREEN_STOP_REC',
  'AUDIO_OFFSCREEN_RELEASE_TAB',
  'AUDIO_OFFSCREEN_REVOKE_BLOB',
  'AUDIO_OFFSCREEN_PING',
  'AUDIO_REC_READY',
  'AUDIO_REC_ERROR',
  'AUDIO_STATE_CHANGED'
];
for (const m of requiredMsgs) {
  assert.equal(proto.MSG[m], m, `MSG.${m} must equal '${m}'`);
  assert.equal(proto[m], m, `Top-level export ${m} must equal '${m}'`);
}

// Gain clamping (0..600)
assert.equal(proto.clampGainPercent(0), 0);
assert.equal(proto.clampGainPercent(-50), 0);
assert.equal(proto.clampGainPercent(-Infinity), 0);
assert.equal(proto.clampGainPercent(100), 100);
assert.equal(proto.clampGainPercent(250), 250);
assert.equal(proto.clampGainPercent(249.6), 250);
assert.equal(proto.clampGainPercent('350'), 350);
assert.equal(proto.clampGainPercent(600), 600);
assert.equal(proto.clampGainPercent(999), 600);
assert.equal(proto.clampGainPercent(Infinity), 600);
assert.equal(proto.clampGainPercent(NaN), 100);
assert.equal(proto.clampGainPercent(undefined), 100);
assert.equal(proto.clampGainPercent(null), 100);
assert.equal(proto.clampGainPercent(''), 100);
assert.equal(proto.clampGainPercent(false), 100);
assert.equal(proto.gainPercentToLinear(0), 0);
assert.equal(proto.gainPercentToLinear(100), 1);
assert.equal(proto.gainPercentToLinear(600), 6);

// EQ dB clamping (-12..+12)
assert.equal(proto.clampEqDb(-12), -12);
assert.equal(proto.clampEqDb(-99), -12);
assert.equal(proto.clampEqDb(-Infinity), -12);
assert.equal(proto.clampEqDb(12), 12);
assert.equal(proto.clampEqDb(24.5), 12);
assert.equal(proto.clampEqDb(Infinity), 12);
assert.equal(proto.clampEqDb(3.5), 3.5);
assert.equal(proto.clampEqDb(-2.34), -2.3);
assert.equal(Object.is(proto.clampEqDb(-0), 0), true, 'Must normalize -0 to +0');
assert.equal(proto.clampEqDb(NaN), 0);
assert.equal(proto.clampEqDb(null), 0);
assert.equal(proto.clampEqDb(undefined), 0);

// EQ presets validation
const expectedPresetKeys = ['flat', 'voice', 'bass', 'treble', 'cinema'];
assert.equal(proto.EQ_PRESET_LIST.length, 5);
for (const key of expectedPresetKeys) {
  const preset = proto.EQ_PRESETS[key];
  assert.ok(preset, `Preset '${key}' must exist`);
  assert.equal(preset.id, key);
  assert.ok(typeof preset.name === 'string' && preset.name.length > 0);
  for (const band of ['bass', 'mid', 'treble']) {
    assert.equal(typeof preset[band], 'number');
    assert.ok(preset[band] >= -12 && preset[band] <= 12, `Preset ${key}.${band} must be within -12..12`);
  }
}
assert.deepEqual(
  { bass: proto.EQ_PRESETS.flat.bass, mid: proto.EQ_PRESETS.flat.mid, treble: proto.EQ_PRESETS.flat.treble },
  { bass: 0, mid: 0, treble: 0 }
);

// Config normalization
assert.deepEqual(proto.normalizeAudioConfig(null), {
  gainPercent: 100,
  eqPreset: 'flat',
  bass: 0,
  mid: 0,
  treble: 0
});
assert.deepEqual(proto.normalizeAudioConfig({ gainPercent: 0 }), {
  gainPercent: 0,
  eqPreset: 'flat',
  bass: 0,
  mid: 0,
  treble: 0
});
assert.deepEqual(proto.normalizeAudioConfig({ gainPercent: 750, eqPreset: 'voice' }), {
  gainPercent: 600,
  eqPreset: 'voice',
  bass: proto.EQ_PRESETS.voice.bass,
  mid: proto.EQ_PRESETS.voice.mid,
  treble: proto.EQ_PRESETS.voice.treble
});
assert.deepEqual(proto.normalizeAudioConfig({ eqPreset: 'voice', bass: 15 }), {
  gainPercent: 100,
  eqPreset: 'custom',
  bass: 12,
  mid: proto.EQ_PRESETS.voice.mid,
  treble: proto.EQ_PRESETS.voice.treble
});
assert.deepEqual(proto.normalizeAudioConfig({ eqPreset: 'unknown', bass: -20, mid: 3, treble: 20 }), {
  gainPercent: 100,
  eqPreset: 'custom',
  bass: -12,
  mid: 3,
  treble: 12
});
assert.equal(proto.isDefaultAudioConfig({ gainPercent: 100, eqPreset: 'flat' }), true);
assert.equal(proto.isDefaultAudioConfig({ gainPercent: 0, eqPreset: 'flat' }), false);
assert.equal(proto.isDefaultAudioConfig({ gainPercent: 100, eqPreset: 'bass' }), false);

// Filename builder safety
const safeAudioName = proto.buildRecordingFilename('audio', 'a<b>c:d/e?f*', 'webm', Date.UTC(2026, 11, 8, 5, 30, 0));
assert.ok(safeAudioName.startsWith('轻羽内录_音频_'));
assert.ok(safeAudioName.endsWith('.webm'));
assert.equal(/[<>:"/\\|?*]/.test(safeAudioName), false);
const reservedName = proto.buildRecordingFilename('video', 'CON', 'webm', Date.UTC(2026, 11, 8, 5, 30, 0));
assert.ok(reservedName.includes('_CON_'));
console.log('audio_protocol.js unit assertions: OK');

console.log('\n=== 4. Simulating audio_recorder.js WebAudio graph & MediaRecorder lifecycle ===');
const recorderMod = require(offscreenJsPath);
assert.strictEqual(globalThis.LuminaAudioRecorder, recorderMod, 'Must export globalThis.LuminaAudioRecorder');

function createMockTrack(kind) {
  const listeners = new Map();
  return {
    kind,
    readyState: 'live',
    stopped: false,
    stop() {
      this.stopped = true;
      this.readyState = 'ended';
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    },
    emitEnded() {
      this.readyState = 'ended';
      for (const fn of listeners.get('ended') || []) fn();
    }
  };
}

class MockMediaStream {
  constructor(tracks = []) {
    this._tracks = [...tracks];
  }
  getTracks() {
    return [...this._tracks];
  }
  getAudioTracks() {
    return this._tracks.filter((t) => t.kind === 'audio');
  }
  getVideoTracks() {
    return this._tracks.filter((t) => t.kind === 'video');
  }
  removeTrack(track) {
    this._tracks = this._tracks.filter((t) => t !== track);
  }
}

function createAudioParam(initial = 0) {
  return {
    value: initial,
    setTargetAtTime(val) {
      this.value = val;
    }
  };
}

class MockAudioNode {
  constructor(label) {
    this.label = label;
    this.connections = [];
    this.disconnected = false;
  }
  connect(target) {
    this.connections.push(target);
    return target;
  }
  disconnect() {
    this.disconnected = true;
    this.connections = [];
  }
}

const createdContexts = [];
class MockAudioContext {
  constructor() {
    this.state = 'running';
    this.currentTime = 0.5;
    this.closed = false;
    this.destination = { label: 'destination' };
    this.nodes = [];
    createdContexts.push(this);
  }
  createMediaStreamSource(stream) {
    const node = new MockAudioNode('source');
    node.stream = stream;
    this.nodes.push(node);
    return node;
  }
  createBiquadFilter() {
    const node = new MockAudioNode('biquad');
    node.type = 'lowpass';
    node.frequency = createAudioParam(350);
    node.Q = createAudioParam(1);
    node.gain = createAudioParam(0);
    this.nodes.push(node);
    return node;
  }
  createGain() {
    const node = new MockAudioNode('gain');
    node.gain = createAudioParam(1);
    this.nodes.push(node);
    return node;
  }
  createDynamicsCompressor() {
    const node = new MockAudioNode('compressor');
    node.threshold = createAudioParam(-24);
    node.knee = createAudioParam(30);
    node.ratio = createAudioParam(12);
    node.attack = createAudioParam(0.003);
    node.release = createAudioParam(0.25);
    this.nodes.push(node);
    return node;
  }
  async resume() {
    this.state = 'running';
  }
  async close() {
    this.state = 'closed';
    this.closed = true;
  }
}

const createdRecorders = [];
class MockMediaRecorder {
  static isTypeSupported(mime) {
    return mime === 'audio/webm;codecs=opus' || mime === 'video/webm;codecs=vp9,opus';
  }
  constructor(stream, options = {}) {
    this.stream = stream;
    this.options = options;
    this.mimeType = options.mimeType || 'audio/webm;codecs=opus';
    this.state = 'inactive';
    this.ondataavailable = null;
    this.onstop = null;
    this.onerror = null;
    createdRecorders.push(this);
  }
  start() {
    this.state = 'recording';
  }
  requestData() {
    if (this.ondataavailable) {
      this.ondataavailable({ data: new MockBlob([new Uint8Array([1, 2, 3, 4])], { type: this.mimeType }) });
    }
  }
  stop() {
    this.state = 'inactive';
    if (this.ondataavailable) {
      this.ondataavailable({
        data: new MockBlob([new Uint8Array([5, 6, 7, 8, 9, 10])], { type: this.mimeType })
      });
    }
    if (this.onstop) {
      this.onstop();
    }
  }
}

class MockBlob {
  constructor(parts, opts = {}) {
    this.parts = parts;
    this.type = opts.type || '';
    this.size = parts.reduce((acc, p) => acc + (p.byteLength || p.size || p.length || 0), 0);
  }
}

const gUMCalls = [];
const sentMessages = [];
const createdBlobUrls = new Set();
const revokedBlobUrls = new Set();
let blobCounter = 0;

const manager = recorderMod.createAudioHubManager({
  getUserMedia: async (constraints) => {
    gUMCalls.push(constraints);
    const tracks = [createMockTrack('audio')];
    if (constraints.video) tracks.push(createMockTrack('video'));
    return new MockMediaStream(tracks);
  },
  AudioContext: MockAudioContext,
  MediaStream: MockMediaStream,
  MediaRecorder: MockMediaRecorder,
  Blob: MockBlob,
  createObjectURL: () => {
    const url = `blob:chrome-extension://test/${++blobCounter}`;
    createdBlobUrls.add(url);
    return url;
  },
  revokeObjectURL: (url) => {
    revokedBlobUrls.add(url);
  },
  sendRuntimeMessage: (msg) => {
    sentMessages.push(msg);
    return Promise.resolve();
  }
});

// 4.1 Boost to 600% + voice EQ -> verify exact WebAudio passthrough chain
const boostRes = await manager.handleMessage({
  type: proto.AUDIO_OFFSCREEN_SET_BOOST,
  tabId: 101,
  streamId: 'stream-tab-101',
  gainPercent: 600,
  eqPreset: 'voice'
});
assert.equal(boostRes.ok, true);
assert.equal(boostRes.state.active, true);
assert.equal(boostRes.state.gainPercent, 600);
assert.equal(boostRes.state.eqPreset, 'voice');
assert.equal(boostRes.state.bass, -3);
assert.equal(boostRes.state.mid, 5);
assert.equal(boostRes.state.treble, 2);

assert.equal(gUMCalls.length, 1);
assert.equal(gUMCalls[0].audio.mandatory.chromeMediaSource, 'tab');
assert.equal(gUMCalls[0].audio.mandatory.chromeMediaSourceId, 'stream-tab-101');
assert.equal(gUMCalls[0].video, false);

const session101 = manager.sessions.get(101);
assert.ok(session101);
assert.equal(session101.bassFilter.type, 'lowshelf');
assert.equal(session101.bassFilter.frequency.value, 120);
assert.equal(session101.midFilter.type, 'peaking');
assert.equal(session101.midFilter.frequency.value, 1000);
assert.equal(session101.midFilter.Q.value, 1.0);
assert.equal(session101.trebleFilter.type, 'highshelf');
assert.equal(session101.trebleFilter.frequency.value, 8000);
assert.equal(session101.gainNode.gain.value, 6.0);
assert.equal(session101.compressorNode.threshold.value, -6);
assert.strictEqual(session101.sourceNode.connections[0], session101.bassFilter);
assert.strictEqual(session101.bassFilter.connections[0], session101.midFilter);
assert.strictEqual(session101.midFilter.connections[0], session101.trebleFilter);
assert.strictEqual(session101.trebleFilter.connections[0], session101.gainNode);
assert.strictEqual(session101.gainNode.connections[0], session101.compressorNode);
assert.strictEqual(session101.compressorNode.connections[0], session101.audioCtx.destination);

// 4.2 Reset to 100% + flat -> auto-release session, stop tracks & close AudioContext
const prevAudioCtx = session101.audioCtx;
const prevTracks = session101.stream.getTracks();
const resetRes = await manager.handleMessage({
  type: proto.AUDIO_OFFSCREEN_SET_BOOST,
  tabId: 101,
  gainPercent: 100,
  eqPreset: 'flat'
});
assert.equal(resetRes.ok, true);
assert.equal(resetRes.released, true);
assert.equal(resetRes.state.active, false);
assert.equal(manager.sessions.has(101), false);
assert.equal(prevAudioCtx.closed, true);
assert.ok(prevTracks.every((t) => t.stopped));

// 4.3 Pure digital audio recording -> stop -> AUDIO_REC_READY -> auto-release -> revoke blobUrl
const startAudioRes = await manager.handleMessage({
  type: proto.AUDIO_OFFSCREEN_START_REC,
  tabId: 202,
  streamId: 'stream-tab-202',
  mode: 'audio',
  pageTitle: '高等数学直播课'
});
assert.equal(startAudioRes.ok, true);
assert.equal(startAudioRes.state.recording, true);
assert.equal(startAudioRes.state.recordingMode, 'audio');
assert.equal(createdRecorders.at(-1).options.mimeType, 'audio/webm;codecs=opus');
assert.equal(createdRecorders.at(-1).options.audioBitsPerSecond, 192000);

const stopAudioRes = await manager.handleMessage({
  type: proto.AUDIO_OFFSCREEN_STOP_REC,
  tabId: 202
});
assert.equal(stopAudioRes.ok, true);
assert.ok(stopAudioRes.recording);
assert.equal(stopAudioRes.recording.mode, 'audio');
assert.equal(stopAudioRes.recording.ext, 'webm');
assert.equal(stopAudioRes.recording.size, 10);
assert.ok(stopAudioRes.recording.blobUrl.startsWith('blob:'));
assert.equal(manager.sessions.has(202), false, 'Default-config session should auto-release after recording stops');

const recReadyMsg = sentMessages.find((m) => m.type === proto.AUDIO_REC_READY && m.tabId === 202);
assert.ok(recReadyMsg, 'Must emit AUDIO_REC_READY to service_worker');
assert.equal(recReadyMsg.blobUrl, stopAudioRes.recording.blobUrl);

const revokeRes = await manager.handleMessage({
  type: proto.AUDIO_OFFSCREEN_REVOKE_BLOB,
  blobUrl: stopAudioRes.recording.blobUrl
});
assert.equal(revokeRes.ok, true);
assert.equal(revokeRes.revoked, true);
assert.equal(revokedBlobUrls.has(stopAudioRes.recording.blobUrl), true);

// 4.4 Video + audio recording while boosted (250%) -> stop stops video track but keeps audio boost alive!
const startVideoRes = await manager.handleMessage({
  type: proto.AUDIO_OFFSCREEN_START_REC,
  tabId: 303,
  streamId: 'stream-tab-303',
  mode: 'video',
  gainPercent: 250,
  eqPreset: 'cinema',
  pageTitle: '4K Demo'
});
assert.equal(startVideoRes.ok, true);
assert.equal(startVideoRes.state.hasVideoTrack, true);
assert.equal(startVideoRes.state.recordingMode, 'video');
assert.equal(gUMCalls.at(-1).video.mandatory.maxWidth, 1920);
assert.equal(gUMCalls.at(-1).video.mandatory.maxHeight, 1080);
assert.equal(gUMCalls.at(-1).video.mandatory.maxFrameRate, 30);
assert.equal(createdRecorders.at(-1).options.mimeType, 'video/webm;codecs=vp9,opus');

const videoTrack303 = manager.sessions.get(303).stream.getVideoTracks()[0];
const stopVideoRes = await manager.handleMessage({
  type: proto.AUDIO_OFFSCREEN_STOP_REC,
  tabId: 303
});
assert.equal(stopVideoRes.ok, true);
assert.equal(videoTrack303.stopped, true, 'Video track should stop after video recording ends');
assert.equal(manager.sessions.has(303), true, 'Boosted audio session must stay active after recording stops');
assert.equal(manager.sessions.get(303).config.gainPercent, 250);
manager.revokeBlobUrl(stopVideoRes.recording.blobUrl);

// 4.5 Tab close (AUDIO_OFFSCREEN_RELEASE_TAB) during active recording -> finalizes recording & releases all resources
await manager.handleMessage({
  type: proto.AUDIO_OFFSCREEN_START_REC,
  tabId: 303,
  mode: 'audio'
});
const ctx303 = manager.sessions.get(303).audioCtx;
const tracks303 = manager.sessions.get(303).stream.getTracks();
const releaseRes = await manager.handleMessage({
  type: proto.AUDIO_OFFSCREEN_RELEASE_TAB,
  tabId: 303
});
assert.equal(releaseRes.ok, true);
assert.equal(releaseRes.released, true);
assert.ok(releaseRes.recording, 'Closing tab during recording should finalize & preserve captured chunks');
assert.equal(manager.sessions.has(303), false);
assert.equal(ctx303.closed, true);
assert.ok(tracks303.every((t) => t.stopped));
manager.revokeAllBlobUrls();

console.log('audio_recorder.js WebAudio graph, recording & release lifecycle assertions: OK');

console.log('\n=== 5. Unit testing OFFSCREEN_FETCH_TO_BLOB (Anti-Hotlink Video Blob & 206 Range Stitching) ===');
assert.ok(proto.OFFSCREEN_REASONS.includes('BLOBS'), 'OFFSCREEN_REASONS must include BLOBS');
assert.equal(proto.MSG.OFFSCREEN_FETCH_TO_BLOB, 'OFFSCREEN_FETCH_TO_BLOB');
assert.equal(proto.isOffscreenCommand(proto.MSG.OFFSCREEN_FETCH_TO_BLOB), true);

function createMockHeaders(obj = {}) {
  const lower = {};
  for (const [k, v] of Object.entries(obj)) lower[k.toLowerCase()] = String(v);
  return {
    get(key) {
      return Object.prototype.hasOwnProperty.call(lower, key.toLowerCase()) ? lower[key.toLowerCase()] : null;
    }
  };
}

let blobFetchCalls = [];
let mockFetchImpl = null;
const blobCreated = new Set();
const blobRevoked = new Set();
let blobSeq = 0;

const fetchManager = recorderMod.createAudioHubManager({
  Blob: MockBlob,
  createObjectURL: () => {
    const u = `blob:chrome-extension://fetchtest/${++blobSeq}`;
    blobCreated.add(u);
    return u;
  },
  revokeObjectURL: (u) => blobRevoked.add(u),
  fetch: async (url, init) => {
    blobFetchCalls.push({ url, init });
    return mockFetchImpl(url, init);
  }
});

// 5.1 Normal 200 MP4 fetch -> creates blobUrl & revokes cleanly
mockFetchImpl = async () => ({
  ok: true,
  status: 200,
  url: 'https://mpvideo.qpic.cn/demo.mp4',
  headers: createMockHeaders({ 'content-type': 'video/mp4', 'content-length': '6' }),
  blob: async () => new MockBlob([new Uint8Array([0, 0, 0, 24, 102, 116])], { type: 'video/mp4' })
});
const okMp4 = await fetchManager.handleMessage({
  type: proto.OFFSCREEN_FETCH_TO_BLOB,
  url: 'https://mpvideo.qpic.cn/demo.mp4',
  maxBytes: 1024 * 1024
});
assert.equal(okMp4.ok, true);
assert.equal(okMp4.mime, 'video/mp4');
assert.equal(okMp4.size, 6);
assert.ok(okMp4.blobUrl.startsWith('blob:'));
assert.equal(fetchManager.activeBlobUrls.has(okMp4.blobUrl), true);
await fetchManager.handleMessage({ type: proto.AUDIO_OFFSCREEN_REVOKE_BLOB, blobUrl: okMp4.blobUrl });
assert.equal(blobRevoked.has(okMp4.blobUrl), true);

// 5.2 Rejects HTML anti-hotlink error pages
mockFetchImpl = async () => ({
  ok: true,
  status: 200,
  headers: createMockHeaders({ 'content-type': 'text/html; charset=utf-8' }),
  blob: async () => new MockBlob(['<html>403 Forbidden</html>'], { type: 'text/html' })
});
const htmlErr = await fetchManager.handleMessage({
  type: proto.OFFSCREEN_FETCH_TO_BLOB,
  url: 'https://cdn.example.com/blocked.mp4'
});
assert.equal(htmlErr.ok, false);
assert.equal(htmlErr.isHtmlError, true);

// 5.3 Early abort on tooLarge Content-Length without calling resp.blob()
let blobCalledWhenTooLarge = false;
mockFetchImpl = async () => ({
  ok: true,
  status: 200,
  headers: createMockHeaders({ 'content-type': 'video/mp4', 'content-length': String(250 * 1024 * 1024) }),
  blob: async () => {
    blobCalledWhenTooLarge = true;
    return new MockBlob([new Uint8Array(10)]);
  }
});
const tooBig = await fetchManager.handleMessage({
  type: proto.OFFSCREEN_FETCH_TO_BLOB,
  url: 'https://cdn.example.com/huge.mp4',
  maxBytes: 100 * 1024 * 1024
});
assert.equal(tooBig.ok, false);
assert.equal(tooBig.tooLarge, true);
assert.equal(tooBig.size, 250 * 1024 * 1024);
assert.equal(blobCalledWhenTooLarge, false, 'Must abort before calling resp.blob() when Content-Length exceeds maxBytes');

// 5.4 Credentials fallback ('include' CORS TypeError -> retries with 'omit')
blobFetchCalls = [];
mockFetchImpl = async (_url, init) => {
  if (init.credentials === 'include') {
    throw new TypeError('Failed to fetch (ACAO * with credentials)');
  }
  return {
    ok: true,
    status: 200,
    headers: createMockHeaders({ 'content-type': 'video/mp4', 'content-length': '4' }),
    blob: async () => new MockBlob([new Uint8Array([1, 2, 3, 4])], { type: 'video/mp4' })
  };
};
const credFallback = await fetchManager.handleMessage({
  type: proto.OFFSCREEN_FETCH_TO_BLOB,
  url: 'https://mpvideo.qpic.cn/cors.mp4'
});
assert.equal(credFallback.ok, true);
assert.equal(blobFetchCalls.length, 2);
assert.equal(blobFetchCalls[0].init.credentials, 'include');
assert.equal(blobFetchCalls[1].init.credentials, 'omit');
fetchManager.revokeBlobUrl(credFallback.blobUrl);

// 5.5 206 Partial Content multi-chunk stitching with transient 403 retry on chunk 2
let rangeStep = 0;
mockFetchImpl = async (_url, init) => {
  rangeStep += 1;
  if (rangeStep === 1) {
    assert.equal(init.headers.Range, 'bytes=0-');
    return {
      ok: true,
      status: 206,
      headers: createMockHeaders({ 'content-type': 'video/mp4', 'content-range': 'bytes 0-3/8', 'content-length': '4' }),
      blob: async () => new MockBlob([new Uint8Array([1, 2, 3, 4])], { type: 'video/mp4' })
    };
  }
  if (rangeStep === 2) {
    // Transient CDN edge 403 on chunk 2 -> must auto-retry!
    return { ok: false, status: 403, headers: createMockHeaders({}) };
  }
  assert.equal(init.headers.Range, 'bytes=4-');
  return {
    ok: true,
    status: 206,
    headers: createMockHeaders({ 'content-type': 'video/mp4', 'content-range': 'bytes 4-7/8', 'content-length': '4' }),
    blob: async () => new MockBlob([new Uint8Array([5, 6, 7, 8])], { type: 'video/mp4' })
  };
};
const stitched = await fetchManager.handleMessage({
  type: proto.OFFSCREEN_FETCH_TO_BLOB,
  url: 'https://mpvideo.qpic.cn/chunked.mp4',
  rangeHeader: 'bytes=0-',
  maxBytes: 1024
});
assert.equal(stitched.ok, true);
assert.equal(stitched.size, 8);
assert.equal(rangeStep, 3);
fetchManager.revokeAllBlobUrls();

console.log('OFFSCREEN_FETCH_TO_BLOB anti-hotlink & 206 chunk stitching assertions: OK');
console.log('\nALL AUDIO PROTOCOL & RECORDER TESTS PASSED (100%)!');
