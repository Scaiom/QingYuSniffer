/* ==========================================================================
   Lumina Sniffer — Zero-Dependency Store-ZIP Archive Builder (v1.3.0)
   Standard PKZIP with UTF-8 filenames (flag 0x0800) and IEEE CRC-32 checksums.
   Designed for instant lossless batch archiving of media files (JPG/PNG/MP4/MP3).
   ========================================================================== */
(function (root) {
  'use strict';

  const CRC32_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    CRC32_TABLE[i] = c >>> 0;
  }

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function toDosDateTime(dateObj) {
    const d = dateObj instanceof Date ? dateObj : new Date();
    const year = Math.max(1980, Math.min(2107, d.getFullYear()));
    const dosTime =
      ((d.getHours() & 0x1f) << 11) |
      ((d.getMinutes() & 0x3f) << 5) |
      ((Math.floor(d.getSeconds() / 2)) & 0x1f);
    const dosDate =
      (((year - 1980) & 0x7f) << 9) |
      (((d.getMonth() + 1) & 0x0f) << 5) |
      (d.getDate() & 0x1f);
    return { dosTime, dosDate };
  }

  function sanitizeZipEntryName(rawName, usedNames) {
    let clean = String(rawName || 'file.bin')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .replace(/\.\.+/g, '_')
      .replace(/[<>:"|?*\x00-\x1f]/g, '_')
      .trim();
    if (!clean) clean = 'file.bin';
    if (clean.length > 180) {
      const dot = clean.lastIndexOf('.');
      const ext = dot > 0 && clean.length - dot <= 10 ? clean.slice(dot) : '';
      clean = clean.slice(0, 180 - ext.length) + ext;
    }

    if (!usedNames.has(clean.toLowerCase())) {
      usedNames.add(clean.toLowerCase());
      return clean;
    }

    const dot = clean.lastIndexOf('.');
    const base = dot > 0 ? clean.slice(0, dot) : clean;
    const ext = dot > 0 ? clean.slice(dot) : '';
    let seq = 2;
    while (usedNames.has(`${base}_${seq}${ext}`.toLowerCase())) {
      seq++;
    }
    const unique = `${base}_${seq}${ext}`;
    usedNames.add(unique.toLowerCase());
    return unique;
  }

  function toUint8Array(data) {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (typeof data === 'string') return new TextEncoder().encode(data);
    return new Uint8Array(0);
  }

  /**
   * Build a valid Store-mode ZIP archive from an array of `{ name, data, date? }`.
   * Returns a single contiguous Uint8Array.
   */
  function createZipArchive(entries) {
    const list = Array.isArray(entries) ? entries : [];
    const encoder = new TextEncoder();
    const usedNames = new Set();

    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const rawEntry of list) {
      if (!rawEntry) continue;
      const safeName = sanitizeZipEntryName(rawEntry.name, usedNames);
      const nameBytes = encoder.encode(safeName);
      const dataBytes = toUint8Array(rawEntry.data);
      const checksum = crc32(dataBytes);
      const { dosTime, dosDate } = toDosDateTime(rawEntry.date);

      // Local file header (30 bytes + filename)
      const localHeader = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(localHeader.buffer);
      lv.setUint32(0, 0x04034b50, true); // Local file header signature
      lv.setUint16(4, 20, true);         // Version needed (2.0)
      lv.setUint16(6, 0x0800, true);     // UTF-8 filename flag
      lv.setUint16(8, 0, true);          // Compression method: 0 (Store)
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, checksum, true);
      lv.setUint32(18, dataBytes.length, true);
      lv.setUint32(22, dataBytes.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);         // Extra field length
      localHeader.set(nameBytes, 30);

      localParts.push(localHeader, dataBytes);

      // Central directory file header (46 bytes + filename)
      const centralHeader = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(centralHeader.buffer);
      cv.setUint32(0, 0x02014b50, true); // Central directory signature
      cv.setUint16(4, 20, true);         // Version made by
      cv.setUint16(6, 20, true);         // Version needed
      cv.setUint16(8, 0x0800, true);     // UTF-8 filename flag
      cv.setUint16(10, 0, true);         // Compression method: Store
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, checksum, true);
      cv.setUint32(20, dataBytes.length, true);
      cv.setUint32(24, dataBytes.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);         // Extra length
      cv.setUint16(32, 0, true);         // Comment length
      cv.setUint16(34, 0, true);         // Disk number start
      cv.setUint16(36, 0, true);         // Internal file attrs
      cv.setUint32(38, 0, true);         // External file attrs
      cv.setUint32(42, offset, true);    // Relative offset of local header
      centralHeader.set(nameBytes, 46);

      centralParts.push(centralHeader);
      offset += localHeader.length + dataBytes.length;
    }

    const centralOffset = offset;
    let centralSize = 0;
    for (const c of centralParts) centralSize += c.length;

    // End of central directory record (22 bytes)
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, centralParts.length, true);
    ev.setUint16(10, centralParts.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, centralOffset, true);
    ev.setUint16(20, 0, true);

    const totalLen = centralOffset + centralSize + eocd.length;
    const result = new Uint8Array(totalLen);
    let pos = 0;
    for (const part of localParts) {
      result.set(part, pos);
      pos += part.length;
    }
    for (const part of centralParts) {
      result.set(part, pos);
      pos += part.length;
    }
    result.set(eocd, pos);
    return result;
  }

  function dataUrlToUint8Array(dataUrl) {
    const str = String(dataUrl || '');
    const comma = str.indexOf(',');
    if (comma < 0) return new Uint8Array(0);
    const header = str.slice(0, comma);
    const payload = str.slice(comma + 1);
    if (/;base64/i.test(header)) {
      const bin = atob(payload);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    return new TextEncoder().encode(decodeURIComponent(payload));
  }

  const api = {
    crc32,
    createZipArchive,
    dataUrlToUint8Array,
    sanitizeZipEntryName
  };

  root.LuminaZipBuilder = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
