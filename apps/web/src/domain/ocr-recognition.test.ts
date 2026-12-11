import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import type { OcrWord, PixelBox } from '@kea/shared-types';
import { lemmaCandidates, lookupWord } from './lexicon.ts';
import {
  bboxToNormalizedQuad,
  refineOcrWords,
  repairVisualConfusableWord,
  splitMergedOcrWord,
} from './ocr-postprocess.ts';
import { normalizeEnglishToken, recoverPronounI, splitRawOcrToken } from './text.ts';
import { isTrusted } from '../platform/core/classify.ts';
import { computePreprocessGeometry, enhanceImagePixels } from '../platform/web/ocr/preprocess.ts';

const lexicon = new Set(
  gunzipSync(
    readFileSync(new URL('../../public/lexicon/en-words.txt.gz', import.meta.url)),
  )
    .toString('utf8')
    .split('\n'),
);

void test('lexicon 支持不规则变形、常见缩写、连字符复合词与小学高频扩展词', () => {
  const mustHit = [
    'feet',
    'women',
    'teeth',
    'children',
    'leaves',
    'knives',
    'went',
    'bought',
    'ate',
    'studied',
    'flies',
    'bigger',
    'biggest',
    'heavier',
    'heaviest',
    'happier',
    'happiest',
    'happily',
    'nicer',
    'nicest',
    "I'm",
    "don't",
    "doesn't",
    "didn't",
    "can't",
    "won't",
    "aren't",
    "isn't",
    "let's",
    "o'clock",
    'TV',
    'PE',
    'Beijing',
    'T-shirt',
    'ice-cream',
    'twenty-one',
    'schoolbag',
    'storybook',
  ];
  for (const w of mustHit) {
    assert.equal(lookupWord(lexicon, w), true, `词库应命中 ${w}`);
  }
  assert.ok(lemmaCandidates('feet').includes('foot'));
  assert.ok(lemmaCandidates('women').includes('woman'));
  assert.ok(lemmaCandidates('heavier').includes('heavy'));
  assert.ok(lemmaCandidates('happily').includes('happy'));
  assert.ok(lemmaCandidates('bigger').includes('big'));
  assert.equal(lookupWord(lexicon, 'BFABRGEES'), false);
});

void test('normalizeEnglishToken 修复词内形近符号误识且不误改纯数字或题号', () => {
  assert.equal(normalizeEnglishToken('picni€'), 'picnic');
  assert.equal(normalizeEnglishToken('schoo1'), 'school');
  assert.equal(normalizeEnglishToken('b00k'), 'book');
  assert.equal(normalizeEnglishToken("can'¥"), "can't");
  assert.equal(normalizeEnglishToken('2026'), null);
  assert.equal(normalizeEnglishToken('100'), null);
  assert.equal(normalizeEnglishToken('A1'), null);
});

void test('splitRawOcrToken 拆分选择题前缀粘连、斜杠双词与句首 I 粘连，并按比例切分词框', () => {
  const box: PixelBox = { x0: 100, y0: 20, x1: 220, y1: 50 };

  const opt = splitRawOcrToken('A.sing', box);
  assert.equal(opt.length, 1);
  assert.equal(opt[0]?.text, 'sing');
  assert.ok((opt[0]?.bbox.x0 ?? 0) > box.x0, '去掉 A. 前缀后 x0 应右移');

  const opt2 = splitRawOcrToken('B.on', box);
  assert.equal(opt2[0]?.text, 'on');

  const slash = splitRawOcrToken('go/went', box);
  assert.deepEqual(
    slash.map((p) => p.text),
    ['go', 'went'],
  );
  assert.ok(slash[0]!.bbox.x1 < slash[1]!.bbox.x1);

  const gluedI = splitRawOcrToken('[went', box);
  assert.deepEqual(
    gluedI.map((p) => p.text),
    ['I', 'went'],
  );

  assert.equal(recoverPronounI('[', 'went', 0.5), true);
  assert.equal(recoverPronounI('t', 'brush', 0.3), true);
  assert.equal(recoverPronounI('t', 'brush', 0.9), false);
});

void test('ocr-postprocess 安全拆分粘连双词并修复特殊字体形近词，不脑补汉字乱码', () => {
  assert.deepEqual(splitMergedOcrWord('inthe', 0.85, lexicon), ['in', 'the']);
  assert.deepEqual(splitMergedOcrWord('schoolbagis', 0.9, lexicon), ['schoolbag', 'is']);
  assert.deepEqual(splitMergedOcrWord('goto', 0.82, lexicon), ['go', 'to']);
  assert.equal(splitMergedOcrWord('BFABRGEES', 0.1, lexicon), null);

  assert.equal(repairVisualConfusableWord("Lel's", 0.48, lexicon), "Let's");
  assert.equal(repairVisualConfusableWord('vvater', 0.67, lexicon), 'water');
  assert.equal(repairVisualConfusableWord('vatch', 0.67, lexicon), 'watch');
  assert.equal(repairVisualConfusableWord('baskct', 0.7, lexicon), 'basket');
  assert.equal(repairVisualConfusableWord('corne', 0.72, lexicon), 'come');
  assert.equal(repairVisualConfusableWord('ime', 0.8, lexicon, 'a'), 'time');
  assert.equal(repairVisualConfusableWord('FRIIEE', 0.05, lexicon), null);

  const rawWords: OcrWord[] = [
    {
      id: 'l0-w0',
      text: 'inthe',
      rawText: 'inthe',
      confidence: 0.85,
      quad: bboxToNormalizedQuad({ x0: 116, y0: 116, x1: 216, y1: 146 }, 1032, 632, {
        offsetX: 16,
        offsetY: 16,
        width: 1000,
        height: 600,
      }),
      lineId: 'l0',
      indexInLine: 0,
      lexiconHit: false,
      bbox: { x0: 116, y0: 116, x1: 216, y1: 146 },
    },
    {
      id: 'l0-w1',
      text: "Lel's",
      rawText: "Lel's",
      confidence: 0.52,
      quad: bboxToNormalizedQuad({ x0: 230, y0: 116, x1: 310, y1: 146 }, 1032, 632, {
        offsetX: 16,
        offsetY: 16,
        width: 1000,
        height: 600,
      }),
      lineId: 'l0',
      indexInLine: 1,
      lexiconHit: false,
      bbox: { x0: 230, y0: 116, x1: 310, y1: 146 },
    },
  ];

  const refined = refineOcrWords(rawWords, lexicon, { width: 1032, height: 632 }, {
    offsetX: 16,
    offsetY: 16,
    width: 1000,
    height: 600,
  });

  assert.deepEqual(
    refined.map((w) => w.text),
    ['in', 'the', "Let's"],
  );
  assert.ok(refined.every((w) => w.lexiconHit));
  // 校验 padding 扣除后归一化坐标正确落在 [0.1, 0.2] 附近
  assert.ok(Math.abs(refined[0]!.quad[0].x - 0.1) < 0.01);
});

void test('isTrusted 过滤低置信汉字伪英文词并放行正常英文词与高置信大写标题', () => {
  const mk = (text: string, confidence: number, lexiconHit = true): OcrWord => ({
    id: 'l0-w0',
    text,
    rawText: text,
    confidence,
    quad: [
      { x: 0, y: 0 },
      { x: 0.1, y: 0 },
      { x: 0.1, y: 0.1 },
      { x: 0, y: 0.1 },
    ],
    lineId: 'l0',
    indexInLine: 0,
    lexiconHit,
    bbox: { x0: 0, y0: 0, x1: 10, y1: 10 },
  });

  // 常见汉字误识噪声应被拦截
  assert.equal(isTrusted(mk('TREE', 0.0)), false);
  assert.equal(isTrusted(mk('DERE', 0.1)), false);
  assert.equal(isTrusted(mk('ER', 0.39)), false);
  assert.equal(isTrusted(mk('EA', 0.59)), false);
  assert.equal(isTrusted(mk('iE', 0.17)), false);
  assert.equal(isTrusted(mk('wa', 0.29)), false);
  assert.equal(isTrusted(mk('N', 0.57)), false);

  // 正常英文词、缩略词与大写标题应通过
  assert.equal(isTrusted(mk('apple', 0.92)), true);
  assert.equal(isTrusted(mk('STORY', 0.94)), true);
  assert.equal(isTrusted(mk('TV', 0.88)), true);
  assert.equal(isTrusted(mk('sunny', 0.35)), true);
  assert.equal(isTrusted(mk('I', 0.5)), true);
});

void test('preprocess 几何缩放对小图适度放大并加白边，局部背景归一化可把反白标题与黄色描边字转黑底白字', () => {
  const smallGeo = computePreprocessGeometry(810, 1080, { maxEdge: 1920, grayscale: true });
  assert.ok(smallGeo.scale > 1.4 && smallGeo.scale <= 1.8);
  assert.equal(smallGeo.padding, 16);
  assert.equal(smallGeo.width, smallGeo.contentWidth + 32);

  const largeGeo = computePreprocessGeometry(3024, 4032, { maxEdge: 1920, grayscale: true });
  assert.equal(largeGeo.contentHeight, 1920);
  assert.ok(largeGeo.scale < 1);

  // 构造深蓝底反白条（32, 68, 140 上画白字 255, 255, 255）
  const w = 160;
  const h = 120;
  const pixels = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const idx = (y * w + x) * 4;
      const isText = x >= 60 && x < 72 && y >= 45 && y < 75;
      pixels[idx] = isText ? 255 : 32;
      pixels[idx + 1] = isText ? 255 : 68;
      pixels[idx + 2] = isText ? 255 : 140;
      pixels[idx + 3] = 255;
    }
  }

  enhanceImagePixels(pixels, w, h, { upscaled: false });
  const bgPixel = pixels[(10 * w + 10) * 4]!;
  const textPixel = pixels[(60 * w + 66) * 4]!;
  assert.ok(bgPixel > 235, `深色底应归一化为近白背景，实得 ${bgPixel}`);
  assert.ok(textPixel < 60, `反白文字应提取为深黑笔迹，实得 ${textPixel}`);
});
