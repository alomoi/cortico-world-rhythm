/**
 * 作息自己的设置文件。
 *
 * 为什么不放 `worlds.rhythm`：宿主的配置面只支持标量、枚举与二元数组，
 * 表达不了「一个渠道 + 一串发信人」这类结构（渠道表在 channels.ts），
 * 而且 World 也没有写配置的通道。设置搬进 `<dataDir>/rhythm/settings.json` 之后，
 * 面板（webUi）就能自己画分页、自己存，不必挤在宿主那张配置页里。
 *
 * 兼容：1.1.x 及以前的值都在 `worlds.rhythm` 里。第一次运行时从这里读一次搬过来，
 * 之后只认本文件；搬过什么会记进 diagnostics，方便查「为什么值变了」。
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { writeJsonAtomic } from './state.ts';

/**
 * 「作息」设置文件里的键。
 * 注意顺序与下面的 JSDoc 一一对应，别把注释挪错行。
 */
export interface RhythmSettings {
  /** 安静多少分钟后第一次唤醒；也是之后每次间隔的基数（乘搭话意愿）。0 关闭计时。 */
  quietMinutes: number;
  /** 一段安静里最多叫醒几次；0 表示不限。搭话意愿开着时它不参与判定。 */
  maxRounds: number;
  /** 搭话意愿开着时，用户填过的次数寄存在这里，关掉意愿时再填回去。不出现在面板上。 */
  maxRoundsBackup: number;
  /** 间隔的随机浮动比例（0–0.5）。 */
  jitter: number;
  /** 睡眠时段 `HH:MM-HH:MM`；留空表示不启用。 */
  sleepWindow: string;
  /** 休息时段，可写多个，逗号分隔。 */
  restWindows: string;
  /** 一天最多叫醒几次；0 表示不限。 */
  dailyCap: number;
  /** 搭话意愿：按未回应次数递减再次叫醒的频率。 */
  willingnessEnabled: boolean;
  /** 意愿最低时的绝对封顶（分钟）。 */
  willingnessMaxMinutes: number;
  /** 递减期间是否加一句情绪提示。 */
  willingnessHint: boolean;
  /** 到点按概率跳过这一次（0–1）。预留，不进界面。 */
  skipChance: number;
  /** 睡眠时段的两条提示。 */
  sleepHint: boolean;
  /** 入睡预告与真正入睡之间的宽限期（分钟）；0 = 两段合成一段。 */
  bedtimeGraceMinutes: number;
  /** 睡眠时段起止时刻的随机后移（分钟）。 */
  sleepJitterMinutes: number;
  /** 被吵醒时的兜底提示。 */
  wakeHint: boolean;
  /** 同一场打扰的合并间隔（分钟）。 */
  wakeGapMinutes: number;
  /** 「被吵醒」提示的保鲜期（秒）。 */
  wakeHintSeconds: number;
  /** 叫醒正文里带「最后谁在说话 / 它上次开口有没有被接」这些事实。 */
  contextAware: boolean;
  /** 允许在上下文可能丢失时引用原话。 */
  contextQuotes: boolean;
  /** 安静超过这么多分钟，就认为该复习一下。 */
  contextStaleMinutes: number;
  /** 叫醒时探测锁屏/空闲（仅 Windows 生效）。 */
  awayDetection: boolean;
  /** 超过这么多分钟无输入，就告诉桌宠「可能不在电脑前」；只在打开了键鼠空闲探测时生效。 */
  awayIdleMinutes: number;
  /** 锁屏期间跳过叫醒。 */
  pauseWhenLocked: boolean;
  /** 是否把探测结果写进叫醒正文。 */
  awayHint: boolean;
  /** 是否用 Add-Type 取键鼠空闲秒数（会触发运行时编译）。 */
  awayIdleProbe: boolean;
  /** 夜里做梦总开关。 */
  dreamEnabled: boolean;
  /** 做梦的概率（0–1）。 */
  dreamChance: number;
  /** 入睡多久后才可能做梦（分钟）。 */
  dreamAfterMinutes: number;
  /** 一夜最多几次梦。 */
  dreamMaxPerNight: number;
  /** 自定义梦境类型词，逗号分隔；留空则用 messages.json 里的（缺省内置）。 */
  dreamTypes: string;
  /** 梦的小本本路径（相对 Coo 的工作区）；留空则不提示。 */
  dreamDiary: string;
  /** 主循环忙时先不叫醒。 */
  onlyWhenIdle: boolean;
  /** 搭话唤醒时按概率附一句用户写的念头。默认关。 */
  thoughtsEnabled: boolean;
  /** 念头概率（0–1）；掷不中就轮空（这一次不带念头）。 */
  thoughtChance: number;
  /** 念头自定义生效时段（HH:MM-HH:MM，可逗号写多段；留空 = 全天）。 */
  thoughtsWindow: string;
  /** 按 DeepSeek 谷时判定念头时段（勾上后忽略 thoughtsWindow）。 */
  thoughtsOffPeak: boolean;
  /** 法定节假日日期表（YYYY-MM-DD，逗号分隔）；DeepSeek 谷时判定用。 */
  thoughtsHolidays: string;
  /** 搭话唤醒第一句后面加一句记日志提醒。默认关。 */
  recordHint: boolean;
}

/** 默认值。缺任何一个键，面板与解析都会读到 undefined，所以这里必须齐。 */
export const SETTINGS_DEFAULTS: RhythmSettings = {
  quietMinutes: 45,
  maxRounds: 0,
  maxRoundsBackup: 3,
  jitter: 0.2,
  sleepWindow: '22:00-08:00',
  restWindows: '',
  dailyCap: 8,
  willingnessEnabled: true,
  willingnessMaxMinutes: 480,
  willingnessHint: true,
  skipChance: 0,
  sleepHint: true,
  bedtimeGraceMinutes: 20,
  sleepJitterMinutes: 15,
  wakeHint: true,
  wakeGapMinutes: 30,
  wakeHintSeconds: 90,
  contextAware: true,
  contextQuotes: true,
  contextStaleMinutes: 120,
  awayDetection: true,
  awayIdleMinutes: 30,
  pauseWhenLocked: false,
  awayHint: true,
  awayIdleProbe: false,
  dreamEnabled: true,
  dreamChance: 0.3,
  dreamAfterMinutes: 60,
  dreamMaxPerNight: 1,
  dreamTypes: '',
  dreamDiary: 'partner/dreams.md',
  onlyWhenIdle: true,
  thoughtsEnabled: false,
  thoughtChance: 0.5,
  thoughtsWindow: '',
  thoughtsOffPeak: false,
  thoughtsHolidays: '',
  recordHint: false,
};

/** 数值键的取值范围：面板与引擎共用这一份，避免「填了 5、实际按 10 跑」这种静默夹取。 */
export const SETTINGS_RANGES = {
  quietMinutes: [0, 720],
  maxRounds: [0, 20],
  maxRoundsBackup: [0, 20],
  jitter: [0, 0.5],
  dailyCap: [0, 96],
  willingnessMaxMinutes: [60, 720],
  skipChance: [0, 1],
  bedtimeGraceMinutes: [0, 60],
  sleepJitterMinutes: [0, 120],
  wakeGapMinutes: [1, 240],
  wakeHintSeconds: [10, 300],
  contextStaleMinutes: [0, 1440],
  awayIdleMinutes: [1, 240],
  dreamChance: [0, 1],
  dreamAfterMinutes: [10, 720],
  dreamMaxPerNight: [1, 3],
  thoughtChance: [0, 1],
} as const;

/** 这些键必须是整数（保存/归一化时向下取整）。 */
export const SETTINGS_INTEGER_KEYS = new Set<keyof RhythmSettings>([
  'quietMinutes', 'maxRounds', 'maxRoundsBackup', 'dailyCap', 'willingnessMaxMinutes',
  'bedtimeGraceMinutes', 'sleepJitterMinutes', 'wakeGapMinutes', 'wakeHintSeconds',
  'contextStaleMinutes', 'awayIdleMinutes', 'dreamAfterMinutes', 'dreamMaxPerNight',
]);

const NOTE =
  '本文件是「作息」自己的设置。改完保存即可，下一拍（最多 5 秒）生效，不需要重启。'
  + '升级只补新键，不覆盖你改过的值；删掉整个文件会重新生成默认值。';

/** 文件位置：`<dataDir>/rhythm/settings.json`。 */
export function settingsPath(dataDir: string): string {
  return join(dataDir, 'rhythm', 'settings.json');
}

/** 一个梦只带一个类型词，太长了正文里放不下；数量也得有个头。 */
export const MAX_DREAM_TYPES = 20;
export const MAX_DREAM_TYPE_CHARS = 16;

/**
 * 解析用户填的梦境类型词：中英文逗号、顿号都算分隔，空项丢掉，重复的只留第一个。
 * 超长或超量的词不进入结果，但不让设置整体失效——下面的校验会把它当成一条 problem 报出来。
 */
export function parseDreamTypes(raw: string): { types: string[]; tooLong: string[]; tooMany: boolean } {
  const parts = raw.split(/[,\uff0c\u3001]/).map((one) => one.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const types: string[] = [];
  const tooLong: string[] = [];
  for (const part of parts) {
    if (part.length > MAX_DREAM_TYPE_CHARS) {
      tooLong.push(part);
      continue;
    }
    if (types.includes(part)) continue;
    if (types.length >= MAX_DREAM_TYPES) break;
    types.push(part);
  }
  return { types, tooLong, tooMany: parts.length > MAX_DREAM_TYPES };
}

const NUMBER_KEYS = new Set<keyof RhythmSettings>([
  'quietMinutes', 'maxRounds', 'maxRoundsBackup', 'jitter', 'dailyCap',
  'willingnessMaxMinutes', 'skipChance', 'bedtimeGraceMinutes', 'sleepJitterMinutes', 'wakeGapMinutes',
  'wakeHintSeconds', 'contextStaleMinutes', 'awayIdleMinutes',
  'dreamChance', 'dreamAfterMinutes', 'dreamMaxPerNight',
  'thoughtChance',
]);
const BOOLEAN_KEYS = new Set<keyof RhythmSettings>([
  'willingnessEnabled', 'willingnessHint', 'sleepHint', 'wakeHint',
  'contextAware', 'contextQuotes', 'awayDetection',
  'pauseWhenLocked', 'awayHint', 'awayIdleProbe', 'dreamEnabled', 'onlyWhenIdle',
  'thoughtsEnabled', 'thoughtsOffPeak', 'recordHint',
]);

/** 文本键的上限：够写多个渠道别名，又不至于把整段提示词塞进来。 */
const TEXT_LIMIT: Partial<Record<keyof RhythmSettings, number>> = {
  sleepWindow: 32,
  restWindows: 200,
  dreamDiary: 200,
  dreamTypes: 320,
  thoughtsWindow: 120,
  thoughtsHolidays: 600,
};

function pickOne(key: keyof RhythmSettings, value: unknown): { ok: boolean; value?: unknown; reason?: string } {
  if (NUMBER_KEYS.has(key)) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return { ok: false };
    if (SETTINGS_INTEGER_KEYS.has(key)) return { ok: true, value: Math.floor(value) };
    return { ok: true, value };
  }
  if (BOOLEAN_KEYS.has(key)) {
    if (typeof value !== 'boolean') return { ok: false };
    return { ok: true, value };
  }
  if (typeof value !== 'string') return { ok: false };
  const limit = TEXT_LIMIT[key] ?? 200;
  // 换行会把一行设置变成两行：正文与日志都按单行处理，这里先压平。
  // 超长直接报错、不替用户截断——截断可能把时段或日期切坏，看着保存成功其实丢了。
  const flat = value.replace(/\s+/g, ' ').trim();
  if (flat.length > limit) return { ok: false, reason: `${key} is longer than ${limit} characters` };
  return { ok: true, value: flat };
}

/**
 * 把外部对象收敛成一份可用的设置。
 * 认不出的键直接丢掉（不写回文件），类型不对的键用缺省值并记一条问题。
 */
export function normalizeSettings(raw: unknown): { settings: RhythmSettings; problems: string[]; unknown: string[] } {
  const bag = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const settings: RhythmSettings = { ...SETTINGS_DEFAULTS };
  const problems: string[] = [];
  const unknown: string[] = [];
  for (const [name, value] of Object.entries(bag)) {
    if (name === 'version' || name === '_note') continue;
    if (!Object.hasOwn(SETTINGS_DEFAULTS, name)) {
      unknown.push(name);
      continue;
    }
    const key = name as keyof RhythmSettings;
    const picked = pickOne(key, value);
    if (!picked.ok) {
      problems.push(picked.reason
        ?? `${name} must be a ${NUMBER_KEYS.has(key) ? 'number' : BOOLEAN_KEYS.has(key) ? 'boolean' : 'string'}`);
      continue;
    }
    // @ts-expect-error 逐键写入，类型由上面的键分组保证
    settings[key] = picked.value;
  }
  if (settings.dreamTypes) {
    const parsed = parseDreamTypes(settings.dreamTypes);
    if (parsed.tooMany) problems.push(`dreamTypes has more than ${MAX_DREAM_TYPES} entries`);
    for (const one of parsed.tooLong) problems.push(`dreamTypes entry is longer than ${MAX_DREAM_TYPE_CHARS} characters: ${one.slice(0, 40)}`);
  }
  return { settings, problems, unknown };
}

export interface LoadedSettings {
  settings: RhythmSettings;
  problems: string[];
  /** 这次运行从旧 `worlds.rhythm` 搬过来的键。 */
  migrated: string[];
  /** 文件是这次新建的。 */
  created: boolean;
  /** 文件在，但这次读不出来（权限/被占用）；调用方应保留内存里的旧设置。 */
  unreadable?: boolean;
}

/**
 * 读设置；文件缺失时新建，并把旧配置里的值搬过来。
 * `legacy` 是部署 `config.json` 的 `worlds.rhythm` 那一段（可为空）。
 */
export function loadSettings(file: string, legacy: unknown = null): LoadedSettings {
  const problems: string[] = [];
  const migrated: string[] = [];
  if (existsSync(file)) {
    let text: string;
    try {
      text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    } catch (error) {
      problems.push(`could not read settings.json: ${String(error)}`);
      return { settings: { ...SETTINGS_DEFAULTS }, problems, migrated, created: false, unreadable: true };
    }
    try {
      const raw: unknown = JSON.parse(text);
      const normalized = normalizeSettings(raw);
      // 文件里缺的键（老版本没有、或者用户删了）：先用旧配置补，缺的再落默认值。
      // 补完写回一次，用户打开文件就能看见全部可改的项。
      const legacyBag = legacyObject(legacy);
      const bag = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
      let missing = 0;
      for (const key of Object.keys(SETTINGS_DEFAULTS) as (keyof RhythmSettings)[]) {
        if (Object.hasOwn(bag, key)) continue;
        missing += 1;
        const fromLegacy = pickOne(key, legacyBag[key]);
        if (!fromLegacy.ok) continue;
        // @ts-expect-error 同上
        normalized.settings[key] = fromLegacy.value;
        migrated.push(key);
      }
      // 有键写错了就先不写回：让用户看见自己的原文，改好为止
      if (missing > 0 && normalized.problems.length === 0) writeQuietly(file, normalized.settings, problems);
      return { settings: normalized.settings, problems: [...problems, ...normalized.problems], migrated, created: false };
    } catch (error) {
      problems.push(`settings.json is not valid JSON: ${String(error)}`);
      // 文件坏了：用一个干净的默认值继续跑，但**不覆盖**用户文件，留给他自己修
      const fallback = normalizeSettings(legacyObject(legacy)).settings;
      return { settings: fallback, problems, migrated, created: false };
    }
  }

  // 首次运行：默认值 + 旧配置里确实设过的键
  const settings: RhythmSettings = { ...SETTINGS_DEFAULTS };
  const legacyBag = legacyObject(legacy);
  for (const key of Object.keys(SETTINGS_DEFAULTS) as (keyof RhythmSettings)[]) {
    const picked = pickOne(key, legacyBag[key]);
    if (!picked.ok) continue;
    const fallback = SETTINGS_DEFAULTS[key];
    // 只在「旧值确实和默认值不同」时才算搬过，免得日志里列一整排缺省值
    if (typeof fallback === typeof picked.value && fallback === picked.value) continue;
    // @ts-expect-error 同上
    settings[key] = picked.value;
    migrated.push(key);
  }
  writeQuietly(file, settings, problems);
  return { settings, problems, migrated, created: true };
}

/** 落盘（面板保存走这里）；返回问题列表，空 = 写成功。 */
export function saveSettings(file: string, raw: unknown): { problems: string[]; settings: RhythmSettings } {
  const { settings, problems } = normalizeSettings(raw);
  if (problems.length) return { problems, settings };
  writeQuietly(file, settings, problems);
  return { problems, settings };
}

function legacyObject(legacy: unknown): Record<string, unknown> {
  return typeof legacy === 'object' && legacy !== null && !Array.isArray(legacy) ? (legacy as Record<string, unknown>) : {};
}

function writeQuietly(file: string, settings: RhythmSettings, problems: string[]): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const result = writeJsonAtomic(file, { version: 1, _note: NOTE, ...settings });
    if (result.error) problems.push(`could not write settings.json: ${result.error}`);
  } catch (error) {
    problems.push(`could not write settings.json: ${String(error)}`);
  }
}
