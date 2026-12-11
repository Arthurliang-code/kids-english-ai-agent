import type { PixelBox } from '@kea/shared-types';

/**
 * 英文 token 归一化、拆分与噪声过滤。
 * 真实拍照里最多的噪声是：中文被识别成拉丁字母、标点碎片、手写笔画；
 * 同时也常见选择题前缀粘连（A.sing / B.on）、斜杠双词（go/went）、
 * 以及特殊字体导致的单字符形近误识（picni€ / schoo1 / b00k / [went）。
 */
const LEADING_JUNK = /^[^A-Za-z]+/;
const TRAILING_JUNK = /[^A-Za-z'’-]+$/;
const ENGLISH_TOKEN = /^[A-Za-z][A-Za-z'’-]*$/;

/**
 * 在已有明确字母上下文（至少 2 个英文字母、且形近符号不超过 2 个）时，
 * 修复特殊字体或扫描噪点造成的个别非字母形近误识（如 picni€ -> picnic, schoo1 -> school, can'¥ -> can't）。
 */
function repairInlineConfusableSymbols(raw: string): string {
  const letterCount = (raw.match(/[A-Za-z]/g) ?? []).length;
  if (letterCount < 2) return raw;

  let replaced = 0;
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    const prev = i > 0 ? raw[i - 1]! : '';
    const next = i + 1 < raw.length ? raw[i + 1]! : '';
    const hasLetterNeighbor = /[A-Za-z'’]/.test(prev) || /[A-Za-z'’]/.test(next);

    let mapped: string | null = null;
    if (hasLetterNeighbor) {
      if (ch === '€' || ch === '©') mapped = 'c';
      else if (ch === '¥' && (prev === "'" || prev === '’')) mapped = 't';
      else if (ch === '0' && /[a-z]/.test(prev + next)) mapped = 'o';
      else if ((ch === '1' || ch === '|' || ch === '｜') && /[a-z]/.test(prev + next)) mapped = 'l';
      else if (ch === '@' && /[a-z]/.test(prev + next)) mapped = 'a';
      else if (ch === '$' && /[a-z]/.test(prev + next)) mapped = 's';
    }

    if (mapped) {
      replaced += 1;
      if (replaced > 2) return raw;
      out += mapped;
    } else {
      out += ch;
    }
  }
  return replaced > 0 ? out : raw;
}

export function normalizeEnglishToken(raw: string): string | null {
  const rawTrimmed = raw.trim();
  if (/^[A-Za-z]\d+$/.test(rawTrimmed)) return null;
  const repaired = repairInlineConfusableSymbols(rawTrimmed);
  const trimmed = repaired.replace(LEADING_JUNK, '').replace(TRAILING_JUNK, '');

  if (trimmed.length === 0 || trimmed.length > 24) return null;
  if (!ENGLISH_TOKEN.test(trimmed)) return null;

  return trimmed;
}

export const FIRST_PERSON_FOLLOWERS =
  /^(am|have|has|had|like|likes|love|want|need|can|can't|could|couldn't|will|won't|would|wouldn't|shall|should|may|might|must|do|did|don't|didn't|was|wasn't|were|went|saw|bought|cleaned|ate|read|brush|brushed|play|played|go|come|came|get|got|know|think|feel|hope|wish|live|lived|walk|walked|watch|watched|visit|visited|study|studied|always|often|usually|never|'m|'ve|'ll|'d)$/i;

/**
 * Tesseract 在无衬线/手写体/特殊字体中常把英文句首或逗号后的大写 "I" 误识为
 * 竖线 "|" / "｜"、方括号 "["、感叹号 "!"、数字 "1"、小写 "l" 或低置信 "t"。
 * 在有明确第一人称语境（后接常见动词/助动词）时恢复为 "I"。
 */
export function recoverPronounI(raw: string, nextRaw?: string, confidence = 0.5): boolean {
  const cleaned = raw.trim().replace(/^[,.;:!?'"“”‘’]+|[,.;:!?'"“”‘’]+$/g, '');
  const isBarLike =
    cleaned === '|' ||
    cleaned === '｜' ||
    cleaned === '[' ||
    cleaned === ']' ||
    cleaned === '!' ||
    cleaned === '1' ||
    cleaned === 'l' ||
    (cleaned === 't' && confidence < 0.65);

  if (!isBarLike) return false;
  if (!nextRaw) return false;
  const nextClean = normalizeEnglishToken(nextRaw);
  if (!nextClean) return false;
  return FIRST_PERSON_FOLLOWERS.test(nextClean);
}

export interface SplitTokenPiece {
  text: string;
  rawText: string;
  bbox: PixelBox;
}

/** 按字符区间把原词像素框等比例切分到子词上 */
export function slicePixelBox(
  bbox: PixelBox,
  startChar: number,
  endChar: number,
  totalChars: number,
): PixelBox {
  const safeTotal = Math.max(1, totalChars);
  const width = Math.max(1, bbox.x1 - bbox.x0);
  const x0 = Math.round(bbox.x0 + (width * Math.max(0, startChar)) / safeTotal);
  const x1 = Math.max(x0 + 1, Math.round(bbox.x0 + (width * Math.min(safeTotal, endChar)) / safeTotal));
  return {
    x0,
    y0: bbox.y0,
    x1,
    y1: bbox.y1,
  };
}

/**
 * 预处理阶段拆分 OCR 粘连的原始 token：
 * 1. 选择题选项粘连：A.sing / B.on / C.at / D.she / 1.She / 2)play -> 提取真正英文单词并同步右移词框；
 * 2. 斜杠分隔双词：go/went / is/are / in/on/at -> 拆分为独立可点读词；
 * 3. 第一人称 "I" 与动词粘连：[went / |have / Iwent / Ilike -> 拆为 "I" + 动词。
 */
export function splitRawOcrToken(
  raw: string,
  bbox: PixelBox,
  nextRaw?: string,
  confidence = 0.5,
): SplitTokenPiece[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];

  // 1. 选择题前缀粘连：A.sing / B.sings / C.at / 1.She / (1)go
  const optionPrefix = /^([A-Da-d][.)、]|\(?[0-9]{1,2}[.)、])([A-Za-z][A-Za-z'’-]*[.,?!;:]?)$/.exec(trimmed);
  if (optionPrefix) {
    const prefix = optionPrefix[1]!;
    const body = optionPrefix[2]!;
    const norm = normalizeEnglishToken(body);
    if (norm) {
      return [
        {
          text: norm,
          rawText: body,
          bbox: slicePixelBox(bbox, prefix.length, trimmed.length, trimmed.length),
        },
      ];
    }
  }

  // 2. 斜杠分隔的多个英文词（如 go/went, in/on/at）
  if (trimmed.includes('/') && !trimmed.startsWith('http')) {
    const parts = trimmed.split('/');
    if (parts.length >= 2 && parts.length <= 4) {
      const pieces: SplitTokenPiece[] = [];
      let cursor = 0;
      for (const part of parts) {
        const start = cursor;
        const end = cursor + part.length;
        cursor = end + 1;
        const norm = normalizeEnglishToken(part);
        if (norm) {
          pieces.push({
            text: norm,
            rawText: part,
            bbox: slicePixelBox(bbox, start, end, trimmed.length),
          });
        }
      }
      if (pieces.length >= 2) return pieces;
    }
  }

  // 3. 粘连的句首第一人称 I（如 [went, |have, Iwent, Ilike, Iam）
  const gluedI = /^([\[|｜I])([a-z][a-z'’-]{1,15}[.,?!;:]?)$/.exec(trimmed);
  if (gluedI) {
    const restRaw = gluedI[2]!;
    const restNorm = normalizeEnglishToken(restRaw);
    if (restNorm && FIRST_PERSON_FOLLOWERS.test(restNorm)) {
      return [
        {
          text: 'I',
          rawText: 'I',
          bbox: slicePixelBox(bbox, 0, 1, trimmed.length),
        },
        {
          text: restNorm,
          rawText: restRaw,
          bbox: slicePixelBox(bbox, 1, trimmed.length, trimmed.length),
        },
      ];
    }
  }

  // 4. 独立单字符形近误识为 I（后接明确第一人称动词）
  if (recoverPronounI(trimmed, nextRaw, confidence)) {
    return [{ text: 'I', rawText: 'I', bbox }];
  }

  const normalized = normalizeEnglishToken(trimmed);
  if (!normalized) return [];

  return [{ text: normalized, rawText: trimmed, bbox }];
}
