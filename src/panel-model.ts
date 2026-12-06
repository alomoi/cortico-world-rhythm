/**
 * 控制台「作息」页的面板模型：分几个页签、每个页签放哪些设置项、叫什么、多少范围。
 *
 * 标签在这里算好再发给浏览器：面板的浏览器产物是独立 ES 模块，不能 import 服务端代码，
 * 也不该把同一批中文抄两遍。浏览器只负责按 `kind` 画控件、把值交回来。
 *
 * 设置项的真实读写仍走 `settings.ts`（`<dataDir>/rhythm/settings.json`），面板只是它的一层皮。
 */
import type { Language } from 'cortico/core/language.ts';
import type { RhythmSettings } from './settings.ts';
import { DEFAULT_MESSAGES } from './messages.ts';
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
  away: { title: string; description: string };
  channels: { title: string; description: string };
  text: { title: string; description: string };
  advanced: { title: string; description: string };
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
    description: '夜里按概率做梦，梦由它自己写进小本本。',
  },
  away: {
    title: '场景感知',
    description: '唤醒时探一下电脑锁没锁、键鼠多久没动，把这个事实写进提示词。目前只有 Windows 上有效，别的系统上不会探测。',
  },
  channels: {
    title: '渠道与引用',
    description: '别的插件带来的聊天渠道：怎么称呼、谁说的话可以引用。',
  },
  text: {
    title: '文案',
    description: '提示词正文不在这里改，改文件更自由。这一页只说清改哪儿、怎么改。',
  },
  advanced: {
    title: '高级',
    description: '影子模式、引用细节、说话工具识别与旧版兼容项。改坏了可以恢复默认值。',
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
    description: 'Sometimes it dreams during the night, and writes the dream into its own notebook.',
  },
  away: {
    title: 'Presence',
    description: 'Check the lock screen and keyboard idle time when waking it, and put that fact into the prompt. Windows only; nothing is probed on other systems.',
  },
  channels: {
    title: 'Channels',
    description: 'Chat channels coming from other plugins: what to call them, whose words may be quoted.',
  },
  text: {
    title: 'Wording',
    description: 'The prompt texts are edited as a file rather than here. This page only says where and how.',
  },
  advanced: {
    title: 'Advanced',
    description: 'Shadow mode, quoting details, speech-tool detection and legacy keys. Anything broken can be reset to the defaults.',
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
function text(key: keyof RhythmSettings, label: string, hint: string, placeholder?: string): PanelField {
  return { key, kind: 'text', label, hint, placeholder };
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
    num('quietMinutes', t.quietTitle, t.quietDescription, 0, 720, { unit: 'min', zeroLabel: 'off' }),
    num('jitter', t.jitterTitle, t.jitterDescription, 0, 0.9, { step: 0.05, zeroLabel: 'flat' }),
    num('dailyCap', t.dailyCapTitle, t.dailyCapDescription, 0, 96, { zeroLabel: 'unlimited' }),
    bool('willingnessEnabled', t.willingnessEnabledTitle, t.willingnessEnabledDescription),
    num('willingnessMaxMinutes', t.willingnessMaxTitle, t.willingnessMaxDescription, 60, 720, { unit: 'min', child: true, dependsOn: 'willingnessEnabled' }),
    bool('willingnessHint', t.willingnessHintTitle, t.willingnessHintDescription, { child: true, dependsOn: 'willingnessEnabled' }),
    // 与搭话意愿互斥的兜底：意愿开着时这一项灰掉、按 0（不限）走。排在意愿那一块（含子项）后面。
    num('maxRounds', t.maxRoundsTitle, t.maxRoundsDescription, 0, 20, { disabledWhen: 'willingnessEnabled', zeroLabel: 'unlimited' }),
    bool('onlyWhenIdle', t.onlyWhenIdleTitle, t.onlyWhenIdleDescription),
  ];

  /** 休息与睡眠：休息段、睡眠段、浮动、几段提示、宽限期。 */
  const sleep: PanelField[] = [
    text('restWindows', t.restTitle, t.restDescription, '12:30-14:00'),
    text('sleepWindow', t.sleepTitle, t.sleepDescription, '22:00-08:00'),
    num('sleepJitterMinutes', t.sleepJitterTitle, t.sleepJitterDescription, 0, 120, { unit: 'min', zeroLabel: 'flat' }),
    bool('sleepHint', t.sleepHintTitle, t.sleepHintDescription),
    num('bedtimeGraceMinutes', t.bedtimeGraceTitle, t.bedtimeGraceDescription, 0, 60, { unit: 'min', child: true, dependsOn: 'sleepWindow' }),
    bool('wakeHint', t.wakeHintTitle, t.wakeHintDescription),
    num('wakeGapMinutes', t.wakeGapTitle, t.wakeGapDescription, 1, 240, { unit: 'min', child: true, dependsOn: 'wakeHint' }),
    num('wakeHintSeconds', t.wakeHintSecondsTitle, t.wakeHintSecondsDescription, 0, 600, { unit: 's', child: true, dependsOn: 'wakeHint' }),
  ];

  /** 做梦：概率、时机、上限、小本本路径。 */
  const dream: PanelField[] = [
    bool('dreamEnabled', t.dreamEnabledTitle, t.dreamEnabledDescription),
    num('dreamChance', t.dreamChanceTitle, t.dreamChanceDescription, 0, 1, { step: 0.05, child: true, dependsOn: 'dreamEnabled', zeroLabel: 'off' }),
    num('dreamAfterMinutes', t.dreamAfterTitle, t.dreamAfterDescription, 0, 600, { unit: 'min', child: true, dependsOn: 'dreamEnabled' }),
    num('dreamMaxPerNight', t.dreamMaxTitle, t.dreamMaxDescription, 1, 5, { child: true, dependsOn: 'dreamEnabled' }),
    text('dreamTypes', t.dreamTypesTitle, `${t.dreamTypesDescription} ${DEFAULT_MESSAGES[language].dreamTypes.join(language === 'zh' ? '、' : ', ')}`),
    text('dreamDiary', t.dreamDiaryTitle, t.dreamDiaryDescription, 'partner/dreams.md'),
  ];

  /** 不在场：探测开关、判定阈值、锁屏时的行为。 */
  const away: PanelField[] = [
    bool('awayDetection', t.awayDetectionTitle, t.awayDetectionDescription),
    num('awayIdleMinutes', t.awayIdleTitle, t.awayIdleDescription, 1, 240, { unit: 'min', child: true, dependsOn: 'awayDetection' }),
    bool('awayHint', t.awayHintTitle, t.awayHintDescription, { child: true, dependsOn: 'awayDetection' }),
    bool('pauseWhenLocked', t.pauseLockedTitle, t.pauseLockedDescription, { child: true, dependsOn: 'awayDetection' }),
    bool('awayIdleProbe', t.awayIdleProbeTitle, t.awayIdleProbeDescription, { child: true, dependsOn: 'awayDetection' }),
  ];

  /** 高级：影子模式、引用、说话工具识别、旧版兼容。渠道别名留在这里，因为三格表已经能改名。 */
  const advanced: PanelField[] = [
    bool('dryRun', t.dryRunTitle, t.dryRunDescription),
    bool('verifySpeakReceipts', t.verifyReceiptsTitle, t.verifyReceiptsDescription),
    text('speakTools', t.speakToolsTitle, t.speakToolsDescription, 'qq_send, clawbridge_send'),
    text('speakIgnore', t.speakIgnoreTitle, t.speakIgnoreDescription, 'minecraft_say'),
    bool('speakMatchAnywhere', t.speakAnywhereTitle, t.speakAnywhereDescription),
    bool('knownChannelsOnly', t.knownChannelsTitle, t.knownChannelsDescription),
    text('activityIgnore', t.activityIgnoreTitle, t.activityIgnoreDescription, 'qq.system*'),
    text('channelAliases', t.channelAliasesTitle, t.channelAliasesDescription, 'clawbridge=微信, qq=QQ'),
  ];

  /** 对话带来的那几项：带不带事实、什么时候引原话、多久算陈旧。和渠道表同一页。 */
  const quote: PanelField[] = [
    bool('contextAware', t.contextAwareTitle, t.contextAwareDescription),
    bool('contextQuotes', t.contextQuotesTitle, t.contextQuotesDescription, { child: true, dependsOn: 'contextAware' }),
    num('contextStaleMinutes', t.contextStaleTitle, t.contextStaleDescription, 0, 1440, { unit: 'min', child: true, dependsOn: 'contextAware' }),
  ];

  return [
    { id: 'state', ...s.state, fields: [] },
    { id: 'nudge', ...s.nudge, fields: nudge },
    { id: 'sleep', ...s.sleep, fields: sleep },
    { id: 'dream', ...s.dream, fields: dream },
    { id: 'away', ...s.away, fields: away },
    { id: 'channels', ...s.channels, fields: quote },
    { id: 'text', ...s.text, fields: [] },
    { id: 'advanced', ...s.advanced, fields: advanced },
  ];
}
