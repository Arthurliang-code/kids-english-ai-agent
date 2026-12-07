import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { gunzipSync, gzipSync } from 'node:zlib';
import { generateServiceWorkerSource } from '../../../../pwa-plugin.ts';
import {
  attachAndWaitForVideo,
  createCameraPreviewController,
  detachVideoStream,
  openCameraStream,
  type CameraOpenResult,
  type MediaStreamLike,
  type VideoElementLike,
} from '../../../features/ocr-lab/camera-utils.ts';
import {
  OCR_ASSET_CACHE,
  buildCoreMirrorUrls,
  buildTrainedDataMirrorUrls,
  checkOcrRuntimeSupport,
  classifyRecognitionError,
  dataUrlToUint8Array,
  fetchOcrAssetWithMirrors,
  gunzipBytes,
  isAppleTouchDevice,
  normalizeWorkerError,
  selectCoreCandidates,
} from './ocr-startup.ts';

function createStrictWebKitSwHarness(options?: {
  failCacheOpen?: boolean;
  redirected?: boolean;
  pageTimeoutMs?: number;
  hangNavigationFetch?: boolean;
}) {
  const source = generateServiceWorkerSource({
    appCache: 'kea-app-test',
    staticCache: 'kea-static-v5',
    shellUrls: ['/kids-english-ai-agent/', '/kids-english-ai-agent/index.html'],
    staticPrefixes: [
      '/kids-english-ai-agent/lexicon/',
      '/kids-english-ai-agent/samples/',
      '/kids-english-ai-agent/icons/',
    ],
    indexUrl: '/kids-english-ai-agent/index.html',
    pageTimeoutMs: options?.pageTimeoutMs,
  });

  const listeners = new Map<string, (event: unknown) => void>();
  const cacheStores = new Map<string, Map<string, { url: string; body: string; status: number }>>();
  let fetchCount = 0;
  let skipWaitingCount = 0;

  const getStore = (name: string) => {
    let store = cacheStores.get(name);
    if (!store) {
      store = new Map();
      cacheStores.set(name, store);
    }
    return store;
  };

  const sandbox = {
    URL,
    Promise,
    setTimeout,
    clearTimeout,
    self: {
      location: { origin: 'https://example.github.io' },
      addEventListener(type: string, fn: (event: unknown) => void) {
        listeners.set(type, fn);
      },
      skipWaiting: async () => {
        skipWaitingCount += 1;
      },
      clients: { claim: async () => undefined },
    },
    caches: {
      async open(name: string) {
        if (options?.failCacheOpen) {
          throw new Error('WebKit CacheStorage internal error');
        }
        const store = getStore(name);
        return {
          async addAll(urls: string[]) {
            for (const u of urls) {
              store.set(u, { url: u, body: `cached:${u}`, status: 200 });
            }
          },
          async match(req: { url: string } | string) {
            const rawKey = typeof req === 'string' ? req : req.url;
            const pathname = rawKey.startsWith('http') ? new URL(rawKey).pathname : rawKey;
            return store.get(rawKey) ?? store.get(pathname);
          },
          async put(req: { url: string } | string, resp: { url: string; body: string; status: number }) {
            const key = typeof req === 'string' ? req : req.url;
            store.set(key, resp);
          },
        };
      },
      async keys() {
        return [...cacheStores.keys()];
      },
      async delete(key: string) {
        return cacheStores.delete(key);
      },
    },
    async fetch(req: { url: string; mode?: string }) {
      fetchCount += 1;
      if (options?.hangNavigationFetch && req.mode === 'navigate') {
        return new Promise(() => {
          // 模拟弱网假死挂起
        });
      }
      await Promise.resolve();
      const body = `ok:${req.url}`;
      const makeResp = () => ({
        ok: true,
        status: 200,
        redirected: Boolean(options?.redirected),
        url: req.url,
        body,
        clone: () => makeResp(),
      });
      return makeResp();
    },
  };

  vm.runInNewContext(source, sandbox);

  const dispatchFetch = async (url: string, mode = 'cors') => {
    const handler = listeners.get('fetch');
    assert.ok(handler, 'fetch listener must be registered');

    let inSyncDispatch = true;
    let responsePromise: Promise<unknown> | null = null;
    const waitUntilPromises: Promise<unknown>[] = [];

    const event = {
      request: { url, method: 'GET', mode },
      waitUntil(promise: Promise<unknown>) {
        // 严格模拟 WebKit / 规范：超出同步事件派发阶段调用 waitUntil 时抛出 InvalidStateError
        if (!inSyncDispatch) {
          const err = new Error('The object is in an invalid state.');
          err.name = 'InvalidStateError';
          throw err;
        }
        waitUntilPromises.push(Promise.resolve(promise));
      },
      respondWith(promise: Promise<unknown>) {
        if (!inSyncDispatch) {
          const err = new Error('respondWith called asynchronously');
          err.name = 'InvalidStateError';
          throw err;
        }
        responsePromise = Promise.resolve(promise);
      },
    };

    handler(event);
    inSyncDispatch = false;

    if (!responsePromise) {
      return { bypassed: true, response: null as unknown as { status: number; body: string }, fetchCount };
    }
    const response = await responsePromise;
    await Promise.all(waitUntilPromises);
    return { bypassed: false, response: response as { status: number; body: string }, fetchCount };
  };

  return {
    dispatchFetch,
    cacheStores,
    listeners,
    getSkipWaitingCount: () => skipWaitingCount,
  };
}

void test('SW 在严格 WebKit FetchEvent 生命周期下绕过 /tesseract/ 并正常缓存词典与样本资源', async () => {
  const { dispatchFetch, cacheStores } = createStrictWebKitSwHarness();
  const workerUrl = 'https://example.github.io/kids-english-ai-agent/tesseract/direct-worker.js?v=1';
  const wasmUrl =
    'https://example.github.io/kids-english-ai-agent/tesseract/tesseract-core-lstm.wasm.js';
  const lexiconUrl =
    'https://example.github.io/kids-english-ai-agent/lexicon/en-words.txt.gz';
  const sampleUrl =
    'https://example.github.io/kids-english-ai-agent/samples/sample-page.png';

  const bypassedWorker = await dispatchFetch(workerUrl);
  const bypassedWasm = await dispatchFetch(wasmUrl);
  assert.equal(bypassedWorker.bypassed, true, '/tesseract/direct-worker.js 不应被 SW 拦截');
  assert.equal(bypassedWasm.bypassed, true, '/tesseract/ 内核不应被 SW 拦截');

  const firstLex = await dispatchFetch(lexiconUrl);
  assert.equal(firstLex.bypassed, false);
  assert.equal(firstLex.response.status, 200);
  assert.equal(firstLex.fetchCount, 1);

  const secondLex = await dispatchFetch(lexiconUrl);
  assert.equal(secondLex.response.status, 200);
  assert.equal(secondLex.fetchCount, 1, '第二次请求应直接命中 STATIC_CACHE');

  const sampleRes = await dispatchFetch(sampleUrl);
  assert.equal(sampleRes.response.status, 200);
  assert.equal(cacheStores.get('kea-static-v5')?.size, 2);
});

void test('SW 在 Safari CacheStorage 抛错时回退网络 fetch，且不缓存重定向响应', async () => {
  const brokenCache = createStrictWebKitSwHarness({ failCacheOpen: true });
  const res = await brokenCache.dispatchFetch(
    'https://example.github.io/kids-english-ai-agent/lexicon/en-words.txt.gz',
  );
  assert.equal(res.response.status, 200);

  const redirected = createStrictWebKitSwHarness({ redirected: true });
  await redirected.dispatchFetch(
    'https://example.github.io/kids-english-ai-agent/lexicon/en-words.txt.gz',
  );
  assert.equal(redirected.cacheStores.get('kea-static-v5')?.size ?? 0, 0);
});

void test('openCameraStream 在 iPad 缺少 navigator.mediaDevices 时返回明确失败而非抛出同步异常', async () => {
  const result = await openCameraStream({ mediaDevices: undefined });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.code, 'unsupported');
    assert.match(result.message, /系统相机|相册/);
  }
});

void test('openCameraStream 在 iPad PWA getUserMedia 挂起时按超时退出并在迟到返回后释放轨道', async () => {
  let stopped = 0;
  let resolveLate!: (stream: MediaStreamLike) => void;
  const lateStreamPromise = new Promise<MediaStreamLike>((resolve) => {
    resolveLate = resolve;
  });

  const result = await openCameraStream({
    mediaDevices: {
      getUserMedia: () => lateStreamPromise,
    },
    timeoutMs: 25,
  });

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.code, 'timeout');
    assert.match(result.message, /超时/);
  }

  resolveLate({
    getTracks: () => [{ stop: () => (stopped += 1) }],
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(stopped, 1, '超时后迟到返回的摄像头轨道必须立即 stop');
});

void test('openCameraStream 高分辨率约束失败时自动降级到宽松约束', async () => {
  let attempts = 0;
  const result = await openCameraStream({
    mediaDevices: {
      getUserMedia: async () => {
        attempts += 1;
        if (attempts === 1) {
          const err = new Error('overconstrained');
          err.name = 'OverconstrainedError';
          throw err;
        }
        return { getTracks: () => [{ stop: () => undefined }] };
      },
    },
    timeoutMs: 200,
  });

  assert.equal(result.ok, true);
  assert.equal(attempts, 2);
});

void test('attachAndWaitForVideo 在 iPad 低电量模式拦截 play() 时返回 needs-gesture，且 detachVideoStream 清空 srcObject', async () => {
  let stopped = 0;
  const listeners = new Map<string, Set<() => void>>();
  const attrs = new Map<string, string>();
  const video: VideoElementLike = {
    srcObject: null,
    muted: false,
    playsInline: false,
    videoWidth: 0,
    videoHeight: 0,
    paused: true,
    setAttribute(name, value) {
      attrs.set(name, value);
    },
    async play() {
      const err = new Error('NotAllowedError');
      err.name = 'NotAllowedError';
      throw err;
    },
    addEventListener(event, fn) {
      const set = listeners.get(event) ?? new Set();
      set.add(fn);
      listeners.set(event, set);
    },
    removeEventListener(event, fn) {
      listeners.get(event)?.delete(fn);
    },
  };
  const stream: MediaStreamLike = {
    getTracks: () => [{ stop: () => (stopped += 1) }],
  };

  const status = await attachAndWaitForVideo(video, stream, { timeoutMs: 80 });
  assert.equal(status, 'needs-gesture');
  assert.equal(video.muted, true);
  assert.equal(video.playsInline, true);
  assert.equal(attrs.get('playsinline'), '');
  assert.equal(video.srcObject, stream);

  detachVideoStream(video, stream);
  assert.equal(stopped, 1);
  assert.equal(video.srcObject, null);
});

void test('selectCoreCandidates 在 iPadOS（含 MacIntel 触屏伪装）直选兼容性最稳的基础 lstm 内核', () => {
  const ipadNav = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 5 };
  assert.equal(isAppleTouchDevice(ipadNav), true);

  const ipadCandidates = selectCoreCandidates('/tesseract', {
    navigator: ipadNav,
    WebAssembly: { validate: () => true },
  });
  assert.deepEqual(ipadCandidates, ['/tesseract/tesseract-core-lstm.wasm.js']);

  const desktopCandidates = selectCoreCandidates('/tesseract', {
    navigator: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 0 },
    WebAssembly: { validate: () => true },
  });
  assert.deepEqual(desktopCandidates, [
    '/tesseract/tesseract-core-relaxedsimd-lstm.wasm.js',
    '/tesseract/tesseract-core-simd-lstm.wasm.js',
    '/tesseract/tesseract-core-lstm.wasm.js',
  ]);
});

void test('checkOcrRuntimeSupport 仅在 WebAssembly 禁用时拦截（即使无 Worker 也可走主线程识别）', () => {
  assert.equal(
    checkOcrRuntimeSupport({ Worker: undefined, WebAssembly: {} as never }).ok,
    true,
  );

  const res = checkOcrRuntimeSupport({
    Worker: function MockWorker() {},
    WebAssembly: undefined,
  });
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.match(res.reason, /WebAssembly|锁定模式/);
    const classified = classifyRecognitionError(new Error(res.reason));
    assert.equal(classified.shouldResetEngine, true);
    assert.match(classified.message, /WebAssembly|锁定模式/);
  }
});

void test('normalizeWorkerError 与 classifyRecognitionError 不会把 Safari 空 worker.onerror 误报成“看不清”', () => {
  const normalized = normalizeWorkerError(undefined, '/tesseract/tesseract-core-simd-lstm.wasm.js');
  assert.match(normalized.message, /tesseract-core-simd-lstm\.wasm\.js/);

  const classified = classifyRecognitionError(normalized);
  assert.equal(classified.shouldResetEngine, true);
  assert.match(classified.message, /认字引擎未能启动/);
  assert.doesNotMatch(classified.message, /看不清/);
});

void test('dataUrlToUint8Array 正确解码 canvas.toDataURL 兜底字节流', () => {
  const bytes = dataUrlToUint8Array('data:image/jpeg;base64,/9j/4AAQ');
  assert.ok(bytes instanceof Uint8Array);
  assert.deepEqual([...bytes], [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  assert.equal(dataUrlToUint8Array('not-a-data-url'), undefined);
});

function createMockVideo(): VideoElementLike {
  return {
    srcObject: null,
    muted: false,
    playsInline: false,
    videoWidth: 1280,
    videoHeight: 720,
    paused: false,
    async play() {
      return undefined;
    },
    addEventListener() {},
    removeEventListener() {},
  };
}

function createTrackedStream() {
  let stopCount = 0;
  const stream: MediaStreamLike = {
    getTracks: () => [{ stop: () => (stopCount += 1) }],
  };
  return {
    stream,
    getStopCount: () => stopCount,
  };
}

void test('createCameraPreviewController 在 hidden 时只释轨不关闭浮层，visible 后可恢复预览，dispose 后不再重开', async () => {
  const video = createMockVideo();
  const s1 = createTrackedStream();
  const s2 = createTrackedStream();
  const streams = [s1.stream, s2.stream];
  let openCalls = 0;
  let liveCount = 0;
  let suspendedCount = 0;
  const errors: string[] = [];

  const controller = createCameraPreviewController({
    getMediaDevices: () => ({
      getUserMedia: async () => {
        openCalls += 1;
        return streams[openCalls - 1]!;
      },
    }),
    getVideo: () => video,
    onLive: () => {
      liveCount += 1;
    },
    onSuspended: () => {
      suspendedCount += 1;
    },
    onError: (msg) => {
      errors.push(msg);
    },
  });

  await controller.start();
  assert.equal(openCalls, 1);
  assert.equal(liveCount, 1);
  assert.equal(video.srcObject, s1.stream);
  assert.equal(controller.getState().hasActiveStream, true);
  assert.equal(controller.getState().disposed, false);

  // 页面切后台：仅释放轨道与 srcObject、置为非预览态，不销毁控制器
  controller.handleVisibilityChange('hidden');
  assert.equal(s1.getStopCount(), 1, 'hidden 必须释放当前摄像头轨道');
  assert.equal(video.srcObject, null, 'hidden 必须清空 video.srcObject');
  assert.equal(suspendedCount, 1, 'hidden 必须通知 UI 离开实时预览态');
  assert.equal(controller.getState().hasActiveStream, false);
  assert.equal(controller.getState().disposed, false, 'hidden 不应永久取消/关闭浮层');

  // 页面重新回到前台：重新拉起实时预览
  controller.handleVisibilityChange('visible');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(openCalls, 2);
  assert.equal(liveCount, 2);
  assert.equal(video.srcObject, s2.stream);
  assert.equal(controller.getState().hasActiveStream, true);
  assert.deepEqual(errors, []);

  // 用户点返回或卸载关闭浮层后，释放轨道且后续 visible 不再重开
  controller.dispose();
  assert.equal(s2.getStopCount(), 1);
  assert.equal(video.srcObject, null);
  assert.equal(controller.getState().disposed, true);

  controller.handleVisibilityChange('visible');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(openCalls, 2, 'dispose 后 visible 不应再次打开相机');
});

void test('createCameraPreviewController 在打开进行中切后台并恢复时，不并发打架且迟到轨道立即释放', async () => {
  const video = createMockVideo();
  const lateStream = createTrackedStream();
  const freshStream = createTrackedStream();
  const resolvers: Array<(res: CameraOpenResult) => void> = [];
  let openCalls = 0;
  let liveCount = 0;
  const errors: string[] = [];

  const controller = createCameraPreviewController({
    getMediaDevices: () => null,
    getVideo: () => video,
    openStream: async () => {
      openCalls += 1;
      return new Promise<CameraOpenResult>((resolve) => {
        resolvers.push(resolve);
      });
    },
    attachVideo: async (v, stream) => {
      v.srcObject = stream;
      return 'ready';
    },
    onLive: () => {
      liveCount += 1;
    },
    onError: (msg) => {
      errors.push(msg);
    },
  });

  // 第一次打开尚未返回（模拟弹出权限框或慢速硬件）
  const firstStart = controller.start();
  assert.equal(openCalls, 1);
  assert.equal(controller.getState().inFlight, true);

  // 切后台作废第一次打开，再回前台发起第二次打开
  controller.handleVisibilityChange('hidden');
  assert.equal(controller.getState().inFlight, false);

  controller.handleVisibilityChange('visible');
  assert.equal(openCalls, 2);
  assert.equal(controller.getState().inFlight, true);

  // 重复触发 visible 不应与正在进行的第二次打开打架
  controller.handleVisibilityChange('visible');
  assert.equal(openCalls, 2, '进行中的打开流程存在时，visible 不应重复发起打开');

  // 第一次打开迟到返回：必须立即停轨，且不能覆盖 video.srcObject 或破坏第二次打开的 inFlight 状态
  resolvers[0]!({ ok: true, stream: lateStream.stream });
  await firstStart;
  assert.equal(lateStream.getStopCount(), 1, '过期的迟到流必须立即释放');
  assert.equal(video.srcObject, null);
  assert.equal(controller.getState().inFlight, true, '旧流程结束不应误清当前新流程的 inFlight 状态');

  // 第二次打开正常返回：成功挂载并进入 live
  resolvers[1]!({ ok: true, stream: freshStream.stream });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(liveCount, 1);
  assert.equal(video.srcObject, freshStream.stream);
  assert.equal(freshStream.getStopCount(), 0);
  assert.equal(controller.getState().inFlight, false);
  assert.deepEqual(errors, []);

  controller.dispose();
  assert.equal(freshStream.getStopCount(), 1);
});

void test('createCameraPreviewController 在已选图/拍照中时，visible 不会重开相机；授权恢复后可重新打开', async () => {
  const video = createMockVideo();
  const recoveredStream = createTrackedStream();
  let openCalls = 0;
  let shouldResume = true;
  let liveCount = 0;
  const errors: string[] = [];

  const controller = createCameraPreviewController({
    getMediaDevices: () => null,
    getVideo: () => video,
    shouldResume: () => shouldResume,
    openStream: async () => {
      openCalls += 1;
      if (openCalls === 1) {
        return {
          ok: false,
          code: 'permission',
          message: '没有相机权限',
        };
      }
      return { ok: true, stream: recoveredStream.stream };
    },
    attachVideo: async (v, stream) => {
      v.srcObject = stream;
      return 'ready';
    },
    onLive: () => {
      liveCount += 1;
    },
    onError: (msg) => {
      errors.push(msg);
    },
  });

  // 首次打开因权限失败进入错误态（此时错误态里的系统相机/相册入口保留）
  await controller.start();
  assert.equal(openCalls, 1);
  assert.deepEqual(errors, ['没有相机权限']);
  assert.equal(liveCount, 0);

  // 若用户已选出图片（或正在拍照），切后台再回前台不再重开相机
  shouldResume = false;
  controller.handleVisibilityChange('hidden');
  controller.handleVisibilityChange('visible');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(openCalls, 1, '已选图时 visible 不应重开实时相机');

  // 若未选出图片（例如从系统设置授权返回，或从系统相机取消返回），visible 重新尝试打开并恢复
  shouldResume = true;
  controller.handleVisibilityChange('visible');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(openCalls, 2);
  assert.equal(liveCount, 1);
  assert.equal(video.srcObject, recoveredStream.stream);

  controller.dispose();
  assert.equal(recoveredStream.getStopCount(), 1);
});

void test('createCameraPreviewController 在 attachAndWaitForVideo 等待出帧期间切后台，仅释轨一次且不误报超时错误', async () => {
  const video = createMockVideo();
  const s1 = createTrackedStream();
  const s2 = createTrackedStream();
  let openCalls = 0;
  let resolveAttach1!: (status: 'ready' | 'needs-gesture' | 'timeout') => void;
  const errors: string[] = [];
  let liveCount = 0;

  const controller = createCameraPreviewController({
    getMediaDevices: () => null,
    getVideo: () => video,
    openStream: async () => {
      openCalls += 1;
      return { ok: true, stream: openCalls === 1 ? s1.stream : s2.stream };
    },
    attachVideo: async (v, stream) => {
      v.srcObject = stream;
      if (openCalls === 1) {
        return new Promise((resolve) => {
          resolveAttach1 = resolve;
        });
      }
      return 'ready';
    },
    onLive: () => {
      liveCount += 1;
    },
    onError: (msg) => {
      errors.push(msg);
    },
  });

  const firstStart = controller.start();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(video.srcObject, s1.stream);

  // 等待出帧期间切后台
  controller.handleVisibilityChange('hidden');
  assert.equal(s1.getStopCount(), 1);
  assert.equal(video.srcObject, null);

  // 旧的 attach 随后以 timeout 结束，不应误报错误，也不应重复 stop
  resolveAttach1('timeout');
  await firstStart;
  assert.equal(s1.getStopCount(), 1);
  assert.deepEqual(errors, []);

  // 回到前台恢复成功
  controller.handleVisibilityChange('visible');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(liveCount, 1);
  assert.equal(video.srcObject, s2.stream);

  controller.dispose();
  assert.equal(s2.getStopCount(), 1);
});

void test('SW install 容错激活以替换旧版 SW，带 ?v= 版本参数绕过旧应用缓存，且导航请求假死时按超时回退缓存', async () => {
  const harness = createStrictWebKitSwHarness({
    pageTimeoutMs: 25,
    hangNavigationFetch: true,
  });

  const installHandler = harness.listeners.get('install');
  assert.ok(installHandler, 'install listener must be registered');
  const installTasks: Promise<unknown>[] = [];
  installHandler({
    waitUntil(p: Promise<unknown>) {
      installTasks.push(Promise.resolve(p));
    },
  });
  await Promise.all(installTasks);
  assert.equal(harness.getSkipWaitingCount(), 1, 'install 应立即 skipWaiting 以替换 iPad 上的旧版 SW');

  // ?v=2 版本化资源请求不应误命中无参数缓存
  const oldSampleUrl = 'https://example.github.io/kids-english-ai-agent/samples/sample-page.png';
  const newSampleUrl = 'https://example.github.io/kids-english-ai-agent/samples/sample-page.png?v=2';
  const r1 = await harness.dispatchFetch(oldSampleUrl);
  assert.equal(r1.fetchCount, 1);
  const r2 = await harness.dispatchFetch(newSampleUrl);
  assert.equal(r2.fetchCount, 2, '带 ?v=2 的请求应拉取新版本');

  // 导航请求网络挂起时，应在 pageTimeoutMs 后回退到 install 预缓存的 INDEX
  const navRes = await harness.dispatchFetch(
    'https://example.github.io/kids-english-ai-agent/',
    'navigate',
  );
  assert.equal(navRes.response.status, 200);
  assert.equal(navRes.response.body, 'cached:/kids-english-ai-agent/');
});

void test('fetchOcrAssetWithMirrors 支持镜像故障转移、损坏缓存剔除与成功写入 kea-ocr-v5', async () => {
  const store = new Map<string, ArrayBuffer>();
  // 预埋一条损坏过短的缓存，验证会被剔除并重新从镜像拉取
  store.set('/tesseract/tesseract-core-lstm.wasm.js', new Uint8Array([1, 2, 3]).buffer);
  const cachesMock = {
    async open(name: string) {
      assert.equal(name, OCR_ASSET_CACHE);
      return {
        async match(key: string) {
          const buf = store.get(key);
          return buf ? new Response(buf) : undefined;
        },
        async put(key: string, resp: Response) {
          store.set(key, await resp.arrayBuffer());
        },
        async delete(key: string) {
          return store.delete(key);
        },
      } as unknown as Cache;
    },
  };

  const payload = new Uint8Array(64).fill(65);
  const urls = buildCoreMirrorUrls('/tesseract', 'tesseract-core-lstm.wasm.js');
  const trainedUrls = buildTrainedDataMirrorUrls('/tesseract');
  assert.equal(urls.length, 3);
  assert.equal(trainedUrls.length, 3);

  const seenUrls: string[] = [];
  const fetchMock = (async (input: RequestInfo | URL) => {
    const u = String(input);
    seenUrls.push(u);
    if (seenUrls.length === 1) {
      return new Response('err', { status: 503 });
    }
    if (seenUrls.length === 2) {
      throw new Error('network stall');
    }
    return new Response(payload, { status: 200, headers: { 'Content-Length': String(payload.length) } });
  }) as unknown as typeof fetch;

  const progressValues: number[] = [];
  const res = await fetchOcrAssetWithMirrors({
    urls,
    cacheKey: '/tesseract/tesseract-core-lstm.wasm.js',
    minBytes: 32,
    onProgress: (r) => progressValues.push(r),
    fetchImpl: fetchMock,
    cachesImpl: cachesMock,
  });

  assert.equal(res.source, 'gcore');
  assert.equal(res.bytes.byteLength, 64);
  assert.ok(progressValues.includes(1));

  // 第二次应直接命中有效缓存，不再发起网络请求
  const cachedRes = await fetchOcrAssetWithMirrors({
    urls,
    cacheKey: '/tesseract/tesseract-core-lstm.wasm.js',
    minBytes: 32,
    fetchImpl: (async () => {
      throw new Error('should not fetch');
    }) as unknown as typeof fetch,
    cachesImpl: cachesMock,
  });
  assert.equal(cachedRes.source, 'cache');
  assert.equal(cachedRes.bytes.byteLength, 64);
});

void test('gunzipBytes 在缺少 DecompressionStream 时回退到 public/tesseract/gunzip.min.js 解压', async () => {
  const plain = new TextEncoder().encode('hello ipad gunzip fallback');
  const compressed = new Uint8Array(gzipSync(plain));
  const gunzipCode = readFileSync(
    new URL('../../../../public/tesseract/gunzip.min.js', import.meta.url),
    'utf8',
  );
  const gunzipSandbox: Record<string, unknown> = {};
  vm.runInNewContext(gunzipCode, gunzipSandbox);
  const ZlibObj = gunzipSandbox.Zlib as { Gunzip: new (b: Uint8Array) => { decompress: () => Uint8Array } };

  const OriginalDS = globalThis.DecompressionStream;
  // @ts-expect-error 测试老旧 iPadOS 无 DecompressionStream 分支
  delete globalThis.DecompressionStream;
  try {
    const out = await gunzipBytes(compressed, 2000, {
      fallbackGunzip: (b) => new ZlibObj.Gunzip(b).decompress(),
    });
    assert.equal(new TextDecoder().decode(out), 'hello ipad gunzip fallback');
  } finally {
    globalThis.DecompressionStream = OriginalDS;
  }
});

void test('direct-worker.js 能在零网络下通过内存 coreBytes 与 trainedData 完成端到端识别', async () => {
  const workerSource = readFileSync(
    new URL('../../../../public/tesseract/direct-worker.js', import.meta.url),
    'utf8',
  );
  const coreBytes = new Uint8Array(
    readFileSync(new URL('../../../../public/tesseract/tesseract-core-lstm.wasm.js', import.meta.url)),
  );
  const trainedData = new Uint8Array(
    gunzipSync(
      readFileSync(new URL('../../../../public/tesseract/tessdata/eng.traineddata.gz', import.meta.url)),
    ),
  );
  const sampleImg = new Uint8Array(
    readFileSync(new URL('../../../../public/samples/sample-page.png', import.meta.url)),
  );

  const workerListeners: ((event: { data: unknown }) => void)[] = [];
  const messages: unknown[] = [];
  let waitResolver: (() => void) | null = null;
  const waitMessage = () =>
    new Promise<Record<string, unknown>>((resolve) => {
      const check = () => {
        for (let i = 0; i < messages.length; i += 1) {
          const m = messages[i] as Record<string, unknown>;
          if (m.type === 'ok' || m.type === 'error') {
            messages.splice(i, 1);
            resolve(m);
            return true;
          }
        }
        return false;
      };
      if (!check()) {
        waitResolver = () => {
          if (check()) waitResolver = null;
        };
      }
    });

  const sandbox: Record<string, unknown> = {
    TextDecoder,
    Promise,
    Uint8Array,
    JSON,
    console,
    Math,
    performance,
    URL: {
      createObjectURL: () => 'blob:mock-core',
      revokeObjectURL: () => undefined,
    },
    Blob,
    self: null as unknown,
  };
  const selfObj = {
    importScripts() {
      // 模拟 blob: importScripts 被禁用，验证 direct-worker 自动走 eval 回退分支
      throw new Error('importScripts disabled in test');
    },
    addEventListener(type: string, fn: (event: { data: unknown }) => void) {
      if (type === 'message') workerListeners.push(fn);
    },
    postMessage(data: unknown) {
      messages.push(data);
      waitResolver?.();
    },
  };
  sandbox.self = selfObj;
  sandbox.globalThis = sandbox;

  vm.runInNewContext(workerSource, sandbox);
  assert.equal(workerListeners.length, 1);

  workerListeners[0]!({
    data: { type: 'init', id: 1, coreBytes, trainedData },
  });
  const initReply = await waitMessage();
  assert.equal(initReply.type, 'ok', `init failed: ${String(initReply.message)}`);

  workerListeners[0]!({
    data: { type: 'recognize', id: 2, imageBytes: sampleImg },
  });
  const recReply = await waitMessage();
  assert.equal(recReply.type, 'ok', `recognize failed: ${String(recReply.message)}`);
  const recData = recReply.data as { text: string; blocks: unknown[]; version: string };
  assert.match(recData.text, /Unit 3|family/i);
  assert.ok(Array.isArray(recData.blocks) && recData.blocks.length > 0);
});
