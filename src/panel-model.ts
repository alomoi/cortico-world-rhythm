/**
 * 控制台「作息」页的面板模型：分几个页签、每个页签放哪些设置项、叫什么、多少范围。
 *
 * 标签在这里算好再发给浏览器：面板的浏览器产物是独立 ES 模块，不能 import 服务端代码，
 * 也不该把同一批中文抄两遍。浏览器只负责按 `kind` 画控件、把值交回来。
 *
 * 设置项的真实读写仍走 `settings.ts`（`<dataDir>/rhythm/settings.json`），面板只是它的一层皮。
 */
import type { Language } from 'cortico/core/language.ts';
import { SETTINGS_RANGES, type RhythmSettings } from './settings.ts';
import { uiText } from './ui-text.ts';

/** 控件类型；够用就好，不为个别项引入新控件。 */
export type PanelFieldKind = 'number' | 'text' | 'switch';

/** 一个设置项在面板上的样子。 */
export interface PanelField {
  /** `settings.json` 里的键。 */
  key: keyof RhythmSettings;
  kind: PanelFieldKind;
  label: string;
  hint: string;
  /** 从属于上一项：画的时候缩进，父项关掉时变淡。 */
  child?: boolean;
  /** 父项是谁：它关着的时候这一项变淡，提醒用户「先打开上面那个」。 */
  dependsOn?: keyof RhythmSettings;
  /** 被谁禁掉：那个开关打开时这一项灰掉、不可编辑（值原样保留）。 */
  disabledWhen?: keyof RhythmSettings;
  /** 填 0 就是关掉的项目：数字归零时在输入框旁边挂一个小标签，看得出它此刻不工作。 */
  zeroLabel?: 'off' | 'unlimited' | 'flat';
  /** 数字项的上下限与步长。 */
  min?: number;
  max?: number;
  step?: number;
  /** 数字项的单位，画在输入框右边。 */
  unit?: string;
  placeholder?: string;
}

/** 一个页签：`fields` 为空时由浏览器画专门的样子（读数、渠道三格表、文案说明）。 */
export interface PanelDecl {
  id: string;
  title: string;
  description: string;
  fields: PanelField[];
}

interface PanelText {
  state: { title: string; description: string };
  nudge: { title: string; description: string };
  sleep: { title: string; description: string };
  dream: { title: string; description: string };
  thoughts: { title: string; description: string };
  away: { title: string; description: string };
  channels: { title: string; description: string };
  text: { title: string; description: string };
}

const ZH: PanelText = {
  state: {
    title: '状态',
    description: '它现在过得怎么样：安静了多久、下次什么时候唤醒、今天叫了几次、睡到哪一段了。',
  },
  nudge: {
    title: '基础作息',
    description: '多久唤醒一次、一段安静里最多叫几次、一天的总上限，以及没人回应时怎么拉长间隔。',
  },
  sleep: {
    title: '休息与睡眠',
    description: '休息时段只是这段时间不唤醒、不发提示；睡眠时段带「准备睡觉 / 睡着了 / 该醒了」三条提示。',
  },
  dream: {
    title: '做梦',
    description: '睡眠中按概率做梦，梦由桌宠自己写进小本本。',
  },
  thoughts: {
    title: '念头',
    description: '「搭话唤醒」时按概率附加一句轻提醒，给桌宠一个类似「或许可以去B站逛逛」的小念头，轻轻推它一把。如果你的桌宠比较宅，可以试试这个功能。默认关。',
  },
  away: {
    title: '场景感知',
    description: '唤醒时探测电脑是否处在锁屏/空闲状态，将事实写进提示文（仅 Windows 平台有效）。',
  },
  channels: {
    title: '对话线索',
    description: '唤醒时怎么提最近聊过的内容，以及哪些渠道的话能进提示词。',
  },
  text: {
    title: '作息提示',
    description: '这里是作息给到桌宠的提示文，可参照默认内容修改。尽量避免写成「死命令」，给桌宠足够的选择空间。',
  },
};

const EN: PanelText = {
  state: {
    title: 'Status',
    description: 'How it is doing: how long it has been quiet, when it will be woken next, how many nudges today, which part of the night it is in.',
  },
  nudge: {
    title: 'Basics',
    description: 'How often to wake the pet, how many nudges per quiet stretch, the daily cap, and how unanswered outreach stretches the interval.',
  },
  sleep: {
    title: 'Rest & sleep',
    description: 'A rest window only means no waking and no hints during it; the sleep window carries the get-ready-for-bed, asleep and wake-up hints.',
  },
  dream: {
    title: 'Dreams',
    description: 'A chance of a dream while it sleeps, written into its own notebook.',
  },
  thoughts: {
    title: 'Thoughts',
    description: 'On a chat wake-up, attach a light nudge by chance: a small thought like "perhaps drop by that site for a bit" to give the pet a gentle push. Worth trying if your pet is a homebody. Off by default.',
  },
  away: {
    title: 'Presence',
    description: 'Probe whether the computer is locked or idle when it wakes, and put that fact into the prompt (Windows only).',
  },
  channels: {
    title: 'Talk threads',
    description: 'How a wake-up mentions what was talked about lately, and whose words may be quoted.',
  },
  text: {
    title: 'Rhythm wording',
    description: 'The wording rhythm gives the pet. Edit it freely, but leave it room to choose instead of writing orders.',
  },
};

/** 数字项。 */
function num(
  key: keyof RhythmSettings,
  label: string,
  hint: string,
  min: number,
  max: number,
  extra: {
    step?: number;
    unit?: string;
    child?: boolean;
    dependsOn?: keyof RhythmSettings;
    disabledWhen?: keyof RhythmSettings;
    zeroLabel?: 'off' | 'unlimited' | 'flat';
  } = {},
): PanelField {
  return {
    key, kind: 'number', label, hint, min, max,
    step: extra.step, unit: extra.unit, child: extra.child,
    dependsOn: extra.dependsOn, disabledWhen: extra.disabledWhen,
    zeroLabel: extra.zeroLabel,
  };
}

/** 文本项；格式容易写错的给个例子当 placeholder。 */
function text(
  key: keyof RhythmSettings,
  label: string,
  hint: string,
  placeholder?: string,
  extra: { child?: boolean; dependsOn?: keyof RhythmSettings; disabledWhen?: keyof RhythmSettings } = {},
): PanelField {
  return {
    key, kind: 'text', label, hint, placeholder,
    child: extra.child, dependsOn: extra.dependsOn, disabledWhen: extra.disabledWhen,
  };
}

/** 开关项。 */
function bool(
  key: keyof RhythmSettings,
  label: string,
  hint: string,
  extra: { child?: boolean; dependsOn?: keyof RhythmSettings; disabledWhen?: keyof RhythmSettings } = {},
): PanelField {
  return {
    key, kind: 'switch', label, hint, child: extra.child,
    dependsOn: extra.dependsOn, disabledWhen: extra.disabledWhen,
  };
}

export function rhythmPanels(language?: Language): PanelDecl[] {
  const t = uiText(language);
  const s = (language ?? 'zh').startsWith('zh') ? ZH : EN;

  /** 唤醒：安静多久（同时是间隔基数）、叫几次、怎么拉长。 */
  const nudge: PanelField[] = [
    num('quietMinutes', t.quietTitle, t.quietDescription, SETTINGS_RANGES.quietMinutes[0], SETTINGS_RANGES.quietMinutes[1], { unit: 'min', zeroLabel: 'off' }),
    num('jitter', t.jitterTitle, t.jitterDescription, SETTINGS_RANGES.jitter[0], SETTINGS_RANGES.jitter[1], { step: 0.05, zeroLabel: 'flat' }),
    num('dailyCap', t.dailyCapTitle, t.dailyCapDescription, SETTINGS_RANGES.dailyCap[0], SETTINGS_RANGES.dailyCap[1], { zeroLabel: 'unlimited' }),
    bool('willingnessEnabled', t.willingnessEnabledTitle, t.willingnessEnabledDescription),
    num('willingnessMaxMinutes', t.willingnessMaxTitle, t.willingnessMaxDescription, SETTINGS_RANGES.willingnessMaxMinutes[0], SETTINGS_RANGES.willingnessMaxMinutes[1], { unit: 'min', child: true, dependsOn: 'willingnessEnabled' }),
    bool('willingnessHint', t.willingnessHintTitle, t.willingnessHintDescription, { child: true, dependsOn: 'willingnessEnabled' }),
    // 与搭话意愿互斥的兜底：意愿开着时这一项灰掉、按 0（不限）走。排在意愿那一块（含子项）后面。
    num('maxRounds', t.maxRoundsTitle, t.maxRoundsDescription, SETTINGS_RANGES.maxRounds[0], SETTINGS_RANGES.maxRounds[1], { disabledWhen: 'willingnessEnabled', zeroLabel: 'unlimited' }),
    bool('recordHint', t.recordHintTitle, t.recordHintDescription),
    bool('onlyWhenIdle', t.onlyWhenIdleTitle, t.onlyWhenIdleDescription),
  ];

  /** 休息与睡眠：休息段、睡眠段、浮动、几段提示、宽限期。 */
  const sleep: PanelField[] = [
    text('restWindows', t.restTitle, t.restDescription, '12:30-14:00'),
    text('sleepWindow', t.sleepTitle, t.sleepDescription, '22:00-08:00'),
    num('sleepJitterMinutes', t.sleepJitterTitle, t.sleepJitterDescription, SETTINGS_RANGES.sleepJitterMinutes[0], SETTINGS_RANGES.sleepJitterMinutes[1], { unit: 'min', zeroLabel: 'flat' }),
    bool('sleepHint', t.sleepHintTitle, t.sleepHintDescription),
    num('bedtimeGraceMinutes', t.bedtimeGraceTitle, t.bedtimeGraceDescription, SETTINGS_RANGES.bedtimeGraceMinutes[0], SETTINGS_RANGES.bedtimeGraceMinutes[1], { unit: 'min', child: true, dependsOn: 'sleepWindow' }),
    bool('wakeHint', t.wakeHintTitle, t.wakeHintDescription),
    num('wakeGapMinutes', t.wakeGapTitle, t.wakeGapDescription, SETTINGS_RANGES.wakeGapMinutes[0], SETTINGS_RANGES.wakeGapMinutes[1], { unit: 'min', child: true, dependsOn: 'wakeHint' }),
    num('wakeHintSeconds', t.wakeHintSecondsTitle, t.wakeHintSecondsDescription, SETTINGS_RANGES.wakeHintSeconds[0], SETTINGS_RANGES.wakeHintSeconds[1], { unit: 's', child: true, dependsOn: 'wakeHint' }),
  ];

  /** 做梦：概率、时机、上限、小本本路径。 */
  const dream: PanelField[] = [
    bool('dreamEnabled', t.dreamEnabledTitle, t.dreamEnabledDescription),
    num('dreamChance', t.dreamChanceTitle, t.dreamChanceDescription, SETTINGS_RANGES.dreamChance[0], SETTINGS_RANGES.dreamChance[1], { step: 0.05, child: true, dependsOn: 'dreamEnabled', zeroLabel: 'off' }),
    num('dreamAfterMinutes', t.dreamAfterTitle, t.dreamAfterDescription, SETTINGS_RANGES.dreamAfterMinutes[0], SETTINGS_RANGES.dreamAfterMinutes[1], { unit: 'min', child: true, dependsOn: 'dreamEnabled' }),
    num('dreamMaxPerNight', t.dreamMaxTitle, t.dreamMaxDescription, SETTINGS_RANGES.dreamMaxPerNight[0], SETTINGS_RANGES.dreamMaxPerNight[1], { child: true, dependsOn: 'dreamEnabled' }),
    text('dreamTypes', t.dreamTypesTitle, t.dreamTypesDescription, ''),
    text('dreamDiary', t.dreamDiaryTitle, t.dreamDiaryDescription, 'partner/dreams.md'),
  ];

  /** 念头：开关、概率、时段（自定义或 DeepSeek 谷时）、节假日表；清单在页签下方单独一格。 */
  const thoughts: PanelField[] = [
    bool('thoughtsEnabled', t.thoughtsEnabledTitle, t.thoughtsEnabledDescription),
    num('thoughtChance', t.thoughtChanceTitle, t.thoughtChanceDescription, SETTINGS_RANGES.thoughtChance[0], SETTINGS_RANGES.thoughtChance[1], { step: 0.05, child: true, dependsOn: 'thoughtsEnabled', zeroLabel: 'off' }),
    text('thoughtsWindow', t.thoughtsWindowTitle, t.thoughtsWindowDescription, '12:30-14:00', { child: true, dependsOn: 'thoughtsEnabled', disabledWhen: 'thoughtsOffPeak' }),
    bool('thoughtsOffPeak', t.thoughtsOffPeakTitle, t.thoughtsOffPeakDescription, { child: true, dependsOn: 'thoughtsEnabled' }),
    text('thoughtsHolidays', t.thoughtsHolidaysTitle, t.thoughtsHolidaysDescription, '2026-01-01, 2026-02-17', { child: true, dependsOn: 'thoughtsOffPeak' }),
  ];

  /** 不在场：探测开关、判定阈值、锁屏时的行为。 */
  const away: PanelField[] = [
    bool('awayDetection', t.awayDetectionTitle, t.awayDetectionDescription),
    bool('awayHint', t.awayHintTitle, t.awayHintDescription, { child: true, dependsOn: 'awayDetection' }),
    bool('pauseWhenLocked', t.pauseLockedTitle, t.pauseLockedDescription, { child: true, dependsOn: 'awayDetection' }),
    bool('awayIdleProbe', t.awayIdleProbeTitle, t.awayIdleProbeDescription, { child: true, dependsOn: 'awayDetection' }),
    num('awayIdleMinutes', t.awayIdleTitle, t.awayIdleDescription, SETTINGS_RANGES.awayIdleMinutes[0], SETTINGS_RANGES.awayIdleMinutes[1], { unit: 'min', child: true, dependsOn: 'awayIdleProbe' }),
  ];

  /** 对话带来的那几项：带不带事实、什么时候引原话、多久算陈旧。和渠道表同一页。 */
  const quote: PanelField[] = [
    bool('contextAware', t.contextAwareTitle, t.contextAwareDescription),
    bool('contextQuotes', t.contextQuotesTitle, t.contextQuotesDescription, { child: true, dependsOn: 'contextAware' }),
    num('contextStaleMinutes', t.contextStaleTitle, t.contextStaleDescription, SETTINGS_RANGES.contextStaleMinutes[0], SETTINGS_RANGES.contextStaleMinutes[1], { unit: 'min', child: true, dependsOn: 'contextAware' }),
  ];

  return [
    { id: 'state', ...s.state, fields: [] },
    { id: 'nudge', ...s.nudge, fields: nudge },
    { id: 'sleep', ...s.sleep, fields: sleep },
    { id: 'dream', ...s.dream, fields: dream },
    { id: 'thoughts', ...s.thoughts, fields: thoughts },
    { id: 'away', ...s.away, fields: away },
    { id: 'channels', ...s.channels, fields: quote },
    { id: 'text', ...s.text, fields: [] },
  ];
}
