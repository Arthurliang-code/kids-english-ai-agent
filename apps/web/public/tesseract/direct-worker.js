'use strict';

let tessModule = null;
let api = null;
let activeJobId = null;

function loadCoreFromBytes(coreBytes) {
  if (typeof self.TesseractCore === 'function') {
    return self.TesseractCore;
  }

  let loadedViaImport = false;
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof Blob !== 'undefined') {
    const blobUrl = URL.createObjectURL(new Blob([coreBytes], { type: 'application/javascript' }));
    try {
      self.importScripts(blobUrl);
      loadedViaImport = typeof self.TesseractCore === 'function';
    } catch {
      // Fallback to direct eval when Blob importScripts is blocked
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }

  if (!loadedViaImport) {
    const source = new TextDecoder().decode(coreBytes);
    (0, eval)(source + '\nif (typeof TesseractCore === "function") { self.TesseractCore = TesseractCore; }');
  }

  if (typeof self.TesseractCore !== 'function') {
    throw new Error('Failed to load TesseractCore from bytes');
  }
  return self.TesseractCore;
}

async function handleInit(msg) {
  const { id, coreBytes, trainedData } = msg;
  const CoreFactory = loadCoreFromBytes(coreBytes);

  tessModule = await CoreFactory({
    TesseractProgress(percent) {
      if (activeJobId === null) return;
      self.postMessage({
        type: 'progress',
        id: activeJobId,
        status: 'recognizing text',
        progress: Math.max(0, Math.min(1, (percent - 30) / 70)),
      });
    },
  });

  tessModule.FS.writeFile('./eng.traineddata', trainedData);

  if (api !== null) {
    try {
      api.End();
    } catch {
      // Ignore cleanup error
    }
    api = null;
  }

  api = new tessModule.TessBaseAPI();
  const status = api.Init(null, 'eng', 1);
  if (status === -1) {
    api.End();
    api = null;
    throw new Error('TessBaseAPI.Init returned -1');
  }

  api.SetVariable('tessedit_pageseg_mode', '11');
  api.SetVariable('preserve_interword_spaces', '1');
  api.SetVariable('user_defined_dpi', '300');

  self.postMessage({ type: 'ok', id });
}

function handleRecognize(msg) {
  const { id, imageBytes, psm } = msg;
  if (!tessModule || !api) {
    throw new Error('Worker OCR session not initialized');
  }

  activeJobId = id;
  api.SetVariable('tessedit_pageseg_mode', psm ? String(psm) : '11');
  tessModule.FS.writeFile('/input', imageBytes);
  try {
    const setRes = api.SetImageFile(1, 0);
    if (setRes === 1) {
      throw new Error('SetImageFile failed');
    }
    api.Recognize(null);
    const text = api.GetUTF8Text();
    const rawJson = api.GetJSONText();
    const parsed = JSON.parse(rawJson);
    const version = api.Version();

    self.postMessage({
      type: 'ok',
      id,
      data: {
        text,
        blocks: parsed.blocks || null,
        version,
      },
    });
  } finally {
    activeJobId = null;
    try {
      tessModule.FS.unlink('/input');
    } catch {
      // Ignore temp file cleanup error
    }
  }
}

self.addEventListener('message', (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;
  const id = msg.id;

  Promise.resolve()
    .then(() => {
      if (msg.type === 'init') return handleInit(msg);
      if (msg.type === 'recognize') return handleRecognize(msg);
      throw new Error('Unknown worker message type: ' + String(msg.type));
    })
    .catch((err) => {
      self.postMessage({
        type: 'error',
        id,
        message: err instanceof Error ? err.message : String(err),
      });
    });
});
