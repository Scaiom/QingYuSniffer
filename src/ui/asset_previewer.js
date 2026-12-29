/* ==========================================================================
   Lumina Sniffer — Pure Native 3D & Front-End Animation Lightbox Previewer
   100% MV3 CSP Compliant (zero CDN, zero eval, zero inline event handlers)
   Supports: Lottie JSON, GLB / GLTF / OBJ / STL (3D Orbit), SVGA, PAG & more
   ========================================================================== */
(function (root) {
  'use strict';

  const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const STYLE_ID = 'lumina-asset-previewer-style';
  const MAX_RENDER_TRIANGLES = 14000;
  const MAX_EXTRACTED_PNGS = 200;
  const MAX_SVGA_DECOMPRESSED_BYTES = 64 * 1024 * 1024; // 64MB Zlib bomb ceiling

  // -------------------- Basic Helpers --------------------

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return '未知';
    const units = ['B', 'KB', 'MB', 'GB'];
    let v = n;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i++;
    }
    return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
  }

  function formatCompactCount(n) {
    const num = Number(n) || 0;
    if (num >= 1000000) return `${(num / 1000000).toFixed(1)}M`;
    if (num >= 1000) return `${(num / 1000).toFixed(1)}K`;
    return String(num);
  }

  function toUint8Array(input) {
    if (!input) return null;
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) {
      return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    return null;
  }

  function base64ToBytes(b64) {
    if (!b64 || typeof b64 !== 'string') return null;
    const clean = b64.replace(/\s+/g, '');
    try {
      if (typeof atob === 'function') {
        const bin = atob(clean);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
      }
      if (typeof Buffer !== 'undefined') {
        const buf = Buffer.from(clean, 'base64');
        return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      }
    } catch {
      return null;
    }
    return null;
  }

  function decodeUtf8(bytes) {
    const u8 = toUint8Array(bytes);
    if (!u8) return '';
    if (typeof TextDecoder !== 'undefined') {
      try {
        return new TextDecoder('utf-8', { fatal: false }).decode(u8);
      } catch {
        // Fallback below
      }
    }
    let out = '';
    const chunk = 0x8000;
    for (let i = 0; i < u8.length; i += chunk) {
      out += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
    }
    return out;
  }

  function decodeDataUrl(dataUrl) {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) return null;
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx < 0) return null;
    const meta = dataUrl.slice(5, commaIdx);
    const payload = dataUrl.slice(commaIdx + 1);
    const isBase64 = /;base64$/i.test(meta);
    const mime = meta.replace(/;base64$/i, '').split(';')[0].trim().toLowerCase();
    if (isBase64) {
      const bytes = base64ToBytes(payload);
      return { mime, bytes, text: null };
    }
    try {
      const text = decodeURIComponent(payload);
      const bytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text) : null;
      return { mime, bytes, text };
    } catch {
      return { mime, bytes: null, text: payload };
    }
  }

  /**
   * Normalize fetchedData in any shape (bytes, ArrayBuffer, dataUrl, base64, text, json, or object wrapper).
   */
  function decodeFetchedData(fetchedData) {
    const result = { bytes: null, text: null, json: null, mime: '', size: 0 };
    if (!fetchedData) return result;

    const directBytes = toUint8Array(fetchedData);
    if (directBytes) {
      result.bytes = directBytes;
      result.size = directBytes.byteLength;
      return result;
    }

    if (typeof fetchedData === 'string') {
      if (fetchedData.startsWith('data:')) {
        const d = decodeDataUrl(fetchedData);
        if (d) {
          result.bytes = d.bytes;
          result.text = d.text;
          result.mime = d.mime;
          result.size = d.bytes ? d.bytes.byteLength : (d.text ? d.text.length : 0);
        }
      } else {
        result.text = fetchedData;
        result.size = fetchedData.length;
      }
      return result;
    }

    if (typeof fetchedData === 'object') {
      // Raw Lottie or glTF JSON object passed directly
      if (
        (typeof fetchedData.v === 'string' && Array.isArray(fetchedData.layers)) ||
        (fetchedData.asset && typeof fetchedData.asset === 'object' && (fetchedData.meshes || fetchedData.nodes || fetchedData.scenes))
      ) {
        result.json = fetchedData;
        return result;
      }

      if (fetchedData.mime) result.mime = String(fetchedData.mime);
      if (fetchedData.size) result.size = Number(fetchedData.size) || 0;

      if (fetchedData.bytes || fetchedData.arrayBuffer || fetchedData.buffer) {
        result.bytes = toUint8Array(fetchedData.bytes || fetchedData.arrayBuffer || fetchedData.buffer);
      } else if (typeof fetchedData.dataUrl === 'string' && fetchedData.dataUrl.startsWith('data:')) {
        const d = decodeDataUrl(fetchedData.dataUrl);
        if (d) {
          result.bytes = d.bytes;
          if (!result.text && d.text != null) result.text = d.text;
          if (!result.mime && d.mime) result.mime = d.mime;
        }
      } else if (typeof fetchedData.base64 === 'string') {
        result.bytes = base64ToBytes(fetchedData.base64);
      }

      if (typeof fetchedData.text === 'string') result.text = fetchedData.text;
      if (fetchedData.json && typeof fetchedData.json === 'object') result.json = fetchedData.json;
      if (!result.size) {
        result.size = result.bytes ? result.bytes.byteLength : (result.text ? result.text.length : 0);
      }
    }

    return result;
  }

  function getTextFromNormalized(norm) {
    if (norm.text != null) return norm.text;
    if (norm.bytes) return decodeUtf8(norm.bytes);
    return '';
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  // -------------------- 4x4 Matrix Math for glTF Node Transforms --------------------

  function mat4Identity() {
    return [
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1
    ];
  }

  function mat4Multiply(a, b) {
    const out = new Array(16);
    for (let col = 0; col < 4; col++) {
      const b0 = b[col * 4];
      const b1 = b[col * 4 + 1];
      const b2 = b[col * 4 + 2];
      const b3 = b[col * 4 + 3];
      out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
      out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
      out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
      out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    return out;
  }

  function mat4FromTRS(t, r, s) {
    const tx = t ? (Number(t[0]) || 0) : 0;
    const ty = t ? (Number(t[1]) || 0) : 0;
    const tz = t ? (Number(t[2]) || 0) : 0;
    const qx = r ? (Number(r[0]) || 0) : 0;
    const qy = r ? (Number(r[1]) || 0) : 0;
    const qz = r ? (Number(r[2]) || 0) : 0;
    const qw = r ? (r[3] !== undefined ? Number(r[3]) : 1) : 1;
    const sx = s ? (s[0] !== undefined ? Number(s[0]) : 1) : 1;
    const sy = s ? (s[1] !== undefined ? Number(s[1]) : 1) : 1;
    const sz = s ? (s[2] !== undefined ? Number(s[2]) : 1) : 1;

    const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
    const xx = qx * x2, xy = qx * y2, xz = qx * z2;
    const yy = qy * y2, yz = qy * z2, zz = qz * z2;
    const wx = qw * x2, wy = qw * y2, wz = qw * z2;

    return [
      (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
      (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
      (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
      tx, ty, tz, 1
    ];
  }

  function transformVec3(m, x, y, z) {
    return [
      m[0] * x + m[4] * y + m[8] * z + m[12],
      m[1] * x + m[5] * y + m[9] * z + m[13],
      m[2] * x + m[6] * y + m[10] * z + m[14]
    ];
  }

  function computeBoundsFromMinMax(minV, maxV) {
    if (!Number.isFinite(minV[0]) || !Number.isFinite(maxV[0])) {
      return {
        min: [-1, -1, -1],
        max: [1, 1, 1],
        center: [0, 0, 0],
        size: [2, 2, 2],
        radius: Math.sqrt(3)
      };
    }
    const cx = (minV[0] + maxV[0]) * 0.5;
    const cy = (minV[1] + maxV[1]) * 0.5;
    const cz = (minV[2] + maxV[2]) * 0.5;
    const sx = maxV[0] - minV[0];
    const sy = maxV[1] - minV[1];
    const sz = maxV[2] - minV[2];
    const radius = Math.max(0.0001, Math.hypot(sx, sy, sz) * 0.5);
    return {
      min: [minV[0], minV[1], minV[2]],
      max: [maxV[0], maxV[1], maxV[2]],
      center: [cx, cy, cz],
      size: [sx, sy, sz],
      radius
    };
  }

  // -------------------- Pure Parser 1: GLB / GLTF --------------------

  function readGltfAccessorFloat3(gltf, bufferMap, accessorIndex) {
    const accessors = gltf.accessors || [];
    const bufferViews = gltf.bufferViews || [];
    const acc = accessors[accessorIndex];
    if (!acc || acc.componentType !== 5126 || acc.type !== 'VEC3' || !acc.count) return null;
    if (acc.bufferView === undefined || acc.bufferView === null) return null;
    const bv = bufferViews[acc.bufferView];
    if (!bv) return null;
    const buf = bufferMap.get(bv.buffer || 0);
    if (!buf) return null;

    const baseOffset = (bv.byteOffset || 0) + (acc.byteOffset || 0);
    const stride = bv.byteStride && bv.byteStride >= 12 ? bv.byteStride : 12;
    const count = acc.count;
    if (baseOffset < 0 || baseOffset + (count - 1) * stride + 12 > buf.byteLength) return null;

    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const out = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const o = baseOffset + i * stride;
      out[i * 3] = dv.getFloat32(o, true);
      out[i * 3 + 1] = dv.getFloat32(o + 4, true);
      out[i * 3 + 2] = dv.getFloat32(o + 8, true);
    }
    return out;
  }

  function readGltfAccessorIndices(gltf, bufferMap, accessorIndex) {
    const accessors = gltf.accessors || [];
    const bufferViews = gltf.bufferViews || [];
    const acc = accessors[accessorIndex];
    if (!acc || !acc.count || acc.bufferView === undefined || acc.bufferView === null) return null;
    const bv = bufferViews[acc.bufferView];
    if (!bv) return null;
    const buf = bufferMap.get(bv.buffer || 0);
    if (!buf) return null;

    const compBytes = acc.componentType === 5121 ? 1 : acc.componentType === 5123 ? 2 : acc.componentType === 5125 ? 4 : 0;
    if (!compBytes) return null;

    const baseOffset = (bv.byteOffset || 0) + (acc.byteOffset || 0);
    const stride = bv.byteStride && bv.byteStride >= compBytes ? bv.byteStride : compBytes;
    const count = acc.count;
    if (baseOffset < 0 || baseOffset + (count - 1) * stride + compBytes > buf.byteLength) return null;

    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const out = new Uint32Array(count);
    for (let i = 0; i < count; i++) {
      const o = baseOffset + i * stride;
      if (compBytes === 1) out[i] = dv.getUint8(o);
      else if (compBytes === 2) out[i] = dv.getUint16(o, true);
      else out[i] = dv.getUint32(o, true);
    }
    return out;
  }

  function extractGltfGeometryAndStats(gltf, binBytes, format, byteLength, containerVersion) {
    const scenes = Array.isArray(gltf.scenes) ? gltf.scenes : [];
    const nodes = Array.isArray(gltf.nodes) ? gltf.nodes : [];
    const meshes = Array.isArray(gltf.meshes) ? gltf.meshes : [];
    const materials = Array.isArray(gltf.materials) ? gltf.materials : [];
    const textures = Array.isArray(gltf.textures) ? gltf.textures : [];
    const images = Array.isArray(gltf.images) ? gltf.images : [];
    const animations = Array.isArray(gltf.animations) ? gltf.animations : [];
    const accessors = Array.isArray(gltf.accessors) ? gltf.accessors : [];
    const buffers = Array.isArray(gltf.buffers) ? gltf.buffers : [];

    // Resolve embedded buffers (BIN chunk or data: URIs)
    const bufferMap = new Map();
    if (binBytes && binBytes.byteLength > 0) {
      bufferMap.set(0, binBytes);
    }
    for (let i = 0; i < buffers.length; i++) {
      if (bufferMap.has(i)) continue;
      const uri = buffers[i] && buffers[i].uri;
      if (typeof uri === 'string' && uri.startsWith('data:')) {
        const dec = decodeDataUrl(uri);
        if (dec && dec.bytes) bufferMap.set(i, dec.bytes);
      }
    }

    // Build node world matrices
    const worldMatrices = new Array(nodes.length);
    const parentOf = new Array(nodes.length).fill(-1);
    for (let i = 0; i < nodes.length; i++) {
      const ch = nodes[i] && nodes[i].children;
      if (Array.isArray(ch)) {
        for (const c of ch) {
          if (Number.isInteger(c) && c >= 0 && c < nodes.length) parentOf[c] = i;
        }
      }
    }

    function getWorldMatrix(idx, depth) {
      if (idx < 0 || idx >= nodes.length || depth > 64) return mat4Identity();
      if (worldMatrices[idx]) return worldMatrices[idx];
      const n = nodes[idx] || {};
      const local = Array.isArray(n.matrix) && n.matrix.length === 16
        ? n.matrix
        : mat4FromTRS(n.translation, n.rotation, n.scale);
      const p = parentOf[idx];
      const world = p >= 0 ? mat4Multiply(getWorldMatrix(p, depth + 1), local) : local;
      worldMatrices[idx] = world;
      return world;
    }

    // Collect mesh instances to visit
    const meshInstances = [];
    for (let i = 0; i < nodes.length; i++) {
      if (nodes[i] && Number.isInteger(nodes[i].mesh) && meshes[nodes[i].mesh]) {
        meshInstances.push({ mesh: meshes[nodes[i].mesh], matrix: getWorldMatrix(i, 0) });
      }
    }
    if (!meshInstances.length) {
      for (const m of meshes) {
        meshInstances.push({ mesh: m, matrix: mat4Identity() });
      }
    }

    let vertexCount = 0;
    let triangleCount = 0;
    const minV = [Infinity, Infinity, Infinity];
    const maxV = [-Infinity, -Infinity, -Infinity];
    const fallbackMin = [Infinity, Infinity, Infinity];
    const fallbackMax = [-Infinity, -Infinity, -Infinity];

    const posChunks = [];
    const idxChunks = [];
    let collectedVerts = 0;
    let collectedTris = 0;
    const MAX_COLLECT_VERTS = 160000;
    const MAX_COLLECT_TRIS = 50000;

    for (const inst of meshInstances) {
      const prims = (inst.mesh && Array.isArray(inst.mesh.primitives)) ? inst.mesh.primitives : [];
      for (const prim of prims) {
        if (!prim || !prim.attributes || prim.attributes.POSITION === undefined) continue;
        const posAccIdx = prim.attributes.POSITION;
        const posAcc = accessors[posAccIdx];
        if (!posAcc) continue;

        const vCount = Number(posAcc.count) || 0;
        vertexCount += vCount;

        // Track accessor min/max as fallback bounds
        if (Array.isArray(posAcc.min) && posAcc.min.length >= 3 && Array.isArray(posAcc.max) && posAcc.max.length >= 3) {
          const corners = [
            [posAcc.min[0], posAcc.min[1], posAcc.min[2]],
            [posAcc.max[0], posAcc.max[1], posAcc.max[2]]
          ];
          for (const c of corners) {
            const tc = transformVec3(inst.matrix, c[0], c[1], c[2]);
            for (let k = 0; k < 3; k++) {
              if (tc[k] < fallbackMin[k]) fallbackMin[k] = tc[k];
              if (tc[k] > fallbackMax[k]) fallbackMax[k] = tc[k];
            }
          }
        }

        const mode = prim.mode === undefined ? 4 : prim.mode;
        const idxAcc = prim.indices !== undefined ? accessors[prim.indices] : null;
        const indexCount = idxAcc ? (Number(idxAcc.count) || 0) : vCount;
        if (mode === 4) triangleCount += Math.floor(indexCount / 3);
        else if (mode === 5 || mode === 6) triangleCount += Math.max(0, indexCount - 2);

        // Extract geometry when binary buffers exist
        if (bufferMap.size > 0 && collectedVerts + vCount <= MAX_COLLECT_VERTS && collectedTris < MAX_COLLECT_TRIS) {
          const rawPos = readGltfAccessorFloat3(gltf, bufferMap, posAccIdx);
          if (rawPos && rawPos.length >= 9) {
            const transformed = new Float32Array(rawPos.length);
            for (let i = 0; i < rawPos.length; i += 3) {
              const tv = transformVec3(inst.matrix, rawPos[i], rawPos[i + 1], rawPos[i + 2]);
              transformed[i] = tv[0];
              transformed[i + 1] = tv[1];
              transformed[i + 2] = tv[2];
              if (tv[0] < minV[0]) minV[0] = tv[0];
              if (tv[1] < minV[1]) minV[1] = tv[1];
              if (tv[2] < minV[2]) minV[2] = tv[2];
              if (tv[0] > maxV[0]) maxV[0] = tv[0];
              if (tv[1] > maxV[1]) maxV[1] = tv[1];
              if (tv[2] > maxV[2]) maxV[2] = tv[2];
            }

            let rawIdx = prim.indices !== undefined
              ? readGltfAccessorIndices(gltf, bufferMap, prim.indices)
              : null;

            if (!rawIdx) {
              rawIdx = new Uint32Array(vCount);
              for (let i = 0; i < vCount; i++) rawIdx[i] = i;
            }

            // Triangulate into standard triangle index list while validating index bounds (< vCount)
            const validTriIndices = [];
            const pushValidTri = (a, b, c) => {
              if (a < vCount && b < vCount && c < vCount) {
                validTriIndices.push(a + collectedVerts, b + collectedVerts, c + collectedVerts);
              }
            };
            if (mode === 4) {
              const tCount = Math.floor(rawIdx.length / 3);
              for (let i = 0; i < tCount; i++) {
                pushValidTri(rawIdx[i * 3], rawIdx[i * 3 + 1], rawIdx[i * 3 + 2]);
              }
            } else if (mode === 5 && rawIdx.length >= 3) {
              const tCount = rawIdx.length - 2;
              for (let i = 0; i < tCount; i++) {
                if (i % 2 === 0) {
                  pushValidTri(rawIdx[i], rawIdx[i + 1], rawIdx[i + 2]);
                } else {
                  pushValidTri(rawIdx[i + 1], rawIdx[i], rawIdx[i + 2]);
                }
              }
            } else if (mode === 6 && rawIdx.length >= 3) {
              const tCount = rawIdx.length - 2;
              for (let i = 0; i < tCount; i++) {
                pushValidTri(rawIdx[0], rawIdx[i + 1], rawIdx[i + 2]);
              }
            }

            let triIdx = validTriIndices.length >= 3 ? new Uint32Array(validTriIndices) : null;

            if (triIdx && triIdx.length >= 3) {
              const remainTris = MAX_COLLECT_TRIS - collectedTris;
              if (triIdx.length / 3 > remainTris) {
                triIdx = triIdx.subarray(0, remainTris * 3);
              }
              posChunks.push(transformed);
              idxChunks.push(triIdx);
              collectedVerts += vCount;
              collectedTris += triIdx.length / 3;
            }
          }
        }
      }
    }

    let geometry = null;
    if (collectedVerts > 0 && collectedTris > 0) {
      const positions = new Float32Array(collectedVerts * 3);
      let pOff = 0;
      for (const c of posChunks) {
        positions.set(c, pOff);
        pOff += c.length;
      }
      const indices = new Uint32Array(collectedTris * 3);
      let iOff = 0;
      for (const c of idxChunks) {
        indices.set(c, iOff);
        iOff += c.length;
      }
      geometry = { positions, indices };
    }

    const useActualBounds = Number.isFinite(minV[0]);
    const bounds = computeBoundsFromMinMax(
      useActualBounds ? minV : fallbackMin,
      useActualBounds ? maxV : fallbackMax
    );

    return {
      valid: true,
      format,
      version: containerVersion != null ? containerVersion : (gltf.asset && gltf.asset.version) || '2.0',
      assetVersion: (gltf.asset && gltf.asset.version) || '2.0',
      generator: (gltf.asset && gltf.asset.generator) || '',
      byteLength: Number(byteLength) || 0,
      sceneCount: scenes.length,
      nodeCount: nodes.length,
      meshCount: meshes.length,
      materialCount: materials.length,
      textureCount: textures.length,
      imageCount: images.length,
      animationCount: animations.length,
      vertexCount,
      triangleCount,
      bounds,
      hasBinChunk: bufferMap.size > 0,
      hasGeometry: Boolean(geometry && geometry.indices.length >= 3),
      geometry
    };
  }

  /**
   * Parse binary GLB (glTF 2.0 Binary) header, JSON chunk, and BIN geometry chunk.
   */
  function parseGlbSummary(bytesOrBuffer) {
    const bytes = toUint8Array(bytesOrBuffer);
    if (!bytes || bytes.byteLength < 12) {
      return { valid: false, format: 'GLB', error: 'GLB 数据长度不足（小于 12 字节）' };
    }

    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = dv.getUint32(0, true);
    if (magic !== 0x46546c67) {
      return { valid: false, format: 'GLB', error: '无效的 GLB 魔数（期望 glTF）' };
    }

    const version = dv.getUint32(4, true);
    const totalLength = dv.getUint32(8, true);

    let jsonObj = null;
    let binBytes = null;
    let offset = 12;
    const limit = Math.min(bytes.byteLength, totalLength >= 12 ? totalLength : bytes.byteLength);

    while (offset + 8 <= limit) {
      const chunkLen = dv.getUint32(offset, true);
      const chunkType = dv.getUint32(offset + 4, true);
      const chunkStart = offset + 8;
      const chunkEnd = chunkStart + chunkLen;
      if (chunkLen < 0 || chunkEnd > bytes.byteLength) break;

      if (chunkType === 0x4e4f534a && !jsonObj) {
        const jsonText = decodeUtf8(bytes.subarray(chunkStart, chunkEnd)).replace(/\0+$/, '').trim();
        try {
          jsonObj = JSON.parse(jsonText);
        } catch {
          return { valid: false, format: 'GLB', version, error: 'GLB JSON 块解析失败' };
        }
      } else if (chunkType === 0x004e4942 && !binBytes) {
        binBytes = bytes.subarray(chunkStart, chunkEnd);
      }

      offset = chunkEnd;
      if (chunkLen === 0) break;
    }

    if (!jsonObj || typeof jsonObj !== 'object') {
      return { valid: false, format: 'GLB', version, error: '缺少有效的 GLB JSON 描述块' };
    }

    return extractGltfGeometryAndStats(jsonObj, binBytes, 'GLB', bytes.byteLength, version);
  }

  /**
   * Parse standalone .gltf JSON file (including embedded base64 data buffers).
   */
  function parseGltfJsonSummary(textOrObj, externalBinBytes) {
    let obj = textOrObj;
    let byteLength = 0;
    if (typeof textOrObj === 'string') {
      byteLength = textOrObj.length;
      try {
        obj = JSON.parse(textOrObj);
      } catch {
        return { valid: false, format: 'GLTF', error: 'GLTF JSON 解析失败' };
      }
    }
    if (!obj || typeof obj !== 'object' || !obj.asset || typeof obj.asset !== 'object') {
      return { valid: false, format: 'GLTF', error: '缺少有效的 glTF asset 字段' };
    }
    const bin = toUint8Array(externalBinBytes);
    return extractGltfGeometryAndStats(obj, bin, 'GLTF', byteLength, obj.asset.version || '2.0');
  }

  // -------------------- Pure Parser 2: OBJ & STL --------------------

  function parseObjSummary(text) {
    if (typeof text !== 'string' || !text.trim()) {
      return { valid: false, format: 'OBJ', error: 'OBJ 文本为空' };
    }
    const lines = text.split(/\r?\n/);
    const verts = [];
    const tris = [];
    let objectCount = 0;
    let totalTris = 0;
    const minV = [Infinity, Infinity, Infinity];
    const maxV = [-Infinity, -Infinity, -Infinity];

    for (let li = 0; li < lines.length; li++) {
      const line = lines[li].trim();
      if (!line || line[0] === '#') continue;
      if (line.startsWith('v ')) {
        const parts = line.split(/\s+/);
        if (parts.length >= 4) {
          const x = parseFloat(parts[1]);
          const y = parseFloat(parts[2]);
          const z = parseFloat(parts[3]);
          if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
            verts.push(x, y, z);
            if (x < minV[0]) minV[0] = x;
            if (y < minV[1]) minV[1] = y;
            if (z < minV[2]) minV[2] = z;
            if (x > maxV[0]) maxV[0] = x;
            if (y > maxV[1]) maxV[1] = y;
            if (z > maxV[2]) maxV[2] = z;
          }
        }
      } else if (line.startsWith('f ')) {
        const parts = line.split(/\s+/).slice(1);
        const vCount = verts.length / 3;
        const faceIdx = [];
        for (const token of parts) {
          const raw = parseInt(token.split('/')[0], 10);
          if (!Number.isFinite(raw) || raw === 0) continue;
          const idx = raw > 0 ? raw - 1 : vCount + raw;
          if (idx >= 0 && idx < vCount) faceIdx.push(idx);
        }
        if (faceIdx.length >= 3) {
          for (let i = 1; i < faceIdx.length - 1; i++) {
            totalTris++;
            if (tris.length < MAX_RENDER_TRIANGLES * 9) {
              tris.push(faceIdx[0], faceIdx[i], faceIdx[i + 1]);
            }
          }
        }
      } else if (line.startsWith('o ') || line.startsWith('g ')) {
        objectCount++;
      }
    }

    const vertexCount = verts.length / 3;
    if (vertexCount === 0) {
      return { valid: false, format: 'OBJ', error: '未解析到有效顶点数据' };
    }

    const geometry = tris.length >= 3
      ? { positions: new Float32Array(verts), indices: new Uint32Array(tris) }
      : null;

    return {
      valid: true,
      format: 'OBJ',
      byteLength: text.length,
      meshCount: Math.max(1, objectCount),
      vertexCount,
      triangleCount: totalTris,
      bounds: computeBoundsFromMinMax(minV, maxV),
      hasGeometry: Boolean(geometry),
      geometry
    };
  }

  function parseStlSummary(bytesOrText) {
    const bytes = toUint8Array(bytesOrText);
    const text = typeof bytesOrText === 'string' ? bytesOrText : (bytes ? decodeUtf8(bytes.subarray(0, Math.min(bytes.length, 512))) : '');

    // Check ASCII STL first if string or looks like ASCII solid + facet normal
    const looksAscii = typeof bytesOrText === 'string' || (/^\s*solid\b/i.test(text) && /facet\s+normal/i.test(text));
    if (looksAscii) {
      const fullText = typeof bytesOrText === 'string' ? bytesOrText : decodeUtf8(bytes);
      const verts = [];
      const minV = [Infinity, Infinity, Infinity];
      const maxV = [-Infinity, -Infinity, -Infinity];
      const re = /vertex\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)/gi;
      let m;
      let totalVerts = 0;
      while ((m = re.exec(fullText)) !== null) {
        const x = parseFloat(m[1]), y = parseFloat(m[2]), z = parseFloat(m[3]);
        totalVerts++;
        if (x < minV[0]) minV[0] = x;
        if (y < minV[1]) minV[1] = y;
        if (z < minV[2]) minV[2] = z;
        if (x > maxV[0]) maxV[0] = x;
        if (y > maxV[1]) maxV[1] = y;
        if (z > maxV[2]) maxV[2] = z;
        if (verts.length < MAX_RENDER_TRIANGLES * 9) {
          verts.push(x, y, z);
        }
      }
      if (totalVerts >= 3) {
        const triCount = Math.floor(totalVerts / 3);
        const keptVerts = Math.floor(verts.length / 9) * 3;
        const indices = new Uint32Array(keptVerts);
        for (let i = 0; i < keptVerts; i++) indices[i] = i;
        return {
          valid: true,
          format: 'STL',
          isBinary: false,
          byteLength: bytes ? bytes.byteLength : fullText.length,
          vertexCount: totalVerts,
          triangleCount: triCount,
          bounds: computeBoundsFromMinMax(minV, maxV),
          hasGeometry: keptVerts >= 3,
          geometry: keptVerts >= 3 ? { positions: new Float32Array(verts.slice(0, keptVerts * 3)), indices } : null
        };
      }
    }

    // Binary STL: 80-byte header + uint32 triangle count + 50 bytes per triangle
    if (!bytes || bytes.byteLength < 84) {
      return { valid: false, format: 'STL', error: 'STL 数据长度不足' };
    }
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const triCount = dv.getUint32(80, true);
    if (triCount === 0 || 84 + triCount * 50 > bytes.byteLength) {
      return { valid: false, format: 'STL', error: '无效的二进制 STL 三角面计数' };
    }

    const headerText = decodeUtf8(bytes.subarray(0, 80)).replace(/\0+$/, '').trim();
    const step = triCount > MAX_RENDER_TRIANGLES ? Math.ceil(triCount / MAX_RENDER_TRIANGLES) : 1;
    const keptTris = Math.ceil(triCount / step);
    const positions = new Float32Array(keptTris * 9);
    const indices = new Uint32Array(keptTris * 3);
    const minV = [Infinity, Infinity, Infinity];
    const maxV = [-Infinity, -Infinity, -Infinity];

    let writeTri = 0;
    for (let t = 0; t < triCount; t += step) {
      const off = 84 + t * 50 + 12; // skip normal (12B)
      for (let v = 0; v < 3; v++) {
        const vo = off + v * 12;
        const x = dv.getFloat32(vo, true);
        const y = dv.getFloat32(vo + 4, true);
        const z = dv.getFloat32(vo + 8, true);
        const pIdx = (writeTri * 3 + v) * 3;
        positions[pIdx] = x;
        positions[pIdx + 1] = y;
        positions[pIdx + 2] = z;
        indices[writeTri * 3 + v] = writeTri * 3 + v;
        if (x < minV[0]) minV[0] = x;
        if (y < minV[1]) minV[1] = y;
        if (z < minV[2]) minV[2] = z;
        if (x > maxV[0]) maxV[0] = x;
        if (y > maxV[1]) maxV[1] = y;
        if (z > maxV[2]) maxV[2] = z;
      }
      writeTri++;
    }

    return {
      valid: true,
      format: 'STL',
      isBinary: true,
      headerText,
      byteLength: bytes.byteLength,
      vertexCount: triCount * 3,
      triangleCount: triCount,
      bounds: computeBoundsFromMinMax(minV, maxV),
      hasGeometry: writeTri > 0,
      geometry: writeTri > 0 ? { positions: positions.subarray(0, writeTri * 9), indices: indices.subarray(0, writeTri * 3) } : null
    };
  }

  // -------------------- Pure Parser 3: Lottie JSON --------------------

  function parseLottieSummary(textOrObj) {
    let obj = textOrObj;
    let byteLength = 0;
    if (typeof textOrObj === 'string') {
      byteLength = textOrObj.length;
      try {
        obj = JSON.parse(textOrObj);
      } catch {
        return { valid: false, format: 'LOTTIE', error: 'Lottie JSON 语法解析失败' };
      }
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      return { valid: false, format: 'LOTTIE', error: '不是有效的 JSON 对象' };
    }
    if (
      typeof obj.v !== 'string' ||
      typeof obj.fr !== 'number' || obj.fr <= 0 ||
      typeof obj.ip !== 'number' ||
      typeof obj.op !== 'number' || obj.op <= obj.ip ||
      typeof obj.w !== 'number' || obj.w <= 0 ||
      typeof obj.h !== 'number' || obj.h <= 0 ||
      !Array.isArray(obj.layers)
    ) {
      return { valid: false, format: 'LOTTIE', error: '缺少标准 Lottie 结构字段（v/fr/ip/op/w/h/layers）' };
    }

    const typeNames = { 0: 'precomp', 1: 'solid', 2: 'image', 3: 'null', 4: 'shape', 5: 'text' };
    const layerTypes = { precomp: 0, solid: 0, image: 0, null: 0, shape: 0, text: 0, other: 0 };
    for (const l of obj.layers) {
      const k = l && typeNames[l.ty] ? typeNames[l.ty] : 'other';
      layerTypes[k]++;
    }

    const totalFrames = Math.max(0, obj.op - obj.ip);
    const durationSec = totalFrames / obj.fr;
    const rawStr = typeof textOrObj === 'string' ? textOrObj : '';
    const hasExpressions = rawStr ? rawStr.indexOf('"x":') !== -1 : false;

    return {
      valid: true,
      format: 'LOTTIE',
      version: obj.v,
      name: typeof obj.nm === 'string' ? obj.nm : '',
      width: obj.w,
      height: obj.h,
      fps: obj.fr,
      inPoint: obj.ip,
      outPoint: obj.op,
      totalFrames,
      durationSec: Number(durationSec.toFixed(2)),
      layerCount: obj.layers.length,
      assetCount: Array.isArray(obj.assets) ? obj.assets.length : 0,
      layerTypes,
      hasExpressions,
      byteLength,
      data: obj
    };
  }

  // -------------------- Pure Parser 4: Embedded PNG Scanner & SVGA --------------------

  /**
   * Scan binary payload (e.g. decompressed SVGA protobuf) for valid embedded PNG files
   * by matching PNG magic signature and walking chunks cleanly through IEND.
   */
  function extractEmbeddedPngsFromBytes(bytesOrBuffer) {
    const bytes = toUint8Array(bytesOrBuffer);
    if (!bytes || bytes.byteLength < 24) return [];

    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const results = [];
    const len = bytes.byteLength;
    let i = 0;

    while (i <= len - 24 && results.length < MAX_EXTRACTED_PNGS) {
      if (
        bytes[i] === PNG_SIG[0] &&
        bytes[i + 1] === PNG_SIG[1] &&
        bytes[i + 2] === PNG_SIG[2] &&
        bytes[i + 3] === PNG_SIG[3] &&
        bytes[i + 4] === PNG_SIG[4] &&
        bytes[i + 5] === PNG_SIG[5] &&
        bytes[i + 6] === PNG_SIG[6] &&
        bytes[i + 7] === PNG_SIG[7]
      ) {
        let cursor = i + 8;
        let width = 0;
        let height = 0;
        let foundIend = false;
        let validChunks = true;
        let sawIhdr = false;

        while (cursor + 12 <= len) {
          const chunkLen = dv.getUint32(cursor, false);
          if (chunkLen > 64 * 1024 * 1024) {
            validChunks = false;
            break;
          }
          const c0 = bytes[cursor + 4];
          const c1 = bytes[cursor + 5];
          const c2 = bytes[cursor + 6];
          const c3 = bytes[cursor + 7];
          const isAlpha = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
          if (!isAlpha(c0) || !isAlpha(c1) || !isAlpha(c2) || !isAlpha(c3)) {
            validChunks = false;
            break;
          }
          const chunkType = String.fromCharCode(c0, c1, c2, c3);
          const nextCursor = cursor + 12 + chunkLen;
          if (nextCursor > len) {
            validChunks = false;
            break;
          }
          if (chunkType === 'IHDR') {
            if (chunkLen >= 13) {
              width = dv.getUint32(cursor + 8, false);
              height = dv.getUint32(cursor + 12, false);
              sawIhdr = true;
            } else {
              validChunks = false;
              break;
            }
          }
          cursor = nextCursor;
          if (chunkType === 'IEND') {
            foundIend = true;
            break;
          }
        }

        if (validChunks && sawIhdr && foundIend && cursor > i) {
          const slice = bytes.slice(i, cursor);
          results.push({
            offset: i,
            byteLength: slice.byteLength,
            width,
            height,
            bytes: slice
          });
          i = cursor;
          continue;
        }
        i += 8;
      } else {
        i++;
      }
    }

    return results;
  }

  /**
   * Minimal pure-JS Protobuf wire reader for SVGA 2.0 MovieEntity metadata.
   */
  function readProtoVarint(bytes, pos, end) {
    let val = 0;
    let shift = 0;
    let p = pos;
    while (p < end && shift <= 35) {
      const b = bytes[p++];
      val |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return { value: val >>> 0, nextPos: p };
      shift += 7;
    }
    return null;
  }

  function parseSvgaMetadataFromBytes(decompressedBytes) {
    const bytes = toUint8Array(decompressedBytes);
    if (!bytes || bytes.byteLength === 0) {
      return { valid: false, format: 'SVGA', error: 'SVGA 数据为空', pngs: [] };
    }

    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let version = '';
    let width = 0;
    let height = 0;
    let fps = 0;
    let frames = 0;
    let spriteCount = 0;
    const imageKeys = [];
    const keyedPngs = [];

    try {
      let pos = 0;
      const end = bytes.byteLength;
      let guard = 0;

      while (pos < end && guard++ < 50000) {
        const tag = readProtoVarint(bytes, pos, end);
        if (!tag) break;
        pos = tag.nextPos;
        const fieldNum = tag.value >>> 3;
        const wireType = tag.value & 7;
        if (fieldNum === 0) break;

        if (wireType === 0) {
          const v = readProtoVarint(bytes, pos, end);
          if (!v) break;
          pos = v.nextPos;
        } else if (wireType === 1) {
          pos += 8;
        } else if (wireType === 5) {
          pos += 4;
        } else if (wireType === 2) {
          const lenVar = readProtoVarint(bytes, pos, end);
          if (!lenVar) break;
          pos = lenVar.nextPos;
          const subEnd = pos + lenVar.value;
          if (subEnd > end) break;

          if (fieldNum === 1 && lenVar.value <= 32) {
            version = decodeUtf8(bytes.subarray(pos, subEnd));
          } else if (fieldNum === 2) {
            // MovieParams submessage
            let p = pos;
            while (p < subEnd) {
              const st = readProtoVarint(bytes, p, subEnd);
              if (!st) break;
              p = st.nextPos;
              const sf = st.value >>> 3;
              const sw = st.value & 7;
              if (sw === 5 && p + 4 <= subEnd) {
                const fv = dv.getFloat32(p, true);
                if (sf === 1 && Number.isFinite(fv)) width = Math.round(fv);
                if (sf === 2 && Number.isFinite(fv)) height = Math.round(fv);
                p += 4;
              } else if (sw === 0) {
                const iv = readProtoVarint(bytes, p, subEnd);
                if (!iv) break;
                if (sf === 3) fps = iv.value;
                if (sf === 4) frames = iv.value;
                p = iv.nextPos;
              } else if (sw === 1) {
                p += 8;
              } else if (sw === 2) {
                const sl = readProtoVarint(bytes, p, subEnd);
                if (!sl) break;
                p = sl.nextPos + sl.value;
              } else {
                break;
              }
            }
          } else if (fieldNum === 3) {
            // map<string, bytes> images entry (field 1: key, field 2: value)
            let p = pos;
            let keyName = '';
            let imgOffset = -1;
            let imgLen = 0;
            while (p < subEnd) {
              const st = readProtoVarint(bytes, p, subEnd);
              if (!st) break;
              p = st.nextPos;
              const sf = st.value >>> 3;
              const sw = st.value & 7;
              if (sw === 2) {
                const sl = readProtoVarint(bytes, p, subEnd);
                if (!sl || sl.nextPos + sl.value > subEnd) break;
                if (sf === 1 && sl.value <= 256) {
                  keyName = decodeUtf8(bytes.subarray(sl.nextPos, sl.nextPos + sl.value));
                } else if (sf === 2) {
                  imgOffset = sl.nextPos;
                  imgLen = sl.value;
                }
                p = sl.nextPos + sl.value;
              } else if (sw === 0) {
                const iv = readProtoVarint(bytes, p, subEnd);
                if (!iv) break;
                p = iv.nextPos;
              } else if (sw === 1) {
                p += 8;
              } else if (sw === 5) {
                p += 4;
              } else {
                break;
              }
            }
            if (keyName) imageKeys.push(keyName);
            if (imgOffset >= 0 && imgLen >= 24) {
              keyedPngs.push({ key: keyName, offset: imgOffset, length: imgLen });
            }
          } else if (fieldNum === 4) {
            spriteCount++;
          }

          pos = subEnd;
        } else {
          break;
        }
      }
    } catch {
      // Fall back to pure PNG signature scan
    }

    const pngs = extractEmbeddedPngsFromBytes(bytes);
    // Attach protobuf map keys to matching PNG offsets when available
    if (keyedPngs.length && pngs.length) {
      const keyByOffset = new Map(keyedPngs.map((k) => [k.offset, k.key]));
      for (const p of pngs) {
        if (keyByOffset.has(p.offset)) p.key = keyByOffset.get(p.offset);
      }
    }

    const valid = Boolean(version || width > 0 || frames > 0 || spriteCount > 0 || pngs.length > 0);
    return {
      valid,
      format: 'SVGA',
      version: version || '2.0',
      width,
      height,
      fps,
      frames,
      spriteCount,
      imageKeys,
      pngCount: pngs.length,
      decompressedByteLength: bytes.byteLength,
      pngs
    };
  }

  /**
   * Native browser DecompressionStream('deflate') helper for SVGA binary payloads.
   */
  async function decompressSvgaBytes(rawBytes, maxDecompressedBytes = MAX_SVGA_DECOMPRESSED_BYTES) {
    const bytes = toUint8Array(rawBytes);
    if (!bytes || bytes.byteLength < 2) return bytes;

    // Check if zlib header (0x78 0x01/0x5e/0x9c/0xda)
    const isZlib = bytes[0] === 0x78 && (bytes[1] === 0x9c || bytes[1] === 0xda || bytes[1] === 0x01 || bytes[1] === 0x5e);
    if (!isZlib) {
      // Already uncompressed protobuf or other format
      return bytes;
    }

    if (typeof DecompressionStream !== 'function') {
      throw new Error('当前环境不支持原生 DecompressionStream');
    }

    const limitBytes = Number(maxDecompressedBytes) > 0 ? Number(maxDecompressedBytes) : MAX_SVGA_DECOMPRESSED_BYTES;

    async function inflateWith(algo, input) {
      const ds = new DecompressionStream(algo);
      const writer = ds.writable.getWriter();
      const writePromise = writer.write(input).then(() => writer.close()).catch(() => {});
      const reader = ds.readable.getReader();
      const chunks = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            total += value.byteLength;
            if (total > limitBytes) {
              try {
                await reader.cancel();
              } catch {}
              try {
                await writer.abort();
              } catch {}
              throw new Error(`SVGA 解压后体积超出安全上限（${formatBytes(limitBytes)}），已中止解压`);
            }
            chunks.push(value);
          }
        }
      } finally {
        await writePromise;
      }
      const merged = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) {
        merged.set(c, off);
        off += c.byteLength;
      }
      return merged;
    }

    try {
      return await inflateWith('deflate', bytes);
    } catch {
      // Fallback: strip 2-byte zlib header + 4-byte adler32 trailer and try deflate-raw
      if (bytes.byteLength > 6) {
        return await inflateWith('deflate-raw', bytes.subarray(2, bytes.byteLength - 4));
      }
      throw new Error('SVGA zlib 解压失败');
    }
  }

  // -------------------- Pure Parser 5: PAG & ZIP (USDZ / .lottie) --------------------

  function parsePagSummary(bytesOrBuffer) {
    const bytes = toUint8Array(bytesOrBuffer);
    if (!bytes || bytes.byteLength < 4) {
      return { valid: false, format: 'PAG', error: 'PAG 数据长度不足' };
    }
    const isPag = bytes[0] === 0x50 && bytes[1] === 0x41 && bytes[2] === 0x47;
    const version = isPag ? bytes[3] : 0;
    return {
      valid: isPag,
      format: 'PAG',
      magic: isPag ? 'PAG' : 'UNKNOWN',
      version,
      byteLength: bytes.byteLength,
      error: isPag ? '' : '未检测到标准 PAG 文件头'
    };
  }

  function parseZipAssetSummary(bytesOrBuffer, formatHint) {
    const bytes = toUint8Array(bytesOrBuffer);
    if (!bytes || bytes.byteLength < 30) {
      return { valid: false, format: formatHint || 'ZIP', entries: [], byteLength: bytes ? bytes.byteLength : 0 };
    }
    if (!(bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04)) {
      return { valid: false, format: formatHint || 'ZIP', entries: [], byteLength: bytes.byteLength };
    }
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const entries = [];
    let storedLottieText = '';
    let pos = 0;

    while (pos + 30 <= bytes.byteLength && entries.length < 64) {
      if (dv.getUint32(pos, true) !== 0x04034b50) break;
      const flags = dv.getUint16(pos + 6, true);
      const method = dv.getUint16(pos + 8, true);
      const compSize = dv.getUint32(pos + 18, true);
      const nameLen = dv.getUint16(pos + 26, true);
      const extraLen = dv.getUint16(pos + 28, true);
      const nameStart = pos + 30;
      const dataStart = nameStart + nameLen + extraLen;
      if (dataStart > bytes.byteLength) break;
      const name = decodeUtf8(bytes.subarray(nameStart, nameStart + nameLen));
      entries.push({ name, method, compSize });

      // If data descriptor flag (bit 3) is set and compSize === 0, stop local scan safely
      if ((flags & 0x08) && compSize === 0) break;
      const nextPos = dataStart + compSize;
      if (nextPos > bytes.byteLength) break;

      if (!storedLottieText && method === 0 && /\.json$/i.test(name) && !/manifest\.json$/i.test(name) && compSize > 20 && compSize < 5 * 1024 * 1024) {
        const candidate = decodeUtf8(bytes.subarray(dataStart, nextPos));
        if (parseLottieSummary(candidate).valid) {
          storedLottieText = candidate;
        }
      }

      pos = nextPos;
    }

    return {
      valid: true,
      format: formatHint || (entries.some((e) => /\.usd[ac]?$/i.test(e.name)) ? 'USDZ' : 'LOTTIE'),
      magic: 'PK',
      entryCount: entries.length,
      entries,
      storedLottieText,
      byteLength: bytes.byteLength
    };
  }

  // -------------------- Scoped Apple Pro Styles --------------------

  function injectPreviewerStyles() {
    if (typeof document === 'undefined' || !document.head) return;
    if (document.getElementById(STYLE_ID)) return;

    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .lap-root {
        width: 100%;
        height: 248px;
        position: relative;
        display: flex;
        flex-direction: column;
        overflow: hidden;
        border-radius: 11px;
        user-select: none;
        font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
        color: var(--text-primary, #f5f5f7);
      }
      .lap-canvas-wrap {
        position: relative;
        flex: 1;
        min-height: 0;
        width: 100%;
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
      }
      .lap-canvas {
        width: 100%;
        height: 100%;
        display: block;
      }
      .lap-canvas.draggable {
        cursor: grab;
        touch-action: none;
      }
      .lap-canvas.draggable:active {
        cursor: grabbing;
      }
      .lap-hud-top {
        position: absolute;
        top: 8px;
        left: 8px;
        right: 8px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        pointer-events: none;
        z-index: 3;
      }
      .lap-pill {
        pointer-events: auto;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 3px 8px;
        border-radius: 999px;
        font-size: 10.5px;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        background: rgba(14, 14, 22, 0.72);
        color: #f5f5f7;
        border: 1px solid rgba(255, 255, 255, 0.14);
        backdrop-filter: blur(12px) saturate(160%);
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      html[data-theme="light"] .lap-pill {
        background: rgba(255, 255, 255, 0.86);
        color: #111114;
        border-color: rgba(15, 15, 25, 0.12);
        box-shadow: 0 2px 8px rgba(15, 15, 35, 0.08);
      }
      .lap-tag-accent {
        font-family: var(--font-mono, monospace);
        font-size: 10px;
        font-weight: 700;
        color: #409cff;
      }
      html[data-theme="light"] .lap-tag-accent {
        color: #0071e3;
      }
      .lap-controls {
        display: flex;
        align-items: center;
        gap: 7px;
        padding: 7px 10px;
        background: rgba(16, 16, 24, 0.8);
        border-top: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.1));
        backdrop-filter: blur(16px);
        z-index: 4;
      }
      html[data-theme="light"] .lap-controls {
        background: rgba(250, 250, 254, 0.9);
      }
      .lap-btn {
        appearance: none;
        border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.16));
        background: var(--bg-well, rgba(255, 255, 255, 0.08));
        color: var(--text-primary, #f5f5f7);
        font-size: 11px;
        font-weight: 600;
        padding: 3px 8px;
        border-radius: 7px;
        cursor: pointer;
        white-space: nowrap;
        transition: background 0.14s ease, border-color 0.14s ease, transform 0.12s ease;
      }
      .lap-btn:hover {
        background: var(--bg-well-hover, rgba(255, 255, 255, 0.14));
        border-color: var(--border-strong, rgba(255, 255, 255, 0.25));
      }
      .lap-btn:active {
        transform: scale(0.95);
      }
      .lap-btn.active {
        background: var(--accent-blue, #0a84ff);
        border-color: transparent;
        color: #ffffff;
      }
      .lap-scrubber {
        flex: 1;
        min-width: 60px;
        accent-color: var(--accent-blue, #0a84ff);
        cursor: pointer;
        height: 4px;
      }
      .lap-time {
        font-family: var(--font-mono, monospace);
        font-size: 10.5px;
        font-variant-numeric: tabular-nums;
        color: var(--text-secondary, rgba(245, 245, 247, 0.72));
        min-width: 58px;
        text-align: right;
      }
      .lap-hint-corner {
        position: absolute;
        right: 8px;
        bottom: 8px;
        font-size: 10px;
        padding: 2px 7px;
        border-radius: 999px;
        background: rgba(14, 14, 22, 0.62);
        color: rgba(245, 245, 247, 0.78);
        pointer-events: none;
      }
      html[data-theme="light"] .lap-hint-corner {
        background: rgba(255, 255, 255, 0.8);
        color: rgba(17, 17, 20, 0.65);
      }
      .lap-svga-stage {
        flex: 1;
        min-height: 0;
        position: relative;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 28px 12px 8px;
      }
      .lap-svga-img {
        max-width: 100%;
        max-height: 100%;
        object-fit: contain;
        border-radius: 6px;
        filter: drop-shadow(0 6px 16px rgba(0, 0, 0, 0.28));
      }
      .lap-svga-strip {
        display: flex;
        align-items: center;
        gap: 5px;
        padding: 5px 8px;
        overflow-x: auto;
        background: rgba(14, 14, 22, 0.52);
        border-top: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.1));
      }
      html[data-theme="light"] .lap-svga-strip {
        background: rgba(245, 245, 250, 0.86);
      }
      .lap-svga-thumb {
        width: 34px;
        height: 34px;
        flex-shrink: 0;
        border-radius: 6px;
        border: 1.5px solid transparent;
        background: var(--bg-well, rgba(255, 255, 255, 0.08));
        padding: 2px;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .lap-svga-thumb.active {
        border-color: var(--accent-blue, #0a84ff);
        background: var(--accent-blue-soft, rgba(10, 132, 255, 0.18));
      }
      .lap-svga-thumb img {
        max-width: 100%;
        max-height: 100%;
        object-fit: contain;
      }
      .lap-card {
        width: 100%;
        height: 100%;
        padding: 16px 18px;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 10px;
        text-align: center;
        background: radial-gradient(circle at 50% 0%, rgba(10, 132, 255, 0.14), transparent 62%);
      }
      .lap-card-emblem {
        width: 48px;
        height: 48px;
        border-radius: 14px;
        background: linear-gradient(135deg, rgba(10, 132, 255, 0.24), rgba(94, 92, 230, 0.28));
        border: 1px solid var(--border-strong, rgba(255, 255, 255, 0.2));
        display: flex;
        align-items: center;
        justify-content: center;
        font-family: var(--font-mono, monospace);
        font-weight: 800;
        font-size: 13px;
        letter-spacing: 0.02em;
        color: var(--text-primary, #f5f5f7);
        box-shadow: 0 8px 20px rgba(10, 132, 255, 0.2);
      }
      .lap-card-title {
        font-size: 13.5px;
        font-weight: 700;
        color: var(--text-primary, #f5f5f7);
      }
      .lap-card-sub {
        font-size: 11px;
        color: var(--text-secondary, rgba(245, 245, 247, 0.68));
        max-width: 340px;
      }
      .lap-chip-row {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 6px;
      }
      .lap-meta-chip {
        font-family: var(--font-mono, monospace);
        font-size: 10.5px;
        padding: 3px 8px;
        border-radius: 7px;
        background: var(--bg-well, rgba(255, 255, 255, 0.07));
        border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.12));
        color: var(--text-secondary, rgba(245, 245, 247, 0.78));
      }
    `;
    document.head.appendChild(style);
  }

  // -------------------- Interactive Renderer A: Lottie Real-Time Player --------------------

  function solveCubicBezier(x, x1, y1, x2, y2) {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    const cx = 3 * x1;
    const bx = 3 * (x2 - x1) - cx;
    const ax = 1 - cx - bx;
    const cy = 3 * y1;
    const by = 3 * (y2 - y1) - cy;
    const ay = 1 - cy - by;

    let t = x;
    for (let i = 0; i < 6; i++) {
      const xt = ((ax * t + bx) * t + cx) * t - x;
      if (Math.abs(xt) < 1e-4) break;
      const dxt = (3 * ax * t + 2 * bx) * t + cx;
      if (Math.abs(dxt) < 1e-6) break;
      t = Math.min(1, Math.max(0, t - xt / dxt));
    }
    return ((ay * t + by) * t + cy) * t;
  }

  function lerpValues(a, b, t) {
    if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * t;
    if (Array.isArray(a) && Array.isArray(b)) {
      const len = Math.min(a.length, b.length);
      const out = new Array(len);
      for (let i = 0; i < len; i++) out[i] = a[i] + (b[i] - a[i]) * t;
      return out;
    }
    return a;
  }

  function evalLottieProp(prop, frame, fallback) {
    if (prop === undefined || prop === null) return fallback;
    if (typeof prop === 'number' || Array.isArray(prop)) return prop;
    if (prop.s === true && prop.x && prop.y) {
      return [
        evalLottieProp(prop.x, frame, 0),
        evalLottieProp(prop.y, frame, 0),
        prop.z ? evalLottieProp(prop.z, frame, 0) : 0
      ];
    }
    const k = prop.k;
    if (k === undefined || k === null) return fallback;

    const isKeyframed =
      prop.a === 1 ||
      (Array.isArray(k) && k.length > 0 && typeof k[0] === 'object' && k[0] !== null && k[0].t !== undefined);

    if (!isKeyframed) {
      return k;
    }

    if (!Array.isArray(k) || !k.length) return fallback;
    if (frame <= k[0].t) return k[0].s !== undefined ? k[0].s : fallback;

    for (let i = 0; i < k.length - 1; i++) {
      const kf = k[i];
      const next = k[i + 1];
      if (frame >= kf.t && frame < next.t) {
        const startVal = kf.s !== undefined ? kf.s : fallback;
        if (kf.h === 1) return startVal;
        const endVal = kf.e !== undefined ? kf.e : (next.s !== undefined ? next.s : startVal);
        const span = next.t - kf.t;
        if (span <= 0) return startVal;
        let progress = (frame - kf.t) / span;
        if (kf.o && kf.i) {
          const ox = Array.isArray(kf.o.x) ? kf.o.x[0] : kf.o.x;
          const oy = Array.isArray(kf.o.y) ? kf.o.y[0] : kf.o.y;
          const ix = Array.isArray(kf.i.x) ? kf.i.x[0] : kf.i.x;
          const iy = Array.isArray(kf.i.y) ? kf.i.y[0] : kf.i.y;
          if ([ox, oy, ix, iy].every((v) => typeof v === 'number' && Number.isFinite(v))) {
            progress = solveCubicBezier(progress, ox, oy, ix, iy);
          }
        }
        return lerpValues(startVal, endVal, progress);
      }
    }

    const last = k[k.length - 1];
    if (last.s !== undefined) return last.s;
    const prev = k.length >= 2 ? k[k.length - 2] : null;
    if (prev && prev.e !== undefined) return prev.e;
    if (prev && prev.s !== undefined) return prev.s;
    return fallback;
  }

  function evalLottieShapePath(ks, frame) {
    if (!ks || !ks.k) return null;
    const k = ks.k;
    if (!Array.isArray(k)) return k;
    if (!k.length) return null;
    if (frame <= k[0].t) return (k[0].s && k[0].s[0]) || null;
    for (let i = 0; i < k.length - 1; i++) {
      const kf = k[i];
      const next = k[i + 1];
      if (frame >= kf.t && frame < next.t) {
        const s0 = kf.s && kf.s[0];
        if (!s0) return null;
        if (kf.h === 1) return s0;
        const e0 = (kf.e && kf.e[0]) || (next.s && next.s[0]);
        if (!e0 || !s0.v || !e0.v || s0.v.length !== e0.v.length) return s0;
        const span = next.t - kf.t;
        let t = span > 0 ? (frame - kf.t) / span : 0;
        if (kf.o && kf.i && typeof kf.o.x === 'number' && typeof kf.i.x === 'number') {
          t = solveCubicBezier(t, kf.o.x, kf.o.y, kf.i.x, kf.i.y);
        }
        const v = [], iv = [], ov = [];
        for (let j = 0; j < s0.v.length; j++) {
          v.push(lerpValues(s0.v[j], e0.v[j], t));
          iv.push(lerpValues(s0.i[j], e0.i[j], t));
          ov.push(lerpValues(s0.o[j], e0.o[j], t));
        }
        return { c: Boolean(s0.c), v, i: iv, o: ov };
      }
    }
    const last = k[k.length - 1];
    if (last.s && last.s[0]) return last.s[0];
    const prev = k[k.length - 2];
    return (prev && ((prev.e && prev.e[0]) || (prev.s && prev.s[0]))) || null;
  }

  function lottieColorToCss(colorArr, alpha) {
    if (!Array.isArray(colorArr) || colorArr.length < 3) return `rgba(255,255,255,${alpha})`;
    const scale = colorArr[0] <= 1 && colorArr[1] <= 1 && colorArr[2] <= 1 ? 255 : 1;
    const r = Math.round(Math.min(255, Math.max(0, colorArr[0] * scale)));
    const g = Math.round(Math.min(255, Math.max(0, colorArr[1] * scale)));
    const b = Math.round(Math.min(255, Math.max(0, colorArr[2] * scale)));
    const a = colorArr.length >= 4 && colorArr[3] <= 1 ? colorArr[3] * alpha : alpha;
    return `rgba(${r},${g},${b},${Math.min(1, Math.max(0, a))})`;
  }

  function applyLottieTransform(ctx, ks, frame) {
    if (!ks) return 1;
    const p = evalLottieProp(ks.p, frame, [0, 0]);
    const a = evalLottieProp(ks.a, frame, [0, 0]);
    const s = evalLottieProp(ks.s, frame, [100, 100]);
    const r = evalLottieProp(ks.r !== undefined ? ks.r : ks.rz, frame, 0);
    const o = evalLottieProp(ks.o, frame, 100);

    const px = Array.isArray(p) ? (p[0] || 0) : 0;
    const py = Array.isArray(p) ? (p[1] || 0) : 0;
    const ax = Array.isArray(a) ? (a[0] || 0) : 0;
    const ay = Array.isArray(a) ? (a[1] || 0) : 0;
    const sx = (Array.isArray(s) ? (s[0] !== undefined ? s[0] : 100) : 100) / 100;
    const sy = (Array.isArray(s) ? (s[1] !== undefined ? s[1] : 100) : 100) / 100;
    const rot = (typeof r === 'number' ? r : (Array.isArray(r) ? r[0] : 0)) * Math.PI / 180;
    const opVal = (typeof o === 'number' ? o : (Array.isArray(o) ? o[0] : 100)) / 100;

    ctx.translate(px, py);
    if (rot) ctx.rotate(rot);
    if (sx !== 1 || sy !== 1) ctx.scale(sx, sy);
    if (ax || ay) ctx.translate(-ax, -ay);

    return Math.min(1, Math.max(0, opVal));
  }

  function traceLottieBezier(ctx, shape) {
    if (!shape || !Array.isArray(shape.v) || shape.v.length === 0) return;
    const { v, i: inT, o: outT, c } = shape;
    ctx.moveTo(v[0][0], v[0][1]);
    for (let idx = 1; idx < v.length; idx++) {
      const p0 = v[idx - 1];
      const p1 = v[idx];
      const o0 = outT[idx - 1] || [0, 0];
      const i1 = inT[idx] || [0, 0];
      ctx.bezierCurveTo(p0[0] + o0[0], p0[1] + o0[1], p1[0] + i1[0], p1[1] + i1[1], p1[0], p1[1]);
    }
    if (c && v.length > 1) {
      const p0 = v[v.length - 1];
      const p1 = v[0];
      const o0 = outT[v.length - 1] || [0, 0];
      const i1 = inT[0] || [0, 0];
      ctx.bezierCurveTo(p0[0] + o0[0], p0[1] + o0[1], p1[0] + i1[0], p1[1] + i1[1], p1[0], p1[1]);
      ctx.closePath();
    }
  }

  function traceLottieRect(ctx, item, frame) {
    const pos = evalLottieProp(item.p, frame, [0, 0]);
    const size = evalLottieProp(item.s, frame, [0, 0]);
    const radRaw = evalLottieProp(item.r, frame, 0);
    const w = Math.abs(size[0] || 0);
    const h = Math.abs(size[1] || 0);
    if (w <= 0 || h <= 0) return;
    const x = (pos[0] || 0) - w / 2;
    const y = (pos[1] || 0) - h / 2;
    const r = Math.min(Math.max(0, Number(radRaw) || 0), w / 2, h / 2);
    if (r <= 0.01) {
      ctx.rect(x, y, w, h);
    } else {
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h - r);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      ctx.lineTo(x + r, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.closePath();
    }
  }

  function traceLottieEllipse(ctx, item, frame) {
    const pos = evalLottieProp(item.p, frame, [0, 0]);
    const size = evalLottieProp(item.s, frame, [0, 0]);
    const rx = Math.abs((size[0] || 0) / 2);
    const ry = Math.abs((size[1] || 0) / 2);
    if (rx <= 0 || ry <= 0) return;
    ctx.moveTo((pos[0] || 0) + rx, pos[1] || 0);
    ctx.ellipse(pos[0] || 0, pos[1] || 0, rx, ry, 0, 0, Math.PI * 2);
  }

  function traceLottiePolystar(ctx, item, frame) {
    const pos = evalLottieProp(item.p, frame, [0, 0]);
    const pts = Math.max(3, Math.round(Number(evalLottieProp(item.pt, frame, 5)) || 5));
    const or = Math.abs(Number(evalLottieProp(item.or, frame, 50)) || 50);
    const ir = Math.abs(Number(evalLottieProp(item.ir, frame, or * 0.5)) || or * 0.5);
    const rot = (Number(evalLottieProp(item.r, frame, 0)) || 0) * Math.PI / 180 - Math.PI / 2;
    const isStar = item.sy !== 2;
    const total = isStar ? pts * 2 : pts;
    const cx = pos[0] || 0;
    const cy = pos[1] || 0;
    for (let i = 0; i < total; i++) {
      const ang = rot + (i * Math.PI * 2) / total;
      const rad = isStar && i % 2 === 1 ? ir : or;
      const px = cx + Math.cos(ang) * rad;
      const py = cy + Math.sin(ang) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  }

  function buildLottieGradient(ctx, item, frame, alpha) {
    const s = evalLottieProp(item.s, frame, [0, 0]);
    const e = evalLottieProp(item.e, frame, [100, 0]);
    let grad;
    if (item.t === 2) {
      const r = Math.hypot((e[0] || 0) - (s[0] || 0), (e[1] || 0) - (s[1] || 0));
      grad = ctx.createRadialGradient(s[0] || 0, s[1] || 0, 0, s[0] || 0, s[1] || 0, Math.max(0.001, r));
    } else {
      grad = ctx.createLinearGradient(s[0] || 0, s[1] || 0, e[0] || 0, e[1] || 0);
    }
    const gData = item.g && item.g.k ? evalLottieProp(item.g.k, frame, []) : [];
    const pCount = (item.g && item.g.p) || Math.floor(gData.length / 4);
    if (Array.isArray(gData) && pCount > 0) {
      for (let i = 0; i < pCount; i++) {
        const base = i * 4;
        if (base + 3 >= gData.length) break;
        const stop = Math.min(1, Math.max(0, gData[base]));
        grad.addColorStop(stop, lottieColorToCss([gData[base + 1], gData[base + 2], gData[base + 3]], alpha));
      }
    }
    return grad;
  }

  function renderLottieShapeItems(ctx, items, frame) {
    if (!Array.isArray(items) || !items.length) return;
    const tr = items.find((it) => it && it.ty === 'tr');
    ctx.save();
    let groupAlpha = 1;
    if (tr) {
      groupAlpha = applyLottieTransform(ctx, tr, frame);
      ctx.globalAlpha *= groupAlpha;
    }

    const shapes = [];
    const paints = [];
    for (const it of items) {
      if (!it || it.hd) continue;
      if (it.ty === 'gr') {
        renderLottieShapeItems(ctx, it.it, frame);
      } else if (it.ty === 'sh' || it.ty === 'rc' || it.ty === 'el' || it.ty === 'sr') {
        shapes.push(it);
      } else if (it.ty === 'fl' || it.ty === 'st' || it.ty === 'gf' || it.ty === 'gs') {
        paints.push(it);
      }
    }

    if (shapes.length && paints.length) {
      ctx.beginPath();
      for (const sh of shapes) {
        if (sh.ty === 'rc') traceLottieRect(ctx, sh, frame);
        else if (sh.ty === 'el') traceLottieEllipse(ctx, sh, frame);
        else if (sh.ty === 'sr') traceLottiePolystar(ctx, sh, frame);
        else if (sh.ty === 'sh') traceLottieBezier(ctx, evalLottieShapePath(sh.ks, frame));
      }

      // Draw paints in reverse order (Lottie stack paints bottom-up)
      for (let i = paints.length - 1; i >= 0; i--) {
        const pt = paints[i];
        const op = (Number(evalLottieProp(pt.o, frame, 100)) || 100) / 100;
        if (op <= 0.001) continue;

        if (pt.ty === 'fl') {
          const col = evalLottieProp(pt.c, frame, [1, 1, 1]);
          ctx.fillStyle = lottieColorToCss(col, op);
          ctx.fill(pt.r === 2 ? 'evenodd' : 'nonzero');
        } else if (pt.ty === 'gf') {
          ctx.fillStyle = buildLottieGradient(ctx, pt, frame, op);
          ctx.fill(pt.r === 2 ? 'evenodd' : 'nonzero');
        } else if (pt.ty === 'st' || pt.ty === 'gs') {
          const width = Number(evalLottieProp(pt.w, frame, 1)) || 1;
          if (width <= 0) continue;
          ctx.lineWidth = width;
          ctx.lineCap = pt.lc === 2 ? 'round' : pt.lc === 3 ? 'square' : 'butt';
          ctx.lineJoin = pt.lj === 2 ? 'round' : pt.lj === 3 ? 'bevel' : 'miter';
          if (pt.ty === 'st') {
            const col = evalLottieProp(pt.c, frame, [1, 1, 1]);
            ctx.strokeStyle = lottieColorToCss(col, op);
          } else {
            ctx.strokeStyle = buildLottieGradient(ctx, pt, frame, op);
          }
          ctx.stroke();
        }
      }
    }

    ctx.restore();
  }

  function mountLottiePlayer(stageEl, item, summary, options) {
    injectPreviewerStyles();
    const data = summary.data;
    const compW = summary.width || 512;
    const compH = summary.height || 512;
    const fps = summary.fps || 30;
    const ip = summary.inPoint || 0;
    const op = summary.outPoint || 60;
    const span = Math.max(1, op - ip);

    // Preload any embedded data: image assets
    const assetMap = new Map();
    const loadedImgs = new Map();
    if (Array.isArray(data.assets)) {
      for (const a of data.assets) {
        if (!a || !a.id) continue;
        assetMap.set(a.id, a);
        if (typeof a.p === 'string' && a.p.startsWith('data:image/')) {
          const img = new Image();
          img.src = a.p;
          loadedImgs.set(a.id, img);
        }
      }
    }

    const rootEl = el('div', 'lap-root');
    const wrap = el('div', 'lap-canvas-wrap');
    const canvas = el('canvas', 'lap-canvas');
    wrap.appendChild(canvas);

    const hudTop = el('div', 'lap-hud-top');
    const hudPill = el('div', 'lap-pill');
    const tag = el('span', 'lap-tag-accent', 'LOTTIE');
    hudPill.appendChild(tag);
    hudPill.appendChild(
      document.createTextNode(
        ` · ${compW}×${compH} · ${Math.round(fps)} FPS · ${summary.layerCount} 图层`
      )
    );
    hudTop.appendChild(hudPill);
    wrap.appendChild(hudTop);

    const controls = el('div', 'lap-controls');
    const btnPlay = el('button', 'lap-btn active', '暂停');
    btnPlay.type = 'button';

    const scrubber = document.createElement('input');
    scrubber.type = 'range';
    scrubber.className = 'lap-scrubber';
    scrubber.min = '0';
    scrubber.max = String(Math.max(1, Math.round(span)));
    scrubber.step = '0.25';
    scrubber.value = '0';

    const timeReadout = el('span', 'lap-time', `0 / ${Math.round(span)}`);
    const btnSpeed = el('button', 'lap-btn', '1×');
    btnSpeed.type = 'button';

    controls.append(btnPlay, scrubber, timeReadout, btnSpeed);
    rootEl.append(wrap, controls);
    stageEl.innerHTML = '';
    stageEl.appendChild(rootEl);

    const ctx = canvas.getContext('2d');
    let playing = true;
    let speed = 1;
    let currentOffset = 0;
    let lastTs = 0;
    let rafId = 0;
    let destroyed = false;

    function buildLayerLookup(layers) {
      const map = new Map();
      for (const l of layers) {
        if (l && l.ind !== undefined) map.set(l.ind, l);
      }
      return map;
    }

    function applyParentChain(layer, layerMap, frame, depth) {
      if (!layer || layer.parent === undefined || depth > 24) return;
      const pLayer = layerMap.get(layer.parent);
      if (!pLayer) return;
      applyParentChain(pLayer, layerMap, frame, depth + 1);
      applyLottieTransform(ctx, pLayer.ks, frame);
    }

    function renderLayers(layers, frame, depth) {
      if (!Array.isArray(layers) || depth > 8) return;
      const layerMap = buildLayerLookup(layers);
      for (let i = layers.length - 1; i >= 0; i--) {
        const layer = layers[i];
        if (!layer || layer.hd) continue;
        const lIp = layer.ip !== undefined ? layer.ip : ip;
        const lOp = layer.op !== undefined ? layer.op : op;
        if (frame < lIp || frame >= lOp) continue;

        ctx.save();
        applyParentChain(layer, layerMap, frame, 0);
        const layerAlpha = applyLottieTransform(ctx, layer.ks, frame);
        ctx.globalAlpha *= layerAlpha;

        if (ctx.globalAlpha > 0.001) {
          if (layer.ty === 4) {
            renderLottieShapeItems(ctx, layer.shapes, frame);
          } else if (layer.ty === 1) {
            ctx.fillStyle = layer.sc || '#ffffff';
            ctx.fillRect(0, 0, layer.sw || compW, layer.sh || compH);
          } else if (layer.ty === 5) {
            const docK = layer.t && layer.t.d && layer.t.d.k;
            const doc = Array.isArray(docK) && docK[0] ? docK[0].s : docK;
            if (doc && doc.t) {
              const fontSize = Number(doc.s) || 24;
              const fontFamily = doc.f || 'sans-serif';
              ctx.font = `${fontSize}px "${String(fontFamily).replace(/"/g, '')}", sans-serif`;
              ctx.fillStyle = Array.isArray(doc.fc) ? lottieColorToCss(doc.fc, 1) : '#ffffff';
              ctx.textAlign = doc.j === 2 ? 'center' : doc.j === 1 ? 'right' : 'left';
              const lines = String(doc.t).split(/\r?\n|\r/);
              const lh = Number(doc.lh) || fontSize * 1.2;
              for (let li = 0; li < lines.length; li++) {
                ctx.fillText(lines[li], 0, li * lh);
              }
            }
          } else if (layer.ty === 2 && layer.refId) {
            const img = loadedImgs.get(layer.refId);
            if (img && img.complete && img.naturalWidth > 0) {
              ctx.drawImage(img, 0, 0);
            }
          } else if (layer.ty === 0 && layer.refId) {
            const comp = assetMap.get(layer.refId);
            if (comp && Array.isArray(comp.layers)) {
              const st = Number(layer.st) || 0;
              const sr = Number(layer.sr) || 1;
              renderLayers(comp.layers, (frame - st) / sr, depth + 1);
            }
          }
        }
        ctx.restore();
      }
    }

    function drawFrame(frame) {
      const rect = wrap.getBoundingClientRect();
      const cw = Math.max(180, Math.round(rect.width || 420));
      const ch = Math.max(120, Math.round(rect.height || 200));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
        canvas.width = Math.round(cw * dpr);
        canvas.height = Math.round(ch * dpr);
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cw, ch);

      const pad = 16;
      const scale = Math.min((cw - pad * 2) / compW, (ch - pad * 2) / compH);
      const drawW = compW * scale;
      const drawH = compH * scale;
      const ox = (cw - drawW) * 0.5;
      const oy = (ch - drawH) * 0.5;

      ctx.save();
      ctx.beginPath();
      ctx.rect(ox, oy, drawW, drawH);
      ctx.clip();
      ctx.translate(ox, oy);
      ctx.scale(scale, scale);
      renderLayers(data.layers, frame, 0);
      ctx.restore();
    }

    function tick(ts) {
      if (destroyed || !canvas.isConnected) {
        destroy();
        return;
      }
      if (!lastTs) lastTs = ts;
      const dt = Math.min(0.1, (ts - lastTs) / 1000);
      lastTs = ts;

      if (playing) {
        currentOffset = (currentOffset + dt * fps * speed) % span;
        scrubber.value = String(currentOffset.toFixed(2));
      }
      const frame = ip + currentOffset;
      timeReadout.textContent = `${Math.floor(currentOffset)} / ${Math.round(span)}`;
      drawFrame(frame);

      rafId = requestAnimationFrame(tick);
    }

    const onTogglePlay = () => {
      playing = !playing;
      btnPlay.textContent = playing ? '暂停' : '播放';
      btnPlay.classList.toggle('active', playing);
      lastTs = 0;
    };

    const onScrub = () => {
      playing = false;
      btnPlay.textContent = '播放';
      btnPlay.classList.remove('active');
      currentOffset = Math.min(span, Math.max(0, parseFloat(scrubber.value) || 0));
      timeReadout.textContent = `${Math.floor(currentOffset)} / ${Math.round(span)}`;
      drawFrame(ip + currentOffset);
    };

    const speeds = [1, 2, 0.5];
    let speedIdx = 0;
    const onSpeed = () => {
      speedIdx = (speedIdx + 1) % speeds.length;
      speed = speeds[speedIdx];
      btnSpeed.textContent = `${speed}×`;
    };

    btnPlay.addEventListener('click', onTogglePlay);
    scrubber.addEventListener('input', onScrub);
    btnSpeed.addEventListener('click', onSpeed);

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      if (rafId) cancelAnimationFrame(rafId);
      btnPlay.removeEventListener('click', onTogglePlay);
      scrubber.removeEventListener('input', onScrub);
      btnSpeed.removeEventListener('click', onSpeed);
    }

    rafId = requestAnimationFrame(tick);
    return { destroy, type: 'lottie', summary, ready: Promise.resolve(summary) };
  }

  // -------------------- Interactive Renderer B: 3D Orbit Viewer --------------------

  function buildBoundingBoxGeometry(bounds) {
    const [minX, minY, minZ] = bounds.min;
    const [maxX, maxY, maxZ] = bounds.max;
    const positions = new Float32Array([
      minX, minY, minZ,  maxX, minY, minZ,  maxX, maxY, minZ,  minX, maxY, minZ,
      minX, minY, maxZ,  maxX, minY, maxZ,  maxX, maxY, maxZ,  minX, maxY, maxZ
    ]);
    const indices = new Uint32Array([
      0, 2, 1,  0, 3, 2,  4, 5, 6,  4, 6, 7,
      0, 1, 5,  0, 5, 4,  2, 3, 7,  2, 7, 6,
      0, 4, 7,  0, 7, 3,  1, 2, 6,  1, 6, 5
    ]);
    return { positions, indices };
  }

  function mount3dViewer(stageEl, item, summary) {
    injectPreviewerStyles();

    const isPlaceholderBox = !summary.hasGeometry;
    const geom = summary.hasGeometry ? summary.geometry : buildBoundingBoxGeometry(summary.bounds);
    const bounds = summary.bounds;

    // Normalize & center geometry for fast projection
    const rawPos = geom.positions;
    const rawIdx = geom.indices;
    const totalTris = Math.floor(rawIdx.length / 3);
    const step = totalTris > MAX_RENDER_TRIANGLES ? Math.ceil(totalTris / MAX_RENDER_TRIANGLES) : 1;
    const drawTris = Math.ceil(totalTris / step);
    const sampledIdx = new Uint32Array(drawTris * 3);
    let w = 0;
    for (let t = 0; t < totalTris; t += step) {
      sampledIdx[w++] = rawIdx[t * 3];
      sampledIdx[w++] = rawIdx[t * 3 + 1];
      sampledIdx[w++] = rawIdx[t * 3 + 2];
    }

    const vertCount = Math.floor(rawPos.length / 3);
    const normPos = new Float32Array(vertCount * 3);
    const invRadius = 1 / Math.max(0.0001, bounds.radius);
    const cx = bounds.center[0];
    const cy = bounds.center[1];
    const cz = bounds.center[2];
    for (let i = 0; i < vertCount; i++) {
      normPos[i * 3] = (rawPos[i * 3] - cx) * invRadius;
      normPos[i * 3 + 1] = (rawPos[i * 3 + 1] - cy) * invRadius;
      normPos[i * 3 + 2] = (rawPos[i * 3 + 2] - cz) * invRadius;
    }

    const rootEl = el('div', 'lap-root');
    const wrap = el('div', 'lap-canvas-wrap');
    const canvas = el('canvas', 'lap-canvas draggable');
    wrap.appendChild(canvas);

    const hudTop = el('div', 'lap-hud-top');
    const hudPill = el('div', 'lap-pill');
    hudPill.appendChild(el('span', 'lap-tag-accent', `${summary.format}${summary.version ? ` ${summary.version}` : ''}`));
    const statParts = [];
    if (summary.vertexCount) statParts.push(`${formatCompactCount(summary.vertexCount)} 顶点`);
    if (summary.triangleCount) statParts.push(`${formatCompactCount(summary.triangleCount)} 面`);
    if (summary.meshCount) statParts.push(`${summary.meshCount} 网格`);
    if (summary.textureCount) statParts.push(`${summary.textureCount} 贴图`);
    if (isPlaceholderBox) statParts.push('外链 .bin 包围盒');
    hudPill.appendChild(document.createTextNode(statParts.length ? ` · ${statParts.join(' · ')}` : ' · 3D 模型'));
    hudTop.appendChild(hudPill);
    wrap.appendChild(hudTop);

    const hint = el('div', 'lap-hint-corner', '拖拽 360° 旋转 · 滚轮缩放');
    wrap.appendChild(hint);

    const controls = el('div', 'lap-controls');
    let renderMode = isPlaceholderBox ? 'wire' : 'shaded'; // 'shaded' | 'wire' | 'both'
    let autoSpin = true;

    const btnShaded = el('button', `lap-btn ${renderMode === 'shaded' ? 'active' : ''}`, '着色');
    btnShaded.type = 'button';
    const btnWire = el('button', `lap-btn ${renderMode === 'wire' ? 'active' : ''}`, '线框');
    btnWire.type = 'button';
    const btnBoth = el('button', `lap-btn ${renderMode === 'both' ? 'active' : ''}`, '混合');
    btnBoth.type = 'button';

    const spacer = el('div', '');
    spacer.style.flex = '1';

    const btnSpin = el('button', 'lap-btn active', '自转');
    btnSpin.type = 'button';
    const btnReset = el('button', 'lap-btn', '重置');
    btnReset.type = 'button';

    controls.append(btnShaded, btnWire, btnBoth, spacer, btnSpin, btnReset);
    rootEl.append(wrap, controls);
    stageEl.innerHTML = '';
    stageEl.appendChild(rootEl);

    const ctx = canvas.getContext('2d');
    let yaw = 0.62;
    let pitch = 0.34;
    let zoom = 1.05;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let rafId = 0;
    let lastTs = 0;
    let destroyed = false;

    const projX = new Float32Array(vertCount);
    const projY = new Float32Array(vertCount);
    const projZ = new Float32Array(vertCount);
    const camX = new Float32Array(vertCount);
    const camY = new Float32Array(vertCount);
    const camZ = new Float32Array(vertCount);
    const triDepth = new Float32Array(drawTris);
    const triOrder = new Int32Array(drawTris);

    function syncModeButtons() {
      btnShaded.classList.toggle('active', renderMode === 'shaded');
      btnWire.classList.toggle('active', renderMode === 'wire');
      btnBoth.classList.toggle('active', renderMode === 'both');
    }

    function draw3dFrame() {
      const rect = wrap.getBoundingClientRect();
      const cw = Math.max(200, Math.round(rect.width || 420));
      const ch = Math.max(140, Math.round(rect.height || 200));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
        canvas.width = Math.round(cw * dpr);
        canvas.height = Math.round(ch * dpr);
      }

      const isLight = typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'light';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cw, ch);

      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const cosP = Math.cos(pitch);
      const sinP = Math.sin(pitch);

      const camDist = 3.25 / zoom;
      const focal = Math.min(cw, ch) * 1.18;
      const halfW = cw * 0.5;
      const halfH = ch * 0.54;

      // Subtle reference ring below model
      ctx.save();
      ctx.strokeStyle = isLight ? 'rgba(0, 113, 227, 0.16)' : 'rgba(10, 132, 255, 0.2)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      const ringSegs = 36;
      for (let i = 0; i <= ringSegs; i++) {
        const a = (i / ringSegs) * Math.PI * 2;
        const rx = Math.cos(a) * 1.15;
        const ry = -0.92;
        const rz = Math.sin(a) * 1.15;
        const x1 = rx * cosY - rz * sinY;
        const z1 = rx * sinY + rz * cosY;
        const y2 = ry * cosP - z1 * sinP;
        const z2 = ry * sinP + z1 * cosP + camDist;
        if (z2 > 0.2) {
          const sx = halfW + (x1 * focal) / z2;
          const sy = halfH - (y2 * focal) / z2;
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
      }
      ctx.stroke();
      ctx.restore();

      // Project vertices
      for (let i = 0; i < vertCount; i++) {
        const vx = normPos[i * 3];
        const vy = normPos[i * 3 + 1];
        const vz = normPos[i * 3 + 2];

        const x1 = vx * cosY - vz * sinY;
        const z1 = vx * sinY + vz * cosY;
        const y2 = vy * cosP - z1 * sinP;
        const z2 = vy * sinP + z1 * cosP;

        camX[i] = x1;
        camY[i] = y2;
        camZ[i] = z2;

        const depth = z2 + camDist;
        projZ[i] = depth;
        if (depth > 0.12) {
          projX[i] = halfW + (x1 * focal) / depth;
          projY[i] = halfH - (y2 * focal) / depth;
        } else {
          projX[i] = halfW;
          projY[i] = halfH;
        }
      }

      if (renderMode === 'wire') {
        ctx.strokeStyle = isLight ? 'rgba(0, 113, 227, 0.78)' : 'rgba(92, 184, 255, 0.82)';
        ctx.lineWidth = isPlaceholderBox ? 1.4 : 0.85;
        ctx.beginPath();
        for (let t = 0; t < drawTris; t++) {
          const i0 = sampledIdx[t * 3];
          const i1 = sampledIdx[t * 3 + 1];
          const i2 = sampledIdx[t * 3 + 2];
          if (projZ[i0] <= 0.12 || projZ[i1] <= 0.12 || projZ[i2] <= 0.12) continue;
          ctx.moveTo(projX[i0], projY[i0]);
          ctx.lineTo(projX[i1], projY[i1]);
          ctx.lineTo(projX[i2], projY[i2]);
          ctx.lineTo(projX[i0], projY[i0]);
        }
        ctx.stroke();
        return;
      }

      // Painter's algorithm depth sort for shaded / both
      let visibleCount = 0;
      for (let t = 0; t < drawTris; t++) {
        const i0 = sampledIdx[t * 3];
        const i1 = sampledIdx[t * 3 + 1];
        const i2 = sampledIdx[t * 3 + 2];
        const z0 = projZ[i0], z1 = projZ[i1], z2 = projZ[i2];
        if (z0 <= 0.12 || z1 <= 0.12 || z2 <= 0.12) continue;
        triDepth[t] = (z0 + z1 + z2) * 0.333333;
        triOrder[visibleCount++] = t;
      }

      const sortSlice = triOrder.subarray(0, visibleCount);
      sortSlice.sort((a, b) => triDepth[b] - triDepth[a]);

      // Directional key light (normalized)
      const lx = 0.45, ly = 0.72, lz = -0.53;
      const fx = -0.6, fy = -0.25, fz = -0.76;

      for (let k = 0; k < visibleCount; k++) {
        const t = sortSlice[k];
        const i0 = sampledIdx[t * 3];
        const i1 = sampledIdx[t * 3 + 1];
        const i2 = sampledIdx[t * 3 + 2];

        const ux = camX[i1] - camX[i0];
        const uy = camY[i1] - camY[i0];
        const uz = camZ[i1] - camZ[i0];
        const vx = camX[i2] - camX[i0];
        const vy = camY[i2] - camY[i0];
        const vz = camZ[i2] - camZ[i0];

        let nx = uy * vz - uz * vy;
        let ny = uz * vx - ux * vz;
        let nz = ux * vy - uy * vx;
        const nLen = Math.hypot(nx, ny, nz);
        if (nLen < 1e-7) continue;
        nx /= nLen;
        ny /= nLen;
        nz /= nLen;

        // Two-sided lighting so open meshes & flipped winding never turn invisible
        if (nz > 0) {
          nx = -nx;
          ny = -ny;
          nz = -nz;
        }

        const keyDiff = Math.max(0, nx * lx + ny * ly + nz * lz);
        const fillDiff = Math.max(0, nx * fx + ny * fy + nz * fz) * 0.28;
        const shade = Math.min(1, 0.22 + keyDiff * 0.72 + fillDiff);

        const r = Math.round((isLight ? 42 : 56) + shade * (isLight ? 168 : 178));
        const g = Math.round((isLight ? 92 : 110) + shade * (isLight ? 132 : 134));
        const b = Math.round((isLight ? 168 : 196) + shade * (isLight ? 78 : 59));

        ctx.beginPath();
        ctx.moveTo(projX[i0], projY[i0]);
        ctx.lineTo(projX[i1], projY[i1]);
        ctx.lineTo(projX[i2], projY[i2]);
        ctx.closePath();

        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fill();

        if (renderMode === 'both') {
          ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.22)' : 'rgba(255, 255, 255, 0.22)';
          ctx.lineWidth = 0.65;
          ctx.stroke();
        }
      }
    }

    function tick(ts) {
      if (destroyed || !canvas.isConnected) {
        destroy();
        return;
      }
      if (!lastTs) lastTs = ts;
      const dt = Math.min(0.1, (ts - lastTs) / 1000);
      lastTs = ts;
      if (autoSpin && !dragging) {
        yaw += dt * 0.55;
      }
      draw3dFrame();
      rafId = requestAnimationFrame(tick);
    }

    const onPointerDown = (e) => {
      dragging = true;
      autoSpin = false;
      btnSpin.classList.remove('active');
      lastX = e.clientX;
      lastY = e.clientY;
      if (canvas.setPointerCapture && e.pointerId !== undefined) {
        try { canvas.setPointerCapture(e.pointerId); } catch {}
      }
    };

    const onPointerMove = (e) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      yaw += dx * 0.011;
      pitch = Math.max(-1.42, Math.min(1.42, pitch + dy * 0.011));
    };

    const onPointerUp = () => {
      dragging = false;
    };

    const onWheel = (e) => {
      e.preventDefault();
      const factor = e.deltaY > 0 ? 0.9 : 1.11;
      zoom = Math.max(0.35, Math.min(4.2, zoom * factor));
    };

    const onReset = () => {
      yaw = 0.62;
      pitch = 0.34;
      zoom = 1.05;
      autoSpin = true;
      btnSpin.classList.add('active');
    };

    const onSetShaded = () => { renderMode = 'shaded'; syncModeButtons(); };
    const onSetWire = () => { renderMode = 'wire'; syncModeButtons(); };
    const onSetBoth = () => { renderMode = 'both'; syncModeButtons(); };
    const onToggleSpin = () => {
      autoSpin = !autoSpin;
      btnSpin.classList.toggle('active', autoSpin);
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('dblclick', onReset);
    btnShaded.addEventListener('click', onSetShaded);
    btnWire.addEventListener('click', onSetWire);
    btnBoth.addEventListener('click', onSetBoth);
    btnSpin.addEventListener('click', onToggleSpin);
    btnReset.addEventListener('click', onReset);

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      if (rafId) cancelAnimationFrame(rafId);
      canvas.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('dblclick', onReset);
      btnShaded.removeEventListener('click', onSetShaded);
      btnWire.removeEventListener('click', onSetWire);
      btnBoth.removeEventListener('click', onSetBoth);
      btnSpin.removeEventListener('click', onToggleSpin);
      btnReset.removeEventListener('click', onReset);
    }

    rafId = requestAnimationFrame(tick);
    return { destroy, type: '3d', summary, ready: Promise.resolve(summary) };
  }

  // -------------------- Interactive Renderer C: SVGA Previewer --------------------

  function mountSvgaViewer(stageEl, item, rawBytes, options) {
    injectPreviewerStyles();
    const rootEl = el('div', 'lap-root');
    const loadingCard = el('div', 'lap-card');
    loadingCard.appendChild(el('div', 'lap-card-emblem', 'SVGA'));
    loadingCard.appendChild(el('div', 'lap-card-title', '正在原生解压 SVGA 动效...'));
    loadingCard.appendChild(el('div', 'lap-card-sub', '使用浏览器内置 DecompressionStream 解包并提取内嵌精灵图'));
    rootEl.appendChild(loadingCard);
    stageEl.innerHTML = '';
    stageEl.appendChild(rootEl);

    let destroyed = false;
    const createdObjectUrls = [];
    let cycleTimer = 0;
    let fallbackDestroy = null;

    function revokeAll() {
      while (createdObjectUrls.length) {
        const u = createdObjectUrls.pop();
        try { URL.revokeObjectURL(u); } catch {}
      }
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      if (cycleTimer) {
        clearInterval(cycleTimer);
        cycleTimer = 0;
      }
      if (typeof fallbackDestroy === 'function') {
        try { fallbackDestroy(); } catch {}
        fallbackDestroy = null;
      }
      revokeAll();
    }

    const ready = (async () => {
      try {
        const decompressed = await decompressSvgaBytes(rawBytes);
        if (destroyed || !rootEl.isConnected) {
          destroy();
          return null;
        }
        const summary = parseSvgaMetadataFromBytes(decompressed);
        if (!summary.pngs || summary.pngs.length === 0) {
          const cardHandle = mountInspectionCard(
            stageEl,
            item,
            {
              format: 'SVGA',
              assetKind: 'animation',
              subtitle: '已解压 SVGA 容器（未检测到内嵌 PNG 精灵，可能为纯矢量/音频动效）',
              chips: [
                summary.version ? `版本 ${summary.version}` : '',
                summary.width && summary.height ? `画布 ${summary.width}×${summary.height}` : '',
                summary.fps ? `${summary.fps} FPS` : '',
                summary.frames ? `${summary.frames} 帧` : '',
                summary.spriteCount ? `${summary.spriteCount} 精灵层` : '',
                `解压后 ${formatBytes(summary.decompressedByteLength)}`
              ].filter(Boolean)
            },
            options
          );
          fallbackDestroy = cardHandle.destroy;
          return summary;
        }

        const urls = summary.pngs.map((p) => {
          const url = URL.createObjectURL(new Blob([p.bytes], { type: 'image/png' }));
          createdObjectUrls.push(url);
          return url;
        });

        rootEl.innerHTML = '';
        const stage = el('div', 'lap-svga-stage');
        const mainImg = document.createElement('img');
        mainImg.className = 'lap-svga-img';
        mainImg.alt = 'SVGA Sprite';
        stage.appendChild(mainImg);

        const hudTop = el('div', 'lap-hud-top');
        const hudPill = el('div', 'lap-pill');
        hudPill.appendChild(el('span', 'lap-tag-accent', `SVGA ${summary.version || '2.0'}`));
        const metaParts = [];
        if (summary.width && summary.height) metaParts.push(`${summary.width}×${summary.height}`);
        if (summary.fps) metaParts.push(`${summary.fps} FPS`);
        if (summary.frames) metaParts.push(`${summary.frames} 帧`);
        metaParts.push(`${summary.pngs.length} PNG`);
        hudPill.appendChild(document.createTextNode(` · ${metaParts.join(' · ')}`));
        hudTop.appendChild(hudPill);
        stage.appendChild(hudTop);

        const strip = el('div', 'lap-svga-strip');
        const thumbButtons = [];

        const controls = el('div', 'lap-controls');
        let currentIdx = 0;
        let playing = summary.pngs.length > 1;

        const btnPlay = el('button', `lap-btn ${playing ? 'active' : ''}`, playing ? '暂停轮播' : '单帧');
        btnPlay.type = 'button';
        const btnPrev = el('button', 'lap-btn', '上一张');
        btnPrev.type = 'button';
        const btnNext = el('button', 'lap-btn', '下一张');
        btnNext.type = 'button';
        const infoText = el('span', 'lap-time', '');
        infoText.style.flex = '1';

        function showIndex(idx) {
          if (!summary.pngs.length) return;
          currentIdx = ((idx % summary.pngs.length) + summary.pngs.length) % summary.pngs.length;
          const p = summary.pngs[currentIdx];
          mainImg.src = urls[currentIdx];
          const label = p.key ? `${p.key} · ` : '';
          infoText.textContent = `${label}${currentIdx + 1}/${summary.pngs.length} (${p.width}×${p.height})`;
          thumbButtons.forEach((b, bi) => b.classList.toggle('active', bi === currentIdx));
        }

        summary.pngs.forEach((p, idx) => {
          const tb = el('button', 'lap-svga-thumb');
          tb.type = 'button';
          tb.title = `${p.key || `PNG #${idx + 1}`} (${p.width}×${p.height})`;
          const ti = document.createElement('img');
          ti.src = urls[idx];
          ti.alt = '';
          tb.appendChild(ti);
          tb.addEventListener('click', () => {
            playing = false;
            btnPlay.textContent = '播放轮播';
            btnPlay.classList.remove('active');
            showIndex(idx);
          });
          strip.appendChild(tb);
          thumbButtons.push(tb);
        });

        btnPlay.addEventListener('click', () => {
          if (summary.pngs.length <= 1) return;
          playing = !playing;
          btnPlay.textContent = playing ? '暂停轮播' : '播放轮播';
          btnPlay.classList.toggle('active', playing);
        });
        btnPrev.addEventListener('click', () => {
          playing = false;
          btnPlay.textContent = '播放轮播';
          btnPlay.classList.remove('active');
          showIndex(currentIdx - 1);
        });
        btnNext.addEventListener('click', () => {
          playing = false;
          btnPlay.textContent = '播放轮播';
          btnPlay.classList.remove('active');
          showIndex(currentIdx + 1);
        });

        controls.append(btnPlay, btnPrev, btnNext, infoText);
        rootEl.append(stage, strip, controls);
        showIndex(0);

        const intervalMs = Math.max(120, Math.min(480, summary.fps ? Math.round(1000 / Math.min(summary.fps, 8)) : 260));
        cycleTimer = setInterval(() => {
          if (destroyed || !rootEl.isConnected) {
            destroy();
            return;
          }
          if (playing && summary.pngs.length > 1) {
            showIndex(currentIdx + 1);
          }
        }, intervalMs);

        return summary;
      } catch (err) {
        if (!destroyed && rootEl.isConnected) {
          const cardHandle = mountInspectionCard(
            stageEl,
            item,
            {
              format: 'SVGA',
              assetKind: 'animation',
              subtitle: `SVGA 解包回退：${(err && err.message) || '加密或非标准压缩格式'}，可直接下载原件`,
              chips: [
                rawBytes ? `原件体积 ${formatBytes(rawBytes.byteLength)}` : '',
                item && item.mime ? item.mime : 'application/x-svga'
              ].filter(Boolean)
            },
            options
          );
          fallbackDestroy = cardHandle.destroy;
        }
        return { valid: false, format: 'SVGA', error: err ? err.message : 'decompress failed' };
      }
    })();

    return { destroy, type: 'svga', summary: null, ready };
  }

  // -------------------- Interactive Renderer D: Apple Inspection Card --------------------

  function mountInspectionCard(stageEl, item, info, options) {
    injectPreviewerStyles();
    const rootEl = el('div', 'lap-root');
    const card = el('div', 'lap-card');

    const fmt = (info && info.format) || (item && item.format) || 'ASSET';
    const kindLabel = (info && info.assetKind === '3d') || (item && item.assetKind === '3d') ? '3D 模型资产' : '前端动效资产';

    card.appendChild(el('div', 'lap-card-emblem', fmt.slice(0, 6)));
    card.appendChild(el('div', 'lap-card-title', `${fmt} · ${kindLabel}`));
    card.appendChild(
      el(
        'div',
        'lap-card-sub',
        (info && info.subtitle) || '已识别并校验文件头元数据，可一键保存原件到本地或交由专业软件打开'
      )
    );

    const chips = (info && Array.isArray(info.chips) && info.chips.length)
      ? info.chips
      : [
          item && item.size ? `体积 ${formatBytes(item.size)}` : '',
          item && item.mime ? item.mime : ''
        ].filter(Boolean);

    if (chips.length) {
      const chipRow = el('div', 'lap-chip-row');
      for (const c of chips.slice(0, 6)) {
        chipRow.appendChild(el('span', 'lap-meta-chip', c));
      }
      card.appendChild(chipRow);
    }

    const dlBtn = el('button', 'lap-btn active', '下载原件');
    dlBtn.type = 'button';
    dlBtn.style.marginTop = '4px';
    dlBtn.style.padding = '5px 14px';

    const onDownload = (options && typeof options.onDownload === 'function')
      ? options.onDownload
      : (item && typeof item.onDownload === 'function' ? item.onDownload : null);

    const handleDownload = () => {
      if (onDownload) {
        onDownload(item);
        return;
      }
      if (item && item.url && /^https?:/i.test(item.url) && typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage({
          type: 'DOWNLOAD_MEDIA',
          url: item.url,
          filename: item.filenameHint || ''
        }).catch(() => {});
      }
    };

    dlBtn.addEventListener('click', handleDownload);
    card.appendChild(dlBtn);
    rootEl.appendChild(card);

    stageEl.innerHTML = '';
    stageEl.appendChild(rootEl);

    function destroy() {
      dlBtn.removeEventListener('click', handleDownload);
    }
    return { destroy, type: 'card', summary: info || null, ready: Promise.resolve(info || null) };
  }

  // -------------------- Main Entrypoint & Lifecycle Cleanup --------------------

  function destroyAssetPreview(stageEl) {
    if (!stageEl) return;
    if (typeof stageEl.__luminaAssetCleanup === 'function') {
      try {
        stageEl.__luminaAssetCleanup();
      } catch {
        // Ignore cleanup errors
      }
      stageEl.__luminaAssetCleanup = null;
    }
  }

  function inferAssetFormat(item, norm) {
    const fmt = ((item && item.format) || '').toUpperCase();
    const ext = ((item && item.ext) || '').toLowerCase();
    const mime = ((item && item.mime) || norm.mime || '').toLowerCase();

    if (norm.bytes && norm.bytes.byteLength >= 4) {
      const b = norm.bytes;
      if (b[0] === 0x67 && b[1] === 0x6c && b[2] === 0x54 && b[3] === 0x46) return 'GLB';
      if (b[0] === 0x50 && b[1] === 0x41 && b[2] === 0x47) return 'PAG';
      if (b[0] === 0x78 && (b[1] === 0x9c || b[1] === 0xda || b[1] === 0x01 || b[1] === 0x5e)) return 'SVGA';
      if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) {
        if (fmt === 'USDZ' || ext === 'usdz') return 'USDZ';
        return 'DOTLOTTIE';
      }
    }

    if (fmt === 'GLB' || ext === 'glb' || mime === 'model/gltf-binary') return 'GLB';
    if (fmt === 'GLTF' || ext === 'gltf' || mime === 'model/gltf+json') return 'GLTF';
    if (fmt === 'SVGA' || ext === 'svga' || mime === 'application/x-svga') return 'SVGA';
    if (fmt === 'PAG' || ext === 'pag' || mime === 'application/x-pag') return 'PAG';
    if (fmt === 'LOTTIE' && ext === 'lottie') return 'DOTLOTTIE';
    if (fmt === 'LOTTIE' || mime === 'application/lottie+json') return 'LOTTIE';
    if (fmt === 'OBJ' || ext === 'obj' || mime === 'model/obj') return 'OBJ';
    if (fmt === 'STL' || ext === 'stl' || mime === 'model/stl') return 'STL';
    if (fmt === 'USDZ' || ext === 'usdz' || mime === 'model/vnd.usdz+zip') return 'USDZ';
    if (fmt === 'FBX' || ext === 'fbx') return 'FBX';
    if (fmt === 'PLY' || ext === 'ply') return 'PLY';
    if (fmt === 'SPLAT' || ext === 'splat') return 'SPLAT';

    // Content-based fallback when JSON text/obj provided
    if (norm.json || norm.text) {
      const candidate = norm.json || norm.text;
      if (parseLottieSummary(candidate).valid) return 'LOTTIE';
      if (parseGltfJsonSummary(candidate).valid) return 'GLTF';
    }
    return fmt || 'ASSET';
  }

  /**
   * Render interactive 3D / Animation preview inside lightbox stageEl.
   * Returns { destroy, type, summary, ready }.
   */
  function renderAssetPreview(stageEl, item, fetchedData, options) {
    if (!stageEl) {
      return { destroy: () => {}, type: 'none', summary: null, ready: Promise.resolve(null) };
    }
    destroyAssetPreview(stageEl);

    const norm = decodeFetchedData(fetchedData);
    const kind = inferAssetFormat(item, norm);
    const byteSize = norm.size || (item && item.size) || 0;
    let handle = null;

    if (kind === 'LOTTIE') {
      const summary = parseLottieSummary(norm.json || getTextFromNormalized(norm));
      if (summary.valid) {
        handle = mountLottiePlayer(stageEl, item, summary, options);
      } else {
        handle = mountInspectionCard(stageEl, item, {
          format: 'LOTTIE',
          assetKind: 'animation',
          subtitle: summary.error || '无法解析为标准 Lottie 动效 JSON，可直接下载原件查看',
          chips: [byteSize ? `体积 ${formatBytes(byteSize)}` : '', (item && item.mime) || 'application/json'].filter(Boolean)
        }, options);
      }
    } else if (kind === 'DOTLOTTIE') {
      const zipInfo = parseZipAssetSummary(norm.bytes, 'LOTTIE');
      if (zipInfo.storedLottieText) {
        const lottieSum = parseLottieSummary(zipInfo.storedLottieText);
        if (lottieSum.valid) {
          handle = mountLottiePlayer(stageEl, item, lottieSum, options);
        }
      }
      if (!handle) {
        handle = mountInspectionCard(stageEl, item, {
          format: 'LOTTIE',
          assetKind: 'animation',
          subtitle: 'dotLottie (.lottie) 压缩动效容器，包含动画清单与资源包',
          chips: [
            zipInfo.valid ? `ZIP 条目 ${zipInfo.entryCount} 个` : 'dotLottie 容器',
            byteSize ? `体积 ${formatBytes(byteSize)}` : '',
            'PK\\x03\\x04'
          ].filter(Boolean)
        }, options);
      }
    } else if (kind === 'GLB') {
      const summary = parseGlbSummary(norm.bytes);
      if (summary.valid) {
        handle = mount3dViewer(stageEl, item, summary);
      } else {
        handle = mountInspectionCard(stageEl, item, {
          format: 'GLB',
          assetKind: '3d',
          subtitle: summary.error || 'GLB 模型数据不完整或加密，请下载原件查看',
          chips: [byteSize ? `体积 ${formatBytes(byteSize)}` : '', 'model/gltf-binary'].filter(Boolean)
        }, options);
      }
    } else if (kind === 'GLTF') {
      const summary = parseGltfJsonSummary(norm.json || getTextFromNormalized(norm));
      if (summary.valid) {
        handle = mount3dViewer(stageEl, item, summary);
      } else {
        handle = mountInspectionCard(stageEl, item, {
          format: 'GLTF',
          assetKind: '3d',
          subtitle: summary.error || 'GLTF JSON 解析失败，可直接下载原件',
          chips: [byteSize ? `体积 ${formatBytes(byteSize)}` : '', 'model/gltf+json'].filter(Boolean)
        }, options);
      }
    } else if (kind === 'OBJ') {
      const summary = parseObjSummary(getTextFromNormalized(norm));
      if (summary.valid) {
        handle = mount3dViewer(stageEl, item, summary);
      } else {
        handle = mountInspectionCard(stageEl, item, {
          format: 'OBJ',
          assetKind: '3d',
          subtitle: summary.error || 'Wavefront OBJ 3D 网格模型',
          chips: [byteSize ? `体积 ${formatBytes(byteSize)}` : '', 'model/obj'].filter(Boolean)
        }, options);
      }
    } else if (kind === 'STL') {
      const summary = parseStlSummary(norm.bytes || norm.text);
      if (summary.valid) {
        handle = mount3dViewer(stageEl, item, summary);
      } else {
        handle = mountInspectionCard(stageEl, item, {
          format: 'STL',
          assetKind: '3d',
          subtitle: summary.error || 'STL 3D 打印网格模型',
          chips: [byteSize ? `体积 ${formatBytes(byteSize)}` : '', 'model/stl'].filter(Boolean)
        }, options);
      }
    } else if (kind === 'SVGA') {
      if (norm.bytes && norm.bytes.byteLength >= 4) {
        handle = mountSvgaViewer(stageEl, item, norm.bytes, options);
      } else {
        handle = mountInspectionCard(stageEl, item, {
          format: 'SVGA',
          assetKind: 'animation',
          subtitle: '未获取到 SVGA 二进制流，可直接点击下载原件',
          chips: [byteSize ? `体积 ${formatBytes(byteSize)}` : '', 'application/x-svga'].filter(Boolean)
        }, options);
      }
    } else if (kind === 'PAG') {
      const pag = parsePagSummary(norm.bytes);
      handle = mountInspectionCard(stageEl, item, {
        format: 'PAG',
        assetKind: 'animation',
        subtitle: pag.valid ? '腾讯 PAG 高性能便携动效原件（魔数校验通过）' : 'PAG 便携动效文件，支持使用 PAGViewer 或移动端 SDK 播放',
        chips: [
          pag.valid ? `Magic: PAG v${pag.version}` : 'PAG',
          byteSize ? `体积 ${formatBytes(byteSize)}` : '',
          (item && item.mime) || 'application/x-pag'
        ].filter(Boolean)
      }, options);
    } else if (kind === 'USDZ') {
      const zipInfo = parseZipAssetSummary(norm.bytes, 'USDZ');
      handle = mountInspectionCard(stageEl, item, {
        format: 'USDZ',
        assetKind: '3d',
        subtitle: 'Apple AR Quick Look / Pixar USDZ 3D 封装包',
        chips: [
          zipInfo.valid ? `内部资产 ${zipInfo.entryCount} 项` : 'USDZ 容器',
          byteSize ? `体积 ${formatBytes(byteSize)}` : '',
          'model/vnd.usdz+zip'
        ].filter(Boolean)
      }, options);
    } else if (kind === 'SPLAT') {
      const splats = byteSize ? Math.floor(byteSize / 32) : 0;
      handle = mountInspectionCard(stageEl, item, {
        format: 'SPLAT',
        assetKind: '3d',
        subtitle: '3D Gaussian Splatting 点云场景原件',
        chips: [
          splats > 0 ? `约 ${formatCompactCount(splats)} 高斯点` : '',
          byteSize ? `体积 ${formatBytes(byteSize)}` : ''
        ].filter(Boolean)
      }, options);
    } else {
      const headerChips = [];
      if (kind === 'PLY' && (norm.text || norm.bytes)) {
        const hdr = (norm.text || decodeUtf8(norm.bytes.subarray(0, Math.min(norm.bytes.length, 512))));
        const vm = hdr.match(/element\s+vertex\s+(\d+)/i);
        const fm = hdr.match(/element\s+face\s+(\d+)/i);
        if (vm) headerChips.push(`${formatCompactCount(Number(vm[1]))} 顶点`);
        if (fm) headerChips.push(`${formatCompactCount(Number(fm[1]))} 面`);
      } else if (kind === 'FBX' && norm.bytes && norm.bytes.byteLength >= 27) {
        const dv = new DataView(norm.bytes.buffer, norm.bytes.byteOffset, norm.bytes.byteLength);
        const ver = dv.getUint32(23, true);
        if (ver >= 6000 && ver <= 9999) headerChips.push(`FBX v${(ver / 1000).toFixed(1)}`);
      }
      if (byteSize) headerChips.push(`体积 ${formatBytes(byteSize)}`);
      if (item && item.mime) headerChips.push(item.mime);

      handle = mountInspectionCard(stageEl, item, {
        format: kind,
        assetKind: (item && item.assetKind) || '3d',
        subtitle: `${kind} 专业资产原件，已完成头部检视，可一键保存原件`,
        chips: headerChips
      }, options);
    }

    stageEl.__luminaAssetCleanup = handle.destroy;
    return handle;
  }

  const api = {
    renderAssetPreview,
    destroyAssetPreview,
    decodeFetchedData,
    parseGlbSummary,
    parseGltfJsonSummary,
    parseLottieSummary,
    extractEmbeddedPngsFromBytes,
    parseSvgaMetadataFromBytes,
    decompressSvgaBytes,
    MAX_SVGA_DECOMPRESSED_BYTES,
    parseObjSummary,
    parseStlSummary,
    parsePagSummary,
    parseZipAssetSummary,
    escapeHtml
  };

  root.LuminaAssetPreviewer = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
