import { dataUrlToUint8Array } from './ocr-startup.ts';

export interface PreprocessConfig {
  /** 识别输入图的长边上限 */
  maxEdge: number;
  /** 低分辨率小图自动放大的目标长边下限（默认 1600，最大放大 1.8x） */
  minEdge?: number;
  /** 周围白边留白像素（默认 16，防止贴边单词被 Tesseract LSTM 裁掉） */
  pad?: number;
  grayscale: boolean;
}

export interface PreprocessGeometry {
  contentWidth: number;
  contentHeight: number;
  padding: number;
  width: number;
  height: number;
  scale: number;
}

export interface PreprocessOutput {
  canvas: HTMLCanvasElement;
  imageBytes?: Uint8Array;
  /** 彩色绘本/多插图页附带的自然灰度图，用于快速互补 PSM 3 扫描 */
  secondaryImageBytes?: Uint8Array;
  contentBounds: {
    offsetX: number;
    offsetY: number;
    width: number;
    height: number;
  };
  width: number;
  height: number;
  /** 输出图有效内容相对原图的比例 */
  scale: number;
  elapsedMs: number;
}

const DEFAULT_MIN_EDGE = 1600;
const MAX_UPSCALE = 1.8;
const DEFAULT_PAD = 16;

export function computePreprocessGeometry(
  naturalWidth: number,
  naturalHeight: number,
  config: PreprocessConfig,
): PreprocessGeometry {
  const longEdge = Math.max(naturalWidth, naturalHeight);
  const minEdge = config.minEdge ?? Math.min(DEFAULT_MIN_EDGE, config.maxEdge);
  const scale =
    longEdge < minEdge
      ? Math.min(MAX_UPSCALE, minEdge / longEdge, config.maxEdge / longEdge)
      : Math.min(1, config.maxEdge / longEdge);

  const contentWidth = Math.max(1, Math.round(naturalWidth * scale));
  const contentHeight = Math.max(1, Math.round(naturalHeight * scale));
  const padding = config.pad ?? DEFAULT_PAD;

  return {
    contentWidth,
    contentHeight,
    padding,
    width: contentWidth + padding * 2,
    height: contentHeight + padding * 2,
    scale,
  };
}

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

/**
 * 64-bin 亮度分位数辅助：O(n + 64) 无排序快速估算局部背景亮度区间。
 */
function quantileFromHist(hist: Int32Array, total: number, q: number): number {
  const target = Math.max(1, Math.ceil(total * q));
  let acc = 0;
  for (let b = 0; b < 64; b += 1) {
    acc += hist[b]!;
    if (acc >= target) return b * 4 + 2;
  }
  return 255;
}

/**
 * 针对儿童绘本、试卷拍照与特殊字体（阴影不均、彩色字、反白标题条、描边艺术字、深色桌边）的
 * 局部背景色差归一化增强。
 *
 * 原理：
 * 1. 下采样至 ~140px 网格并用无排序 64-bin 直方图估计每个区域的局部背景 RGB：
 *    - 浅色纸面 / 彩色卡片 / 粗体艺术字 / 描边字：取大窗 [P75..P95] 均值作为背景，彻底消除阴影与字间灰晕；
 *    - 嵌入式深色反白标题条（白字配深蓝/深红底）：取小窗均匀深色底色 [P15..P65] 作为背景；
 *    - 整页深色反白卡片或深色木桌边：取大窗深色簇 [P10..P35] 作为背景（桌边色差为 0 直接变白，白字色差极大变纯黑）。
 * 2. 以像素与局部背景的 RGB 最大通道差 + 亮度差统一提取字迹，再按局部可用对比度自适应拉伸。
 * 3. 对放大后的拍照低对比度小字补一层轻量 3x3 锐化。
 */
export function enhanceImagePixels(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  options?: { upscaled?: boolean },
): void {
  if (width < 4 || height < 4) return;

  const ds = Math.max(8, Math.round(Math.max(width, height) / 140));
  const sw = Math.max(8, Math.floor(width / ds));
  const sh = Math.max(8, Math.floor(height / ds));
  const smallCount = sw * sh;

  const smallR = new Float32Array(smallCount);
  const smallG = new Float32Array(smallCount);
  const smallB = new Float32Array(smallCount);
  const smallL = new Float32Array(smallCount);

  // 1. 盒式下采样至 sw x sh（快速抗混叠）
  for (let sy = 0; sy < sh; sy += 1) {
    const y0 = Math.floor((sy * height) / sh);
    const y1 = Math.max(y0 + 1, Math.floor(((sy + 1) * height) / sh));
    for (let sx = 0; sx < sw; sx += 1) {
      const x0 = Math.floor((sx * width) / sw);
      const x1 = Math.max(x0 + 1, Math.floor(((sx + 1) * width) / sw));
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let cnt = 0;
      const stepY = Math.max(1, (y1 - y0) >> 1);
      const stepX = Math.max(1, (x1 - x0) >> 1);
      for (let y = y0; y < y1; y += stepY) {
        const rowOff = y * width;
        for (let x = x0; x < x1; x += stepX) {
          const idx = (rowOff + x) << 2;
          rSum += pixels[idx]!;
          gSum += pixels[idx + 1]!;
          bSum += pixels[idx + 2]!;
          cnt += 1;
        }
      }
      const inv = 1 / (cnt || 1);
      const r = rSum * inv;
      const g = gSum * inv;
      const b = bSum * inv;
      const sIdx = sy * sw + sx;
      smallR[sIdx] = r;
      smallG[sIdx] = g;
      smallB[sIdx] = b;
      smallL[sIdx] = 0.299 * r + 0.587 * g + 0.114 * b;
    }
  }

  // 2. 估计每个网格单元的局部背景 RGB（双尺度：小窗识别嵌入式深色反白条，大窗稳健处理粗体/阴影/桌边）
  const bgR = new Float32Array(smallCount);
  const bgG = new Float32Array(smallCount);
  const bgB = new Float32Array(smallCount);
  const hist = new Int32Array(64);
  const rDark = 3;
  const rLarge = 6;

  for (let sy = 0; sy < sh; sy += 1) {
    const y0d = Math.max(0, sy - rDark);
    const y1d = Math.min(sh - 1, sy + rDark);
    const y0l = Math.max(0, sy - rLarge);
    const y1l = Math.min(sh - 1, sy + rLarge);

    for (let sx = 0; sx < sw; sx += 1) {
      const sIdx = sy * sw + sx;
      const x0d = Math.max(0, sx - rDark);
      const x1d = Math.min(sw - 1, sx + rDark);

      // 小窗检测嵌入式深色反白标题条（均匀深色底 + 高亮白字）
      hist.fill(0);
      let dTotal = 0;
      for (let yy = y0d; yy <= y1d; yy += 1) {
        const rowOff = yy * sw;
        for (let xx = x0d; xx <= x1d; xx += 1) {
          const bin = Math.min(63, smallL[rowOff + xx]! >> 2);
          hist[bin] = hist[bin]! + 1;
          dTotal += 1;
        }
      }
      const dp10 = quantileFromHist(hist, dTotal, 0.1);
      const dp45 = quantileFromHist(hist, dTotal, 0.45);
      const dp55 = quantileFromHist(hist, dTotal, 0.55);
      const dp98 = quantileFromHist(hist, dTotal, 0.98);

      if (dp55 < 145 && dp45 - dp10 <= 36 && dp98 - dp55 >= 42) {
        const lo = dp10 - 4;
        const hi = dp45 + 4;
        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let cnt = 0;
        for (let yy = y0d; yy <= y1d; yy += 1) {
          const rowOff = yy * sw;
          for (let xx = x0d; xx <= x1d; xx += 1) {
            const p = rowOff + xx;
            const lv = smallL[p]!;
            if (lv >= lo && lv <= hi) {
              rSum += smallR[p]!;
              gSum += smallG[p]!;
              bSum += smallB[p]!;
              cnt += 1;
            }
          }
        }
        const inv = 1 / (cnt || 1);
        bgR[sIdx] = cnt ? rSum * inv : smallR[sIdx]!;
        bgG[sIdx] = cnt ? gSum * inv : smallG[sIdx]!;
        bgB[sIdx] = cnt ? bSum * inv : smallB[sIdx]!;
        continue;
      }

      // 大窗（步长 2 采样，~49 点覆盖 160px+ 范围）
      const x0l = Math.max(0, sx - rLarge);
      const x1l = Math.min(sw - 1, sx + rLarge);
      hist.fill(0);
      let lTotal = 0;
      for (let yy = y0l; yy <= y1l; yy += 2) {
        const rowOff = yy * sw;
        for (let xx = x0l; xx <= x1l; xx += 2) {
          const bin = Math.min(63, smallL[rowOff + xx]! >> 2);
          hist[bin] = hist[bin]! + 1;
          lTotal += 1;
        }
      }

      const p50 = quantileFromHist(hist, lTotal, 0.5);
      const lo = p50 < 130 ? quantileFromHist(hist, lTotal, 0.1) - 4 : quantileFromHist(hist, lTotal, 0.75) - 4;
      const hi = p50 < 130 ? quantileFromHist(hist, lTotal, 0.35) + 4 : quantileFromHist(hist, lTotal, 0.95) + 4;

      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let cnt = 0;
      for (let yy = y0l; yy <= y1l; yy += 2) {
        const rowOff = yy * sw;
        for (let xx = x0l; xx <= x1l; xx += 2) {
          const p = rowOff + xx;
          const lv = smallL[p]!;
          if (lv >= lo && lv <= hi) {
            rSum += smallR[p]!;
            gSum += smallG[p]!;
            bSum += smallB[p]!;
            cnt += 1;
          }
        }
      }
      const inv = 1 / (cnt || 1);
      bgR[sIdx] = cnt ? rSum * inv : smallR[sIdx]!;
      bgG[sIdx] = cnt ? gSum * inv : smallG[sIdx]!;
      bgB[sIdx] = cnt ? bSum * inv : smallB[sIdx]!;
    }
  }

  // 3. 快速子采样探测本页是否为干净高对比数字图（决定噪声门限与拉伸强度）
  const bgLHist = new Int32Array(64);
  const strHist = new Int32Array(64);
  let probeTotal = 0;
  const scaleX = (sw - 1) / Math.max(1, width - 1);
  const scaleY = (sh - 1) / Math.max(1, height - 1);

  for (let y = 0; y < height; y += 4) {
    const fy = y * scaleY;
    const iy = Math.min(sh - 1, Math.round(fy));
    const sRow = iy * sw;
    const pRow = y * width;
    for (let x = 0; x < width; x += 4) {
      const ix = Math.min(sw - 1, Math.round(x * scaleX));
      const sIdx = sRow + ix;
      const bR = bgR[sIdx]!;
      const bG = bgG[sIdx]!;
      const bB = bgB[sIdx]!;
      const bL = 0.299 * bR + 0.587 * bG + 0.114 * bB;

      const idx = (pRow + x) << 2;
      const r = pixels[idx]!;
      const g = pixels[idx + 1]!;
      const b = pixels[idx + 2]!;
      const dr = Math.abs(r - bR);
      const dg = Math.abs(g - bG);
      const db = Math.abs(b - bB);
      const maxDiff = dr > dg ? (dr > db ? dr : db) : dg > db ? dg : db;
      const lumaDiff = Math.abs(0.299 * r + 0.587 * g + 0.114 * b - bL);
      const strength = lumaDiff > 0.92 * maxDiff ? lumaDiff : 0.92 * maxDiff;

      bgLHist[Math.min(63, bL >> 2)] = bgLHist[Math.min(63, bL >> 2)]! + 1;
      strHist[Math.min(63, strength >> 2)] = strHist[Math.min(63, strength >> 2)]! + 1;
      probeTotal += 1;
    }
  }

  const medianBgL = quantileFromHist(bgLHist, probeTotal, 0.5);
  const p99Strength = quantileFromHist(strHist, probeTotal, 0.992);
  const isCleanHighContrast = medianBgL > 235 && p99Strength > 185;

  const noiseFloor = isCleanHighContrast ? 8 : 12;
  const contrastFactor = isCleanHighContrast ? 0.82 : 0.62;

  // 4. 双线性插值局部背景并逐像素输出归一化灰度
  const needSharpen = Boolean(options?.upscaled) && !isCleanHighContrast;
  const grayBuf = needSharpen ? new Uint8Array(width * height) : null;

  for (let y = 0; y < height; y += 1) {
    const fy = y * scaleY;
    const y0 = Math.floor(fy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const wy = fy - y0;
    const wy0 = 1 - wy;
    const row0 = y0 * sw;
    const row1 = y1 * sw;
    const pRow = y * width;

    for (let x = 0; x < width; x += 1) {
      const fx = x * scaleX;
      const x0 = Math.floor(fx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const wx = fx - x0;
      const wx0 = 1 - wx;

      const i00 = row0 + x0;
      const i10 = row0 + x1;
      const i01 = row1 + x0;
      const i11 = row1 + x1;

      const w00 = wx0 * wy0;
      const w10 = wx * wy0;
      const w01 = wx0 * wy;
      const w11 = wx * wy;

      const bR = bgR[i00]! * w00 + bgR[i10]! * w10 + bgR[i01]! * w01 + bgR[i11]! * w11;
      const bG = bgG[i00]! * w00 + bgG[i10]! * w10 + bgG[i01]! * w01 + bgG[i11]! * w11;
      const bB = bgB[i00]! * w00 + bgB[i10]! * w10 + bgB[i01]! * w01 + bgB[i11]! * w11;
      const bL = 0.299 * bR + 0.587 * bG + 0.114 * bB;

      const pPos = pRow + x;
      const idx = pPos << 2;
      const r = pixels[idx]!;
      const g = pixels[idx + 1]!;
      const b = pixels[idx + 2]!;

      const dr = Math.abs(r - bR);
      const dg = Math.abs(g - bG);
      const db = Math.abs(b - bB);
      const maxDiff = dr > dg ? (dr > db ? dr : db) : dg > db ? dg : db;
      const lumaDiff = Math.abs(0.299 * r + 0.587 * g + 0.114 * b - bL);
      const strength = lumaDiff > 0.92 * maxDiff ? lumaDiff : 0.92 * maxDiff;

      let avail = bL > 255 - bL ? bL : 255 - bL;
      if (avail < 90) avail = 90;
      else if (avail > 245) avail = 245;

      let normInk = (strength - noiseFloor) / (avail * contrastFactor);
      if (normInk <= 0) normInk = 0;
      else if (normInk >= 1) normInk = 1;

      const out = clampByte((1 - normInk) * 255);
      if (grayBuf) {
        grayBuf[pPos] = out;
      } else {
        pixels[idx] = out;
        pixels[idx + 1] = out;
        pixels[idx + 2] = out;
      }
    }
  }

  // 5. 低清放大图轻量 3x3 锐化，拉清笔画边缘
  if (grayBuf) {
    for (let y = 0; y < height; y += 1) {
      const yPrev = y > 0 ? y - 1 : 0;
      const yNext = y + 1 < height ? y + 1 : height - 1;
      const rPrev = yPrev * width;
      const rCur = y * width;
      const rNext = yNext * width;
      for (let x = 0; x < width; x += 1) {
        const xPrev = x > 0 ? x - 1 : 0;
        const xNext = x + 1 < width ? x + 1 : width - 1;
        const c = grayBuf[rCur + x]!;
        const blur =
          (grayBuf[rPrev + xPrev]! +
            grayBuf[rPrev + x]! * 2 +
            grayBuf[rPrev + xNext]! +
            grayBuf[rCur + xPrev]! * 2 +
            c * 4 +
            grayBuf[rCur + xNext]! * 2 +
            grayBuf[rNext + xPrev]! +
            grayBuf[rNext + x]! * 2 +
            grayBuf[rNext + xNext]!) >>
          4;
        const diff = c - blur;
        const sharp = Math.abs(diff) > 5 ? clampByte(c + diff * 0.75) : c;
        const idx = (rCur + x) << 2;
        pixels[idx] = sharp;
        pixels[idx + 1] = sharp;
        pixels[idx + 2] = sharp;
      }
    }
  }
}

/**
 * 快速检测是否为色彩丰富/多插图的绘本页（抽样检查高饱和像素占比 > 7%）。
 * 纯黑白试卷返回 false，零额外耗时；彩色绘本返回 true，触发辅助自然灰度 + PSM 3 互补扫描。
 */
export function detectIllustratedPage(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): boolean {
  if (width < 32 || height < 32) return false;
  let total = 0;
  let saturated = 0;
  for (let y = 0; y < height; y += 6) {
    const rowOff = y * width;
    for (let x = 0; x < width; x += 6) {
      const idx = (rowOff + x) << 2;
      const r = pixels[idx]!;
      const g = pixels[idx + 1]!;
      const b = pixels[idx + 2]!;
      const max = r > g ? (r > b ? r : b) : g > b ? g : b;
      const min = r < g ? (r < b ? r : b) : g < b ? g : b;
      if (max - min >= 42) saturated += 1;
      total += 1;
    }
  }
  return total > 0 && saturated / total >= 0.07;
}

/**
 * 温和自然灰度化（不做局部反白，保留对话框/插图自然明暗层次），用于绘本互补扫描。
 */
export function buildNaturalGrayscalePixels(src: Uint8ClampedArray): Uint8ClampedArray {
  const out = new Uint8ClampedArray(src.length);
  const hist = new Uint32Array(256);
  for (let i = 0; i < src.length; i += 4) {
    const g = (src[i]! * 77 + src[i + 1]! * 150 + src[i + 2]! * 29) >> 8;
    out[i] = g;
    out[i + 1] = g;
    out[i + 2] = g;
    out[i + 3] = 255;
    hist[g] = (hist[g] ?? 0) + 1;
  }

  const total = src.length >> 2;
  let acc = 0;
  let lo = 0;
  let hi = 255;
  for (let v = 0; v < 256; v += 1) {
    acc += hist[v]!;
    if (acc >= total * 0.01) {
      lo = v;
      break;
    }
  }
  acc = 0;
  for (let v = 0; v < 256; v += 1) {
    acc += hist[v]!;
    if (acc >= total * 0.97) {
      hi = v;
      break;
    }
  }
  if (hi - lo >= 36 && (lo > 12 || hi < 244)) {
    const span = hi - lo;
    for (let i = 0; i < out.length; i += 4) {
      const m = clampByte(((out[i]! - lo) * 255) / span);
      out[i] = m;
      out[i + 1] = m;
      out[i + 2] = m;
    }
  }
  return out;
}

export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(loadTimer);
      fn();
    };
    const loadTimer = setTimeout(() => {
      finish(() => reject(new Error('图片加载超时')));
    }, 10_000);

    img.onload = () => {
      if (typeof img.decode === 'function') {
        const decodeTimeout = new Promise<void>((res) => setTimeout(res, 1000));
        void Promise.race([img.decode().catch(() => undefined), decodeTimeout]).then(() => {
          finish(() => resolve(img));
        });
      } else {
        finish(() => resolve(img));
      }
    };
    img.onerror = () => finish(() => reject(new Error('图片加载失败')));
    img.src = url;
  });
}

function canvasToDataUrlBytes(canvas: HTMLCanvasElement, quality: number): Uint8Array | undefined {
  try {
    return dataUrlToUint8Array(canvas.toDataURL('image/jpeg', quality));
  } catch {
    return undefined;
  }
}

function canvasToJpegBytes(canvas: HTMLCanvasElement, quality = 0.94): Promise<Uint8Array | undefined> {
  if (typeof canvas.toBlob !== 'function') {
    return Promise.resolve(canvasToDataUrlBytes(canvas, quality));
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: Uint8Array | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value ?? canvasToDataUrlBytes(canvas, quality));
    };
    const timer = setTimeout(() => finish(undefined), 1500);

    try {
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            finish(undefined);
            return;
          }
          if (typeof blob.arrayBuffer === 'function') {
            void blob
              .arrayBuffer()
              .then((buffer) => finish(new Uint8Array(buffer)))
              .catch(() => finish(undefined));
          } else {
            finish(undefined);
          }
        },
        'image/jpeg',
        quality,
      );
    } catch {
      finish(undefined);
    }
  });
}

export async function preprocess(
  img: HTMLImageElement,
  config: PreprocessConfig,
): Promise<PreprocessOutput> {
  const started = performance.now();
  const naturalWidth = img.naturalWidth;
  const naturalHeight = img.naturalHeight;

  if (naturalWidth === 0 || naturalHeight === 0) {
    throw new Error('图片尺寸为 0，无法识别');
  }

  const geo = computePreprocessGeometry(naturalWidth, naturalHeight, config);

  const canvas = document.createElement('canvas');
  canvas.width = geo.width;
  canvas.height = geo.height;

  const ctx = canvas.getContext('2d', { willReadFrequently: config.grayscale });
  if (!ctx) throw new Error('无法创建 canvas 绘图上下文');

  // 先铺纯白底，确保外圈白边不受原图边缘干扰
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, geo.width, geo.height);

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, geo.padding, geo.padding, geo.contentWidth, geo.contentHeight);

  let secondaryImageBytes: Uint8Array | undefined;

  if (config.grayscale) {
    // 仅对内容区域做局部背景归一化，防止白边污染深色反白卡片的边缘估计
    const imageData = ctx.getImageData(geo.padding, geo.padding, geo.contentWidth, geo.contentHeight);
    const illustrated = detectIllustratedPage(imageData.data, geo.contentWidth, geo.contentHeight);
    let naturalPixels: Uint8ClampedArray | null = null;
    if (illustrated) {
      naturalPixels = buildNaturalGrayscalePixels(imageData.data);
    }

    enhanceImagePixels(imageData.data, geo.contentWidth, geo.contentHeight, {
      upscaled: geo.scale > 1.15,
    });
    ctx.putImageData(imageData, geo.padding, geo.padding);

    if (naturalPixels) {
      const secCanvas = document.createElement('canvas');
      secCanvas.width = geo.width;
      secCanvas.height = geo.height;
      const secCtx = secCanvas.getContext('2d');
      if (secCtx) {
        secCtx.fillStyle = '#ffffff';
        secCtx.fillRect(0, 0, geo.width, geo.height);
        const secData = secCtx.createImageData(geo.contentWidth, geo.contentHeight);
        secData.data.set(naturalPixels);
        secCtx.putImageData(secData, geo.padding, geo.padding);
        secondaryImageBytes = await canvasToJpegBytes(secCanvas, 0.94);
      }
    }
  }

  const imageBytes = await canvasToJpegBytes(canvas, 0.94);

  return {
    canvas,
    imageBytes,
    secondaryImageBytes,
    width: geo.width,
    height: geo.height,
    contentBounds: {
      offsetX: geo.padding,
      offsetY: geo.padding,
      width: geo.contentWidth,
      height: geo.contentHeight,
    },
    scale: geo.scale,
    elapsedMs: performance.now() - started,
  };
}

/** 给云端复核用的整页 JPEG（彩色、限长边、有损压缩），避免把原图原样上传 */
export function toJpegDataUrl(img: HTMLImageElement, maxEdge: number, quality = 0.85): string {
  const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.naturalWidth * scale);
  canvas.height = Math.round(img.naturalHeight * scale);

  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建 canvas 绘图上下文');

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  return canvas.toDataURL('image/jpeg', quality);
}
