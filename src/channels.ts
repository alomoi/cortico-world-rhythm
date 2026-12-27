/**
 * 「哪个渠道说的话可以引用」这张表。
 *
 * 为什么要管：一条带引用的事件进的是 origin=internal 的事件，桌宠会把「谁说了哪句话」
 * 当成可信的上下文。别人写的字一旦原样进提示词，就构成提示词注入（injection risk）。
 * 所以默认一条都不引用：任何渠道只提示「XX 上有新的消息」，不带原文。
 *
 * 信任从哪来：只从设置里来——用户在面板里给某个渠道填上发信人的账号 id（不是昵称），
 * 这个渠道里只有这些 id 说的话可以原样引用；没填就只提示渠道名。
 * 不内置白名单：装好不动设置时，任何渠道的内容都进不了提示词。
 *
 * 对话窗口（`desktop-pet`）是桌宠自己的窗口，里面的对话本来就在上下文中，永远可引用。
 * `console`（桌宠的控制台窗口）既不引用也不提示，那里是用户跟桌宠调试用的。
 * 群聊一律不引用内容：群号、群名、发言者都可以被第三方改。
 *
 * 这张表在 `<dataDir>/rhythm/channels.json`，一行 = 一个渠道的显示名和发信人。
 * 为什么不放 config.json：配置面只有标量和二元数组，摆不下「渠道 + 一串 id」这种结构，
 * World 也没有写入配置的通道。
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { writeJsonAtomic } from './state.ts';

/** 框架自己的对话窗口（气泡 + 对话页）。 */
export const CONVERSATION_CHANNEL = 'desktop-pet';

/** 对话窗口在正文里的名字（框架自带，不需要用户设置）。 */
export const CONVERSATION_LABEL: Record<'zh' | 'en', string> = {
  zh: '对话窗口',
  en: 'the chat window',
};

/** 不干涉也不引用：Coo 自己的控制台窗口。 */
export const IGNORED_CHANNELS: readonly string[] = ['console'];

/**
 * 核对过「发信人 id 是账号」的渠道。只有这些渠道的原话才可能进正文：
 * 判断依据是插件源码——senderKey 取自协议层的账号标识（openid / QQ 号 / wxid），不是昵称。
 * 没核对过的渠道一律只给渠道提示：宁可丢引用，也不能把外人说的话当成主人的引用。
 */
export interface ChannelRow {
  /** 渠道前缀，即事件类型里第一个点之前的部分（`qq.message` → `qq`）。 */
  channel: string;
  /** 正文里用的名字；留空则用内置默认（`qq` → 「QQ」）。 */
  alias: string;
  /** 可信发信人的账号 id；留空表示「只提示渠道，不引用内容」。 */
  senders: string[];
}

export interface ChannelTable {
  version: 1;
  _note: string;
  channels: ChannelRow[];
}

const NOTE =
  '这个文件记录每个渠道怎么显示、以及哪些发信人的原话可以进提示词。'
  + '发信人一栏留空 = 只提示「这个渠道有新消息」，不引用内容；填了账号 id（不是昵称）= 只引用这些人的话。'
  + '升级时只会补上缺失的渠道，不会覆盖你改过的行。';

/** 内置渠道名：没有别名时用它，比直接写前缀好读。 */
const BUILTIN_LABELS: Record<string, string> = {
  qq: 'QQ',
  'qq-official': 'QQ',
  clawbridge: '微信',
  'wechat-clawbridge': '微信',
  'wechat-claw': '微信',
  astrbot: 'AstrBot',
  telegram: 'Telegram',
  discord: 'Discord',
  slack: 'Slack',
  lark: '飞书',
  feishu: '飞书',
  dingtalk: '钉钉',
};

/**
 * 出厂不预先登记任何渠道：谁能被引用完全交给用户自己填。
 * 面板会先画一行空白格子（带灰字提示），让人知道该怎么填。
 */
const SEED_ROWS: readonly ChannelRow[] = [];

export function channelsPath(dataDir: string): string {
  return join(dataDir, 'rhythm', 'channels.json');
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** 事件类型 → 渠道前缀。 */
export function channelOf(type: string): string {
  const head = type.split('.')[0] ?? '';
  return head.trim().toLowerCase();
}

/** 发信人 id：宿主给的是 `senderKey`，个别渠道写在 meta 里。只收字符串与数字。 */
/**
 * 引用判定用的发信人 id：只认宿主给的 `senderKey`。
 * 不从 meta 里捞「看起来像 id」的字段——那里可能是昵称，
 * 一旦用昵称去匹配白名单，别人改个昵称就能凒成“可信”。
 * 拿不到 id 就不引用（只提渠道名）。
 */
export function senderOf(event: { senderKey?: string; type?: string; meta?: Record<string, unknown> }): string {
  void event.meta;
  const raw = typeof event.senderKey === 'string' ? event.senderKey.trim() : '';
  if (!raw) return '';
  return bareId(raw, channelOf(event.type ?? ''));
}

/**
 * 把发信人串收成「一个人的编号」：有的渠道会带上自己的前缀或会话类型。
 *
 * - `feishu.ou_xxx` → `ou_xxx`（飞书：`senderKey: 'feishu.' + openId`）
 * - `private:123456` → `123456`（QQ 系：`senderKey` 是会话地址）
 * - `group:456` 原样留着——群消息本来就不引用，留着更好排查。
 */
function bareId(raw: string, channel: string): string {
  let id = raw;
  if (channel && id.toLowerCase().startsWith(`${channel}.`)) id = id.slice(channel.length + 1);
  if (id.toLowerCase().startsWith('private:')) id = id.slice('private:'.length);
  return id.trim();
}

/**面板上展示“最近说话的人”时的宽松取值：只用于给用户看，不参与引用判定。*/
export function senderHintOf(event: { senderKey?: string; type?: string; meta?: Record<string, unknown> }): string {
  const strict = senderOf(event);
  if (strict) return strict;
  const meta = event.meta;
  if (meta) {
    for (const key of ['user_id', 'userId', 'from', 'wxid', 'openid']) {
      const value = meta[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
      if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    }
  }
  return '';
}

const CHANNEL_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

/** 校验并规范化一份渠道表；返回可用的表与问题列表（有问题的行被丢弃）。 */
export function normalizeChannels(raw: unknown): { table: ChannelTable; problems: string[] } {
  const problems: string[] = [];
  const rows: ChannelRow[] = [];
  const seenChannel = new Set<string>();
  const seenAlias = new Set<string>();
  const bag = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const list = Array.isArray(bag.channels) ? bag.channels : [];
  for (const entry of list) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      problems.push('a channel row must be an object');
      continue;
    }
    const row = entry as Record<string, unknown>;
    const channel = typeof row.channel === 'string' ? row.channel.trim().toLowerCase() : '';
    if (!CHANNEL_PATTERN.test(channel)) {
      problems.push(`bad channel name: ${JSON.stringify(row.channel)}`);
      continue;
    }
    if (seenChannel.has(channel)) {
      problems.push(`duplicate channel: ${channel}`);
      continue;
    }
    const alias = typeof row.alias === 'string' ? row.alias.replace(/\s+/g, ' ').trim().slice(0, 24) : '';
    if (alias && seenAlias.has(alias)) {
      problems.push(`duplicate alias: ${alias}`);
      continue;
    }
    const senders: string[] = [];
    if (Array.isArray(row.senders)) {
      for (const value of row.senders) {
        const id = typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
        if (!id) continue;
        if (id.length > 64 || /[\r\n]/.test(id)) {
          problems.push(`bad sender id on ${channel}: ${JSON.stringify(value)}`);
          continue;
        }
        if (!senders.includes(id)) senders.push(id);
      }
    } else if (row.senders !== undefined) {
      problems.push(`${channel}.senders must be an array`);
    }
    seenChannel.add(channel);
    if (alias) seenAlias.add(alias);
    rows.push({ channel, alias, senders });
  }
  return { table: { version: 1, _note: NOTE, channels: rows }, problems };
}

/**
 * 读渠道表；文件缺失时写入出厂模板（只写一次，之后不碰）。
 * 返回的问题由调用方记日志；返回值永远可用。
 */
export function loadChannels(file: string): { table: ChannelTable; problems: string[] } {
  if (!existsSync(file)) {
    const seed: ChannelTable = { version: 1, _note: NOTE, channels: SEED_ROWS.map((row) => ({ ...row, senders: [] })) };
    try {
      mkdirSync(dirname(file), { recursive: true });
      const done = writeJsonAtomic(file, seed);
      if (done.error) return { table: seed, problems: [`could not write the default channel table: ${done.error}`] };
    } catch (error) {
      return { table: seed, problems: [`could not write the default channel table: ${message(error)}`] };
    }
    return { table: seed, problems: [] };
  }
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const normalized = normalizeChannels(raw);
    return { table: normalized.table, problems: normalized.problems };
  } catch (error) {
    // 文件坏了就谁都不信：只保留「对话窗口永远可信」，不退回出厂白名单，
    // 免得用户以为自己关掉过的渠道又悄悄生效。
    return { table: { version: 1, _note: NOTE, channels: [] }, problems: [`not valid JSON: ${message(error)}`] };
  }
}

/**
 * 从工具名推渠道：`clawbridge_send` → `clawbridge`，`pet_say` → `desktop-pet`。
 * 它自己说的话也要能写出「（微信）」，所以这里统一按工具前缀认渠道。
 */
export function channelOfTool(name: string): string {
  const base = (name.split('.').pop() ?? name).toLowerCase();
  const head = base.split('_')[0] ?? base;
  if (head === 'pet' || head === 'desktop-pet') return CONVERSATION_CHANNEL;
  return head;
}

/** 校验后落盘；返回问题列表（空 = 写成功）。 */
export function saveChannels(file: string, raw: unknown): { problems: string[] } {
  const { table, problems } = normalizeChannels(raw);
  if (problems.length) return { problems };
  try {
    mkdirSync(dirname(file), { recursive: true });
    const done = writeJsonAtomic(file, table);
    if (done.error) return { problems: [`could not write the channel table: ${done.error}`] };
  } catch (error) {
    return { problems: [`could not write the channel table: ${message(error)}`] };
  }
  return { problems: [] };
}

/** 渠道在正文里的可读名。 */
export function channelLabelOf(channel: string, table: ChannelTable, language: 'zh' | 'en'): string {
  if (channel === CONVERSATION_CHANNEL) return CONVERSATION_LABEL[language];
  const row = table.channels.find((entry) => entry.channel === channel);
  if (row?.alias) return row.alias;
  return BUILTIN_LABELS[channel] ?? (channel || '未知渠道');
}

/**
 * 这条外部事件的原话能不能引用进正文。
 * `quoteAllowed` 为 false 时，正文只会说「某某渠道上有新的消息」。
 */
/** 渠道表里有没有这一行；没登记过的渠道不出现在正文里。 */
export function isRegisteredChannel(channel: string, table: ChannelTable): boolean {
  if (!channel) return false;
  if (channel === CONVERSATION_CHANNEL) return true;
  return table.channels.some((entry) => entry.channel === channel);
}

export function quoteAllowed(
  event: { type: string; senderKey?: string; meta?: Record<string, unknown> },
  table: ChannelTable,
  isGroup: boolean,
): boolean {
  const channel = channelOf(event.type);
  if (IGNORED_CHANNELS.includes(channel)) return false;
  if (channel === CONVERSATION_CHANNEL) return true;
  if (isGroup) return false;
  const row = table.channels.find((entry) => entry.channel === channel);
  if (!row || row.senders.length === 0) return false;
  const id = senderOf(event);
  // 只有完全相等才算：拿不到 id、或 id 不在名单里，都只提渠道名。
  if (!id) return false;
  return row.senders.includes(id);
}
