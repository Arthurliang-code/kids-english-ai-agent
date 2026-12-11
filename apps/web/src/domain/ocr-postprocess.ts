import type { OcrLine, OcrWord, PixelBox, Quad } from '@kea/shared-types';
import { K12_EXTRA_WORDS, lookupWord } from './lexicon.ts';
import { slicePixelBox } from './text.ts';

/**
 * 小学高频核心词表（用于安全指导粘连词切分与特殊字体形近字纠错）。
 * 严格限定在此高频表内纠错，绝不对生僻词典词或中文误识乱码做“脑补”。
 */
export const CORE_ENGLISH_WORDS: ReadonlySet<string> = new Set([
  // 代词、冠词、介词、连词、助动词、be动词
  'i', 'a', 'an', 'the', 'am', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'my', 'your', 'his', 'her', 'its', 'our', 'their', 'mine', 'yours', 'hers', 'ours', 'theirs',
  'me', 'you', 'he', 'she', 'it', 'we', 'they', 'him', 'us', 'them',
  'this', 'that', 'these', 'those', 'there', 'here', 'where', 'when', 'what', 'which', 'who', 'whose', 'why', 'how',
  'in', 'on', 'at', 'to', 'of', 'for', 'from', 'with', 'by', 'about', 'into', 'onto', 'over', 'under', 'near', 'behind', 'between', 'beside', 'before', 'after', 'during', 'above', 'below', 'around', 'through', 'across', 'along', 'until', 'without', 'than',
  'and', 'or', 'but', 'so', 'because', 'if', 'then', 'while', 'as', 'also', 'too', 'very', 'really', 'just', 'only', 'not', 'no', 'yes', 'well', 'now', 'soon', 'still', 'again', 'always', 'often', 'usually', 'sometimes', 'never', 'ever', 'together', 'away', 'back', 'down', 'up', 'out', 'off',
  'do', 'does', 'did', 'done', 'doing', 'have', 'has', 'had', 'having',
  'can', 'could', 'will', 'would', 'shall', 'should', 'may', 'might', 'must',
  "i'm", "you're", "we're", "they're", "he's", "she's", "it's", "that's", "what's", "where's", "who's", "there's", "let's",
  "don't", "doesn't", "didn't", "can't", "won't", "isn't", "aren't", "wasn't", "weren't", "haven't", "hasn't", "hadn't", "couldn't", "wouldn't", "shouldn't",
  "i've", "i'll", "i'd", "o'clock",

  // 常见动词与变形
  'go', 'goes', 'went', 'going', 'gone', 'come', 'comes', 'came', 'coming',
  'see', 'sees', 'saw', 'seen', 'look', 'looks', 'looked', 'looking', 'watch', 'watches', 'watched', 'watching',
  'play', 'plays', 'played', 'playing', 'read', 'reads', 'reading', 'write', 'writes', 'wrote', 'writing',
  'speak', 'speaks', 'spoke', 'speaking', 'talk', 'talks', 'talked', 'talking', 'say', 'says', 'said', 'tell', 'tells', 'told', 'ask', 'asks', 'asked', 'answer', 'answers', 'answered',
  'listen', 'listens', 'listened', 'listening', 'hear', 'hears', 'heard',
  'eat', 'eats', 'ate', 'eating', 'drink', 'drinks', 'drank', 'drinking', 'cook', 'cooks', 'cooked', 'cooking',
  'walk', 'walks', 'walked', 'walking', 'run', 'runs', 'ran', 'running', 'jump', 'jumps', 'jumped', 'jumping',
  'swim', 'swims', 'swam', 'swimming', 'fly', 'flies', 'flew', 'flying', 'climb', 'climbs', 'climbed', 'climbing',
  'ride', 'rides', 'rode', 'riding', 'drive', 'drives', 'drove', 'driving', 'dance', 'dances', 'danced', 'dancing',
  'sing', 'sings', 'sang', 'singing', 'draw', 'draws', 'drew', 'drawing', 'paint', 'paints', 'painted', 'painting',
  'like', 'likes', 'liked', 'love', 'loves', 'loved', 'want', 'wants', 'wanted', 'need', 'needs', 'needed', 'enjoy', 'enjoys', 'enjoyed',
  'make', 'makes', 'made', 'making', 'take', 'takes', 'took', 'taking', 'give', 'gives', 'gave', 'giving', 'get', 'gets', 'got', 'getting',
  'put', 'puts', 'putting', 'keep', 'keeps', 'kept', 'find', 'finds', 'found', 'buy', 'buys', 'bought', 'buying',
  'open', 'opens', 'opened', 'close', 'closes', 'closed', 'start', 'starts', 'started', 'begin', 'begins', 'began', 'finish', 'finishes', 'finished', 'stop', 'stops', 'stopped',
  'work', 'works', 'worked', 'working', 'study', 'studies', 'studied', 'studying', 'learn', 'learns', 'learned', 'learning', 'teach', 'teaches', 'taught',
  'clean', 'cleans', 'cleaned', 'cleaning', 'wash', 'washes', 'washed', 'washing', 'brush', 'brushes', 'brushed', 'brushing',
  'help', 'helps', 'helped', 'helping', 'visit', 'visits', 'visited', 'visiting', 'live', 'lives', 'lived', 'living', 'stay', 'stays', 'stayed',
  'sleep', 'sleeps', 'slept', 'sleeping', 'wake', 'wakes', 'woke', 'sit', 'sits', 'sat', 'sitting', 'stand', 'stands', 'stood', 'standing',
  'wear', 'wears', 'wore', 'wearing', 'carry', 'carries', 'carried', 'bring', 'brings', 'brought', 'send', 'sends', 'sent',
  'think', 'thinks', 'thought', 'know', 'knows', 'knew', 'feel', 'feels', 'felt', 'hope', 'hopes', 'wish', 'wishes',
  'share', 'shares', 'shared', 'count', 'counts', 'counted', 'turn', 'turns', 'turned', 'turning', 'grow', 'grows', 'grew',
  'try', 'tries', 'tried', 'use', 'uses', 'used', 'show', 'shows', 'showed', 'call', 'calls', 'called', 'wait', 'waits', 'waited',
  'meet', 'meets', 'met', 'win', 'wins', 'won', 'lose', 'loses', 'lost', 'catch', 'catches', 'caught', 'throw', 'throws', 'threw',
  'cry', 'cries', 'cried', 'crying', 'smile', 'smiles', 'smiled', 'laugh', 'laughs', 'laughed', 'shop', 'shopping',

  // 常见名词（家庭、学校、食物、动物、自然、时间、地点、日常）
  'family', 'father', 'mother', 'dad', 'mom', 'mum', 'brother', 'sister', 'parent', 'parents', 'grandma', 'grandpa', 'grandmother', 'grandfather', 'grandparents', 'uncle', 'aunt', 'cousin', 'baby', 'child', 'children', 'boy', 'boys', 'girl', 'girls', 'man', 'men', 'woman', 'women', 'friend', 'friends', 'people', 'person', 'name', 'everyone', 'everybody',
  'school', 'class', 'classroom', 'teacher', 'teachers', 'student', 'students', 'book', 'books', 'workbook', 'storybook', 'notebook', 'schoolbag', 'bag', 'pen', 'pencil', 'ruler', 'eraser', 'desk', 'chair', 'table', 'board', 'paper', 'picture', 'pictures', 'word', 'words', 'story', 'stories', 'letter', 'homework', 'lesson', 'unit', 'review', 'part', 'chapter', 'page', 'question', 'answer', 'test', 'exam', 'music', 'art', 'math', 'maths', 'science', 'english', 'chinese', 'library', 'playground', 'key', 'language', 'objectives', 'graph', 'concept', 'concepts', 'conversation',
  'apple', 'apples', 'banana', 'bananas', 'orange', 'oranges', 'pear', 'peach', 'grape', 'grapes', 'watermelon', 'strawberry', 'strawberries', 'fruit', 'food', 'bread', 'cake', 'pancake', 'pancakes', 'pie', 'pies', 'rice', 'noodle', 'noodles', 'egg', 'eggs', 'meat', 'chicken', 'fish', 'milk', 'water', 'juice', 'tea', 'coffee', 'soup', 'salad', 'pizza', 'hamburger', 'sandwich', 'candy', 'chocolate', 'ice', 'cream', 'breakfast', 'lunch', 'dinner', 'picnic', 'cup', 'glass', 'bottle', 'bowl', 'plate', 'basket',
  'animal', 'animals', 'dog', 'dogs', 'cat', 'cats', 'bird', 'birds', 'parrot', 'parrots', 'duck', 'ducks', 'pig', 'cow', 'sheep', 'horse', 'rabbit', 'rabbits', 'mouse', 'mice', 'monkey', 'monkeys', 'panda', 'pandas', 'tiger', 'tigers', 'lion', 'lions', 'bear', 'bears', 'elephant', 'elephants', 'giraffe', 'zebra', 'zebras', 'frog', 'frogs', 'whale', 'whales', 'dolphin', 'dolphins', 'bee', 'butterfly', 'zoo', 'farm', 'forest', 'sea', 'ocean', 'river', 'lake', 'mountain', 'hill', 'park', 'garden', 'tree', 'trees', 'flower', 'flowers', 'leaf', 'leaves', 'grass', 'sun', 'moon', 'star', 'stars', 'sky', 'cloud', 'rain', 'snow', 'wind', 'weather', 'season', 'seasons', 'spring', 'summer', 'autumn', 'fall', 'winter', 'wave', 'waves',
  'time', 'day', 'days', 'week', 'weeks', 'month', 'months', 'year', 'years', 'morning', 'afternoon', 'evening', 'night', 'today', 'tomorrow', 'yesterday', 'birthday', 'holiday', 'weekend', 'clock', 'hour', 'minute', 'second',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'january', 'february', 'march', 'april', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
  'home', 'house', 'room', 'bedroom', 'kitchen', 'bathroom', 'hall', 'door', 'window', 'wall', 'floor', 'bed', 'sofa', 'tv', 'computer', 'phone', 'clock', 'lamp', 'box',
  'city', 'town', 'village', 'country', 'world', 'street', 'road', 'shop', 'store', 'supermarket', 'bookstore', 'hospital', 'museum', 'cinema', 'restaurant', 'hotel', 'station', 'airport', 'bank', 'office', 'club', 'party', 'report', 'list',
  'bus', 'car', 'bike', 'bicycle', 'train', 'plane', 'ship', 'boat', 'subway', 'taxi', 'truck',
  'football', 'basketball', 'volleyball', 'baseball', 'tennis', 'ping-pong', 'game', 'games', 'sport', 'sports', 'song', 'songs', 'piano', 'guitar', 'violin', 'drum', 'ball', 'toy', 'toys', 'kite', 'doll', 'gift', 'card', 'photo',
  'head', 'face', 'eye', 'eyes', 'ear', 'ears', 'nose', 'mouth', 'tooth', 'teeth', 'hair', 'hand', 'hands', 'arm', 'arms', 'leg', 'legs', 'foot', 'feet', 'body', 'heart',
  'clothes', 'shirt', 't-shirt', 'dress', 'skirt', 'coat', 'jacket', 'raincoat', 'sweater', 'pants', 'trousers', 'shorts', 'belt', 'shoe', 'shoes', 'boot', 'boots', 'sock', 'socks', 'hat', 'cap', 'crown', 'mittens', 'glasses', 'sunglasses', 'shoelaces', 'buckle', 'velcro', 'zipper', 'button',
  'camera', 'photo', 'photograph', 'photographs', 'pass', 'sort', 'classify', 'describe', 'polite', 'pam',
  'doctor', 'nurse', 'driver', 'farmer', 'worker', 'cook', 'chef', "chef's", 'singer', 'dancer', 'player', 'writer', 'policeman', 'pilot',

  // 常见形容词、副词、数词
  'good', 'better', 'best', 'bad', 'worse', 'worst', 'big', 'bigger', 'biggest', 'small', 'smaller', 'smallest', 'little', 'large', 'larger', 'largest',
  'tall', 'taller', 'tallest', 'short', 'shorter', 'shortest', 'long', 'longer', 'longest', 'old', 'older', 'oldest', 'young', 'younger', 'youngest', 'new', 'newer', 'newest',
  'heavy', 'heavier', 'heaviest', 'light', 'fast', 'faster', 'fastest', 'slow', 'slower', 'slowest', 'strong', 'weak', 'fat', 'thin', 'high', 'low', 'deep', 'wide',
  'hot', 'hotter', 'hottest', 'cold', 'colder', 'coldest', 'warm', 'cool', 'sunny', 'rainy', 'cloudy', 'windy', 'snowy', 'wet', 'dry',
  'happy', 'happier', 'happiest', 'happily', 'sad', 'angry', 'tired', 'hungry', 'thirsty', 'busy', 'free', 'easy', 'hard', 'difficult', 'interesting', 'boring', 'funny', 'cute', 'nice', 'kind', 'clever', 'smart', 'beautiful', 'pretty', 'lovely', 'wonderful', 'great', 'fine', 'sweet', 'fresh', 'delicious', 'healthy', 'clean', 'dirty', 'quiet', 'loud', 'bright', 'dark', 'shiny', 'favorite', 'favourite', 'ancient', 'famous', 'important', 'special', 'different', 'same', 'right', 'wrong', 'true', 'false', 'early', 'late', 'ready', 'sorry', 'please', 'thank', 'thanks', 'welcome', 'hello', 'dear', 'bye', 'goodbye',
  'red', 'blue', 'green', 'yellow', 'orange', 'purple', 'pink', 'brown', 'black', 'white', 'grey', 'gray', 'gold', 'silver',
  'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty', 'thirty', 'forty', 'fifty', 'hundred', 'thousand', 'first', 'second', 'third', 'fourth', 'fifth', 'last', 'next', 'every', 'each', 'some', 'any', 'many', 'much', 'more', 'most', 'few', 'all', 'both', 'other', 'another', 'once', 'twice', 'upon',
]);

/** 粘连词切分时允许做左右侧高频词的集合 */
const SPLIT_ANCHOR_WORDS = new Set([
  'i', 'a', 'an', 'the', 'in', 'on', 'at', 'to', 'of', 'by', 'is', 'am', 'are', 'was', 'were',
  'be', 'do', 'does', 'did', 'go', 'goes', 'went', 'my', 'your', 'his', 'her', 'our', 'their',
  'he', 'she', 'it', 'we', 'they', 'you', 'me', 'us', 'him', 'them', 'can', 'will', 'not', 'no',
  'and', 'or', 'but', 'for', 'from', 'with', 'up', 'out', 'all', 'how', 'who', 'what', 'when',
  'where', 'why', 'old', 'new', 'big', 'good', 'have', 'has', 'had', 'this', 'that',
]);

/** 漏掉撇号的常见缩写还原（仅在原词未命中词库时使用） */
const MISSING_APOSTROPHE_CONTRACTIONS: Record<string, string> = {
  youre: "you're",
  dont: "don't",
  doesnt: "doesn't",
  didnt: "didn't",
  cant: "can't",
  wont: "won't",
  isnt: "isn't",
  arent: "aren't",
  wasnt: "wasn't",
  werent: "weren't",
  havent: "haven't",
  hasnt: "hasn't",
  hadnt: "hadn't",
  couldnt: "couldn't",
  wouldnt: "wouldn't",
  shouldnt: "shouldn't",
  thats: "that's",
  whats: "what's",
  wheres: "where's",
  whos: "who's",
  theres: "there's",
  theyre: "they're",
  oclock: "o'clock",
};

/** 特殊字体 / 扫描常见的单步视觉形近替换对 */
const VISUAL_SUB_RULES: readonly [RegExp, string][] = [
  [/rn/g, 'm'],
  [/cl/g, 'd'],
  [/vv/g, 'w'],
  [/ii/g, 'u'],
  [/^n/g, 'w'],
  [/l/g, 't'],
  [/t/g, 'l'],
  [/i/g, 'l'],
  [/i/g, 't'],
  [/v/g, 'w'],
  [/w/g, 'v'],
  [/n/g, 'h'],
  [/h/g, 'n'],
  [/c/g, 'e'],
  [/e/g, 'c'],
  [/o/g, 'c'],
  [/c/g, 'o'],
  [/o/g, 'e'],
  [/o/g, 'a'],
  [/a/g, 'o'],
  [/u/g, 'a'],
  [/m/g, 'w'],
  [/w/g, 'm'],
  [/r/g, 'n'],
  [/t/g, 'r'],
];

const ARTICLE_A_PREDECESSORS =
  /^(wearing|wear|have|has|had|is|was|are|in|on|at|with|like|eat|make|made|see|saw|read|play|buy|bought|got|for|of|to|find|found|draw|pass)$/i;

const SINGLE_MISSING_LEADING_CHARS = ['t', 'l', 'i', 'f', 's', 'b', 'c', 'h', 'w'];

function isCoreWord(lower: string): boolean {
  return CORE_ENGLISH_WORDS.has(lower) || K12_EXTRA_WORDS.has(lower);
}

/** 保持原词大小写风格（全大写 / 首字母大写 / 全小写） */
function matchCase(source: string, replacement: string): string {
  if (source.length >= 2 && source === source.toUpperCase()) {
    return replacement.toUpperCase();
  }
  if (source[0] && source[0] === source[0].toUpperCase() && source[0] !== source[0].toLowerCase()) {
    return replacement.charAt(0).toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

/**
 * 判断 token 是否像中文误识出的全大写乱码（这类绝不尝试纠错或切分）。
 */
function isLikelyGibberishForRepair(text: string, confidence: number): boolean {
  const isAllCaps = text.length >= 2 && /^[A-Z]+$/.test(text);
  if (isAllCaps && confidence < 0.72) return true;
  if (confidence < 0.22) return true;
  // 连续 4 个以上辅音且无元音（例如 FRIIEE / WRLRER / BHE）
  if (text.length >= 4 && !/[aeiouy'’]/i.test(text)) return true;
  return false;
}

/**
 * 尝试修复单个词库外的特殊字体/模糊形近误识词（如 Lel's -> Let's, vater -> water, corne -> come, ime -> time）。
 * 严格要求修复结果命中 CORE_ENGLISH_WORDS，且避免歧义猜词。
 */
export function repairVisualConfusableWord(
  text: string,
  confidence: number,
  lexicon: Set<string> | null,
  prevText?: string,
): string | null {
  if (text.length < 3 || text.length > 20) return null;
  if (lookupWord(lexicon, text)) return null;
  if (isLikelyGibberishForRepair(text, confidence)) return null;

  const lower = text.toLowerCase().replace(/[’‘`]/g, "'");

  // 0. 漏撇号的常见缩写（如 Youre -> You're, dont -> don't, doesnt -> doesn't）
  const missingApostrophe = MISSING_APOSTROPHE_CONTRACTIONS[lower];
  if (missingApostrophe) {
    return matchCase(text, missingApostrophe);
  }

  // 1. 针对整词内单位置应用视觉形近替换（例如 Lel's -> Let's, vater -> water, tne -> the, corne -> come）
  const hits = new Set<string>();
  for (const [pattern, repl] of VISUAL_SUB_RULES) {
    const flags = pattern.flags.replace('g', '');
    const singleRe = new RegExp(pattern.source, flags);
    // 枚举该规则在词内的每一处出现（每次仅替换一处，保证最小改动）
    let match: RegExpExecArray | null;
    const scanRe = new RegExp(pattern.source, 'g');
    while ((match = scanRe.exec(lower)) !== null) {
      const idx = match.index;
      const cand = lower.slice(0, idx) + match[0].replace(singleRe, repl) + lower.slice(idx + match[0].length);
      if (cand !== lower && isCoreWord(cand)) {
        hits.add(cand);
      }
    }
  }

  if (hits.size === 1) {
    const [only] = hits;
    return matchCase(text, only!);
  }

  // 若有多个候选，优先保留与原词首字母一致的唯一核心词（如 Lel's -> Let's）
  if (hits.size > 1) {
    const sameFirst = [...hits].filter((c) => c[0] === lower[0]);
    if (sameFirst.length === 1) {
      return matchCase(text, sameFirst[0]!);
    }
  }

  // 2. 紧排斜体/特殊字体常切掉词首细竖笔画（如 Georgia Italic 的 "time" -> "ime", "little" -> "ittle"）
  if (lower.length >= 3 && confidence >= 0.55) {
    const leadHits: string[] = [];
    for (const ch of SINGLE_MISSING_LEADING_CHARS) {
      const cand = ch + lower;
      if (isCoreWord(cand)) {
        leadHits.push(cand);
      }
    }
    if (leadHits.length === 1) {
      return matchCase(text, leadHits[0]!);
    }
    // 特定高确定性搭配（如 "upon a ime" / "story ime" / "good ime" -> "time"）
    if (lower === 'ime' && prevText && /^(a|story|good|what|this|next|last|every|in|on|at)$/i.test(prevText)) {
      return matchCase(text, 'time');
    }
  }

  return null;
}

/**
 * 尝试把词库外的粘连双词拆成两个合法英文词（如 inthe -> in + the, schoolbagis -> schoolbag + is, goto -> go + to）。
 * 要求：两侧均命中词库，且至少一侧是高频锚点词（或两侧均为核心词），避免误拆生僻词或乱码。
 */
export function splitMergedOcrWord(
  text: string,
  confidence: number,
  lexicon: Set<string> | null,
): [string, string] | null {
  if (!lexicon) return null;
  if (text.length < 3 || text.length > 22) return null;
  if (text.includes("'") || text.includes('’') || text.includes('-')) return null;
  if (lookupWord(lexicon, text)) return null;
  if (isLikelyGibberishForRepair(text, confidence)) return null;

  const lower = text.toLowerCase();

  // 3 字母特例：仅允许高频 2 字母词 + a（如 isa -> is + a, ina -> in + a）或 I + 2 字母高频动词（如 Iam -> I + am）
  if (lower.length === 3) {
    const left2 = lower.slice(0, 2);
    const right1 = lower.slice(2);
    if (right1 === 'a' && SPLIT_ANCHOR_WORDS.has(left2)) {
      return [text.slice(0, 2), text.slice(2)];
    }
    if (text[0] === 'I' && /^(am|do|go)$/.test(lower.slice(1))) {
      return ['I', text.slice(1)];
    }
    return null;
  }

  let bestPair: [string, string] | null = null;
  let bestScore = 0;

  for (let i = 1; i < lower.length; i += 1) {
    const leftRaw = text.slice(0, i);
    const rightRaw = text.slice(i);
    const left = lower.slice(0, i);
    const right = lower.slice(i);

    // 单字母仅允许 'a' 或 'i'（如 Iwent / abook）
    if (left.length === 1 && left !== 'i' && left !== 'a') continue;
    if (right.length === 1 && right !== 'a') continue;

    // 两侧必须都在词库中
    const leftOk = left.length === 1 ? true : lookupWord(lexicon, left);
    const rightOk = right.length === 1 ? true : lookupWord(lexicon, right);
    if (!leftOk || !rightOk) continue;

    const leftCore = isCoreWord(left);
    const rightCore = isCoreWord(right);
    const leftAnchor = SPLIT_ANCHOR_WORDS.has(left);
    const rightAnchor = SPLIT_ANCHOR_WORDS.has(right);

    // 至少一侧是高频锚点词且另一侧为核心词，或两侧均是高频词
    if (!((leftAnchor && rightCore) || (rightAnchor && leftCore) || (leftCore && rightCore && left.length >= 2 && right.length >= 2))) {
      continue;
    }

    // 优先选择核心词更长、且无单字母牵强切分的组合
    let score = (leftCore ? 4 : 1) + (rightCore ? 4 : 1) + (leftAnchor ? 3 : 0) + (rightAnchor ? 3 : 0);
    if (left.length >= 2 && right.length >= 2) score += 2;
    if (left.length >= 3 && right.length >= 3) score += 1;
    // 对 "I" 开头且后接常见动词加分
    if (left === 'i' && leftRaw === 'I' && rightCore) score += 3;

    if (score > bestScore) {
      bestScore = score;
      bestPair = [leftRaw === 'i' ? 'I' : leftRaw, rightRaw];
    }
  }

  return bestPair;
}

function clamp01(v: number): number {
  return Math.round(Math.max(0, Math.min(1, v)) * 1e6) / 1e6;
}

export function bboxToNormalizedQuad(
  box: PixelBox,
  imageWidth: number,
  imageHeight: number,
  contentBounds?: { offsetX: number; offsetY: number; width: number; height: number },
): Quad {
  const ox = contentBounds?.offsetX ?? 0;
  const oy = contentBounds?.offsetY ?? 0;
  const w = Math.max(1, contentBounds?.width ?? imageWidth);
  const h = Math.max(1, contentBounds?.height ?? imageHeight);
  const x0 = clamp01((box.x0 - ox) / w);
  const y0 = clamp01((box.y0 - oy) / h);
  const x1 = clamp01((box.x1 - ox) / w);
  const y1 = clamp01((box.y1 - oy) / h);
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

function verticalBoxOverlap(a: PixelBox, b: PixelBox): number {
  const overlap = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  const minH = Math.max(1, Math.min(a.y1 - a.y0, b.y1 - b.y0));
  return overlap / minH;
}

/**
 * 合并同一视觉行中被书脊弯曲或大号标题拆断的相邻碎片（如 Mak + ke -> Make, We + ating -> Wearing）。
 * 严格限定：Y 轴重叠足够、水平间距很小、至少一段非核心词，且拼合（或去重接缝字母 / 单步形近修复）后命中核心高频词。
 */
function tryJoinBrokenPair(
  first: OcrWord,
  second: OcrWord,
  lexicon: Set<string> | null,
): string | null {
  if (first.lineId !== second.lineId && verticalBoxOverlap(first.bbox, second.bbox) < 0.45) {
    return null;
  }
  const h1 = Math.max(1, first.bbox.y1 - first.bbox.y0);
  const h2 = Math.max(1, second.bbox.y1 - second.bbox.y0);
  const maxH = Math.max(h1, h2);
  const minH = Math.min(h1, h2);
  if (maxH / minH > 1.7) return null;

  const gapX = second.bbox.x0 - first.bbox.x1;
  if (gapX < -maxH * 0.4 || gapX > maxH * 0.85) return null;

  const a = first.text.toLowerCase();
  const b = second.text.toLowerCase();
  if (a.length < 2 || b.length < 2) return null;
  if (isCoreWord(a) && isCoreWord(b)) return null;

  const candidatesToTry: string[] = [a + b];
  // 接缝处同一字母被左右重复切入（如 Mak + ke -> Make）
  if (a[a.length - 1] === b[0]) {
    candidatesToTry.push(a + b.slice(1));
  }

  for (const cand of candidatesToTry) {
    if (isCoreWord(cand)) {
      return matchCase(first.text, cand);
    }
    const repaired = repairVisualConfusableWord(
      matchCase(first.text, cand),
      Math.max(first.confidence, second.confidence),
      lexicon,
    );
    if (repaired && isCoreWord(repaired.toLowerCase())) {
      return repaired;
    }
  }
  return null;
}

/**
 * 识别后基于词库的综合增强层：
 * 1. 先检查同行断词合并（Mak + ke -> Make, We + ating -> Wearing）；
 * 2. 语境恢复冠词（wearing q -> wearing a）；
 * 3. 查词库（含不规则变形/缩写/连字符词）；
 * 4. 未命中词库时，尝试拆分粘连双词（inthe / schoolbagis / goto / isa），同步按比例切分 bbox 与 quad；
 * 5. 若仍未命中，尝试特殊字体视觉形近字纠错（Lel's -> Let's, Nhat -> What, Roview -> Review, Youre -> You're, ime -> time）。
 */
export function refineOcrWords(
  words: readonly OcrWord[],
  lexicon: Set<string> | null,
  imageSize: { width: number; height: number },
  contentBounds?: { offsetX: number; offsetY: number; width: number; height: number },
): OcrWord[] {
  const out: OcrWord[] = [];
  const lineCounters = new Map<string, number>();

  const nextId = (lineId: string) => {
    const idx = lineCounters.get(lineId) ?? 0;
    lineCounters.set(lineId, idx + 1);
    return { id: `${lineId}-w${idx}`, indexInLine: idx };
  };

  const consumedIndices = new Set<number>();

  for (let i = 0; i < words.length; i += 1) {
    if (consumedIndices.has(i)) continue;
    const word = words[i]!;
    const prevWord = out[out.length - 1];
    const prevText = prevWord && prevWord.lineId === word.lineId ? prevWord.text : undefined;

    // 1. 尝试同行（含被 SPARSE_TEXT 拆到相邻行块的同视觉行）断词拼合（Mak + ke -> Make, We + ating -> Wearing）
    let joinedMatch: { joined: string; partnerIdx: number; partner: OcrWord } | null = null;
    for (let j = i + 1; j < Math.min(words.length, i + 8); j += 1) {
      if (consumedIndices.has(j)) continue;
      const candPartner = words[j]!;
      const joined = tryJoinBrokenPair(word, candPartner, lexicon);
      if (joined) {
        joinedMatch = { joined, partnerIdx: j, partner: candPartner };
        break;
      }
    }
    if (joinedMatch) {
      const { joined, partnerIdx, partner } = joinedMatch;
      consumedIndices.add(partnerIdx);
      const mergedBox: PixelBox = {
        x0: Math.min(word.bbox.x0, partner.bbox.x0),
        y0: Math.min(word.bbox.y0, partner.bbox.y0),
        x1: Math.max(word.bbox.x1, partner.bbox.x1),
        y1: Math.max(word.bbox.y1, partner.bbox.y1),
      };
      const nextRaw = partner.rawText ?? partner.text;
      const trailMatch = /([.,?!;:]+)$/.exec(nextRaw);
      const meta = nextId(word.lineId);
      out.push({
        ...word,
        ...meta,
        text: joined,
        rawText: trailMatch?.[1] ? `${joined}${trailMatch[1]}` : joined,
        confidence: Math.max(word.confidence, partner.confidence),
        bbox: mergedBox,
        quad: bboxToNormalizedQuad(mergedBox, imageSize.width, imageSize.height, contentBounds),
        lexiconHit: true,
      });
      continue;
    }

    // 2. 语境冠词恢复：童书字体的小写 "a" 带铅笔点时常被误识为 "q"（如 I'm wearing q -> a）
    if (word.text === 'q' && prevText && ARTICLE_A_PREDECESSORS.test(prevText)) {
      const meta = nextId(word.lineId);
      out.push({
        ...word,
        ...meta,
        text: 'a',
        rawText: 'a',
        lexiconHit: true,
      });
      continue;
    }

    if (lookupWord(lexicon, word.text)) {
      const meta = nextId(word.lineId);
      out.push({
        ...word,
        ...meta,
        lexiconHit: true,
      });
      continue;
    }

    // 尝试拆分粘连双词（如 inthe / schoolbagis / goto）
    const merged = splitMergedOcrWord(word.text, word.confidence, lexicon);
    if (merged) {
      const [left, right] = merged;
      const totalLen = left.length + right.length;
      const leftBox = slicePixelBox(word.bbox, 0, left.length, totalLen);
      const rightBox = slicePixelBox(word.bbox, left.length, totalLen, totalLen);
      const rawTail = (word.rawText ?? word.text).replace(/^.*?([.,?!;:]+)$/, '$1');
      const hasTrailPunct = /^[.,?!;:]+$/.test(rawTail) && (word.rawText ?? word.text) !== rawTail;

      const leftMeta = nextId(word.lineId);
      out.push({
        ...word,
        ...leftMeta,
        text: left,
        rawText: left,
        bbox: leftBox,
        quad: bboxToNormalizedQuad(leftBox, imageSize.width, imageSize.height, contentBounds),
        lexiconHit: true,
      });

      const rightMeta = nextId(word.lineId);
      out.push({
        ...word,
        ...rightMeta,
        text: right,
        rawText: hasTrailPunct ? `${right}${rawTail}` : right,
        bbox: rightBox,
        quad: bboxToNormalizedQuad(rightBox, imageSize.width, imageSize.height, contentBounds),
        lexiconHit: true,
      });
      continue;
    }

    // 尝试特殊字体视觉形近修复（仅命中核心高频词时才采纳）
    const repaired = repairVisualConfusableWord(word.text, word.confidence, lexicon, prevText);
    if (repaired) {
      const meta = nextId(word.lineId);
      const raw = word.rawText ?? word.text;
      const trailMatch = /([.,?!;:]+)$/.exec(raw);
      const nextRaw = trailMatch?.[1] ? `${repaired}${trailMatch[1]}` : repaired;
      out.push({
        ...word,
        ...meta,
        text: repaired,
        rawText: nextRaw,
        lexiconHit: true,
      });
      continue;
    }

    const meta = nextId(word.lineId);
    out.push({
      ...word,
      ...meta,
      lexiconHit: false,
    });
  }

  return out;
}

function quadMinOverlap(a: Quad, b: Quad): number {
  const x0 = Math.max(a[0].x, b[0].x);
  const y0 = Math.max(a[0].y, b[0].y);
  const x1 = Math.min(a[2].x, b[2].x);
  const y1 = Math.min(a[2].y, b[2].y);
  if (x1 <= x0 || y1 <= y0) return 0;
  const inter = (x1 - x0) * (y1 - y0);
  const areaA = Math.max(1e-6, (a[2].x - a[0].x) * (a[2].y - a[0].y));
  const areaB = Math.max(1e-6, (b[2].x - b[0].x) * (b[2].y - b[0].y));
  return inter / Math.min(areaA, areaB);
}

/**
 * 融合主扫描（局部背景归一化 + PSM 11）与辅助扫描（自然灰度 + PSM 3）：
 * - 若同一空间位置主扫描未识别出可信词，或辅助扫描给出了显著更高置信度且更完整的词，则采用辅助扫描词；
 * - 若辅助扫描在全新位置发现了置信度 >= 0.48 的可信英文词（如绘本对话框气泡内句子），直接补入并保留其行信息。
 */
export function mergeOcrPasses(
  primaryWords: readonly OcrWord[],
  primaryLines: readonly OcrLine[],
  secondaryWords: readonly OcrWord[],
  secondaryLines: readonly OcrLine[],
  isWordTrusted: (word: OcrWord) => boolean,
): { words: OcrWord[]; lines: OcrLine[] } {
  if (secondaryWords.length === 0) {
    return { words: [...primaryWords], lines: [...primaryLines] };
  }

  const mergedWords = [...primaryWords];
  const mergedLines = [...primaryLines];
  const existingLineIds = new Set(primaryLines.map((l) => l.id));
  const secLineById = new Map(secondaryLines.map((l) => [l.id, l]));

  for (const cand of secondaryWords) {
    if (!isWordTrusted(cand)) continue;

    let bestIdx = -1;
    let bestOv = 0;
    const candLower = cand.text.toLowerCase();
    const candCx = (cand.quad[0].x + cand.quad[2].x) * 0.5;
    const candCy = (cand.quad[0].y + cand.quad[2].y) * 0.5;

    for (let i = 0; i < mergedWords.length; i += 1) {
      const existing = mergedWords[i]!;
      const ov = quadMinOverlap(existing.quad, cand.quad);
      if (ov > bestOv) {
        bestOv = ov;
        bestIdx = i;
      }
      // 同一位置的同名词即使框略有偏移（例如大号标题）也视为重叠，防止双扫描重复出词
      if (ov < 0.42 && existing.text.toLowerCase() === candLower) {
        const exCx = (existing.quad[0].x + existing.quad[2].x) * 0.5;
        const exCy = (existing.quad[0].y + existing.quad[2].y) * 0.5;
        const tolX = Math.max(0.055, existing.quad[2].x - existing.quad[0].x);
        const tolY = Math.max(0.04, existing.quad[2].y - existing.quad[0].y);
        if (Math.abs(exCx - candCx) < tolX && Math.abs(exCy - candCy) < tolY) {
          bestOv = 0.5;
          bestIdx = i;
        }
      }
    }

    if (bestOv >= 0.42 && bestIdx >= 0) {
      const cur = mergedWords[bestIdx]!;
      const curTrusted = isWordTrusted(cur);
      const curLower = cur.text.toLowerCase();
      const candIsCore = isCoreWord(candLower);
      const curIsCore = isCoreWord(curLower);
      const candExtendsCur =
        candLower.length > curLower.length && candLower.includes(curLower) && candIsCore;

      if (
        !curTrusted ||
        (candExtendsCur && cand.confidence >= cur.confidence - 0.1) ||
        (candIsCore && !curIsCore && cand.confidence >= cur.confidence - 0.1) ||
        (cand.confidence > cur.confidence + 0.12 && cand.text.length >= cur.text.length)
      ) {
        mergedWords[bestIdx] = {
          ...cand,
          id: cur.id,
          lineId: cur.lineId,
          indexInLine: cur.indexInLine,
        };
      }
      continue;
    }

    // 全新位置补词：要求中等以上置信度，防止从插图里带入伪词
    if (cand.confidence >= 0.48) {
      mergedWords.push(cand);
      if (!existingLineIds.has(cand.lineId)) {
        const secLine = secLineById.get(cand.lineId);
        if (secLine) {
          mergedLines.push(secLine);
          existingLineIds.add(cand.lineId);
        }
      }
    }
  }

  return { words: mergedWords, lines: mergedLines };
}
