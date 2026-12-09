/**
 * Recognizes wake-word-prefixed rest commands locally, including English and Chinese phrases.
 * 在本地识别以唤醒词开头的休息指令，支持英文和中文表达。
 */
const CLEANUP = /[^a-z0-9'\u3400-\u9fff]+/g;
const WORD = /[a-z0-9]+(?:'[a-z]+)?/g;
const LATIN_WAKEWORDS = ['reachy', 'reechy', 'reachi', 'reachie', 'richie', 'ritchie'];
const CHINESE_WAKEWORDS = ['瑞奇', '瑞琪', '睿奇'];
const SLEEP_WORDS = new Set([
  'bedtime', 'break', 'breather', 'nap', 'pause', 'relax', 'rest', 'quiet',
  'sleep', 'standby', 'stop', 'wait',
]);
const SLEEP_PHRASES = [
  'call it a day', 'go to bed', 'go to sleep', 'have a break', 'have a rest',
  'lie down', 'power down', 'power off', 'shut down', 'take a break',
  'take a breather', 'take a nap', 'take a rest', 'take five', 'wind down',
  'wait a bit', 'wait a minute', 'wait a moment', 'hold on', 'give me a minute',
  'give me a moment', 'take some time off', 'time off', "that's enough for now",
  "that's all", "i'm done for now", "we're done for now",
];
const CHINESE_SLEEP_CUES = [
  '休息', '歇一下', '歇一歇', '歇一会', '歇会', '歇会儿', '睡', '暂停',
  '停一下', '停一会', '停会儿', '待机', '休眠', '安静', '放松', '收起来',
  '缓一缓', '先停',
];
const ENGLISH_NEGATIONS = new Set(['can\'t', 'cannot', "don't", 'never', 'not', "shouldn't", "won't"]);
const CHINESE_NEGATION_ENDINGS = [
  '不要再', '不能再', '不想再', '先不要', '先别', '别再', '不要', '不必',
  '不能', '不想', '不愿', '不应', '不该', '不去', '不需要', '不用', '不会',
  '无需', '别', '不',
];
const CHINESE_AFFIRMATIVE_QUESTIONS = ['要不要', '是不是该', '该不该', '为什么不', '为何不'];

/**
 * Normalizes punctuation, spacing, and letter case before matching an intent.
 * 在意图匹配前统一标点、空格和字母大小写。
 */
function normalize(text: string): string {
  return text.normalize('NFKC').toLocaleLowerCase().replace(CLEANUP, ' ').trim();
}

function editSimilarity(left: string, right: string): number {
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  const current = new Array<number>(right.length + 1);
  for (let i = 1; i <= left.length; i += 1) {
    current[0] = i;
    for (let j = 1; j <= right.length; j += 1) {
      current[j] = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1),
      );
    }
    for (let j = 0; j <= right.length; j += 1) previous[j] = current[j];
  }
  return 1 - previous[right.length] / Math.max(left.length, right.length, 1);
}

/**
 * Locates the first recognized English or Chinese wake-word alias.
 * 定位最先出现的英文或中文唤醒词别名。
 */
function wakeWordEnd(text: string): number | null {
  const positions: number[] = [];
  for (const match of text.matchAll(WORD)) {
    const token = match[0];
    const end = (match.index ?? 0) + token.length;
    if (LATIN_WAKEWORDS.includes(token)) positions.push(end);
    else if (token.length >= 6 && Math.max(...LATIN_WAKEWORDS.map((alias) => editSimilarity(token, alias))) >= 0.8) positions.push(end);
  }
  for (const alias of CHINESE_WAKEWORDS) {
    const position = text.indexOf(alias);
    if (position >= 0) positions.push(position + alias.length);
  }
  return positions.length ? Math.min(...positions) : null;
}

/**
 * Avoids treating negated requests as commands to rest.
 * 避免把带有否定语气的内容误判为休息指令。
 */
function isNegated(text: string, cueStart: number): boolean {
  const prefix = text.slice(0, cueStart);
  const previousWords = [...prefix.matchAll(WORD)].slice(-5).map((match) => match[0]);
  if (/(?:^|\s)why don't you(?:\s|$)|(?:^|\s)why not(?:\s|$)/.test(prefix)) return false;
  if (previousWords.some((word) => ENGLISH_NEGATIONS.has(word))) return true;
  const chinesePrefix = prefix.slice(-12);
  if (CHINESE_AFFIRMATIVE_QUESTIONS.some((question) => chinesePrefix.includes(question))) return false;
  return CHINESE_NEGATION_ENDINGS.some((ending) => chinesePrefix.endsWith(ending));
}

/**
 * Mirrors src/chat/intent.py for wake-word-prefixed rest commands and ignores negated cues.
 * 与 src/chat/intent.py 保持一致，只识别唤醒词后的休息指令，并忽略否定语境。
 * @param transcript Speech transcription to classify. / 待分类的语音转写文本。
 * @returns Whether the text requests rest or sleep. / 文本是否包含休息或睡眠请求。
 */
export function isSleepCommand(transcript: string): boolean {
  const text = normalize(transcript);
  const end = wakeWordEnd(text);
  if (end === null) return false;
  const command = text.slice(end).trim();
  if (!command) return false;

  const cuePositions: number[] = [];
  for (const cue of CHINESE_SLEEP_CUES) {
    const position = command.indexOf(cue);
    if (position >= 0) cuePositions.push(position);
  }
  for (const phrase of SLEEP_PHRASES) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const match of command.matchAll(new RegExp(`(?<![a-z0-9'])${escaped}(?![a-z0-9'])`, 'g'))) {
      cuePositions.push(match.index ?? 0);
    }
  }
  for (const match of command.matchAll(WORD)) {
    const token = match[0];
    if (SLEEP_WORDS.has(token)) cuePositions.push(match.index ?? 0);
    else if (token.length >= 4 && Math.max(...[...SLEEP_WORDS].map((cue) => editSimilarity(token, cue))) >= 0.84) cuePositions.push(match.index ?? 0);
  }
  return cuePositions.some((position) => !isNegated(command, position));
}
