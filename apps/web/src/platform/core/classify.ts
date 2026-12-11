import type { ConfidenceBand, OcrWord } from '@kea/shared-types';
import { K12_EXTRA_WORDS } from '../../domain/lexicon.ts';
import { CORE_ENGLISH_WORDS } from '../../domain/ocr-postprocess.ts';

/**
 * 置信度阈值。
 * 注意：tesseract 的置信度没有校准，0.85 这个经验值实测把大量正确词挡在外面，
 * 在 6 张带文本层标注的试卷页上做了阈值扫描后取 0.70：
 * 可信词覆盖 75.6% → 82.0%，精确率 97.0% → 95.7%。
 * 接入第二个引擎后必须重跑校准实验再调这组值。
 */
export const CONFIDENCE_THRESHOLDS = {
  high: 0.7,
  mid: 0.6,
} as const;

export function bandOf(confidence: number): ConfidenceBand {
  if (confidence >= CONFIDENCE_THRESHOLDS.high) return 'high';
  if (confidence >= CONFIDENCE_THRESHOLDS.mid) return 'mid';
  return 'low';
}

export interface WordSummary {
  count: number;
  avgConfidence: number;
  high: number;
  mid: number;
  low: number;
  known: number;
  suspicious: number;
}

const COMMON_TWO_LETTER_WORDS = new Set([
  'am', 'an', 'as', 'at', 'be', 'by', 'do', 'go', 'he', 'hi', 'if', 'in', 'is', 'it',
  'me', 'my', 'no', 'of', 'oh', 'ok', 'on', 'or', 'ox', 'so', 'to', 'tv', 'uk', 'up',
  'us', 'we', 'pe', 'cd', 'id', 'mr', 'ms', 'dr',
]);

const KNOWN_ACRONYMS = /^(TV|PE|OK|UK|US|USA|CD|DVD|ID|IT)$/;

export function isSuspicious(word: OcrWord): boolean {
  return !word.lexiconHit || bandOf(word.confidence) !== 'high';
}

/**
 * 可教学词：必须命中词库，同时拦截明显由中文笔画/绘本插图/铅笔噪点误识出的伪英文词
 * （极低置信 < 0.20、非 a/A/I 的孤立单字母、低置信全大写汉字块、大小写倒置、低置信非核心生僻词）。
 */
export function isTrusted(word: OcrWord): boolean {
  if (!word.lexiconHit) return false;
  if (word.confidence < 0.2) return false;

  const text = word.text;
  const lower = text.toLowerCase();

  // 单字母仅允许 "a" / "A" / "I"（小写 "i"、孤立 "q"/"X"/"N" 在英文绘本里均为噪点）
  if (text.length === 1) {
    if (text !== 'a' && text !== 'A' && text !== 'I') return false;
    if (word.confidence < 0.42) return false;
    return true;
  }

  // 全大写非缩略词：汉字误识多呈全大写低置信块（真实标题全大写置信通常 >= 0.65）
  if (text.length >= 2 && /^[A-Z]+$/.test(text) && !KNOWN_ACRONYMS.test(text) && word.confidence < 0.62) {
    return false;
  }

  // 异常大小写倒置（如 iE、aB），非 iPad/iPhone 等常见专名且置信不高时丢弃
  if (/[a-z][A-Z]/.test(text) && !/^i(Pad|Phone|OS|Mac|Pod)/.test(text) && word.confidence < 0.72) {
    return false;
  }

  // 双字母：不在常用双字母表内的词（如 un/pe/el/wa/fi）需极高置信，常用双字母也需避开插图低置信噪点
  if (text.length === 2) {
    if (!COMMON_TWO_LETTER_WORDS.has(lower)) {
      return word.confidence >= 0.92;
    }
    return word.confidence >= 0.35;
  }

  // 非小学核心高频词（系统大词典里的生僻词，如 Roe/Loo/chives/Thee）在绘本插图里易低置信误触发
  const isCore = CORE_ENGLISH_WORDS.has(lower) || K12_EXTRA_WORDS.has(lower);
  if (!isCore && word.confidence < 0.45) {
    return false;
  }

  return true;
}

export function summarizeWords(words: OcrWord[]): WordSummary {
  let high = 0;
  let mid = 0;
  let low = 0;
  let known = 0;
  let suspicious = 0;
  let sum = 0;

  for (const word of words) {
    sum += word.confidence;
    const band = bandOf(word.confidence);
    if (band === 'high') high += 1;
    else if (band === 'mid') mid += 1;
    else low += 1;

    if (word.lexiconHit) known += 1;
    if (isSuspicious(word)) suspicious += 1;
  }

  return {
    count: words.length,
    avgConfidence: words.length === 0 ? 0 : sum / words.length,
    high,
    mid,
    low,
    known,
    suspicious,
  };
}
