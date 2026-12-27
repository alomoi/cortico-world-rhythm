/**
 * 作息 World：一段时间没人跟 Coo 说话，就把它唤醒一次，让它自己决定开不开口、
 * 先用哪个工具、还是什么都不说（end_turn）。唤醒靠一条 internal 事件投递，正文由
 * model-text.ts 按模型文本语言给；事件以 flush 投递，空闲的主循环收到即开始一轮。
 *
 * 「安静」的判定（P0 起是渠道无关的）：事件库里最近一条「人侧事件」的时刻。
 * 人侧事件 = `origin === 'external'` 且不是 Coo 自己的自录（`*.self`，例如
 * `desktop-pet.self`）——它们同样是 external，只是 `deliver: false`，不算有人回来。
 * 微信、QQ、B 站等任何扩展推的 external 事件都自动生效，不需要逐个登记类型；
 * 确有周期性系统事件需要排除时，用 `activityIgnore` 配置（支持 `前缀*`）。
 * 想退回旧行为（只认桌宠与控制台）就打开 `knownChannelsOnly`。
 *
 * 作息时段（P1）：`sleepWindow` 与 `restWindows` 里不主动唤醒。离开时段时安静计时从
 * 离开那一刻重新开始，不会在睡醒的整点立刻跳出来。排队期间跨进时段同样作废。
 *
 * 睡眠表现（P2，全部是「建议」而非命令）：
 * - 进睡眠时段发一句「该睡了」、出睡眠时段发一句「该醒了」（`sleepHint`，文案可改）；
 * - 睡眠时段内有人来找 Coo 时，按 `wakeGapMinutes` 合并计一次「被吵醒」，
 *   留一条归档事件 `rhythm.woke`，并在 `wakeHint` 打开时投一条 piggyback 提示
 *   （只搭着这一轮走，超过 90 秒就作废，不会事后突然冒出起床气）。
 * - 同时把公开状态写到 `<dataDir>/rhythm/status.json`，供其他插件读取。
 *
 * 节制（P1）：`dailyCap` 是每日硬上限；`backoffAfter` / `backoffFactor` /
 * `backoffMaxFactor` 让「一直没人理」时的再次唤醒越来越稀（人一说话就恢复）。
 * 这两个机制都只影响「自己的唤醒」，不碰桌宠的任何其他行为。
 *
 * 主循环状态：`onRunPhase` 只记录 phase，不做事；`onlyWhenIdle` 打开时，模型或工具
 * 还在跑就先不唤醒（`flush` 本身不会打断在跑的回合，盲目唤醒只会让事件排队迟到）。
 *
 * 时间参数都在 worlds.rhythm 里（config.ts），每个检查周期现读，WebUI 改完立即生效。
 * 每个间隔（第一次唤醒与每次再次唤醒）各自乘以一次随机倍数（jitter），让节奏不机械。
 * 唤醒事件在投递时才渲染（pushDeferred）：如果排队期间使用者回来了，这一条作废。
 */
import { closeSync, fstatSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { EventEnvelope, OutputTap, RunPhase, World, WorldHost, WorldWebUiDecl } from 'cortico/core/types.ts';
import type { Language } from 'cortico/core/language.ts';
import { shortTime } from 'cortico/core/util.ts';
import { rhythmConfigGroups, RHYTHM_ID, type RhythmConfigSection } from './config.ts';
import {
  checkMessage,
  checkWillingLine,
  DEFAULT_MESSAGES,
  dropDiarySection,
  fillTemplate,
  HINT_KINDS,
  loadMessages,
  MESSAGE_ENTRY_LIMIT,
  MESSAGE_WILLING_LIMIT,
  messagesPath,
  saveTexts,
  type HintKind,
} from './messages.ts';
import { buildThread, conversationKindOf, isMessageEvent, sanitizeQuote, selfSpeechText } from './context.ts';
import {
  channelLabelOf,
  channelOf,
  channelOfTool,
  channelsPath,
  CONVERSATION_CHANNEL,
  IGNORED_CHANNELS,
  isRegisteredChannel,
  loadChannels,
  quoteAllowed,
  saveChannels,
  senderHintOf,
  senderOf,
  type ChannelRow,
  type ChannelTable,
} from './channels.ts';
import { awaySentence, nudgeText, type ModelLanguage, type NudgeQuote } from './model-text.ts';
import { detectPresence, UNKNOWN_PRESENCE, type Presence } from './presence.ts';
import { appendDebugLine, pluginVersion, writeDiagnostics } from './diagnostics.ts';
import { loadState, localDayKey, saveState, stateFilePath, writeJsonAtomic, type RhythmState } from './state.ts';
import { loadSettings, parseDreamTypes, saveSettings, settingsPath, SETTINGS_DEFAULTS, SETTINGS_INTEGER_KEYS, SETTINGS_RANGES, type RhythmSettings } from './settings.ts';
import { rhythmPanels } from './panel-model.ts';
import { uiText, type LampInfo } from './ui-text.ts';
import { formatClock, matchWindow, minutesOfDay, minutesUntilWindowEnd, parseWindowList, type ClockWindow } from './windows.ts';
import {
  isDeepSeekOffPeak,
  loadThoughts,
  parseHolidays,
  parseThoughts,
  saveThoughts,
  thoughtsPath,
} from './thoughts.ts';

/** 唤醒事件的类型。 */
export const NUDGE_TYPE = 'rhythm.nudge';

/** 睡眠提示事件的类型（入睡 / 醒来 / 被吵醒）。 */
export const HINT_TYPE = 'rhythm.hint';

/** 被吵醒的归档事件：只入库、不投递。 */
export const WOKE_TYPE = 'rhythm.woke';

/** 检查周期：配置以分钟计，5 秒的粒度足够，也几乎不花什么。 */
const CHECK_EVERY_MS = 5_000;

/** 最近 events 窗口里找使用者的动作；够覆盖一段对话，读起来便宜。 */
const SCAN_LIMIT = 500;

/** Coo 自己的自录事件都以 `.self` 结尾（desktop-pet.self / console.self），不算有人回来。 */
const SELF_SUFFIX = '.self';

/** 「被吵醒」提示的保鲜期由配置给（`wakeHintSeconds`，缺省 90 秒），超过就作废。 */
const DEFAULT_WAKE_HINT_SECONDS = 90;

/**
 * 上床到入睡的宽限期（分钟）：这几分钟里桌宠可以正常道晚安，不算被吵醒、也还没开始做梦。
 * 人从躺下到睡着通常 15–30 分钟，取 20。
 */
const DEFAULT_BEDTIME_GRACE_MINUTES = 20;

/** 回执里出现这些字样就当成「没发出去」。 */
const FAILURE_MARKERS: readonly string[] = ['失败', '过期', '未连接', '没发出去', '发送失败', 'failed', 'expired'];

/** 算「主动搭话」的工具名；配置是逗号分隔的字符串。 */
const DEFAULT_SPEAK_TOOLS = 'pet_say, pet_ask, console_send, clawbridge_send';

/** 说话动词：工具名 `<渠道前缀>_<动词>` 时用它判断是不是在跟人说话。 */
const SPEECH_VERBS: ReadonlySet<string> = new Set([
  'say', 'send', 'ask', 'reply', 'message', 'post', 'tell', 'chat', 'whisper', 'notify', 'dm', 'speak',
]);

/**
 * 旧白名单：`knownChannelsOnly` 打开时只认这些。
 * 只在内置两个对话渠道里成立，装了别的渠道时这就是上游的那个 bug。
 */
const ACTIVITY_TYPES: ReadonlySet<string> = new Set([
  'desktop-pet.message',
  'desktop-pet.speech',
  'desktop-pet.answer',
  'desktop-pet.touch',
  'desktop-pet.figure',
  'console.message',
  'console.invite',
]);

/** 读 config 的数值并夹到安全范围；字段缺失（手改坏了 config.json）时用兜底值。 */
function numberIn(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, n));
}

/** 面板传上来的参数当对象读；不是对象就当没给。 */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export interface RhythmOptions {
  /** 组装层给的活引用：`worlds.rhythm`。 */
  cfg: RhythmConfigSection;
  /** 部署时区，唤醒行里的时刻、时段与「今天」都按它算。 */
  timezone: string;
  /** 部署数据目录；状态、公开状态与提示文案都放它的 `rhythm/` 下。 */
  dataDir: string;
  /** 部署目录；梦的小本本等给 Coo 看的文件相对它解析。 */
  botDir: string;
  /** 随机源；测试可注入，缺省 Math.random。 */
  random?: () => number;
  /** 模型文本语言；每条事件渲染时现取。 */
  language: () => ModelLanguage;
  /** 主人状态探测；测试可注入，缺省用本机 Windows 探测。 */
  detectPresence?: (opts?: { timeoutMs?: number; full?: boolean }) => Promise<Presence>;
  /** 本机能不能做场景感知；测试可注入，缺省看平台。 */
  presenceSupported?: () => boolean;
}

interface Limits {
  quietMinutes: number;
  maxRounds: number;
  jitter: number;
  dailyCap: number;
  willingnessEnabled: boolean;
  willingnessMaxMinutes: number;
  willingnessHint: boolean;
  skipChance: number;
  sleepHint: boolean;
  bedtimeGraceMinutes: number;
  sleepJitterMinutes: number;
  wakeHint: boolean;
  wakeGapMinutes: number;
  wakeHintSeconds: number;
  verifySpeakReceipts: boolean;
  dryRun: boolean;
  contextAware: boolean;
  contextQuotes: boolean;
  contextStaleMinutes: number;
  awayDetection: boolean;
  awayIdleMinutes: number;
  pauseWhenLocked: boolean;
  awayHint: boolean;
  awayIdleProbe: boolean;
  dreamEnabled: boolean;
  dreamChance: number;
  dreamAfterMinutes: number;
  dreamMaxPerNight: number;
  dreamDiary: string;
  knownChannelsOnly: boolean;
  onlyWhenIdle: boolean;
  thoughtsEnabled: boolean;
  thoughtChance: number;
  thoughtsWindow: string;
  thoughtsOffPeak: boolean;
  thoughtsHolidays: string;
  recordHint: boolean;
}

export class RhythmWorld implements World {
  readonly id = RHYTHM_ID;

  private host: WorldHost | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** 已看见的最近一次人侧动作（epoch ms）。 */
  private lastActivitySeen = 0;
  /** 这一段安静里已唤醒几次。 */
  private rounds = 0;
  /** 上一次唤醒的时刻；quietMinutes 从它起算。 */
  private lastNudgeAt = 0;
  /** 下一个间隔的随机倍数（1–1+jitter）。 */
  private jitterFactor = 1;
  /** 主循环此刻的状态；只由 onRunPhase 写。初值按 Core 构造时的 idle。 */
  private phaseState: RunPhase['state'] = 'idle';
  /** 落盘的运行时状态（今日次数、睡眠会话等）。 */
  private state: RhythmState;
  /** 时段缓存的原始字符串；配置热改时重解析。 */
  private windowsKey = '';
  private sleepWindows: ClockWindow[] = [];
  private restWindows: ClockWindow[] = [];
  /** 上一拍是否在睡眠/休息时段里；用来发现「刚睡醒」与进入时发提示。 */
  private lastWindow: 'sleep' | 'rest' | null = null;
  /** 今夜宽限期的截止时刻（epoch ms）；0 表示今夜不分两段（或还没进入睡眠时段）。 */
  private graceDeadline = 0;
  /** 这一夜「该准备睡觉了」真正要发的时刻（含浮动），0 表示还没算。 */
  private bedtimeAt = 0;
  /** 概率跳过时压制到这一刻（epoch ms）。 */
  private suppressedUntil = 0;
  /**
   * 最近一次唤醒之后的那一轮：它有没有对外开口。
   * 只有「开了口又没人回」才计入退避；安静地结束、或去查资料都不算。
   */
  private attempt: { at: number; spoke: boolean; replied: boolean; calls: string[] } | null = null;
  /**
   * 这一次唤醒投递前需要回滚的快照：render 返回 null 或宿主丢弃事件时，
   * 把预记的轮次/今日次数/上次唤醒时刻/念头抽选结果都退回去。
   */
  private nudgeRollback: {
    rounds: number;
    nudgesToday: number;
    lastNudgeAt: number;
    lastThought: string | null;
    lastThoughtAt: string | null;
    lastThoughtOutcome: 'picked' | 'skipped' | null;
  } | null = null;
  /** 从流里抓到的「它最近说了什么」（覆盖微信这类不落 self 事件的渠道）。 */
  private lastSaid: { at: number; text: string; channel: string } | null = null;
  /** 渠道表（别名 + 可信发信人）：`<dataDir>/rhythm/channels.json`。 */
  private channelsTable: ChannelTable = { version: 1, _note: '', channels: [] };
  private channelProblems: string[] = [];
  /** 本插件的设置：`<dataDir>/rhythm/settings.json`（改完下一拍生效）。 */
  private settings: RhythmSettings = SETTINGS_DEFAULTS;
  /** 设置文件的时间戳 + 大小，用来判断「用户改过没有」。 */
  private settingsStamp = '';
  /** 设置文件读出来时的问题，写进 diagnostics。 */
  private settingsProblems: string[] = [];
  /** 这次运行从旧 `worlds.rhythm` 搬过来的键。 */
  private settingsMigrated: string[] = [];
  /** 最近一次渲染面板用的界面语言（`invoke` 时没有语言参数，沿用它）。 */
  private uiLanguage: Language | undefined;
  /** 流里的 function_call 名字，等参数到齐后据此识别说话工具。 */
  private readonly streamCallNames = new Map<string, string>();
  /** 上下文交接发生的时刻；晚于最后一次对话时，下一次唤醒值得复习一下。 */
  private handoffAt = 0;
  /** 最近一次主人状态探测（60 秒缓存，避免每次 tick 都 spawn）。 */
  private presenceCache: { at: number; presence: Presence } | null = null;
  /** 正在进行的探测，避免重复 spawn。 */
  private presencePending: Promise<Presence> | null = null;
  /** 正在等探测结果再唤醒，避免同一拍重复安排。 */
  private nudgePending = false;
  /** 当前这次「探测 + 唤醒」的 Promise（测试等待用）。 */
  private nudgePromise: Promise<void> | null = null;
  /** 文案文件的损坏只报一次，别每次提示都刷屏。 */
  private messagesWarned = false;
  /** 念头清单的损坏也只报一次。 */
  private thoughtsWarned = false;
  /** 诊断模式下的决策日志（最后 200 条，写进 diagnostics.json）。 */
  private debugLines: string[] = [];
  private lastDiagAt = 0;
  private messageProblems: string[] = [];
  /**
   * 从事件库学到的聊天渠道前缀（`qq.message` → `qq`）。
   * 有插件推过用户消息，它的说话工具（如 `qq_send`）就能被自动认出来，不用人工登记。
   */
  private channelPrefixes = new Set<string>();
  /** 校验过的时区；非法时退回系统时区（空串），避免每拍 Intl 抛 RangeError。 */
  private timezone = '';

  constructor(private readonly opts: RhythmOptions) {
    try {
      if (opts.timezone) new Intl.DateTimeFormat('en-US', { timeZone: opts.timezone }).format(new Date());
      this.timezone = opts.timezone;
    } catch {
      this.timezone = '';
    }
    this.state = {
      version: 1,
      dayKey: localDayKey(this.timezone, Date.now()),
      nudgesToday: 0,
      rounds: 0,
      unanswered: 0,
      lastNudgeAt: null,
      lastOutcome: null,
      lastOutcomeAt: null,
      lastThought: null,
      lastThoughtAt: null,
      lastThoughtOutcome: null,
      sleep: {
        nightKey: null,
        sleepHintSent: false,
        wakeHintSent: false,
        wokeCount: 0,
        lastWokeAt: null,
        lastWokeBy: null,
        lastCountedAt: null,
      },
    };
  }

  /** 不加环境段：机制只通过事件本身说明，不占每次请求的前缀。 */
  envPromptVars(): null {
    return null;
  }

  /** 控制台「作息」页：状态灯、徽标、分模块的面板，以及面板背后的数据面。 */
  webUi(language?: Language): WorldWebUiDecl {
    const t = uiText(language);
    const limits = this.limits();
    this.uiLanguage = language;
    this.refreshWindows();
    const panels = rhythmPanels(language);
    return {
      label: t.label,
      lamps: [{
        label: t.lampLabel,
        state: 'online',
        hint: limits.quietMinutes > 0 ? t.lampHint(this.lampInfo(limits, Date.now())) : t.lampOff,
      }],
      badges: [{ label: t.badgeToday, value: this.state.nudgesToday, tone: this.state.nudgesToday > 0 ? 'on' : 'plain' }],
      panels: panels.map((panel) => ({ id: panel.id, title: panel.title, description: panel.description })),
      invoke: (panel, method, args) => this.panelInvoke(panel, method, args),
      config: rhythmConfigGroups(language ?? 'zh'),
    };
  }

  /** 没有自己的工具：唤醒后用什么工具，是 Coo 和别的 World 的事。 */
  tools(): [] {
    return [];
  }

  /**
   * 面板的数据面：把控制台发来的请求翻译成已有的内部动作。
   * 判定逻辑一律复用 tick / nudge / composeNudge，面板里不另写一套判断，
   * 免得界面上说「马上就会唤醒」而真实排程另有说法。
   */
  /** 「已按边界保存」的提示一句：字段名取面板里的标题，没有就用键名。 */
  private rangeNote(key: string, min: number, max: number, next: number): string {
    const language = this.uiLanguage ?? 'zh';
    const field = rhythmPanels(language)
      .flatMap((panel) => panel.fields)
      .find((one) => one.key === key);
    const label = field?.label ?? key;
    return language === 'zh'
      ? `${label}：可填 ${min}–${max}，已按 ${next} 保存`
      : `${label}: allowed ${min}-${max}, saved as ${next}`;
  }

  private async panelInvoke(panel: string, method: string, args: unknown[]): Promise<unknown> {
    switch (method) {
      case 'load':
        return this.panelSnapshot();
      case 'save': {
        const patch = asRecord(args[0]);
        const values: Record<string, unknown> = { ...this.settings };
        for (const [key, value] of Object.entries(patch)) {
          // 只认自己认识的键：面板不该成为往 settings.json 里塞任意东西的通道。
          if (!Object.hasOwn(SETTINGS_DEFAULTS, key)) continue;
          values[key] = value;
        }
        // 时段格式在保存时就校验：保存成功却永远不生效是最难查的那种问题。
        for (const key of ['sleepWindow', 'restWindows', 'thoughtsWindow'] as const) {
          if (key === 'thoughtsWindow' && values.thoughtsOffPeak === true) continue;
          const raw = values[key];
          if (typeof raw !== 'string' || raw.trim() === '') continue;
          const parsed = parseWindowList(raw);
          if (parsed.errors.length) {
            return { ok: false, problems: parsed.errors.map((error) => `${key}: ${error}`) };
          }
        }
        // 「最多唤醒几次」与搭话意愿互斥：意愿开着时它按 0（不限）生效，
        // 用户填过的数字搬进 maxRoundsBackup，关掉意愿时再填回去。
        // 类型词全删掉再保存 = 回到出厂那几种；与出厂完全相同时也存空串，免得把出厂文案写死进用户文件。
        if (typeof values.dreamTypes === 'string') values.dreamTypes = this.canonicalDreamTypes(values.dreamTypes);
        if ('thoughtsHolidays' in patch && typeof values.thoughtsHolidays === 'string') {
          const bad = parseHolidays(values.thoughtsHolidays).invalid;
          if (bad.length) return { ok: false, problems: [`thoughtsHolidays 格式不对：${bad.join('、')}（要 YYYY-MM-DD）`] };
        }
        const rounds = Math.floor(numberIn(values.maxRounds, 0, 0, Number.MAX_SAFE_INTEGER));
        if (values.willingnessEnabled === true) {
          if (rounds > 0) values.maxRoundsBackup = rounds;
          values.maxRounds = 0;
        } else if (rounds > 0) {
          values.maxRoundsBackup = rounds;
        }
        // 超出范围的数值夹到边界，并当场告诉用户——不能「填了 5 、实际按 10 跑」。
        const notes: string[] = [];
        for (const [key, [min, max]] of Object.entries(SETTINGS_RANGES)) {
          const raw = values[key];
          if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
          const next = Math.min(max, Math.max(min, SETTINGS_INTEGER_KEYS.has(key as keyof RhythmSettings) ? Math.floor(raw) : raw));
          if (next === raw) continue;
          values[key] = next;
          notes.push(this.rangeNote(key, min, max, next));
        }
        const saved = saveSettings(settingsPath(this.opts.dataDir), values);
        if (saved.problems.length) return { ok: false, problems: saved.problems };
        this.settings = saved.settings;
        this.settingsProblems = [];
        this.host?.log.info('作息:设置已从面板保存', { clamped: notes.length });
        this.writeStatus();
        return notes.length ? { ok: true, notes } : { ok: true };
      }
      case 'reset': {
        const keys = Array.isArray(args[0]) ? args[0] : Object.keys(SETTINGS_DEFAULTS);
        const fallback = SETTINGS_DEFAULTS as unknown as Record<string, unknown>;
        const values: Record<string, unknown> = { ...this.settings };
        let reset = 0;
        for (const key of keys) {
          if (typeof key !== 'string' || !Object.hasOwn(SETTINGS_DEFAULTS, key)) continue;
          values[key] = fallback[key];
          reset += 1;
        }
        const saved = saveSettings(settingsPath(this.opts.dataDir), values);
        if (saved.problems.length) return { ok: false, problems: saved.problems };
        this.settings = saved.settings;
        this.settingsProblems = [];
        this.host?.log.info('作息:设置已恢复默认值', { keys: reset });
        this.writeStatus();
        return { ok: true, reset };
      }
      case 'channels.save': {
        if (!Array.isArray(args[0])) return { ok: false, problems: ['渠道表格式不对'] };
        const rows = args[0];
        const saved = saveChannels(channelsPath(this.opts.dataDir), { version: 1, channels: rows });
        if (saved.problems.length) return { ok: false, problems: saved.problems };
        this.loadChannelTable();
        this.host?.log.info('作息:渠道表已从面板保存', { rows: rows.length });
        return { ok: true };
      }
      case 'messages.reload': {
        // 只做「补上缺的键」，用户改过的句子一个字都不动（见 messages.ts）。
        this.warnMessageProblems();
        return { ok: true, problems: this.messageProblems };
      }
      case 'text.save': {
        // 只改这一种语言的语气句；占位符掉了就拒收，让界面把毛病指出来。
        const patch = asRecord(args[0] ?? {});
        const language = this.opts.language();
        const problems: string[] = [];
        const texts: Partial<Record<HintKind, string>> = {};
        for (const kind of HINT_KINDS) {
          const value = patch[kind];
          if (typeof value !== 'string') continue;
          const bad = checkMessage(kind, value, language);
          if (bad.length > 0) problems.push(`${kind}: ${bad.join('，')}`);
          else texts[kind] = value.trim();
        }
        let record: string | undefined;
        if (typeof patch.record === 'string') {
          const bad = checkWillingLine(patch.record);
          if (bad.length > 0) problems.push(`record: ${bad.join('，')}`);
          else record = patch.record.trim();
        }
        let willing: string[] | undefined;
        if (Array.isArray(patch.willing)) {
          const lines: string[] = [];
          patch.willing.forEach((line, index) => {
            if (typeof line !== 'string') {
              problems.push(`willing ${index + 1}: 必须是文字`);
              return;
            }
            lines.push(line);
            const bad = checkWillingLine(line);
            if (bad.length > 0) problems.push(`willing ${index + 1}: ${bad.join('，')}`);
          });
          if (lines.length === 0 || lines.length > 4) problems.push('willing: 需要 1–4 行');
          if (problems.length === 0) willing = lines.map((line) => line.trim());
        }
        if (problems.length > 0) return { ok: false, problems };
        if (Object.keys(texts).length === 0 && !willing && record === undefined) return { ok: false, problems: ['没有要存的文案'] };
        const failed = saveTexts(messagesPath(this.opts.dataDir), language, { texts, willing, ...(record !== undefined ? { record } : {}) });
        if (failed.length > 0) return { ok: false, problems: failed };
        this.warnMessageProblems();
        this.host?.log.info('作息:文案已改', { language, kinds: Object.keys(texts), willing: willing?.length ?? 0, record: record !== undefined });
        return { ok: true };
      }
      case 'text.reset': {
        // 「恢复默认值」只把这五条提示、一句记日志提醒与四句意愿换回出厂那份，另一种语言不动。
        const language = this.opts.language();
        const factory = DEFAULT_MESSAGES[language];
        const texts: Partial<Record<HintKind, string>> = {};
        for (const kind of HINT_KINDS) texts[kind] = factory[kind];
        const failed = saveTexts(messagesPath(this.opts.dataDir), language, { texts, willing: [...factory.willing], record: factory.record });
        if (failed.length > 0) return { ok: false, problems: failed };
        this.warnMessageProblems();
        this.host?.log.info('作息:文案已恢复默认', { language });
        return { ok: true };
      }
      case 'thoughts.save': {
        // 念头清单：一行一条；空行忽略、去重；超量/超长拒收。
        const payload = args[0];
        if (typeof payload !== 'string' && !Array.isArray(payload)) {
          return { ok: false, problems: ['念头清单格式不对'] };
        }
        const { items, problems } = parseThoughts(payload);
        if (problems.length > 0) return { ok: false, problems };
        const failed = saveThoughts(thoughtsPath(this.opts.dataDir), items);
        if (failed.length > 0) return { ok: false, problems: failed };
        this.host?.log.info('作息:念头清单已保存', { count: items.length });
        return { ok: true, count: items.length };
      }
      case 'nudge.now': {
        // 手动试一次：走和定时唤醒同一条路；影子模式下照样只写日志不投递。
        const now = Date.now();
        const latest = this.latestPersonActivity();
        // 手动唤醒要当场探一次：缓存最多 60 秒，而锁屏状态恰恰是“刚刚变了”的东西。
        const presence = await this.currentPresence(true);
        if (this.limits().dryRun) {
          this.shadowNudge(now, latest, presence);
          return { ok: true, shadow: true };
        }
        this.nudge(now, latest, presence);
        return { ok: true, round: this.rounds };
      }
      default:
        throw new Error(`unknown method ${panel}.${method}`);
    }
  }

  /** 面板要的一次性快照：设置、渠道表、状态读数、文件位置与已知问题。 */
  /** 每个渠道最近一个说话的人，给面板「一键填进可信发信人」用。 */
  private recentSenders(): Record<string, { id: string; at: number }> {
    const found: Record<string, { id: string; at: number }> = {};
    for (const event of this.storeEvents()) {
      // 它自己说的话、系统回执都不算「这个渠道里有人在跟它说话」。
      if (event.type.endsWith('.self')) continue;
      const channel = channelOf(event.type);
      if (!channel || IGNORED_CHANNELS.includes(channel)) continue;
      const id = senderHintOf(event);
      if (!id || id.endsWith('.self')) continue;
      const at = Date.parse(String(event.ts ?? '')) || 0;
      const seen = found[channel];
      if (!seen || at >= seen.at) found[channel] = { id, at };
    }
    return found;
  }

  /** 文案页要的东西：这一语言现在的五条 + 四句意愿、出厂值、能用的占位符。 */
  private messageSnapshot(): Record<string, unknown> {
    const language = this.opts.language();
    const current = this.readMessages()[language];
    const factory = DEFAULT_MESSAGES[language];
    // 称呼类占位符不给用户看见：官方点名过提示词里不要假设身边有个固定的主人。
    return {
      kinds: [...HINT_KINDS],
      texts: {
        bedtime: current.bedtime,
        sleep: current.sleep,
        wake: current.wake,
        woken: current.woken,
        dream: current.dream,
        record: current.record,
      },
      willing: [...current.willing],
      defaults: {
        bedtime: factory.bedtime,
        sleep: factory.sleep,
        wake: factory.wake,
        woken: factory.woken,
        dream: factory.dream,
        record: factory.record,
      },
      defaultWilling: [...factory.willing],
      placeholders: ['{at}', '{by}', '{count}', '{type}', '{date}', '{diary}'],
      limits: { entry: MESSAGE_ENTRY_LIMIT, willing: MESSAGE_WILLING_LIMIT },
    };
  }

  /** 界面上要看到的类型词：用户自己写过就用他的，留空就把出厂那几种摆出来。 */
  private effectiveDreamTypesText(): string {
    const written = parseDreamTypes(this.settings.dreamTypes).types;
    if (written.length > 0) return written.join('，');
    const language = this.uiLanguage ?? this.opts.language();
    return DEFAULT_MESSAGES[language].dreamTypes.join('，');
  }

  /** 保存时的归一：空的、或者就是出厂那几种，都存成空串（意思是「用出厂的」）。 */
  private canonicalDreamTypes(raw: string): string {
    const parsed = parseDreamTypes(raw);
    // 格式不对（超长、超多）就原样交给 normalizeSettings，让它报错而不是悄悄截断。
    if (parsed.tooMany || parsed.tooLong.length > 0) return raw;
    const types = parsed.types;
    if (types.length === 0) return '';
    const language = this.uiLanguage ?? this.opts.language();
    const factory = DEFAULT_MESSAGES[language].dreamTypes;
    if (types.length === factory.length && types.every((word, index) => word === factory[index])) return '';
    return types.join('，');
  }

  private panelSnapshot(): Record<string, unknown> {
    const dir = join(this.opts.dataDir, 'rhythm');
    const language = this.uiLanguage;
    const limits = this.limits();
    return {
      presenceSupported: this.presenceSupported(),
      version: pluginVersion(),
      language: language ?? 'zh',
      panels: rhythmPanels(language),
      settings: {
        ...this.settings,
        // 「做梦的类型词」留空 = 用出厂那几种；界面直接把生效值填进框里，
        // 这样说明里不必再罗列一大串词。
        dreamTypes: this.effectiveDreamTypesText(),
      },
      problems: [...this.settingsProblems, ...this.messageProblems, ...this.channelProblems, ...this.readThoughts().problems],
      paths: {
        settings: settingsPath(this.opts.dataDir),
        channels: channelsPath(this.opts.dataDir),
        messages: messagesPath(this.opts.dataDir),
        thoughts: thoughtsPath(this.opts.dataDir),
        status: join(dir, 'status.json'),
        diagnostics: join(dir, 'diagnostics.json'),
      },
      channels: this.channelsTable.channels,
      recentSenders: this.recentSenders(),
      messages: this.messageSnapshot(),
      thoughts: { items: this.readThoughts().items },
      status: this.statusPayload(),
      presence: this.presenceCache
        ? {
          state: this.presenceState(this.presenceCache.presence),
          locked: this.presenceCache.presence.locked,
          idleSeconds: this.presenceCache.presence.idleSeconds,
          at: new Date(this.presenceCache.at).toISOString(),
          supported: this.presenceSupported(),
        }
        : null,
      dryRun: limits.dryRun,
    };
  }

  async start(host: WorldHost): Promise<void> {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    this.host = host;
    const now = Date.now();
    const dayKey = localDayKey(this.timezone, now);
    const { state, error } = loadState(stateFilePath(this.opts.dataDir), dayKey);
    this.state = state;
    this.attempt = null;
    this.nudgeRollback = null;
    // 同一实例 stop→start（或宿主重复 start）时清掉上一轮的内存态，免得跨夜带到新的一轮。
    this.graceDeadline = 0;
    this.bedtimeAt = 0;
    this.suppressedUntil = 0;
    this.handoffAt = 0;
    this.presenceCache = null;
    this.presencePending = null;
    this.nudgePending = false;
    this.nudgePromise = null;
    this.lastSaid = null;
    this.streamCallNames.clear();
    if (error) host.log.warn('作息:状态文件读不出来，按新的一天开始', { error });
    this.warnMessageProblems();
    this.loadChannelTable();
    this.reloadSettings(true);

    // 最近一次人侧活动从事件库重算（不落盘，避免和事件库打架）。
    this.lastActivitySeen = 0;
    const latest = this.latestPersonActivity();
    const limits = this.limits();
    const quietMs = Math.max(limits.quietMinutes, 1) * 60_000;
    const savedNudgeAt = state.lastNudgeAt ? Date.parse(state.lastNudgeAt) : 0;
    // 同一段安静还在延续：上次唤醒之后没人说话，且没隔太久。
    // 满足才接上轮次，否则就当重新开始，避免开机就补叫一轮。
    const spokeSinceNudge = latest.at > savedNudgeAt;
    const stretchAlive = savedNudgeAt > 0 && !spokeSinceNudge && now - savedNudgeAt <= quietMs * 2;
    if (stretchAlive) {
      this.lastActivitySeen = latest.at > 0 ? latest.at : now;
      this.lastNudgeAt = savedNudgeAt;
      this.rounds = state.rounds;
    } else {
      this.rounds = 0;
      this.lastNudgeAt = 0;
      // 停机不久、还在安静窗口里：接着算；否则从此刻重新安静。
      this.lastActivitySeen = latest.at > 0 && now - latest.at <= quietMs ? latest.at : now;
    }

    this.refreshWindows();
    const opening = this.currentWindow(now);
    this.lastWindow = opening?.kind ?? null;
    if (opening?.kind === 'sleep') {
      // 重启时已经在睡眠时段里：不补发「该睡了」，但把这一夜记成已发，免得下次进入又发。
      // 睡着了没有交给 tick 里的 maybeFallAsleep 判断（宽限期过了就直接算睡了）。
      const key = this.nightKeyOf(opening.window, now);
      this.bedtimeAt = this.windowStartAt(opening.window, now) + this.sleepShift(opening.window, now, 'bedtime');
      if (this.state.sleep.nightKey !== key) {
        this.state.sleep = {
          nightKey: key,
          sleepHintSent: now >= this.bedtimeAt,
          asleepAt: null,
          wakeHintSent: false,
          wokeCount: 0,
          lastWokeAt: null,
          lastWokeBy: null,
          lastCountedAt: null,
          dreamPlan: null,
          dreams: [],
        };
        this.persist();
      }
    }
    // 上一夜没收尾（例如睡着了就把程序关了）：现在不在任何窗口里，就当它已经醒了，静默收尾。
    // 不补发「该醒了」——人早就醒了；也不把那一夜的被吵醒次数带到今天。
    if (opening?.kind !== 'sleep' && this.state.sleep.nightKey) {
      host.log.info('作息:上一夜已过，静默收尾', {
        night: this.state.sleep.nightKey,
        wokeCount: this.state.sleep.wokeCount,
        dreams: this.state.sleep.dreams.length,
      });
      this.state.sleep = {
        nightKey: null,
        sleepHintSent: false,
        asleepAt: null,
        wakeHintSent: false,
        wokeCount: 0,
        lastWokeAt: null,
        lastWokeBy: null,
        lastCountedAt: null,
        dreamPlan: null,
        dreams: [],
      };
      this.persist();
    }
    host.log.info('作息:启动', {
      quietMinutes: limits.quietMinutes,
      maxRounds: limits.maxRounds,
      dailyCap: limits.dailyCap,
      sleepWindow: this.settings.sleepWindow,
      restWindows: this.settings.restWindows,
      sleepHint: limits.sleepHint,
      wakeHint: limits.wakeHint,
      nudgesToday: state.nudgesToday,
      rounds: this.rounds,
      stretchAlive,
      inWindow: this.lastWindow,
      asleepAt: this.state.sleep.asleepAt,
      bedtimeGraceMinutes: limits.bedtimeGraceMinutes,
      lastNudgeAt: this.lastNudgeAt > 0 ? new Date(this.lastNudgeAt).toISOString() : null,
      quietSince: new Date(this.lastActivitySeen).toISOString(),
    });

    // 启动即写一次状态与公开状态：这样 status.json 不用等第一次唤醒才出现。
    this.persist();
    this.rollJitter();
    // 「它上次说了什么」先信状态文件（只有 outputTap 记得住的那类渠道，事件库里根本没有），
    // 再让事件库补一条更晚的——两者取更晚的那句。
    if (this.state.lastSaid) this.lastSaid = { ...this.state.lastSaid };
    this.recallLastSaid();
    this.forgetSpeechFromQuietChannel();
    this.diag('启动', { quietMinutes: limits.quietMinutes, rounds: this.rounds, inWindow: this.lastWindow });
    this.timer = setInterval(() => {
      try {
        this.tick();
      } catch (error) {
        // 定时器里抛出去会变成未捕获异常；宁可记一条 warn 等下一拍。
        this.host?.log.warn('作息:这一拍出错，等下一拍再试', { error: String(error) });
      }
    }, CHECK_EVERY_MS);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    // 还没 start 过就 stop：根本没有运行态可存，别拿构造函数里的空状态覆盖磁盘。
    if (!this.host) return;
    this.persist();
    this.host = null;
  }

  /**
   * 主 session 的输出流旁路：只看“它有没有调用对外说话的工具”。
   * 这是判断“主动搭话”的可靠信号——即使某个渠道（如微信桥）不把自己的发出消息写进事件库。
   */
  outputTap(): OutputTap {
    return { onEvent: (event) => this.observeStream(event) };
  }

  /**
   * 看主会话的流：一是判断「它这一轮有没有开口」，二是顺手记住「它说了什么」。
   * 后者能覆盖微信这类不把自己的发言写进事件库的渠道。
   */
  private observeStream(event: Parameters<OutputTap['onEvent']>[0]): void {
    const e = event as unknown as {
      type?: string;
      item?: { type?: string; name?: string; id?: string; call_id?: string } | null;
      item_id?: string;
      arguments?: string;
      delta?: string;
    };

    if (e.type === 'response.output_item.added') {
      const item = e.item;
      if (!item || item.type !== 'function_call' || typeof item.name !== 'string') return;
      const callId = typeof item.call_id === 'string' ? item.call_id : '';
      const itemId = typeof item.id === 'string' ? item.id : '';
      const id = callId || itemId;
      if (id) {
        if (this.streamCallNames.size > 32) this.streamCallNames.clear();
        // 参数结束事件只带 item_id（fc_…），而外层带的是 call_id（call_…），两个都存一份
        this.streamCallNames.set(id, item.name);
        if (itemId && itemId !== id) this.streamCallNames.set(itemId, item.name);
      }
      const speech = this.isSpeakTool(item.name);
      if (!this.attempt) return;
      this.host?.log.debug('作息:唤醒后的工具调用', { tool: item.name, countsAsSpeech: speech });
      if (!speech) return;
      // 所有说话调用的 call_id 都要记：一轮里可能先微信失败、再用气泡成功，
      // 回执核对要能把每一条都查一遍。spoke/replied 只记第一次开口。
      if (id && !this.attempt.calls.includes(id)) {
        if (this.attempt.calls.length >= 16) this.attempt.calls.shift();
        this.attempt.calls.push(id);
      }
      if (this.attempt.spoke) return;
      this.attempt.spoke = true;
      // 这一轮之前/期间有人说过话 → 它是在回话，不是主动搭话，退避不计
      this.attempt.replied = this.latestPersonActivity().at > this.attempt.at;
      this.host?.log.debug('作息:唤醒后开口了', { tool: item.name, replied: this.attempt.replied });
      return;
    }

    if (e.type !== 'response.function_call_arguments.done') return;
    const id = e.item_id;
    if (!id) return;
    const name = this.streamCallNames.get(id);
    if (!name || !this.isSpeakTool(name)) return;
    const text = sanitizeQuote(this.speechArgumentText(name, e.arguments));
    if (!text) return;
    // 渠道从工具名推：clawbridge_send → clawbridge，引用时能写出「（微信）」
    const head = name.toLowerCase().split('.')[0].split('_')[0];
    this.rememberSaid({ at: Date.now(), text, channel: this.channelOfToolPrefix(head) || channelOfTool(name) });
    this.streamCallNames.delete(id);
  }

  /** 从说话工具的参数里取正文：pet_say 用 script，其余优先 text/message。 */
  private speechArgumentText(name: string, raw: unknown): string {
    if (typeof raw !== 'string' || !raw.trim()) return '';
    let args: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== 'object' || parsed === null) return '';
      args = parsed as Record<string, unknown>;
    } catch {
      return '';
    }
    const preferred = name.toLowerCase() === 'pet_say' ? ['script', 'text'] : ['text', 'caption', 'message', 'script', 'question', 'content'];
    for (const key of preferred) {
      const value = args[key];
      if (typeof value === 'string' && value.trim()) return value;
    }
    return '';
  }

  /**
   * 把工具名前缀对到事件前缀上。
   *
   * 有的渠道两边名字不一样：`wechat_send` 发出去的事件是 `wechat-claw.message`。
   * 认不出就返回空串，说话判断与渠道名都会退回旧行为。
   */
  private channelOfToolPrefix(prefix: string): string {
    const flat = (value: string): string => value.replace(/-/g, '');
    // 台上见过的渠道 + 用户在渠道页亲手登记过的渠道，两边都算
    const known = [...this.channelPrefixes, ...this.channelsTable.channels.map((row) => row.channel)];
    for (const channel of known) {
      if (channel === prefix) return channel;
      if (channel.startsWith(`${prefix}-`) || prefix.startsWith(`${channel}-`)) return channel;
      if (flat(channel) === flat(prefix)) return channel;
    }
    return '';
  }

  /** 记下一个聊天渠道前缀（上限 64 个，够用且防失控）。 */
  private noteChannel(type: string): void {
    const prefix = type.split('.')[0]?.toLowerCase() ?? '';
    if (!prefix || this.channelPrefixes.has(prefix) || this.channelPrefixes.size >= 64) return;
    this.channelPrefixes.add(prefix);
  }

  /** 逗号分隔的名单里有没有这个工具名（大小写不敏感）。 */
  private inNameList(raw: unknown, name: string): boolean {
    if (typeof raw !== 'string' || raw.trim() === '') return false;
    const target = name.trim().toLowerCase();
    for (const part of raw.split(',')) {
      if (part.trim().toLowerCase() === target) return true;
    }
    return false;
  }

  /** 小本本标题用的完整日期：`2026-11-04 周三 04:01`（英文 `2026-11-04 04:01`）。 */
  private fullStamp(at: number): string {
    const timezone = this.timezone || undefined;
    const day = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(at));
    const time = shortTime(this.timezone, new Date(at));
    if (this.opts.language() === 'en') return `${day} ${time}`;
    const weekday = new Intl.DateTimeFormat('zh-CN', { timeZone: timezone, weekday: 'short' }).format(new Date(at));
    return `${day} ${weekday} ${time}`;
  }
  /** 给模型看的时间戳：`11-03 周二 14:05`（英文 `11-03 14:05`）。跨日时不会只剩一个孤零零的时刻。 */
  private stamp(at: number): string {
    const timezone = this.timezone || undefined;
    const day = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, month: '2-digit', day: '2-digit',
    }).format(new Date(at));
    const time = shortTime(this.timezone, new Date(at));
    if (this.opts.language() === 'en') return `${day} ${time}`;
    const weekday = new Intl.DateTimeFormat('zh-CN', { timeZone: timezone, weekday: 'short' }).format(new Date(at));
    return `${day} ${weekday} ${time}`;
  }

  /** 引用里的时间：同一天只写 HH:MM，跨天补上日期。 */
  private quoteStamp(at: number, now: number): string {
    const sameDay = localDayKey(this.timezone, at) === localDayKey(this.timezone, now);
    return sameDay ? shortTime(this.timezone, new Date(at)) : this.stamp(at);
  }
  /**
   * 渠道名：`clawbridge.message` → `微信`。
   * 顺序：渠道表的别名 → 内置名 → 原始前缀。
   */
  private channelLabel(type: string): string {
    return this.channelLabelFor(channelOf(type));
  }

  /** 同上，但直接给渠道名（它自己说的话从工具名推出来的就是渠道名）。 */
  private channelLabelFor(channel: string): string {
    if (!channel) return this.opts.language() === 'zh' ? '未知渠道' : 'an unknown channel';
    const row = this.channelsTable.channels.find((entry) => entry.channel === channel);
    if (row?.alias) return row.alias;
    return channelLabelOf(channel, { version: 1, _note: '', channels: [] }, this.opts.language());
  }

  /** 这条外部事件的原话能不能进正文（见 channels.ts 的信任模型）。 */
  private canQuote(event: { type: string; senderKey?: string; meta?: Record<string, unknown> }): boolean {
    if (!isMessageEvent(event.type)) return false;
    return quoteAllowed(event, this.channelsTable, conversationKindOf(event) === 'group');
  }

  /**
   * 工具名是否算「主动搭话」。三层：
   * 1. `speakIgnore` 命中 → 不算（优先）；
   * 2. `speakTools` 显式命中 → 算（补命名不按约定的插件）；
   * 3. 自动：前缀是学到的聊天渠道（`qq.message` → `qq`），且动词是说话动词 → 算；
   *    打开 `speakMatchAnywhere` 时，只看名字里有没有说话动词。
   */
  private isSpeakTool(name: string): boolean {
    const lower = name.trim().toLowerCase();
    if (!lower) return false;
    if (this.inNameList(this.adv('speakIgnore', ''), lower)) return false;
    const explicit = this.adv('speakTools', '') || DEFAULT_SPEAK_TOOLS;
    if (this.inNameList(explicit, lower)) return true;
    if (this.adv('speakMatchAnywhere', false)) {
      for (const verb of SPEECH_VERBS) if (lower.includes(verb)) return true;
      return false;
    }
    const underscore = lower.indexOf('_');
    if (underscore <= 0) return false;
    const prefix = lower.slice(0, underscore);
    // 工具前缀与事件前缀不一定同名：wechat_send 发的是 wechat-claw.message
    if (!this.channelOfToolPrefix(prefix)) return false;
    const verb = lower.slice(underscore + 1).split('_')[0];
    return SPEECH_VERBS.has(verb);
  }

  /**
   * 去会话记录里核对发送回执。
   * 主 session 的上下文写在 `<dataDir>/session-main.jsonl`，工具回执是 `function_call_output` 记录，
   * 按 call_id 能对回我们自己看到的那次调用。只读文件尾部，不整读、不落盘、不记正文。
   *
   * 一轮里可能调用多次说话工具（比如微信失败、改用气泡成功）：
   * - 只要有一条回执没有失败标记 → 认为「确实送到了」，这一轮照常计入；
   * - 只有全部有回执的都失败 → 才排除；
   * - 一条回执都没找到 → 按原来的行为处理。
   */
  private receiptStatusFor(calls: readonly string[]): { delivered: boolean; failed: string | null } {
    const wanted = new Set(calls);
    let delivered = false;
    let failed: string | null = null;
    let fd: number;
    try {
      fd = openSync(join(this.opts.dataDir, 'session-main.jsonl'), 'r');
    } catch {
      return { delivered: false, failed: null };
    }
    try {
      const size = fstatSync(fd).size;
      const length = Math.min(size, 512 * 1024);
      if (length <= 0) return { delivered: false, failed: null };
      const buffer = Buffer.alloc(length);
      readSync(fd, buffer, 0, length, size - length);
      const lines = buffer.toString('utf8').split('\n');
      // 从中间开始读时，第一行可能是半条记录
      if (size > length) lines.shift();
      for (const line of lines) {
        if (!line.trim()) continue;
        let record: { item?: { type?: string; call_id?: string; output?: unknown } };
        try {
          record = JSON.parse(line) as typeof record;
        } catch {
          continue;
        }
        const item = record.item;
        if (!item || item.type !== 'function_call_output' || !item.call_id || !wanted.has(item.call_id)) continue;
        const text = typeof item.output === 'string' ? item.output : JSON.stringify(item.output ?? '');
        const marker = FAILURE_MARKERS.find((one) => text.includes(one));
        if (marker) {
          // 只记命中的失败标记，不把回执原文（可能带聊天正文）写进日志。
          if (!failed) failed = marker;
          continue;
        }
        // 有回执、且没有失败字样：这条确实送到了
        delivered = true;
      }
      return { delivered, failed };
    } catch {
      return { delivered: false, failed: null };
    } finally {
      try { closeSync(fd); } catch { /* 关不上就算了 */ }
    }
  }

  /**
   * 渠道有没有报过「这条没发出去」。
   * 约定：任何 World 都可以推一条 `<渠道>.send-failed` 事件（deliver:false 即可），
   * 我们的退避就不把这一轮算作「没人理」。目前还没有插件发它——见 docs 里的约定。
   */
  private sendFailedSince(at: number): string | null {
    let events: EventEnvelope[] = [];
    try {
      events = this.host?.store.range({ limit: SCAN_LIMIT }) ?? [];
    } catch {
      events = [];
    }
    for (const event of events) {
      if (!event.type.endsWith('.send-failed')) continue;
      const when = Date.parse(event.ts);
      if (Number.isFinite(when) && when > at) return String((event.meta as { tool?: unknown } | undefined)?.tool ?? event.type);
    }
    return null;
  }
  /**
   * 结算上一轮唤醒：坐下来数一数，“这次它到底有没有主动开口”。
   * - 人在这期间说过话：算被回应，清零；
   * - 它调用了说话工具、又没人回应：`unanswered += 1`，退避据此变稀；
   * - 它安静地结束、或去查资料/整理文件：什么都不记。
   */
  /**
   * 这一轮之后它有没有开口。有的渠道（OneBot 一类）只在真正发出后才回录一条 `.self`，
   * 流里看不到说话调用，所以除了盯流，还要回头看事件库。
   */
  private spokeSince(at: number): boolean {
    for (const event of this.storeEvents()) {
      const when = Date.parse(event.ts);
      if (!Number.isFinite(when) || when < at) continue;
      if (Array.isArray(event.tags) && event.tags.includes('speak')) return true;
      if (event.type.endsWith('.self') && selfSpeechText(event)) return true;
      if ((event.meta as Record<string, unknown> | undefined)?.self === true && selfSpeechText(event)) return true;
    }
    return false;
  }

  /** 一行说清楚这一轮为什么计/不计入愿意（info 级，不依赖诊断模式）。 */
  private settleSummary(attempt: { at: number; spoke: boolean; replied: boolean; calls: string[] }, answered: boolean): void {
    const spoke = attempt.spoke || this.spokeSince(attempt.at);
    let reason = 'unanswered';
    if (answered) reason = 'answered';
    else if (!spoke) reason = 'silent';
    else if (attempt.replied) reason = 'reply';
    else {
      const limits = this.limits();
      if (limits.verifySpeakReceipts && attempt.calls.length) {
        const receipts = this.receiptStatusFor(attempt.calls);
        if (!receipts.delivered && receipts.failed) reason = 'send-failed';
      }
      if (reason === 'unanswered' && this.sendFailedSince(attempt.at)) reason = 'send-failed';
    }
    this.host?.log.info('作息:这一轮结算', {
      spoke,
      replied: attempt.replied,
      calls: attempt.calls.length,
      answered,
      reason,
      unanswered: this.state.unanswered,
    });
  }

  private settleAttempt(): void {
    const attempt = this.attempt;
    this.attempt = null;
    if (!attempt) return;
    this.diag('结算开始', { spoke: attempt.spoke, replied: attempt.replied, calls: attempt.calls.length, unanswered: this.state.unanswered });
    const answered = this.latestPersonActivity().at > attempt.at;
    // 每轮留一行 info 级的结算：没开诊断模式时也能从控制台日志看出“为什么没计”。
    this.settleSummary(attempt, answered);
    if (answered) {
      this.host?.log.debug('作息:有人回应了，不再计数');
      return;
    }
    if (!attempt.spoke && !this.spokeSince(attempt.at)) {
      this.host?.log.debug('作息:这一轮没有对外搭话，不计入退避', { round: this.rounds });
      return;
    }
    // 它是在回话（那一轮之前/期间有人说过话），不是主动搭话
    if (attempt.replied) {
      this.host?.log.debug('作息:这一轮是在回话，不计入退避', { round: this.rounds });
      return;
    }
    // 回执写着失败（微信 24 小时窗口过期、网络错误等）：不算「没人理」
    if (this.limits().verifySpeakReceipts && attempt.calls.length) {
      const receipts = this.receiptStatusFor(attempt.calls);
      this.host?.log.debug('作息:发送回执', { delivered: receipts.delivered, failed: receipts.failed });
      if (!receipts.delivered && receipts.failed) {
        this.host?.log.info('作息:发送回执全是失败，不计入退避', { receipt: receipts.failed });
        return;
      }
    }
    // 兼容约定：渠道也可以主动推 <前缀>.send-failed 事件
    const failed = this.sendFailedSince(attempt.at);
    if (failed) {
      this.host?.log.info('作息:搭话发送失败，不计入退避', { tool: failed });
      return;
    }
    this.state.unanswered += 1;
    this.diag('结算:未回应', { unanswered: this.state.unanswered, factor: this.willingnessFactor(this.limits()) });
    this.host?.log.info('作息:搭话没人理', {
      unanswered: this.state.unanswered,
      factor: this.willingnessFactor(this.limits()),
      waitedMin: Math.max(1, Math.round((Date.now() - attempt.at) / 60_000)),
    });
    this.persist();
  }

  /**
   * 一轮结束：把这一轮唤醒的「有没有被回应」当场结算。
   * 这样「被无视」会立刻反映到下一次间隔；不再是等到下一次唤醒才结算、晚一格生效。
   */
  onTurnEnded(): void {
    this.settleAttempt();
  }
  /** 上下文刚交接：最近的对话可能只剩摘要，下一次唤醒可以考虑引用原话。 */
  onHandoffEnded(): void {
    this.handoffAt = Date.now();
    this.host?.log.info('作息:上下文已交接，下一次唤醒可复习');
  }

  /** 主循环的阶段变化：只记录，不做耗时的事（这个钩子在主循环调用栈上）。 */
  onRunPhase(phase: RunPhase): void {
    this.phaseState = phase.state;
  }

  /** 自己那条唤醒事件的归宿：记下投递结果，被丢弃时把今日计数退回去。 */
  onEventsSettled(events: readonly EventEnvelope[], outcome: 'delivered' | 'discarded'): void {
    const mine = events.filter((event) => event.type === NUDGE_TYPE);
    if (!mine.length) return;
    if (outcome === 'delivered') {
      this.nudgeRollback = null;
    } else if (!this.rollbackNudge()) {
      // 没有快照（旧路径）时至少退回今日计数；nudgeRollback 存在时整组退回。
      this.state.nudgesToday = Math.max(0, this.state.nudgesToday - 1);
    }
    this.state.lastOutcome = outcome;
    this.state.lastOutcomeAt = new Date().toISOString();
    this.host?.log.info('作息:唤醒结果', { outcome, count: mine.length, nudgesToday: this.state.nudgesToday });
    this.persist();
  }

  private limits(): Limits {
    const s = this.settings;
    return {
      quietMinutes: Math.floor(numberIn(s.quietMinutes, 45, ...SETTINGS_RANGES.quietMinutes)),
      // 0 表示不限；正数即上限，没有额外的数字上限
      maxRounds: Math.max(0, Math.floor(numberIn(s.maxRounds, 0, ...SETTINGS_RANGES.maxRounds))),
      jitter: numberIn(s.jitter, 0.2, ...SETTINGS_RANGES.jitter),
      dailyCap: Math.floor(numberIn(s.dailyCap, 8, ...SETTINGS_RANGES.dailyCap)),
      willingnessEnabled: s.willingnessEnabled === true,
      willingnessMaxMinutes: Math.floor(numberIn(s.willingnessMaxMinutes, 480, ...SETTINGS_RANGES.willingnessMaxMinutes)),
      willingnessHint: s.willingnessHint !== false,
      debug: this.opts.cfg.debug === true,
      skipChance: numberIn(s.skipChance, 0, ...SETTINGS_RANGES.skipChance),
      sleepHint: s.sleepHint !== false,
      bedtimeGraceMinutes: Math.floor(numberIn(s.bedtimeGraceMinutes, DEFAULT_BEDTIME_GRACE_MINUTES, ...SETTINGS_RANGES.bedtimeGraceMinutes)),
      sleepJitterMinutes: Math.floor(numberIn(s.sleepJitterMinutes, 15, ...SETTINGS_RANGES.sleepJitterMinutes)),
      wakeHint: s.wakeHint !== false,
      wakeGapMinutes: Math.floor(numberIn(s.wakeGapMinutes, 30, ...SETTINGS_RANGES.wakeGapMinutes)),
      wakeHintSeconds: Math.floor(numberIn(s.wakeHintSeconds, DEFAULT_WAKE_HINT_SECONDS, ...SETTINGS_RANGES.wakeHintSeconds)),
      verifySpeakReceipts: this.adv('verifySpeakReceipts', false) === true,
      dryRun: this.adv('dryRun', false) === true,
      contextAware: s.contextAware !== false,
      contextQuotes: s.contextQuotes !== false,
      contextStaleMinutes: Math.floor(numberIn(s.contextStaleMinutes, 120, ...SETTINGS_RANGES.contextStaleMinutes)),
      awayDetection: s.awayDetection !== false,
      awayIdleMinutes: Math.floor(numberIn(s.awayIdleMinutes, 30, ...SETTINGS_RANGES.awayIdleMinutes)),
      pauseWhenLocked: s.pauseWhenLocked === true,
      awayHint: s.awayHint !== false,
      awayIdleProbe: s.awayIdleProbe === true,
      dreamEnabled: s.dreamEnabled === true,
      dreamChance: numberIn(s.dreamChance, 0.3, ...SETTINGS_RANGES.dreamChance),
      dreamAfterMinutes: Math.floor(numberIn(s.dreamAfterMinutes, 60, ...SETTINGS_RANGES.dreamAfterMinutes)),
      dreamMaxPerNight: Math.floor(numberIn(s.dreamMaxPerNight, 1, ...SETTINGS_RANGES.dreamMaxPerNight)),
      dreamDiary: typeof s.dreamDiary === 'string' ? s.dreamDiary.trim() : 'partner/dreams.md',
      knownChannelsOnly: this.adv('knownChannelsOnly', false) === true,
      onlyWhenIdle: s.onlyWhenIdle !== false,
      thoughtsEnabled: s.thoughtsEnabled === true,
      thoughtChance: numberIn(s.thoughtChance, 0.5, ...SETTINGS_RANGES.thoughtChance),
      thoughtsWindow: typeof s.thoughtsWindow === 'string' ? s.thoughtsWindow : '',
      thoughtsOffPeak: s.thoughtsOffPeak === true,
      thoughtsHolidays: typeof s.thoughtsHolidays === 'string' ? s.thoughtsHolidays : '',
      recordHint: s.recordHint === true,
    };
  }

  /**
   * 高级项住在宿主配置段（`worlds.rhythm.*`，控制台「配置」页那张「高级设置」卡片）。
   * 读不到就用出厂值——只有这几个键，不再从 settings.json 读，省得两处说法打架。
   */
  private adv<T extends boolean | string>(key: string, fallback: T): T {
    const raw = (this.opts.cfg as unknown as Record<string, unknown>)[key];
    return typeof raw === typeof fallback ? (raw as T) : fallback;
  }

  /** 诊断文件里也要看得到这几个键，值来自宿主配置段。 */
  private advancedSnapshot(): Record<string, unknown> {
    return {
      dryRun: this.adv('dryRun', false),
      verifySpeakReceipts: this.adv('verifySpeakReceipts', false),
      speakTools: this.adv('speakTools', ''),
      speakIgnore: this.adv('speakIgnore', ''),
      speakMatchAnywhere: this.adv('speakMatchAnywhere', false),
      knownChannelsOnly: this.adv('knownChannelsOnly', false),
      activityIgnore: this.adv('activityIgnore', ''),
      debug: this.adv('debug', false),
    };
  }

  /** 配置热改后重新解析时段；只在一处报错，避免每 5 秒刷一条日志。 */
  private refreshWindows(): void {
    const sleepRaw = this.settings.sleepWindow;
    const restRaw = this.settings.restWindows;
    const key = `${sleepRaw}\u0000${restRaw}`;
    if (key === this.windowsKey) return;
    this.windowsKey = key;
    const sleep = parseWindowList(sleepRaw);
    const rest = parseWindowList(restRaw);
    this.sleepWindows = sleep.windows;
    this.restWindows = rest.windows;
    if (sleep.errors.length || rest.errors.length) {
      this.host?.log.warn('作息:时段设置有问题，已忽略这几段', { errors: [...sleep.errors, ...rest.errors] });
    }
  }

  /** 当前是否处在不唤醒的时段。 */
  private currentWindow(nowMs: number): { kind: 'sleep' | 'rest'; window: ClockWindow } | null {
    const minute = minutesOfDay(nowMs, this.timezone);
    // 睡眠时段按「这一刻往前推到的那个起点」算，末端再加上「该醒了」的浮动。
    for (const sleep of this.sleepWindows) {
      const bounds = this.sleepWindowBounds(sleep, nowMs);
      if (nowMs >= bounds.startAt && nowMs < bounds.endAt) return { kind: 'sleep', window: sleep };
    }
    const rest = matchWindow(minute, this.restWindows);
    if (rest) return { kind: 'rest', window: rest };
    return null;
  }

  /**
   * 一夜的真实起止：起点、终点都按「睡眠时段起止浮动」往后挪（只往后）。
   * 浮动不能把这一夜挤没：至少要留 10 分钟，否则就不浮动。
   */
  /** 「HH:MM-HH:MM」，按浮动后的真实起止。 */
  private sleepWindowLabel(window: ClockWindow, nowMs: number): string {
    const bounds = this.sleepWindowBounds(window, nowMs);
    return `${formatClock(minutesOfDay(bounds.startAt, this.timezone))}-${formatClock(minutesOfDay(bounds.endAt, this.timezone))}`;
  }

  private sleepWindowBounds(window: ClockWindow, nowMs: number): { startAt: number; endAt: number; bedtimeAt: number } {
    const rawStart = this.windowStartAt(window, nowMs);
    const span = (((window.end - window.start) + 1440) % 1440) * 60_000;
    const rawEnd = rawStart + span;
    const shift = this.sleepShift(window, nowMs, 'bedtime');
    const bedtimeAt = shift > 0 && rawStart + shift + 10 * 60_000 < rawEnd ? rawStart + shift : rawStart;
    return { startAt: bedtimeAt, endAt: rawEnd + this.sleepShift(window, nowMs, 'wake'), bedtimeAt };
  }

  /** 这一夜的身份：睡眠时段开始那天的本地日期。 */
  private nightKeyOf(window: ClockWindow, nowMs: number): string {
    const minute = minutesOfDay(nowMs, this.timezone);
    return minute >= window.start
      ? localDayKey(this.timezone, nowMs)
      : localDayKey(this.timezone, nowMs - 24 * 3_600_000);
  }

  /**
   * 退避倍数：数的是「主动搭话却没人回」的次数（`state.unanswered`），不是唤醒次数。
   * 它安静地结束一轮、或者去查资料/整理文件，都不算一次失败的搭话。
   */
  /**
   * 搭话意愿：未回应次数每多一次，间隔 ×1.5；封顶是绝对时间
   * （`willingnessMaxMinutes`），所以基数大的用户也不会被拖到一整天。
   */
  private willingnessFactor(limits: Limits): number {
    if (!limits.willingnessEnabled) return 1;
    const count = Math.max(0, Math.floor(this.state.unanswered));
    if (count <= 0) return 1;
    const base = Math.max(1, limits.quietMinutes) * 60_000;
    const cap = Math.max(1, limits.willingnessMaxMinutes) * 60_000;
    return Math.max(1, Math.min(Math.pow(1.5, count), cap / base));
  }

  /** 为下一个间隔掷一次随机倍数（1–1+jitter），第一次唤醒与每次再次唤醒之前各掷一次。 */
  private rollJitter(): void {
    this.jitterFactor = 1 + Math.random() * this.limits().jitter;
  }

  /** 下一次唤醒的时刻；配置关掉时返回 null。 */
  private dueAt(limits: Limits): number | null {
    if (limits.quietMinutes <= 0) return null;
    if (this.rounds === 0) {
      return this.lastActivitySeen + limits.quietMinutes * 60_000 * this.jitterFactor;
    }
    return this.lastNudgeAt + Math.max(1, limits.quietMinutes) * 60_000 * this.willingnessFactor(limits) * this.jitterFactor;
  }

  /** 当前一拍的基础间隔（分钟），概率跳过时按它顺延。 */
  private intervalMinutes(limits: Limits): number {
    return Math.max(1, limits.quietMinutes) * this.willingnessFactor(limits);
  }

  private minutesUntilDue(limits: Limits): number | null {
    const due = this.dueAt(limits);
    if (due === null) return null;
    return Math.max(0, Math.ceil((due - Date.now()) / 60_000));
  }

  private lampInfo(limits: Limits, now: number): LampInfo {
    const windowNow = this.currentWindow(now);
    const capReached = limits.dailyCap > 0 && this.state.nudgesToday >= limits.dailyCap;
    const capped = limits.maxRounds > 0 && this.rounds >= limits.maxRounds;
    return {
      quietMinutes: limits.quietMinutes,
      maxRounds: limits.maxRounds,
      nudgesToday: this.state.nudgesToday,
      nextInMinutes: !windowNow && !capReached && !capped ? this.minutesUntilDue(limits) : null,
      capped,
      dailyCap: limits.dailyCap,
      capReached,
      windowKind: windowNow?.kind ?? null,
      // 小灯也要说浮动后的真实结束时刻。
      windowEndsAt: windowNow
        ? formatClock(minutesOfDay(windowNow.kind === 'sleep'
          ? this.sleepWindowBounds(windowNow.window, now).endAt
          : this.windowStartAt(windowNow.window, now) + (((windowNow.window.end - windowNow.window.start) + 1440) % 1440) * 60_000, this.timezone))
        : null,
      shadow: limits.dryRun,
    };
  }

  /** `activityIgnore` 是否命中：精确匹配，或以 * 结尾的前缀匹配。 */
  private isIgnored(type: string): boolean {
    const raw = this.adv('activityIgnore', '');
    if (raw.trim() === '') return false;
    for (const entry of raw.split(',')) {
      const pattern = entry.trim();
      if (!pattern) continue;
      if (pattern.endsWith('*') ? type.startsWith(pattern.slice(0, -1)) : type === pattern) return true;
    }
    return false;
  }

  /**
   * 一条事件是不是「有人回来了」。
   * 自录事件（`*.self`）是 external，但那是 Coo 自己说的话，会把唤醒本身当成活动，必须排除。
   */
  private isPersonActivity(event: EventEnvelope): boolean {
    if (event.origin !== 'external') return false;
    if (event.type === NUDGE_TYPE) return false;
    if (event.type === HINT_TYPE) return false;
    if (event.type.endsWith(SELF_SUFFIX)) return false;
    // 渠道回执（qq-official.sent / clawbridge.delivered）是它自己发出去的，不是有人在跟它说话
    if (/\.(sent|delivered|failed|attempt)$/.test(event.type)) return false;
    // 约定的「这条没发出去」事件（<渠道>.send-failed）同样不是人回来了。
    if (event.type.endsWith('.send-failed')) return false;
    // 有的渠道把「它自己发出去的那句」也当普通消息回灌（qq-final 的 qq.message + meta.self）。
    // 那是它自己的话，不是有人在跟它说话。
    const meta = (event.meta ?? {}) as Record<string, unknown>;
    if (meta.self === true || meta.role === 'assistant') return false;
    if (this.isIgnored(event.type)) return false;
    return this.limits().knownChannelsOnly ? ACTIVITY_TYPES.has(event.type) : true;
  }

  /** 人侧事件对「搭话意愿」的影响：对话清零、戳摸减半、摆弄不算。 */
  private activityEffect(type: string, meta?: Record<string, unknown>): 'conversation' | 'touch' | 'none' {
    if (type === 'desktop-pet.touch') {
      const touch = meta?.touch;
      const kind = typeof touch === 'object' && touch !== null
        ? (touch as Record<string, unknown>).kind
        : undefined;
      return kind === 'pet' || kind === 'poke' ? 'touch' : 'none';
    }
    if (type === 'desktop-pet.figure') return 'none';
    return 'conversation';
  }

  private applyActivityWillingness(type: string, meta?: Record<string, unknown>): void {
    const effect = this.activityEffect(type, meta);
    this.diag('互动', { type, effect, unanswered: this.state.unanswered });
    if (effect === 'conversation') {
      if (this.state.unanswered !== 0) {
        this.host?.log.info('作息:对话，搭话意愿恢复', { from: this.state.unanswered, type });
        this.state.unanswered = 0;
      }
      return;
    }
    if (effect === 'touch' && this.state.unanswered > 0) {
      const before = this.state.unanswered;
      this.state.unanswered = Math.floor(before / 2);
      this.host?.log.info('作息:戳摸，搭话意愿减半', { from: before, to: this.state.unanswered, type });
    }
  }
  /** 最近一条人侧动作的时刻与类型；上限是已知时刻。 */
  private latestPersonActivity(): { at: number; type: string; senderKey?: string; meta?: Record<string, unknown> } {
    const host = this.host;
    if (!host) return { at: this.lastActivitySeen, type: '' };
    let at = this.lastActivitySeen;
    let type = '';
    let senderKey: string | undefined;
    let meta: Record<string, unknown> | undefined;
    try {
      for (const event of host.store.range({ limit: SCAN_LIMIT, origin: 'external' })) {
        if (!this.isPersonActivity(event)) continue;
        this.noteChannel(event.type);
        const when = Date.parse(event.ts);
        // 与 lastActivitySeen 恰好同一刻的事件也要取类型：通知模型时需要知道是哪个渠道说的话。
        if (Number.isFinite(when) && (when > at || (when === at && !type))) {
          at = when;
          type = event.type;
          senderKey = event.senderKey;
          meta = event.meta;
        }
      }
    } catch {
      // 事件库读不出（还在重建）：这一拍按没有新活动处理
    }
    return { at, type, senderKey, meta };
  }

  private tick(): void {
    const host = this.host;
    if (!host) return;
    this.refreshSettings();
    const now = Date.now();
    this.rollDay(now);

    const limits = this.limits();
    if (limits.debug && now - this.lastDiagAt >= 60_000) {
      this.lastDiagAt = now;
      this.writeDiagnostics();
    }
    if (limits.quietMinutes <= 0) return;

    this.refreshWindows();

    // 睡眠/休息时段：不主动唤醒；睡眠时段里还要数「被吵醒」。
    const windowNow = this.currentWindow(now);
    if (windowNow) {
      if (this.lastWindow !== windowNow.kind) {
        // 睡眠时段直接接上一段休息（如睡眠 22:00-08:00、休息 07:30-09:00）：
        // 先把这一夜收尾（该醒了该发就发、状态清空），再进休息，否则醒提示丢、状态停在「睡觉中」。
        if (this.lastWindow === 'sleep') this.leaveWindow(now, limits);
        this.enterWindow(windowNow, now);
      }
      if (windowNow.kind === 'sleep') {
        this.maybeSendBedtime(windowNow.window, now);
        // 先看有没有人说话、再判是否到点：刚进窗口那一刻有人回晚安，也得先被记下来。
        const latest = this.latestPersonActivity();
        if (latest.at > this.lastActivitySeen) {
          if (this.state.sleep.asleepAt) {
            // 睡着了以后的动静才算「被吵醒」（countWakes 自己前移安静计时）。
            this.countWakes(now, limits);
          } else {
            // 宽限期里有人说话：不算吵醒，但既然有人来，搭话意愿照常归零。
            this.lastActivitySeen = latest.at;
            this.state.unanswered = 0;
            this.attempt = null;
            if (this.handoffAt > 0 && latest.at > this.handoffAt) this.handoffAt = 0;
            host.log.info('作息:宽限期内有人说话，不算吵醒', { by: latest.type });
          }
        }
        if (!this.state.sleep.asleepAt) {
          // 刚睡着的这一刻也已经到点（宽限期一结束）：先记下入睡，再接着判要不要做梦。
          const before = this.state.sleep.asleepAt;
          this.maybeFallAsleep(windowNow.window, now);
          if (!before) return;
        }
        this.maybeDream(now, limits);
      }
      return;
    }
    if (this.lastWindow) this.leaveWindow(now, limits);

    const latest = this.latestPersonActivity();
    if (latest.at > this.lastActivitySeen) {
      const hadRounds = this.rounds > 0;
      this.lastActivitySeen = latest.at;
      this.rounds = 0;
      this.applyActivityWillingness(latest.type, latest.meta);
      this.attempt = null;
      if (this.handoffAt > 0 && latest.at > this.handoffAt) this.handoffAt = 0;
      this.suppressedUntil = 0;
      this.rollJitter();
      host.log.debug('作息:有人回来了，安静计时重新开始', {
        type: latest.type,
        idleMinutes: Math.round((now - latest.at) / 60_000),
      });
      if (hadRounds) this.persist();
    }

    // 它正在跑模型或工具：等这一轮结束再看，别把唤醒塞进人家手上的活里。
    if (limits.onlyWhenIdle && this.phaseState !== 'idle') return;

    // 每日上限：今天叫够了就不再叫，明天 rollDay 会清零。
    if (limits.dailyCap > 0 && this.state.nudgesToday >= limits.dailyCap) return;

    // maxRounds 为 0 表示不限：一段安静里可以一直唤醒，直到有人说话
    if (limits.maxRounds > 0 && this.rounds >= limits.maxRounds) return;

    if (this.suppressedUntil > now) return;

    const due = this.dueAt(limits);
    if (due === null || now < due) return;

    if (limits.skipChance > 0 && Math.random() < limits.skipChance) {
      this.suppressedUntil = now + this.intervalMinutes(limits) * 60_000;
      host.log.debug('作息:这一次按概率跳过了', { skipChance: limits.skipChance, rounds: this.rounds });
      return;
    }
    if (limits.awayDetection) {
      this.nudgeAfterProbe(now, latest);
      return;
    }
    if (limits.dryRun) {
      this.shadowNudge(now, latest);
      this.suppressedUntil = now + this.intervalMinutes(limits) * 60_000;
      return;
    }
    this.nudge(now, latest);
  }

  // ── 睡眠时段 ────────────────────────────────────────────────────────────

  /** 进入某个时段；进入睡眠时段时开一夜的会话并发「该准备睡觉了」。 */
  private enterWindow(windowNow: { kind: 'sleep' | 'rest'; window: ClockWindow }, now: number): void {
    const host = this.host;
    this.lastWindow = windowNow.kind;
    this.attempt = null;
    if (windowNow.kind !== 'sleep') {
      host?.log.info('作息:进入休息时段', { until: formatClock(windowNow.window.end) });
      return;
    }
    const key = this.nightKeyOf(windowNow.window, now);
    if (this.bedtimeAt <= 0) this.bedtimeAt = this.sleepWindowBounds(windowNow.window, now).bedtimeAt;
    const limits = this.limits();
    const grace = this.graceMinutes(windowNow.window, limits);
    if (this.state.sleep.nightKey !== key) {
      this.state.sleep = {
        nightKey: key,
        sleepHintSent: false,
        asleepAt: null,
        wakeHintSent: false,
        wokeCount: 0,
        lastWokeAt: null,
        lastWokeBy: null,
        lastCountedAt: null,
        dreamPlan: null,
        dreams: [],
      };
      // 宽限期为 0（或窗口太短）就不分两段：直接说「睡着了」并当场开始这一夜。
      this.bedtimeAt = this.sleepWindowBounds(windowNow.window, now).bedtimeAt;
      this.graceDeadline = this.graceDeadlineFor(windowNow.window, now, grace);
      this.persist();
      // 提示不在这里发：有浮动时这一刻还没到「该准备睡觉了」，交给 maybeSendBedtime。
    }
    host?.log.info('作息:进入睡眠时段', {
      night: key,
      until: formatClock(windowNow.window.end),
      hint: limits.sleepHint ? 'sent' : 'off',
      graceMinutes: grace,
    });
  }

  /**
   * 这一夜的宽限期（分钟）。
   * 窗口太短（睡不满宽限期加 10 分钟）就不分两段：刚说完「睡着了」就醒，比不说更别扭。
   */
  /**
   * 一夜的浮动偏移（毫秒）：只往后，不提前；同一夜同一个值，重启之后也不变。
   * 由「这一夜的键 + 用途」派生，不用存盘，也不占用 Math.random。
   */
  private sleepShift(window: ClockWindow, nowMs: number, salt: 'bedtime' | 'wake'): number {
    const span = Math.max(0, Math.floor(this.limits().sleepJitterMinutes)) * 60_000;
    if (span <= 0) return 0;
    const key = `${this.nightKeyOf(window, nowMs)}:${salt}`;
    let hash = 2166136261;
    for (let i = 0; i < key.length; i += 1) {
      hash ^= key.charCodeAt(i);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    return Math.round(((hash % 10_000) / 10_000) * span);
  }

  /** 到点才发「该准备睡觉了」；浮动把这一刻往后推，正式入睡跟着顺延。 */
  private maybeSendBedtime(window: ClockWindow, now: number): void {
    if (this.state.sleep.sleepHintSent) return;
    if (this.bedtimeAt > 0 && now < this.bedtimeAt) return;
    const limits = this.limits();
    const grace = this.graceMinutes(window, limits);
    // 宽限期为 0 时只有一条「睡着了」，那条由 fallAsleep 发，这里只记一下别重复。
    if (grace > 0 && limits.sleepHint) this.sendHintAfterProbe('bedtime', now);
    this.state.sleep.sleepHintSent = true;
    this.persist();
  }

  private graceMinutes(window: ClockWindow, limits: Limits): number {
    const grace = Math.max(0, Math.floor(limits.bedtimeGraceMinutes));
    if (grace <= 0) return 0;
    const duration = ((window.end - window.start) + 1440) % 1440;
    return duration >= grace + 10 ? grace : 0;
  }

  /** 这一夜窗口开始的时刻（epoch ms），按部署时区算。 */
  private windowStartAt(window: ClockWindow, nowMs: number): number {
    const minute = minutesOfDay(nowMs, this.timezone);
    // 只往回拨「窗口开始到此刻」的分钟数，不碰「现在几点」——跨时区也不会算歪。
    const elapsed = ((minute - window.start) + 1440) % 1440;
    return nowMs - elapsed * 60_000;
  }

  /** 今夜宽限期的截止时刻；没有分两段则为 0。窗口中间重启也按窗口起点算，不推迟入睡。 */
  private graceDeadlineFor(window: ClockWindow, now: number, grace: number): number {
    const base = this.bedtimeAt > 0 ? this.bedtimeAt : this.windowStartAt(window, now);
    return base + grace * 60_000;
  }

  /**
   * 宽限期到点没有：到点就正式入睡。
   * 截止时刻按「进入窗口那一刻 + 宽限期」算（`graceDeadline`），重启不会把它往后推。
   */
  private maybeFallAsleep(window: ClockWindow, now: number): void {
    if (this.graceDeadline <= 0) {
      const grace = this.graceMinutes(window, this.limits());
      this.graceDeadline = this.graceDeadlineFor(window, now, grace);
    }
    if (this.graceDeadline > 0 && now >= this.graceDeadline) this.fallAsleep(window, now, now);
  }

  /** 正式入睡：发「睡着了」，从这一刻起才做梦、才数被吵醒。 */
  private fallAsleep(window: ClockWindow, asleepAt: number, now: number): void {
    const host = this.host;
    const limits = this.limits();
    this.state.sleep.asleepAt = new Date(asleepAt).toISOString();
    // 宽限期里已经回应过的人，不该在刚睡着那一刻又算一次「被吵醒」。
    this.state.sleep.lastCountedAt = this.state.sleep.lastCountedAt ?? new Date(asleepAt).toISOString();
    this.planDream(window, now, limits);
    host?.log.info('作息:正式入睡', {
      night: this.state.sleep.nightKey,
      asleepAt: new Date(asleepAt).toISOString(),
      graceMinutes: this.graceMinutes(window, limits),
    });
    this.persist();
    // 正式入睡不带在场事实：二十分钟前的预告已经说过一次了，这里只需要「躺下」这一件事。
    if (limits.sleepHint) this.sendHint('sleep', now);
  }

  /** 离开时段；离开睡眠时段时发「该醒了」并收尾这一夜。 */
  private leaveWindow(now: number, limits: Limits): void {
    const host = this.host;
    const was = this.lastWindow;
    this.lastWindow = null;
    this.bedtimeAt = 0;
    if (was === 'rest') {
      host?.log.info('作息:休息时段结束，安静计时重新开始', { quietMinutes: limits.quietMinutes });
    } else {
      // 只在真的说过「睡着了」之后，早上才说「该醒了」；只是预告过就不提，免得一觉没睡成还报喜。
      if (limits.sleepHint && this.state.sleep.asleepAt && !this.state.sleep.wakeHintSent) {
        const extra: string[] = [];
        const dreams = this.state.sleep.dreams;
        const language = this.opts.language();
        const diary = this.limits().dreamDiary;
        for (const dream of dreams.slice(-3)) {
          extra.push(language === 'zh'
            ? `你昨晚做了一个【${dream.type}】的梦${diary ? `，记在 ${diary} 里` : ''}。`
            : `You dreamed a ${dream.type} dream last night${diary ? `, recorded in ${diary}` : ''}.`);
        }
        if (extra.length) {
          extra.push(language === 'zh' ? '要不要说出来，由你决定。' : 'Whether to say anything about it is up to you.');
        }
        this.sendHintAfterProbe('wake', now, {}, extra);
        this.state.sleep.wakeHintSent = true;
      }
      host?.log.info('作息:睡眠时段结束', {
        wokeCount: this.state.sleep.wokeCount,
        hints: { sleep: this.state.sleep.sleepHintSent, wake: this.state.sleep.wakeHintSent },
      });
      // 睡一觉：未回应次数减半（最少 1），别带着一整夜的递减进第二天。
      // 只算睡眠时段；休息时段只是不唤醒，不能算「睡了一觉」。
      if (this.state.unanswered > 0) {
        const before = this.state.unanswered;
        this.state.unanswered = Math.max(1, Math.floor(before / 2));
        host?.log.info('作息:睡醒，搭话意愿回落一半', { from: before, to: this.state.unanswered });
      }
      this.state.sleep = {
        nightKey: null,
        sleepHintSent: false,
        asleepAt: null,
        wakeHintSent: false,
        wokeCount: 0,
        lastWokeAt: null,
        lastWokeBy: null,
        lastCountedAt: null,
        dreamPlan: null,
        dreams: [],
      };
      this.persist();
    }
    // 无论 sleep 还是 rest：安静与轮次都从头开始，避免时段结束整点立刻跳出来。
    this.lastActivitySeen = now;
    this.rounds = 0;
    this.attempt = null;
    this.lastNudgeAt = 0;
    this.suppressedUntil = 0;
    this.rollJitter();
  }

  /**
   * 入夜时掷三颗骰子：做不做、几点做、做什么类型，一次定完并存进状态。
   * 不采用「每隔几分钟掷一次」——那会让累计概率迅速逼近 1。
   */
  private planDream(window: ClockWindow, now: number, limits: Limits): void {
    if (!limits.dreamEnabled) return;
    const duration = ((window.end - window.start) + 1440) % 1440;
    if (duration <= limits.dreamAfterMinutes + 60) {
      // 静默跳过会让排障的人以为「做梦坏了」；记一笔说清楚。
      this.host?.log.info('作息:窗口太短，今夜不做梦', {
        windowMinutes: duration,
        dreamAfterMinutes: limits.dreamAfterMinutes,
      });
      return;
    }
    const random = this.opts.random ?? Math.random;
    const chance = limits.dreamChance;
    const roll = random();
    if (roll >= chance) {
      this.host?.log.info('作息:今夜不做梦', { roll: Number(roll.toFixed(3)), chance });
      return;
    }
    const bounds = this.sleepWindowBounds(window, now);
    const earliest = bounds.startAt + limits.dreamAfterMinutes * 60_000;
    const latest = bounds.endAt - 60 * 60_000;
    if (latest <= Math.max(earliest, now)) {
      // 晚入睡/重启到中段时，可能已经没有「入睡后 dreamAfterMinutes + 尾部留 60 分钟」的空间了。
      // 这时不排跨到明天的假计划，直接记一笔说清楚。
      this.host?.log.info('作息:今夜没有可做梦的时段', {
        earliest: new Date(earliest).toISOString(),
        latest: new Date(latest).toISOString(),
      });
      return;
    }
    let at = this.randomDreamAt(earliest, latest, random);
    // 初选目标已经过去（晚入睡/重启到中段）：改在剩余时段里重选，不把计划回绕到 24 小时后。
    if (at <= now) at = this.randomDreamAt(now + 60_000, latest, random);
    const type = this.dreamTypeFor(random);
    this.state.sleep.dreamPlan = { at, type };
    this.host?.log.info('作息:安排了一场梦', {
      at: new Date(this.state.sleep.dreamPlan.at).toISOString(),
      type,
      roll: Number(roll.toFixed(3)),
      chance,
    });
  }

  private dreamTypeFor(random: () => number): string {
    const custom = parseDreamTypes(this.settings.dreamTypes).types;
    const types = custom.length > 0 ? custom : this.readMessages()[this.opts.language()].dreamTypes;
    const rawType = types[Math.min(types.length - 1, Math.floor(random() * types.length))] ?? '梦';
    return fillTemplate(rawType, { user: this.personLabel() });
  }

  /** 在 [earliest, latest) 里随机挑一个整分钟时刻；没有空间时放到 earliest。 */
  private randomDreamAt(earliest: number, latest: number, random: () => number): number {
    const spanMinutes = Math.floor((latest - earliest) / 60_000);
    if (spanMinutes <= 0) return earliest;
    return earliest + Math.floor(random() * spanMinutes) * 60_000;
  }

  /**
   * 到点做梦：只投一条提示，不计数、不进退避。
   * 不再因为「睡眠中有互动」直接取消，而是看梦到点之前是否安静了 `dreamAfterMinutes`；
   * 不够就顺延到安静满足的时刻（窗口放不下才跳过）。
   */
  private maybeDream(now: number, limits: Limits): void {
    const plan = this.state.sleep.dreamPlan;
    if (!plan || now < plan.at) return;
    if (this.state.sleep.dreams.length >= limits.dreamMaxPerNight) {
      this.state.sleep.dreamPlan = null;
      this.persist();
      return;
    }
    if (limits.onlyWhenIdle && this.phaseState !== 'idle') return;

    const windowNow = this.currentWindow(now);
    const quietMinutes = Math.max(0, (now - this.lastActivitySeen) / 60_000);
    if (quietMinutes < limits.dreamAfterMinutes) {
      const needDelay = Math.ceil((this.lastActivitySeen + limits.dreamAfterMinutes * 60_000 - now) / 60_000);
      // 用带「醒来浮动」的真实 endAt 算剩余，不能用配置里那个整点。
      const maxDelay = windowNow && windowNow.kind === 'sleep'
        ? Math.floor((this.sleepWindowBounds(windowNow.window, now).endAt - now) / 60_000) - 60
        : -1;
      if (windowNow && needDelay > 0 && needDelay <= maxDelay) {
        const at = this.lastActivitySeen + limits.dreamAfterMinutes * 60_000;
        this.state.sleep.dreamPlan = { at, type: plan.type };
        this.host?.log.info('作息:梦顺延到安静满足', {
          quietMinutes: Math.floor(quietMinutes),
          at: new Date(at).toISOString(),
        });
        this.persist();
      } else {
        this.state.sleep.dreamPlan = null;
        this.host?.log.info('作息:今夜梦跳过（安静不够且窗口放不下）', { quietMinutes: Math.floor(quietMinutes) });
        this.persist();
      }
      return;
    }

    this.state.sleep.dreamPlan = null;
    this.state.sleep.dreams.push({ at: now, type: plan.type, text: '' });
    // 跨夜留一份，状态页的「上次梦境」用它（`sleep.dreams` 只活到下一次入夜）。
    this.state.lastDream = { at: now, type: plan.type };
    // 一夜允许多次梦时，梦完再排下一场；最早也要再安静 dreamAfterMinutes，窗口尾部留 60 分钟。
    if (limits.dreamEnabled && this.state.sleep.dreams.length < limits.dreamMaxPerNight
      && windowNow && windowNow.kind === 'sleep') {
      const bounds = this.sleepWindowBounds(windowNow.window, now);
      const latest = bounds.endAt - 60 * 60_000;
      const earliest = now + limits.dreamAfterMinutes * 60_000;
      if (latest > earliest) {
        const random = this.opts.random ?? Math.random;
        const at = this.randomDreamAt(earliest, latest, random);
        const type = this.dreamTypeFor(random);
        this.state.sleep.dreamPlan = { at, type };
        this.host?.log.info('作息:又安排了一场梦', {
          at: new Date(at).toISOString(),
          type,
          count: this.state.sleep.dreams.length + 1,
        });
      }
    }
    // 先落盘再投提示：宿主收到提示就可能立刻结束这一轮，晚一步写就丢了这条记录。
    this.persist();
    // 梦境类型词可能来自用户自定义，诊断包只记「做了一场梦」。
    this.diag('做梦', {});
    this.sendHint('dream', now, { type: plan.type, diary: limits.dreamDiary, date: this.fullStamp(now) });
    this.host?.log.info('作息:做梦', { type: plan.type, phase: this.phaseState, quietMinutes: Math.floor(quietMinutes) });
  }

  /**
   * 睡眠时段内数「被吵醒」：同一场打扰按 `wakeGapMinutes` 合并；
   * 每计一次就落一条归档事件，并按需投一条 piggyback 的起床气提示。
   */
  private countWakes(now: number, limits: Limits): void {
    const host = this.host;
    if (!host) return;
    const latest = this.latestPersonActivity();
    if (latest.at === 0 || !latest.type) return;
    // 上一条人侧事件的时刻（更新前）；用来判断「两次说话之间是不是真的安静了」。
    const previous = this.lastActivitySeen;
    const fresh = latest.at > previous;
    if (fresh) this.lastActivitySeen = latest.at;

    // 有人来找它：无论这一下是否计一次「被吵醒」，退避都从头开始。
    this.state.unanswered = 0;
    this.attempt = null;
    if (this.handoffAt > 0 && latest.at > this.handoffAt) this.handoffAt = 0;

    const gapMs = limits.wakeGapMinutes * 60_000;
    const countedAt = this.state.sleep.lastCountedAt ? Date.parse(this.state.sleep.lastCountedAt) : 0;
    // 第一场打扰一定算；之后只有「上一次说话已经是 gap 分钟以前」才算新的一次。
    // 用 previous 而不是 countedAt：连续聊天时上一条就在几分钟前，不会凑满 30 分钟又记一次。
    // 没有新动静时（同一场打扰的后续几拍）也不重复计入。
    if (!fresh) return;
    // 今夜的第一次被吵醒不看间隔：睡着了有人说话就是被吵醒，不管睡前安静了多久。
    // 之后才按「距上一句话静默够不够」合并同一场打扰。
    if (this.state.sleep.wokeCount > 0 && countedAt > 0 && latest.at - previous < gapMs) return;

    this.state.sleep.wokeCount += 1;
    this.state.sleep.lastWokeAt = new Date(latest.at).toISOString();
    this.state.sleep.lastWokeBy = latest.type;
    this.state.sleep.lastCountedAt = new Date(latest.at).toISOString();
    host.log.info('作息:被吵醒', {
      by: latest.type,
      byLabel: this.channelLabel(latest.type),
      wokeCount: this.state.sleep.wokeCount,
      sinceLastWokeMin: countedAt > 0 ? Math.round((latest.at - countedAt) / 60_000) : null,
    });
    // 归档事件：只入库、不投递，供同进程的其他插件按时间轴读取。
    void host.pushEvent({
      type: WOKE_TYPE,
      ts: new Date(latest.at).toISOString(),
      source: RHYTHM_ID,
      origin: 'internal',
      senderKey: WOKE_TYPE,
      text: `睡眠时段内被 ${latest.type} 吵醒（今夜第 ${this.state.sleep.wokeCount} 次）`,
      meta: { count: this.state.sleep.wokeCount, by: latest.type },
    }, { deliver: false }).catch((error: unknown) => {
      host.log.warn('作息:被吵醒记录没写进去', { error });
    });
    if (limits.wakeHint) {
      this.sendHint('woken', now, { by: this.channelLabel(latest.type), count: this.state.sleep.wokeCount });
    }
    this.persist();
  }

  // ── 提示 ────────────────────────────────────────────────────────────────

  /** 念头清单（每次现读，允许热改；缺文件时建空表）。 */
  private readThoughts(): { items: string[]; problems: string[] } {
    const loaded = loadThoughts(thoughtsPath(this.opts.dataDir));
    if (loaded.problems.length && !this.thoughtsWarned) {
      this.thoughtsWarned = true;
      this.host?.log.warn('作息:念头清单有问题，先按空的用', { problems: loaded.problems });
    }
    return loaded;
  }

  /** 念头在这个时刻生不生效：按 DeepSeek 谷时，或自定义时段（留空 = 全天）。 */
  private thoughtWindowAllows(now: number, limits: Limits): boolean {
    if (limits.thoughtsOffPeak) {
      const holidays = parseHolidays(limits.thoughtsHolidays).days;
      return isDeepSeekOffPeak(now, holidays);
    }
    if (!limits.thoughtsWindow.trim()) return true;
    const parsed = parseWindowList(limits.thoughtsWindow);
    if (parsed.errors.length || parsed.windows.length === 0) return false;
    return matchWindow(minutesOfDay(now, this.timezone), parsed.windows) !== null;
  }

  /**
   * 掷一次念头。`commit` = 真实唤醒（写 state）；影子模式传 false，只看会抽到什么、不消耗。
   * 只有 picked / skipped 算掷过；disabled / empty / out-of-window 不掷骰。
   */
  private pickThought(now: number, commit: boolean): {
    text: string | null;
    outcome: 'disabled' | 'empty' | 'out-of-window' | 'skipped' | 'picked';
    chance: number;
  } {
    const limits = this.limits();
    if (!limits.thoughtsEnabled) return { text: null, outcome: 'disabled', chance: limits.thoughtChance };
    const { items } = this.readThoughts();
    if (items.length === 0) return { text: null, outcome: 'empty', chance: limits.thoughtChance };
    if (!this.thoughtWindowAllows(now, limits)) return { text: null, outcome: 'out-of-window', chance: limits.thoughtChance };
    const random = this.opts.random ?? Math.random;
    let picked: string | null = null;
    if (limits.thoughtChance > 0) {
      const roll = random();
      if (roll < limits.thoughtChance) {
        const last = this.state.lastThought;
        let candidates = items.filter((line) => line !== last);
        if (candidates.length === 0) candidates = items;
        const index = Math.min(candidates.length - 1, Math.max(0, Math.floor(random() * candidates.length)));
        picked = candidates[index] ?? null;
      }
    }
    const outcome = picked ? 'picked' : 'skipped';
    if (commit) {
      this.state.lastThoughtOutcome = outcome;
      this.state.lastThoughtAt = new Date(now).toISOString();
      if (picked) this.state.lastThought = picked;
    }
    return { text: picked, outcome, chance: limits.thoughtChance };
  }

  /** 读一次文案文件（允许热改；坏了就退回默认并只报一次）。 */
  private readMessages(): ReturnType<typeof loadMessages>['messages'] {
    const { messages, problems } = loadMessages(messagesPath(this.opts.dataDir));
    if (problems.length && !this.messagesWarned) {
      this.messagesWarned = true;
      this.host?.log.warn('作息:提示文案文件有问题，先用内置默认', { problems });
    }
    return messages;
  }

  private warnMessageProblems(): void {
    const { problems } = loadMessages(messagesPath(this.opts.dataDir));
    this.messageProblems = problems;
    if (problems.length) {
      this.messagesWarned = true;
      this.host?.log.warn('作息:提示文案文件有问题，先用内置默认', { problems });
    }
  }

  /** 读设置（`migrate` 时顺带把旧 `worlds.rhythm` 的值搬过来）。 */
  private reloadSettings(migrate: boolean): void {
    const file = settingsPath(this.opts.dataDir);
    const loaded = loadSettings(file, migrate ? this.legacySection() : null);
    if (loaded.unreadable && !migrate) {
      // 瞬时读失败（被杀软/锁占用）不能把内存里的用户设置整个换成默认值；
      // 也不更新 stamp，下一拍还会再试。
      this.host?.log.warn('作息:设置文件暂时读不出来，先沿用内存里的设置', { problems: loaded.problems });
      return;
    }
    this.settings = loaded.settings;
    this.settingsProblems = loaded.problems;
    this.settingsMigrated = loaded.migrated;
    this.settingsStamp = this.settingsFileStamp(file);
    if (loaded.problems.length) {
      this.host?.log.warn('作息:设置文件有问题，这几项先用默认值', { problems: loaded.problems });
    }
    if (loaded.migrated.length) {
      this.host?.log.info('作息:已把旧配置里的值搬进设置文件', { keys: loaded.migrated });
    }
    if (loaded.created) this.host?.log.info('作息:已生成设置文件', { file });
    this.parkRoundLimit();
  }

  /**
   * 「最多唤醒几次」与搭话意愿互斥：意愿开着时它按 0（不限）生效。
   * 面板上那一项灰掉了，但 1.1.x 写下的文件里可能还是 3；这里把它搬进
   * `maxRoundsBackup` 并把文件改成 0，免得“界面说不限、逻辑却停在第三次”。
   */
  private parkRoundLimit(): void {
    if (!this.settings.willingnessEnabled || this.settings.maxRounds <= 0) return;
    const values: Record<string, unknown> = { ...this.settings };
    values.maxRoundsBackup = this.settings.maxRounds;
    values.maxRounds = 0;
    const saved = saveSettings(settingsPath(this.opts.dataDir), values);
    if (saved.problems.length) return;
    this.settings = saved.settings;
    this.settingsStamp = this.settingsFileStamp(settingsPath(this.opts.dataDir));
    this.host?.log.info('作息:搭话意愿开着，次数上限收进备份键', {
      maxRounds: this.settings.maxRoundsBackup,
    });
  }

  /** 设置改动下一拍生效：只比时间戳，不每次读盘。 */
  private refreshSettings(): void {
    const file = settingsPath(this.opts.dataDir);
    const stamp = this.settingsFileStamp(file);
    if (!stamp) {
      // 文件被删了：重新生成一份默认值（原来根本没有文件时不动）。
      if (this.settingsStamp !== '') this.reloadSettings(false);
      return;
    }
    if (stamp !== this.settingsStamp) this.reloadSettings(false);
  }

  private settingsFileStamp(file: string): string {
    try {
      const stat = statSync(file);
      return `${stat.mtimeMs}:${stat.size}`;
    } catch {
      return '';
    }
  }

  /** 旧配置里的 `worlds.rhythm` 那一段（只在迁移时读）。 */
  private legacySection(): Record<string, unknown> | null {
    try {
      const raw = readFileSync(join(this.opts.botDir, 'config.json'), 'utf8').replace(/^\uFEFF/, '');
      const worlds = (JSON.parse(raw) as { worlds?: Record<string, unknown> }).worlds;
      const section = worlds?.[RHYTHM_ID];
      return typeof section === 'object' && section !== null ? (section as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  /**
   * 读渠道表：谁能把原话带进正文、别名怎么叫。
   * 文件坏了就退回「只有对话窗口可信」，宁严不松。
   */
  private loadChannelTable(): void {
    const file = channelsPath(this.opts.dataDir);
    try {
      const { table, problems } = loadChannels(file);
      this.channelsTable = table;
      this.channelProblems = problems;
      if (problems.length) {
        this.host?.log.warn('作息:渠道表有问题，这几行先按不可信处理', { problems });
      }
    } catch (error) {
      this.channelsTable = { version: 1, _note: '', channels: [] };
      this.channelProblems = [`渠道表读不出来：${String(error)}`];
      this.host?.log.warn('作息:渠道表读不出来，只引用对话窗口里的原话', { error: String(error) });
    }
  }

  /**
   * 提示词里怎么称呼对方：固定用「ta」/「the person」。
   *
   * 1.2.0 起不读任何称呼配置：接上 QQ、微信以后，跟 Coo 说话的人各不相同，
   * 插件也不该假设身边有一个身份固定的主人（跨 World 读配置在认证时也过不了）。
   */
  private personLabel(): string {
    return this.opts.language() === 'zh' ? 'ta' : 'the person';
  }

  /**
   * 睡眠/醒来提示里要不要加一句「人现在在不在电脑前」。
   * 不替 Coo 决定用哪个渠道，只告诉它此刻的事实。
   */
  private awayLine(presence: Presence | null): string[] {
    if (!presence) return [];
    const limits = this.limits();
    if (!limits.awayHint) return [];
    const user = this.personLabel();
    if (presence.locked === true) {
      return [awaySentence(this.opts.language(), { kind: 'locked' }, user)];
    }
    if (presence.idleSeconds !== null && presence.idleSeconds >= limits.awayIdleMinutes * 60) {
      return [awaySentence(this.opts.language(), { kind: 'idle', idleMinutes: Math.round(presence.idleSeconds / 60) }, user)];
    }
    return [];
  }

  /**
   * 先探测主人此刻在不在，再发提示词。
   * 上床预告与醒来这两条要带上这句事实：Coo 想开口时才知道该不该用气泡。
   * 正式入睡那条不带（二十分钟前的预告已经说过一次了）。探测失败就照常发，只是不带在场事实。
   */
  private sendHintAfterProbe(
    kind: HintKind,
    now: number,
    vars: { by?: string; count?: number; type?: string; diary?: string; user?: string; date?: string } = {},
    extraLines: readonly string[] = [],
  ): void {
    if (!this.host) return;
    if (!this.limits().awayDetection) {
      this.sendHint(kind, now, vars, extraLines);
      return;
    }
    void this.currentPresence()
      .catch(() => UNKNOWN_PRESENCE())
      .then((presence) => {
        this.sendHint(kind, now, vars, [...this.awayLine(presence), ...extraLines]);
      });
  }

  private sendHint(
    kind: HintKind,
    now: number,
    vars: { by?: string; count?: number; type?: string; diary?: string; user?: string; date?: string } = {},
    extraLines: readonly string[] = [],
  ): void {
    const host = this.host;
    if (!host) return;
    const limits = this.limits();
    const rawTemplate = this.readMessages()[this.opts.language()][kind];
    // 梦的小本本留空：把写日记那段去掉，而不是留一个空路径让桌宠「追加写入」。
    const template = kind === 'dream' && !vars.diary ? dropDiarySection(rawTemplate) : rawTemplate;
    const base = fillTemplate(template, {
      at: this.stamp(now),
      by: vars.by ?? '',
      count: vars.count === undefined ? '' : String(vars.count),
      type: vars.type ?? '',
      diary: vars.diary ?? '',
      user: vars.user ?? this.personLabel(),
      date: vars.date ?? '',
    });
    // 附加事实放在开头之后、行为选项之前：别让「结束这一轮」把梦挤到后面去
    const text = extraLines.length
      ? (() => {
        const lines = base.split('\n');
        return [lines[0], ...extraLines, ...lines.slice(1)].join('\n');
      })()
      : base;
    const staleAfterMs = limits.wakeHintSeconds * 1000;
    this.diag('提示', { kind });
    host.log.info('作息:睡眠提示', { kind, phase: this.phaseState });
    host.pushDeferred({
      type: HINT_TYPE,
      origin: 'internal',
      senderKey: HINT_TYPE,
      meta: { kind },
      render: () => {
        if (kind === 'woken' && Date.now() - now > staleAfterMs) return null;
        return text;
      },
    }, { trigger: kind === 'woken' ? 'piggyback' : 'flush' });
  }

  // ── 唤醒 ────────────────────────────────────────────────────────────────

  /** 跨天清零「今日唤醒」；不重置本轮轮次（一段安静可以跨午夜）。 */
  private rollDay(now: number): void {
    const key = localDayKey(this.timezone, now);
    if (key === this.state.dayKey) return;
    this.state.dayKey = key;
    this.state.nudgesToday = 0;
    this.host?.log.info('作息:新的一天，今日唤醒计数清零', { day: key });
    this.persist();
  }

  /** 给状态文件用的一句话：locked / idle / active / unknown。 */
  private presenceState(presence: Presence): 'locked' | 'idle' | 'active' | 'unknown' {
    if (presence.locked === true) return 'locked';
    if (presence.locked === null && presence.idleSeconds === null) return 'unknown';
    if (presence.idleSeconds !== null && presence.idleSeconds >= this.limits().awayIdleMinutes * 60) return 'idle';
    return 'active';
  }

  /** 取一次主人状态：60 秒缓存，失败按 unknown；不在 Windows 上直接 unknown。 */
  /** 场景感知只有 Windows 的探测实现；别的系统上不要试，也不要假装能用。 */
  private presenceSupported(): boolean {
    if (this.opts.presenceSupported) return this.opts.presenceSupported();
    if (this.opts.detectPresence) return true;
    return typeof process !== 'undefined' && process.platform === 'win32';
  }

  private async currentPresence(fresh = false): Promise<Presence> {
    const cached = this.presenceCache;
    if (!fresh && cached && Date.now() - cached.at < 60_000) return cached.presence;
    if (!this.presencePending) {
      if (!this.presenceSupported()) {
        // 这台机器没有探测实现：不开子进程，也不留下「探测失败」的假记录。
        // 返回 unknown 而不是 undefined——调用方要读 presence.locked。
        this.presenceCache = null;
        return UNKNOWN_PRESENCE();
      }
      const detect = this.opts.detectPresence ?? detectPresence;
      const full = this.limits().awayIdleProbe;
      this.presencePending = Promise.resolve()
        .then(() => detect({ timeoutMs: 2000, full }))
        .catch(() => UNKNOWN_PRESENCE())
        .then((presence) => {
          this.presenceCache = { at: Date.now(), presence };
          this.diag('探测', { locked: presence.locked, idleSeconds: presence.idleSeconds });
          this.presencePending = null;
          this.host?.log.debug('作息:探测主人状态', {
            locked: presence.locked,
            idleSeconds: presence.idleSeconds,
          });
          return presence;
        });
    }
    return this.presencePending;
  }

  /**
   * 到点后先探测再唤醒。探测是异步的（几百毫秒），所以重新检查一遍条件，
   * 避免这期间人回来了、进了睡眠时段或到了上限还叫。
   */
  private nudgeAfterProbe(now: number, latest: { at: number; type: string }): void {
    if (this.nudgePending) return;
    this.nudgePending = true;
    this.nudgePromise = this.currentPresence().then((presence) => {
      this.nudgePending = false;
      const limits = this.limits();
      if (this.currentWindow(Date.now())) return;
      if (limits.onlyWhenIdle && this.phaseState !== 'idle') return;
      if (limits.dailyCap > 0 && this.state.nudgesToday >= limits.dailyCap) return;
      if (limits.maxRounds > 0 && this.rounds >= limits.maxRounds) return;
      if (presence.locked === true && limits.pauseWhenLocked) {
        this.suppressedUntil = Date.now() + 60_000;
        this.host?.log.info('作息:屏幕锁着，跳过这次唤醒（解锁后再说）');
        return;
      }
      if (limits.dryRun) {
        this.shadowNudge(Date.now(), latest, presence);
        this.suppressedUntil = Date.now() + this.intervalMinutes(limits) * 60_000;
        return;
      }
      this.nudge(Date.now(), latest, presence);
    }).catch((error: unknown) => {
      this.nudgePending = false;
      this.host?.log.warn('作息:探测流程出错，按正常唤醒', { error });
      this.nudge(Date.now(), latest);
    }).finally(() => {
      this.nudgePromise = null;
    });
  }
  private nudge(now: number, latest: { at: number; type: string }, presence?: Presence): void {
    const host = this.host;
    if (!host) return;
    const limits = this.limits();
    const again = this.rounds > 0;
    this.settleAttempt();
    // 投递是异步的（render 可能返回 null、宿主也可能丢弃），先把要退的账记下来。
    this.nudgeRollback = {
      rounds: this.rounds,
      nudgesToday: this.state.nudgesToday,
      lastNudgeAt: this.lastNudgeAt,
      lastThought: this.state.lastThought,
      lastThoughtAt: this.state.lastThoughtAt,
      lastThoughtOutcome: this.state.lastThoughtOutcome,
    };
    // 先拼正文（此刻的轮次是「这一次」），再自增
    const thought = this.pickThought(now, true);
    const text = this.composeNudge(now, latest, this.rounds + 1, presence, thought.text);
    this.rounds += 1;
    this.attempt = { at: now, spoke: false, replied: false, calls: [] };
    this.lastNudgeAt = now;
    this.state.nudgesToday += 1;
    this.suppressedUntil = 0;
    // 下一次「再次唤醒」间隔的随机倍数现在掷
    this.rollJitter();
    const quietMinutes = Math.max(1, Math.round((now - this.lastActivitySeen) / 60_000));
    this.diag('唤醒', { round: this.rounds, factor: this.willingnessFactor(limits), quietMinutes, unanswered: this.state.unanswered });
    host.log.info('作息:唤醒 Coo', {
      round: this.rounds,
      again,
      quietMinutes,
      nudgesToday: this.state.nudgesToday,
      dailyCap: limits.dailyCap,
      maxRounds: limits.maxRounds,
      willingness: this.willingnessFactor(limits),
      phase: this.phaseState,
      lastActivityType: latest.type,
    });
    if (thought.outcome === 'picked' || thought.outcome === 'skipped' || thought.outcome === 'out-of-window') {
      host.log.info('作息:念头', { outcome: thought.outcome, chance: thought.chance });
      //  Diagnostic 文件可能被拿去求助：不写念头原文，只写抽选结果。
      this.diag('念头', { outcome: thought.outcome, chance: thought.chance });
    }
    host.pushDeferred({
      type: NUDGE_TYPE,
      origin: 'internal',
      senderKey: NUDGE_TYPE,
      render: () => {
        if (this.queuedNudgeCancelled()) return null;
        return text;
      },
    }, { trigger: 'flush' });
    this.persist();
  }

  /** 影子模式：算出正文、写日志与状态，但不投递、不计数、不占用上限。 */
  private shadowNudge(now: number, latest: { at: number; type: string }, presence?: Presence): void {
    const host = this.host;
    if (!host) return;
    const limits = this.limits();
    const due = this.dueAt(limits);
    const thought = this.pickThought(now, false);
    host.log.info('作息:[影子] 会唤醒', {
      round: this.rounds + 1,
      quietMinutes: Math.max(1, Math.round((now - this.lastActivitySeen) / 60_000)),
      nudgesToday: this.state.nudgesToday,
      shadow: true,
      dueAt: due === null ? null : new Date(due).toISOString(),
      text: this.composeNudge(now, latest, this.rounds + 1, presence, thought.text),
    });
    this.writeStatus();
  }

  /**
   * 渠道表里对应的那一行。插件之间前缀不一定一致（工具名 `wechat_send` 对应事件前缀 `wechat-claw`），
   * 所以除了精确匹配，还允许两边差一个连字符后缀。
   */
  private rowFor(channel: string): ChannelRow | undefined {
    const exact = this.channelsTable.channels.find((entry) => entry.channel === channel);
    if (exact) return exact;
    return this.channelsTable.channels.find((entry) => channel.startsWith(`${entry.channel}-`)
      || entry.channel.startsWith(`${channel}-`));
  }

  /** 同一渠道里、某一刻之前最后一句人话（对应「它那句 + 它前面那句人话」）。 */
  private personLineIn(channel: string, atOrBefore: number):
    { at: number; text: string; kind?: 'private' | 'group'; senderKey?: string } | null {
    let found: { at: number; text: string; kind?: 'private' | 'group'; senderKey?: string } | null = null;
    for (const event of this.storeEvents()) {
      if (!this.isPersonActivity(event)) continue;
      if (channelOf(event.type) !== channel) continue;
      const at = Date.parse(String(event.ts ?? ''));
      if (!Number.isFinite(at) || at > atOrBefore) continue;
      if (found && found.at >= at) continue;
      const text = sanitizeQuote(String(event.text ?? ''));
      if (!text) continue;
      found = { at, text, senderKey: event.senderKey, kind: conversationKindOf(event) ?? undefined };
    }
    return found;
  }

  /**
   * 拼出唤醒正文：默认只给事实；只有在「上下文可能丢了」（交接后、或安静超过阈值）且允许时，
   * 才带一两句净化过的原话引用。
   */
  private composeNudge(now: number, latest: { at: number; type: string }, round: number, presence?: Presence, thought?: string | null): string {
    const limits = this.limits();
    const language = this.opts.language();
    const quietMinutes = Math.max(1, Math.round((now - this.lastActivitySeen) / 60_000));

    let unanswered = this.state.unanswered > 0;
    let exchange: NudgeQuote | null = null;
    let exchangeBare: { at: string; channel: string } | null = null;
    let anchorAt = 0;
    let quoteSelf: NudgeQuote | null = null;

    // 最新一条消息（任何渠道）以及它能不能进正文：引用、渠道提示、「没人说话」都用同一把尺子。
    // 注意先取最新再判可信——反过来会让「最新那条不可信」时错把旧话当成最新（实测踩过）。
    const thread = buildThread(this.storeEvents(), {
      isPerson: (event) => this.isPersonActivity(event),
    });
    const newest = thread.lastUser;
    const newestQuotable = newest
      ? this.canQuote({ type: newest.type ?? '', senderKey: newest.senderKey, meta: newest.meta })
      : false;

    // 锚点：它自己最后一次说话。引用永远是「它那句 + 同一渠道里它前面那句人话」成对出现，
    // 而不是「最新那条消息」——按最新那条走会把别的话题拼进来。
    const saidRaw: { at: number; text: string; channel: string; answered: boolean } | null =
      this.lastSaid && (!thread.lastSelf || this.lastSaid.at > thread.lastSelf.at)
        ? {
          at: this.lastSaid.at,
          text: this.lastSaid.text,
          channel: channelOf(this.lastSaid.channel),
          answered: newest !== null && newest.at > this.lastSaid.at,
        }
        : thread.lastSelf && (!newest || thread.lastSelf.at >= newest.at)
          ? {
            at: thread.lastSelf.at,
            text: thread.lastSelf.text,
            channel: channelOf(thread.lastSelf.type ?? ''),
            answered: newest !== null && newest.at > thread.lastSelf.at,
          }
          : null;
    // 只有在“会带上上下文事实”时才用它自己那句改写“有没有人接”；开关关了就保持原样。
    if (saidRaw && limits.contextAware) unanswered = !saidRaw.answered;

    if (limits.contextAware && saidRaw) {
      const channelId = saidRaw.channel;
      const label = this.channelLabelFor(channelId);
      const row = this.rowFor(channelId);
      const chatWindow = channelId === CONVERSATION_CHANNEL;
      const ignored = IGNORED_CHANNELS.includes(channelId);
      // 没登记过的渠道一概不提；只在它说过话没人接时留一句平儒事实。
      const named = !ignored && (chatWindow || !!row);
      if (named) {
        const personLine = this.personLineIn(channelId, saidRaw.at);
        // 发信人只认宿主给的 senderKey；对话窗口默认完全可信。
        const trustedPerson = !!personLine && (
          chatWindow
          || (!!row && row.senders.length > 0
            && row.senders.includes(senderOf({ type: `${channelId}.message`, senderKey: personLine.senderKey })))
        );
        const stale = (this.handoffAt > 0 && this.lastActivitySeen <= this.handoffAt)
          || now - this.lastActivitySeen >= limits.contextStaleMinutes * 60_000;
        if (limits.contextQuotes && stale) {
          anchorAt = saidRaw.at;
          const selfAt = this.quoteStamp(saidRaw.at, now);
          const kind = personLine?.kind;
          const personText = personLine && kind !== 'group' ? personLine.text : '';
          // 自己那句的原文可能没了（旧版本的状态文件、或程序被关掉后重启）：
          // 那就退回「只知道有这一渠道、不发原文」的说法，不拿空字符串去当引用。
          const selfText = saidRaw.text.trim();
          if (trustedPerson && personText) {
            exchange = { at: this.quoteStamp(personLine.at, now), channel: label, text: personText, kind };
          } else {
            // 登记过但没填 id / 没对上 id：只点渠道名，不带对方原话
            exchangeBare = { at: selfAt, channel: label, kind };
          }
          if (selfText) {
            quoteSelf = { at: selfAt, text: selfText, channel: label, answered: saidRaw.answered || !!exchange };
          }
          this.handoffAt = 0;
        }
      }
      this.diag('引用', {
        said: { at: this.quoteStamp(saidRaw.at, now), channel: label },
        named,
        quoted: !!exchange,
        bare: !!exchangeBare,
        self: !!quoteSelf,
        newest: newest ? { at: this.quoteStamp(newest.at, now), type: newest.type } : null,
      });
    } else if (limits.contextAware && newest) {
      // 它还没开口过：只能引对方那句（不带自己那行）；渠道可不可信的尺子与下面的提示一致。
      const quoteChannel = channelOf(newest.type ?? '');
      const quoteRow = this.rowFor(quoteChannel);
      const quoteWindow = quoteChannel === CONVERSATION_CHANNEL;
      const quotable = this.canQuote({ type: newest.type ?? '', senderKey: newest.senderKey, meta: newest.meta });
      const stale = (this.handoffAt > 0 && this.lastActivitySeen <= this.handoffAt)
        || now - this.lastActivitySeen >= limits.contextStaleMinutes * 60_000;
      if (limits.contextQuotes && stale && !IGNORED_CHANNELS.includes(quoteChannel) && (quoteWindow || !!quoteRow)) {
        anchorAt = newest.at;
        const at = this.quoteStamp(newest.at, now);
        const channel = this.channelLabel(newest.type ?? '');
        const kind = conversationKindOf({ meta: newest.meta } as EventEnvelope) ?? undefined;
        if (quotable) exchange = { at, channel, text: newest.text, kind };
        else exchangeBare = { at, channel, kind };
        if (exchange || exchangeBare) this.handoffAt = 0;
      }
    


    }

    const user = this.personLabel();
    let unansweredText: string | undefined;
    if (limits.willingnessEnabled && limits.willingnessHint && this.state.unanswered > 0) {
      const lines = this.readMessages()[language].willing;
      const index = Math.min(lines.length - 1, this.state.unanswered - 1);
      const template = lines[Math.max(0, index)];
      if (template) unansweredText = fillTemplate(template, { user });
    }

    // 渠道表里登记过、但发信人不放心的渠道：内容不进正文，只提示去哪个渠道看。
    // 没登记过的渠道一律不提（也不说「没有人跟你说话」，因为消息确实来了）。
    let channelHint: string | undefined;
    let hintKind: 'private' | 'group' | undefined;
    let quietOnly = false;
    if (newest?.type) {
      const channel = channelOf(newest.type);
      const registered = isRegisteredChannel(channel, this.channelsTable);
      const ignored = IGNORED_CHANNELS.includes(channel);
      // 没登记的渠道也可以点名：只说「哪个渠道有消息」，不带原文，不涉及信任。
      if (limits.contextAware && registered && !ignored && !newestQuotable) {
        channelHint = this.channelLabel(newest.type);
        hintKind = conversationKindOf({ meta: newest.meta } as EventEnvelope) ?? undefined;
      }
      quietOnly = !registered && !ignored;
    }
    // 同一句里既说「QQ上有新的消息」又说「最后一次对话是…在 QQ 上」是重复；留更新鲜的那条
    if (exchangeBare && channelHint && newest && anchorAt === newest.at) exchangeBare = null;
    // 正文里既然提到了「微信上有新的消息」或引用了原话，就不能同时说「没有人跟你说话」。
    // 只有被提到的那次对话就落在这段安静期里，才改用短开头；
    // 否则一边说「没有人跟你说话」一边又提一次早已过去的对话，读起来像半句话。
    const mentionedAt = exchange?.at ?? exchangeBare?.at ?? (channelHint && newest ? newest.at : 0);
    const quietSpan = Math.max(1, limits.quietMinutes) * 60_000;
    if (mentionedAt > 0 && mentionedAt >= now - quietSpan) quietOnly = true;

    let away: { kind: 'locked' | 'idle'; idleMinutes?: number } | null = null;
    if (limits.awayHint && presence) {
      if (presence.locked === true) away = { kind: 'locked' };
      else if (presence.idleSeconds !== null && presence.idleSeconds >= limits.awayIdleMinutes * 60) {
        away = { kind: 'idle', idleMinutes: Math.round(presence.idleSeconds / 60) };
      }
    }

    let recordHint: string | undefined;
    if (limits.recordHint) {
      const record = this.readMessages()[language].record;
      if (typeof record === 'string' && record.trim()) recordHint = record.trim();
    }

    return nudgeText(language, {
      at: this.stamp(now),
      quietMinutes,
      again: round > 1,
      round,
      unanswered,
      unansweredText,
      channelHint,
      hintKind,
      quietOnly,
      away,
      exchange,
      exchangeBare,
      quoteSelf,
      thought: thought ?? undefined,
      recordHint,
    });
  }

  /** 事件库里最近的外部事件；读不出来就当空的。 */
  /**
   * 重启后把它上一句话找回来：只要那句还在事件库里（带 speak 标签的渠道发送记录或 .self），
   * 重启后的第一次唤醒就能把「你说（…）」一起带上，不必等它先开口。
   */
  /**
   * 记住它刚说的这句：内存一份（这一轮马上要用），状态文件也留一份。
   * 只放内存是不够的——微信桥这类渠道不发回录事件，重启后事件库里翻不到它说过什么。
   */
  private rememberSaid(said: { at: number; text: string; channel: string }): void {
    this.lastSaid = said;
    this.state.lastSaid = said;
    this.persist();
  }

  private recallLastSaid(): void {
    const events = this.storeEvents();
    for (let index = events.length - 1; index >= 0; index--) {
      const event = events[index]!;
      const spoken = Array.isArray(event.tags) && event.tags.includes('speak')
        ? (typeof event.text === 'string' ? event.text : '')
        : event.type.endsWith('.self') ? selfSpeechText(event) : '';
      const text = sanitizeQuote(spoken).replace(/^(?:\u4f60|\u6211|You|you)[:：]\s*/, '');
      if (!text) continue;
      const at = Date.parse(event.ts ?? '');
      if (!Number.isFinite(at)) continue;
      if (this.lastSaid && this.lastSaid.at >= at) return;
      if (this.newestPerson() > at) return; // 比最新一条人侧消息还旧：多半是重启后丢的那句话，别拿来冒充最近一句
      this.rememberSaid({ at, text, channel: channelOf(event.type) });
      return;
    }
  }

  /** 最新一条人侧消息的时刻；没有就是 0。 */
  private newestPerson(): number {
    return this.latestPersonActivity().at;
  }

  /** 这个渠道会不会把自己的发言写回事件库（微信桥、AstrBot、飞书这几个都不会）。 */
  private channelRecordsSpeech(channel: string): boolean {
    const events = this.storeEvents();
    for (const event of events) {
      if (channelOf(event.type) !== channel) continue;
      // 只看「它自己说的话」这一类事件：`speak` 标签在不同插件里含义不一样（有的打在来信上），不能拿来判断。
      if (event.type.endsWith('.self') && selfSpeechText(event)) return true;
    }
    return false;
  }

  /**
   * 重启之后，如果最新那条消息来自「不记自己发言」的渠道，而它记得的最后一句话更旧，
   * 那这句话就不是最近说的——宁可这次不写「你上次说」，也不拿旧话顶替。
   */
  private forgetSpeechFromQuietChannel(): void {
    const newest = this.latestPersonActivity();
    if (!newest.at || !newest.type || !this.lastSaid) return;
    if (this.lastSaid.at >= newest.at) return;
    if (this.channelRecordsSpeech(channelOf(newest.type))) return;
    this.host?.log.debug('作息:那个渠道不记自己的发言，重启后就不知道它说过什么了', {
      channel: channelOf(newest.type),
      saidAt: new Date(this.lastSaid.at).toISOString(),
    });
    this.lastSaid = null;
    this.state.lastSaid = null;
    this.persist();
  }

  private storeEvents(): EventEnvelope[] {
    try {
      return this.host?.store.range({ limit: SCAN_LIMIT, origin: 'external' }) ?? [];
    } catch {
      return [];
    }
  }
  /**
   * 排队期间这一条是不是该作废：人回来了，或者已经进入睡眠/休息时段。
   * 作废时把预记的次数与轮次退回去，免得「没唤醒」也算进今日次数。
   */
  private queuedNudgeCancelled(): boolean {
    const windowNow = this.currentWindow(Date.now());
    const cancelled = windowNow !== null || this.latestPersonActivity().at > this.lastNudgeAt;
    if (!cancelled) return false;
    if (!this.rollbackNudge()) {
      this.rounds = Math.max(0, this.rounds - 1);
      this.state.nudgesToday = Math.max(0, this.state.nudgesToday - 1);
      this.persist();
    }
    this.host?.log.debug('作息:排队的唤醒已作废', {
      reason: windowNow ? windowNow.kind : 'person-back',
      round: this.rounds,
      nudgesToday: this.state.nudgesToday,
    });
    return true;
  }

  /** 撤回上一次还没投出去的唤醒（render 取消 / 宿主 discarded）。 */
  private rollbackNudge(): boolean {
    const snap = this.nudgeRollback;
    if (!snap) return false;
    this.rounds = snap.rounds;
    this.state.nudgesToday = snap.nudgesToday;
    this.lastNudgeAt = snap.lastNudgeAt;
    this.state.lastThought = snap.lastThought;
    this.state.lastThoughtAt = snap.lastThoughtAt;
    this.state.lastThoughtOutcome = snap.lastThoughtOutcome;
    this.attempt = null;
    this.nudgeRollback = null;
    this.persist();
    return true;
  }

  // ── 落盘 ────────────────────────────────────────────────────────────────

  /** 落盘：内部状态 + 对外公开的 status.json。 */
  private persist(): void {
    if (!this.opts.dataDir) return;
    const { error } = saveState(stateFilePath(this.opts.dataDir), {
      version: 1,
      dayKey: this.state.dayKey,
      nudgesToday: this.state.nudgesToday,
      rounds: this.rounds,
      unanswered: this.state.unanswered,
      lastNudgeAt: this.lastNudgeAt > 0 ? new Date(this.lastNudgeAt).toISOString() : null,
      lastOutcome: this.state.lastOutcome,
      lastOutcomeAt: this.state.lastOutcomeAt,
      sleep: this.state.sleep,
      lastDream: this.state.lastDream,
      lastSaid: this.state.lastSaid,
      lastThought: this.state.lastThought,
      lastThoughtAt: this.state.lastThoughtAt,
      lastThoughtOutcome: this.state.lastThoughtOutcome,
    });
    if (error) this.host?.log.warn('作息:状态写不进去', { error });
    this.writeStatus();
    if (this.limits().debug) this.writeDiagnostics();
  }

  /** 诊断日志：只在 `debug` 打开时写；不进上下文、不影响调度。 */
  private diag(message: string, data?: Record<string, unknown>): void {
    if (!this.limits().debug) return;
    const line = `${new Date().toISOString()} ${message}${data ? ` ${JSON.stringify(data)}` : ''}`;
    this.debugLines.push(line);
    if (this.debugLines.length > 200) this.debugLines.shift();
    appendDebugLine(this.opts.dataDir, line);
  }

  /** 写一份可直接发给开发者的排障快照；不含聊天正文。 */
  private writeDiagnostics(): void {
    if (!this.opts.dataDir) return;
    const limits = this.limits();
    const now = Date.now();
    const windowNow = this.currentWindow(now);
    const { error } = writeDiagnostics(this.opts.dataDir, {
      version: pluginVersion(),
      generatedAt: new Date(now).toISOString(),
      presenceSupported: this.presenceSupported(),
      platform: { os: process.platform, arch: process.arch, node: process.version },
      timezone: this.timezone,
      // 设置文件里的全量快照（不含聊天内容）；debug 仍在宿主配置里
      config: { ...this.settings, ...this.advancedSnapshot(), debug: this.advancedSnapshot().debug },
      settings: {
        // 不写绝对路径（会带用户名）：诊断包给别人看时只留相对位置。
        file: 'rhythm/settings.json',
        migrated: this.settingsMigrated,
        problems: this.settingsProblems,
      },
      runtime: {
        phase: this.phaseState,
        rounds: this.rounds,
        lastActivitySeen: new Date(this.lastActivitySeen).toISOString(),
        lastNudgeAt: this.lastNudgeAt > 0 ? new Date(this.lastNudgeAt).toISOString() : null,
        suppressedUntil: this.suppressedUntil > 0 ? new Date(this.suppressedUntil).toISOString() : null,
        inWindow: windowNow?.kind ?? null,
        presence: this.presenceCache,
        channels: [...this.channelPrefixes].sort(),
        messageProblems: this.messageProblems,
      },
      // 自己上一句话的原文不进诊断文件（那是聊天正文），只留时刻与渠道。
      state: {
        ...this.state,
        // 念头原文、梦境类型词都是可能的私人内容，不进诊断包。
        lastThought: null,
        lastDream: this.state.lastDream ? { at: this.state.lastDream.at } : null,
        sleep: {
          ...this.state.sleep,
          dreamPlan: this.state.sleep.dreamPlan ? { at: this.state.sleep.dreamPlan.at } : null,
          dreams: this.state.sleep.dreams.map((dream) => ({ at: dream.at })),
        },
        lastSaid: this.state.lastSaid
          ? { at: this.state.lastSaid.at, channel: this.state.lastSaid.channel }
          : null,
      },
      status: {
        nudgesToday: this.state.nudgesToday,
        unanswered: this.state.unanswered,
        factor: this.willingnessFactor(limits),
        wakingInMinutes: windowNow
          || (limits.maxRounds > 0 && this.rounds >= limits.maxRounds)
          || (limits.dailyCap > 0 && this.state.nudgesToday >= limits.dailyCap)
          ? null
          : this.minutesUntilDue(limits),
      },
      log: this.debugLines.slice(-200),
    });
    if (error) this.host?.log.warn('作息:诊断文件写不进去', { error });
  }
  /** 给其他软件读的公开状态：只放非敏感事实。 */
  private writeStatus(): void {
    const { error } = writeJsonAtomic(join(this.opts.dataDir, 'rhythm', 'status.json'), this.statusPayload());
    if (error) this.host?.log.warn('作息:公开状态写不出去', { error });
  }

  /** 公开状态（`status.json`）的内容：写盘与面板读数用同一份，免得两边说两套话。 */
  private statusPayload(): Record<string, unknown> {
    const now = Date.now();
    const limits = this.limits();
    this.refreshWindows();
    const windowNow = this.currentWindow(now);
    const sleeping = windowNow?.kind === 'sleep';
    return {
      version: 1,
      version: pluginVersion(),
      generatedAt: new Date(now).toISOString(),
      presenceSupported: this.presenceSupported(),
      debug: limits.debug,
      sleep: {
        active: sleeping,
        phase: sleeping ? (this.state.sleep.asleepAt ? 'asleep' : 'bedtime') : null,
        asleepAt: this.state.sleep.asleepAt,
        // 浮动之后的真实起止，不是配置里那个整点。
        window: sleeping && windowNow ? this.sleepWindowLabel(windowNow.window, now) : null,
        endsAt: sleeping && windowNow ? formatClock(minutesOfDay(this.sleepWindowBounds(windowNow.window, now).endAt, this.timezone)) : null,
        wokeCount: this.state.sleep.wokeCount,
        lastWokeAt: this.state.sleep.lastWokeAt,
        lastWokeBy: this.state.sleep.lastWokeBy,
        dreamPlan: this.state.sleep.dreamPlan
          ? { at: new Date(this.state.sleep.dreamPlan.at).toISOString(), type: this.state.sleep.dreamPlan.type }
          : null,
        dreams: this.state.sleep.dreams.length,
      },
      today: { nudges: this.state.nudgesToday, cap: limits.dailyCap },
      speak: {
        channels: [...this.channelPrefixes].sort(),
        // 两个渠道可能共用一个别名（微信桥与 wechat-claw 都叫「微信」），显示时只留一个
        labels: [...new Set([...this.channelPrefixes].sort().map((channel) => this.channelLabelFor(channel)))],
        // 「可信渠道」= 人在渠道表里登记过的那些（对话窗口永远可信，由面板自己写死在前）。
        trusted: [...new Set(this.channelsTable.channels.map((row) => this.channelLabelFor(row.channel)))],
        unanswered: this.state.unanswered,
      },
      willingness: {
        unanswered: this.state.unanswered,
        factor: this.willingnessFactor(limits),
        // 窗口里不唤醒：这时候报「还有几分钟」会让人以为马上要开口。
        nextNudgeInMinutes: windowNow
          || (limits.maxRounds > 0 && this.rounds >= limits.maxRounds)
          || (limits.dailyCap > 0 && this.state.nudgesToday >= limits.dailyCap)
          ? null
          : this.minutesUntilDue(limits),
      },
      presence: this.presenceCache ? {
        at: new Date(this.presenceCache.at).toISOString(),
        state: this.presenceState(this.presenceCache.presence),
        locked: this.presenceCache.presence.locked,
        idleSeconds: this.presenceCache.presence.idleSeconds,
        supported: this.presenceSupported(),
      } : null,
      thoughts: {
        enabled: limits.thoughtsEnabled,
        last: this.state.lastThought,
        lastAt: this.state.lastThoughtAt,
        outcome: this.state.lastThoughtOutcome,
      },
      dream: {
        enabled: limits.dreamEnabled,
        // not-slept = 今晚还没上床；none = 睡了但没做梦；其余是梦的类型（`快乐的` 这种）
        today: this.state.sleep.nightKey
          ? (this.state.sleep.dreams.length
            ? this.state.sleep.dreams[this.state.sleep.dreams.length - 1].type
            : 'none')
          : 'not-slept',
        last: this.state.sleep.dreams.length || !this.state.lastDream
          ? null
          : { at: new Date(this.state.lastDream.at).toISOString(), type: this.state.lastDream.type },
      },
      plan: {
        // 「今天的上限用完了」也算 capped，不能只看「最多喇醒几次」。
        capped: (limits.maxRounds > 0 && this.rounds >= limits.maxRounds)
          || (limits.dailyCap > 0 && this.state.nudgesToday >= limits.dailyCap),
        nextNudgeAt: windowNow
          || (limits.maxRounds > 0 && this.rounds >= limits.maxRounds)
          || (limits.dailyCap > 0 && this.state.nudgesToday >= limits.dailyCap)
          ? null
          : (() => { const due = this.dueAt(limits); return due === null ? null : new Date(due).toISOString(); })(),
        inWindow: windowNow?.kind ?? null,
        shadow: limits.dryRun,
      },
    };
  }
}
