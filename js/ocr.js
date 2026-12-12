/**
 * Dictation Buddy · High-Contrast Photo Enhancement & Tesseract.js Bilingual OCR
 * Preprocesses worksheet/textbook photos in-browser (grayscale, contrast stretch,
 * unsharp mask, Otsu/manual binarization) and runs chi_tra + eng OCR.
 */

export const OCR_PRESETS = {
  'high-contrast': {
    label: '高對比白底黑字',
    grayscale: true,
    contrast: 55,
    brightness: 15,
    threshold: 1, // 1 = Auto Otsu
    sharpen: true,
  },
  textbook: {
    label: '教科書銳利增強',
    grayscale: true,
    contrast: 45,
    brightness: 10,
    threshold: 0, // Off (preserves complex Traditional Chinese stroke anti-aliasing)
    sharpen: true,
  },
  grayscale: {
    label: '柔光灰階去黃',
    grayscale: true,
    contrast: 20,
    brightness: 10,
    threshold: 0,
    sharpen: false,
  },
  original: {
    label: '保留原圖',
    grayscale: false,
    contrast: 0,
    brightness: 0,
    threshold: 0,
    sharpen: false,
  },
};

/**
 * Compute Otsu's optimal global binarization threshold for a grayscale luminance buffer.
 */
function computeOtsuThreshold(gray) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i += 1) {
    hist[gray[i]] += 1;
  }

  const total = gray.length;
  let sum = 0;
  for (let t = 0; t < 256; t += 1) sum += t * hist[t];

  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let threshold = 148;

  for (let t = 0; t < 256; t += 1) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;

    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const betweenVar = wB * wF * (mB - mF) * (mB - mF);
    if (betweenVar > maxVar) {
      maxVar = betweenVar;
      threshold = t;
    }
  }
  return threshold;
}

/**
 * Fast 3x3 sharpening kernel on single-channel grayscale array.
 */
function sharpenGrayBuffer(src, width, height) {
  const out = new Uint8ClampedArray(src.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = y * width + x;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        out[idx] = src[idx];
        continue;
      }
      // Mild unsharp mask: 5*center - neighbors
      const v =
        5 * src[idx] -
        src[idx - 1] -
        src[idx + 1] -
        src[idx - width] -
        src[idx + width];
      out[idx] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
  }
  return out;
}

/**
 * Render source image onto target canvas with rotation, smart OCR scaling,
 * and high-contrast document enhancement.
 */
export function renderEnhancedImage(canvas, sourceImg, options = {}) {
  const {
    rotation = 0,
    grayscale = true,
    contrast = 55,
    brightness = 15,
    threshold = 1,
    sharpen = true,
    showOriginal = false,
  } = options;

  const isQuarterTurn = rotation % 180 !== 0;
  const rawW = isQuarterTurn ? sourceImg.naturalHeight : sourceImg.naturalWidth;
  const rawH = isQuarterTurn ? sourceImg.naturalWidth : sourceImg.naturalHeight;

  // Smart scaling for Tesseract accuracy: upscale tiny photos, cap giant camera photos
  const maxDim = 1850;
  const minWidth = 960;
  let scale = 1;
  if (Math.max(rawW, rawH) > maxDim) {
    scale = maxDim / Math.max(rawW, rawH);
  } else if (rawW < minWidth && Math.max(rawW, rawH) * (minWidth / rawW) <= maxDim) {
    scale = Math.min(2, minWidth / rawW);
  }

  const w = Math.max(1, Math.round(rawW * scale));
  const h = Math.max(1, Math.round(rawH * scale));
  canvas.width = w;
  canvas.height = h;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.save();
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);
  ctx.translate(w / 2, h / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  const drawW = isQuarterTurn ? h : w;
  const drawH = isQuarterTurn ? w : h;
  ctx.drawImage(sourceImg, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();

  if (showOriginal || (!grayscale && contrast === 0 && brightness === 0 && threshold === 0 && !sharpen)) {
    return { width: w, height: h, computedThreshold: 0 };
  }

  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;
  const pixelCount = w * h;

  // Contrast factor (-100..+150 mapped cleanly)
  const cVal = Number(contrast) || 0;
  const bVal = Number(brightness) || 0;
  const factor = (259 * (cVal * 1.45 + 255)) / (255 * (259 - Math.min(250, cVal * 1.45)));

  if (grayscale) {
    // 1. Luminance + percentile stretch to eliminate warm/yellow lighting cast
    let gray = new Uint8ClampedArray(pixelCount);
    const hist = new Uint32Array(256);
    for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
      const lum = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
      gray[p] = lum;
      hist[lum] += 1;
    }

    // Find 2% low and 97% high bounds to stretch paper white cleanly
    let low = 0;
    let high = 255;
    let acc = 0;
    const lowTarget = pixelCount * 0.02;
    const highTarget = pixelCount * 0.97;
    for (let t = 0; t < 256; t += 1) {
      acc += hist[t];
      if (acc <= lowTarget) low = t;
      if (acc <= highTarget) high = t;
    }
    const span = Math.max(24, high - low);

    for (let p = 0; p < pixelCount; p += 1) {
      // Normalize paper white + apply user contrast & brightness
      let v = ((gray[p] - low) / span) * 255;
      v = factor * (v - 128) + 128 + bVal;
      gray[p] = v < 0 ? 0 : v > 255 ? 255 : v;
    }

    // 2. Optional sharpening
    if (sharpen) {
      gray = sharpenGrayBuffer(gray, w, h);
    }

    // 3. Optional binarization (1 = Auto Otsu, >1 = Manual)
    let usedThreshold = 0;
    if (threshold === 1) {
      usedThreshold = computeOtsuThreshold(gray);
    } else if (threshold > 1) {
      usedThreshold = threshold;
    }

    if (usedThreshold > 0) {
      // Soft-edge high-contrast binarization keeps stroke edges cleaner than naive hard clip
      const softBand = 14;
      for (let i = 0, p = 0; p < pixelCount; i += 4, p += 1) {
        const g = gray[p];
        let outVal;
        if (g <= usedThreshold - softBand) {
          outVal = 0;
        } else if (g >= usedThreshold + softBand) {
          outVal = 255;
        } else {
          outVal = Math.round(((g - (usedThreshold - softBand)) / (softBand * 2)) * 255);
        }
        data[i] = outVal;
        data[i + 1] = outVal;
        data[i + 2] = outVal;
        data[i + 3] = 255;
      }
    } else {
      for (let i = 0, p = 0; p < pixelCount; i += 4, p += 1) {
        const g = gray[p];
        data[i] = g;
        data[i + 1] = g;
        data[i + 2] = g;
        data[i + 3] = 255;
      }
    }

    ctx.putImageData(imgData, 0, 0);
    return { width: w, height: h, computedThreshold: usedThreshold };
  }

  // Color contrast/brightness adjustment
  for (let i = 0; i < data.length; i += 4) {
    data[i] = Math.min(255, Math.max(0, factor * (data[i] - 128) + 128 + bVal));
    data[i + 1] = Math.min(255, Math.max(0, factor * (data[i + 1] - 128) + 128 + bVal));
    data[i + 2] = Math.min(255, Math.max(0, factor * (data[i + 2] - 128) + 128 + bVal));
  }
  ctx.putImageData(imgData, 0, 0);
  return { width: w, height: h, computedThreshold: 0 };
}

/**
 * Clean OCR output tailored for Traditional Chinese + English Hong Kong dictation sheets.
 */
export function postProcessOcrText(rawText, { splitMode = 'lines', stripNumbers = true } = {}) {
  let text = String(rawText || '').replace(/\r\n/g, '\n');

  // Remove spurious spaces Tesseract inserts between CJK characters & fullwidth punctuation
  const cjk = '[\\u4e00-\\u9fff\\u3000-\\u303f\\uff00-\\uffef]';
  const cjkSpaceRe = new RegExp(`(${cjk})[ \\t]+(?=${cjk})`, 'g');
  // Apply twice to catch alternating single-char gaps
  text = text.replace(cjkSpaceRe, '$1').replace(cjkSpaceRe, '$1');

  // Clean stray spaces right before/after Chinese punctuation
  text = text
    .replace(/[ \t]+([，。？！、：；」』》）])/g, '$1')
    .replace(/([「『《（])[ \t]+/g, '$1');

  let lines = text
    .split('\n')
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trim())
    .filter(Boolean);

  if (stripNumbers) {
    lines = lines
      .map((line) =>
        line.replace(/^(?:\(?\d{1,2}\)?[.)、:：]\s*|[①-⑳]\s*|[一二三四五六七八九十]+[、.．]\s*)/, '').trim()
      )
      .filter(Boolean);
  }

  if (splitMode === 'paragraph') {
    const joined = lines.join('');
    return joined ? [joined] : [];
  }

  if (splitMode === 'sentences') {
    const joined = lines.join(' ');
    const sentences = joined
      .split(/(?<=[。？！?!])\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    return sentences;
  }

  return lines;
}

const STATUS_LABELS = {
  'loading tesseract core': '正在載入 Tesseract 核心引擎...',
  'initializing tesseract': '正在初始化 OCR 引擎...',
  'loading language traineddata': '正在下載／讀取繁英雙語模型（首次需數秒）...',
  'initializing api': '正在啟動辨識模組...',
  'recognizing text': '正在辨識相片中的文字...',
};

/**
 * Run Tesseract.js v5 OCR on the enhanced canvas.
 */
export async function runBilingualOcr(canvas, langSpec = 'chi_tra+eng', onProgress = null) {
  if (!window.Tesseract || typeof window.Tesseract.createWorker !== 'function') {
    throw new Error('Tesseract.js 模組尚未載入，請稍後再試或檢查網絡連線。');
  }

  const langs = langSpec.includes('+') ? langSpec.split('+') : langSpec;
  const workerPath = new URL('./vendor/tesseract-worker.min.js', window.location.href).href;

  const worker = await window.Tesseract.createWorker(langs, 1, {
    workerPath,
    logger: (m) => {
      if (!onProgress) return;
      const statusText = STATUS_LABELS[m.status] || `處理中：${m.status || ''}`;
      const pct = typeof m.progress === 'number' ? Math.round(m.progress * 100) : 0;
      onProgress({ statusText, progress: pct, rawStatus: m.status });
    },
  });

  try {
    const result = await worker.recognize(canvas);
    return {
      text: result?.data?.text || '',
      confidence: Math.round(result?.data?.confidence || 0),
    };
  } finally {
    await worker.terminate();
  }
}
