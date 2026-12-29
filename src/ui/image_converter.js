/* ==========================================================================
   Lumina Sniffer — Exotic Image Format Converter (AVIF/WebP/SVG/Blob -> PNG/JPG)
   ========================================================================== */
(function (root) {
  'use strict';

  async function resolveImageDataUrl(item, activeTabId, referer) {
    if (item.previewDataUrl && item.previewDataUrl.startsWith('data:')) {
      return item.previewDataUrl;
    }
    if (item.url.startsWith('data:')) {
      return item.url;
    }
    if (item.url.startsWith('blob:') || item.url.startsWith('virtual:')) {
      const resp = await chrome.runtime.sendMessage({
        type: 'EXTRACT_BLOB_IN_TAB',
        tabId: item.tabId != null ? item.tabId : activeTabId,
        frameId: item.frameId || 0,
        url: item.url
      });
      if (!resp || !resp.ok || !resp.dataUrl) {
        const err = new Error((resp && resp.error) || '无法读取页面内虚拟/Blob 资源');
        if (resp && resp.isMediaSource) err.isMediaSource = true;
        throw err;
      }
      return resp.dataUrl;
    }
    const resp = await chrome.runtime.sendMessage({
      type: 'FETCH_AS_DATA_URL',
      url: item.url,
      referer
    });
    if (!resp || !resp.ok || !resp.dataUrl) {
      throw new Error((resp && resp.error) || '拉取图片数据失败');
    }
    return resp.dataUrl;
  }

  /**
   * Decode image data URL and rasterize into high-clarity PNG or JPEG data URL.
   */
  async function convertImageItem(item, targetFormat, activeTabId, referer) {
    const fmt = (targetFormat || 'png').toLowerCase() === 'jpg' ? 'jpg' : 'png';
    const dataUrl = await resolveImageDataUrl(item, activeTabId, referer);

    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () =>
        reject(new Error(`当前浏览器内核暂不支持直接解码 ${item.format || '此特殊格式'}，请直接原格式下载`));
      img.src = dataUrl;
    });

    let w = img.naturalWidth || img.width || item.width || 512;
    let h = img.naturalHeight || img.height || item.height || 512;

    // Upscale vector SVGs if tiny so rasterized PNG stays crisp
    if ((item.format === 'SVG' || dataUrl.startsWith('data:image/svg+xml')) && Math.max(w, h) < 1024) {
      const scale = Math.min(4, 1024 / Math.max(w, h, 1));
      w = Math.round(w * scale);
      h = Math.round(h * scale);
    }

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, w);
    canvas.height = Math.max(1, h);
    const ctx = canvas.getContext('2d');

    if (fmt === 'jpg') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    const outMime = fmt === 'jpg' ? 'image/jpeg' : 'image/png';
    const outDataUrl = fmt === 'jpg' ? canvas.toDataURL(outMime, 0.94) : canvas.toDataURL(outMime);
    return {
      dataUrl: outDataUrl,
      ext: fmt,
      width: canvas.width,
      height: canvas.height
    };
  }

  root.LuminaImageConverter = {
    resolveImageDataUrl,
    convertImageItem
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
