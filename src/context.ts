/**
 * 从事件里提取「最近这段对话」的事实，以及引用文本的净化。
 *
 * 两个原则：
 * 1. **只给事实**：谁最后说话、它上次开口有没有被接；原话只在「上下文可能丢了」时才用。
 * 2. **只读已经进过上下文的 text**，不碰 meta 里的原始报文；引用前把渠道标记剥掉，
 *    免得把一个渠道的表情语法带进另一个渠道（主人反馈过符号露出的问题）。
 */
import type { EventEnvelope } from 'cortico/core/types.ts';

/** 引用最多保留多少个字（超出加省略号）。 */
export const MAX_QUOTE_CHARS = 72;

export interface ThreadLine {
  /** epoch ms。 */
  at: number;
  text: string;
  /** 写这条消息的事件类型（用它算渠道名）；缺省表示不知道来源。 */
  type?: string;
  /** 发信人 id（宿主给的 senderKey）；缺省表示渠道没提供。 */
  senderKey?: string;
  /** 事件自带的元信息（判群聊/私聊要用）；缺省表示没有。 */
  meta?: Record<string, unknown>;
}

export interface Thread {
  /** 最后一条人侧消息。 */
  lastUser: ThreadLine | null;
  /** 它自己最后一次「说话」的事件（桌宠/控制台的 self 记录）。 */
  lastSelf: (ThreadLine & { answered: boolean }) | null;
  /** 最近几条人侧消息（旧→新，最多 40 条），用来找回「它那句话在回谁」。 */
  users: ThreadLine[];
}

/** 渠道标记：`【表情,动作】`、`<wink>`、`sticker:xx`、附件占位、宿主的回复提示。 */
const MARKERS: readonly RegExp[] = [
  /【[^】]{0,80}】/g,
  /<[^>\n]{1,24}>/g,
  /sticker:[^\s,，。；:：]+/gi,
  /\[blob [^\]]{0,80}\]/g,
  // AstrBot 会在正文尾部挂一句「（回复这条 qq 消息用 astrbot_send_message）」，那是给它的操作提示。
  /（回复这条[^）\n]{0,60}）/g,
  /\(use [\w-]{1,40} to reply to this[^)\n]{0,40}\)/gi,
  // 飞书会在正文尾部挂 `(chatId: … · messageId: … · from: …)`，同样是给它的附注。
  /\((?:chatId|messageId|from)[^)\n]{0,160}\)/g,
];

/** 去掉开头的时间前缀，例如 `[23:41] `。 */
const TIME_PREFIX = /^\[[\d:]{3,8}\]\s*/;

/**
 * 去掉宿主拼出来的信封前缀：`[微信 13:44:13] o9cq80-Y…: `。
 * 只剥开头一到两对方括号，外加一个「名字:」；正文里真正的方括号不受影响。
 */
const ENVELOPE_SEGMENTS: readonly RegExp[] = [
  /^#\d{1,24}\s*/,
  /^\[[^\]\n]{0,60}\]\s*/,
  /^【[^】\n]{0,60}】\s*/,
  /^[:：]\s*/,
];

/**
 * 反复剥掉开头的信封片段，直到开头不再是信封。
 *
 * 各家顺序不一样：`[微信 13:44:13] 名字: `、`[私聊 17:20]：#123 内容`、
 * `【QQ私聊 17:20 名字(QQ:123)】：#123 内容`。按片段循环剥，比写死一种顺序稳。
 */
function stripEnvelope(text: string): string {
  let rest = text.trimStart();
  for (let guard = 0; guard < 8; guard += 1) {
    const before = rest;
    for (const pattern of ENVELOPE_SEGMENTS) rest = rest.replace(pattern, '');
    if (rest === before) break;
  }
  return rest;
}

/**
 * 净化一段引用：剥掉渠道标记与时间前缀，压平空白，按字符数截断。
 * 全是标记时返回空串——调用方据此决定「这条不值得引用」。
 */
export function sanitizeQuote(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let text = stripEnvelope(raw).replace(TIME_PREFIX, '');
  for (const pattern of MARKERS) text = text.replace(pattern, '');
  text = text.replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const chars = [...text];
  return chars.length <= MAX_QUOTE_CHARS ? text : `${chars.slice(0, MAX_QUOTE_CHARS).join('')}…`;
}

/** 从 `.self` 事件里取它说的话；`meta.beats` 是桌宠的逐句记录。 */
export function selfSpeechText(event: EventEnvelope): string {
  const meta = (event.meta ?? {}) as Record<string, unknown>;
  const raw = typeof event.text === 'string' ? event.text : '';
  // 有的渠道在 meta.text 里放干净的原话，event.text 只是「已发送」的信封（QQ 系插件）。
  if (meta.self === true && typeof meta.text === 'string' && meta.text.trim()) return meta.text;
  // 只有 say/ask 算「说话」；activity（工具动作）不算
  if (meta.kind !== 'say' && meta.kind !== 'ask') {
    // 有的渠道把它自己发出去的那句也记成 .self（OneBot 一类：`#12 [私聊 17:20] 你: 内容`）。
    // 没有 kind 就看行首是不是它自己的称呼，免得把动作记录当成原话。
    return /(?:\]|^)\s*(?:你|我|You|you)[:：]\s*\S/.test(raw) ? raw : '';
  }
  const beats = meta.beats;
  if (Array.isArray(beats)) {
    const parts: string[] = [];
    for (const beat of beats) {
      if (!beat || typeof beat !== 'object') continue;
      const text = (beat as { text?: unknown }).text;
      if (typeof text === 'string' && text.trim()) parts.push(text);
    }
    if (parts.length) return parts.join(' ');
  }
  if (typeof meta.question === 'string' && meta.question.trim()) return meta.question;
  return typeof event.text === 'string' ? event.text : '';
}

/**
 * 从事件里能看出的会话类型：私聊 / 群聊；看不出返回 null。
 *
 * 渠道插件把会话信息放在 `meta.conv.kind`（微信桥）或 `meta.target.kind`（官方 QQ 插件：c2c/group/channel/dms）（微信桥用 `private`），有的只用 `meta.kind`
 * （`message/private`）。这里只认关键词，不认具体渠道：群聊里说话的人可能不是主人，
 * 所以「引用主人原话」这件事必须先能分辨出会话类型。
 */
export function conversationKindOf(event: EventEnvelope): 'private' | 'group' | null {
  const meta = (event.meta ?? {}) as Record<string, unknown>;
  const candidates: unknown[] = [];
  const target = meta.target;
  if (target && typeof target === 'object') candidates.push((target as Record<string, unknown>).kind);
  const conv = meta.conv;
  if (conv && typeof conv === 'object') candidates.push((conv as Record<string, unknown>).kind);
  // 有的渠道把会话写成一串地址：`private:123` / `group:456`（QQ 系插件）。
  else if (typeof conv === 'string') candidates.push(conv);
  candidates.push(meta.kind, meta.chatType, meta.conversationType);
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const kind = candidate.toLowerCase();
    if (kind.includes('private') || kind.includes('c2c') || kind.includes('direct') || kind.includes('dm') || kind.includes('friend') || kind.includes('p2p')) {
      return 'private';
    }
    if (kind.includes('group') || kind.includes('channel') || kind.includes('room') || kind.includes('guild')) {
      return 'group';
    }
  }
  return null;
}

/**
 * 只有「消息」类事件能进引用：戳一戳、摸一下、被拖动都不是话。
 * 人侧活动（判安静、判有没有人接话）仍然算它们。
 */
export function isMessageEvent(type: string): boolean {
  return type.endsWith('.message');
}

/**
 * 从事件序列里取最近一条人侧消息与最后一条自述发言。
 * `isPerson` 与叫醒判定共用同一套（渠道无关），保证口径一致。
 * 这里只挑出「最新一条消息」，能不能引用由调用方按信任模型决定——
 * 先筛可信再取最新，会让「最新那条不可信」时错把一条旧话当最新（实测踩过）。
 */
export function buildThread(
  events: readonly EventEnvelope[],
  opts: {
    isPerson: (event: EventEnvelope) => boolean;
  },
): Thread {
  let lastUser: ThreadLine | null = null;
  const users: ThreadLine[] = [];
  let lastSelf: (ThreadLine & { answered: boolean }) | null = null;
  // 「它上次开口有没有被接」看的是所有对话；引用另按 isQuotable 收紧
  let lastAnyPersonAt = 0;

  for (const event of events) {
    const at = Date.parse(event.ts);
    if (!Number.isFinite(at)) continue;

    if (opts.isPerson(event)) {
      if (!lastAnyPersonAt || at >= lastAnyPersonAt) lastAnyPersonAt = at;
      if (!isMessageEvent(event.type)) continue;
      const text = sanitizeQuote(event.text);
      if (text && (!lastUser || at >= lastUser.at)) {
        lastUser = { at, text, type: event.type, senderKey: event.senderKey, meta: event.meta };
        users.push(lastUser);
        if (users.length > 40) users.shift();
      }
      continue;
    }
    // 渠道插件把「它自己发出去的那句」标成 speak（qq-official.sent 等），
    // 和桌宠的 .self 一样算它说的话，只是文字要从信封里取。
    const spoken = event.type.endsWith('.self') || (event.meta as Record<string, unknown> | undefined)?.self === true
      ? selfSpeechText(event)
      : Array.isArray(event.tags) && event.tags.includes('speak') && typeof event.text === 'string'
        ? event.text
        : '';
    if (!spoken) continue;
    // 信封里带着它自己的称呼（`#14 [私聊 15:23] 你: …`），去掉了才能当原话用。
    const text = sanitizeQuote(spoken).replace(/^(?:\u4f60|\u6211|You|you)[:：]\s*/, '');
    if (!text) continue;
    if (!lastSelf || at >= lastSelf.at) lastSelf = { at, text, type: event.type, senderKey: event.senderKey, answered: false };
  }

  // 它说完之后有人接话 → 不算「没人接」；这里用全部人侧事件，不受引用筛选影响
  if (lastSelf && lastAnyPersonAt > lastSelf.at) lastSelf.answered = true;
  return { lastUser, lastSelf, users };
}
