/**
 * 词库校验与词形还原：识别结果先过英文词库，词库外的词不直接当作可教学内容。
 *
 * 词表来自系统词典，缺少大量不规则变形（feet / women / went / bought / heavier）、
 * 常见缩写（I'm / doesn't / didn't / aren't / o'clock）、连字符复合词（T-shirt / ice-cream）
 * 以及小学教材常见地名与缩略词（TV / PE / Beijing / Shanghai）。
 * 这里补齐不规则映射、形态词尾规则与小学高频扩展词表，既提升 OCR 可信词覆盖，
 * 也让词典查义（zh-dict / glossary）能准确找到变形词的原形释义。
 */
let cache: Promise<Set<string> | null> | null = null;

async function gunzipLexiconBytes(bytes: Uint8Array): Promise<Uint8Array> {
  const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (!isGzip) return bytes;
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  void writer
    .write(bytes as unknown as BufferSource)
    .then(() => writer.close())
    .catch(() => undefined);
  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export function loadLexicon(): Promise<Set<string> | null> {
  cache ??= (async () => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer =
      controller && typeof setTimeout === 'function'
        ? setTimeout(() => controller.abort(), 8000)
        : undefined;
    try {
      const response = await fetch(`${import.meta.env.BASE_URL}lexicon/en-words.txt.gz`, {
        signal: controller?.signal,
      });
      if (!response.ok) {
        cache = null;
        return null;
      }

      const rawBytes = new Uint8Array(await response.arrayBuffer());
      const decodedBytes = await gunzipLexiconBytes(rawBytes);
      const text = new TextDecoder().decode(decodedBytes);
      return new Set(text.split('\n'));
    } catch {
      cache = null;
      return null;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  })();

  return cache;
}

/** 常见不规则名词复数、动词变形、比较级/最高级及缩略词原形映射 */
const IRREGULAR_LEMMAS: Record<string, readonly string[]> = {
  // 不规则复数
  feet: ['foot'],
  teeth: ['tooth'],
  women: ['woman'],
  men: ['man'],
  children: ['child'],
  mice: ['mouse'],
  geese: ['goose'],
  oxen: ['ox'],
  people: ['person'],
  knives: ['knife'],
  wives: ['wife'],
  lives: ['life'],
  leaves: ['leaf'],
  wolves: ['wolf'],
  halves: ['half'],
  shelves: ['shelf'],
  loaves: ['loaf'],
  thieves: ['thief'],
  scarves: ['scarf'],

  // 不规则动词
  am: ['be'],
  is: ['be'],
  are: ['be'],
  was: ['be'],
  were: ['be'],
  been: ['be'],
  being: ['be'],
  has: ['have'],
  had: ['have'],
  does: ['do'],
  did: ['do'],
  done: ['do'],
  goes: ['go'],
  went: ['go'],
  gone: ['go'],
  ate: ['eat'],
  eaten: ['eat'],
  saw: ['see'],
  seen: ['see'],
  took: ['take'],
  taken: ['take'],
  gave: ['give'],
  given: ['give'],
  came: ['come'],
  made: ['make'],
  bought: ['buy'],
  brought: ['bring'],
  caught: ['catch'],
  taught: ['teach'],
  thought: ['think'],
  fought: ['fight'],
  wrote: ['write'],
  written: ['write'],
  spoke: ['speak'],
  spoken: ['speak'],
  drank: ['drink'],
  drunk: ['drink'],
  swam: ['swim'],
  swum: ['swim'],
  ran: ['run'],
  sang: ['sing'],
  sung: ['sing'],
  sat: ['sit'],
  slept: ['sleep'],
  flew: ['fly'],
  flown: ['fly'],
  drew: ['draw'],
  drawn: ['draw'],
  heard: ['hear'],
  knew: ['know'],
  known: ['know'],
  met: ['meet'],
  told: ['tell'],
  said: ['say'],
  paid: ['pay'],
  won: ['win'],
  broke: ['break'],
  broken: ['break'],
  built: ['build'],
  felt: ['feel'],
  found: ['find'],
  got: ['get'],
  gotten: ['get'],
  left: ['leave'],
  lost: ['lose'],
  spent: ['spend'],
  sent: ['send'],
  sold: ['sell'],
  held: ['hold'],
  kept: ['keep'],
  stood: ['stand'],
  understood: ['understand'],
  wore: ['wear'],
  worn: ['wear'],
  rode: ['ride'],
  ridden: ['ride'],
  drove: ['drive'],
  driven: ['drive'],
  fell: ['fall'],
  fallen: ['fall'],
  grew: ['grow'],
  grown: ['grow'],
  threw: ['throw'],
  thrown: ['throw'],
  woke: ['wake'],
  woken: ['wake'],
  chose: ['choose'],
  chosen: ['choose'],
  forgot: ['forget'],
  forgotten: ['forget'],
  began: ['begin'],
  begun: ['begin'],
  hidden: ['hide'],
  hid: ['hide'],
  bitten: ['bite'],
  bit: ['bite'],
  stole: ['steal'],
  stolen: ['steal'],
  shook: ['shake'],
  shaken: ['shake'],
  blew: ['blow'],
  blown: ['blow'],

  // 不规则比较级 / 最高级
  better: ['good'],
  best: ['good'],
  worse: ['bad'],
  worst: ['bad'],
  more: ['many', 'much'],
  most: ['many', 'much'],
  less: ['little'],
  least: ['little'],
  farther: ['far'],
  farthest: ['far'],
  further: ['far'],
  furthest: ['far'],

  // 常见缩写（系统词典缺 doesn / didn / aren / wasn / weren / hasn / haven / hadn / couldn / wouldn / shouldn 等词干）
  "i'm": ['am', 'be'],
  "i've": ['have'],
  "i'll": ['will'],
  "i'd": ['would'],
  "you're": ['you', 'are'],
  "you've": ['you', 'have'],
  "you'll": ['you', 'will'],
  "you'd": ['you', 'would'],
  "we're": ['we', 'are'],
  "we've": ['we', 'have'],
  "we'll": ['we', 'will'],
  "we'd": ['we', 'would'],
  "they're": ['they', 'are'],
  "they've": ['they', 'have'],
  "they'll": ['they', 'will'],
  "they'd": ['they', 'would'],
  "he's": ['he', 'is'],
  "he'll": ['he', 'will'],
  "he'd": ['he', 'would'],
  "she's": ['she', 'is'],
  "she'll": ['she', 'will'],
  "she'd": ['she', 'would'],
  "it's": ['it', 'is'],
  "it'll": ['it', 'will'],
  "that's": ['that', 'is'],
  "what's": ['what', 'is'],
  "where's": ['where', 'is'],
  "who's": ['who', 'is'],
  "how's": ['how', 'is'],
  "there's": ['there', 'is'],
  "here's": ['here', 'is'],
  "let's": ['let'],
  "don't": ['do', 'not'],
  "doesn't": ['do', 'not'],
  "didn't": ['do', 'not'],
  "can't": ['can', 'not'],
  "cannot": ['can', 'not'],
  "won't": ['will', 'not'],
  "isn't": ['be', 'not'],
  "aren't": ['be', 'not'],
  "wasn't": ['be', 'not'],
  "weren't": ['be', 'not'],
  "hasn't": ['have', 'not'],
  "haven't": ['have', 'not'],
  "hadn't": ['have', 'not'],
  "wouldn't": ['would', 'not'],
  "couldn't": ['could', 'not'],
  "shouldn't": ['should', 'not'],
  "mustn't": ['must', 'not'],
  "o'clock": ['clock'],
};

/** 小学课本/试卷高频缩略词、地名、人名、常见复合词（系统词典可能缺失） */
export const K12_EXTRA_WORDS: ReadonlySet<string> = new Set([
  'tv',
  'pe',
  'ok',
  'okay',
  'uk',
  'us',
  'usa',
  'cd',
  'dvd',
  'id',
  'it',
  'mr',
  'mrs',
  'ms',
  'miss',
  'dr',
  'beijing',
  'shanghai',
  'guangzhou',
  'shenzhen',
  'hangzhou',
  'nanjing',
  'chengdu',
  'london',
  'paris',
  'tokyo',
  'sydney',
  'china',
  'chinese',
  'english',
  'america',
  'american',
  'australia',
  'australian',
  'canada',
  'canadian',
  'britain',
  'british',
  'england',
  'japan',
  'japanese',
  'france',
  'french',
  'germany',
  'german',
  'amy',
  'tom',
  'sam',
  'mike',
  'lucy',
  'lily',
  'jack',
  'tim',
  'ben',
  'bob',
  'alice',
  'sarah',
  'john',
  'jane',
  'kate',
  'peter',
  'david',
  'mary',
  'anna',
  'emma',
  'oliver',
  'leo',
  'max',
  'mia',
  'zoom',
  'zip',
  'chen',
  'wu',
  'zhang',
  'li',
  'wang',
  't-shirt',
  't-shirts',
  'e-mail',
  'e-mails',
  'ice-cream',
  'ping-pong',
  'x-ray',
  "o'clock",
  'schoolbag',
  'schoolbags',
  'storybook',
  'storybooks',
  'workbook',
  'workbooks',
  'classroom',
  'classrooms',
  'playground',
  'homework',
  'housework',
  'grandparents',
  'grandparent',
  'grandma',
  'grandpa',
  'snowman',
  'snowmen',
  'sunglasses',
  'watermelon',
  'watermelons',
  'strawberry',
  'strawberries',
  'supermarket',
  'bookstore',
  'postcard',
  'postcards',
  'football',
  'basketball',
  'volleyball',
  'baseball',
  'badminton',
  'weekday',
  'weekend',
  'weekends',
  'yours',
  'theirs',
  'ours',
  'hers',
]);

/** 缩写形式：I'd / that's / doesn't / we're … */
const CONTRACTION =
  /^([a-z]{1,12})'(s|t|d|m|re|ll|ve)$/;

function isDoubleConsonant(word: string, endIndex: number): boolean {
  const prev = word[endIndex - 2];
  return prev !== undefined && prev === word[endIndex - 1];
}

/** 生成可能对应的词库原形，顺序按命中概率从高到低 */
function candidates(rawLower: string): string[] {
  const word = rawLower.replace(/[’‘`]/g, "'");
  const out: string[] = [];
  const push = (value: string) => {
    if (value.length >= 2 && !out.includes(value)) out.push(value);
  };

  if (word !== rawLower) push(word);

  const irregular = IRREGULAR_LEMMAS[word];
  if (irregular) {
    for (const item of irregular) push(item);
  }

  if (word.endsWith("'s")) push(word.slice(0, -2));
  if (word.endsWith('ies') && word.length > 3) push(`${word.slice(0, -3)}y`);
  if (word.endsWith('ied') && word.length > 3) push(`${word.slice(0, -3)}y`);
  if (word.endsWith('ier') && word.length > 3) push(`${word.slice(0, -3)}y`);
  if (word.endsWith('iest') && word.length > 4) push(`${word.slice(0, -4)}y`);
  if (word.endsWith('ily') && word.length > 4) push(`${word.slice(0, -3)}y`);
  if (word.endsWith('ves') && word.length > 3) {
    push(`${word.slice(0, -3)}f`);
    push(`${word.slice(0, -3)}fe`);
  }
  if (word.endsWith('es') && word.length > 3) push(word.slice(0, -2));
  if (word.endsWith('s') && word.length > 2) push(word.slice(0, -1));

  if (word.endsWith('ed') && word.length > 3) {
    push(word.slice(0, -2));
    push(word.slice(0, -1));
    if (isDoubleConsonant(word, word.length - 2)) push(word.slice(0, -3));
  }

  if (word.endsWith('ing') && word.length > 4) {
    push(word.slice(0, -3));
    push(`${word.slice(0, -3)}e`);
    if (isDoubleConsonant(word, word.length - 3)) push(word.slice(0, -4));
  }

  if (word.endsWith('er') && word.length > 3) {
    push(word.slice(0, -2));
    push(word.slice(0, -1));
    if (isDoubleConsonant(word, word.length - 2)) push(word.slice(0, -3));
  }

  if (word.endsWith('est') && word.length > 4) {
    push(word.slice(0, -3));
    push(word.slice(0, -2));
    if (isDoubleConsonant(word, word.length - 3)) push(word.slice(0, -4));
  }

  if (word.endsWith('ly') && word.length > 3) {
    push(word.slice(0, -2));
  }

  const contraction = CONTRACTION.exec(word);
  if (contraction?.[1]) push(contraction[1]);

  return out;
}

/** 原形 + 常见变形还原，供词库和释义共用。 */
export function lemmaCandidates(word: string): string[] {
  const lower = word.toLowerCase();
  const normalized = lower.replace(/[’‘`]/g, "'");
  const list = [normalized];
  if (lower !== normalized) list.push(lower);
  for (const item of candidates(normalized)) {
    if (!list.includes(item)) list.push(item);
  }
  return list;
}

const SINGLE_LETTER_HYPHEN_PREFIX = /^(t|e|x|u|a|o)$/;

export function lookupWord(lexicon: Set<string> | null, word: string): boolean {
  // 词库不可用时不做判定，避免把所有词都误标为可疑
  if (!lexicon) return true;
  const normalized = word.toLowerCase().replace(/[’‘`]/g, "'");
  if (K12_EXTRA_WORDS.has(normalized)) return true;

  if (lemmaCandidates(normalized).some((candidate) => lexicon.has(candidate) || K12_EXTRA_WORDS.has(candidate))) {
    return true;
  }

  // 连字符复合词（如 T-shirt / ice-cream / twenty-one / well-known）：各段均合法即通过
  if (normalized.includes('-')) {
    const parts = normalized.split('-').filter(Boolean);
    if (parts.length >= 2 && parts.length <= 3) {
      return parts.every((part, idx) => {
        if (part.length === 1) return idx === 0 && SINGLE_LETTER_HYPHEN_PREFIX.test(part);
        return lemmaCandidates(part).some(
          (candidate) => lexicon.has(candidate) || K12_EXTRA_WORDS.has(candidate),
        );
      });
    }
  }

  return false;
}
