/**
 * 模型读到的文本（叫醒事件正文），中文与英文两版。
 *
 * 语言跟 Coopanion 的模型文本语言走：应用语言是 zh / zh-Hant 用中文，其余用英文。
 * 应用语言从部署目录的 config.json 现读；读不到时按中文。
 *
 * 正文落到上下文里是 user 消息中的一行（internal 投递，不进 system 前缀），
 * 所以带上 [时刻][作息] 标记，让 Coo 一眼看出这是机制在说话，不是对方发言。
 *
 * P3 起是「轻量内容感知」：默认只给事实（安静多久、它上次开口有没有被接），
 * 原话引用只在「上下文可能丢了」时才会传进来（见 world.ts 的 stale 判定）。
 * 措辞保持渠道中性——不写「气泡」「微信」，避免暗示某个渠道。
 */
import { readFileSync } from 'node:fs';

export type ModelLanguage = 'zh' | 'en';

/**
 * config.json 的 `language` → 模型文本语言。
 * 与 Coopanion core/language.ts 的 modelLanguage 同一条规则：zh 与 zh-Hant（以及缺省）用中文，其余用英文。
 */
export function modelLanguageOf(value: unknown): ModelLanguage {
  return value === 'zh' || value === 'zh-Hant' || typeof value !== 'string' ? 'zh' : 'en';
}

/** 从一份部署的 config.json 读应用语言；文件缺失或读不成 JSON 时按中文。 */
export function modelLanguageOfConfigFile(file: string): ModelLanguage {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { language?: unknown };
    return modelLanguageOf(raw.language);
  } catch {
    return 'zh';
  }
}

export interface NudgeQuote {
  /** 当地时刻 HH:MM。 */
  at: string;
  /** 这句话来自哪个渠道（可读名，如「微信」「对话窗口」）；缺省时不写。 */
  channel?: string;
  text: string;
  /** 它说完之后有没有人接话（只对「它自己说的话」有意义）。 */
  answered?: boolean;
  /** 会话类型：私聊 / 群聊（宿主给了才写）。 */
  kind?: 'private' | 'group';
}

export interface NudgeLine {
  /** 使用者那边的本地时刻，HH:MM。 */
  at: string;
  /** 这次安静了多久（分钟）。 */
  quietMinutes: number;
  /** 这一段安静里不是第一次叫醒。 */
  again: boolean;
  /** 这一段安静里已经叫了几次（用来轮换收尾句）。 */
  round: number;
  /** 它上一次开口有没有被接——只给事实，不含内容。 */
  unanswered: boolean;
  /** 开启搭话意愿时的「上次搭话还没人接」事实句（自定义文案）；缺省用内置句。 */
  unansweredText?: string;
  /** 主人是否在电脑前：锁屏 / 长时间没输入（二者只出一个）。 */
  away?: { kind: 'locked' } | { kind: 'idle'; idleMinutes: number } | null;
  /** 最近这条消息来自不该引用的渠道时，只说去哪个渠道看，不给内容。 */
  channelHint?: string;
  /** 提示里那个渠道的会话类型（私聊 / 群聊）。 */
  hintKind?: 'private' | 'group';
  /** 最新那条来自没登记过的渠道：消息确实来了，开头就别再说「没有人跟你说话」。 */
  quietOnly?: boolean;
  /** 最后一次对话里对方说的那条：渠道与发信人都可信时才给原文。 */
  exchange?: NudgeQuote | null;
  /** 最后一次对话只知道「什么时候、在哪个渠道」：只报这两个事实。 */
  exchangeBare?: { at: string; channel: string } | null;
  quoteSelf?: NudgeQuote | null;
  /** 念头：用户写的小主意，抽中才有；收尾句前单独一行，原句、无标签。 */
  thought?: string;
  /** 记日志提醒句：接在开场第一句后面（开关打开时才有）。 */
  recordHint?: string;
}

/** 正文上限（字符数）；超了先丢引用。 */
const MAX_BODY_CHARS = 440;

/**
 * 唯一的收尾句：每次都保留「说话 / 用工具 / 结束」三个选项。
 * 1.2.0 起不写称呼：接了几个渠道时，跟 Coo 说话的人各不相同，正文不假设只有一个固定的人。
 */
const CLOSING: Record<ModelLanguage, string> = {
  zh: '想说话就用你平时的方式说一句，想做事就用工具，不想就结束这一轮。',
  en: 'If you want to say something, say it the way you usually do; use your tools if you have something to do; otherwise end this turn.',
};
const OPENINGS: Record<ModelLanguage, (line: NudgeLine) => string> = {
  zh: (line) => `[${line.at}] [作息] 安静了约 ${line.quietMinutes} 分钟，没有人跟你说话。`,
  en: (line) => `[${line.at}] [rhythm] It has been quiet for about ${line.quietMinutes} minutes; nobody is talking to you.`,
};

/** 有人说过话、但那个渠道没登记：只报安静了多久，不评判有没有人在说话。 */
const QUIET_OPENINGS: Record<ModelLanguage, (line: NudgeLine) => string> = {
  zh: (line) => `[${line.at}] [作息] 安静了约 ${line.quietMinutes} 分钟。`,
  en: (line) => `[${line.at}] [rhythm] It has been quiet for about ${line.quietMinutes} minutes.`,
};

const UNANSWERED_FACT: Record<ModelLanguage, string> = {
  zh: '你前面说过一句，还没人接。',
  en: 'You spoke up earlier and nobody has answered yet.',
};

/** 主人在不在电脑前的一句话事实。锁屏与空闲互斥（调用方先判），两边共用同一套措辞。 */
export function awaySentence(
  language: ModelLanguage,
  away: { kind: 'locked' } | { kind: 'idle'; idleMinutes: number },
  user: string,
): string {
  if (away.kind === 'locked') {
    return language === 'zh'
      ? `${user}现在不在电脑前（屏幕锁着）。`
      : `${user} is not at the computer right now (the screen is locked).`;
  }
  return language === 'zh'
    ? `电脑已经 ${away.idleMinutes} 分钟没动过了，${user}或许不在电脑前。`
    : `The computer has been idle for ${away.idleMinutes} minutes; ${user} may not be at the desk.`;
}

/**
 * 拼出叫醒正文。
 * `round` 驱动收尾句轮换（防复读）；引用存在时给两行，总长超限就先丢引用。
 */
export function nudgeText(language: ModelLanguage, line: NudgeLine): string {
  const user = language === 'zh' ? 'ta' : 'the person';
  /** 事实行（channelHint / away / unanswered）；丢字时最后才动它们。 */
  const facts: string[] = [];
  const quotes: string[] = [];
  let thought = line.thought?.trim() || undefined;
  const kindName = (kind?: 'private' | 'group'): string => {
    if (kind === 'private') return language === 'zh' ? '私聊' : ' private';
    if (kind === 'group') return language === 'zh' ? '群聊' : ' group';
    return '';
  };
  // 渠道名 + 会话类型：「QQ私聊」「微信群聊」
  const placeOf = (channel: string | undefined, kind?: 'private' | 'group'): string =>
    `${channel ?? ''}${kindName(kind)}`;

  // 渠道没登记/发信人不熟：只说「最后一次对话在哪儿」，正文里不带原话
  if (line.channelHint) {
    facts.push(language === 'zh'
      ? `最后一次对话在${placeOf(line.channelHint, line.hintKind)}。`
      : `The last exchange was on ${placeOf(line.channelHint, line.hintKind)}.`);
  }
  // 锁屏与空闲互斥：锁屏只说锁屏，没锁才说空闲
  if (line.away) facts.push(awaySentence(language, line.away, user));
  // 渠道、私聊/群聊拼一处：让它一眼看出「在哪儿、跟谁」
  const exchangeWhere = (quote: NudgeQuote): string => placeOf(quote.channel, quote.kind);
  if (line.exchange) {
    quotes.push(language === 'zh'
      ? `[${line.exchange.at}] 最后一次对话（${exchangeWhere(line.exchange)}）：「${line.exchange.text}」`
      : `[${line.exchange.at}] The last exchange (${exchangeWhere(line.exchange)}): "${line.exchange.text}"`);
  } else if (line.exchangeBare) {
    quotes.push(language === 'zh'
      ? `[${line.exchangeBare.at}] 最后一次对话在${exchangeWhere(line.exchangeBare)}。`
      : `[${line.exchangeBare.at}] The last exchange was on ${exchangeWhere(line.exchangeBare)}.`);
  }
  if (line.quoteSelf) {
    // 自己那句只在渠道和上一条不同时才重复点名
    // 上面那行（引用原话 / 只说在哪儿 / 渠道提示）已经点过名的渠道，这里不再重复
    const namedChannel = line.exchange?.channel ?? line.exchangeBare?.channel ?? line.channelHint ?? '';
    const sameChannel = !!namedChannel && namedChannel === line.quoteSelf.channel;
    const selfWhere = line.quoteSelf.channel && !sameChannel
      ? (language === 'zh' ? `（${line.quoteSelf.channel}）` : ` (${line.quoteSelf.channel})`)
      : '';
    // 原话自带句号时别再补一个
    const tail = /[。！？!?….]$/.test(line.quoteSelf.text) ? '' : language === 'zh' ? '。' : '.';
    quotes.push(language === 'zh'
      ? `[${line.quoteSelf.at}] 你说${selfWhere}：「${line.quoteSelf.text}」${line.quoteSelf.answered ? tail : '，还没人接话。'}`
      : `[${line.quoteSelf.at}] You said${selfWhere}: "${line.quoteSelf.text}"${line.quoteSelf.answered ? tail : ', and nobody has replied.'}`);
  }
  // 事实之间是 AND：away 不会挤掉它；只有 quoteSelf 已经写明「还没人接话」时才省略这一行
  if (line.unansweredText) facts.push(line.unansweredText);
  else if (line.unanswered && !line.quoteSelf) facts.push(UNANSWERED_FACT[language]);

  const opening = (line.quietOnly ? QUIET_OPENINGS : OPENINGS)[language](line);
  // 记日志提醒接在第一句后面：中文直接连着，英文句号后留一个空格。
  const record = line.recordHint?.trim();
  const greeting = record ? `${opening}${language === 'zh' ? '' : ' '}${record}` : opening;
  const closing = CLOSING[language];
  const build = (): string => [greeting, ...facts, ...quotes, ...(thought ? [thought] : []), closing].join('\n');

  let body = build();
  // 超长时按 引用 → 念头 → 事实 的次序丢；开场句与收尾句永不丢
  while (body.length > MAX_BODY_CHARS) {
    if (quotes.length) quotes.pop();
    else if (thought) thought = undefined;
    else if (facts.length) facts.pop();
    else break;
    body = build();
  }
  return body;
}
