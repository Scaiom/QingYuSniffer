import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const formats = require(path.join(rootDir, 'src/shared/formats.js'));
const previewer = require(path.join(rootDir, 'src/ui/asset_previewer.js'));

// -------------------- Synthetic Fixture Builders --------------------

function makeSyntheticPng(width, height) {
  const sig = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  function makeChunk(typeStr, dataBytes) {
    const out = new Uint8Array(12 + dataBytes.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, dataBytes.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = typeStr.charCodeAt(i);
    out.set(dataBytes, 8);
    // Dummy 4-byte CRC (valid structural chunk length)
    dv.setUint32(8 + dataBytes.length, 0x12345678, false);
    return out;
  }

  const ihdrData = new Uint8Array(13);
  const ihdrDv = new DataView(ihdrData.buffer);
  ihdrDv.setUint32(0, width, false);
  ihdrDv.setUint32(4, height, false);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // RGBA

  const ihdr = makeChunk('IHDR', ihdrData);
  const idat = makeChunk('IDAT', Uint8Array.from([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]));
  const iend = makeChunk('IEND', new Uint8Array(0));

  const merged = new Uint8Array(sig.length + ihdr.length + idat.length + iend.length);
  let off = 0;
  merged.set(sig, off); off += sig.length;
  merged.set(ihdr, off); off += ihdr.length;
  merged.set(idat, off); off += idat.length;
  merged.set(iend, off);
  return merged;
}

function makeSyntheticGlb() {
  // 3 vertices (9 float32 = 36 bytes) + 3 uint16 indices (6 bytes) + 2 bytes padding = 44 bytes
  const binBuf = new ArrayBuffer(44);
  const f32 = new Float32Array(binBuf, 0, 9);
  f32.set([
    0, 0, 0,
    2, 0, 0,
    1, 2, 0
  ]);
  const u16 = new Uint16Array(binBuf, 36, 3);
  u16.set([0, 1, 2]);
  const binBytes = new Uint8Array(binBuf);

  const gltfJson = {
    asset: { version: '2.0', generator: 'LuminaTestBuilder' },
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, translation: [1, 2, 3] }],
    meshes: [
      {
        name: 'TestTriangle',
        primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0, mode: 4 }]
      }
    ],
    materials: [{ name: 'Mat0' }],
    textures: [{ source: 0 }],
    images: [{ mimeType: 'image/png', uri: 'tex.png' }],
    animations: [{ name: 'Idle', channels: [], samplers: [] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [2, 2, 0] },
      { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' }
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 6 }
    ],
    buffers: [{ byteLength: 44 }]
  };

  let jsonBytes = new TextEncoder().encode(JSON.stringify(gltfJson));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  if (jsonPad > 0) {
    const padded = new Uint8Array(jsonBytes.length + jsonPad);
    padded.set(jsonBytes);
    padded.fill(0x20, jsonBytes.length); // space padding per GLB spec
    jsonBytes = padded;
  }

  const totalLength = 12 + 8 + jsonBytes.length + 8 + binBytes.length;
  const glb = new Uint8Array(totalLength);
  const dv = new DataView(glb.buffer);

  // Header
  dv.setUint32(0, 0x46546c67, true); // 'glTF'
  dv.setUint32(4, 2, true);          // version 2
  dv.setUint32(8, totalLength, true);

  // JSON chunk
  let off = 12;
  dv.setUint32(off, jsonBytes.length, true);
  dv.setUint32(off + 4, 0x4e4f534a, true); // 'JSON'
  glb.set(jsonBytes, off + 8);
  off += 8 + jsonBytes.length;

  // BIN chunk
  dv.setUint32(off, binBytes.length, true);
  dv.setUint32(off + 4, 0x004e4942, true); // 'BIN\0'
  glb.set(binBytes, off + 8);

  return { glb, gltfJson, binBytes };
}

function encodeVarint(num) {
  const out = [];
  let n = num >>> 0;
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  out.push(n);
  return out;
}

function makeSyntheticSvgaProtobuf(pngBytes) {
  const chunks = [];
  const pushBytes = (arr) => chunks.push(Uint8Array.from(arr));
  const pushLenField = (fieldNum, payload) => {
    pushBytes(encodeVarint((fieldNum << 3) | 2));
    pushBytes(encodeVarint(payload.length));
    chunks.push(payload);
  };

  // field 1: version = "2.0"
  pushLenField(1, new TextEncoder().encode('2.0'));

  // field 2: params { viewBoxWidth=750, viewBoxHeight=1334, fps=20, frames=60 }
  const paramsParts = [];
  const fBuf = new ArrayBuffer(4);
  const fDv = new DataView(fBuf);
  paramsParts.push(Uint8Array.from([(1 << 3) | 5]));
  fDv.setFloat32(0, 750, true);
  paramsParts.push(new Uint8Array(fBuf.slice(0)));
  paramsParts.push(Uint8Array.from([(2 << 3) | 5]));
  fDv.setFloat32(0, 1334, true);
  paramsParts.push(new Uint8Array(fBuf.slice(0)));
  paramsParts.push(Uint8Array.from([(3 << 3) | 0, ...encodeVarint(20)]));
  paramsParts.push(Uint8Array.from([(4 << 3) | 0, ...encodeVarint(60)]));
  const paramsLen = paramsParts.reduce((a, b) => a + b.length, 0);
  const paramsBytes = new Uint8Array(paramsLen);
  let pOff = 0;
  for (const p of paramsParts) { paramsBytes.set(p, pOff); pOff += p.length; }
  pushLenField(2, paramsBytes);

  // field 3: images map entry { key: "hero_01", value: pngBytes }
  const keyBytes = new TextEncoder().encode('hero_01');
  const mapEntry = [];
  mapEntry.push(Uint8Array.from([(1 << 3) | 2, ...encodeVarint(keyBytes.length)]));
  mapEntry.push(keyBytes);
  mapEntry.push(Uint8Array.from([(2 << 3) | 2, ...encodeVarint(pngBytes.length)]));
  mapEntry.push(pngBytes);
  const entryLen = mapEntry.reduce((a, b) => a + b.length, 0);
  const entryBytes = new Uint8Array(entryLen);
  let eOff = 0;
  for (const e of mapEntry) { entryBytes.set(e, eOff); eOff += e.length; }
  pushLenField(3, entryBytes);

  // field 4: 2 dummy sprites
  pushLenField(4, Uint8Array.from([0x0a, 0x01, 0x61]));
  pushLenField(4, Uint8Array.from([0x0a, 0x01, 0x62]));

  const total = chunks.reduce((a, b) => a + b.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

const SAMPLE_LOTTIE = {
  v: '5.10.2',
  nm: 'SparklePulse',
  fr: 60,
  ip: 0,
  op: 120,
  w: 512,
  h: 512,
  assets: [],
  layers: [
    {
      ind: 1,
      ty: 4,
      nm: 'BadgeShape',
      ip: 0,
      op: 120,
      ks: { o: { k: 100 }, r: { k: 0 }, p: { k: [256, 256] }, a: { k: [0, 0] }, s: { k: [100, 100] } },
      shapes: [
        {
          ty: 'gr',
          it: [
            { ty: 'el', p: { k: [0, 0] }, s: { k: [160, 160] } },
            { ty: 'fl', c: { k: [0.04, 0.52, 1, 1] }, o: { k: 100 } },
            { ty: 'tr', p: { k: [0, 0] }, a: { k: [0, 0] }, s: { k: [100, 100] }, r: { k: 0 }, o: { k: 100 } }
          ]
        }
      ]
    },
    {
      ind: 2,
      ty: 1,
      nm: 'BackdropSolid',
      sc: '#0a0a14',
      sw: 512,
      sh: 512,
      ip: 0,
      op: 120,
      ks: { o: { k: 100 }, p: { k: [0, 0] }, a: { k: [0, 0] }, s: { k: [100, 100] } }
    },
    {
      ind: 3,
      ty: 5,
      nm: 'TitleText',
      ip: 0,
      op: 120,
      ks: { o: { k: 100 }, p: { k: [256, 420] }, a: { k: [0, 0] }, s: { k: [100, 100] } },
      t: { d: { k: [{ t: 0, s: { t: 'Lumina', s: 36, f: 'SF Pro', fc: [1, 1, 1], j: 2 } }] } }
    }
  ]
};

// -------------------- 1. Test formats.js (3D + Animation + Non-Regression) --------------------

console.log('=== 1. Testing formats.js 3D & Animation sniffing ===');

const model3dCases = [
  { in: { url: 'https://cdn.example.com/models/helmet.glb' }, fmt: 'GLB', ext: 'glb', kind: '3d' },
  { in: { url: 'https://cdn.example.com/models/scene.gltf' }, fmt: 'GLTF', ext: 'gltf', kind: '3d' },
  { in: { url: 'https://cdn.example.com/ar/shoe.usdz' }, fmt: 'USDZ', ext: 'usdz', kind: '3d' },
  { in: { url: 'https://cdn.example.com/mesh/statue.obj' }, fmt: 'OBJ', ext: 'obj', kind: '3d' },
  { in: { url: 'https://cdn.example.com/rig/hero.fbx' }, fmt: 'FBX', ext: 'fbx', kind: '3d' },
  { in: { url: 'https://cdn.example.com/print/gear.stl' }, fmt: 'STL', ext: 'stl', kind: '3d' },
  { in: { url: 'https://cdn.example.com/scan/cloud.ply' }, fmt: 'PLY', ext: 'ply', kind: '3d' },
  { in: { url: 'https://cdn.example.com/gs/room.splat' }, fmt: 'SPLAT', ext: 'splat', kind: '3d' },
  // Extensionless MIME-based detection
  { in: { url: 'https://api.example.com/asset/1001', mime: 'model/gltf-binary' }, fmt: 'GLB', ext: 'glb', kind: '3d' },
  { in: { url: 'https://api.example.com/asset/1002', mime: 'model/gltf+json; charset=utf-8' }, fmt: 'GLTF', ext: 'gltf', kind: '3d' },
  { in: { url: 'https://api.example.com/asset/1003', mime: 'model/vnd.usdz+zip' }, fmt: 'USDZ', ext: 'usdz', kind: '3d' },
  { in: { url: 'https://api.example.com/asset/1004', mime: 'model/obj' }, fmt: 'OBJ', ext: 'obj', kind: '3d' },
  { in: { url: 'https://api.example.com/asset/1005', mime: 'model/stl' }, fmt: 'STL', ext: 'stl', kind: '3d' }
];

for (const c of model3dCases) {
  const res = formats.detectMedia(c.in);
  assert.ok(res, `Expected 3D detection for ${c.in.url}`);
  assert.equal(res.category, 'asset3d');
  assert.equal(res.assetKind, c.kind);
  assert.equal(res.format, c.fmt);
  assert.equal(res.ext, c.ext);
  assert.equal(res.exotic, true);
}

const animCases = [
  { in: { url: 'https://cdn.live.com/gifts/rocket.svga' }, fmt: 'SVGA', ext: 'svga', kind: 'animation' },
  { in: { url: 'https://cdn.live.com/effects/spark.pag' }, fmt: 'PAG', ext: 'pag', kind: 'animation' },
  { in: { url: 'https://cdn.app.com/motion/welcome.lottie' }, fmt: 'LOTTIE', ext: 'lottie', kind: 'animation' },
  { in: { url: 'https://assets5.lottiefiles.com/packages/lf20_xyz.json', mime: 'application/json' }, fmt: 'LOTTIE', ext: 'json', kind: 'animation' },
  { in: { url: 'https://cdn.site.com/assets/lottie/confetti.json', mime: 'application/json' }, fmt: 'LOTTIE', ext: 'json', kind: 'animation' },
  { in: { url: 'https://cdn.site.com/bodymovin/hero.json', mime: 'application/json' }, fmt: 'LOTTIE', ext: 'json', kind: 'animation' },
  { in: { url: 'https://cdn.site.com/animations/like_anim.json', mime: 'application/json' }, fmt: 'LOTTIE', ext: 'json', kind: 'animation' },
  { in: { url: 'https://cdn.site.com/anim/loading.json' }, fmt: 'LOTTIE', ext: 'json', kind: 'animation' },
  // Payload-verified Lottie on opaque URL
  { in: { url: 'https://cdn.site.com/res/984712.json', mime: 'application/json', body: JSON.stringify(SAMPLE_LOTTIE) }, fmt: 'LOTTIE', ext: 'json', kind: 'animation' }
];

for (const c of animCases) {
  const res = formats.detectMedia(c.in);
  assert.ok(res, `Expected animation detection for ${c.in.url}`);
  assert.equal(res.category, 'asset3d');
  assert.equal(res.assetKind, c.kind);
  assert.equal(res.format, c.fmt);
  assert.equal(res.ext, c.ext);
  assert.equal(res.exotic, true);
}
console.log(`Passed ${model3dCases.length + animCases.length} 3D/animation URL & MIME cases: OK`);

console.log('\n=== 2. Testing non-Lottie .json rejection & detectLottieJson ===');
const rejectedJsonUrls = [
  { url: 'https://site.com/api/data.json', mime: 'application/json' },
  { url: 'https://api.example.com/v2/users/list.json', mime: 'application/json' },
  { url: 'https://site.com/api/anim/config.json', mime: 'application/json' },
  { url: 'https://cdn.site.com/i18n/zh-CN.json', mime: 'application/json' },
  { url: 'https://cdn.site.com/manifest.json', mime: 'application/json' },
  { url: 'https://cdn.site.com/package.json', mime: 'application/json' },
  { url: 'https://cdn.site.com/settings.json', mime: 'application/json' },
  { url: 'https://api.site.com/graphql', mime: 'application/json' },
  // Regression guards: non-media MIME with query param hints & extensionless /api/lottie paths
  { url: 'https://api.example.com/v2/items?type=obj', mime: 'application/json' },
  { url: 'https://api.example.com/v2/items?type=pag', mime: 'application/json' },
  { url: 'https://example.com/search?type=image', mime: 'text/html' },
  { url: 'https://example.com/api/lottie/config', mime: 'application/json' },
  { url: 'https://example.com/api/lottie/config.json', mime: 'application/json' },
  { url: 'https://example.com/lottie/feed', mime: 'application/json' },
  { url: 'https://example.com/assets/font?format=svg', mime: 'font/woff2' },
  { url: 'https://example.com/bundle?type=glb', mime: 'application/javascript' }
];
for (const nonLottie of rejectedJsonUrls) {
  assert.equal(formats.detectMedia(nonLottie), null, `Normal JSON / non-media must be rejected: ${nonLottie.url}`);
}

// Explicit extensions still work even when served with structured text MIMEs
assert.equal(formats.detectMedia({ url: 'https://cdn.site.com/model/car.gltf', mime: 'application/json' })?.format, 'GLTF');
assert.equal(formats.detectMedia({ url: 'https://cdn.site.com/mesh/statue.obj', mime: 'text/plain' })?.format, 'OBJ');
assert.equal(formats.detectMedia({ url: 'https://hls.site.com/live/master.m3u8', mime: 'text/plain' })?.format, 'M3U8');

assert.equal(formats.detectLottieJson(SAMPLE_LOTTIE), true);
assert.equal(formats.detectLottieJson(JSON.stringify(SAMPLE_LOTTIE)), true);
assert.equal(formats.detectLottieJson({ code: 0, msg: 'ok', data: { items: [] } }), false);
assert.equal(formats.detectLottieJson('{"v":"5.7.0","layers":[]}'), false); // missing fr/ip/op/w/h
assert.equal(formats.detectLottieJson({ v: '5.7.0', fr: 30, ip: 60, op: 60, w: 100, h: 100, layers: [] }), false); // op <= ip
assert.equal(formats.detectLottieJson({ v: '5.7.0', fr: 0, ip: 0, op: 60, w: 100, h: 100, layers: [] }), false); // fr <= 0
assert.equal(formats.detectLottieJson('not valid json'), false);
assert.equal(formats.detectLottieJson(null), false);
assert.equal(formats.detectLottieJson([]), false);
console.log('Non-Lottie JSON rejection & detectLottieJson assertions: OK');

console.log('\n=== 3. Testing sniffBinaryAssetMagic ===');
const glbMagic = formats.sniffBinaryAssetMagic(Uint8Array.from([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00]));
assert.equal(glbMagic?.format, 'GLB');
assert.equal(glbMagic?.category, 'asset3d');
assert.equal(glbMagic?.assetKind, '3d');

const pagMagic = formats.sniffBinaryAssetMagic(Uint8Array.from([0x50, 0x41, 0x47, 0x01, 0x00]));
assert.equal(pagMagic?.format, 'PAG');
assert.equal(pagMagic?.assetKind, 'animation');

const dotLottieHeader = new TextEncoder().encode('PK\x03\x04\x14\x00\x00\x00\x00\x00manifest.json');
const dotLottieMagic = formats.sniffBinaryAssetMagic(dotLottieHeader);
assert.equal(dotLottieMagic?.format, 'LOTTIE');
assert.equal(dotLottieMagic?.ext, 'lottie');
assert.equal(dotLottieMagic?.container, 'zip');

// Plain ZIP without dotLottie/USDZ markers must NOT be misclassified as LOTTIE
const plainZipHeader = new TextEncoder().encode('PK\x03\x04\x14\x00\x00\x00\x00\x00readme.txt');
assert.equal(formats.sniffBinaryAssetMagic(plainZipHeader), null);
assert.equal(formats.sniffBinaryAssetMagic(Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00])), null);

const usdzHeader = new TextEncoder().encode('PK\x03\x04\x14\x00\x00\x00\x00\x00model.usdc');
const usdzMagic = formats.sniffBinaryAssetMagic(usdzHeader);
assert.equal(usdzMagic?.format, 'USDZ');
assert.equal(usdzMagic?.assetKind, '3d');

for (const flg of [0x9c, 0xda, 0x01]) {
  const svgaMagic = formats.sniffBinaryAssetMagic(Uint8Array.from([0x78, flg, 0x00, 0x00]));
  assert.equal(svgaMagic?.format, 'SVGA', `Expected SVGA for zlib 0x78 0x${flg.toString(16)}`);
  assert.equal(svgaMagic?.assetKind, 'animation');
}

// Extensionless binary stream detected via detectMedia({ bytes })
const extlessGlb = formats.detectMedia({
  url: 'https://cdn.example.com/binary/item/42',
  mime: 'application/octet-stream',
  bytes: Uint8Array.from([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00])
});
assert.equal(extlessGlb?.format, 'GLB');
assert.equal(extlessGlb?.extensionless, true);

assert.equal(formats.sniffBinaryAssetMagic(Uint8Array.from([0x89, 0x50, 0x4e, 0x47])), null);
assert.equal(formats.sniffBinaryAssetMagic(new TextEncoder().encode('<html>hello</html>')), null);
assert.equal(formats.sniffBinaryAssetMagic(null), null);
console.log('Binary magic sniffing assertions: OK');

// -------------------- 2. Test asset_previewer.js Pure Parsers --------------------

console.log('\n=== 4. Testing asset_previewer.js GLB & GLTF parsers ===');
const { glb, gltfJson, binBytes } = makeSyntheticGlb();
const glbSum = previewer.parseGlbSummary(glb);
assert.equal(glbSum.valid, true);
assert.equal(glbSum.format, 'GLB');
assert.equal(glbSum.version, 2);
assert.equal(glbSum.generator, 'LuminaTestBuilder');
assert.equal(glbSum.sceneCount, 1);
assert.equal(glbSum.nodeCount, 1);
assert.equal(glbSum.meshCount, 1);
assert.equal(glbSum.materialCount, 1);
assert.equal(glbSum.textureCount, 1);
assert.equal(glbSum.animationCount, 1);
assert.equal(glbSum.vertexCount, 3);
assert.equal(glbSum.triangleCount, 1);
assert.equal(glbSum.hasBinChunk, true);
assert.equal(glbSum.hasGeometry, true);
assert.equal(glbSum.geometry.positions.length, 9);
assert.equal(glbSum.geometry.indices.length, 3);
// Node translation [1, 2, 3] applied to vertices [0..2, 0..2, 0] -> [1..3, 2..4, 3]
assert.deepEqual(glbSum.bounds.min, [1, 2, 3]);
assert.deepEqual(glbSum.bounds.max, [3, 4, 3]);
assert.deepEqual(glbSum.bounds.center, [2, 3, 3]);

// Invalid GLB handled gracefully
assert.equal(previewer.parseGlbSummary(new Uint8Array([1, 2, 3, 4])).valid, false);
assert.equal(previewer.parseGlbSummary(new TextEncoder().encode('NOT_GLB_DATA_HEADER')).valid, false);

// Embedded base64 GLTF JSON
const embeddedGltf = structuredClone(gltfJson);
embeddedGltf.buffers[0].uri = `data:application/octet-stream;base64,${Buffer.from(binBytes).toString('base64')}`;
const gltfSum = previewer.parseGltfJsonSummary(JSON.stringify(embeddedGltf));
assert.equal(gltfSum.valid, true);
assert.equal(gltfSum.format, 'GLTF');
assert.equal(gltfSum.vertexCount, 3);
assert.equal(gltfSum.triangleCount, 1);
assert.equal(gltfSum.hasGeometry, true);

// External .bin GLTF JSON (no embedded buffer -> falls back to accessor bounds)
const extGltfSum = previewer.parseGltfJsonSummary(gltfJson);
assert.equal(extGltfSum.valid, true);
assert.equal(extGltfSum.hasGeometry, false);
assert.deepEqual(extGltfSum.bounds.min, [1, 2, 3]);
assert.deepEqual(extGltfSum.bounds.max, [3, 4, 3]);
console.log('GLB & GLTF parser assertions: OK');

console.log('\n=== 5. Testing asset_previewer.js Lottie parser ===');
const lottieSum = previewer.parseLottieSummary(JSON.stringify(SAMPLE_LOTTIE));
assert.equal(lottieSum.valid, true);
assert.equal(lottieSum.version, '5.10.2');
assert.equal(lottieSum.name, 'SparklePulse');
assert.equal(lottieSum.width, 512);
assert.equal(lottieSum.height, 512);
assert.equal(lottieSum.fps, 60);
assert.equal(lottieSum.totalFrames, 120);
assert.equal(lottieSum.durationSec, 2);
assert.equal(lottieSum.layerCount, 3);
assert.equal(lottieSum.layerTypes.shape, 1);
assert.equal(lottieSum.layerTypes.solid, 1);
assert.equal(lottieSum.layerTypes.text, 1);
assert.equal(previewer.parseLottieSummary('{"hello":"world"}').valid, false);
console.log('Lottie summary parser assertions: OK');

console.log('\n=== 6. Testing asset_previewer.js Embedded PNG & SVGA protobuf parsers ===');
const pngA = makeSyntheticPng(32, 16);
const pngB = makeSyntheticPng(128, 64);
const fakeTruncatedPng = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const noise1 = Uint8Array.from([0x0a, 0x03, 0x32, 0x2e, 0x30, 0x12, 0x04, 0xff, 0xee]);
const noise2 = Uint8Array.from([0x1a, 0x08, 0xde, 0xad, 0xbe, 0xef]);

const blobLen = noise1.length + pngA.length + fakeTruncatedPng.length + noise2.length + pngB.length;
const combined = new Uint8Array(blobLen);
let cur = 0;
combined.set(noise1, cur); cur += noise1.length;
const offsetA = cur;
combined.set(pngA, cur); cur += pngA.length;
combined.set(fakeTruncatedPng, cur); cur += fakeTruncatedPng.length;
combined.set(noise2, cur); cur += noise2.length;
const offsetB = cur;
combined.set(pngB, cur);

const extracted = previewer.extractEmbeddedPngsFromBytes(combined);
assert.equal(extracted.length, 2, 'Should extract exactly 2 valid PNGs and ignore truncated decoy');
assert.equal(extracted[0].offset, offsetA);
assert.equal(extracted[0].width, 32);
assert.equal(extracted[0].height, 16);
assert.equal(extracted[0].byteLength, pngA.length);
assert.deepEqual(extracted[0].bytes, pngA);
assert.equal(extracted[1].offset, offsetB);
assert.equal(extracted[1].width, 128);
assert.equal(extracted[1].height, 64);
assert.equal(extracted[1].byteLength, pngB.length);
assert.deepEqual(extracted[1].bytes, pngB);

const svgaProto = makeSyntheticSvgaProtobuf(pngA);
const svgaSum = previewer.parseSvgaMetadataFromBytes(svgaProto);
assert.equal(svgaSum.valid, true);
assert.equal(svgaSum.version, '2.0');
assert.equal(svgaSum.width, 750);
assert.equal(svgaSum.height, 1334);
assert.equal(svgaSum.fps, 20);
assert.equal(svgaSum.frames, 60);
assert.equal(svgaSum.spriteCount, 2);
assert.equal(svgaSum.pngs.length, 1);
assert.equal(svgaSum.pngs[0].key, 'hero_01');
assert.equal(svgaSum.pngs[0].width, 32);
assert.equal(svgaSum.pngs[0].height, 16);
console.log('Embedded PNG & SVGA protobuf parser assertions: OK');

console.log('\n=== 7. Testing OBJ / STL / PAG parsers, fetchedData decoder & CSP compliance ===');
const objSum = previewer.parseObjSummary(`
o CubeFace
v 0 0 0
v 1 0 0
v 1 1 0
v 0 1 0
f 1 2 3 4
`);
assert.equal(objSum.valid, true);
assert.equal(objSum.vertexCount, 4);
assert.equal(objSum.triangleCount, 2);
assert.equal(objSum.hasGeometry, true);

const asciiStl = previewer.parseStlSummary(`
solid tri
  facet normal 0 0 1
    outer loop
      vertex 0 0 0
      vertex 1 0 0
      vertex 0 1 0
    endloop
  endfacet
endsolid tri
`);
assert.equal(asciiStl.valid, true);
assert.equal(asciiStl.isBinary, false);
assert.equal(asciiStl.triangleCount, 1);

const pagSum = previewer.parsePagSummary(Uint8Array.from([0x50, 0x41, 0x47, 0x01, 0x10, 0x20]));
assert.equal(pagSum.valid, true);
assert.equal(pagSum.version, 1);

const decodedDataUrl = previewer.decodeFetchedData({
  dataUrl: `data:model/gltf-binary;base64,${Buffer.from(glb).toString('base64')}`
});
assert.equal(decodedDataUrl.mime, 'model/gltf-binary');
assert.equal(decodedDataUrl.bytes.byteLength, glb.byteLength);

assert.equal(previewer.escapeHtml('<img src=x onerror="alert(1)">'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
assert.equal(typeof previewer.renderAssetPreview, 'function');
assert.equal(typeof previewer.destroyAssetPreview, 'function');

// Static MV3 CSP audit on asset_previewer.js
const previewerSrc = fs.readFileSync(path.join(rootDir, 'src/ui/asset_previewer.js'), 'utf8');
assert.equal(/\beval\s*\(/.test(previewerSrc), false, 'Must not contain eval()');
assert.equal(/\bnew\s+Function\b/.test(previewerSrc), false, 'Must not contain new Function');
assert.equal(/https?:\/\/cdn|unpkg\.com|jsdelivr\.net/i.test(previewerSrc), false, 'Must not reference external CDNs');
assert.equal(/\sonclick\s*=|\sonerror\s*=|\sonload\s*=/i.test(previewerSrc), false, 'Must not contain inline event handlers');
console.log('OBJ/STL/PAG parsers, decoder & MV3 CSP static audit: OK');

console.log('\nALL 3D & ANIMATION ASSETS TESTS PASSED 100%!');
