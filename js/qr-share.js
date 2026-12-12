/**
 * Dictation Buddy · Local Offline QR Code Share & Scan
 * Uses locally bundled vendor/qrcode.js (+ qrcode_UTF8.js) and vendor/jsQR.js.
 * Works 100% offline with compact deflate-raw compression + warm stationery share cards.
 */

import { LANG_META } from './store.js';

function uint8ToBase64Url(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToUint8(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function compressDeflateRaw(bytes) {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const buf = await new Response(cs.readable).arrayBuffer();
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

async function decompressDeflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('此瀏覽器不支援解壓縮 QR 碼格式');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const buf = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(buf);
}

/**
 * Encode a dictation list into a compact share token & share URL.
 */
export async function encodeListPayload(list) {
  const minimal = {
    v: 1,
    t: String(list.title || '默書題庫').slice(0, 80),
    l: LANG_META[list.lang] ? list.lang : 'zh-HK',
    p: list.speakPunctuation ? 1 : 0,
    i: (list.items || []).map((s) => String(s).trim()).filter(Boolean),
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(minimal));
  const compressed = await compressDeflateRaw(jsonBytes);

  let token;
  if (compressed && compressed.length + 4 < jsonBytes.length) {
    token = `DBZ:${uint8ToBase64Url(compressed)}`;
  } else {
    token = `DB1:${uint8ToBase64Url(jsonBytes)}`;
  }

  const baseUrl = `${window.location.origin}${window.location.pathname}`;
  const shareUrl = `${baseUrl}#share=${token}`;

  // Use full share URL if comfortably within QR byte limits, else pure offline token
  const qrData = shareUrl.length <= 1650 ? shareUrl : token;

  return {
    token,
    shareUrl,
    qrData,
    byteLength: new TextEncoder().encode(qrData).length,
    isCompressed: token.startsWith('DBZ:'),
  };
}

/**
 * Decode a scanned QR string or URL hash into a validated list object.
 */
export async function decodeListPayload(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) throw new Error('QR 碼內容為空');

  let token = trimmed;

  // Extract #share=... if full URL was scanned
  const hashIdx = trimmed.indexOf('#share=');
  if (hashIdx >= 0) {
    token = decodeURIComponent(trimmed.slice(hashIdx + 7).split('&')[0]);
  } else if (trimmed.startsWith('share=')) {
    token = decodeURIComponent(trimmed.slice(6).split('&')[0]);
  }

  let parsed = null;
  if (token.startsWith('DBZ:')) {
    const bytes = base64UrlToUint8(token.slice(4));
    const unzipped = await decompressDeflateRaw(bytes);
    parsed = JSON.parse(new TextDecoder().decode(unzipped));
  } else if (token.startsWith('DB1:')) {
    const bytes = base64UrlToUint8(token.slice(4));
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } else if (token.startsWith('{')) {
    parsed = JSON.parse(token);
  } else {
    throw new Error('此 QR 碼並非「默書小幫手」題庫格式');
  }

  const items = Array.isArray(parsed.i)
    ? parsed.i
    : Array.isArray(parsed.items)
      ? parsed.items
      : [];
  const cleanItems = items.map((s) => String(s).trim()).filter(Boolean);
  if (cleanItems.length === 0) {
    throw new Error('題庫內沒有任何默書題目');
  }

  const lang = parsed.l || parsed.lang || 'zh-HK';
  return {
    title: String(parsed.t || parsed.title || '匯入的默書題庫').trim(),
    lang: LANG_META[lang] ? lang : 'zh-HK',
    speakPunctuation: parsed.p !== undefined ? Boolean(parsed.p) : parsed.speakPunctuation !== false,
    items: cleanItems,
  };
}

/**
 * Generate a warm stationery QR share card onto a target <canvas> completely offline.
 */
export async function renderShareCardCanvas(canvas, list) {
  if (typeof window.qrcode !== 'function') {
    throw new Error('離線 QR 碼引擎未載入');
  }

  const payload = await encodeListPayload(list);

  // Choose error correction level based on payload size for reliable scanning
  const ecLevels = payload.byteLength > 950 ? ['L'] : ['M', 'L'];
  let qr = null;
  let lastErr = null;
  for (const ec of ecLevels) {
    try {
      const instance = window.qrcode(0, ec);
      instance.addData(payload.qrData, 'Byte');
      instance.make();
      qr = instance;
      break;
    } catch (err) {
      lastErr = err;
    }
  }

  if (!qr) {
    throw new Error(`題庫內容過長，超過單張 QR 碼容量限制（${lastErr?.message || 'overflow'}）。建議拆分為兩個題庫分享。`);
  }

  const count = qr.getModuleCount();
  const cardW = 420;
  const qrAreaSize = 276;
  const cardH = 474;
  const dpr = 2;

  canvas.width = cardW * dpr;
  canvas.height = cardH * dpr;
  canvas.style.width = `${Math.min(cardW, 340)}px`;
  canvas.style.height = 'auto';

  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);

  // Warm paper background
  ctx.fillStyle = '#FAF6EE';
  ctx.fillRect(0, 0, cardW, cardH);

  // Subtle card border
  ctx.strokeStyle = '#D8CBB8';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, cardW - 2, cardH - 2);

  // Top vermilion ribbon
  ctx.fillStyle = '#C84B31';
  ctx.fillRect(0, 0, cardW, 7);

  // Header badge & title
  const langInfo = LANG_META[list.lang] || LANG_META['zh-HK'];
  ctx.fillStyle = '#C84B31';
  ctx.font = 'bold 13px "Noto Sans TC", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(`默書小幫手 · ${langInfo.label}題庫 · 共 ${list.items.length} 題`, cardW / 2, 36);

  // Truncate long title gracefully
  ctx.fillStyle = '#2B241E';
  ctx.font = 'bold 20px "Noto Serif TC", serif';
  let displayTitle = String(list.title || '默書題庫');
  if (displayTitle.length > 18) displayTitle = `${displayTitle.slice(0, 17)}…`;
  ctx.fillText(displayTitle, cardW / 2, 66);

  // Crisp pure white quiet-zone box for effortless scanning
  const boxX = (cardW - (qrAreaSize + 36)) / 2;
  const boxY = 86;
  const boxSize = qrAreaSize + 36;
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, boxSize, boxSize, 14);
  ctx.fill();
  ctx.strokeStyle = '#E6DCCD';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Draw QR modules crisp pixel-aligned
  const cell = Math.floor(qrAreaSize / count);
  const actualQrSize = cell * count;
  const qrOriginX = Math.round(boxX + (boxSize - actualQrSize) / 2);
  const qrOriginY = Math.round(boxY + (boxSize - actualQrSize) / 2);

  ctx.fillStyle = '#1E1915';
  for (let r = 0; r < count; r += 1) {
    for (let c = 0; c < count; c += 1) {
      if (qr.isDark(r, c)) {
        ctx.fillRect(qrOriginX + c * cell, qrOriginY + r * cell, cell, cell);
      }
    }
  }

  // Footer instructions
  ctx.fillStyle = '#62564B';
  ctx.font = '500 13px "Noto Sans TC", sans-serif';
  ctx.fillText('打開「默書小幫手 → 掃碼與拍紙」即可離線匯入', cardW / 2, boxY + boxSize + 32);

  ctx.fillStyle = '#9A8D80';
  ctx.font = '500 11px "JetBrains Mono", monospace';
  ctx.fillText('DICTATION BUDDY · OFFLINE QR SHARE', cardW / 2, boxY + boxSize + 54);

  return payload;
}

/**
 * Decode a QR code from an uploaded Image File completely locally via jsQR.
 */
export function scanQrFromImageFile(file) {
  return new Promise((resolve, reject) => {
    if (typeof window.jsQR !== 'function') {
      return reject(new Error('離線 QR 解碼引擎未載入'));
    }

    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      try {
        const scales = [1, 0.75, 0.5];
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true });

        for (const scale of scales) {
          const w = Math.max(120, Math.round(img.naturalWidth * scale));
          const h = Math.max(120, Math.round(img.naturalHeight * scale));
          // Cap extreme dimensions first
          const maxDim = 1600;
          const factor = Math.max(w, h) > maxDim ? maxDim / Math.max(w, h) : 1;
          canvas.width = Math.round(w * factor);
          canvas.height = Math.round(h * factor);
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

          const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const result = window.jsQR(imageData.data, imageData.width, imageData.height, {
            inversionAttempts: 'attemptBoth',
          });
          if (result && result.data) {
            return resolve(result.data);
          }
        }
        reject(new Error('在圖片中找不到清晰的 QR 碼，請確認圖片完整無遮擋'));
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('無法讀取所選圖片檔案'));
    };
    img.src = url;
  });
}

/**
 * Camera QR Scanner Controller (100% offline using local jsQR).
 */
export class OfflineCameraQrScanner {
  constructor(videoEl) {
    this.video = videoEl;
    this.stream = null;
    this.rafId = null;
    this.running = false;
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.lastScanTs = 0;
  }

  async start(onDetected, onError) {
    this.stop();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('此裝置或瀏覽器不支援鏡頭存取，請改用「上傳 QR 圖片」離線掃描。');
    }

    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });

    this.video.srcObject = this.stream;
    await this.video.play();
    this.running = true;

    const tick = (ts) => {
      if (!this.running) return;
      this.rafId = requestAnimationFrame(tick);

      // Scan ~8 times per second to keep UI snappy and battery cool
      if (ts - this.lastScanTs < 125) return;
      this.lastScanTs = ts;

      if (this.video.readyState < 2 || !this.video.videoWidth) return;

      const targetW = Math.min(720, this.video.videoWidth);
      const scale = targetW / this.video.videoWidth;
      const targetH = Math.round(this.video.videoHeight * scale);
      if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
        this.canvas.width = targetW;
        this.canvas.height = targetH;
      }

      this.ctx.drawImage(this.video, 0, 0, targetW, targetH);
      const imgData = this.ctx.getImageData(0, 0, targetW, targetH);

      try {
        if (typeof window.jsQR === 'function') {
          const code = window.jsQR(imgData.data, targetW, targetH, {
            inversionAttempts: 'dontInvert',
          });
          if (code && code.data) {
            this.stop();
            onDetected(code.data);
          }
        }
      } catch (err) {
        if (onError) onError(err);
      }
    };

    this.rafId = requestAnimationFrame(tick);
  }

  stop() {
    this.running = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (this.video) {
      this.video.srcObject = null;
    }
  }
}
