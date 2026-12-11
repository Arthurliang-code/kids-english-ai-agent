import type { OcrLine, OcrResult, OcrWord, PixelBox } from '@kea/shared-types';
import type { OcrEngine, OcrEngineProgress, OcrEngineRun, OcrInput } from '../../core/types';
import { bboxToNormalizedQuad } from '../../../domain/ocr-postprocess';
import { splitRawOcrToken } from '../../../domain/text';
import {
  buildCoreMirrorUrls,
  buildTrainedDataMirrorUrls,
  checkOcrRuntimeSupport,
  dataUrlToUint8Array,
  fetchOcrAssetWithMirrors,
  gunzipBytes,
  selectCoreCandidates,
} from './ocr-startup';

interface RawRecognizeWord {
  text: string;
  confidence: number;
  bbox: PixelBox;
}

interface RawRecognizeLine {
  text: string;
  confidence: number;
  bbox: PixelBox;
  words: RawRecognizeWord[];
}

interface RawRecognizeBlock {
  paragraphs: {
    lines: RawRecognizeLine[];
  }[];
}

interface RawRecognizeData {
  text: string;
  blocks: RawRecognizeBlock[] | null;
  version: string;
}

interface DirectTessBaseApi {
  Init: (dataPath: string | null, lang: string, oem: number) => number;
  SetVariable: (key: string, value: string) => void;
  SetImageFile: (exif: number, angle: number) => number;
  Recognize: (monitor: null) => number;
  GetUTF8Text: () => string;
  GetJSONText: () => string;
  Version: () => string;
  End: () => void;
}

interface DirectTessModule {
  FS: {
    writeFile: (path: string, data: Uint8Array) => void;
    unlink?: (path: string) => void;
  };
  TessBaseAPI: new () => DirectTessBaseApi;
}

type TesseractCoreFactory = (options?: {
  TesseractProgress?: (percent: number) => void;
}) => Promise<DirectTessModule>;

interface DirectCoreSession {
  tessModule: DirectTessModule;
  api: DirectTessBaseApi;
}

interface WorkerSession {
  runRecognize: (imageBytes: Uint8Array, timeoutMs: number, psm?: string) => Promise<RawRecognizeData>;
  terminate: () => void;
}

interface ZlibGlobal {
  Zlib?: {
    Gunzip?: new (bytes: Uint8Array) => { decompress: () => Uint8Array };
  };
}

/**
 * 多镜像直连 + 零网络独立 Worker / 主线程双模 OCR 引擎：
 * 1. 页面绕过 SW 自行通过多镜像（GitHub Pages -> fastly.jsdelivr -> gcore.jsdelivr）拉取并与 CacheStorage `kea-ocr-v5` 校验缓存；
 * 2. 将核心二进制与词模直接传入零网络请求的 `direct-worker.js` 执行，彻底规避 iPad WebKit 下 Worker `importScripts`/SW 拦截锁死；
 * 3. 若设备/PWA 受限导致 Worker 初始化超时或报错，复用内存里的同一份字节零重下直接回退到主线程 WASM 初始化，并保留全链路诊断信息。
 */
const ASSET_BASE = `${import.meta.env.BASE_URL}tesseract`;
const DIRECT_WORKER_INIT_TIMEOUT_MS = 15_000;
const DIRECT_MAIN_INIT_TIMEOUT_MS = 25_000;
const RECOGNIZE_TIMEOUT_MS = 30_000;
const SPARSE_TEXT_PSM = '11';
const AUTO_LAYOUT_PSM = '3';

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function toNormalizedQuad(
  box: PixelBox,
  width: number,
  height: number,
  contentBounds?: OcrInput['contentBounds'],
) {
  return bboxToNormalizedQuad(box, width, height, contentBounds);
}

function validateCoreBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 2_500_000) return false;
  const decoder = new TextDecoder();
  const head = decoder.decode(bytes.subarray(0, 512));
  const tail = decoder.decode(bytes.subarray(Math.max(0, bytes.byteLength - 512)));
  return head.includes('TesseractCore') && tail.includes('TesseractCore');
}

function injectClassicScript(src: string, timeoutMs: number, missingMessage: string): Promise<void> {
  if (typeof document === 'undefined') {
    return Promise.reject(new Error(missingMessage));
  }
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const script = document.createElement('script');
    script.src = src;
    script.async = true;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      script.remove();
      reject(new Error('OCR 脚本加载超时'));
    }, timeoutMs);

    script.onload = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };

    script.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      script.remove();
      reject(new Error(missingMessage));
    };

    (document.head ?? document.documentElement).appendChild(script);
  });
}

async function loadZlibGunzipFallback(bytes: Uint8Array): Promise<Uint8Array> {
  const g = globalThis as unknown as ZlibGlobal;
  if (typeof g.Zlib?.Gunzip !== 'function') {
    await injectClassicScript(`${ASSET_BASE}/gunzip.min.js`, 10_000, 'Gzip 兜底解压脚本加载失败');
  }
  const Gunzip = (globalThis as unknown as ZlibGlobal).Zlib?.Gunzip;
  if (typeof Gunzip !== 'function') {
    throw new Error('Gzip 兜底解压器不可用');
  }
  return new Gunzip(bytes).decompress();
}

async function loadCoreScriptFromBytes(
  coreBytes: Uint8Array,
  fallbackUrls: string[],
  timeoutMs: number,
): Promise<TesseractCoreFactory> {
  const g = globalThis as { TesseractCore?: TesseractCoreFactory };
  if (typeof g.TesseractCore === 'function') {
    return g.TesseractCore;
  }

  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof Blob !== 'undefined') {
    const blobUrl = URL.createObjectURL(new Blob([coreBytes as unknown as BlobPart], { type: 'application/javascript' }));
    try {
      await injectClassicScript(blobUrl, timeoutMs, 'Blob 内核脚本加载失败');
      if (typeof g.TesseractCore === 'function') {
        return g.TesseractCore;
      }
    } catch {
      // 回退到网络脚本或镜像脚本标签加载
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }

  for (const url of fallbackUrls) {
    try {
      await injectClassicScript(url, timeoutMs, 'OCR 内核脚本加载失败');
      if (typeof g.TesseractCore === 'function') {
        return g.TesseractCore;
      }
    } catch {
      // 尝试下一个镜像 URL
    }
  }

  throw new Error('OCR 主线程内核加载失败');
}

function resolveInputImageBytes(input: OcrInput): Uint8Array {
  const bytes =
    input.imageBytes ??
    (typeof input.canvas.toDataURL === 'function'
      ? dataUrlToUint8Array(input.canvas.toDataURL('image/jpeg', 0.88))
      : undefined);
  if (!bytes || bytes.byteLength === 0) {
    throw new Error('无法导出待识别照片数据');
  }
  return bytes;
}

export class TesseractEngine implements OcrEngine {
  readonly id = 'tesseract' as const;
  readonly label = 'Tesseract.js 7 · WASM';

  private workerSession: WorkerSession | null = null;
  private directSession: DirectCoreSession | null = null;
  private initPromise: Promise<void> | null = null;
  private progressListener: ((p: OcrEngineProgress) => void) | null = null;
  private generation = 0;

  warm(): Promise<void> {
    return this.ensureEngine().catch(() => undefined);
  }

  async run(
    input: OcrInput,
    onProgress?: (p: OcrEngineProgress) => void,
  ): Promise<OcrEngineRun> {
    this.progressListener = onProgress ?? null;
    try {
      let initMs = 0;
      if (!this.workerSession && !this.directSession) {
        const started = performance.now();
        await this.ensureEngine();
        initMs = performance.now() - started;
      } else {
        await this.ensureEngine();
      }

      if (!this.workerSession && !this.directSession) {
        throw new Error('OCR 引擎初始化失败');
      }

      const { width, height } = input.canvas;
      const contentBounds = input.contentBounds;
      const imageBytes = resolveInputImageBytes(input);
      const started = performance.now();
      let data: RawRecognizeData;
      let secondaryData: RawRecognizeData | null = null;
      try {
        if (this.workerSession) {
          data = await this.workerSession.runRecognize(imageBytes, RECOGNIZE_TIMEOUT_MS, SPARSE_TEXT_PSM);
          if (input.secondaryImageBytes) {
            try {
              secondaryData = await this.workerSession.runRecognize(
                input.secondaryImageBytes,
                Math.min(RECOGNIZE_TIMEOUT_MS, 12_000),
                AUTO_LAYOUT_PSM,
              );
            } catch {
              // 辅助互补扫描失败不影响主扫描结果
              secondaryData = null;
            }
          }
        } else {
          this.progressListener?.({ status: 'recognizing text', progress: 0 });
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          data = this.recognizeWithDirectSession(this.directSession!, imageBytes, SPARSE_TEXT_PSM);
          if (input.secondaryImageBytes) {
            try {
              secondaryData = this.recognizeWithDirectSession(
                this.directSession!,
                input.secondaryImageBytes,
                AUTO_LAYOUT_PSM,
              );
            } catch {
              secondaryData = null;
            }
          }
        }
      } catch (error) {
        await this.dispose();
        throw error;
      }
      const recognizeMs = performance.now() - started;

      const extractPass = (rawData: RawRecognizeData, linePrefix: string) => {
        const passWords: OcrWord[] = [];
        const passLines: OcrLine[] = [];
        let passFiltered = 0;

        for (const block of rawData.blocks ?? []) {
          for (const paragraph of block.paragraphs) {
            for (const line of paragraph.lines) {
              const lineId = `${linePrefix}${passLines.length}`;
              let indexInLine = 0;

              passLines.push({
                id: lineId,
                text: line.text,
                confidence: line.confidence / 100,
                quad: toNormalizedQuad(line.bbox, width, height, contentBounds),
              });

              for (let wi = 0; wi < line.words.length; wi += 1) {
                const word = line.words[wi]!;
                const nextWord = line.words[wi + 1];
                const conf = Math.max(0, Math.min(1, word.confidence / 100));
                const pieces = splitRawOcrToken(word.text, word.bbox, nextWord?.text, conf);

                if (pieces.length === 0) {
                  if (word.text.trim().length > 0) passFiltered += 1;
                  continue;
                }

                for (const piece of pieces) {
                  passWords.push({
                    id: `${lineId}-w${indexInLine}`,
                    text: piece.text,
                    rawText: piece.rawText,
                    confidence: conf,
                    quad: toNormalizedQuad(piece.bbox, width, height, contentBounds),
                    lineId,
                    indexInLine,
                    lexiconHit: false,
                    bbox: piece.bbox,
                  });
                  indexInLine += 1;
                }
              }
            }
          }
        }
        return { words: passWords, lines: passLines, filteredCount: passFiltered };
      };

      const primary = extractPass(data, 'l');
      const secondary = secondaryData ? extractPass(secondaryData, 's') : null;

      const result: OcrResult = {
        engine: this.id,
        engineVersion: data.version,
        words: primary.words,
        lines: primary.lines,
        ...(secondary ? { secondaryPass: { words: secondary.words, lines: secondary.lines } } : {}),
        rawText: data.text,
        image: { width, height },
        filteredCount: primary.filteredCount,
      };

      return { result, recognizeMs, initMs };
    } finally {
      if (this.progressListener === onProgress) {
        this.progressListener = null;
      }
    }
  }

  async dispose(): Promise<void> {
    this.generation += 1;
    this.progressListener = null;
    const workerSession = this.workerSession;
    this.workerSession = null;
    try {
      workerSession?.terminate();
    } catch {
      // 忽略 Worker 终止异常
    }
    const direct = this.directSession;
    this.directSession = null;
    try {
      direct?.api.End();
    } catch {
      // 忽略主线程实例释放异常
    }
    this.initPromise = null;
  }

  private recognizeWithDirectSession(
    session: DirectCoreSession,
    imageBytes: Uint8Array,
    psm = SPARSE_TEXT_PSM,
  ): RawRecognizeData {
    session.api.SetVariable('tessedit_pageseg_mode', psm);
    session.tessModule.FS.writeFile('/input', imageBytes);
    try {
      const setRes = session.api.SetImageFile(1, 0);
      if (setRes === 1) {
        throw new Error('OCR 引擎读取照片失败');
      }
      session.api.Recognize(null);
      const text = session.api.GetUTF8Text();
      const rawJson = session.api.GetJSONText();
      const parsed = JSON.parse(rawJson) as { blocks?: RawRecognizeBlock[] };
      const version = session.api.Version();
      this.progressListener?.({ status: 'recognizing text', progress: 1 });
      return {
        text,
        blocks: parsed.blocks ?? null,
        version,
      };
    } finally {
      try {
        session.tessModule.FS.unlink?.('/input');
      } catch {
        // 忽略临时文件清理异常
      }
    }
  }

  private async startDirectWorkerSession(
    coreBytes: Uint8Array,
    trainedData: Uint8Array,
    generation: number,
    timeoutMs: number,
  ): Promise<WorkerSession> {
    if (typeof Worker !== 'function') {
      throw new Error('no-worker-api');
    }

    const worker = new Worker(`${ASSET_BASE}/direct-worker.js?v=2`);
    let jobCounter = 0;
    let disposed = false;
    const pending = new Map<
      number,
      {
        resolve: (data: RawRecognizeData | undefined) => void;
        reject: (err: Error) => void;
        timer: ReturnType<typeof setTimeout>;
      }
    >();

    const failAll = (reason: string) => {
      for (const [jobId, entry] of pending.entries()) {
        clearTimeout(entry.timer);
        pending.delete(jobId);
        entry.reject(new Error(reason));
      }
    };

    const terminate = () => {
      if (disposed) return;
      disposed = true;
      failAll('OCR Worker 已终止');
      try {
        worker.terminate();
      } catch {
        // 忽略终止异常
      }
    };

    worker.addEventListener('message', (event: MessageEvent) => {
      const msg = event.data as
        | { type?: string; id?: number; status?: string; progress?: number; data?: RawRecognizeData; message?: string }
        | undefined;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'progress') {
        if (this.generation !== generation) return;
        this.progressListener?.({
          status: msg.status ?? 'recognizing text',
          progress: Math.max(0, Math.min(1, Number(msg.progress ?? 0))),
        });
        return;
      }
      if (typeof msg.id !== 'number') return;
      const entry = pending.get(msg.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(msg.id);
      if (msg.type === 'ok') {
        entry.resolve(msg.data);
      } else {
        entry.reject(new Error(msg.message || 'Worker 执行失败'));
      }
    });

    worker.addEventListener('error', (event: ErrorEvent) => {
      const detail = event.message ? event.message : 'Worker 脚本执行或通信异常';
      failAll(detail);
    });

    const callWorker = (payload: Record<string, unknown>, callTimeoutMs: number, timeoutMessage: string) => {
      if (disposed || this.generation !== generation) {
        return Promise.reject(new Error('OCR 引擎已释放'));
      }
      const id = ++jobCounter;
      return new Promise<RawRecognizeData | undefined>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(timeoutMessage));
        }, callTimeoutMs);
        pending.set(id, { resolve, reject, timer });
        try {
          // 故意不转移 ArrayBuffer 所有权，确保 Worker 失败时主线程仍可零重下接管
          worker.postMessage({ ...payload, id });
        } catch (err) {
          clearTimeout(timer);
          pending.delete(id);
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    };

    try {
      this.progressListener?.({ status: 'initializing tesseract', progress: 0 });
      await callWorker({ type: 'init', coreBytes, trainedData }, timeoutMs, 'Worker 初始化超时');
      return {
        runRecognize: async (imageBytes: Uint8Array, recTimeoutMs: number, psm = SPARSE_TEXT_PSM) => {
          const data = await callWorker({ type: 'recognize', imageBytes, psm }, recTimeoutMs, 'OCR 识别超时');
          if (!data) throw new Error('OCR Worker 未返回识别结果');
          return data;
        },
        terminate,
      };
    } catch (error) {
      terminate();
      throw error;
    }
  }

  private async initMainThreadSession(
    coreBytes: Uint8Array,
    fallbackCoreUrls: string[],
    trainedData: Uint8Array,
    generation: number,
  ): Promise<DirectCoreSession> {
    this.progressListener?.({ status: 'initializing tesseract', progress: 0 });
    const coreFactory = await loadCoreScriptFromBytes(
      coreBytes,
      fallbackCoreUrls,
      DIRECT_MAIN_INIT_TIMEOUT_MS,
    );
    if (this.generation !== generation) throw new Error('OCR 引擎已释放');

    const tessModule = await withTimeout(
      coreFactory({
        TesseractProgress: (percent: number) => {
          if (this.generation !== generation) return;
          this.progressListener?.({
            status: 'recognizing text',
            progress: Math.max(0, Math.min(1, (percent - 30) / 70)),
          });
        },
      }),
      DIRECT_MAIN_INIT_TIMEOUT_MS,
      'OCR 主线程内核初始化超时',
    );
    if (this.generation !== generation) throw new Error('OCR 引擎已释放');

    tessModule.FS.writeFile('./eng.traineddata', trainedData);
    this.progressListener?.({ status: 'initializing api', progress: 0 });
    const api = new tessModule.TessBaseAPI();
    const status = api.Init(null, 'eng', 1);
    if (status === -1) {
      api.End();
      throw new Error('TessBaseAPI.Init 返回 -1');
    }
    api.SetVariable('tessedit_pageseg_mode', SPARSE_TEXT_PSM);
    api.SetVariable('preserve_interword_spaces', '1');
    api.SetVariable('user_defined_dpi', '300');
    this.progressListener?.({ status: 'initializing api', progress: 1 });

    return { tessModule, api };
  }

  private ensureEngine(): Promise<void> {
    if (this.initPromise) return this.initPromise;

    const generation = this.generation;
    this.initPromise = (async () => {
      const support = checkOcrRuntimeSupport();
      if (!support.ok) {
        throw new Error(support.reason);
      }

      const candidates = selectCoreCandidates(ASSET_BASE);
      const primaryCoreUrl = candidates[0] ?? `${ASSET_BASE}/tesseract-core-lstm.wasm.js`;
      const coreFileName = primaryCoreUrl.split('/').pop() || 'tesseract-core-lstm.wasm.js';
      const coreMirrorUrls = buildCoreMirrorUrls(ASSET_BASE, coreFileName);

      this.progressListener?.({ status: 'loading tesseract core', progress: 0 });
      const coreAsset = await fetchOcrAssetWithMirrors({
        urls: coreMirrorUrls,
        cacheKey: primaryCoreUrl,
        minBytes: 2_500_000,
        validate: validateCoreBytes,
        timeoutMs: 20_000,
        onProgress: (ratio) => {
          if (this.generation !== generation) return;
          this.progressListener?.({ status: 'loading tesseract core', progress: ratio });
        },
      });
      if (this.generation !== generation) throw new Error('OCR 引擎已释放');

      this.progressListener?.({ status: 'loading language traineddata', progress: 0 });
      const trainedAsset = await fetchOcrAssetWithMirrors({
        urls: buildTrainedDataMirrorUrls(ASSET_BASE),
        cacheKey: `${ASSET_BASE}/tessdata/eng.traineddata.gz`,
        minBytes: 2_500_000,
        timeoutMs: 20_000,
        onProgress: (ratio) => {
          if (this.generation !== generation) return;
          this.progressListener?.({ status: 'loading language traineddata', progress: ratio * 0.85 });
        },
      });
      if (this.generation !== generation) throw new Error('OCR 引擎已释放');

      const trainedData = await gunzipBytes(trainedAsset.bytes, 12_000, {
        fallbackGunzip: loadZlibGunzipFallback,
      });
      if (trainedData.byteLength < 4_000_000) {
        throw new Error(`OCR 词模解压体积异常 (${trainedData.byteLength}B)`);
      }
      if (this.generation !== generation) throw new Error('OCR 引擎已释放');
      this.progressListener?.({ status: 'loading language traineddata', progress: 1 });

      const diagTrace: string[] = [];

      if (typeof Worker === 'function') {
        try {
          const session = await this.startDirectWorkerSession(
            coreAsset.bytes,
            trainedData,
            generation,
            DIRECT_WORKER_INIT_TIMEOUT_MS,
          );
          if (this.generation !== generation) {
            session.terminate();
            throw new Error('OCR 引擎已释放');
          }
          this.workerSession = session;
          return;
        } catch (workerErr) {
          const msg = workerErr instanceof Error ? workerErr.message : String(workerErr);
          diagTrace.push(`worker:${msg}`);
        }
      } else {
        diagTrace.push('worker:unavailable');
      }

      try {
        const directSession = await this.initMainThreadSession(
          coreAsset.bytes,
          coreMirrorUrls,
          trainedData,
          generation,
        );
        if (this.generation !== generation) {
          directSession.api.End();
          throw new Error('OCR 引擎已释放');
        }
        this.directSession = directSession;
        return;
      } catch (directErr) {
        const msg = directErr instanceof Error ? directErr.message : String(directErr);
        diagTrace.push(`direct:${msg}`);
      }

      throw new Error(`OCR 引擎初始化失败 [${diagTrace.join(' | ')}]`);
    })();

    const currentInit = this.initPromise;
    currentInit.catch(() => {
      if (this.initPromise === currentInit) {
        this.initPromise = null;
      }
    });

    return currentInit;
  }
}
