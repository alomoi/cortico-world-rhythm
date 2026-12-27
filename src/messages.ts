/**
 * 发给桌宠的提示文案（「该睡了」「该醒了」「你被吵醒了」），独立成一个可编辑的 JSON 文件。
 *
 * 为什么单独放：这几句是「给 Coo 看的话」，调语气属于高阶玩法，但不适合塞进设置页的旋钮海洋。
 * 文件位置：`<dataDir>/rhythm/messages.json`，只在缺失时写入一份默认模板，**永不覆盖**用户的修改。
 *
 * 睡眠分两段：`bedtime` 是上床预告（留出说晚安的余地），`sleep` 是真正入睡（躺好），`wake` 是早上醒来。
 * 做梦是 `dream`，被吵醒是 `woken`。占位符：`{at}` 当地时刻、`{by}` 打扰来源、`{count}` 今夜第几次被吵醒。
 * 模板里写错占位符不会出错，替换不到就原样保留；文件坏了就退回内置默认并记一条 warn。
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { writeJsonAtomic } from './state.ts';

export type MessageLanguage = 'zh' | 'en';

export type HintKind = 'bedtime' | 'sleep' | 'wake' | 'woken' | 'dream';

/** 文案文件里的几种提示（顺序即面板上的展示顺序）。 */
export const HINT_KINDS: readonly HintKind[] = ['bedtime', 'sleep', 'wake', 'woken', 'dream'];


export interface RhythmMessages {
  version: 1;
  /** 给用户看的说明：升级只补缺失键，不覆盖已有内容；删掉文件会重建。 */
  _note: string;
  zh: Record<HintKind, string> & { dreamTypes: string[]; willing: string[]; record: string };
  en: Record<HintKind, string> & { dreamTypes: string[]; willing: string[]; record: string };
}

/** 内置默认值：文件缺失时写到磁盘，也是文件损坏时的兜底。 */
export const DEFAULT_MESSAGES: RhythmMessages = {
  version: 1,
  _note: '本文件可以自由修改。升级时只会补上缺失的键，不会覆盖你已经改过的内容；删掉本文件会按当前版本重新生成默认内容。',
  zh: {
    bedtime: '[{at}] [作息] 你的眼皮越来越重，该准备睡觉了，想想今天有没有值得记的事还没记。\n想说话就用你平时的方式道个晚安，想做事就用工具，不想就结束这一轮。',
    sleep: '[{at}] [作息] 一阵强烈的睡意袭来，你睡着了。\n用一个能让你躺下的动作（比如睡眠）躺好，做完就结束这一轮。',
    wake: '[{at}] [作息] 你伸了个懒腰，在睡眠中醒来，新的一天开始了。\n想说话就用你平时的方式打个招呼；不想说话，就用一个能让你站起来的动作（比如站立）起身。\n不管选哪种，做完就结束这一轮。',
    woken: '[{at}] [作息] 你刚才在睡觉，{by}把你吵醒了（今夜第 {count} 次）。要不要带点起床气，你自己决定；不想理就结束这一轮。',
    dream: '[{at}] [作息] 你在熟睡中做了一个梦。梦境期间不要对外沟通、不要调用任何发送消息的工具、不要联系任何人；写日记文件不算对外沟通。\n生成一个【{type}】主题的梦境片段：包含场景、事件、角色（ta、其他人或事物均可），不要笼统写「做了一个某某的梦」。\n【必做】只把下面两条分隔线之间的内容追加写入 {diary}（不存在就新建；只追加、不覆盖整篇；分隔线本身不要写）：\n=====模板开始=====\n## {date} · {type}梦\n一两行梦境内容；记不清细节就写当时的感受，不能为空。\n最后单独写一句当下的心情。\n=====模板结束=====\n写入完成后，保持睡姿继续睡，然后结束这一轮。',
    dreamTypes: ['天马行空的', '快乐的', '舒心的', '关于ta的', '有点伤感的', '荒诞的', '冒险的', '怀旧的', '关于食物的', '紧张的', '安静的'],
    willing: [
      '上次你主动搭话，还没有人回复。',
      '你连续两次主动搭话都没人回复，你有点担心。',
      '你连续三次主动搭话都没人回复，你有点寂寞。',
      '你连续好多次主动搭话都没人回复，你有些失落。',
    ],
    record: '眼前有要记的就顺手记两句。',
  },
  en: {
    bedtime: '[{at}] [rhythm] Your eyelids are getting heavy; it is time to get ready for bed. Think about whether there is anything from today worth noting that you have not written down yet.\nSay goodnight in your usual way if you want to talk, do something with your tools, or just end this turn.',
    sleep: '[{at}] [rhythm] A wave of sleepiness washes over you; you fall asleep.\nLie down with an action that lets you sleep, then end this turn.',
    wake: '[{at}] [rhythm] You stretch and wake up from sleep; a new day begins.\nIf you want to talk, say hello in your usual way; if not, get up with an action that lets you stand.\nEither way, end this turn when you are done.',
    woken: '[{at}] [rhythm] You were asleep and {by} woke you up (wake-up #{count} tonight). Being a little grumpy about it is up to you; ignore it and end the turn if you would rather not.',
    dream: '[{at}] [rhythm] You are fast asleep and having a dream. During the dream, do not talk to anyone, do not call any messaging tool, and do not contact anyone; writing the diary file does not count as talking.\nGenerate a {type}-themed dream fragment: include a scene, events and characters (the person, other people or things are fine); do not just write "I had a dream".\n[MUST] Append only the content between the two separator lines below to {diary} (create it if missing; append only, never rewrite; do not write the separator lines themselves):\n=====TEMPLATE START=====\n## {date} · {type}\nOne or two lines about the dream; if the details are fuzzy, write how it felt. It cannot be empty.\nEnd with one separate line about how you feel right now.\n=====TEMPLATE END=====\nAfter writing, stay in your sleeping posture and keep sleeping, then end this turn.',
    dreamTypes: ['wild', 'happy', 'cozy', 'about the person', 'a little sad', 'absurd', 'adventurous', 'nostalgic', 'about food', 'tense', 'quiet'],
    willing: [
      'You reached out last time and nobody replied.',
      'You reached out twice in a row and nobody replied; you are a little worried.',
      'You reached out three times in a row and nobody replied; you feel a little lonely.',
      'You have reached out many times and nobody replied; you feel a bit down.',
    ],
    record: 'If anything is worth noting, jot it down while it is fresh.',
  },
};

/**
 * 旧版本随包发出的默认文案。
 *
 * 为什么需要：`messages.json` 只在缺失时生成一次，之后永不覆盖——这是对的（用户可能改过）。
 * 但如果用户**一字没改**，文件里留着的就是旧默认值，升级后还在用老句子。
 * 睡眠拆成两段那次就踩了这个坑：`sleep` 仍是「到睡觉的时间了…道个晚安…躺好」，
 * 和新的 `bedtime` 说几乎一样的话。
 *
 * 规则：内容与旧默认完全一致 = 没人改过，跟着换成新默认；差一个字都不动。
 */
const LEGACY_DEFAULTS: Record<MessageLanguage, Partial<Record<HintKind, readonly string[]>>> = {
  zh: {
    sleep: [
      '[{at}] [作息] 你的眼皮越来越重，到睡觉的时间了。\n想说话就用你平时的方式道个晚安；不想说话，就用一个能让你躺下的动作（比如睡眠）躺好。\n不管选哪种，做完就结束这一轮。',
    ],
    bedtime: [
      '[{at}] [作息] 你的眼皮越来越重，该准备睡觉了。\n想说话就用你平时的方式道个晚安，想做事就用工具，不想就结束这一轮。',
    ],
  },
  en: {
    sleep: [
      '[{at}] [rhythm] Your eyelids are getting heavy; it is time to sleep.\nIf you want to talk, say goodnight in your usual way; if not, lie down with an action that lets you sleep.\nEither way, end this turn when you are done.',
    ],
    bedtime: [
      '[{at}] [rhythm] Your eyelids are getting heavy; it is time to get ready for bed.\nSay goodnight in your usual way if you want to talk, do something with your tools, or just end this turn.',
    ],
  },
};

/** 旧版「你被吵醒了」文案（带 {user} 称呼）；一字未改就跟着换成新默认。 */
const LEGACY_WOKEN: Record<MessageLanguage, readonly string[]> = {
  zh: ['[{at}] [作息] 你刚才在睡觉，{user}（{by}）把你吵醒了（今夜第 {count} 次）。要不要带点起床气，你自己决定；不想理就结束这一轮。'],
  en: ['[{at}] [rhythm] You were asleep and {user} ({by}) woke you up (wake-up #{count} tonight). Being a little grumpy about it is up to you; ignore it and end the turn if you would rather not.'],
};

/** 旧版「搭话意愿」四行（带 {user}）；一字未改就跟着换成不带称呼的新版。 */
const LEGACY_WILLING: Record<MessageLanguage, readonly (readonly string[])[]> = {
  zh: [[
    '上次你主动搭话，{user}没有回复。',
    '你连续两次主动搭话，{user}都没有回复，你有点担心{user}。',
    '你连续三次主动搭话，{user}都没有回复，你有点寂寞。',
    '你连续好多次主动搭话，{user}都没有回复，你有些失落。',
  ]],
  en: [[
    'You reached out last time and {user} did not reply.',
    'You reached out twice in a row and {user} did not reply; you are a little worried about {user}.',
    'You reached out three times in a row and {user} did not reply; you feel a little lonely.',
    'You have reached out many times and {user} did not reply; you feel a bit down.',
  ]],
};

/** 这份「搭话意愿」列表是不是旧版出厂默认（逐条一字不差）。 */
function isLegacyWilling(language: MessageLanguage, value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  return LEGACY_WILLING[language].some(
    (legacy) => legacy.length === value.length && legacy.every((line, index) => value[index] === line),
  );
}

/** 这份文案是不是旧版本的出厂默认（一字未改）。 */
function isLegacyDefault(language: MessageLanguage, kind: HintKind, value: unknown): boolean {
  if (typeof value !== 'string') return false;
  if ((LEGACY_WOKEN[language] as readonly string[]).includes(value)) return true;
  const list = LEGACY_DEFAULTS[language][kind];
  if (!list) return false;
  return list.includes(value);
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
/**
 * 1.2.0 之前出厂文案拿 `{user}` 当称呼；现在提示词里不假设身边有个固定的主人，
 * 所以文件里还留着这个占位符的，一律换成 `ta` / `the person`。
 */
function dropLegacyUser(language: MessageLanguage, text: string): string {
  if (!text.includes('{user}')) return text;
  return text.split('{user}').join(language === 'zh' ? 'ta' : 'the person');
}

/** 这份「做梦的类型词」有没有旧版本留下的 `{user}`。 */
function hasLegacyUserEntry(value: unknown): boolean {
  return Array.isArray(value) && value.some((item) => typeof item === 'string' && item.includes('{user}'));
}


/** 文案文件路径。 */
export function messagesPath(dataDir: string): string {
  return join(dataDir, 'rhythm', 'messages.json');
}

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

/** 读一份语言表；缺字段时用默认值补，返回规范化后的对象。 */
function normalize(raw: unknown): { messages: RhythmMessages; problems: string[] } {
  const problems: string[] = [];
  const out: RhythmMessages = {
    version: 1,
    zh: { ...DEFAULT_MESSAGES.zh },
    en: { ...DEFAULT_MESSAGES.en },
  };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { messages: out, problems: ['top level must be an object'] };
  }
  const bag = raw as Record<string, unknown>;
  for (const language of ['zh', 'en'] as const) {
    const table = bag[language];
    if (table === undefined) continue;
    if (typeof table !== 'object' || table === null || Array.isArray(table)) {
      problems.push(`${language} must be an object`);
      continue;
    }
    for (const kind of ['bedtime', 'sleep', 'wake', 'woken', 'dream'] as const) {
      const value = (table as Record<string, unknown>)[kind];
      if (value === undefined) continue;
      if (!isText(value)) problems.push(`${language}.${kind} must be a non-empty string`);
      else if (isLegacyDefault(language, kind, value)) out[language][kind] = DEFAULT_MESSAGES[language][kind];
      else out[language][kind] = dropLegacyUser(language, value);
    }
    const record = (table as Record<string, unknown>).record;
    if (record !== undefined) {
      if (!isText(record)) problems.push(`${language}.record must be a non-empty string`);
      else out[language].record = dropLegacyUser(language, record);
    }
    const types = (table as Record<string, unknown>).dreamTypes;
    if (Array.isArray(types) && types.every(isText)) out[language].dreamTypes = types.map((word) => dropLegacyUser(language, word));
    const lines = (table as Record<string, unknown>).willing;
    if (Array.isArray(lines) && lines.length > 0 && lines.every(isText)) {
      out[language].willing = isLegacyWilling(language, lines) ? DEFAULT_MESSAGES[language].willing : lines.map((line) => dropLegacyUser(language, line));
    }
  }
  return { messages: out, problems };
}

/**
 * 读文案文件；缺失时写入默认模板（只写一次，之后不碰）。
 * 返回的问题由调用方记日志；返回值永远可用。
 */
export function loadMessages(file: string): { messages: RhythmMessages; problems: string[] } {
  if (!existsSync(file)) {
    try {
      mkdirSync(dirname(file), { recursive: true });
      const done = writeJsonAtomic(file, DEFAULT_MESSAGES);
      if (done.error) return { messages: DEFAULT_MESSAGES, problems: [`could not write the default template: ${done.error}`] };
    } catch (error) {
      return { messages: DEFAULT_MESSAGES, problems: [`could not write the default template: ${message(error)}`] };
    }
    return { messages: DEFAULT_MESSAGES, problems: [] };
  }
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const normalized = normalize(raw);
    // 旧版文件缺少新键：只补缺失的键，不覆盖用户已有内容
    if (normalized.problems.length === 0 && typeof raw === 'object' && raw !== null) {
      const bag = raw as Record<string, unknown>;
      let changed = false;
      if (!('_note' in bag)) { bag._note = DEFAULT_MESSAGES._note; changed = true; }
      for (const language of ['zh', 'en'] as const) {
        const table = bag[language];
        if (typeof table !== 'object' || table === null) continue;
        const target = table as Record<string, unknown>;
        for (const [key, value] of Object.entries(DEFAULT_MESSAGES[language])) {
          if (!(key in target)) { target[key] = value; changed = true; }
        }
        // 一字没改的旧出厂默认：跟着换成新默认（改过的保持原样）
        for (const kind of HINT_KINDS) {
          if (isLegacyDefault(language, kind, target[kind])) {
            target[kind] = DEFAULT_MESSAGES[language][kind];
            changed = true;
          }
        }
        // 「搭话意愿」是一组行，同样只换一字未改的旧出厂列表
        if (isLegacyWilling(language, target.willing)) {
          target.willing = DEFAULT_MESSAGES[language].willing;
          changed = true;
        }
        // 旧版本把称呼写成 `{user}`：文件里剩下的都换成 ta / the person
        for (const kind of HINT_KINDS) {
          const text = target[kind];
          if (typeof text === 'string' && text.includes('{user}')) {
            target[kind] = dropLegacyUser(language, text);
            changed = true;
          }
        }
        if (hasLegacyUserEntry(target.dreamTypes)) {
          target.dreamTypes = (target.dreamTypes as string[]).map((word) => dropLegacyUser(language, word));
          changed = true;
        }
        if (Array.isArray(target.willing)) {
          const fixed = (target.willing as string[]).map((line) => (typeof line === 'string' ? dropLegacyUser(language, line) : line));
          if (fixed.some((line, index) => line !== (target.willing as unknown[])[index])) {
            target.willing = fixed;
            changed = true;
          }
        }
      }
      if (changed) {
        try { writeJsonAtomic(file, bag); } catch { /* 写不进去就用内存里的 */ }
      }
    }
    return normalized;
  } catch (error) {
    return { messages: DEFAULT_MESSAGES, problems: [`not valid JSON: ${message(error)}`] };
  }
}

/** 简单占位符替换：`{at}` 之类；替换不到就保持原样。 */
export function fillTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? vars[name] : whole));
}

/**
 * 梦的小本本留空时用：把模板里带 `{diary}` 的那句、以及紧随其后的
 * `=====…=====` 模板块整段去掉，免得生成「追加写入 （不存在就新建）」这种空路径指令。
 * 只动默认模板里这种明确的分隔结构；自定义模板没有分隔线时只掉含占位符的那一行。
 */
export function dropDiarySection(template: string): string {
  const lines = template.split('\n');
  const at = lines.findIndex((line) => line.includes('{diary}'));
  if (at < 0) return template;
  const isRule = (line: string): boolean => /^=+.*=+$/.test(line.trim());
  let start = at;
  // 分隔线也可能在占位符那句前面
  if (start > 0 && isRule(lines[start - 1])) start -= 1;
  let end = at;
  const open = lines.findIndex((line, index) => index > at && isRule(line));
  if (open >= 0) {
    end = open;
    const close = lines.findIndex((line, index) => index > open && isRule(line));
    if (close >= 0) end = close;
  }
  const kept = [...lines.slice(0, start), ...lines.slice(end + 1)];
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}


/** 用户能在「文案」页改的那几项里，每条最多能写多长。 */
export const MESSAGE_ENTRY_LIMIT = 800;
export const MESSAGE_WILLING_LIMIT = 300;

/** 一次保存要交回来的东西：五条提示词，可能还有四句搭话意愿。 */
export interface MessagePatch {
  texts?: Partial<Record<HintKind, string>>;
  willing?: string[];
  /** 搭话唤醒时接在第一句后面的记日志提醒（可改；不走 {at} 占位符）。 */
  record?: string;
}

/**
 * 每条文案必须留住的占位符。
 *
 * 掉了 `{at}` 就丢了时间感，掉了 `{by}` 就不知道是谁吵醒的，掉了夜次就说不清第几次。
 * 这些是事实，不是语气，所以校验时直接拒收，让用户看见自己少了什么。
 */
export function requiredTokens(kind: HintKind, language: MessageLanguage): readonly string[] {
  if (kind === 'woken') return ['{at}', '{by}', '{count}'];
  if (kind === 'dream') {
    return language === 'zh'
      ? ['{at}', '{type}', '=====模板开始=====', '=====模板结束=====']
      : ['{at}', '{type}', '=====TEMPLATE START=====', '=====TEMPLATE END====='];
  }
  return ['{at}'];
}

/** 检查一条提示词能不能存；返回人话的毛病清单，空数组表示可以。 */
export function checkMessage(kind: HintKind, text: string, language: MessageLanguage): string[] {
  const value = text.trim();
  if (!value) return ['不能是空的'];
  const problems: string[] = [];
  if (value.length > MESSAGE_ENTRY_LIMIT) {
    problems.push(`太长了（${value.length} 字，上限 ${MESSAGE_ENTRY_LIMIT}）`);
  }
  for (const token of requiredTokens(kind, language)) {
    if (!value.includes(token)) problems.push(`少了 ${token}`);
  }
  return problems;
}

/** 搭话意愿那几句是片段，不要占位符，只限长度。 */
export function checkWillingLine(text: string): string[] {
  const value = text.trim();
  if (!value) return ['不能是空的'];
  if (value.length > MESSAGE_WILLING_LIMIT) {
    return [`太长了（${value.length} 字，上限 ${MESSAGE_WILLING_LIMIT}）`];
  }
  return [];
}

/**
 * 把「文案」页的一次保存写进 `messages.json`：只动这一种语言的那几个键。
 *
 * 直接改原始 JSON 而不是重写整个对象，`_note`、另一种语言、以及用户自己加的
 * 键都原样留着；写不进去就把毛病交回去，界面负责显示。
 */
export function saveTexts(file: string, language: MessageLanguage, patch: MessagePatch): string[] {
  let bag: Record<string, unknown> = {};
  try {
    if (existsSync(file)) {
      const raw: unknown = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
      if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) bag = raw as Record<string, unknown>;
    }
  } catch (error) {
    return [`could not read messages.json: ${message(error)}`];
  }
  const current = bag[language];
  const table: Record<string, unknown> =
    typeof current === 'object' && current !== null && !Array.isArray(current)
      ? { ...(current as Record<string, unknown>) }
      : { ...DEFAULT_MESSAGES[language] };
  for (const [kind, value] of Object.entries(patch.texts ?? {})) {
    if (typeof value === 'string') table[kind] = value.trim();
  }
  if (patch.willing) table.willing = patch.willing.map((line) => line.trim());
  if (typeof patch.record === 'string') table.record = patch.record.trim();
  bag.version = 1;
  bag._note = DEFAULT_MESSAGES._note;
  bag[language] = table;
  try {
    mkdirSync(dirname(file), { recursive: true });
    const done = writeJsonAtomic(file, bag);
    if (done.error) return [`could not write messages.json: ${done.error}`];
  } catch (error) {
    return [`could not write messages.json: ${message(error)}`];
  }
  return [];
}
