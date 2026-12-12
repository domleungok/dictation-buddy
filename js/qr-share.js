/**
 * Dictation Buddy · Local Offline QR Code Share & Scan
 * Supports both single-list sharing (v1) AND full-library Sync-All bundles (v2)
 * so Web <-> installed iOS/Android PWA can sync even without cloud login.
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
    throw new Error('This browser does not support compressed QR decompression.');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const buf = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(buf);
}

async function packMinimalObject(minimalObj) {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(minimalObj));
  const compressed = await compressDeflateRaw(jsonBytes);

  let token;
  if (compressed && compressed.length + 4 < jsonBytes.length) {
    token = `DBZ:${uint8ToBase64Url(compressed)}`;
  } else {
    token = `DB1:${uint8ToBase64Url(jsonBytes)}`;
  }

  const baseUrl = `${window.location.origin}${window.location.pathname}`;
  const shareUrl = `${baseUrl}#share=${token}`;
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
 * Encode a single dictation list into a compact share token & share URL.
 */
export async function encodeListPayload(list) {
  const minimal = {
    v: 1,
    t: String(list.title || 'Dictation List').slice(0, 80),
    l: LANG_META[list.lang] ? list.lang : 'zh-HK',
    p: list.speakPunctuation ? 1 : 0,
    i: (list.items || []).map((s) => String(s).trim()).filter(Boolean),
  };
  return packMinimalObject(minimal);
}

/**
 * Encode multiple lists into a Sync-All bundle (v2) for Web <-> Installed PWA transfer.
 */
export async function encodeBundlePayload(lists) {
  const cleanLists = (lists || [])
    .filter((l) => l && Array.isArray(l.items) && l.items.length > 0)
    .map((l) => ({
      id: l.id,
      t: String(l.title || 'Dictation List').slice(0, 80),
      l: LANG_META[l.lang] ? l.lang : 'zh-HK',
      p: l.speakPunctuation ? 1 : 0,
      u: l.updatedAt || Date.now(),
      i: l.items.map((s) => String(s).trim()).filter(Boolean),
    }));

  const minimal = {
    v: 2,
    b: 1,
    ls: cleanLists,
  };
  return packMinimalObject(minimal);
}

/**
 * Decode a scanned QR string or URL hash into either:
 *   { type: 'single', list: {...} }
 *   { type: 'bundle', lists: [...] }
 */
export async function decodeListPayload(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) throw new Error('QR code is empty');

  let token = trimmed;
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
    throw new Error('Not a valid Dictation Buddy QR code');
  }

  // Multi-list Sync-All bundle (v2)
  if (parsed.b === 1 && Array.isArray(parsed.ls)) {
    const decodedLists = parsed.ls
      .map((entry) => {
        const items = (entry.i || []).map((s) => String(s).trim()).filter(Boolean);
        if (items.length === 0) return null;
        return {
          id: entry.id || undefined,
          title: String(entry.t || 'Imported List').trim(),
          lang: LANG_META[entry.l] ? entry.l : 'zh-HK',
          speakPunctuation: entry.p !== undefined ? Boolean(entry.p) : true,
          updatedAt: entry.u || Date.now(),
          items,
        };
      })
      .filter(Boolean);

    if (decodedLists.length === 0) throw new Error('Bundle contains no valid word lists');
    return { type: 'bundle', lists: decodedLists };
  }

  // Single list (v1)
  const items = Array.isArray(parsed.i)
    ? parsed.i
    : Array.isArray(parsed.items)
      ? parsed.items
      : [];
  const cleanItems = items.map((s) => String(s).trim()).filter(Boolean);
  if (cleanItems.length === 0) {
    throw new Error('Word list has no items');
  }

  const lang = parsed.l || parsed.lang || 'zh-HK';
  return {
    type: 'single',
    list: {
      title: String(parsed.t || parsed.title || 'Imported List').trim(),
      lang: LANG_META[lang] ? lang : 'zh-HK',
      speakPunctuation: parsed.p !== undefined ? Boolean(parsed.p) : parsed.speakPunctuation !== false,
      items: cleanItems,
    },
  };
}

function drawQrCard(canvas, qrData, headerTag, displayTitle, footerLine) {
  if (typeof window.qrcode !== 'function') {
    throw new Error('Offline QR engine not loaded');
  }

  const byteLen = new TextEncoder().encode(qrData).length;
  const ecLevels = byteLen > 950 ? ['L'] : ['M', 'L'];
  let qr = null;
  let lastErr = null;
  for (const ec of ecLevels) {
    try {
      const instance = window.qrcode(0, ec);
      instance.addData(qrData, 'Byte');
      instance.make();
      qr = instance;
      break;
    } catch (err) {
      lastErr = err;
    }
  }

  if (!qr) {
    throw new Error(`Payload exceeds single QR capacity (${lastErr?.message || 'overflow'}). Use Copy Sync Link or Firebase Cloud Sync instead.`);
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

  ctx.fillStyle = '#FAF6EE';
  ctx.fillRect(0, 0, cardW, cardH);

  ctx.strokeStyle = '#D8CBB8';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, cardW - 2, cardH - 2);

  ctx.fillStyle = '#C84B31';
  ctx.fillRect(0, 0, cardW, 7);

  ctx.fillStyle = '#C84B31';
  ctx.font = 'bold 13px "Noto Sans TC", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(headerTag, cardW / 2, 36);

  ctx.fillStyle = '#2B241E';
  ctx.font = 'bold 20px "Noto Serif TC", serif';
  let title = String(displayTitle || 'Dictation Buddy');
  if (title.length > 20) title = `${title.slice(0, 19)}…`;
  ctx.fillText(title, cardW / 2, 66);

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

  ctx.fillStyle = '#62564B';
  ctx.font = '500 13px "Noto Sans TC", sans-serif';
  ctx.fillText(footerLine, cardW / 2, boxY + boxSize + 32);

  ctx.fillStyle = '#9A8D80';
  ctx.font = '500 11px "JetBrains Mono", monospace';
  ctx.fillText('DICTATION BUDDY · OFFLINE QR SHARE', cardW / 2, boxY + boxSize + 54);
}

/**
 * Generate a warm stationery QR share card for a single list.
 */
export async function renderShareCardCanvas(canvas, list) {
  const payload = await encodeListPayload(list);
  const langInfo = LANG_META[list.lang] || LANG_META['zh-HK'];
  drawQrCard(
    canvas,
    payload.qrData,
    `默書小幫手 · ${langInfo.label} · ${list.items.length} items`,
    list.title,
    'Scan in Dictation Buddy → Scan & OCR to import offline'
  );
  return payload;
}

/**
 * Generate a warm stationery Sync-All QR card for transferring all lists between Web & PWA.
 */
export async function renderBundleShareCardCanvas(canvas, lists) {
  const payload = await encodeBundlePayload(lists);
  const totalItems = lists.reduce((sum, l) => sum + (l.items?.length || 0), 0);
  drawQrCard(
    canvas,
    payload.qrData,
    `Dictation Buddy · Sync All (${lists.length} lists · ${totalItems} items)`,
    'All Word Lists Sync',
    'Scan inside installed PWA to sync all lists offline'
  );
  return payload;
}

/**
 * Decode a QR code from an uploaded Image File completely locally via jsQR.
 */
export function scanQrFromImageFile(file) {
  return new Promise((resolve, reject) => {
    if (typeof window.jsQR !== 'function') {
      return reject(new Error('Offline QR decoder not loaded'));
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
        reject(new Error('No clear QR code found in the selected image.'));
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to load the selected image file.'));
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
      throw new Error('Camera access unavailable — please use "Upload QR Image" instead.');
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
