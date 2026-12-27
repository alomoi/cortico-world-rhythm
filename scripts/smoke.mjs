#!/usr/bin/env node
/**
 * 行为冒烟测试：不需要 Coopanion，用假宿主与假时钟驱动 World 的计时逻辑。
 *
 * 覆盖：
 *   - 安静计时 / 再次唤醒 / 次数上限 / 关闭计时 / jitter；
 *   - 渠道无关的「有人回来了」：微信、QQ 等未知渠道都算；Coo 自己的 `*.self` 不算；
 *     `knownChannelsOnly` 可退回旧白名单；`activityIgnore` 可按类型或前缀排除；
 *   - 主循环忙（`onRunPhase`）时先不唤醒；
 *   - 状态落盘与重启续算、跨天清零、坏状态文件容错；
 *   - 投递结果（delivered / discarded）回写与计数回退；
 *   - 状态灯倒计时与徽标。
 *
 * 每个用例用独立的 scratch 子目录，互不共享状态文件。
 *
 *   npm run smoke   → 本文件
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SCRATCH_ROOT = join(ROOT, '.scratch');
if (!SCRATCH_ROOT.startsWith(ROOT + sep)) throw new Error(`unexpected scratch path: ${SCRATCH_ROOT}`);
// 每次跑都从空的 scratch 开始：否则上次留下的状态文件会让用例互相污染。
rmSync(SCRATCH_ROOT, { recursive: true, force: true });
mkdirSync(SCRATCH_ROOT, { recursive: true });

const { default: definition } = await import('../src/index.ts');
const { stateFilePath } = await import('../src/state.ts');
const { messagesPath } = await import('../src/messages.ts');
const windows = await import('../src/windows.ts');
const ctxmod = await import('../src/context.ts');
const presenceMod = await import('../src/presence.ts');
const thoughtsMod = await import('../src/thoughts.ts');
const modelText = await import('../src/model-text.ts');
const { fakeWorldContext } = await import('cortico/extensions/dry-mount.ts');
const { SETTINGS_DEFAULTS } = await import('../src/settings.ts');
const { rhythmPanels } = await import('../src/panel-model.ts');
const { nullLogger } = await import('cortico/core/util.ts');

const ctxOptions = (dir) => ({ scratchDir: dir, packageDir: ROOT, repoRoot: ROOT, botDir: dir, language: 'zh' });

// 假时钟：world.ts 只通过 Date.now() 读时间，替换它就得到确定性。
const realNow = Date.now.bind(Date);
let clock = Date.parse('2026-11-01T09:00:00+08:00');
Date.now = () => clock;

const MINUTE = 60_000;
const failures = [];
let checks = 0;
function check(label, condition, detail = '') {
  checks += 1;
  if (condition) {
    console.log(`  ok    ${label}`);
  } else {
    failures.push(label);
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

let caseIndex = 0;
const NEW_CASE_DEFAULTS = {
  enabled: true,
  quietMinutes: 15,
  maxRounds: 0,
  jitter: 0,
  // 时段与节制在旧用例里默认关掉，保持确定性；专门用例会显式打开。
  sleepWindow: '',
  restWindows: '',
  // 睡眠漂浮在专门用例里显式打开；其余用例要的是准确时刻。
  sleepJitterMinutes: 0,
  dailyCap: 0,
  willingnessEnabled: false,
  willingnessMaxMinutes: 480,
  willingnessHint: true,
  // 睡眠用例保持确定性：做梦默认开后，这里显式关掉；造梦用例自己打开。
  dreamEnabled: false,
  skipChance: 0,
  knownChannelsOnly: false,
  activityIgnore: '',
  // 大多数用例只想验时间逻辑，默认把空闲门控关掉；门控另有专门用例。
  onlyWhenIdle: false,
  // 探测默认关，保持旧用例同步；专门用例里显式打开。
  awayDetection: false,
  awayIdleMinutes: 30,
  pauseWhenLocked: false,
  awayHint: true,
};

/** 这几项住在宿主配置段里，不进 settings.json。 */
const ADVANCED_KEYS = [
  'dryRun', 'verifySpeakReceipts', 'speakTools', 'speakIgnore',
  'speakMatchAnywhere', 'knownChannelsOnly', 'activityIgnore',
];

function harness(cfgOverrides = {}, opts = {}) {
  const dir = opts.dir ?? join(SCRATCH_ROOT, `case-${++caseIndex}`);
  mkdirSync(dir, { recursive: true });
  const ctx = fakeWorldContext(definition, ctxOptions(dir));
  const cfg = { ...NEW_CASE_DEFAULTS, ...cfgOverrides };
  // enabled / debug 与高级项走宿主配置段（worlds.rhythm.*），其余写进插件的 settings.json。
  const { enabled = true, debug = false, ...rest } = cfg;
  const advanced = {};
  const settings = {};
  for (const [key, value] of Object.entries(rest)) {
    if (ADVANCED_KEYS.includes(key)) advanced[key] = value;
    else settings[key] = value;
  }
  Object.assign(ctx.cfg, { enabled, debug, ...advanced });
  writeSettings(dir, settings);
  const world = definition.create(ctx);
  const events = [];
  const pushes = [];
  const hints = [];
  const archived = [];
  const host = {
    store: {
      get: () => undefined,
      latestCursor: () => events.length,
      range: (query = {}) => {
        let out = events.slice();
        if (query.origin) out = out.filter((event) => (event.origin ?? 'external') === query.origin);
        if (typeof query.limit === 'number') out = out.slice(-query.limit);
        return out;
      },
      around: () => [],
      grep: () => [],
    },
    log: nullLogger(),
    modelFacts: { model: () => 'test-model', accepts: () => true, contextWindow: () => undefined },
    pushDeferred: (spec, opts2) => {
      // 睡眠提示与唤醒分开收：旧用例只关心唤醒，新用例单独看 hints。
      if (spec.type === 'rhythm.hint') hints.push({ spec, opts: opts2 });
      else pushes.push({ spec, opts: opts2 });
    },
    pushEvent: async (event, opts2) => {
      archived.push({ event, opts: opts2 });
      return event;
    },
  };
  return { world, host, events, pushes, hints, archived, dir, cfg };
}

/** 启动但接管定时器：真实 5 秒周期关掉，由测试手动 tick()。 */
async function boot(h) {
  await h.world.start(h.host);
  clearInterval(h.world.timer);
}

/** 加一条事件；缺省 origin 为 external（和真实宿主一致）。 */
function addEvent(h, type, { origin = 'external', at = clock, meta } = {}) {
  h.events.push({
    cursor: h.events.length + 1,
    type,
    ts: new Date(at).toISOString(),
    source: type.split('.')[0],
    origin,
    text: type,
    meta,
  });
}

/** 读公开状态文件（status.json），方便直接断言对外暴露的字段。 */
function statusOf(h) {
  return JSON.parse(readFileSync(join(h.dir, 'deployment', 'data', 'rhythm', 'status.json'), 'utf8'));
}

/** 写设置文件（`<dir>/deployment/data/rhythm/settings.json`）。 */
function writeSettings(dir, settings) {
  const file = join(dir, 'deployment', 'data', 'rhythm', 'settings.json');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ version: 1, _note: '', ...settings }, null, 2));
}

/** 读回设置文件。 */
function settingsOf(h) {
  return JSON.parse(readFileSync(join(h.dir, 'deployment', 'data', 'rhythm', 'settings.json'), 'utf8'));
}

/**
 * 先写好渠道表再启动：`rows` 是 `{channel, alias, senders}` 的数组。
 * 启动时 loadChannels 会把缺的种子行补上，所以这里只写想测的渠道。
 */
function writeChannels(h, rows) {
  const file = join(h.dir, 'deployment', 'data', 'rhythm', 'channels.json');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ version: 1, _note: '', channels: rows }, null, 2));
}

/**
 * 让桌宠“已经在某个渠道说过一句”。引用以它自己说的话为锚点，
 * 所以要验引用的用例都先把这句补上（开机从 state.json 恢复同一分字段）。
 */
function saidOn(h, channel, text, atMs = clock) {
  h.world.lastSaid = { at: atMs, text, channel };
  h.world.state.lastSaid = { at: atMs, text, channel };
}

/** 写念头清单文件（`<dataDir>/rhythm/thoughts.json`）。 */
function writeThoughts(h, lines) {
  const file = join(h.dir, 'deployment', 'data', 'rhythm', 'thoughts.json');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ version: 1, _note: '', items: lines }, null, 2), 'utf8');
}
const readThoughtsFile = (h) => JSON.parse(readFileSync(join(h.dir, 'deployment', 'data', 'rhythm', 'thoughts.json'), 'utf8'));

/** 读运行时落盘的渠道表。 */
function channelsOf(h) {
  return JSON.parse(readFileSync(join(h.dir, 'deployment', 'data', 'rhythm', 'channels.json'), 'utf8'));
}

const advance = (minutes) => { clock += minutes * MINUTE; };
/** 把假时钟拨到某一天某个时刻（带 +08:00 偏移的 ISO 写法）。 */
const at = (time) => { clock = Date.parse(time); };
const iso = (at) => new Date(at).toISOString();
const readState = (h) => JSON.parse(readFileSync(stateFilePath(join(h.dir, 'deployment', 'data')), 'utf8'));

// ── 0. 配置缺省值 ──────────────────────────────────────────────────────────
console.log('config defaults:');
{
  // 1.2.0 起设置在插件自己的 settings.json 里；宿主配置段只剩 「高级设置」那几项
  const host = definition.defaults();
  check('the host section keeps the advanced keys only',
    Object.keys(host).sort().join(',') === 'activityIgnore,debug,dryRun,enabled,knownChannelsOnly,speakIgnore,speakMatchAnywhere,speakTools,verifySpeakReceipts',
    JSON.stringify(host));
  const d = SETTINGS_DEFAULTS;
  check('onlyWhenIdle defaults on', d.onlyWhenIdle === true);
  check('knownChannelsOnly defaults off (host section)', host.knownChannelsOnly === false);
  check('activityIgnore defaults empty (host section)', host.activityIgnore === '');
  check('sleep window defaults to 22:00-08:00', d.sleepWindow === '22:00-08:00');
  check('rest windows default empty', d.restWindows === '');
  check('dailyCap defaults to 8', d.dailyCap === 8);
  check('quietMinutes defaults to 45', d.quietMinutes === 45);
  check('sleep drift defaults to 15 minutes', d.sleepJitterMinutes === 15);
  check('willingness is on by default', d.willingnessEnabled === true);
  check('willingness cap defaults to 8 hours', d.willingnessMaxMinutes === 480);
  check('willingness hint defaults on', d.willingnessHint === true);
  check('diagnostics are off by default', host.debug === false);
  check('skipChance defaults to 0', d.skipChance === 0);
  check('sleepHint defaults on', d.sleepHint === true);
  check('wakeHint defaults on', d.wakeHint === true);
  check('wakeGapMinutes defaults to 30', d.wakeGapMinutes === 30);
  check('wakeHintSeconds defaults to 90', d.wakeHintSeconds === 90);
  check('dryRun defaults off (host section)', host.dryRun === false);
  check('contextAware defaults on', d.contextAware === true);
  check('contextQuotes defaults on', d.contextQuotes === true);
  check('there is no name setting any more', d.userName === undefined);
  check('contextStaleMinutes defaults to 120', d.contextStaleMinutes === 120);
  check('awayDetection defaults on', d.awayDetection === true);
  check('awayIdleMinutes defaults to 30', d.awayIdleMinutes === 30);
  check('pauseWhenLocked defaults off', d.pauseWhenLocked === false);
  check('awayHint defaults on', d.awayHint === true);
  check('idle probing defaults off (no runtime compile)', d.awayIdleProbe === false);
  check('dreaming defaults on', d.dreamEnabled === true);
  check('dream chance defaults to 0.3', d.dreamChance === 0.3);
  check('dream diary defaults to the workspace-relative path', d.dreamDiary === 'partner/dreams.md');
  check('the tool lists are empty by default (auto detection)', host.speakTools === '' && host.speakIgnore === '');
  check('loose speak matching defaults off (host section)', host.speakMatchAnywhere === false);
  check('receipt checks default off (host section)', host.verifySpeakReceipts === false);
}

// ── 1. 安静计时与第一次唤醒 ────────────────────────────────────────────────
console.log('config groups: the host page only keeps the diagnostics switch:');
{
  const cfgmod = await import('../src/config.ts');
  const groups = cfgmod.rhythmConfigGroups('zh');
  check('one group is declared', groups.length === 1, String(groups.length));
  const paths = groups.flatMap((g) => Object.keys(g.schema.properties));
  check('every advanced key is exposed there', paths.length === 8, paths.join(','));
  const hostDefaults = Object.keys(cfgmod.RHYTHM_DEFAULTS).filter((key) => key !== 'enabled');
  const missing = hostDefaults.filter((key) => !paths.includes(`worlds.rhythm.${key}`));
  check('every host default has a visible setting', missing.length === 0, missing.join(','));
  check('each group has a title', groups.every((g) => typeof g.schema.title === 'string' && g.schema.title.length > 0));
  const props = groups.flatMap((g) => Object.entries(g.schema.properties));
  const untitled = props.filter(([path, prop]) => !prop.title || prop.title === path || prop.title.includes('worlds.'));
  check('every advanced setting has a readable title', untitled.length === 0, untitled.map(([path]) => path).join(','));
  const undescribed = props.filter(([, prop]) => typeof prop.description !== 'string' || prop.description.length === 0);
  check('every advanced setting explains itself', undescribed.length === 0, String(undescribed.length));
  const order = Object.keys(groups[0].schema.properties).map((path) => path.split('.').pop());
  check('the dry-run switch sits just above the debug switch', order.slice(-2).join(',') === 'dryRun,debug', order.join(','));
}

console.log('first nudge:');
{
  const h = harness();
  await boot(h);
  advance(14);
  h.world.tick();
  check('no nudge before the quiet span ends', h.pushes.length === 0);

  advance(1);
  h.world.tick();
  check('one nudge at 15 quiet minutes', h.pushes.length === 1);
  const text = h.pushes[0].spec.render();
  check('nudge text is rendered, not deferred to null', typeof text === 'string');
  check('nudge text says how long it was quiet', typeof text === 'string' && text.includes('15'), String(text));
  check('first nudge is not marked as a repeat', typeof text === 'string' && !text.includes('又安静'), String(text));
  check('trigger is flush (wake the idle loop at once)', h.pushes[0].opts?.trigger === 'flush');
  check('event origin is internal', h.pushes[0].spec.origin === 'internal');
  await h.world.stop();
}

// ── 2. 再次唤醒 ────────────────────────────────────────────────────────────
console.log('repeat nudge:');
{
  const h = harness();
  await boot(h);
  advance(15);
  h.world.tick();
  advance(14);
  h.world.tick();
  check('no second wake before the interval', h.pushes.length === 1);

  advance(1);
  h.world.tick();
  check('wake again one interval after the previous one', h.pushes.length === 2);
  const text = h.pushes[1].spec.render();
  check('repeat uses the same template with a larger quiet span', typeof text === 'string' && text.includes('安静了约 30 分钟') && text.includes('工具'), String(text));
  await h.world.stop();
}

// ── 3. 次数上限 ────────────────────────────────────────────────────────────
console.log('maxRounds:');
{
  const h = harness({ maxRounds: 2 });
  await boot(h);
  advance(15);
  h.world.tick();
  advance(25);
  h.world.tick();
  advance(25);
  h.world.tick();
  advance(25);
  h.world.tick();
  check('stops at the configured round cap', h.pushes.length === 2);

  const h2 = harness({ maxRounds: 0 });
  await boot(h2);
  advance(15);
  h2.world.tick();
  advance(25);
  h2.world.tick();
  advance(25);
  h2.world.tick();
  check('0 means no cap', h2.pushes.length === 3);
  await h.world.stop();
  await h2.world.stop();
}

// ── 4. 使用者动作重置计时（桌宠） ──────────────────────────────────────────
console.log('activity resets the timer:');
{
  const h = harness();
  await boot(h);
  advance(15);
  h.world.tick();
  check('nudged once before the person returns', h.pushes.length === 1);

  advance(5);
  addEvent(h, 'desktop-pet.message');
  h.world.tick();
  check('rounds reset when the person speaks', h.world.rounds === 0);

  advance(14);
  h.world.tick();
  check('no nudge 14 minutes after the person spoke', h.pushes.length === 1);

  advance(1);
  h.world.tick();
  check('nudged again 15 minutes after the person spoke', h.pushes.length === 2);
  await h.world.stop();
}

// ── 5. 渠道无关：微信 / QQ / B 站都算有人回来 ──────────────────────────────
console.log('any channel counts as a person:');
{
  for (const type of ['clawbridge.message', 'qq-official.message', 'bilibili.danmaku', 'discord.message']) {
    const h = harness();
    await boot(h);
    advance(14);
    addEvent(h, type);
    h.world.tick();
    advance(14);
    h.world.tick();
    check(`${type} restarts the quiet clock`, h.pushes.length === 0);
    await h.world.stop();
  }
}

// ── 6. Coo 自己说的话不算（*.self 仍是 external） ──────────────────────────
console.log('own speech is not activity:');
{
  const h = harness();
  await boot(h);
  advance(10);
  addEvent(h, 'desktop-pet.self');
  addEvent(h, 'console.self');
  h.world.tick();
  advance(5);
  h.world.tick();
  check('own speech does not restart the quiet stretch', h.pushes.length === 1);

  const h2 = harness();
  await boot(h2);
  advance(14);
  addEvent(h2, 'desktop-pet.self');
  h2.world.tick();
  advance(1);
  h2.world.tick();
  check('own speech does not postpone the nudge', h2.pushes.length === 1);
  await h.world.stop();
  await h2.world.stop();
}

// ── 7. 旧白名单可以退回 ────────────────────────────────────────────────────
console.log('knownChannelsOnly:');
{
  const h = harness({ knownChannelsOnly: true });
  await boot(h);
  advance(14);
  addEvent(h, 'clawbridge.message');
  h.world.tick();
  advance(1);
  h.world.tick();
  check('wechat is ignored when the old whitelist is on', h.pushes.length === 1, `${h.pushes.length} nudges`);

  const h2 = harness({ knownChannelsOnly: true });
  await boot(h2);
  advance(14);
  addEvent(h2, 'desktop-pet.message');
  h2.world.tick();
  advance(1);
  h2.world.tick();
  check('the pet still counts with the old whitelist', h2.pushes.length === 0);
  await h.world.stop();
  await h2.world.stop();
}

// ── 8. activityIgnore：精确类型与前缀 ──────────────────────────────────────
console.log('activityIgnore:');
{
  const h = harness({ activityIgnore: 'qq.system*, bilibili.system' });
  await boot(h);
  advance(14);
  addEvent(h, 'qq.system.login');
  h.world.tick();
  advance(1);
  h.world.tick();
  check('prefix patterns are ignored', h.pushes.length === 1, `${h.pushes.length} nudges`);

  const h2 = harness({ activityIgnore: 'qq.system*, bilibili.system' });
  await boot(h2);
  advance(14);
  addEvent(h2, 'qq-official.message');
  h2.world.tick();
  advance(1);
  h2.world.tick();
  check('other types from the same channel still count', h2.pushes.length === 0);
  await h.world.stop();
  await h2.world.stop();
}

// ── 9. 主循环忙的时候先不唤醒 ──────────────────────────────────────────────
console.log('onlyWhenIdle:');
{
  const h = harness({ onlyWhenIdle: true });
  await boot(h);
  h.world.onRunPhase({ state: 'model', running: [], enteredAt: iso(clock) });
  advance(15);
  h.world.tick();
  check('no nudge while the model is running', h.pushes.length === 0);

  h.world.onRunPhase({ state: 'tools', running: ['pet_say'], enteredAt: iso(clock) });
  advance(1);
  h.world.tick();
  check('no nudge while a tool is running', h.pushes.length === 0);

  h.world.onRunPhase({ state: 'idle', running: [], enteredAt: iso(clock) });
  h.world.tick();
  check('nudges once the loop is idle again', h.pushes.length === 1);
  await h.world.stop();
}

// ── 10. 状态落盘与重启续算 ────────────────────────────────────────────────
console.log('state persistence:');
{
  const h = harness();
  await boot(h);
  advance(15);
  h.world.tick();
  check('nudged once', h.pushes.length === 1);
  const saved = readState(h);
  check('state file records the nudge', saved.nudgesToday === 1 && saved.rounds === 1, JSON.stringify(saved));

  // 同一个部署目录再构造一次 = 进程重启
  advance(5);
  const h2 = harness(h.cfg, { dir: h.dir });
  await boot(h2);
  check('rounds survive a restart', h2.world.rounds === 1, String(h2.world.rounds));
  check('today count survives a restart', h2.world.state.nudgesToday === 1, String(h2.world.state.nudgesToday));

  advance(9);
  h2.world.tick();
  check('no repeat before the interval is up', h2.pushes.length === 0);
  advance(1);
  h2.world.tick();
  check('repeat fires on the restored schedule', h2.pushes.length === 1, `${h2.pushes.length}`);
  check('today count keeps counting after restart', h2.world.state.nudgesToday === 2, String(h2.world.state.nudgesToday));
  check('state file is updated', readState(h2).nudgesToday === 2);
  await h2.world.stop();
}

// ── 11. 停机太久不续，重新开始 ────────────────────────────────────────────
console.log('long downtime:');
{
  const h = harness();
  await boot(h);
  advance(15);
  h.world.tick();
  check('nudged once', h.pushes.length === 1);

  // 停机两天后再启动
  clock += 2 * 24 * 60 * MINUTE;
  const h2 = harness(h.cfg, { dir: h.dir });
  await boot(h2);
  check('a stale stretch does not nudge immediately', h2.pushes.length === 0);
  check('rounds reset after long downtime', h2.world.rounds === 0, String(h2.world.rounds));
  await h2.world.stop();
}

// ── 12. 跨天清零 ──────────────────────────────────────────────────────────
console.log('day rollover:');
{
  const h = harness();
  await boot(h);
  advance(15);
  h.world.tick();
  check('nudged once today', h.world.state.nudgesToday === 1);

  // 拨到第二天上午；直接调 rollDay，避免 tick 立刻再唤醒一次
  const nextDay = Date.parse('2026-11-02T09:00:00+08:00');
  clock = nextDay;
  h.world.rollDay(clock);
  check('today count resets on a new day', h.world.state.nudgesToday === 0, String(h.world.state.nudgesToday));
  check('state file follows the new day', readState(h).dayKey === '2026-11-02', readState(h).dayKey);
  await h.world.stop();
}

// ── 13. 坏状态文件不致命 ──────────────────────────────────────────────────
console.log('corrupt state file:');
{
  const h = harness();
  const file = stateFilePath(join(h.dir, 'deployment', 'data'));
  mkdirSync(join(h.dir, 'deployment', 'data', 'rhythm'), { recursive: true });
  writeFileSync(file, '{ this is not json', 'utf8');
  await boot(h);
  check('starts with an empty state instead of throwing', h.world.state.nudgesToday === 0);
  advance(15);
  h.world.tick();
  check('still nudges after a corrupt state file', h.pushes.length === 1);
  check('state file is rewritten', readState(h).nudgesToday === 1);
  await h.world.stop();
}

// ── 14. 投递结果回写 ──────────────────────────────────────────────────────
console.log('settle feedback:');
{
  const h = harness();
  await boot(h);
  advance(15);
  h.world.tick();
  const spec = h.pushes[0].spec;
  h.world.onEventsSettled([{ type: spec.type, cursor: 1, ts: iso(clock), source: 'rhythm', origin: 'internal', text: 'x' }], 'delivered');
  check('delivered is recorded', h.world.state.lastOutcome === 'delivered');
  check('delivered does not change the count', h.world.state.nudgesToday === 1);

  h.world.onEventsSettled([{ type: spec.type, cursor: 2, ts: iso(clock), source: 'rhythm', origin: 'internal', text: 'y' }], 'discarded');
  check('discarded is recorded', h.world.state.lastOutcome === 'discarded');
  check('discarded rolls the count back', h.world.state.nudgesToday === 0, String(h.world.state.nudgesToday));
  check('other events are ignored', (() => {
    const before = h.world.state.nudgesToday;
    h.world.onEventsSettled([{ type: 'clawbridge.message', cursor: 3, ts: iso(clock), source: 'clawbridge', origin: 'external', text: 'hi' }], 'discarded');
    return h.world.state.nudgesToday === before;
  })());
  await h.world.stop();
}

// ── 15. 状态灯倒计时与徽标 ────────────────────────────────────────────────
console.log('lamp and badge:');
{
  const h = harness();
  await boot(h);
  const lamp = h.world.webUi('zh').lamps[0];
  check('lamp shows the countdown', lamp.hint.includes('约 15 分钟'), lamp.hint);
  check('badge shows today count', h.world.webUi('zh').badges[0].value === 0);

  advance(5);
  const later = h.world.webUi('zh').lamps[0];
  check('countdown shrinks over time', later.hint.includes('约 10 分钟'), later.hint);

  advance(10);
  h.world.tick();
  const after = h.world.webUi('zh').lamps[0];
  check('badge follows the nudge', h.world.webUi('zh').badges[0].value === 1);
  check('lamp mentions today count', after.hint.includes('今日 1 次'), after.hint);

  const capped = harness({ maxRounds: 1 });
  await boot(capped);
  advance(15);
  capped.world.tick();
  advance(25);
  capped.world.tick();
  const capLamp = capped.world.webUi('zh').lamps[0];
  check('lamp reports the round cap', capLamp.hint.includes('本轮已唤醒 1 次'), capLamp.hint);
  await h.world.stop();
  await capped.world.stop();
}

// ── 16. 排队期间使用者回来 → 这一条作废 ───────────────────────────────────
console.log('deferred render is cancelled by later activity:');
{
  const h = harness();
  await boot(h);
  advance(15);
  h.world.tick();
  const queued = h.pushes[0];
  check('nudge got queued', Boolean(queued));

  advance(1);
  addEvent(h, 'qq-official.message');
  check('queued nudge renders to null once the person is back', queued.spec.render() === null);
  check('cancelled nudge is rolled back out of today count', h.world.state.nudgesToday === 0, String(h.world.state.nudgesToday));
  check('cancelled nudge is rolled back out of rounds', h.world.rounds === 0, String(h.world.rounds));
  await h.world.stop();
}

// ── 17. 关闭计时 / jitter ────────────────────────────────────────────────
console.log('quietMinutes 0 and jitter:');
{
  const h = harness({ quietMinutes: 0 });
  await boot(h);
  advance(10 * 60);
  h.world.tick();
  check('no nudge with the timer off', h.pushes.length === 0);
  const lamp = h.world.webUi('zh').lamps[0];
  check('lamp reports the timer as off', lamp.state === 'online' && lamp.hint.includes('关闭'), lamp.hint);
  await h.world.stop();

  const j = harness({ jitter: 0.5 });
  await boot(j);
  j.world.rollJitter();
  const factor = j.world.jitterFactor;
  check('jitter factor within 1–1.5', factor >= 1 && factor <= 1.5, String(factor));
  await j.world.stop();
}

// ── 18. 时段解析（纯函数） ────────────────────────────────────────────────
console.log('window parsing:');
{
  check('parses HH:MM', windows.parseClock('22:00') === 22 * 60);
  check('parses single-digit hour', windows.parseClock('9:05') === 9 * 60 + 5);
  check('rejects 24:00', windows.parseClock('24:00') === null);
  check('rejects nonsense', windows.parseClock('abc') === null);
  check('formats back to HH:MM', windows.formatClock(8 * 60) === '08:00');

  const sleep = windows.parseWindow('22:00-08:00');
  check('parses a wrapping window', sleep !== null && sleep.start === 1320 && sleep.end === 480);

  check('23:30 is inside 22:00-08:00', windows.inWindow(23 * 60 + 30, sleep) === true);
  check('00:30 is inside 22:00-08:00', windows.inWindow(30, sleep) === true);
  check('07:59 is inside 22:00-08:00', windows.inWindow(7 * 60 + 59, sleep) === true);
  check('08:00 is outside (end is exclusive)', windows.inWindow(8 * 60, sleep) === false);
  check('12:00 is outside', windows.inWindow(12 * 60, sleep) === false);

  const list = windows.parseWindowList('12:30-14:00, 18:00-18:30');
  check('parses several rest windows', list.windows.length === 2 && list.errors.length === 0);
  check('splits on semicolons and newlines too', windows.parseWindowList('12:30-14:00; 18:00-18:30\n20:00-20:10').windows.length === 3);
  check('empty string means none', windows.parseWindowList('').windows.length === 0);
  const bad = windows.parseWindowList('12:30-14:00, 25:00-26:00');
  check('bad entries are skipped with an error', bad.windows.length === 1 && bad.errors.length === 1);
  check('start === end is rejected', windows.parseWindowList('12:00-12:00').errors.length === 1);
  check('minutes until end handles wrap', windows.minutesUntilWindowEnd(23 * 60 + 30, sleep) === 8 * 60 + 30);
}

// ── 19. 睡眠时段：不唤醒、跨午夜、睡醒重新计时 ──────────────────────────
console.log('sleep window:');
{
  at('2026-11-02T21:00:00+08:00');
  const h = harness({ sleepWindow: '22:00-08:00' });
  await boot(h);
  advance(20);
  h.world.tick();
  check('nudges normally before the sleep window', h.pushes.length === 1);

  advance(70); // 22:30
  h.world.tick();
  check('no nudge during the sleep window', h.pushes.length === 1);
  const lamp = h.world.webUi('zh').lamps[0];
  check('lamp reports the sleep window', lamp.hint.includes('睡眠时段') && lamp.hint.includes('08:00'), lamp.hint);

  at('2026-11-02T23:50:00+08:00');
  const h2 = harness({ sleepWindow: '22:00-08:00' });
  await boot(h2);
  advance(40); // 00:30
  h2.world.tick();
  check('a wrap-past-midnight window blocks at 00:30', h2.pushes.length === 0);
  await h.world.stop();
  await h2.world.stop();
}

console.log('waking up resets the quiet clock:');
{
  at('2026-11-02T07:50:00+08:00');
  const h = harness({ sleepWindow: '22:00-08:00' });
  await boot(h);
  h.world.tick();
  check('still asleep at 07:50', h.pushes.length === 0);

  at('2026-11-02T08:00:00+08:00');
  h.world.tick();
  check('no nudge right at the end of the window', h.pushes.length === 0);
  advance(14);
  h.world.tick();
  check('no nudge 14 minutes after waking', h.pushes.length === 0);
  advance(1);
  h.world.tick();
  check('nudges 15 minutes after waking', h.pushes.length === 1);
  await h.world.stop();
}

console.log('a queued nudge is cancelled when the window starts:');
{
  at('2026-11-02T21:40:00+08:00');
  const h = harness({ sleepWindow: '22:00-08:00' });
  await boot(h);
  advance(15);
  h.world.tick();
  check('nudge queued at 21:55', h.pushes.length === 1);
  advance(5); // 22:00，进入睡眠时段
  check('queued nudge renders to null in the window', h.pushes[0].spec.render() === null);
  check('cancelled nudge is rolled back', h.world.state.nudgesToday === 0);
  await h.world.stop();
}

// ── 20. 休息时段：默认关、可开、可写多个 ─────────────────────────────────
console.log('rest windows:');
{
  at('2026-11-02T12:31:00+08:00');
  const off = harness({ restWindows: '' });
  await boot(off);
  advance(15);
  off.world.tick();
  check('no rest window configured: nudges as usual', off.pushes.length === 1);
  await off.world.stop();

  at('2026-11-02T12:31:00+08:00');
  const on = harness({ restWindows: '12:30-14:00' });
  await boot(on);
  advance(60);
  on.world.tick();
  check('no nudge during a rest window', on.pushes.length === 0);
  check('lamp reports the rest window', on.world.webUi('zh').lamps[0].hint.includes('休息时段'));

  const multi = harness({ restWindows: '12:30-14:00, 18:00-18:30' });
  await boot(multi);
  check('several rest windows are accepted', multi.world.restWindows.length === 2, String(multi.world.restWindows.length));

  at('2026-11-02T18:21:00+08:00');
  const second = harness({ restWindows: '12:30-14:00, 18:00-18:30' });
  await boot(second);
  advance(8);
  second.world.tick();
  check('the second rest window also blocks', second.pushes.length === 0);

  advance(1); // 18:30
  second.world.tick();
  advance(15);
  second.world.tick();
  check('nudges 15 minutes after the second rest ends', second.pushes.length === 1);
  await on.world.stop();
  await multi.world.stop();
  await second.world.stop();
}

// ── 21. 每日上限 ──────────────────────────────────────────────────────────
console.log('daily cap:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ dailyCap: 2 });
  await boot(h);
  advance(15);
  h.world.tick();
  advance(25);
  h.world.tick();
  advance(25);
  h.world.tick();
  check('stops at the daily cap', h.pushes.length === 2, `${h.pushes.length}`);
  const lamp = h.world.webUi('zh').lamps[0];
  check('lamp reports the daily cap', lamp.hint.includes('今日已达上限 2 次'), lamp.hint);
  check('badge shows the capped count', h.world.webUi('zh').badges[0].value === 2);

  at('2026-11-03T09:00:00+08:00');
  h.world.tick();
  check('the cap resets on a new day', h.pushes.length === 3 && h.world.state.nudgesToday === 1, `${h.pushes.length}/${h.world.state.nudgesToday}`);
  await h.world.stop();
}

console.log('maxRounds and dailyCap, whichever comes first:');
{
  at('2026-11-02T09:00:00+08:00');
  const roundsFirst = harness({ dailyCap: 5, maxRounds: 2 });
  await boot(roundsFirst);
  advance(15);
  roundsFirst.world.tick();
  advance(25);
  roundsFirst.world.tick();
  advance(25);
  roundsFirst.world.tick();
  check('maxRounds stops first', roundsFirst.pushes.length === 2);

  const capFirst = harness({ dailyCap: 1, maxRounds: 5 });
  await boot(capFirst);
  advance(15);
  capFirst.world.tick();
  advance(25);
  capFirst.world.tick();
  check('dailyCap stops first', capFirst.pushes.length === 1);
  await roundsFirst.world.stop();
  await capFirst.world.stop();
}

// ── 22. 退避：只数「主动搭话却没人回」，不数唤醒次数 ──────────────────────
/** 模拟主会话流：它调用了某个工具。 */
const tapTool = (h, name) => h.world.outputTap().onEvent({ type: 'response.output_item.added', item: { type: 'function_call', name } });

console.log('willingness counts only unanswered outreach:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, willingnessEnabled: true });
  await boot(h);
  advance(15);
  h.world.tick();                        // 1 @ 15，静默（没开口）
  check('first nudge fires', h.pushes.length === 1);
  check('a silent turn is not an attempt', h.world.state.unanswered === 0);

  tapTool(h, 'pet_say');                 // 这一轮它开口了
  advance(10);
  h.world.tick();                        // 2 @ 25，结算 → unanswered 1
  check('an unanswered outreach is counted', h.world.state.unanswered === 1, `${h.world.state.unanswered}`);

  advance(14);
  h.world.tick();                        // 39
  check('no nudge before the stretched interval', h.pushes.length === 2);
  advance(1);
  h.world.tick();                        // 40 = 25 + 10×1.5
  check('the interval stretches by 1.5 after the first ignored outreach', h.pushes.length === 3);

  tapTool(h, 'web_search');              // 这一轮它去查资料，没跟人说话
  advance(15);
  h.world.tick();                        // 55 = 40 + 15
  check('a silent research turn still nudges on schedule', h.pushes.length === 4);
  check('and it does not make the willingness worse', h.world.state.unanswered === 1);

  advance(15);
  addEvent(h, 'qq-official.message');
  h.world.tick();                        // 70：有人回话 → 意愿恢复
  check('a reply clears the unanswered count', h.world.state.unanswered === 0);
  advance(30);
  h.world.tick();                        // 100：安静的基准间隔再次生效
  check('the base interval is back after a reply', h.pushes.length === 5);
  await h.world.stop();
}

console.log('only configured speak tools count:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, backoffAfter: 1, backoffFactor: 2 });
  await boot(h);
  advance(15);
  h.world.tick();
  tapTool(h, 'web_search');
  advance(10);
  h.world.tick();
  check('a non-speech tool is not an attempt', h.world.state.unanswered === 0);

  tapTool(h, 'pet_say');
  advance(10);
  h.world.tick();
  check('a speech tool is an attempt', h.world.state.unanswered === 1);
  await h.world.stop();

  const custom = harness({ quietMinutes: 10, backoffAfter: 1, speakTools: 'my_send' });
  await boot(custom);
  advance(15);
  custom.world.tick();
  tapTool(custom, 'pet_say');
  advance(10);
  custom.world.tick();
  check('a custom list ignores pet_say', custom.world.state.unanswered === 0);
  tapTool(custom, 'my_send');
  advance(10);
  custom.world.tick();
  check('and counts the tool it names', custom.world.state.unanswered === 1);
  await custom.world.stop();
}

console.log('channels are learned from person-side events:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, backoffAfter: 1 });
  await boot(h);
  advance(1);
  addEvent(h, 'qq.message');   // 学到一个新渠道前缀 qq
  h.world.tick();
  advance(15);
  h.world.tick();
  check('the learned prefix is remembered', h.world.channelPrefixes.has('qq'));
  tapTool(h, 'qq_send');       // 前缀 qq + 动词 send → 自动认定为搭话
  advance(10);
  h.world.tick();
  check('a learnable plugin tool counts without configuration', h.world.state.unanswered === 1, String(h.world.state.unanswered));
  await h.world.stop();
}

console.log('channel prefix alone is not enough:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, backoffAfter: 1 });
  await boot(h);
  advance(1);
  addEvent(h, 'qq-official.message');
  h.world.tick();
  advance(15);
  h.world.tick();
  tapTool(h, 'qq_list');       // 渠道对，动词不是说话
  advance(10);
  h.world.tick();
  check('a non-speech tool on a known channel does not count', h.world.state.unanswered === 0);

  tapTool(h, 'web_search');    // 前缀没学到，动词也不是说话
  advance(10);
  h.world.tick();
  check('an unknown channel with a non-speech verb does not count', h.world.state.unanswered === 0);
  await h.world.stop();
}

console.log('explicit list and ignore list win:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, backoffAfter: 1, speakTools: 'my_thing' });
  await boot(h);
  advance(15);
  h.world.tick();
  tapTool(h, 'my_thing');      // 命名完全不按约定，但进了显式名单
  advance(10);
  h.world.tick();
  check('an explicitly listed tool counts', h.world.state.unanswered === 1);
  await h.world.stop();

  const ignored = harness({ quietMinutes: 10, backoffAfter: 1, speakIgnore: 'qq_send' });
  await boot(ignored);
  advance(1);
  addEvent(ignored, 'qq-official.message');
  ignored.world.tick();
  advance(15);
  ignored.world.tick();
  tapTool(ignored, 'qq_send'); // 本可自动识别，但被忽略名单否掉
  advance(10);
  ignored.world.tick();
  check('the ignore list wins over auto-detection', ignored.world.state.unanswered === 0);
  await ignored.world.stop();
}

console.log('loose matching catches odd names:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, backoffAfter: 1, speakMatchAnywhere: true });
  await boot(h);
  advance(15);
  h.world.tick();
  tapTool(h, 'sendMsgToWechat');
  advance(10);
  h.world.tick();
  check('a verb anywhere in the name counts in loose mode', h.world.state.unanswered === 1);
  await h.world.stop();
}

console.log('a reply in the same turn clears the attempt:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, backoffAfter: 1 });
  await boot(h);
  advance(15);
  h.world.tick();
  tapTool(h, 'pet_say');
  advance(5);
  addEvent(h, 'qq-official.message');
  h.world.tick();
  advance(5);
  h.world.tick();
  check('the attempt is dropped when the person answers', h.world.state.unanswered === 0);
  await h.world.stop();
}

// ── 23. 概率跳过（无 UI，默认关） ─────────────────────────────────────────
console.log('skipChance:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ skipChance: 1 });
  await boot(h);
  advance(15);
  h.world.tick();
  check('a certain skip never nudges', h.pushes.length === 0);
  advance(25);
  h.world.tick();
  check('still skipped on the next interval', h.pushes.length === 0);

  const never = harness({ skipChance: 0 });
  await boot(never);
  advance(15);
  never.world.tick();
  check('skipChance 0 never skips', never.pushes.length === 1);
  await h.world.stop();
  await never.world.stop();
}

// ── 24. 坏时段不致命 ──────────────────────────────────────────────────────
console.log('broken window settings:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ sleepWindow: '25:00-08:00', restWindows: 'nonsense' });
  await boot(h);
  advance(15);
  h.world.tick();
  check('invalid windows fall back to no window', h.pushes.length === 1);
  check('invalid windows yield an empty list', h.world.sleepWindows.length === 0 && h.world.restWindows.length === 0);
  await h.world.stop();
}

// ── 25. 睡眠提示与「被吵醒」 ─────────────────────────────────────────────
console.log('sleep messages:');
{
  at('2026-11-02T21:50:00+08:00');
  const h = harness({ sleepWindow: '22:00-08:00' });
  await boot(h);
  check('no hint before the window starts', h.hints.length === 0);

  advance(10); // 22:00
  h.world.tick();
  check('bedtime hint is sent once', h.hints.length === 1 && h.hints[0].spec.meta.kind === 'bedtime', h.hints.map((x) => x.spec.meta.kind).join(','));
  check('bedtime hint carries the local time', String(h.hints[0].spec.render()).includes('22:00'));
  check('bedtime hint uses flush', h.hints[0].opts?.trigger === 'flush');

  advance(10); // 22:10，还在宽限期里
  h.world.tick();
  check('no sleep hint inside the grace period', h.hints.length === 1, h.hints.map((x) => x.spec.meta.kind).join(','));

  advance(10); // 22:20，正式入睡
  h.world.tick();
  check('the sleep hint arrives when the grace period ends', h.hints.length === 2 && h.hints[1].spec.meta.kind === 'sleep');

  advance(9 * 60); // 07:20
  h.world.tick();
  check('no wake hint while still asleep', h.hints.length === 2);

  at('2026-11-03T08:00:00+08:00');
  h.world.tick();
  check('wake hint is sent at the end of the window', h.hints.length === 3 && h.hints[2].spec.meta.kind === 'wake');
  check('the bedtime hint is not repeated', h.hints.filter((x) => x.spec.meta.kind === 'bedtime').length === 1);
  check('the sleep hint is not repeated', h.hints.filter((x) => x.spec.meta.kind === 'sleep').length === 1);
  await h.world.stop();
}

console.log('sleep drift: the window start itself is late, not only the hint:');
{
  at('2026-11-02T21:59:00+08:00');
  const h = harness({ sleepWindow: '22:00-23:00', sleepJitterMinutes: 15, bedtimeGraceMinutes: 20 });
  h.world.sleepShift = () => 15 * 60_000; // 固定成 15 分钟，方便断言
  await boot(h);
  advance(2); // 22:01
  h.world.tick();
  check('at 22:01 the night has not started', h.world.lastWindow === null, String(h.world.lastWindow));
  check('and nothing is said yet', h.hints.length === 0, String(h.hints.length));
  advance(15); // 22:16
  h.world.tick();
  check('at 22:16 (22:00 + 15) the window is open', h.world.lastWindow === 'sleep', String(h.world.lastWindow));
  check('and the bedtime hint goes out then', h.hints.filter((one) => one.spec.meta.kind === 'bedtime').length === 1,
    JSON.stringify(h.hints.map((one) => one.spec.meta.kind)));
  await h.world.stop();
}

console.log('sleep drift: the night starts and ends a little late:');
{
  at('2026-11-02T21:59:00+08:00');
  const h = harness({ sleepWindow: '22:00-08:00', sleepJitterMinutes: 60, bedtimeGraceMinutes: 20 });
  await boot(h);
  const clockOf = (hint) => {
    const found = /(\d{2}:\d{2})/.exec(String(hint.spec.render()));
    return found ? found[1] : '';
  };
  const minutesOf = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

  check('nothing is said before the window starts', h.hints.length === 0);

  const seen = {};
  for (let i = 0; i < 700; i += 1) {
    advance(1);
    h.world.tick();
    for (const hint of h.hints) {
      const kind = hint.spec.meta.kind;
      if (!(kind in seen)) seen[kind] = clockOf(hint);
    }
  }

  check('there are exactly three hints for the night', h.hints.length === 3, h.hints.map((x) => x.spec.meta.kind).join(','));
  check('the bedtime hint lands inside the drift', Boolean(seen.bedtime) && seen.bedtime >= '22:00' && seen.bedtime <= '23:01', seen.bedtime);
  check('falling asleep follows the drifted bedtime', Boolean(seen.sleep) && minutesOf(seen.sleep) - minutesOf(seen.bedtime) === 20, `${seen.bedtime} -> ${seen.sleep}`);
  check('waking up lands inside the drift', Boolean(seen.wake) && seen.wake >= '08:00' && seen.wake <= '09:01', seen.wake);
  await h.world.stop();
}

console.log('sleep runs straight into a rest window:');
{
  at('2026-11-02T21:50:00+08:00');
  const h = harness({ quietMinutes: 10, sleepWindow: '22:00-08:00', restWindows: '07:30-09:00', bedtimeGraceMinutes: 0 });
  await boot(h);
  advance(10); // 22:00
  h.world.tick();
  check('the sleep hint still goes out on time', h.hints.length === 1 && h.hints[0].spec.meta.kind === 'sleep', h.hints.map((x) => x.spec.meta.kind).join(','));

  at('2026-11-03T07:45:00+08:00');
  h.world.tick();
  check('no wake hint while the sleep window is still running', h.hints.length === 1);

  at('2026-11-03T08:00:00+08:00');
  h.world.tick();
  check('the wake hint is not swallowed by the rest window', h.hints.length === 2 && h.hints[1].spec.meta.kind === 'wake', h.hints.map((x) => x.spec.meta.kind).join(','));
  check('the night is closed before the rest begins', statusOf(h).sleep.phase === null && statusOf(h).sleep.asleepAt === null);

  at('2026-11-03T08:30:00+08:00');
  h.world.tick();
  check('the rest window still keeps it quiet', h.pushes.length === 0);

  at('2026-11-03T09:05:00+08:00');
  h.world.tick();
  check('the rest ending restarts the quiet clock', h.pushes.length === 0);

  advance(10); // 09:15
  h.world.tick();
  check('waking resumes once the quiet time is up again', h.pushes.length === 1);
  await h.world.stop();
}

console.log('bedtime grace: a good-night in the grace period is not a wake-up:');
{
  at('2026-11-02T21:50:00+08:00');
  const h = harness({ sleepWindow: '22:00-08:00' });
  await boot(h);
  advance(10); // 22:00 预告
  h.world.tick();
  advance(5); // 22:05 主人回了一句晚安
  addEvent(h, 'clawbridge.message', { at: Date.parse('2026-11-02T22:05:00+08:00') });
  h.world.tick();
  check('saying good-night in the grace period is not counted', statusOf(h).sleep.wokeCount === 0);
  check('no woken hint in the grace period', !h.hints.some((x) => x.spec.meta.kind === 'woken'));
  check('the grace period does not restart on talk', h.hints.length === 1);

  advance(15); // 22:20
  h.world.tick();
  check('the sleep hint still lands on schedule', h.hints.length === 2 && h.hints[1].spec.meta.kind === 'sleep');
  check('the status names the phase', statusOf(h).sleep.phase === 'asleep');
  check('the status records when it fell asleep', Boolean(statusOf(h).sleep.asleepAt));
  check('no nudge is announced while it sleeps', statusOf(h).plan.nextNudgeAt === null && statusOf(h).willingness.nextNudgeInMinutes === null);

  advance(30); // 22:35 睡着以后又来消息（距离上一句已经安静 30 分钟）
  addEvent(h, 'clawbridge.message', { at: Date.parse('2026-11-02T22:35:00+08:00') });
  h.world.tick();
  check('a message after falling asleep counts once', statusOf(h).sleep.wokeCount === 1);
  await h.world.stop();
}

console.log('bedtime grace: zero means one single hint:');
{
  at('2026-11-02T21:50:00+08:00');
  const h = harness({ sleepWindow: '22:00-08:00', bedtimeGraceMinutes: 0 });
  await boot(h);
  advance(10);
  h.world.tick();
  check('with no grace the sleep hint goes out at once', h.hints.length === 1 && h.hints[0].spec.meta.kind === 'sleep', h.hints.map((x) => x.spec.meta.kind).join(','));
  advance(60);
  h.world.tick();
  check('and it is sent only once', h.hints.length === 1);
  check('the phase is asleep right away', statusOf(h).sleep.phase === 'asleep');
  await h.world.stop();
}

console.log('bedtime grace: too short a window keeps one single hint:');
{
  at('2026-11-02T21:50:00+08:00');
  const h = harness({ sleepWindow: '22:00-22:10' });
  await boot(h);
  advance(10);
  h.world.tick();
  check('a 10 minute window is not split in two', h.hints.length === 1 && h.hints[0].spec.meta.kind === 'sleep', h.hints.map((x) => x.spec.meta.kind).join(','));
  await h.world.stop();
}

console.log('sleep hints can be turned off:');
{
  at('2026-11-02T21:50:00+08:00');
  const h = harness({ sleepWindow: '22:00-08:00', sleepHint: false });
  await boot(h);
  advance(10);
  h.world.tick();
  at('2026-11-03T08:00:00+08:00');
  h.world.tick();
  check('no sleep or wake hint when sleepHint is off', h.hints.length === 0);
  await h.world.stop();

  const none = harness({ sleepWindow: '' });
  await boot(none);
  advance(10);
  none.world.tick();
  check('no hints without a sleep window', none.hints.length === 0);
  await none.world.stop();
}

console.log('a restart inside the window does not re-send the bedtime hint:');
{
  at('2026-11-02T22:10:00+08:00');
  const h = harness({ sleepWindow: '22:00-08:00' });
  await boot(h);
  h.world.tick();
  check('no bedtime hint on a late start', h.hints.length === 0);
  const h2 = harness(h.cfg, { dir: h.dir });
  await boot(h2);
  h2.world.tick();
  check('still none after a restart', h2.hints.length === 0);
  await h.world.stop();
  await h2.world.stop();
}

console.log('a night left open is closed on the next start:');
{
  at('2026-11-02T21:58:00+08:00');
  const h = harness({ sleepWindow: '22:00-23:00' });
  await boot(h);
  advance(3);
  h.world.tick();
  check('the test night is open', h.world.state.sleep.nightKey !== null, String(h.world.state.sleep.nightKey));
  await h.world.stop();

  // 把时钟拨到第二天白天，重新启动（模拟睡着后关了程序）
  at('2026-11-03T10:00:00+08:00');
  const h2 = harness({ sleepWindow: '22:00-23:00' }, { dir: h.dir });
  await boot(h2);
  check('the stale night is cleared at start', h2.world.state.sleep.nightKey === null, JSON.stringify(h2.world.state.sleep));
  check('and its wake-up count does not leak into the new day', h2.world.state.sleep.wokeCount === 0);
  check('no wake hint is sent for a night that already ended', h2.hints.length === 0, String(h2.hints.length));
  await h2.world.stop();
}

console.log('the first wake-up of a night does not wait for a gap:');
{
  at('2026-11-02T21:58:00+08:00');
  const h = harness({ sleepWindow: '22:00-08:00', bedtimeGraceMinutes: 0, wakeGapMinutes: 30 });
  await boot(h);
  advance(2);
  h.world.tick(); // 22:00 正式入睡
  check('asleep first', h.world.state.sleep.asleepAt !== null);
  advance(1);
  addEvent(h, 'desktop-pet.message'); // 22:01，刚睡着就有人说话
  h.world.tick();
  check('a word right after falling asleep counts as one wake-up', h.world.state.sleep.wokeCount === 1, JSON.stringify(h.world.state.sleep));
  advance(5);
  addEvent(h, 'desktop-pet.message');
  h.world.tick();
  check('a second word soon after is the same burst', h.world.state.sleep.wokeCount === 1);
  advance(31);
  addEvent(h, 'desktop-pet.message');
  h.world.tick();
  check('a word after a long silence is a new burst', h.world.state.sleep.wokeCount === 2);
  await h.world.stop();
}

console.log('counting wake-ups:');
{
  at('2026-11-02T21:55:00+08:00');
  const h = harness({ sleepWindow: '22:00-08:00', wakeGapMinutes: 30 });
  await boot(h);
  advance(25);
  h.world.tick();
  advance(30);
  h.world.tick();

  advance(1);
  addEvent(h, 'qq-official.message');
  h.world.tick();
  check('the first interruption counts once', h.world.state.sleep.wokeCount === 1, JSON.stringify({ meta: h.hints.map((x) => x.spec.meta.kind), sleep: h.world.state.sleep }));
  check('one archived woke event', h.archived.filter((x) => x.event.type === 'rhythm.woke').length === 1);
  check('the archived record is not delivered', h.archived[0].opts?.deliver === false);
  check('a woken hint is queued', h.hints.filter((x) => x.spec.meta.kind === 'woken').length === 1);
  check('the woken hint rides on piggyback', h.hints.filter((x) => x.spec.meta.kind === 'woken')[0]?.opts?.trigger === 'piggyback');

  advance(10); // 同一场聊天，30 分钟内
  addEvent(h, 'clawbridge.message');
  h.world.tick();
  check('more messages in the same burst do not count again', h.world.state.sleep.wokeCount === 1);

  advance(31); // 两次说话之间真的安静了 30 分钟以上
  addEvent(h, 'desktop-pet.message');
  h.world.tick();
  check('a new burst after real silence counts again', h.world.state.sleep.wokeCount === 2);
  check('the source of the last wake-up is recorded', h.world.state.sleep.lastWokeBy === 'desktop-pet.message');

  // 一直聊着，即使距上次「计数」超过 30 分钟也不能再记一次
  advance(5);
  addEvent(h, 'clawbridge.message');
  h.world.tick();
  advance(5);
  addEvent(h, 'clawbridge.message');
  h.world.tick();
  check('a continuous chat never counts twice', h.world.state.sleep.wokeCount === 2);

  advance(60);
  addEvent(h, 'coopanion.alarm', { origin: 'internal' });
  addEvent(h, 'desktop-pet.self');
  h.world.tick();
  check('internal and self events are not wake-ups', h.world.state.sleep.wokeCount === 2);
  await h.world.stop();
}

console.log('the woken hint expires:');
{
  at('2026-11-02T21:55:00+08:00');
  const h = harness({ sleepWindow: '22:00-08:00' });
  await boot(h);
  advance(25);
  h.world.tick();
  advance(30);
  h.world.tick();
  advance(1);
  addEvent(h, 'qq-official.message');
  h.world.tick();
  const hint = h.hints.find((x) => x.spec.meta.kind === 'woken');
  check('a fresh woken hint renders', typeof hint.spec.render() === 'string');
  check('its text names the source with the alias', String(hint.spec.render()).includes('QQ'));
  advance(2);
  check('the woken hint is dropped after 90 seconds', hint.spec.render() === null);

  const short = harness({ sleepWindow: '22:00-08:00', wakeHintSeconds: 10 });
  await boot(short);
  advance(25);
  short.world.tick();
  advance(30);
  short.world.tick();
  advance(1);
  addEvent(short, 'qq-official.message');
  short.world.tick();
  const quick = short.hints.find((x) => x.spec.meta.kind === 'woken');
  check('a custom freshness window applies', typeof quick.spec.render() === 'string');
  advance(1);
  check('and expires after that many seconds', quick.spec.render() === null);
  await short.world.stop();
  await h.world.stop();
}

console.log('wakeHint can be turned off:');
{
  at('2026-11-02T22:05:00+08:00');
  const h = harness({ sleepWindow: '22:00-08:00', wakeHint: false });
  await boot(h);
  advance(25);
  h.world.tick();
  advance(30);
  h.world.tick();
  addEvent(h, 'qq-official.message');
  h.world.tick();
  check('the wake-up is still counted', h.world.state.sleep.wokeCount === 1);
  check('no woken hint when wakeHint is off', !h.hints.some((x) => x.spec.meta.kind === 'woken'), h.hints.map((x) => x.spec.meta.kind + ':' + String(x.spec.render())).join('|'));
  await h.world.stop();
}

console.log('editable messages file:');
{
  at('2026-11-02T21:50:00+08:00');
  const h = harness({ sleepWindow: '22:00-08:00' });
  const file = messagesPath(join(h.dir, 'deployment', 'data'));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ version: 1, zh: { sleep: 'CUSTOM {at} 该睡了' } }), 'utf8');
  await boot(h);
  advance(10);
  h.world.tick();
  advance(10);
  h.world.tick();
  advance(10);
  h.world.tick();
  check('custom wording is used', String(h.hints.find((x) => x.spec.meta.kind === 'sleep')?.spec.render()).includes('CUSTOM'));
  await h.world.stop();

  const fresh = harness();
  await boot(fresh);
  check('a default template is created on first run', existsSync(messagesPath(join(fresh.dir, 'deployment', 'data'))));
  await fresh.world.stop();
}

console.log('public status file:');
{
  at('2026-11-02T21:50:00+08:00');
  const h = harness({ sleepWindow: '22:00-08:00' });
  await boot(h);
  advance(10); // 22:00 预告
  h.world.tick();
  advance(20); // 22:30 正式入睡之后
  h.world.tick();
  advance(1);
  addEvent(h, 'clawbridge.message');
  h.world.tick();
  const status = JSON.parse(readFileSync(join(h.dir, 'deployment', 'data', 'rhythm', 'status.json'), 'utf8'));
  check('status says the bot is asleep', status.sleep.active === true);
  check('status reports when the window ends', status.sleep.endsAt === '08:00');
  check('status reports the wake-up count', status.sleep.wokeCount === 1, JSON.stringify(status.sleep));
  check('status reports who woke it', status.sleep.lastWokeBy === 'clawbridge.message');
  await h.world.stop();
}

// ── 26. 内容感知：默认只给事实 ────────────────────────────────────────────
console.log('context facts by default (no quotes):');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ contextStaleMinutes: 120 });
  await boot(h);
  advance(1);
  h.events.push({
    cursor: 1, type: 'desktop-pet.self', ts: new Date(clock).toISOString(), source: 'desktop-pet', origin: 'external',
    text: '我先去忙一会儿', meta: { kind: 'say', beats: [{ text: '我先去忙一会儿' }] },
  });
  h.world.tick();
  advance(14);
  h.world.tick();
  const text = String(h.pushes[0].spec.render());
  check('the default wake-up mentions the unanswered outreach', text.includes('你前面说过一句'), text);
  check('but it does not quote anything', !text.includes('「'), text);
  check('the wording is channel neutral', !text.includes('气泡'), text);
  await h.world.stop();
}

console.log('quotes only when context may be stale:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ contextStaleMinutes: 10 });
  await boot(h);
  advance(1);
  addEvent(h, 'desktop-pet.message');
  h.events[h.events.length - 1].text = '【害羞】今天好累 <wink>';
  advance(1);
  h.events.push({
    cursor: h.events.length + 1, type: 'desktop-pet.self', ts: new Date(clock).toISOString(),
    source: 'desktop-pet', origin: 'external', text: '【笑】我先去忙了', meta: { kind: 'say', beats: [{ text: '【笑】我先去忙了' }] },
  });
  advance(15);
  h.world.tick();
  const text = String(h.pushes[0].spec.render());
  check('a quote appears after a long quiet stretch', text.includes('最后一次对话'), text);
  check('the quote keeps the words but strips markers', text.includes('今天好累') && !text.includes('【害羞】') && !text.includes('<wink>'), text);
  check('its own line is quoted too', text.includes('] 你说') && text.includes('我先去忙了'), text);
  await h.world.stop();
}

console.log('a context handoff triggers quotes even when the quiet is short:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ contextStaleMinutes: 120 });
  await boot(h);
  advance(1);
  addEvent(h, 'desktop-pet.message');
  h.events[h.events.length - 1].text = '刚才说到哪了';
  h.world.onHandoffEnded();
  advance(15);
  h.world.tick();
  const text = String(h.pushes[0].spec.render());
  check('handoff makes the next nudge quote', text.includes('最后一次对话') && text.includes('刚才说到哪了'), text);
  await h.world.stop();
}

console.log('a zero staleness threshold quotes every time:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 2, contextStaleMinutes: 0 });
  await boot(h);
  advance(1);
  addEvent(h, 'desktop-pet.message');
  h.events[h.events.length - 1].text = '刚说完一句';
  advance(2);
  h.world.tick();
  const text = String(h.pushes[0].spec.render());
  check('a two minute quiet stretch already quotes', text.includes('最后一次对话') && text.includes('刚说完一句'), text);
  await h.world.stop();
}

console.log('a poke is not a message and never gets quoted:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 2, contextStaleMinutes: 0 });
  await boot(h);
  advance(1);
  addEvent(h, 'desktop-pet.touch', { meta: { kind: 'pet' } });
  h.events[h.events.length - 1].text = '开发鱼把你拎起来';
  advance(2);
  h.world.tick();
  const text = String(h.pushes[0].spec.render());
  check('the poke is not quoted as the last message', !text.includes('最后一次对话'), text);
  check('and it does not bring a channel line either', !text.includes('最后一次对话在'), text);
  await h.world.stop();
}

console.log('a group message is never quoted as the person\'s last line:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ contextStaleMinutes: 10 });
  writeChannels(h, [{ channel: 'qq-official', alias: 'QQ', senders: ['u1'] }]);
  await boot(h);
  advance(1);
  addEvent(h, 'qq-official.message', { meta: { conv: { kind: 'group', id: 'g1' } } });
  h.events[h.events.length - 1].text = '群友甲说的话';
  advance(1);
  h.events.push({
    cursor: h.events.length + 1, type: 'qq-official.message', ts: new Date(clock).toISOString(),
    source: 'qq', origin: 'external', text: '私聊里说的话', senderKey: 'u1',
    meta: { conv: { kind: 'private', id: 'u1' } },
  });
  advance(15);
  h.world.tick();
  const text = String(h.pushes[0].spec.render());
  check('the private line is quoted', text.includes('私聊里说的话'), text);
  check('the group line is not quoted', !text.includes('群友甲说的话'), text);
  await h.world.stop();
}

console.log('a group message still counts as someone talking:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ contextStaleMinutes: 10 });
  await boot(h);
  advance(1);
  h.events.push({
    cursor: h.events.length + 1, type: 'desktop-pet.self', ts: new Date(clock).toISOString(),
    source: 'desktop-pet', origin: 'external', text: '我先说一句', meta: { kind: 'say', beats: [{ text: '我先说一句' }] },
  });
  advance(1);
  addEvent(h, 'qq-official.message', { meta: { conv: { kind: 'group', id: 'g1' } } });
  advance(15);
  h.world.tick();
  const text = String(h.pushes[0].spec.render());
  check('its own line is not reported as unanswered', !text.includes('还没人接话'), text);
  await h.world.stop();
}

console.log('the prompt carries no configurable name:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ contextStaleMinutes: 10 });
  await boot(h);
  advance(1);
  addEvent(h, 'desktop-pet.message');
  advance(15);
  h.world.tick();
  const text = String(h.pushes[0].spec.render());
  check('the opening only reports the quiet', text.includes('安静了约 15 分钟'), text);
  check('no leftover placeholder reaches the body', !text.includes('{user}'), text);
  await h.world.stop();
}


{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'clawbridge', alias: '微信', senders: [] }]);
  await boot(h);
  advance(15);
  h.world.tick();
  const tap = h.world.outputTap();
  tap.onEvent({ type: 'response.output_item.added', item: { type: 'function_call', name: 'clawbridge_send', call_id: 'c1' } });
  tap.onEvent({ type: 'response.function_call_arguments.done', item_id: 'c1', arguments: JSON.stringify({ text: '晚上见' }) });
  advance(10);
  h.world.tick();
  const text = String(h.pushes[1].spec.render());
  check('the stream capture is used for the quote', text.includes('] 你说') && text.includes('晚上见'), text);
  check('the channel is named once, by the exchange line', text.includes('最后一次对话在微信') && !/你说（[^）]*微信）/.test(text), text);
  await h.world.stop();
}

console.log('quote: the anchor is what it said, and the line before it:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'qq-official', alias: 'QQ', senders: ['10001'] }]);
  await boot(h);
  h.events.push({
    cursor: 1, type: 'qq-official.message', ts: new Date(clock).toISOString(), source: 'qq', origin: 'external',
    text: '\u4f60\u5728\u5417', senderKey: '10001', meta: { conv: { kind: 'private', id: '10001' } },
  });
  advance(1);
  saidOn(h, 'qq-official', '\u5728\u7684\uff0c\u600e\u4e48\u4e86', clock);
  advance(20);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('a trusted id quotes the person line and its own reply', text.includes('\u4f60\u5728\u5417') && text.includes('\u5728\u7684\uff0c\u600e\u4e48\u4e86'), text);
  // 开头句里也有「跟你说话」，所以比的是带冒号的引用行。
  check('the person line comes first', text.indexOf('\u4f60\u5728\u5417') < text.lastIndexOf('\u4f60\u8bf4\uff1a'), text);
  await h.world.stop();
}

console.log('quote: no ids means the channel name and its own line only:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'qq-official', alias: 'QQ', senders: [] }]);
  await boot(h);
  h.events.push({
    cursor: 1, type: 'qq-official.message', ts: new Date(clock).toISOString(), source: 'qq', origin: 'external',
    text: '\u8fd9\u4e2a\u4e1c\u897f\u4fee\u597d\u4e86\u5417', senderKey: '10001', meta: { conv: { kind: 'private', id: '10001' } },
  });
  advance(1);
  saidOn(h, 'qq-official', '\u8fd8\u5728\u641e', clock);
  advance(20);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('the channel is named but the person text stays out', text.includes('\u6700\u540e\u4e00\u6b21\u5bf9\u8bdd\u5728QQ') && !text.includes('\u8fd9\u4e2a\u4e1c\u897f\u4fee\u597d\u4e86\u5417'), text);
  check('its own line is still quoted', text.includes('\u8fd8\u5728\u641e'), text);
  await h.world.stop();
}

console.log('quote: a channel nobody listed stays silent, but its own words do not:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  await boot(h);
  h.events.push({
    cursor: 1, type: 'telegram.message', ts: new Date(clock).toISOString(), source: 'telegram', origin: 'external',
    text: '\u8fd9\u662f\u964c\u751f\u4eba\u7684\u8bdd', senderKey: '42',
  });
  advance(1);
  saidOn(h, 'telegram', '\u5f85\u4f1a\u513f\u56de\u4f60', clock);
  advance(20);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('an unlisted channel is never named', !text.includes('\u6700\u540e\u4e00\u6b21\u5bf9\u8bdd'), text);
  check('and the stranger text stays out', !text.includes('\u8fd9\u662f\u964c\u751f\u4eba\u7684\u8bdd'), text);
  check('only the unanswered fact is left', text.includes('\u4f60\u524d\u9762\u8bf4\u8fc7\u4e00\u53e5'), text);
  await h.world.stop();
}

console.log('quote: the chat window needs no settings at all:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  await boot(h);
  addEvent(h, 'desktop-pet.message');
  h.events[h.events.length - 1].text = '\u4eca\u5929\u7d2f\u6b7b\u4e86';
  advance(1);
  saidOn(h, 'desktop-pet', '\u90a3\u5148\u6b47\u4f1a', clock);
  advance(20);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('the chat window quotes without any table row', text.includes('\u4eca\u5929\u7d2f\u6b7b\u4e86') && text.includes('\u90a3\u5148\u6b47\u4f1a'), text);
  await h.world.stop();
}

console.log('quote sanitising:');
{
  check('markers are stripped', ctxmod.sanitizeQuote('【害羞】你好<wink> sticker:cute') === '你好');
  check('a pure marker quote is dropped', ctxmod.sanitizeQuote('【笑】<wink>') === '');
  check(
    'a qq envelope prefix is stripped too',
    ctxmod.sanitizeQuote('#7 [私聊 14:17] 某某(1A2B3C): 那半个西瓜还在，吃了它？') === '某某(1A2B3C): 那半个西瓜还在，吃了它？',
    ctxmod.sanitizeQuote('#7 [私聊 14:17] 某某(1A2B3C): 那半个西瓜还在，吃了它？'),
  );
  check(
    'the envelope prefix is stripped',
    ctxmod.sanitizeQuote('[微信 13:44:13] o9cq80-EXAMPLEopenid000000000: 两个柠檬被开发鱼偷吃了') === 'o9cq80-EXAMPLEopenid000000000: 两个柠檬被开发鱼偷吃了',
    ctxmod.sanitizeQuote('[微信 13:44:13] o9cq80-EXAMPLEopenid000000000: 两个柠檬被开发鱼偷吃了'),
  );
  const long = '一'.repeat(80);
  const cut = ctxmod.sanitizeQuote(long);
  check('long quotes are truncated', cut.endsWith('…') && [...cut].length === ctxmod.MAX_QUOTE_CHARS + 1, String([...cut].length));
}

console.log('contextAware off falls back to the plain wake-up:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ contextAware: false });
  await boot(h);
  advance(1);
  h.events.push({
    cursor: 1, type: 'desktop-pet.self', ts: new Date(clock).toISOString(), source: 'desktop-pet', origin: 'external',
    text: '我说了一句', meta: { kind: 'say', beats: [{ text: '我说了一句' }] },
  });
  h.world.tick();
  advance(14);
  h.world.tick();
  const text = String(h.pushes[0].spec.render());
  check('no fact line when contextAware is off', !text.includes('你前面说过一句'), text);
  check('no quotes when contextAware is off', !text.includes('「'), text);
  await h.world.stop();
}

console.log('closing lines rotate:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 5 });
  await boot(h);
  advance(15);
  h.world.tick();
  advance(5);
  h.world.tick();
  advance(5);
  h.world.tick();
  const texts = h.pushes.map((p) => String(p.spec.render()));
  check('three wake-ups share one stable closing', new Set(texts.map((x) => x.split('\n').at(-1))).size === 1, texts.join(' || '));
  check('every closing keeps the tools option', texts.every((x) => x.split('\n').at(-1).includes('工具')), texts.join(' || '));
  check('none of them mentions a specific channel', texts.every((x) => !x.includes('气泡')), texts.join(' || '));
  await h.world.stop();
}

// ── 27. 影子模式：只算不发 ────────────────────────────────────────────────
console.log('dry run:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ dryRun: true });
  await boot(h);
  advance(15);
  h.world.tick();
  check('nothing is delivered in shadow mode', h.pushes.length === 0);
  check('the daily counter does not move', h.world.state.nudgesToday === 0);
  const status = JSON.parse(readFileSync(join(h.dir, 'deployment', 'data', 'rhythm', 'status.json'), 'utf8'));
  check('status marks the shadow mode', status.plan.shadow === true);
  check('status exposes the next planned nudge', typeof status.plan.nextNudgeAt === 'string', JSON.stringify(status.plan));
  check('the lamp says it is in shadow mode', h.world.webUi('zh').lamps[0].hint.includes('影子'));
  advance(14);
  h.world.tick();
  check('shadow mode does not nudge on every tick', h.pushes.length === 0);
  await h.world.stop();
}

// ── 28. 渠道别名与退避的两条例外 ─────────────────────────────────────────
console.log('channel aliases:');
{
  const h = harness();
  await boot(h);
  check('a known prefix maps to a readable name', h.world.channelLabel('clawbridge.message') === '微信');
  check('unknown prefixes fall back to the prefix', h.world.channelLabel('foo.message') === 'foo');
  await h.world.stop();
}

console.log('a reply is not an outreach attempt:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ backoffAfter: 1, quietMinutes: 10 });
  await boot(h);
  check('a replied turn does not count', (() => {
    h.world.attempt = { at: clock, spoke: true, replied: true, calls: [] };
    h.world.settleAttempt();
    return h.world.state.unanswered === 0;
  })());
  check('an unanswered outreach still counts', (() => {
    h.world.attempt = { at: clock, spoke: true, replied: false, calls: [] };
    h.world.settleAttempt();
    return h.world.state.unanswered === 1;
  })());
  await h.world.stop();
}

console.log('a channel-reported send failure is not counted:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ backoffAfter: 1, quietMinutes: 10 });
  await boot(h);
  h.world.attempt = { at: clock, spoke: true, replied: false, calls: [] };
  advance(1);
  addEvent(h, 'clawbridge.send-failed');
  h.events[h.events.length - 1].meta = { tool: 'clawbridge_send' };
  h.world.settleAttempt();
  check('a failed send does not count as ignored', h.world.state.unanswered === 0, String(h.world.state.unanswered));
  await h.world.stop();
}

// ── 29. 发送回执核对：失败的那一轮不进退避 ────────────────────────────────
console.log('send receipts from the session record:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ backoffAfter: 1, quietMinutes: 10, verifySpeakReceipts: true });
  await boot(h);
  const dataDir = join(h.dir, 'deployment', 'data');
  const record = (callId, output) => JSON.stringify({ item: { type: 'function_call_output', call_id: callId, output } });
  writeFileSync(join(dataDir, 'session-main.jsonl'), [
    record('call_ok', '[wx] 送达 09:25 32字'),
    record('call_fail', '[wx] 失败:上下文已过期'),
    record('call_fail2', '[wx] 失败:24 小时窗口已过期'),
  ].join('\n') + '\n', 'utf8');

  h.world.attempt = { at: clock, spoke: true, replied: false, calls: ['call_fail'] };
  h.world.settleAttempt();
  check('a failed receipt does not count', h.world.state.unanswered === 0, String(h.world.state.unanswered));

  h.world.attempt = { at: clock, spoke: true, replied: false, calls: ['call_ok'] };
  h.world.settleAttempt();
  check('a delivered receipt still counts', h.world.state.unanswered === 1, String(h.world.state.unanswered));

  h.world.attempt = { at: clock, spoke: true, replied: false, calls: ['call_missing'] };
  h.world.settleAttempt();
  check('a missing receipt falls back to counting', h.world.state.unanswered === 2, String(h.world.state.unanswered));

  // 微信失败但改用气泡成功：这一轮确实送达了，要算
  h.world.attempt = { at: clock, spoke: true, replied: false, calls: ['call_fail', 'call_ok'] };
  h.world.settleAttempt();
  check('a fallback success still counts', h.world.state.unanswered === 3, String(h.world.state.unanswered));

  // 全部失败：不计
  h.world.attempt = { at: clock, spoke: true, replied: false, calls: ['call_fail', 'call_fail2'] };
  h.world.settleAttempt();
  check('when every receipt failed it does not count', h.world.state.unanswered === 3, String(h.world.state.unanswered));
  await h.world.stop();

  const off = harness({ backoffAfter: 1, verifySpeakReceipts: false });
  await boot(off);
  off.world.attempt = { at: clock, spoke: true, replied: false, calls: ['call_fail'] };
  off.world.settleAttempt();
  check('receipt checking can be turned off', off.world.state.unanswered === 1);
  await off.world.stop();
}

// ── 30. 主人状态探测 ──────────────────────────────────────────────────────
/** 注入探测结果并等「探测 + 唤醒」跑完。 */
const usePresence = (h, presence) => {
  h.world.opts.detectPresence = async () => ({ ...presence, at: clock });
};
const settlePresence = async (h) => {
  const pending = h.world.nudgePromise;
  if (pending) await pending;
  // 提示词是先探测再发，异步落到 pushDeferred；让 then 跑完再断言
  await new Promise((resolve) => setTimeout(resolve, 20));
};

console.log('settle: one info line says why a round was not counted:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 15 });
  const lines = [];
  h.host.log.info = (msg, data) => { if (String(msg).includes('这一轮结算')) lines.push({ msg, data }); };
  await boot(h);
  h.world.attempt = { at: clock, spoke: false, replied: false, calls: [] };
  h.world.settleAttempt();
  check('a silent round says so', lines.at(-1)?.data?.reason === 'silent', JSON.stringify(lines.at(-1)));
  check('and the count stays put', h.world.state.unanswered === 0);
  h.world.attempt = { at: clock, spoke: true, replied: false, calls: [] };
  h.world.settleAttempt();
  check('a round it spoke in counts as unanswered', lines.at(-1)?.data?.reason === 'unanswered' && h.world.state.unanswered === 1, JSON.stringify(lines.at(-1)));
  await h.world.stop();
}

console.log('manual nudge: it probes again instead of trusting the cache:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ awayDetection: true });
  let locked = false;
  let probes = 0;
  h.world.opts.detectPresence = async () => { probes += 1; return { locked, idleSeconds: 0, at: clock }; };
  await boot(h);
  await h.world.currentPresence();
  check('the first probe says the screen is unlocked', h.world.presenceCache?.presence.locked === false);
  const before = probes;
  locked = true;
  await h.world.webUi('zh').invoke('nudge', 'nudge.now');
  await settlePresence(h);
  check('clicking the button probes again', probes > before, String(probes));
  const text = String(h.pushes.at(-1)?.spec.render() ?? '');
  check('the manual nudge tells the pet the screen is locked', text.includes('屏幕锁着'), text);
  await h.world.stop();
}

console.log('presence: locked shows in the prompt:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ awayDetection: true });
  usePresence(h, { locked: true, idleSeconds: 0 });
  await boot(h);
  advance(15);
  h.world.tick();
  await settlePresence(h);
  const text = String(h.pushes[0]?.spec.render());
  check('the locked state reaches the prompt', text.includes('不在电脑前（屏幕锁着）'), text);
  const status = JSON.parse(readFileSync(join(h.dir, 'deployment', 'data', 'rhythm', 'status.json'), 'utf8'));
  check('status.json records the presence', status.presence?.state === 'locked', JSON.stringify(status.presence));
  await h.world.stop();
}

console.log('presence: idle minutes show up:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ awayDetection: true, awayIdleMinutes: 10 });
  usePresence(h, { locked: false, idleSeconds: 1200 });
  await boot(h);
  advance(15);
  h.world.tick();
  await settlePresence(h);
  const text = String(h.pushes[0]?.spec.render());
  check('the idle minutes reach the prompt', text.includes('电脑已经 20 分钟没动过了'), text);
  check('and the locked wording is not mixed in', !text.includes('屏幕锁着'), text);
  await h.world.stop();
}

console.log('presence: locked wins and idle is omitted:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ awayDetection: true, awayIdleMinutes: 10 });
  usePresence(h, { locked: true, idleSeconds: 1200 });
  await boot(h);
  advance(15);
  h.world.tick();
  await settlePresence(h);
  const text = String(h.pushes[0]?.spec.render());
  check('the locked fact is shown', text.includes('屏幕锁着'), text);
  check('the idle fact is not diluted in', !text.includes('没动过'), text);
  await h.world.stop();
}

console.log('presence: unknown and opt-outs add nothing:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ awayDetection: true });
  usePresence(h, { locked: null, idleSeconds: null });
  await boot(h);
  advance(15);
  h.world.tick();
  await settlePresence(h);
  const text = String(h.pushes[0]?.spec.render());
  check('an unknown state adds no line', !text.includes('电脑前') && !text.includes('没有输入'), text);
  await h.world.stop();

  at('2026-11-02T09:00:00+08:00');
  const off = harness({ awayDetection: true, awayHint: false });
  usePresence(off, { locked: true, idleSeconds: 0 });
  await boot(off);
  advance(15);
  off.world.tick();
  await settlePresence(off);
  const offText = String(off.pushes[0]?.spec.render());
  check('awayHint off keeps the prompt clean', !offText.includes('电脑前'), offText);
  await off.world.stop();
}

console.log('presence: pauseWhenLocked defers the wake-up:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ awayDetection: true, pauseWhenLocked: true });
  usePresence(h, { locked: true, idleSeconds: 0 });
  await boot(h);
  advance(15);
  h.world.tick();
  await settlePresence(h);
  check('a locked screen skips the wake-up', h.pushes.length === 0);

  usePresence(h, { locked: false, idleSeconds: 0 });
  h.world.presenceCache = null;
  advance(2); // 越过 60 秒的压制
  h.world.tick();
  await settlePresence(h);
  check('after unlocking it wakes up on the next tick', h.pushes.length === 1, String(h.pushes.length));
  await h.world.stop();
}

console.log('presence: disabled means no probe at all:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ awayDetection: false });
  let probes = 0;
  h.world.opts.detectPresence = async () => { probes += 1; return { locked: true, idleSeconds: 0, at: clock }; };
  await boot(h);
  advance(15);
  h.world.tick();
  await settlePresence(h);
  check('no probe when the feature is off', probes === 0);
  check('and the prompt stays plain', !String(h.pushes[0]?.spec.render()).includes('电脑前'));
  await h.world.stop();
}

// ── 31. 探测脚本与模式 ────────────────────────────────────────────────────
console.log('presence script parsing:');
{
  check('lock-only output parses', String(presenceMod.parseProbe('locked=true').locked) === 'true');
  check('lock-only false parses', presenceMod.parseProbe('locked=false').locked === false);
  const full = presenceMod.parseProbe('desktop=Default\nidle_seconds=12.5');
  check('full output gives desktop and idle', full.locked === false && full.idleSeconds === 12.5);
  const winlogon = presenceMod.parseProbe('desktop=Winlogon\nidle_seconds=3');
  check('Winlogon counts as locked', winlogon.locked === true);
  check('no output means unknown', presenceMod.parseProbe('').locked === null);
}

console.log('presence: probe mode follows the setting:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ awayDetection: true });
  let seen = null;
  h.world.opts.detectPresence = async (opts) => { seen = opts; return { locked: false, idleSeconds: null, at: clock }; };
  await boot(h);
  advance(15);
  h.world.tick();
  await settlePresence(h);
  check('lock-only probe by default', seen?.full === false, JSON.stringify(seen));
  await h.world.stop();

  at('2026-11-02T09:00:00+08:00');
  const h2 = harness({ awayDetection: true, awayIdleProbe: true });
  let seen2 = null;
  h2.world.opts.detectPresence = async (opts) => { seen2 = opts; return { locked: false, idleSeconds: 600, at: clock }; };
  await boot(h2);
  advance(15);
  h2.world.tick();
  await settlePresence(h2);
  check('full probe when the setting is on', seen2?.full === true, JSON.stringify(seen2));
  await h2.world.stop();
}

// ── 32. 做梦 ──────────────────────────────────────────────────────────────
console.log('dream: one nightly plan, the bot is asked to write the diary:');
{
  at('2026-11-02T21:50:00+08:00');
  const h = harness({
    sleepWindow: '22:00-08:00',
    dreamEnabled: true,
    dreamChance: 1,
    dreamAfterMinutes: 60,
    dreamMaxPerNight: 1,
  });
  // 三颗骰子：做不做 / 几点 / 类型
  const seq = [0.5, 0.5, 0];
  let n = 0;
  h.world.opts.random = () => seq[Math.min(n++, seq.length - 1)];
  h.world.opts.cfg.userName = '主人';
  await boot(h);
  advance(10); // 22:00 入夜（预告）
  h.world.tick();
  advance(20); // 22:20 正式入睡之后才掷骰
  h.world.tick();
  const plan = h.world.state.sleep.dreamPlan;
  check('a dream plan is rolled at bedtime', plan !== null, JSON.stringify(plan));
  check('the plan lands inside the window', plan !== null && new Date(plan.at).getHours() === 3, plan ? new Date(plan.at).toISOString() : '');

  advance(300); // 03:20
  h.world.tick();
  const recorded = JSON.parse(JSON.stringify(h.world.state.sleep.dreams));
  const dreamHint = h.hints.find((x) => x.spec.meta.kind === 'dream');
  const dreamText = String(dreamHint?.spec.render());
  check('the dream hint is sent', Boolean(dreamHint));
  check('it carries a dream type', dreamText.includes('【天马行空的】'), dreamText + ' @@ asleepAt=' + String(h.world.state.sleep.asleepAt));
  check('it points at the diary path', dreamText.includes('partner/dreams.md'), dreamText);
  check('recording is mandatory and appended', dreamText.includes('必做') && dreamText.includes('追加写入'), dreamText);
  check('it asks for a themed dream fragment', dreamText.includes('梦境片段') && dreamText.includes('不要笼统写'), dreamText);
  check('the heading carries the full date', /## 2026-11-03 周[一二三四五六日] 03:20/.test(dreamText), dreamText);
  check('no tool name is hardcoded', !dreamText.includes('pet_act'), dreamText);
  check('the plan is consumed', h.world.state.sleep.dreamPlan === null);
  check('the dream record exists without captured text', recorded.length === 1 && recorded[0].text === '', JSON.stringify(recorded));

  at('2026-11-03T08:00:00+08:00');
  h.world.tick();
  const wake = h.hints.filter((x) => x.spec.meta.kind === 'wake').at(-1);
  const wakeText = String(wake?.spec.render());
  check('the morning hint mentions the dream', wakeText.includes('你昨晚做了一个【天马行空的】的梦'), wakeText);
  check('the dream comes before the choice lines', wakeText.indexOf('你昨晚做了一个') < wakeText.indexOf('想说话'), wakeText);
  check('and the closing line stays last', wakeText.split('\\n').at(-1).includes('做完就结束这一轮'), wakeText);
  check('and points at the diary', wakeText.includes('记在 partner/dreams.md 里'), wakeText);
  check('but sharing stays the bot decision', wakeText.includes('要不要说出来，由你决定'), wakeText);
  await h.world.stop();
}

console.log('dream: off, no plan; disturbed, cancelled:');
{
  at('2026-11-02T21:50:00+08:00');
  const off = harness({ sleepWindow: '22:00-08:00', dreamEnabled: false });
  await boot(off);
  advance(10);
  off.world.tick();
  check('no plan when dreaming is off', off.world.state.sleep.dreamPlan === null);
  await off.world.stop();

  at('2026-11-02T21:50:00+08:00');
  const h = harness({ sleepWindow: '22:00-08:00', dreamEnabled: true, dreamChance: 1, dreamAfterMinutes: 60 });
  let m = 0;
  const seq = [0.1, 0.5, 0];
  h.world.opts.random = () => seq[Math.min(m++, seq.length - 1)];
  await boot(h);
  advance(10);
  h.world.tick();
  advance(20);
  h.world.tick();
  check('a plan exists before the interruption', h.world.state.sleep.dreamPlan !== null);
  advance(1);
  addEvent(h, 'clawbridge.message');
  h.world.tick();
  check('a bedtime reply does not cancel the dream', h.world.state.sleep.dreamPlan !== null);
  advance(299);
  h.world.tick();
  check('the dream still happens after enough quiet', h.hints.some((x) => x.spec.meta.kind === 'dream'));
  await h.world.stop();

  // 离梦太近的打扰：顺延到安静满 60 分钟
  at('2026-11-02T21:50:00+08:00');
  const d = harness({ sleepWindow: '22:00-08:00', dreamEnabled: true, dreamChance: 1, dreamAfterMinutes: 60 });
  let n = 0;
  const seqD = [0.1, 0.5, 0];
  d.world.opts.random = () => seqD[Math.min(n++, seqD.length - 1)];
  await boot(d);
  advance(10);
  d.world.tick();
  advance(290); // 02:50
  addEvent(d, 'clawbridge.message');
  d.world.tick();
  advance(10); // 03:00，安静只有 10 分钟
  d.world.tick();
  const delayed = d.world.state.sleep.dreamPlan;
  check('a late interruption delays the dream', delayed !== null && new Date(delayed.at).getHours() === 3 && new Date(delayed.at).getMinutes() === 50, JSON.stringify(delayed));
  advance(50);
  d.world.tick();
  check('the delayed dream fires at 03:50', d.hints.some((x) => x.spec.meta.kind === 'dream'));
  await d.world.stop();

  // 窗口放不下：跳过
  at('2026-11-02T21:50:00+08:00');
  const e = harness({ sleepWindow: '22:00-08:00', dreamEnabled: true, dreamChance: 1, dreamAfterMinutes: 60 });
  let k = 0;
  const seqE = [0.1, 0.5, 0];
  e.world.opts.random = () => seqE[Math.min(k++, seqE.length - 1)];
  await boot(e);
  advance(30); // 22:20 睡着
  e.world.tick();
  advance(490); // 06:30，离窗口结束只剩 90 分钟
  addEvent(e, 'clawbridge.message');
  e.world.tick();
  check('no room to delay means the night is skipped', e.world.state.sleep.dreamPlan === null);
  check('and no dream hint is sent', !e.hints.some((x) => x.spec.meta.kind === 'dream'));
  await e.world.stop();

console.log('presence: the sleep hints carry the live state:');
{
  at('2026-11-02T21:50:00+08:00');
  const h = harness({ sleepWindow: '22:00-08:00', awayDetection: true, awayIdleMinutes: 10 });
  usePresence(h, { locked: false, idleSeconds: 0 });
  await boot(h);
  advance(10); // 22:00 预告
  h.world.tick();
  await settlePresence(h);
  const bedtime = String(h.hints.find((x) => x.spec.meta.kind === 'bedtime')?.spec.render());
  check('at the desk: no away fact in the bedtime notice', !bedtime.includes('不在电脑前'), bedtime);
  check('the bedtime notice keeps its own wording', bedtime.includes('该准备睡觉了'), bedtime);

  usePresence(h, { locked: true, idleSeconds: 0 });
  h.world.presenceCache = null;
  advance(20); // 22:20 正式入睡，这时人已经锁屏走开
  h.world.tick();
  await settlePresence(h);
  const sleep = String(h.hints.find((x) => x.spec.meta.kind === 'sleep')?.spec.render());
  check('the asleep notice stays bare even when the screen is locked', !sleep.includes('不在电脑前') && !sleep.includes('屏幕锁着'), sleep);
  check('the asleep notice only asks to lie down', sleep.includes('躺好'), sleep);

  usePresence(h, { locked: false, idleSeconds: 1200 });
  h.world.presenceCache = null;
  advance(580); // 08:00 醒来，人在忙别的，电脑静了 20 分钟
  h.world.tick();
  await settlePresence(h);
  const wake = String(h.hints.find((x) => x.spec.meta.kind === 'wake')?.spec.render());
  check('the wake notice reports the idle minutes', wake.includes('电脑已经 20 分钟没动过了'), wake);
  await h.world.stop();
}

console.log('presence: the away fact follows awayHint and a failed probe adds nothing:');
{
  at('2026-11-02T21:50:00+08:00');
  const off = harness({ sleepWindow: '22:00-08:00', awayDetection: true, awayHint: false });
  usePresence(off, { locked: true, idleSeconds: 0 });
  await boot(off);
  advance(10);
  off.world.tick();
  await settlePresence(off);
  const quiet = String(off.hints.find((x) => x.spec.meta.kind === 'bedtime')?.spec.render());
  check('awayHint off keeps the notice clean', !quiet.includes('不在电脑前'), quiet);
  await off.world.stop();

  at('2026-11-02T21:50:00+08:00');
  const bad = harness({ sleepWindow: '22:00-08:00', awayDetection: true });
  bad.world.opts.detectPresence = async () => { throw new Error('probe failed'); };
  await boot(bad);
  advance(10);
  bad.world.tick();
  await settlePresence(bad);
  const text = String(bad.hints.find((x) => x.spec.meta.kind === 'bedtime')?.spec.render());
  check('a failed probe still sends the notice', text.includes('该准备睡觉了'), text);
  check('and invents no presence fact', !text.includes('不在电脑前') && !text.includes('没动过'), text);
  await bad.world.stop();
}
}

console.log('dream: an older messages.json gets the new keys:');
{
  const h = harness();
  const file = messagesPath(join(h.dir, 'deployment', 'data'));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ version: 1, zh: { sleep: 'OLD SLEEP' }, en: {} }), 'utf8');
  await boot(h);
  const migrated = JSON.parse(readFileSync(file, 'utf8'));
  check('the old value is kept', migrated.zh.sleep === 'OLD SLEEP', JSON.stringify(migrated.zh));
  check('the dream template is added', typeof migrated.zh.dream === 'string' && migrated.zh.dream.includes('梦'), JSON.stringify(migrated.zh));
  check('the dream types are added', Array.isArray(migrated.zh.dreamTypes) && migrated.zh.dreamTypes.length > 0);
  await h.world.stop();
}

console.log('dream: a factory default that was never edited follows the new default:');
{
  const h = harness();
  const file = messagesPath(join(h.dir, 'deployment', 'data'));
  mkdirSync(dirname(file), { recursive: true });
  // 1.1.0 之前的出厂 sleep 文案，一字未改
  const legacy = '[{at}] [作息] 你的眼皮越来越重，到睡觉的时间了。\n想说话就用你平时的方式道个晚安；不想说话，就用一个能让你躺下的动作（比如睡眠）躺好。\n不管选哪种，做完就结束这一轮。';
  writeFileSync(file, JSON.stringify({ version: 1, zh: { sleep: legacy }, en: {} }), 'utf8');
  await boot(h);
  const migrated = JSON.parse(readFileSync(file, 'utf8'));
  check('the untouched legacy default is replaced', migrated.zh.sleep !== legacy, JSON.stringify(migrated.zh.sleep));
  check('and it now asks only to lie down', migrated.zh.sleep.includes('一阵强烈的睡意'), JSON.stringify(migrated.zh.sleep));
  await h.world.stop();
}

console.log('dream: an edited default is left alone:');
{
  const h = harness();
  const file = messagesPath(join(h.dir, 'deployment', 'data'));
  mkdirSync(dirname(file), { recursive: true });
  const edited = '[{at}] [作息] 你的眼皮越来越重，到睡觉的时间了。\n想说话就用你平时的方式道个晚安；不想说话，就用一个能让你躺下的动作（比如睡眠）躺好。\n不管选哪种，做完就结束这一轮。';
  writeFileSync(file, JSON.stringify({ version: 1, zh: { sleep: `${edited} ` }, en: {} }), 'utf8');
  await boot(h);
  const migrated = JSON.parse(readFileSync(file, 'utf8'));
  check('a single changed character keeps the whole line', migrated.zh.sleep === `${edited} `, JSON.stringify(migrated.zh.sleep));
  await h.world.stop();
}

console.log('a fact line survives the away line:');{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ awayDetection: true, willingnessEnabled: true });
  usePresence(h, { locked: true, idleSeconds: 0 });
  await boot(h);
  advance(1);
  // 先让它说一句，制造一个「没被接」的事实
  h.world.attempt = { at: clock, spoke: true, replied: false, calls: [] };
  h.world.settleAttempt();
  advance(14);
  h.world.tick();
  await settlePresence(h);
  const text = String(h.pushes[0]?.spec.render());
  check('the away line is there', text.includes('不在电脑前'), text);
  check('and the willingness line is not swallowed', text.includes('上次你主动搭话'), text);
  await h.world.stop();
}

// ── 33. 模板与事实行 ──────────────────────────────────────────────────────
console.log('facts are AND, and dates survive midnight:');
{
  const { nudgeText } = await import('../src/model-text.ts');
  const text = nudgeText('zh', {
    at: '11-03 周一 00:30',
    quietMinutes: 40,
    again: false,
    round: 1,
    unanswered: true,
    away: { kind: 'locked' },
    exchange: { at: '11-02 23:50', channel: '微信', text: '我先睡了' },
    quoteSelf: null,
  });
  check('the away fact is present', text.includes('不在电脑前'), text);
  check('the unanswered fact is present too', text.includes('你前面说过一句'), text);
  check('the user quote is present', text.includes('最后一次对话') && text.includes('11-02 23:50'), text);
  check('the closing keeps every option', text.includes('工具'), text);

  const withSelf = nudgeText('zh', {
    at: '11-03 00:30', quietMinutes: 40, again: false, round: 1, unanswered: true,
    quoteSelf: { at: '23:50', text: '晚安', answered: false },
  });
  check('a self quote carries the unanswered note itself', withSelf.includes('还没人接话'), withSelf);
  check('and the separate fact line is not duplicated', !withSelf.includes('你前面说过一句'), withSelf);
}

console.log('the opening carries the date:');
{
  at('2026-11-02T21:50:00+08:00');
  const h = harness({ sleepWindow: '22:00-08:00' });
  await boot(h);
  advance(10);
  h.world.tick();
  const hint = String(h.hints[0]?.spec.render());
  check('hints show the month and day', /11-02/.test(hint), hint);
  check('and the time', hint.includes('22:00'), hint);
  await h.world.stop();
}

// ── 34. 搭话意愿（P7） ────────────────────────────────────────────────────
console.log('willingness: 1.5x growth, absolute cap:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 45, willingnessEnabled: true, willingnessMaxMinutes: 480 });
  await boot(h);
  advance(45);
  h.world.tick();
  check('the first nudge fires', h.pushes.length === 1);
  h.world.state.unanswered = 6;
  advance(479);
  h.world.tick();
  check('no nudge before the absolute cap', h.pushes.length === 1);
  advance(1);
  h.world.tick();
  check('the cap lands at 480 minutes', h.pushes.length === 2, String(h.pushes.length));
  await h.world.stop();
}

console.log('willingness: conversation zeroes, touch halves, throwing does not:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness();
  await boot(h);
  h.world.state.unanswered = 4;
  advance(1);
  addEvent(h, 'desktop-pet.touch', { meta: { touch: { kind: 'pet' } } });
  h.world.tick();
  check('petting halves the count', h.world.state.unanswered === 2, String(h.world.state.unanswered));
  h.world.state.unanswered = 4;
  advance(1);
  addEvent(h, 'desktop-pet.touch', { meta: { touch: { kind: 'throw' } } });
  h.world.tick();
  check('throwing does not change it', h.world.state.unanswered === 4, String(h.world.state.unanswered));
  h.world.state.unanswered = 4;
  advance(1);
  addEvent(h, 'qq-official.message');
  h.world.tick();
  check('a conversation clears it', h.world.state.unanswered === 0, String(h.world.state.unanswered));
  await h.world.stop();
}

console.log('willingness: a night halves it (never below 1):');
{
  at('2026-11-02T21:50:00+08:00');
  const h = harness({ sleepWindow: '22:00-08:00' });
  await boot(h);
  advance(10);
  h.world.tick();
  h.world.state.unanswered = 6;
  at('2026-11-03T08:00:00+08:00');
  h.world.tick();
  check('six becomes three after waking', h.world.state.unanswered === 3, String(h.world.state.unanswered));
  await h.world.stop();
}

console.log('willingness: four emotional levels:');
{
  const expected = [
    '上次你主动搭话，还没有人回复。',
    '你连续两次主动搭话都没人回复，你有点担心。',
    '你连续三次主动搭话都没人回复，你有点寂寞。',
    '你连续好多次主动搭话都没人回复，你有些失落。',
  ];
  for (let level = 1; level <= 4; level += 1) {
    at('2026-11-02T09:00:00+08:00');
    const h = harness({ quietMinutes: 10, willingnessEnabled: true });
    await boot(h);
    advance(15);
    h.world.tick();
    h.world.state.unanswered = level;
    h.world.lastNudgeAt = clock - 120 * 60 * 1000;
    h.world.rounds = 1;
    h.world.tick();
    const text = String(h.pushes[1]?.spec.render());
    check(`level ${level} carries its line`, text.includes(expected[level - 1]), text);
    await h.world.stop();
  }
}

console.log('willingness: the status file exposes it:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ willingnessEnabled: true });
  await boot(h);
  h.world.state.unanswered = 2;
  h.world.persist();
  const status = JSON.parse(readFileSync(join(h.dir, 'deployment', 'data', 'rhythm', 'status.json'), 'utf8'));
  check('status has willingness', status.willingness?.unanswered === 2, JSON.stringify(status.willingness));
  check('status has the factor', status.willingness?.factor === 2.25, JSON.stringify(status.willingness));
  await h.world.stop();
}

console.log('settlement happens at turn end, so the stretch is immediate:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, willingnessEnabled: true });
  await boot(h);
  advance(15);
  h.world.tick();
  check('the first nudge fires', h.pushes.length === 1);
  tapTool(h, 'pet_say');
  h.world.onTurnEnded();
  check('the ignored outreach is counted at once', h.world.state.unanswered === 1, String(h.world.state.unanswered));
  advance(14);
  h.world.tick();
  check('no nudge before the stretched gap', h.pushes.length === 1);
  advance(1);
  h.world.tick();
  check('the next nudge comes at 1.5x', h.pushes.length === 2, String(h.pushes.length));
  await h.world.stop();
}

console.log('status says capped instead of showing a phantom time:');
{
  at('2026-11-02T09:00:00+08:00');
  // 次数上限只在关掉意愿时生效（互斥项），所以这里不开意愿。
  const h = harness({ maxRounds: 3 });
  await boot(h);
  h.world.rounds = 3;
  h.world.persist();
  const status = JSON.parse(readFileSync(join(h.dir, 'deployment', 'data', 'rhythm', 'status.json'), 'utf8'));
  check('plan.capped is true', status.plan?.capped === true, JSON.stringify(status.plan));
  check('no phantom nextNudgeAt', status.plan?.nextNudgeAt === null, JSON.stringify(status.plan));
  check('willingness countdown is null too', status.willingness?.nextNudgeInMinutes === null, JSON.stringify(status.willingness));
  await h.world.stop();
}

console.log('context: a lost line degrades to the channel without a quote:');
{
  at('2026-11-02T15:00:00+08:00');
  const h = harness({ quietMinutes: 15, contextStaleMinutes: 0 });
  await boot(h);
  advance(20);
  h.world.state.lastSaid = { at: Date.now() - 5 * 60_000, text: '', channel: 'desktop-pet' };
  h.world.tick();
  const text = h.pushes.length ? String(h.pushes.at(-1).spec.render()) : '(no push)';
  check('the channel is named or the line is dropped', !text.includes('你说：「」'), text);
  check('nothing empty is quoted', !text.includes('「」'), text);
  check('but no empty quote is printed', !text.includes('你说：「」') && !text.includes('你说：「'), text);
  await h.world.stop();
}

console.log('diagnostics: off by default; on writes a shareable bundle:');
{
  at('2026-11-02T09:00:00+08:00');
  const off = harness();
  await boot(off);
  advance(15);
  off.world.tick();
  check('no diagnostics file when off', !existsSync(join(off.dir, 'deployment', 'data', 'rhythm', 'diagnostics.json')));
  check('no debug log when off', !existsSync(join(off.dir, 'deployment', 'data', 'rhythm', 'debug.log')));
  await off.world.stop();

  at('2026-11-02T09:00:00+08:00');
  const h = harness({ debug: true });
  await boot(h);
  advance(15);
  h.world.tick();
  const diagFile = join(h.dir, 'deployment', 'data', 'rhythm', 'diagnostics.json');
  check('the diagnostics file is written', existsSync(diagFile));
  const diag = existsSync(diagFile) ? JSON.parse(readFileSync(diagFile, 'utf8')) : {};
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8').replace(/^\uFEFF/, ''));
  check('it carries the plugin version', diag.version === pkg.version, String(diag.version));
  check('it carries the config snapshot', diag.config?.debug === true && diag.config?.quietMinutes === 15, JSON.stringify(diag.config));
  check('it carries runtime and state', typeof diag.runtime?.rounds === 'number' && typeof diag.state?.unanswered === 'number', JSON.stringify(diag.runtime));
  check('it carries a decision log', Array.isArray(diag.log) && diag.log.length > 0, JSON.stringify(diag.log?.slice(-3)));
  const debugFile = join(h.dir, 'deployment', 'data', 'rhythm', 'debug.log');
  check('the debug log exists', existsSync(debugFile));
  const debugText = existsSync(debugFile) ? readFileSync(debugFile, 'utf8') : '';
  check('the debug log has decisions', debugText.includes('唤醒'), debugText);
  const status = JSON.parse(readFileSync(join(h.dir, 'deployment', 'data', 'rhythm', 'status.json'), 'utf8'));
  check('status exposes the version', status.version === pkg.version, String(status.version));
  check('status exposes debug', status.debug === true);

  // 自己上一句话的原文不能进诊断文件
  h.world.state.lastSaid = { at: Date.parse('2026-11-02T09:05:00+08:00'), text: '秘密句子不该出现', channel: 'desktop-pet' };
  h.world.persist();
  const diag2 = JSON.parse(readFileSync(diagFile, 'utf8'));
  check('the diagnostics file keeps only the time and the channel', diag2.state?.lastSaid?.channel === 'desktop-pet' && diag2.state?.lastSaid?.text === undefined,
    JSON.stringify(diag2.state?.lastSaid));
  check('and the words themselves are not in the file', !readFileSync(diagFile, 'utf8').includes('秘密句子'));
  await h.world.stop();
}

console.log('channel table: the seed file, the alias, and the silence by default:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  await boot(h);
  const table = channelsOf(h);
  check('the channel table starts empty', table.channels.length === 0, JSON.stringify(table.channels));
  check('no channel trusts anyone out of the box', table.channels.every((row) => row.senders.length === 0), JSON.stringify(table.channels));
  advance(15);
  h.world.tick();
  h.events.push({
    cursor: h.events.length + 1, type: 'clawbridge.message', ts: new Date(clock).toISOString(),
    source: 'clawbridge', origin: 'external', text: '在忙吗', senderKey: 'wxid_owner',
    meta: { conv: { kind: 'private', id: 'wxid_owner' } },
  });
  advance(15);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('an unregistered bridge is not named at all', !text.includes('微信') && !text.includes('最后一次对话'), text);
  check('but its words are not quoted before anyone is trusted', !text.includes('在忙吗'), text);
  check('and no channel line is written either', !text.includes('最后一次对话在'), text);
  await h.world.stop();

  // 把主人的账号 id 填进渠道表之后，同一句话就可以引用了
  writeChannels(h, [{ channel: 'clawbridge', alias: '微信', senders: ['wxid_owner'] }]);
  const h2 = harness(h.cfg, { dir: h.dir });
  await boot(h2);
  h2.events.push({
    cursor: h2.events.length + 1, type: 'clawbridge.message', ts: new Date(clock).toISOString(),
    source: 'clawbridge', origin: 'external', text: '在忙吗', senderKey: 'wxid_owner',
    meta: { conv: { kind: 'private', id: 'wxid_owner' } },
  });
  advance(15);
  h2.world.tick();
  const quoted = String(h2.pushes.at(-1).spec.render());
  check('once the id is listed the same words are quoted', quoted.includes('在忙吗'), quoted);
  check('and the quote names the channel', quoted.includes('微信'), quoted);
  await h2.world.stop();
}

console.log('channel table: the page can name who spoke last:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10 });
  await boot(h);
  h.events.push({
    cursor: h.events.length + 1, type: 'clawbridge.message', ts: new Date(clock).toISOString(),
    source: 'clawbridge', origin: 'external', text: '在忙吗', senderKey: 'wxid_abc',
    meta: { conv: { kind: 'private', id: 'wxid_abc' } },
  });
  h.world.tick();
  const snap = await h.world.webUi('zh').invoke('channels', 'load', []);
  check('the last speaker of each channel is remembered', snap.recentSenders?.clawbridge?.id === 'wxid_abc', JSON.stringify(snap.recentSenders));
  await h.world.stop();
}

console.log('channel table: the official QQ plugin calls itself qq-official:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'qq-official', alias: 'QQ', senders: [] }]);
  await boot(h);
  const table = channelsOf(h);
  check('a registered channel keeps its alias', table.channels[0]?.alias === 'QQ', JSON.stringify(table.channels));
  advance(15);
  h.world.tick();
  h.events.push({
    cursor: h.events.length + 1, type: 'qq-official.message', ts: new Date(clock).toISOString(),
    source: 'qq-official', origin: 'external', text: '窗台上还有半个西瓜', senderKey: '10001',
    meta: { conv: { kind: 'private', id: '10001' } },
  });
  advance(15);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('a stranger on QQ is named, not quoted', text.includes('最后一次对话在QQ') && !text.includes('西瓜'), text);
  await h.world.stop();
}

console.log('channel table: an unknown channel only gets a hint:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'qq-official', alias: 'QQ', senders: [] }]);
  await boot(h);
  advance(15);
  h.world.tick();
  h.events.push({
    cursor: h.events.length + 1, type: 'qq-official.message', ts: new Date(clock).toISOString(),
    source: 'qq', origin: 'external', text: '陌生人发来的链接', senderKey: '10001',
    meta: { conv: { kind: 'private', id: '10001' } },
  });
  advance(15);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('the channel is named, the text is not', text.includes('最后一次对话在QQ'), text);
  check('the stranger text never reaches the body', !text.includes('陌生人发来的链接'), text);
  await h.world.stop();
}

console.log('channel table: a whitelisted sender is quoted with its channel:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'qq-official', alias: 'QQ', senders: ['10001'] }]);
  await boot(h);
  advance(15);
  h.world.tick();
  h.events.push({
    cursor: h.events.length + 1, type: 'qq-official.message', ts: new Date(clock).toISOString(),
    source: 'qq', origin: 'external', text: '今晚早点睡', senderKey: '10001',
    meta: { conv: { kind: 'private', id: '10001' } },
  });
  advance(15);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('the whitelisted sender is quoted', text.includes('今晚早点睡'), text);
  check('the quote carries the channel', /最后一次对话（[^）]*QQ[^）]*）/.test(text), text);
  check('no channel hint when the text itself is quoted', !text.includes('最后一次对话在'), text);
  await h.world.stop();
}

console.log('channel table: a sender outside the whitelist is not quoted:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'qq-official', alias: 'QQ', senders: ['10001'] }]);
  await boot(h);
  advance(15);
  h.world.tick();
  h.events.push({
    cursor: h.events.length + 1, type: 'qq-official.message', ts: new Date(clock).toISOString(),
    source: 'qq', origin: 'external', text: '我是陌生人', senderKey: '99999',
    meta: { conv: { kind: 'private', id: '99999' } },
  });
  advance(15);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('the other sender is not quoted', !text.includes('我是陌生人'), text);
  check('it downgrades to the channel hint', text.includes('最后一次对话在QQ'), text);
  await h.world.stop();
}

console.log('channel table: the chat window is always trusted, console never:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  await boot(h);
  advance(15);
  h.world.tick();
  h.events.push({
    cursor: h.events.length + 1, type: 'console.message', ts: new Date(clock).toISOString(),
    source: 'console', origin: 'external', text: '控制台里说的话',
    meta: { conv: { kind: 'private', id: 'console' } },
  });
  advance(15);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('console text is never quoted', !text.includes('控制台里说的话'), text);
  check('console gets no channel hint either', !text.includes('最后一次对话在'), text);

  h.events.push({
    cursor: h.events.length + 1, type: 'desktop-pet.message', ts: new Date(clock).toISOString(),
    source: 'desktop-pet', origin: 'external', text: '在气泡里说的话',
    meta: { conv: { kind: 'private', id: 'desktop-pet' } },
  });
  advance(15);
  h.world.tick();
  const chat = String(h.pushes.at(-1).spec.render());
  check('the chat window is quoted without any setting', chat.includes('在气泡里说的话'), chat);
  check('and it is named as the chat window', /最后一次对话（[^）]*对话窗口[^）]*）/.test(chat), chat);
  await h.world.stop();
}

console.log('channel table: a channel row keeps the user alias:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'qq-official', alias: '企鹅', senders: [] }]);
  await boot(h);
  advance(15);
  h.world.tick();
  h.events.push({
    cursor: h.events.length + 1, type: 'qq-official.message', ts: new Date(clock).toISOString(),
    source: 'qq', origin: 'external', text: '陌生人的话', senderKey: '10001',
    meta: { conv: { kind: 'private', id: '10001' } },
  });
  advance(15);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('the alias is used in the hint', text.includes('最后一次对话在企鹅'), text);
  await h.world.stop();
}

console.log('channel table: a channel it never heard of stays silent:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  await boot(h);
  advance(15);
  h.world.tick();
  h.events.push({
    cursor: h.events.length + 1, type: 'bilibili.message', ts: new Date(clock).toISOString(),
    source: 'bilibili', origin: 'external', text: '陌生人发来的弹幕',
    senderKey: '10086', meta: { conv: { kind: 'private', id: '10086' } },
  });
  advance(15);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('a channel nobody listed is never named', !text.includes('最后一次对话') && !text.includes('陌生人发来的弹幕'), text);
  check('and its words are not quoted', !text.includes('陌生人发来的弹幕'), text);
  check('the opening only reports quiet', text.includes('安静了约') && !text.includes('没有人跟你说话'), text);

  writeChannels(h, [
    { channel: 'clawbridge', alias: '微信', senders: [] },
    { channel: 'bilibili', alias: 'B站', senders: [] },
  ]);
  const listed = harness(h.cfg, { dir: h.dir });
  await boot(listed);
  listed.events.push({
    cursor: listed.events.length + 1, type: 'bilibili.message', ts: new Date(clock).toISOString(),
    source: 'bilibili', origin: 'external', text: '陌生人发来的弹幕',
    senderKey: '10086', meta: { conv: { kind: 'private', id: '10086' } },
  });
  advance(15);
  listed.world.tick();
  const text2 = String(listed.pushes.at(-1).spec.render());
  check('once the channel is listed its name shows up', text2.includes('最后一次对话在B站'), text2);
  await listed.world.stop();
}

console.log('channel table: a broken file loses the user rows:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  const file = join(h.dir, 'deployment', 'data', 'rhythm', 'channels.json');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '{ not json');
  await boot(h);
  advance(15);
  h.world.tick();
  h.events.push({
    cursor: h.events.length + 1, type: 'qq-official.message', ts: new Date(clock).toISOString(),
    source: 'qq', origin: 'external', text: '白名单里的人说的话', senderKey: '10001',
    meta: { conv: { kind: 'private', id: '10001' } },
  });
  advance(15);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('a whitelisted sender is not quoted while the file is broken', !text.includes('白名单里的人说的话'), text);
  check('a channel the broken file lost is never named', !text.includes('最后一次对话') && !text.includes('白名单里的人说的话'), text);
  check('and the opening does not claim nobody is talking', !text.includes('没有人跟你说话'), text);
  await h.world.stop();
  check('the broken file is left alone for the user to fix', readFileSync(file, 'utf8') === '{ not json');
}

console.log('channel table: the file is never rewritten on start:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'qq-official', alias: '我的QQ', senders: ['42'] }]);
  await boot(h);
  const table = channelsOf(h);
  check('the user rows survive', table.channels.length === 1 && table.channels[0].alias === '我的QQ', JSON.stringify(table.channels));
  check('the sender list survives', table.channels[0].senders[0] === '42');
  await h.world.stop();
}

console.log('settings file: created on first run with every key:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness();
  await boot(h);
  const file = join(h.dir, 'deployment', 'data', 'rhythm', 'settings.json');
  check('the settings file exists', existsSync(file));
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  check('it records its version', saved.version === 1, String(saved.version));
  check('it carries a note for the user', typeof saved._note === 'string' && saved._note.length > 10);
  const missing = Object.keys(SETTINGS_DEFAULTS).filter((key) => !(key in saved));
  check('every setting is written out', missing.length === 0, missing.join(','));
  check('the host-only switches stay out of it', saved.debug === undefined && saved.enabled === undefined);
  await h.world.stop();
}

console.log('settings file: values from the old host config are migrated once:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness();
  // 模拟 1.1.x 的部署：旧值在 config.json 的 worlds.rhythm 里，插件settings 还没有
  rmSync(join(h.dir, 'deployment', 'data', 'rhythm', 'settings.json'), { force: true });
  writeFileSync(join(h.dir, 'deployment', 'config.json'), JSON.stringify({
    worlds: { rhythm: { quietMinutes: 99, repeatMinutes: 40, sleepWindow: '23:00-07:00', userName: '主人', enabled: true } },
  }));
  await boot(h);
  const saved = settingsOf(h);
  check('a changed old value is carried over', saved.quietMinutes === 99, String(saved.quietMinutes));
  check('a changed old window is carried over', saved.sleepWindow === '23:00-07:00', saved.sleepWindow);
  check('the dropped name setting is not migrated', saved.userName === undefined);
  check('an untouched value stays at the factory default', saved.maxRounds === SETTINGS_DEFAULTS.maxRounds, String(saved.maxRounds));
  check('the retired repeat interval is not carried over', saved.repeatMinutes === undefined, String(saved.repeatMinutes));
  await h.world.stop();

  // 第二次启动：只认设置文件，旧配置不再影响
  writeFileSync(join(h.dir, 'deployment', 'config.json'), JSON.stringify({ worlds: { rhythm: { quietMinutes: 7 } } }));
  const kept = settingsOf(h);
  const h2 = harness({}, { dir: h.dir });
  writeSettings(h.dir, kept);
  await boot(h2);
  check('the settings file wins on the next start', settingsOf(h2).quietMinutes === 99, String(settingsOf(h2).quietMinutes));
  await h2.world.stop();
}

console.log('settings file: a hot edit takes effect on the next tick:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness();
  await boot(h);
  advance(6);
  h.world.tick();
  check('nothing happens before the file is edited', h.pushes.length === 0, String(h.pushes.length));
  const saved = settingsOf(h);
  writeSettings(h.dir, { ...saved, quietMinutes: 5 });
  h.world.tick();
  check('the edited quiet span is honoured at once', h.pushes.length === 1, String(h.pushes.length));
  check('and the body counts from the last message, not from the edit', /安静了约 6 分钟/.test(String(h.pushes[0].spec.render())), String(h.pushes[0].spec.render()));
  await h.world.stop();
}

console.log('settings file: bad values fall back and are reported:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ debug: true });
  const file = join(h.dir, 'deployment', 'data', 'rhythm', 'settings.json');
  writeSettings(h.dir, { ...settingsOf(h), quietMinutes: 'soon', sleepWindow: 42 });
  await boot(h);
  advance(50);
  h.world.tick();
  check('the world still runs on the factory values', h.pushes.length === 1, String(h.pushes.length));
  const diagFile = join(h.dir, 'deployment', 'data', 'rhythm', 'diagnostics.json');
  const diag = existsSync(diagFile) ? JSON.parse(readFileSync(diagFile, 'utf8')) : {};
  const problems = Array.isArray(diag.settings?.problems) ? diag.settings.problems.join(' | ') : '';
  check('the bad key is reported', /quietMinutes/.test(problems), problems);
  check('the bad window is reported', /sleepWindow/.test(problems), problems);
  check('the settings file is not rewritten behind the user', JSON.parse(readFileSync(file, 'utf8')).quietMinutes === 'soon');
  await h.world.stop();
}

console.log('settings file: a broken file does not stop the world:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ debug: true });
  const file = join(h.dir, 'deployment', 'data', 'rhythm', 'settings.json');
  writeFileSync(file, '{ nope');
  await boot(h);
  advance(20);
  h.world.tick();
  check('the world falls back to the factory values', h.world.settings.quietMinutes === SETTINGS_DEFAULTS.quietMinutes, String(h.world.settings.quietMinutes));
  check('and says the file is broken', h.world.settingsProblems.length === 1, JSON.stringify(h.world.settingsProblems));
  check('ticking on a broken file does not throw', true);
  check('the broken file is left alone', readFileSync(file, 'utf8') === '{ nope');
  await h.world.stop();
}

console.log('the newest message decides, not the newest quotable one:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 2, contextStaleMinutes: 0 });
  writeChannels(h, [{ channel: 'clawbridge', alias: '微信', senders: [] }]);
  await boot(h);
  advance(1);
  addEvent(h, 'desktop-pet.message');
  h.events[h.events.length - 1].text = '气泡里的一句话';
  advance(1);
  addEvent(h, 'clawbridge.message');
  h.events[h.events.length - 1].text = '微信里的一句话';
  advance(2);
  h.world.tick();
  const text = String(h.pushes[0].spec.render());
  check('the fresh wechat message is announced by name', text.includes('最后一次对话在微信'), text);
  check('and the opening stops claiming nobody talks', !text.includes('没有人跟你说话'), text);
  check('and the older chat line is not passed off as the latest', !text.includes('气泡里的一句话'), text);
  await h.world.stop();
}

console.log('a reply on a channel it will not quote still counts as an answer:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 2, contextStaleMinutes: 0, willingnessEnabled: false });
  writeChannels(h, [{ channel: 'clawbridge', alias: '微信', senders: [] }]);
  await boot(h);
  advance(1);
  const tap = h.world.outputTap();
  tap.onEvent({ type: 'response.output_item.added', item: { type: 'function_call', name: 'clawbridge_send', call_id: 'c9' } });
  tap.onEvent({ type: 'response.function_call_arguments.done', item_id: 'c9', arguments: JSON.stringify({ text: '在吗' }) });
  advance(1);
  addEvent(h, 'clawbridge.message');
  h.events[h.events.length - 1].text = '在';
  advance(2);
  h.world.tick();
  const text = String(h.pushes[0].spec.render());
  check('nobody-answered is not claimed', !text.includes('还没人接') && !text.includes('没有回复'), text);
  check('the channel is still named', text.includes('最后一次对话在微信'), text);
  await h.world.stop();
}

console.log('panel: load hands every page the same picture:');
{
  at('2026-11-03T09:00:00+08:00');
  const h = harness({ quietMinutes: 15 });
  await boot(h);
  const ui = h.world.webUi('zh');
  const snap = await ui.invoke('state', 'load', []);
  check('eight pages are declared', Array.isArray(snap.panels) && snap.panels.length === 8, String(snap.panels?.length));
  check('every page id is a plain slug', snap.panels.every((page) => /^[a-z0-9-]+$/.test(page.id)), snap.panels.map((page) => page.id).join(','));
  check('thoughts sits between dreams and presence', snap.panels.map((page) => page.id).join(',') === 'state,nudge,sleep,dream,thoughts,away,channels,text', snap.panels.map((page) => page.id).join(','));
  check('every page carries a title and a description', snap.panels.every((page) => `${page.title}${page.description ?? ''}`.length > 4));
  const nudgePage = snap.panels.find((page) => page.id === 'nudge');
  check('the nudge page lists its fields', Array.isArray(nudgePage?.fields) && nudgePage.fields.length >= 8, String(nudgePage?.fields?.length));
  check('every field has a label and a real key', snap.panels.every((page) => page.fields.every((field) => field.label.length > 0 && field.key in SETTINGS_DEFAULTS)));
  check('every page with fields covers something', snap.panels.filter((page) => page.id !== 'state' && page.id !== 'channels' && page.id !== 'text').every((page) => page.fields.length > 0));
  check('the current values come along', snap.settings.quietMinutes === 15, String(snap.settings.quietMinutes));
  check('the host-only switch stays out of the values', snap.settings.debug === undefined && snap.settings.enabled === undefined);
  check('the paths point into the world data folder', snap.paths.settings === join(h.dir, 'deployment', 'data', 'rhythm', 'settings.json'), snap.paths.settings);
  check('and name the other files', snap.paths.channels.endsWith('channels.json') && snap.paths.messages.endsWith('messages.json') && snap.paths.status.endsWith('status.json') && snap.paths.thoughts.endsWith('thoughts.json'));
  check('the wording page knows the five hints', Array.isArray(snap.messages.kinds) && snap.messages.kinds.length === 5 && snap.messages.kinds.includes('bedtime'), JSON.stringify(snap.messages.kinds));
  check('status is part of the picture', typeof snap.status?.plan === 'object' && typeof snap.status?.today?.nudges === 'number');
  check('nothing is reported as broken', Array.isArray(snap.problems) && snap.problems.length === 0, JSON.stringify(snap.problems));
  await h.world.stop();
}

console.log('panel: saving from a page writes the file and takes effect at once:');
{
  at('2026-11-03T09:00:00+08:00');
  const h = harness({ quietMinutes: 30 });
  await boot(h);
  const ui = h.world.webUi('zh');
  advance(6);
  h.world.tick();
  check('nothing is due under the old value', h.pushes.length === 0, String(h.pushes.length));
  const saved = await ui.invoke('nudge', 'save', [{ quietMinutes: 5 }]);
  check('the save is accepted', saved.ok === true, JSON.stringify(saved));
  check('the file holds the new value', settingsOf(h).quietMinutes === 5, String(settingsOf(h).quietMinutes));
  check('and the keys the page did not touch are kept', settingsOf(h).maxRounds === 0, String(settingsOf(h).maxRounds));
  h.world.tick();
  check('the very next tick uses it', h.pushes.length === 1, String(h.pushes.length));
  const bad = await ui.invoke('nudge', 'save', [{ quietMinutes: 'soon' }]);
  check('a bad value is refused', bad.ok === false && bad.problems.length > 0, JSON.stringify(bad));
  check('and the good value stays in the file', settingsOf(h).quietMinutes === 5, String(settingsOf(h).quietMinutes));
  const stranger = await ui.invoke('nudge', 'save', [{ escape: 'yes', quietMinutes: 6 }]);
  check('a key outside the list is dropped', stranger.ok === true && settingsOf(h).escape === undefined, JSON.stringify(settingsOf(h).escape));
  check('while the good key in the same save still lands', settingsOf(h).quietMinutes === 6, String(settingsOf(h).quietMinutes));
  await h.world.stop();
}

console.log('panel: a value outside the range is clamped and said out loud:');
{
  at('2026-11-03T09:00:00+08:00');
  const h = harness({ dreamAfterMinutes: 60 });
  await boot(h);
  const ui = h.world.webUi('zh');
  const low = await ui.invoke('dream', 'save', [{ dreamAfterMinutes: 3 }]);
  check('a too-small value is accepted but clamped', low.ok === true && settingsOf(h).dreamAfterMinutes === 10, JSON.stringify({ low, value: settingsOf(h).dreamAfterMinutes }));
  check('and the reader is told about it', Array.isArray(low.notes) && low.notes.length === 1 && low.notes[0].includes('10'), JSON.stringify(low.notes));
  const high = await ui.invoke('dream', 'save', [{ dreamAfterMinutes: 5000, dreamMaxPerNight: 5, wakeHintSeconds: 600, jitter: 0.9 }]);
  const after = settingsOf(h);
  check('every out-of-range key is clamped', high.ok === true
    && after.dreamAfterMinutes === 720 && after.dreamMaxPerNight === 3
    && after.wakeHintSeconds === 300 && after.jitter === 0.5,
    JSON.stringify({ v: [after.dreamAfterMinutes, after.dreamMaxPerNight, after.wakeHintSeconds, after.jitter] }));
  check('one note per clamped key', Array.isArray(high.notes) && high.notes.length === 4, JSON.stringify(high.notes));
  const inside = await ui.invoke('dream', 'save', [{ dreamAfterMinutes: 60 }]);
  check('a value inside the range gets no note', inside.ok === true && !inside.notes, JSON.stringify(inside));

  // 面板上写的范围就是引擎用的那一份
  const page = (await ui.invoke('dream', 'load', [])).panels.find((one) => one.id === 'dream');
  const field = page.fields.find((one) => one.key === 'dreamAfterMinutes');
  check('the panel shows the same bounds the engine uses', field.min === 10 && field.max === 720, JSON.stringify({ min: field.min, max: field.max }));
  const nudgePage = (await ui.invoke('nudge', 'load', [])).panels.find((one) => one.id === 'nudge');
  const jitterField = nudgePage.fields.find((one) => one.key === 'jitter');
  check('so does the jitter row', jitterField.max === 0.5, String(jitterField.max));
  await h.world.stop();
}

console.log('panel: resetting puts back only the keys it was asked about:');
{
  at('2026-11-03T09:00:00+08:00');
  const h = harness({ quietMinutes: 8, maxRounds: 5 });
  await boot(h);
  const ui = h.world.webUi('zh');
  const one = await ui.invoke('nudge', 'reset', [['quietMinutes']]);
  check('reset answers ok', one.ok === true && one.reset === 1, JSON.stringify(one));
  check('the key is back to the factory value', settingsOf(h).quietMinutes === SETTINGS_DEFAULTS.quietMinutes, String(settingsOf(h).quietMinutes));
  check('and its neighbour is left alone', settingsOf(h).maxRounds === 5, String(settingsOf(h).maxRounds));
  const all = await ui.invoke('state', 'reset', []);
  check('an empty list resets everything', all.ok === true && settingsOf(h).maxRounds === SETTINGS_DEFAULTS.maxRounds, String(settingsOf(h).maxRounds));
  await h.world.stop();
}

console.log('panel: the channel table can be edited from its page:');
{
  at('2026-11-03T09:00:00+08:00');
  // contextStaleMinutes 改成 1：引用只在“上下文已经陈旧”时才会出现，这里只想验发送者名单
  const h = harness({ quietMinutes: 5, contextStaleMinutes: 1 });
  await boot(h);
  const ui = h.world.webUi('zh');
  const rows = [
    { channel: 'clawbridge', alias: '微信', senders: [] },
    { channel: 'qq-official', alias: '企鹅', senders: ['10001'] },
  ];
  const res = await ui.invoke('channels', 'channels.save', [rows]);
  check('the rows are accepted', res.ok === true, JSON.stringify(res));
  check('they land in channels.json', channelsOf(h).channels.length === 2 && channelsOf(h).channels[1].alias === '企鹅', JSON.stringify(channelsOf(h).channels));
  h.events.push({
    cursor: h.events.length + 1, type: 'qq-official.message', ts: iso(clock), source: 'qq', origin: 'external',
    text: '陌生人的话', senderKey: '99999', meta: { conv: { kind: 'private' } },
  });
  advance(6);
  h.world.tick();
  const strangerBody = String(h.pushes.at(-1)?.spec.render());
  check('a message from a stranger only brings the channel name', /最后一次对话在企鹅/.test(strangerBody) && !/陌生人的话/.test(strangerBody), strangerBody.slice(0, 160));
  advance(30);
  h.events.push({
    cursor: h.events.length + 1, type: 'qq-official.message', ts: iso(clock), source: 'qq', origin: 'external',
    text: '熟人的话', senderKey: '10001', meta: { conv: { kind: 'private' } },
  });
  advance(30);
  h.world.tick();
  const closeBody = String(h.pushes.at(-1)?.spec.render());
  check('a message from a listed sender is quoted under the alias', /最后一次对话（企鹅[^）]*）：「熟人的话」/.test(closeBody), closeBody.slice(0, 200));
  const dup = await ui.invoke('channels', 'channels.save', [[{ channel: 'qq-official', alias: '微信', senders: [] }, { channel: 'clawbridge', alias: '微信', senders: [] }]]);
  check('the same alias twice is refused', dup.ok === false && dup.problems.length > 0, JSON.stringify(dup));
  check('and the good rows stay in the file', channelsOf(h).channels.length === 2, String(channelsOf(h).channels.length));
  await h.world.stop();
}

console.log('panel: the try-it button and the wording page:');
{
  at('2026-11-03T09:00:00+08:00');
  const h = harness({ quietMinutes: 120 });
  await boot(h);
  advance(1);
  h.events.push({
    cursor: h.events.length + 1, type: 'clawbridge.message', ts: iso(clock), source: 'clawbridge', origin: 'external',
    text: '在吗', senderKey: 'wxid_owner', meta: { conv: { kind: 'private' } },
  });
  const ui = h.world.webUi('zh');
  const res = await ui.invoke('state', 'nudge.now', []);
  check('the button delivers one nudge', res.ok === true && res.shadow !== true && h.pushes.length === 1, JSON.stringify(res));
  check('and it counts against today', statusOf(h).today.nudges === 1, String(statusOf(h).today.nudges));
  const reload = await ui.invoke('text', 'messages.reload', []);
  check('reloading the wording answers ok', reload.ok === true, JSON.stringify(reload));
  let threw = false;
  try { await ui.invoke('state', 'explode', []); } catch { threw = true; }
  check('an unknown method is refused', threw);

  const shadow = harness({ quietMinutes: 120, dryRun: true });
  await boot(shadow);
  advance(1);
  shadow.events.push({
    cursor: shadow.events.length + 1, type: 'clawbridge.message', ts: iso(clock), source: 'clawbridge', origin: 'external',
    text: '在吗', senderKey: 'wxid_owner', meta: { conv: { kind: 'private' } },
  });
  const sim = await shadow.world.webUi('zh').invoke('state', 'nudge.now', []);
  check('in shadow mode nothing is delivered', sim.ok === true && sim.shadow === true && shadow.pushes.length === 0, JSON.stringify(sim));
  await h.world.stop();
  await shadow.world.stop();
}

console.log('panel: the browser bundle covers every page:');
{
  const bundle = await import(new URL('../src/webui/client.js', import.meta.url).href);
  const pages = bundle.default?.panels ?? {};
  const ids = rhythmPanels('zh').map((page) => page.id).sort();
  check('the bundle exports one page per declared panel', Object.keys(pages).sort().join(',') === ids.join(','), Object.keys(pages).join(','));
  check('every page can mount', ids.every((id) => typeof pages[id]?.mount === 'function'));
  const en = rhythmPanels('en').map((page) => page.title);
  check('the titles follow the language', en.every((title) => !/[一-鿿]/.test(title)), en.join(' / '));
}

console.log('panel: dependent settings point at their switch:');
{
  const fields = rhythmPanels('zh').flatMap((page) => page.fields);
  const pairs = fields
    .filter((field) => field.dependsOn)
    .map((field) => `${field.dependsOn}>${field.key}`)
    .sort()
    .join(',');
  const expected = [
    'awayDetection>awayHint',
    'awayIdleProbe>awayIdleMinutes',
    'awayDetection>awayIdleProbe',
    'awayDetection>pauseWhenLocked',
    'contextAware>contextQuotes',
    'contextAware>contextStaleMinutes',
    'dreamEnabled>dreamAfterMinutes',
    'dreamEnabled>dreamChance',
    'dreamEnabled>dreamMaxPerNight',
    'sleepWindow>bedtimeGraceMinutes',
    'thoughtsEnabled>thoughtChance',
    'thoughtsEnabled>thoughtsOffPeak',
    'thoughtsEnabled>thoughtsWindow',
    'thoughtsOffPeak>thoughtsHolidays',
    'wakeHint>wakeGapMinutes',
    'wakeHint>wakeHintSeconds',
    'willingnessEnabled>willingnessHint',
    'willingnessEnabled>willingnessMaxMinutes',
  ].sort().join(',');
  check('every dependent field hangs off a switch', pairs === expected, pairs);
  check('and they are marked as children', fields.every((field) => !field.dependsOn || field.child === true));
}

console.log('panel: every page paints from real server data:');
{
  const bundle = await import(new URL('../src/webui/client.js', import.meta.url).href);
  const pages = bundle.default?.panels ?? {};

  // 一个够用的假 DOM：面板只用 append / replaceChildren / remove / style / textContent。
  const makeElement = (tag = 'div', text = '') => {
    const classes = new Set();
    const node = {
      classList: {
        add: (name) => { classes.add(String(name)); },
        remove: (name) => { classes.delete(String(name)); },
        contains: (name) => classes.has(String(name)),
        toggle: (name, force) => {
          const key = String(name);
          const on = force === undefined ? !classes.has(key) : Boolean(force);
          if (on) classes.add(key); else classes.delete(key);
          return on;
        },
      },
      tagName: String(tag).toUpperCase(),
      className: '',
      style: {},
      dataset: {},
      children: [],
      parentNode: null,
      textContent: text,
      value: '',
      append(...items) {
        for (const item of items) {
          if (item === null || item === undefined) continue;
          const child = typeof item === 'string' ? { textContent: item, children: [] } : item;
          if (child && typeof child === 'object') child.parentNode = node;
          node.children.push(child);
        }
      },
      replaceChildren(...items) {
        for (const child of node.children) if (child && typeof child === 'object') child.parentNode = null;
        node.children = [];
        node.append(...items);
      },
      remove() {
        const parent = node.parentNode;
        if (!parent) return;
        const at = parent.children.indexOf(node);
        if (at >= 0) parent.children.splice(at, 1);
        node.parentNode = null;
      },
      replaceWith(next) {
        const parent = node.parentNode;
        if (!parent) return;
        const at = parent.children.indexOf(node);
        if (at < 0) return;
        parent.children[at] = next;
        if (next && typeof next === 'object') next.parentNode = parent;
        node.parentNode = null;
      },
      querySelectorAll() { return []; },
      addEventListener() {},
      setAttribute() {},
      focus() {},
    };
    return node;
  };
  const textOf = (node) => {
    if (node === null || node === undefined) return '';
    if (typeof node === 'string') return node;
    let out = typeof node.textContent === 'string' ? node.textContent : '';
    // 输入框里的当前值也算「看得见的字」。
    if (typeof node.value === 'string' && node.value) out += `\n${node.value}`;
    for (const child of node.children ?? []) out += `\n${textOf(child)}`;
    return out;
  };
  const makeUi = () => ({
    h: (tag, cls, text) => {
      const node = makeElement(tag, text ?? '');
      if (cls) {
        node.className = cls;
        for (const name of String(cls).split(/\s+/)) if (name) node.classList.add(name);
      }
      return node;
    },
    esc: (text) => String(text ?? ''),
    msgline: (text) => makeElement('div', String(text ?? '')),
    button: (label, opts) => { const node = makeElement('button', String(label ?? '')); node.onClick = opts?.onClick; return node; },
    rowbar: () => makeElement('div'),
    sheet: ({ title, en, desc } = {}) => {
      const root = makeElement('section');
      const body = makeElement('div');
      const note = makeElement('div');
      root.append(body);
      return { el: root, body, note, desc: makeElement('div', String(desc ?? en ?? title ?? '')) };
    },
    input: ({ value, type } = {}) => { const node = makeElement('input'); node.value = value ?? ''; node.type = type ?? 'text'; return node; },
    textarea: ({ rows } = {}) => { const node = makeElement('textarea'); node.rows = rows ?? 3; return node; },
    disable: () => ({ dispose() {} }),
    field: (label, control) => { const node = makeElement('label', String(label ?? '')); node.append(control); return node; },
    copyButton: (text) => makeElement('button', typeof text === 'function' ? text() : String(text ?? '')),
    confirm: async () => true,
    placeholder: (text) => makeElement('div', String(text ?? '')),
    pill: (text) => makeElement('span', String(text ?? '')),
    kv: (rows) => {
      const node = makeElement('dl');
      for (const row of rows ?? []) node.append(makeElement('dt', String(row.k)), makeElement('dd', String(row.v)));
      return node;
    },
    checkbox: (label, opts = {}) => {
      const input = makeElement('input');
      const node = makeElement('label', String(label ?? ''));
      node.append(input);
      node.onChange = opts.onChange;
      const box = { el: node, input, checked: opts.checked === true, setChecked(next) { box.checked = next; } };
      node.toggle = () => { box.checked = !box.checked; node.onChange?.(box.checked); };
      return box;
    },
  });

  const h = harness({ contextStaleMinutes: 1 });
  boot(h);
  const panelIds = Object.keys(pages).sort();

  for (const id of panelIds) {
    const root = makeElement('div');
    const ctx = {
      pageId: 'world:rhythm',
      panelId: id,
      language: 'zh',
      root,
      signal: new AbortController().signal,
      invoke: (method, args) => h.world.webUi('zh').invoke(id, method, args ?? []),
      invokeBinary: async () => new Uint8Array(),
      pickPath: async () => null,
      setConfig: async () => {},
      stream: async () => ({ dispose() {} }),
      interval: () => ({ dispose() {} }),
      timeout: () => ({ dispose() {} }),
      frame: (fn) => fn(),
      own: () => {},
      memo: () => null,
      guardLeave: () => {},
      scope: () => {},
      mountSlot: () => ({ dispose() {} }),
      refresh: () => {},
      ui: makeUi(),
    };
    let painted = '';
    let failure = '';
    try {
      await pages[id].mount(ctx);
      painted = textOf(root);
    } catch (error) {
      failure = String(error?.message ?? error);
    }
    check(`${id}: paints without a real browser`, failure === '', failure);
    check(`${id}: shows real words, not placeholders`, painted.trim().length > 20 && !painted.includes('undefined') && !painted.includes('NaN'), painted.slice(0, 60).replace(/\n/g, ' '));
  }

  {
    // 从属项的父项可能是文本框：睡眠时段没填才应该变淡（回归：以前只认 true，导致宽限期一直是灰的）。
    const dimsOf = async (world) => {
      const root = makeElement('div');
      await pages.sleep.mount({
        pageId: 'world:rhythm', panelId: 'sleep', language: 'zh', root,
        signal: new AbortController().signal,
        invoke: (method, args) => world.webUi('zh').invoke('sleep', method, args ?? []),
        interval: () => ({ dispose() {} }), refresh: () => {}, own: () => {},
        ui: makeUi(),
      });
      let dimmed = 0;
      const labels = [];
      const walk = (node) => {
        if (node.classList?.contains?.('rhythm-child-off')) { dimmed += 1; labels.push(String(node.dataset?.key ?? node.textContent ?? '')); }
        for (const child of node.children ?? []) if (child && typeof child === 'object') walk(child);
      };
      walk(root);
      return { dimmed, labels };
    };

    at('2026-11-02T09:00:00+08:00');
    const filled = harness({ sleepHint: true, sleepWindow: '22:00-08:00' });
    boot(filled);
    const filledDims = await dimsOf(filled.world);
    check('sleep: a filled window leaves the grace row alone', filledDims.dimmed === 0, JSON.stringify(filledDims));

    at('2026-11-02T09:00:00+08:00');
    const empty = harness({ sleepHint: true, sleepWindow: '' });
    boot(empty);
    const emptyDims = await dimsOf(empty.world);
    check('sleep: an empty window dims the grace row', emptyDims.dimmed === 1, JSON.stringify(emptyDims));
  }

  {
    // 从属项：父开关一关，缩进的那几行要变淡（这里是拿假 DOM 里的类名验的）。
    const childHarness = harness({ willingnessEnabled: true });
    boot(childHarness);
    const root = makeElement('div');
    const walk = (node, visit) => {
      visit(node);
      for (const child of node.children ?? []) {
        if (child && typeof child === 'object') walk(child, visit);
      }
    };
    const countClass = (name) => {
      let total = 0;
      walk(root, (node) => { if (node.classList?.contains?.(name)) total += 1; });
      return total;
    };
    await pages.nudge.mount({
      pageId: 'world:rhythm', panelId: 'nudge', language: 'zh', root,
      signal: new AbortController().signal,
      invoke: (method, args) => childHarness.world.webUi('zh').invoke('nudge', method, args ?? []),
      interval: () => ({ dispose() {} }), refresh: () => {}, own: () => {},
      ui: makeUi(),
    });
    check('nudge: the dependent rows are marked as children', countClass('rhythm-child') === 2, String(countClass('rhythm-child')));
    check('nudge: nothing is dimmed while the switch is on', countClass('rhythm-child-off') === 0, String(countClass('rhythm-child-off')));
    let switchNode = null;
    walk(root, (node) => {
      if (typeof node.onChange === 'function' && String(node.textContent ?? '').includes('搭话意愿')) switchNode = node;
    });
    switchNode?.toggle();
    check('nudge: turning the switch off dims them', countClass('rhythm-child-off') === 2, String(countClass('rhythm-child-off')));
    switchNode?.toggle();
    check('nudge: turning it back on undims them', countClass('rhythm-child-off') === 0, String(countClass('rhythm-child-off')));
    await childHarness.world.stop();
  }

{
  // 两层从属：探测器关着时，「多久没输入」也要跟着变淡。
  const nested = harness({ awayDetection: true, awayIdleProbe: false });
  await boot(nested);
  const root = makeElement('div');
  const walk = (node, visit) => {
    visit(node);
    for (const child of node.children ?? []) {
      if (child && typeof child === 'object') walk(child, visit);
    }
  };
  const countClass = (name) => {
    let total = 0;
    walk(root, (node) => { if (node.classList?.contains?.(name)) total += 1; });
    return total;
  };
  await pages.away.mount({
    pageId: 'world:rhythm', panelId: 'away', language: 'zh', root,
    signal: new AbortController().signal,
    invoke: (method, args) => nested.world.webUi('zh').invoke('away', method, args ?? []),
    interval: () => ({ dispose() {} }), refresh: () => {}, own: () => {},
    ui: makeUi(),
  });
  check('away: four rows hang off switches', countClass('rhythm-child') === 4, String(countClass('rhythm-child')));
  check('away: with the probe off only its own row is dimmed', countClass('rhythm-child-off') === 1, String(countClass('rhythm-child-off')));
  let detectionNode = null;
  walk(root, (node) => {
    if (typeof node.onChange === 'function' && String(node.textContent ?? '').includes('探测 ta 在不在')) detectionNode = node;
  });
  detectionNode?.toggle();
  check('away: turning the top switch off dims all four', countClass('rhythm-child-off') === 4, String(countClass('rhythm-child-off')));
  await nested.world.stop();
}

{
  // 1.1.x 写下的文件：意愿开着、次数还是 3。启动时要把它收进备份键，不能“界面不限、逻辑停在第三次”。
  const legacy = harness({ maxRounds: 3, willingnessEnabled: true });
  check('the file starts with the old pair', settingsOf(legacy).maxRounds === 3, String(settingsOf(legacy).maxRounds));
  await boot(legacy);
  const parked = settingsOf(legacy);
  check('booting parks the round limit', parked.maxRounds === 0, String(parked.maxRounds));
  check('and remembers it for later', parked.maxRoundsBackup === 3, String(parked.maxRoundsBackup));
  await legacy.world.stop();
}

{
  // 数字归零 = 关掉：页面上要看得出来（不能只靠提示里那句话）。
  const zeroShell = harness({ quietMinutes: 0, dailyCap: 0 });
  boot(zeroShell);
  const zeroRoot = makeElement('div');
  await pages.nudge.mount({
    pageId: 'world:rhythm', panelId: 'nudge', language: 'zh', root: zeroRoot,
    signal: new AbortController().signal,
    invoke: (method, args) => zeroShell.world.webUi('zh').invoke('nudge', method, args ?? []),
    interval: () => ({ dispose() {} }), refresh: () => {}, own: () => {},
    ui: makeUi(),
  });
  const zeroTexts = [];
  const sealed = (node, visit) => {
    visit(node);
    for (const child of node.children ?? []) if (child && typeof child === 'object') sealed(child, visit);
  };
  sealed(zeroRoot, (node) => {
    if (node?.classList?.contains?.('rhythm-zero') && String(node.textContent ?? '').trim()) zeroTexts.push(String(node.textContent).trim());
  });
  check('a zero quiet timer says it is off', zeroTexts.includes('已关闭'), zeroTexts.join('|'));
  check('a zero daily cap says there is no cap', zeroTexts.includes('不限'), zeroTexts.join('|'));
  const dimmed = (node, hit) => { hit(node); for (const child of node.children ?? []) if (child && typeof child === 'object') dimmed(child, hit); };
  let dimCount = 0;
  dimmed(zeroRoot, (node) => { if (node?.classList?.contains?.('rhythm-row-off')) dimCount += 1; });
  check('a zero setting is not greyed out', dimCount === 0, String(dimCount));
  await zeroShell.world.stop();
}

  {
    // 「最多唤醒几次」与搭话意愿互斥：意愿开着时它灰掉、显示 0，关掉时填回记住的数字。
    const nudgePage = rhythmPanels('zh').find((page) => page.id === 'nudge');
    const order = nudgePage.fields.map((field) => field.key);
    const limit = nudgePage.fields.find((field) => field.key === 'maxRounds');
    check('the page is called 基础作息', nudgePage.title === '基础作息', nudgePage.title);
    check('the round limit stands aside when willingness is on', limit?.disabledWhen === 'willingnessEnabled', String(limit?.disabledWhen));
    check('it sits under the whole willingness block', order.indexOf('maxRounds') === order.indexOf('willingnessHint') + 1, order.join(','));
    check('the idle gate moved to the bottom', order[order.length - 1] === 'onlyWhenIdle', order[order.length - 1]);
    const zeroOf = (key) => nudgePage.fields.find((field) => field.key === key)?.zeroLabel;
    check('a zero quiet timer is marked as off', zeroOf('quietMinutes') === 'off', String(zeroOf('quietMinutes')));
    check('a zero cap reads as no cap', zeroOf('dailyCap') === 'unlimited' && zeroOf('maxRounds') === 'unlimited', `${zeroOf('dailyCap')}/${zeroOf('maxRounds')}`);

    const shell = harness({ willingnessEnabled: true, maxRoundsBackup: 4 });
    boot(shell);
    const root = makeElement('div');
    const walk = (node, visit) => {
      visit(node);
      for (const child of node.children ?? []) {
        if (child && typeof child === 'object') walk(child, visit);
      }
    };
    await pages.nudge.mount({
      pageId: 'world:rhythm', panelId: 'nudge', language: 'zh', root,
      signal: new AbortController().signal,
      invoke: (method, args) => shell.world.webUi('zh').invoke('nudge', method, args ?? []),
      interval: () => ({ dispose() {} }), refresh: () => {}, own: () => {},
      ui: makeUi(),
    });
    const numbers = [];
    walk(root, (node) => { if (node?.type === 'number') numbers.push(node); });
    // 面板按字段顺序画，所以用字段名定位那一个数字框。
    const numberKeys = nudgePage.fields.filter((field) => field.kind === 'number').map((field) => field.key);
    const rounds = numbers[numberKeys.indexOf('maxRounds')];
    const countClass = (name) => {
      let total = 0;
      walk(root, (node) => { if (node.classList?.contains?.(name)) total += 1; });
      return total;
    };
    check('the round limit reads 0 while willingness is on', rounds?.value === '0', String(rounds?.value));
    check('and it cannot be typed into', rounds?.disabled === true, String(rounds?.disabled));
    const dimBase = countClass('rhythm-row-off');
    check('and the whole row is dimmed', dimBase >= 1, String(dimBase));

    let willingnessNode = null;
    walk(root, (node) => {
      if (typeof node.onChange === 'function' && String(node.textContent ?? '').includes('搭话意愿')) willingnessNode = node;
    });
    willingnessNode?.toggle();
    check('turning willingness off brings the number back', rounds?.value === '4', String(rounds?.value));
    check('and the field becomes editable again', rounds?.disabled === false, String(rounds?.disabled));
    check('and the row stops being dimmed', countClass('rhythm-row-off') === dimBase - 1, `${countClass('rhythm-row-off')}/${dimBase}`);
    willingnessNode?.toggle();
    check('turning it on again zeroes it again', rounds?.value === '0' && rounds?.disabled === true, `${rounds?.value}/${rounds?.disabled}`);
    check('and dims it again', countClass('rhythm-row-off') === dimBase, `${countClass('rhythm-row-off')}/${dimBase}`);

    const parkedSave = await shell.world.webUi('zh').invoke('nudge', 'save', [{ willingnessEnabled: true, maxRounds: 6 }]);
    const parkedSettings = settingsOf(shell);
    check('saving with willingness on parks the typed number', parkedSave?.ok === true && parkedSettings.maxRounds === 0 && parkedSettings.maxRoundsBackup === 6, `${parkedSettings.maxRounds}/${parkedSettings.maxRoundsBackup}`);
    const revived = await shell.world.webUi('zh').invoke('nudge', 'save', [{ willingnessEnabled: false, maxRounds: 4 }]);
    const revivedSettings = settingsOf(shell);
    check('turning it off puts a real number back', revived?.ok === true && revivedSettings.maxRounds === 4 && revivedSettings.maxRoundsBackup === 4, `${revivedSettings.maxRounds}/${revivedSettings.maxRoundsBackup}`);
    await shell.world.stop();
  }

  {
    // 念头页：勾上「按 DeepSeek 谷时」后自定义时段灰掉；下面那格清单单独保存。
    const tShell = harness({ thoughtsEnabled: true, thoughtsOffPeak: false });
    boot(tShell);
    const tRoot = makeElement('div');
    await pages.thoughts.mount({
      pageId: 'world:rhythm', panelId: 'thoughts', language: 'zh', root: tRoot,
      signal: new AbortController().signal,
      invoke: (method, args) => tShell.world.webUi('zh').invoke('thoughts', method, args ?? []),
      interval: () => ({ dispose() {} }), refresh: () => {}, own: () => {},
      ui: makeUi(),
    });
    const textInputs = [];
    const areas = [];
    const walk = (node, visit) => {
      visit(node);
      for (const child of node.children ?? []) {
        if (child && typeof child === 'object') walk(child, visit);
      }
    };
    walk(tRoot, (node) => {
      if (node?.tagName === 'INPUT' && node.type === 'text') textInputs.push(node);
      if (node?.tagName === 'TEXTAREA') areas.push(node);
    });
    const [windowInput, holidayInput] = textInputs;
    let offPeakNode = null;
    walk(tRoot, (node) => {
      if (typeof node.onChange === 'function' && String(node.textContent ?? '').includes('按 DeepSeek 谷时')) offPeakNode = node;
    });
    const countClass = (name) => {
      let total = 0;
      walk(tRoot, (node) => { if (node.classList?.contains?.(name)) total += 1; });
      return total;
    };
    check('thoughts ui: the two clock boxes are drawn', Boolean(windowInput && holidayInput), String(textInputs.length));
    check('thoughts ui: the custom window starts editable', windowInput?.disabled === false, String(windowInput?.disabled));
    offPeakNode?.toggle();
    check('thoughts ui: turning off-peak on greys the custom window out', windowInput?.disabled === true && countClass('rhythm-row-off') >= 1, `${windowInput?.disabled}/${countClass('rhythm-row-off')}`);
    offPeakNode?.toggle();
    check('thoughts ui: turning it off makes the window editable again', windowInput?.disabled === false, String(windowInput?.disabled));

    const area = areas[0];
    check('thoughts ui: the list starts empty', area?.value === '', JSON.stringify(area?.value));
    area.value = '或许可以去B站逛逛。\n\n或许可以画幅画。';
    let saveNode = null;
    walk(tRoot, (node) => { if (typeof node.onClick === 'function' && String(node.textContent ?? '') === '保存念头清单') saveNode = node; });
    saveNode?.onClick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const savedItems = readThoughtsFile(tShell).items;
    check('thoughts ui: the save button writes the list', savedItems.join('|') === '或许可以去B站逛逛。|或许可以画幅画。', JSON.stringify(savedItems));
    check('thoughts ui: the box is redrawn without the blank line', area?.value === '或许可以去B站逛逛。\n或许可以画幅画。', JSON.stringify(area?.value));

    // 回归（1.3.0 实机）：点表单的「保存」后，念头表单不该在清单下面再叠一块。
    const findButton = (label) => {
      let hit = null;
      walk(tRoot, (node) => { if (typeof node.onClick === 'function' && String(node.textContent ?? '') === label) hit = node; });
      return hit;
    };
    const countText = (needle) => {
      let total = 0;
      walk(tRoot, (node) => { if (typeof node.textContent === 'string' && node.textContent.includes(needle)) total += 1; });
      return total;
    };
    findButton('保存')?.onClick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    check('thoughts ui: saving the form leaves one settings card', countText('启用念头') === 1 && tRoot.children.length === 2, `${countText('启用念头')}/${tRoot.children.length}`);
    check('thoughts ui: the settings card stays on top of the list', textOf(tRoot.children[0]).includes('启用念头') && textOf(tRoot.children[1]).includes('保存念头清单'), textOf(tRoot.children[0]).slice(0, 60).replace(/\n/g, ' '));
    findButton('保存')?.onClick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    check('thoughts ui: saving twice still leaves one settings card', countText('启用念头') === 1 && tRoot.children.length === 2, `${countText('启用念头')}/${tRoot.children.length}`);
    await tShell.world.stop();
  }

  const channelsRoot = makeElement('div');
  const channelsPage = (() => {
    const ctx = {
      pageId: 'world:rhythm', panelId: 'channels', language: 'zh', root: channelsRoot,
      signal: new AbortController().signal,
      invoke: (method, args) => h.world.webUi('zh').invoke('channels', method, args ?? []),
      interval: () => ({ dispose() {} }), refresh: () => {}, own: () => {},
      ui: makeUi(),
    };
    return pages.channels.mount(ctx).then(() => textOf(channelsRoot));
  })();
  const channelsText = await channelsPage;
  check('channels: an empty table shows one blank row', channelsText.includes('还没有配过渠道') && channelsText.includes('还没见人说过话'), channelsText.slice(-160).replace(/\n/g, ' '));
  check('channels: the trust rules are spelled out', /对话窗口/.test(channelsText) && /id/.test(channelsText));
  check(
    'channels: the quotation settings are drawn under the table',
    channelsText.includes('唤醒时带上最近对话的事实') && channelsText.includes('多久算「上下文可能丢了」'),
    channelsText.slice(-160).replace(/\\n/g, ' '),
  );
  check(
    'channels: whether-to-quote comes before who-can-be-quoted',
    channelsText.indexOf('唤醒时带上最近对话的事实') < channelsText.indexOf('添加一行'),
    `${channelsText.indexOf('唤醒时带上最近对话的事实')}/${channelsText.indexOf('添加一行')}`,
  );
  {
    // 回归（1.3.0 实机）：对话线索页也是两段式，表单保存后同样不能多叠一块。
    const walkCh = (node, visit) => {
      visit(node);
      for (const child of node.children ?? []) if (child && typeof child === 'object') walkCh(child, visit);
    };
    const countCh = (needle) => {
      let total = 0;
      walkCh(channelsRoot, (node) => { if (typeof node.textContent === 'string' && node.textContent.includes(needle)) total += 1; });
      return total;
    };
    const findSave = () => {
      let hit = null;
      walkCh(channelsRoot, (node) => { if (typeof node.onClick === 'function' && String(node.textContent ?? '') === '保存') hit = node; });
      return hit;
    };
    findSave()?.onClick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    check('channels ui: saving the quote form leaves one settings card', countCh('多久算「上下文可能丢了」') === 1 && countCh('保存渠道表') === 1, `${countCh('多久算「上下文可能丢了」')}/${countCh('保存渠道表')}`);
    check('channels ui: the cards keep their order after saving', textOf(channelsRoot.children[0]).includes('唤醒时带上最近对话的事实') && textOf(channelsRoot.children[channelsRoot.children.length - 1]).includes('保存渠道表'), `cards=${channelsRoot.children.length}`);
    findSave()?.onClick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    check('channels ui: saving twice still leaves one settings card', countCh('多久算「上下文可能丢了」') === 1 && countCh('保存渠道表') === 1, `${countCh('多久算「上下文可能丢了」')}/${countCh('保存渠道表')}`);
  }

  h.world.channelPrefixes.add('clawbridge');
  h.world.channelPrefixes.add('desktop-pet');
  const stateRoot = makeElement('div');
  await pages.state.mount({
    pageId: 'world:rhythm', panelId: 'state', language: 'zh', root: stateRoot,
    signal: new AbortController().signal,
    invoke: (method, args) => h.world.webUi('zh').invoke('state', method, args ?? []),
    interval: () => ({ dispose() {} }), refresh: () => {}, own: () => {},
    ui: makeUi(),
  });
  const stateText = textOf(stateRoot);
  check('state: the readable channel name is used, not the raw id', stateText.includes('对话窗口') && !stateText.includes('desktop-pet') && !stateText.includes('clawbridge'), stateText.slice(0, 140).replace(/\n/g, ' '));
  check('state: the rows are the ones the owner asked for', ['当前状态', '当日唤醒', '下轮唤醒时间', '搭话意愿', '场景感知', '当日梦境', '可信渠道'].every((k) => stateText.includes(k)), stateText.slice(0, 200).replace(/\n/g, ' '));
  check('state: the card is just called state', stateText.includes('状态') && !stateText.includes('现在的状态'));
  check('state: the chat window is named and listed first', stateText.includes('桌宠对话窗口'), stateText.slice(0, 240).replace(/\n/g, ' '));
  check('state: the woken count moved into the state line', !stateText.includes('今夜被吵醒'));
  check('state: the file path is not printed on the page', !stateText.includes('status.json'));
  check('state: the button says it wakes by hand', stateText.includes('手动唤醒'));

  const snap2 = await h.world.webUi('zh').invoke('state', 'load', []);
  check('status: dreams are a phase, not a number', snap2.status.dream.today === 'not-slept' && typeof snap2.status.dream.enabled === 'boolean', JSON.stringify(snap2.status.dream));
  check('status: presence says when it was probed', snap2.status.presence === null || typeof snap2.status.presence.at === 'string', JSON.stringify(snap2.status.presence));
  check('status: two channels can share one readable name', new Set(snap2.status.speak.labels ?? []).size === (snap2.status.speak.labels ?? []).length, JSON.stringify(snap2.status.speak));

  const paint = async (hh, id, language = 'zh') => {
    const root2 = makeElement('div');
    await pages[id].mount({
      pageId: 'world:rhythm', panelId: id, language, root: root2,
      signal: new AbortController().signal,
      invoke: (method, args) => hh.world.webUi(language).invoke(id, method, args ?? []),
      interval: () => ({ dispose() {} }), refresh: () => {}, own: () => {},
      ui: makeUi(),
    });
    return textOf(root2);
  };

  // 睡着之后的那一行：「睡觉中 [被吵醒 1 次]」——计数并进状态，不再单独占一行。
  at('2026-11-02T22:05:00+08:00');
  const sleeper = harness({ sleepWindow: '22:00-08:00', bedtimeGraceMinutes: 0, quietMinutes: 10 });
  await boot(sleeper);
  sleeper.world.tick();
  advance(10);
  sleeper.world.tick();
  // 入睡那一刻会记一次「已被打扰」，30 分钟内再来人算同一场；这里隔足 40 分钟。
  advance(40);
  addEvent(sleeper, 'clawbridge.message');
  sleeper.world.tick();
  const dreamSnap = await sleeper.world.webUi('zh').invoke('state', 'load', []);
  const asleepText = await paint(sleeper, 'state');
  check('state: a woken sleeper says so in the state line', asleepText.includes('睡觉中 [被吵醒 1 次]'), JSON.stringify(dreamSnap.status.sleep));
  check('status: a night with no dream says none', dreamSnap.status.dream.today === 'none', JSON.stringify(dreamSnap.status.dream));
  await sleeper.world.stop();

  // 只登记一个微信渠道时，「可信渠道」就只该有它——不能把出厂种子里那个 QQ 也列出来。
  at('2026-11-02T09:00:00+08:00');
  const one = harness({});
  writeChannels(one, [{ channel: 'wechat-claw', alias: '微信', senders: [] }]);
  await boot(one);
  const oneText = await paint(one, 'state');
  check('state: only registered channels count as trusted', oneText.includes('微信') && !oneText.includes('QQ'), oneText.slice(0, 240).replace(/\n/g, ' '));
  const oneSnap = await one.world.webUi('zh').invoke('state', 'load', []);
  check('status: the trusted list follows the channel table', JSON.stringify(oneSnap.status.speak.trusted) === '["微信"]', JSON.stringify(oneSnap.status.speak.trusted));
  await one.world.stop();

}

console.log('quote: the last exchange keeps who, where and when:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'clawbridge', alias: '微信', senders: ['wxid_owner'] }]);
  await boot(h);
  h.events.push({
    cursor: h.events.length + 1, type: 'clawbridge.message', ts: iso(clock), source: 'clawbridge', origin: 'external',
    text: '[微信 09:05:00] 主人: 今晚吃什么', senderKey: 'wxid_owner',
    meta: { conv: { kind: 'private', id: 'wxid_owner' } },
  });
  advance(15);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('the exchange names the channel and the kind', /最后一次对话（微信私聊）：「/.test(text), text);
  check('the sender stays with the words', text.includes('主人: 今晚吃什么'), text);
  await h.world.stop();
}

console.log('quote: the official QQ plugin names the kind through target.kind:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'qq-official', alias: 'QQ', senders: ['10001'] }]);
  await boot(h);
  h.events.push({
    cursor: h.events.length + 1, type: 'qq-official.message', ts: iso(clock), source: 'qq', origin: 'external',
    text: '#5 [私聊 09:05] 熟人(10001): 半个西瓜还在', senderKey: '10001',
    meta: { target: { kind: 'c2c', id: '10001' } },
  });
  advance(15);
  h.world.tick();
  const direct = String(h.pushes.at(-1).spec.render());
  check('a c2c message is named as a private chat', /\u6700\u540e\u4e00\u6b21\u5bf9\u8bdd\uff08QQ\u79c1\u804a\uff09\uff1a\u300c/.test(direct), direct);

  h.events.push({
    cursor: h.events.length + 1, type: 'qq-official.message', ts: iso(clock), source: 'qq', origin: 'external',
    text: '#6 [群聊 09:20] 陌生人(20002): 开发鱼偷吃柠檬', senderKey: '20002',
    meta: { target: { kind: 'group', id: 'g1' } },
  });
  advance(15);
  h.world.tick();
  const group = String(h.pushes.at(-1).spec.render());
  check('a group message is only named, never quoted', group.includes('\u6700\u540e\u4e00\u6b21\u5bf9\u8bdd\u5728QQ\u7fa4\u804a') && !group.includes('\u5077\u5403\u67e0\u6aac'), group);

  // 它在群里回了一句：上一行已经写了「QQ群聊」，这一行就不该再点一次渠道
  h.events.push({
    cursor: h.events.length + 1, type: 'qq-official.sent', ts: iso(clock + 60_000), source: 'qq', origin: 'external',
    text: '#7 [群聊 09:21] 你: 那就下周再说', tags: ['speak'],
    meta: { target: { kind: 'group', id: 'g1' } },
  });
  advance(16);
  h.world.tick();
  const replied = String(h.pushes.at(-1).spec.render());
  check('its own reply in the group does not repeat the channel', replied.includes('你说：「那就下周再说') && !replied.includes('（QQ）'), replied);
  await h.world.stop();
}

console.log('quote: a registered channel with an unknown sender only gives the time and the channel:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'qq-official', alias: 'QQ', senders: ['10001'] }]);
  await boot(h);
  h.events.push({
    cursor: h.events.length + 1, type: 'qq-official.message', ts: iso(clock), source: 'qq', origin: 'external',
    text: '#3 [私聊 09:05] 陌生人(99999): 开发鱼偷吃柠檬', senderKey: '99999',
    meta: { conv: { kind: 'private' } },
  });
  advance(15);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('the fresh message is named by channel instead', text.includes('最后一次对话在QQ') && !text.includes('最后一次对话是'), text);
  check('and the stranger words stay out', !text.includes('偷吃柠檬'), text);
  await h.world.stop();
}

console.log('a send receipt is not someone talking:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10 });
  await boot(h);
  advance(20);
  h.events.push({
    cursor: h.events.length + 1, type: 'qq-official.sent', ts: iso(clock), source: 'qq', origin: 'external',
    text: '发出去了', meta: {},
  });
  h.world.tick();
  const text = String(h.pushes.at(-1)?.spec.render() ?? '');
  check('the quiet stretch keeps counting', text.includes('安静了约 20 分钟'), text);
  await h.world.stop();
}

console.log('quote: its own reply on a channel rides along:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'qq-official', alias: 'QQ', senders: ['10001'] }]);
  await boot(h);
  h.events.push({
    cursor: h.events.length + 1, type: 'qq-official.message', ts: new Date(clock).toISOString(), source: 'qq',
    origin: 'external', text: '#13 [私聊 09:08] 开发鱼: 吃了吗', senderKey: '10001',
    meta: { conv: { kind: 'private' } },
  });
  advance(1);
  h.events.push({
    cursor: h.events.length + 1, type: 'qq-official.sent', ts: new Date(clock).toISOString(), source: 'qq',
    origin: 'external', text: '#14 [私聊 09:09] 你: 还没，等下',
    tags: ['speak'], senderKey: 'qq-official.c2c:10001', meta: {},
  });
  advance(15);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('the incoming words are quoted', text.includes('开发鱼: 吃了吗'), text);
  check('and its own reply follows', text.includes('] 你说') && text.includes('还没，等下'), text);
  check('without the you: marker the channel plugin puts in front', !text.includes('「你: '), text);
  check('and no claim that nobody answered', !text.includes('还没人接话'), text);
  await h.world.stop();
}

console.log('quote: a sentence that already ends is left alone:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  await boot(h);
  h.events.push({
    cursor: 1, type: 'desktop-pet.message', ts: new Date(clock).toISOString(), source: 'desktop-pet',
    origin: 'external', text: '你在干什么',
  });
  h.events.push({
    cursor: 2, type: 'desktop-pet.self', ts: new Date(clock + 60_000).toISOString(), source: 'desktop-pet',
    origin: 'external', text: '数白饭中...', meta: { kind: 'say' },
  });
  advance(20);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('no second full stop after an ellipsis', !text.includes('\u2026。'), text);
  await h.world.stop();
}

console.log('stream: its words survive the call_id/item_id split:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'clawbridge', alias: '微信', senders: [] }]);
  await boot(h);
  h.events.push({
    cursor: 1, type: 'clawbridge.message', ts: new Date(clock).toISOString(), source: 'clawbridge',
    origin: 'external', text: '那个东西弄好了吗',
  });
  const tap = h.world.outputTap();
  tap.onEvent({ type: 'response.output_item.added', item: { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'clawbridge_send' } });
  tap.onEvent({ type: 'response.function_call_arguments.done', item_id: 'fc_1', arguments: '{"text":"\u5f04\u597d\u4e86"}' });
  advance(20);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('the reply is quoted even though the ids differ', text.includes('弄好了'), text);
  await h.world.stop();
}

console.log('stream: a tool named wechat_send speaks on the wechat-claw channel:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'wechat-claw', alias: '微信', senders: ['wxid_owner'] }]);
  await boot(h);
  h.events.push({
    cursor: 1, type: 'wechat-claw.message', ts: new Date(clock).toISOString(), source: 'wechat-claw',
    origin: 'external', text: '[微信 09:00] 主人: 那个弄好了吗', senderKey: 'wxid_owner',
    meta: { conv: { kind: 'private', id: 'wxid_owner' } },
  });
  const tap = h.world.outputTap();
  tap.onEvent({ type: 'response.output_item.added', item: { type: 'function_call', id: 'fc_9', call_id: 'call_9', name: 'wechat_send' } });
  tap.onEvent({ type: 'response.function_call_arguments.done', item_id: 'fc_9', arguments: '{"text":"\u5f04\u597d\u4e86\uff0c\u4f60\u770b\u770b"}' });
  advance(20);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('its reply counts as speech even though the names differ', text.includes('你说：「弄好了，你看看'), text);
  check('and the channel is the one it really speaks on', !text.includes('wechat-claw') && text.includes('（微信私聊）'), text);
  await h.world.stop();
}

console.log('quote: a registered channel with a matching id gets quoted:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  // 插件不分官方第三方：登记了渠道、填对了 id，原话就能进正文。
  writeChannels(h, [{ channel: 'telegram', alias: '电报', senders: ['42'] }]);
  await boot(h);
  h.events.push({
    cursor: 1, type: 'telegram.message', ts: new Date(clock).toISOString(), source: 'telegram',
    origin: 'external', text: '今晚不回来吃饭', senderKey: '42', meta: { conv: { kind: 'private', id: '42' } },
  });
  advance(20);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('the words are quoted', text.includes('今晚不回来吃饭'), text);
  check('and the channel is named', text.includes('（电报私聊）'), text);
  await h.world.stop();
}

console.log('quote: an id that only looks like one never matches:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'telegram', alias: '电报', senders: ['42'] }]);
  await boot(h);
  h.events.push({
    cursor: 1, type: 'telegram.message', ts: new Date(clock).toISOString(), source: 'telegram',
    origin: 'external', text: '今晚不回来吃饭', meta: { from: '42', conv: { kind: 'private', id: '42' } },
  });
  advance(20);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('without the host sender key the words stay out', !text.includes('今晚不回来吃饭'), text);
  check('but the channel is still named', text.includes('最后一次对话在电报'), text);
  await h.world.stop();
}

console.log('quote: OneBot records its own line as a .self event:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'qq', alias: 'QQ', senders: ['10086'] }]);
  await boot(h);
  h.events.push({
    cursor: 1, type: 'qq.message', ts: new Date(clock).toISOString(), source: 'qq',
    origin: 'external', text: '#11 [私聊 09:00] 主人(10086): 那半个西瓜还在', senderKey: '10086',
    meta: { conv: { kind: 'private', id: '10086' } },
  });
  h.events.push({
    cursor: 2, type: 'qq.self', ts: new Date(clock + 60_000).toISOString(), source: 'qq',
    origin: 'external', text: '#12 [私聊 09:01] 你: 吃了它', senderKey: '10086',
    meta: { conv: { kind: 'private', id: '10086' } },
  });
  advance(20);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('its own line is quoted even without a speak tag', text.includes('\u4f60\u8bf4\uff1a\u300c\u5403\u4e86\u5b83'), text);
  check('and the channel stays the private QQ one', text.includes('\uff08QQ\u79c1\u804a\uff09') && !text.includes('#12'), text);
  await h.world.stop();
}

console.log('quote: a draft is not something it said:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'qq', alias: 'QQ', senders: ['10086'] }]);
  await boot(h);
  h.events.push({
    cursor: 1, type: 'qq.message', ts: new Date(clock).toISOString(), source: 'qq',
    origin: 'external', text: '#11 [私聊 09:00] 主人(10086): 那半个西瓜还在', senderKey: '10086',
    meta: { conv: { kind: 'private', id: '10086' } },
  });
  const tap = h.world.outputTap();
  tap.onEvent({ type: 'response.output_item.added', item: { type: 'function_call', id: 'fc_d', call_id: 'call_d', name: 'qq_draft' } });
  tap.onEvent({ type: 'response.function_call_arguments.done', item_id: 'fc_d', arguments: '{"to":"10086","text":"\u6211\u5148\u5403\u4e00\u534a"}' });
  advance(20);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('a cancelable draft never shows up as its words', !text.includes('\u6211\u5148\u5403\u4e00\u534a'), text);
  await h.world.stop();
}

console.log('quote: qq-final keeps the conversation as an address and puts the id after a colon:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'qq', alias: 'QQ', senders: ['10086'] }]);
  await boot(h);
  h.events.push({
    cursor: 1, type: 'qq.message', ts: new Date(clock).toISOString(), source: 'qq',
    origin: 'external', text: '[私聊 09:00]：#77 那半个西瓜还在', senderKey: 'private:10086',
    meta: { conv: 'private:10086', role: 'user', user: 10086, sender: '主人(QQ:10086)' },
  });
  advance(20);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('the words come out without the envelope', text.includes('那半个西瓜还在') && !text.includes('#77'), text);
  check('and it is still a private QQ talk', text.includes('（QQ私聊）'), text);
  await h.world.stop();
}

console.log('quote: a group address in that shape is still a group:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'qq', alias: 'QQ', senders: ['group:555'] }]);
  await boot(h);
  h.events.push({
    cursor: 1, type: 'qq.message', ts: new Date(clock).toISOString(), source: 'qq',
    origin: 'external', text: '[群聊 09:00]：#78 群里有人说话', senderKey: 'group:555',
    meta: { conv: 'group:555', role: 'user', user: 555 },
  });
  advance(20);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('a group id never unlocks the words', !text.includes('群里有人说话'), text);
  await h.world.stop();
}

console.log('quote: what it sent is not someone talking to it:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1, onlyWhenIdle: false });
  writeChannels(h, [{ channel: 'qq', alias: 'QQ', senders: ['10086'] }]);
  await boot(h);
  h.events.push({
    cursor: 1, type: 'qq.message', ts: new Date(clock).toISOString(), source: 'qq',
    origin: 'external', text: '[私聊 08:50]：#77 那半个西瓜还在', senderKey: 'private:10086',
    meta: { conv: 'private:10086', role: 'user', user: 10086 },
  });
  h.events.push({
    cursor: 2, type: 'qq.message', ts: new Date(clock + 60_000).toISOString(), source: 'qq',
    origin: 'external', text: '[私聊 09:01]：#80 吃了它', senderKey: 'private:10086',
    meta: { conv: 'private:10086', role: 'assistant', self: true },
  });
  advance(20);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('its own echo is not quoted as the other side', !text.includes('吃了它'), text);
  check('the earlier real line is what gets quoted', text.includes('那半个西瓜还在'), text);
  await h.world.stop();
}

console.log('quote: qq promax uses corner brackets and a full width colon:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'qq', alias: 'QQ', senders: ['10086'] }]);
  await boot(h);
  h.events.push({
    cursor: 1, type: 'qq.message', ts: new Date(clock).toISOString(), source: 'qq',
    origin: 'external', text: '【QQ私聊 09:00 主人(QQ:10086)】：#99 那半个西瓜还在', senderKey: 'private:10086',
    meta: { conv: 'private:10086', role: 'user', user: 10086 },
  });
  advance(20);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('the corner bracket envelope is stripped too', text.includes('那半个西瓜还在') && !text.includes('QQ私聊 09:00'), text);
  await h.world.stop();
}

console.log('quote: feishu sends its own prefix with the sender and a footer note:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'feishu', alias: '飞书', senders: ['ou_owner'] }]);
  await boot(h);
  h.events.push({
    cursor: 1, type: 'feishu.message', ts: new Date(clock).toISOString(), source: 'feishu',
    origin: 'external', text: '[飞书私聊] 那半个西瓜还在\n(chatId: oc_1 · messageId: om_2 · from: 主人)',
    senderKey: 'feishu.ou_owner', meta: { chatId: 'oc_1', messageId: 'om_2', openId: 'ou_owner', chatType: 'p2p' },
  });
  advance(20);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('the footer note stays out of the quote', text.includes('那半个西瓜还在') && !text.includes('chatId'), text);
  check('and the channel reads as feishu', text.includes('（飞书私聊）'), text);
  await h.world.stop();
}

console.log('restart: its last words are remembered from the event store:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'clawbridge', alias: '微信', senders: [] }]);
  h.events.push({
    cursor: 1, type: 'clawbridge.message', ts: new Date(clock).toISOString(), source: 'clawbridge',
    origin: 'external', text: '在吗',
  });
  h.events.push({
    cursor: 2, type: 'clawbridge.sent', ts: new Date(clock + 60_000).toISOString(), source: 'clawbridge',
    origin: 'external', text: '#3 [微信 09:01] 你: 在的', tags: ['speak'],
  });
  await boot(h);
  advance(20);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('a restart still knows what it said', text.includes('在的'), text);
  await h.world.stop();
}

console.log('restart: words from a channel that never echoes are not quoted later:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10,contextStaleMinutes: 1 });
  const file = stateFilePath(join(h.dir, 'deployment', 'data'));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({
    version: 1, dayKey: '2026-11-02', nudgesToday: 0, rounds: 0, unanswered: 0,
    lastNudgeAt: null, lastOutcome: null, lastOutcomeAt: null, sleep: null, lastDream: null,
    lastSaid: { at: clock + 5 * MINUTE, text: '早上好', channel: 'desktop-pet' },
  }));
  h.events.push({
    cursor: 1, type: 'wechat-claw.message', ts: new Date(clock + 20 * MINUTE).toISOString(),
    source: 'wechat-claw', origin: 'external', text: '[微信私聊] 在忙吗',
  });
  writeChannels(h, [{ channel: 'wechat-claw', alias: '微信', senders: [] }]);
  await boot(h);
  check('the stale line is dropped at startup', readState(h).lastSaid === null, JSON.stringify(readState(h).lastSaid));
  advance(30);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('and it is never quoted', !text.includes('早上好'), text);
  await h.world.stop();
}

console.log('restart: an older line from another channel is never passed off as the last one:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10,contextStaleMinutes: 1 });
  h.events.push(
    { cursor: 1, type: 'desktop-pet.message', ts: new Date(clock).toISOString(), source: 'desktop-pet', origin: 'external', text: '早' },
    { cursor: 2, type: 'desktop-pet.self', ts: new Date(clock + 5 * MINUTE).toISOString(), source: 'desktop-pet', origin: 'external', text: '你说：早上好' },
    { cursor: 3, type: 'wechat-claw.message', ts: new Date(clock + 20 * MINUTE).toISOString(), source: 'wechat-claw', origin: 'external', text: '[微信私聊] 在忙吗' },
  );
  writeChannels(h, [{ channel: 'wechat-claw', alias: '微信', senders: [] }]);
  await boot(h);
  advance(30);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('nothing is quoted as its last words', !text.includes('你上次说'), text);
  check('and the old line never shows up', !text.includes('早上好'), text);
  await h.world.stop();
  // 对照(它那句话晚于最新一条消息时照常引用)已由前面几块 .self 用例覆盖，这里不重复。
}

console.log('restart: its last words survive a channel that records nothing:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  h.events.push({
    cursor: 1, type: 'wechat-claw.message', ts: new Date(clock).toISOString(), source: 'wechat-claw',
    origin: 'external', text: '[微信私聊] 在吗',
  });
  writeChannels(h, [{ channel: 'wechat-claw', alias: '微信', senders: [] }]);
  await boot(h);
  h.world.tick();
  // 微信桥不发回录事件：只有 outputTap 看到它调了 wechat_send
  const tap = h.world.outputTap();
  tap.onEvent({ type: 'response.output_item.added', item: { type: 'function_call', name: 'wechat_send', call_id: 'call_1', id: 'fc_1' } });
  tap.onEvent({ type: 'response.function_call_arguments.done', item_id: 'call_1', arguments: JSON.stringify({ text: '今晚早点睡' }) });
  const saved = readState(h).lastSaid;
  check('the words it said are written into the state file', saved?.text === '今晚早点睡', JSON.stringify(saved));
  check('and they keep their channel', saved?.channel === 'wechat-claw', JSON.stringify(saved));
  await h.world.stop();

  // 重启：事件库里一条「它说过话」的记录都没有
  const again = harness(h.cfg, { dir: h.dir });
  await boot(again);
  advance(20);
  again.world.tick();
  const text = String(again.pushes.at(-1).spec.render());
  check('after a restart the last words are still known', text.includes('今晚早点睡'), text);
  check('and not an older line from another channel', !text.includes('在吗'), text);
  await again.world.stop();
}

console.log('quote: an activity note is never mistaken for speech:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  h.events.push({
    cursor: 1, type: 'desktop-pet.self', ts: new Date(clock).toISOString(), source: 'desktop-pet',
    origin: 'external', text: '做了:append_file、end_turn', meta: { kind: 'activity' },
  });
  await boot(h);
  advance(20);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('the tool note is left out', !text.includes('append_file'), text);
  await h.world.stop();
}

console.log('dream types: the reader can keep its own list:');
{
  const run = async (settings, seq) => {
    at('2026-11-02T21:50:00+08:00');
    const h = harness({
      sleepWindow: '22:00-08:00',
      dreamEnabled: true,
      dreamChance: 1,
      dreamAfterMinutes: 60,
      dreamMaxPerNight: 1,
      ...settings,
    });
    let n = 0;
    h.world.opts.random = () => seq[Math.min(n++, seq.length - 1)];
    await boot(h);
    advance(10);
    h.world.tick();
    advance(20);
    h.world.tick();
    const plan = h.world.state.sleep.dreamPlan;
    return { h, plan };
  };

  const own = await run({ dreamTypes: '下雨的， 关于{user}的 ,, 下雨的' }, [0.5, 0.5, 0]);
  check('a dream type comes from the setting', own.plan?.type === '下雨的', JSON.stringify(own.plan));
  await own.h.world.stop();

  const second = await run({ dreamTypes: '下雨的, 关于{user}的' }, [0.5, 0.5, 0.9]);
  check('the placeholder is filled in the reader list too', second.plan?.type === '关于ta的', JSON.stringify(second.plan));
  await second.h.world.stop();

  const builtin = await run({ dreamTypes: '' }, [0.5, 0.5, 0]);
  check('an empty list falls back to the built-in kinds', Boolean(builtin.plan?.type) && builtin.plan.type !== '下雨的', JSON.stringify(builtin.plan));
  await builtin.h.world.stop();

  const h = harness({});
  await boot(h);
  const ui = h.world.webUi('zh');
  const tooMany = await ui.invoke('dream', 'save', [{ dreamTypes: Array.from({ length: 21 }, (_, i) => `t${i}`).join(',') }]);
  check('too many kinds are refused', tooMany?.ok === false && (tooMany.problems ?? []).some((one) => one.includes('dreamTypes')), JSON.stringify(tooMany));
  const tooLong = await ui.invoke('dream', 'save', [{ dreamTypes: '一个非常非常非常长的梦境类型词还要更长', }]);
  check('an over-long kind is refused', tooLong?.ok === false && (tooLong.problems ?? []).some((one) => one.includes('dreamTypes')), JSON.stringify(tooLong));
  const payload = await ui.invoke('dream', 'load', []);
  const page = (payload.panels ?? []).find((one) => one.id === 'dream');
  const field = page?.fields?.find((one) => one.key === 'dreamTypes');
  const chanceField = page?.fields?.find((one) => one.key === 'dreamChance');
  check('the chance row is called a dream chance, not a per-night one', chanceField?.label === '做梦的概率', chanceField?.label ?? '');
  check('the dream page carries the field', field?.kind === 'text' && page.fields.indexOf(field) === page.fields.findIndex((one) => one.key === 'dreamMaxPerNight') + 1);
  check('its hint explains the format instead of listing words', Boolean(field?.hint?.includes('20') && field?.hint?.includes('清空则恢复默认值')), field?.hint ?? '');

  // 框里直接给出生效值：留空时就是出厂那几种。
  const fresh = harness({});
  await boot(fresh);
  const freshUi = fresh.world.webUi('zh');
  const firstLoad = await freshUi.invoke('dream', 'load', []);
  check('the box shows the factory kinds while the file is empty', String(firstLoad.settings?.dreamTypes ?? '').includes('天马行空的'), String(firstLoad.settings?.dreamTypes ?? ''));
  const cleared = await freshUi.invoke('dream', 'save', [{ dreamTypes: '' }]);
  check('clearing it saves an empty list, not the words', cleared?.ok === true && settingsOf(fresh).dreamTypes === '', JSON.stringify({ ok: cleared?.ok, saved: settingsOf(fresh).dreamTypes }));
  const afterClear = await freshUi.invoke('dream', 'load', []);
  check('and the box fills the factory kinds back in', String(afterClear.settings?.dreamTypes ?? '').includes('天马行空的'), String(afterClear.settings?.dreamTypes ?? ''));
  const typed = await freshUi.invoke('dream', 'save', [{ dreamTypes: '下雨的, 撞车的' }]);
  check('a custom list is stored as typed', typed?.ok === true && settingsOf(fresh).dreamTypes === '下雨的，撞车的', String(settingsOf(fresh).dreamTypes));
  await fresh.world.stop();
  await h.world.stop();
}

console.log('presence: the page says so when the machine cannot sense anything:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ awayDetection: true });
  let probes = 0;
  h.world.opts.detectPresence = async () => { probes += 1; return { locked: false, idleSeconds: 0, at: clock }; };
  h.world.opts.presenceSupported = () => false;
  await boot(h);
  advance(40);
  h.world.tick();
  await settlePresence(h);
  check('no probe is attempted on an unsupported machine', probes === 0, String(probes));
  const payload = await h.world.webUi('zh').invoke('away', 'load', []);
  check('the page is told the machine cannot sense it', payload.presenceSupported === false, JSON.stringify(payload.presenceSupported));
  const status = payload.status ?? {};
  check('the status keeps no presence record', status.presence === null, JSON.stringify(status.presence));
  check('the page is called presence', rhythmPanels('zh').find((one) => one.id === 'away')?.title === '场景感知');
  await h.world.stop();
}

console.log('panel: quotes and context sit with the channels:');
{
  const h = harness({ contextAware: true, contextQuotes: true, contextStaleMinutes: 0 });
  await boot(h);
  const payload = await h.world.webUi('zh').invoke('channels', 'load', []);
  const page = (payload.panels ?? []).find((one) => one.id === 'channels');
  const keys = (page?.fields ?? []).map((field) => field.key);
  check('the channels page carries the quotation settings', keys.join(',') === 'contextAware,contextQuotes,contextStaleMinutes', keys.join(','));
  check('and two of them hang off the context switch', (page?.fields ?? []).filter((field) => field.dependsOn === 'contextAware').length === 2);
  const gone = (payload.panels ?? []).filter((one) => one.id === 'advanced');
  check('the advanced page is gone', gone.length === 0);
  check('no page carries them twice', (payload.panels ?? []).filter((one) => (one.fields ?? []).some((field) => field.key === 'contextAware')).length === 1);
  await h.world.stop();
}

console.log('wording page: the reader can rewrite the hints:'); {
  const h = harness({ quietMinutes: 10, sleepWindow: '22:00-08:00', bedtimeGraceMinutes: 0 });
  await boot(h);
  const ui = h.world.webUi('zh');
  const page = await ui.invoke('text', 'load', []);
  const messagesFile = join(h.dir, 'deployment', 'data', 'rhythm', 'messages.json');
  const readMessages = () => JSON.parse(readFileSync(messagesFile, 'utf8'));

  check('the page is called rhythm wording', rhythmPanels('zh').find((one) => one.id === 'text')?.title === '作息提示');
  check('the wording page hands over the five hints and the reminder', Object.keys(page.messages?.texts ?? {}).length === 6 && typeof page.messages?.texts?.record === 'string', Object.keys(page.messages?.texts ?? {}).join(','));
  check('and the four willingness lines', (page.messages?.willing ?? []).length === 4, String((page.messages?.willing ?? []).length));
  check('the placeholders offered never name a person', !(page.messages?.placeholders ?? []).includes('{user}'), (page.messages?.placeholders ?? []).join(' '));
  check('the factory dream text does not name one either', !String(page.messages?.defaults?.dream ?? '').includes('{user}'));

  // 旧文件里把称呼写成 {user}：读进来就换成 ta，文件也顺手改好
  const legacyBag = readMessages();
  legacyBag.zh.dream = legacyBag.zh.dream.replace('角色（ta、', '角色（{user}、');
  legacyBag.zh.dreamTypes = legacyBag.zh.dreamTypes.map((word) => (word === '关于ta的' ? '关于{user}的' : word));
  writeFileSync(messagesFile, `${JSON.stringify(legacyBag, null, 2)}\n`, 'utf8');
  const legacyWorld = harness({ quietMinutes: 10, sleepWindow: '22:00-08:00', bedtimeGraceMinutes: 0 }, { dir: h.dir });
  await boot(legacyWorld);
  const legacyPage = await legacyWorld.world.webUi('zh').invoke('text', 'load', []);
  check('a legacy {user} in the dream text becomes ta', String(legacyPage.messages?.texts?.dream ?? '').includes('角色（ta、') && !String(legacyPage.messages?.texts?.dream ?? '').includes('{user}'));
  check('and the same in the dream types', (readMessages().zh.dreamTypes ?? []).includes('关于ta的'), (readMessages().zh.dreamTypes ?? []).join(','));

  const patched = await ui.invoke('text', 'text.save', [{ woken: '[{at}] [作息] 你被{by}吵醒了，今夜第 {count} 次，继续睡吧。' }]);
  check('a valid rewrite is taken', patched?.ok === true, JSON.stringify(patched));
  check('and it lands in messages.json', String(readMessages().zh.woken).includes('继续睡吧'), String(readMessages().zh.woken));

  const missing = await ui.invoke('text', 'text.save', [{ woken: '[{at}] 你被吵醒了。' }]);
  check('a line that drops {by} is refused', missing?.ok === false && String(missing.problems?.join(' ')).includes('{by}'), JSON.stringify(missing));
  check('and the good line stays in the file', String(readMessages().zh.woken).includes('继续睡吧'));

  const noTemplate = await ui.invoke('text', 'text.save', [{ dream: '[{at}] 做个{type}梦，写进 {diary}。' }]);
  check('the dream text must keep its template lines', noTemplate?.ok === false && String(noTemplate.problems?.join(' ')).includes('模板开始'), JSON.stringify(noTemplate));

  const emptyWilling = await ui.invoke('text', 'text.save', [{ willing: ['', '有人吗？', '还是没人。', '算了。'] }]);
  check('an empty willingness line is refused', emptyWilling?.ok === false, JSON.stringify(emptyWilling));

  const reset = await ui.invoke('text', 'text.reset', []);
  check('reset brings the factory wording back', reset?.ok === true && String(readMessages().zh.woken).includes('起床气'), JSON.stringify(reset));
  check('and the other language is untouched', String(readMessages().en.woken).includes('grumpy'));
}

console.log('opening: an old conversation does not shorten the greeting:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, contextStaleMinutes: 1 });
  writeChannels(h, [{ channel: 'qq-official', alias: 'QQ', senders: ['10001'] }]);
  await boot(h);
  h.events.push({
    cursor: 1, type: 'qq-official.message', ts: new Date(clock).toISOString(), source: 'qq', origin: 'external',
    text: '\u4f60\u5728\u5417', senderKey: '10001', meta: { conv: { kind: 'private', id: '10001' } },
  });
  advance(1);
  saidOn(h, 'qq-official', '\u5728\u7684\uff0c\u600e\u4e48\u4e86', clock);
  advance(120);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('the greeting stays a whole sentence for an old exchange', text.includes('\u6ca1\u6709\u4eba\u8ddf\u4f60\u8bf4\u8bdd'), text);
  check('and the old exchange is still quoted', text.includes('\u4f60\u5728\u5417'), text);
  await h.world.stop();
}

console.log('status: the day cap shows up in the plan:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 5, dailyCap: 1 });
  await boot(h);
  const before = statusOf(h);
  check('a fresh day is not capped', before.plan?.capped === false, JSON.stringify(before.plan));
  advance(10);
  h.world.tick();
  advance(10);
  h.world.tick();
  const used = statusOf(h);
  check('once the day is spent the plan says so', used.plan?.capped === true, JSON.stringify(used.plan));
  check('and no next wake-up is promised', used.plan?.nextNudgeAt === null, JSON.stringify(used.plan));
  await h.world.stop();
}

// ── 念头与记日志提醒 ───────────────────────────────────────────────────────
console.log('thoughts: defaults are off and change nothing:');
{
  const d = SETTINGS_DEFAULTS;
  check('thoughts default off', d.thoughtsEnabled === false);
  check('thought chance defaults to 0.5', d.thoughtChance === 0.5);
  check('thought window defaults empty (all day)', d.thoughtsWindow === '');
  check('deepseek off-peak defaults off', d.thoughtsOffPeak === false);
  check('holiday list defaults empty', d.thoughtsHolidays === '');
  check('the note-keeping reminder defaults off', d.recordHint === false);

  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10 });
  await boot(h);
  advance(11);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('with thoughts off the nudge carries no thought', !text.includes('B站'), text);
  check('and no note-keeping reminder either', !text.includes('记两句'), text);
  await h.world.stop();
}

console.log('thoughts: a picked line sits right before the closing line:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, thoughtsEnabled: true, thoughtChance: 1 });
  writeThoughts(h, ['或许可以去B站逛逛。', '或许可以画幅画。']);
  let n = 0;
  const seq = [0.1, 0.1, 0.1, 0.1, 0.1, 0.1];
  h.world.opts.random = () => seq[Math.min(n++, seq.length - 1)];
  const logged = [];
  h.host.log.info = (msg, data) => { if (String(msg).includes('念头')) logged.push({ msg, data }); };
  await boot(h);
  advance(11);
  h.world.tick();
  const first = String(h.pushes.at(-1).spec.render());
  const lines = first.split('\n');
  check('a picked thought is placed as its own line', lines.includes('或许可以去B站逛逛。'), first);
  check('right before the closing line', lines[lines.length - 2] === '或许可以去B站逛逛。', JSON.stringify(lines));
  check('with no label or time in front of it', !lines.some((line) => line.includes('念头') || line.includes('[作息] 或许')), first);
  check('the picked line is remembered in the state file', readState(h).lastThought === '或许可以去B站逛逛。', JSON.stringify(readState(h).lastThought));
  check('and the status file shows it', statusOf(h).thoughts?.last === '或许可以去B站逛逛。' && statusOf(h).thoughts?.outcome === 'picked', JSON.stringify(statusOf(h).thoughts));
  check('the log names the outcome but not the text', logged.length > 0 && logged.every((entry) => !JSON.stringify(entry).includes('B站')), JSON.stringify(logged));

  advance(11);
  h.world.tick();
  const second = String(h.pushes.at(-1).spec.render());
  check('the next roll does not repeat the last line', !second.includes('或许可以去B站逛逛。') && second.includes('或许可以画幅画。'), second);
  await h.world.stop();
}

console.log('thoughts: a missed roll is a quiet no-op:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, thoughtsEnabled: true, thoughtChance: 0.5 });
  writeThoughts(h, ['或许可以去B站逛逛。']);
  let n = 0;
  const seq = [0.9, 0.9, 0.9, 0.9];
  h.world.opts.random = () => seq[Math.min(n++, seq.length - 1)];
  await boot(h);
  advance(11);
  h.world.tick();
  const text = String(h.pushes.at(-1).spec.render());
  check('a missed roll leaves the thought out', !text.includes('B站'), text);
  check('the state records the miss', readState(h).lastThoughtOutcome === 'skipped' && readState(h).lastThought === null, JSON.stringify({ o: readState(h).lastThoughtOutcome, l: readState(h).lastThought }));
  check('the status records the miss', statusOf(h).thoughts?.outcome === 'skipped', JSON.stringify(statusOf(h).thoughts));
  await h.world.stop();

  const zero = harness({ quietMinutes: 10, thoughtsEnabled: true, thoughtChance: 0 });
  writeThoughts(zero, ['或许可以去B站逛逛。']);
  zero.world.opts.random = () => { throw new Error('chance 0 must not roll'); };
  await boot(zero);
  advance(11);
  zero.world.tick();
  check('a zero chance never rolls the dice', zero.pushes.length === 1 && !String(zero.pushes[0].spec.render()).includes('B站'));
  await zero.world.stop();
}

console.log('thoughts: the dice and the draw are fair (seeded simulation):');
{
  at('2026-11-02T09:00:00+08:00');
  const items = ['或许可以去B站逛逛。', '或许可以画幅画。', '或许可以读几页书。', '或许可以听听歌。', '或许可以早点睡。'];
  const h = harness({ quietMinutes: 10, thoughtsEnabled: true, thoughtChance: 0.5 });
  writeThoughts(h, items);
  // 固定的 mulberry32：每次跑都是同一串数，统计断言不会偶尔抖失败。
  let seed = 0x5eed1234;
  h.world.opts.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  await boot(h);
  h.world.readThoughts = () => ({ items, problems: [] });
  const N = 6000;
  let picked = 0;
  const counts = new Map(items.map((line) => [line, 0]));
  let repeats = 0;
  let prev = null;
  for (let i = 0; i < N; i += 1) {
    const result = h.world.pickThought(clock, true);
    if (result.outcome !== 'picked') continue;
    picked += 1;
    counts.set(result.text, (counts.get(result.text) ?? 0) + 1);
    if (result.text === prev) repeats += 1;
    prev = result.text;
  }
  check('dice: 6000 rolls at chance 0.5 land near half', Math.abs(picked / N - 0.5) < 0.05, String(picked / N));
  check('draw: every line gets a comparable share', [...counts.values()].every((n) => Math.abs(n / picked - 0.2) < 0.06), JSON.stringify([...counts.values()]));
  check('draw: never the same line twice in a row', repeats === 0, String(repeats));
  await h.world.stop();
}

console.log('thoughts: the window and the empty list gate the roll:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, thoughtsEnabled: true, thoughtChance: 1, thoughtsWindow: '12:00-14:00' });
  writeThoughts(h, ['或许可以去B站逛逛。']);
  h.world.opts.random = () => { throw new Error('out of window must not roll'); };
  await boot(h);
  advance(11);
  h.world.tick();
  check('outside the thought window no thought is attached', h.pushes.length === 1 && !String(h.pushes[0].spec.render()).includes('B站'));
  check('and the state records no roll', readState(h).lastThoughtOutcome === null, JSON.stringify(readState(h).lastThoughtOutcome));
  await h.world.stop();

  at('2026-11-02T23:00:00+08:00');
  const wrap = harness({ quietMinutes: 10, thoughtsEnabled: true, thoughtChance: 1, thoughtsWindow: '22:00-02:00' });
  writeThoughts(wrap, ['或许可以去B站逛逛。']);
  let k = 0;
  wrap.world.opts.random = () => [0.1, 0.1][Math.min(k++, 1)];
  await boot(wrap);
  advance(11);
  wrap.world.tick();
  check('a window wrapping past midnight works too', String(wrap.pushes.at(-1).spec.render()).includes('或许可以去B站逛逛。'));
  await wrap.world.stop();

  at('2026-11-02T09:00:00+08:00');
  const empty = harness({ quietMinutes: 10, thoughtsEnabled: true, thoughtChance: 1 });
  empty.world.opts.random = () => { throw new Error('an empty list must not roll'); };
  await boot(empty);
  advance(11);
  empty.world.tick();
  check('an empty list means no roll and no line', empty.pushes.length === 1 && !String(empty.pushes[0].spec.render()).includes('B站'));
  check('and the state stays untouched', readState(empty).lastThoughtOutcome === null);
  await empty.world.stop();
}

console.log('thoughts: deepseek off-peak rules and the holiday list:');
{
  const T = thoughtsMod;
  const utc = (when) => Date.parse(when);
  const noHol = new Set();
  check('monday 01:00 UTC is peak', T.isDeepSeekOffPeak(utc('2026-11-02T01:00:00Z'), noHol) === false);
  check('monday 03:59 UTC is still peak', T.isDeepSeekOffPeak(utc('2026-11-02T03:59:00Z'), noHol) === false);
  check('monday 04:00 UTC is off-peak', T.isDeepSeekOffPeak(utc('2026-11-02T04:00:00Z'), noHol) === true);
  check('monday 06:00 UTC is peak again', T.isDeepSeekOffPeak(utc('2026-11-02T06:00:00Z'), noHol) === false);
  check('monday 10:00 UTC is off-peak', T.isDeepSeekOffPeak(utc('2026-11-02T10:00:00Z'), noHol) === true);
  check('friday 02:00 UTC is peak', T.isDeepSeekOffPeak(utc('2026-11-06T02:00:00Z'), noHol) === false);
  check('saturday 02:00 UTC is off-peak', T.isDeepSeekOffPeak(utc('2026-11-07T02:00:00Z'), noHol) === true);
  check('sunday 02:00 UTC is off-peak', T.isDeepSeekOffPeak(utc('2026-11-08T02:00:00Z'), noHol) === true);
  check('a holiday date is off-peak all day', T.isDeepSeekOffPeak(utc('2026-11-02T02:00:00Z'), new Set(['2026-11-02'])) === true);
  const parsed = T.parseHolidays('2026-01-01, 2026-02-30, 2026-02-17，');
  check('valid holiday dates are kept', parsed.days.has('2026-01-01') && parsed.days.has('2026-02-17'), [...parsed.days].join(','));
  check('an impossible date is reported', parsed.invalid.includes('2026-02-30'), parsed.invalid.join(','));
}

console.log('thoughts: off-peak mode ignores the custom window:');
{
  at('2026-11-02T09:30:00+08:00');
  const peak = harness({ quietMinutes: 10, thoughtsEnabled: true, thoughtChance: 1, thoughtsWindow: '00:00-00:01', thoughtsOffPeak: true });
  writeThoughts(peak, ['或许可以去B站逛逛。']);
  peak.world.opts.random = () => { throw new Error('peak must not roll'); };
  await boot(peak);
  advance(11);
  peak.world.tick();
  check('peak hours block the thought even if the custom window would allow', peak.pushes.length === 1 && !String(peak.pushes[0].spec.render()).includes('B站'));
  await peak.world.stop();

  at('2026-11-02T12:30:00+08:00');
  const off = harness({ quietMinutes: 10, thoughtsEnabled: true, thoughtChance: 1, thoughtsWindow: '00:00-00:01', thoughtsOffPeak: true, thoughtsHolidays: '2026-11-02' });
  writeThoughts(off, ['或许可以去B站逛逛。']);
  let n = 0;
  off.world.opts.random = () => [0.1, 0.1][Math.min(n++, 1)];
  await boot(off);
  advance(11);
  off.world.tick();
  check('off-peak allows it and the holiday list is honoured', String(off.pushes.at(-1).spec.render()).includes('或许可以去B站逛逛。'));
  await off.world.stop();
}

console.log('thoughts: never ride on sleep hints or dry runs:');
{
  at('2026-11-02T21:50:00+08:00');
  const h = harness({ quietMinutes: 10, thoughtsEnabled: true, thoughtChance: 1, sleepWindow: '22:00-08:00', sleepJitterMinutes: 0, bedtimeGraceMinutes: 0 });
  writeThoughts(h, ['或许可以去B站逛逛。']);
  let n = 0;
  h.world.opts.random = () => [0.1, 0.1][Math.min(n++, 1)];
  await boot(h);
  advance(10);
  h.world.tick();
  const hintText = h.hints.length ? String(h.hints[0].spec.render()) : '';
  check('the bedtime hint carries no thought', h.hints.length === 1 && !hintText.includes('B站'), hintText);
  await h.world.stop();

  at('2026-11-02T09:00:00+08:00');
  const shadow = harness({ quietMinutes: 10, thoughtsEnabled: true, thoughtChance: 1, dryRun: true });
  writeThoughts(shadow, ['或许可以去B站逛逛。']);
  let k = 0;
  shadow.world.opts.random = () => [0.1, 0.1][Math.min(k++, 1)];
  const shadowLogs = [];
  shadow.host.log.info = (msg, data) => { if (String(msg).includes('影子')) shadowLogs.push(data); };
  await boot(shadow);
  advance(11);
  shadow.world.tick();
  check('a dry run shows the thought in its log', shadowLogs.length > 0 && String(shadowLogs[0]?.text ?? '').includes('或许可以去B站逛逛。'), JSON.stringify(shadowLogs[0]?.text));
  check('and does not remember it', readState(shadow).lastThought === null && readState(shadow).lastThoughtOutcome === null, JSON.stringify({ t: readState(shadow).lastThought, o: readState(shadow).lastThoughtOutcome }));
  await shadow.world.stop();
}

console.log('thoughts: the page sits between dreams and presence and saves its list:');
{
  const order = rhythmPanels('zh').map((page) => page.id).join(',');
  check('the page order puts thoughts between dreams and presence', order === 'state,nudge,sleep,dream,thoughts,away,channels,text', order);
  at('2026-11-02T09:00:00+08:00');
  const h = harness({});
  await boot(h);
  const ui = h.world.webUi('zh');
  const payload = await ui.invoke('thoughts', 'load', []);
  const page = (payload.panels ?? []).find((one) => one.id === 'thoughts');
  check('the page is called 念头', page?.title === '念头', page?.title);
  const keys = (page?.fields ?? []).map((field) => field.key).join(',');
  check('its fields are the switches and the clock controls', keys === 'thoughtsEnabled,thoughtChance,thoughtsWindow,thoughtsOffPeak,thoughtsHolidays', keys);
  const windowField = (page?.fields ?? []).find((field) => field.key === 'thoughtsWindow');
  const holidayField = (page?.fields ?? []).find((field) => field.key === 'thoughtsHolidays');
  check('the custom window greys out when off-peak is on', windowField?.disabledWhen === 'thoughtsOffPeak', JSON.stringify(windowField?.disabledWhen));
  check('the holiday list hangs off the off-peak switch', holidayField?.dependsOn === 'thoughtsOffPeak', JSON.stringify(holidayField?.dependsOn));
  check('a fresh install has an empty thought list', (payload.thoughts?.items ?? []).length === 0 && existsSync(join(h.dir, 'deployment', 'data', 'rhythm', 'thoughts.json')));

  const saved = await ui.invoke('thoughts', 'thoughts.save', [['或许可以去B站逛逛。', '  ', '或许可以画幅画。', '或许可以去B站逛逛。']]);
  check('the list is trimmed and de-duplicated', saved?.ok === true && readThoughtsFile(h).items.join('|') === '或许可以去B站逛逛。|或许可以画幅画。', JSON.stringify(readThoughtsFile(h).items));
  const reloaded = await ui.invoke('thoughts', 'load', []);
  check('the page hands the list back', (reloaded.thoughts?.items ?? []).length === 2);

  const tooLong = await ui.invoke('thoughts', 'thoughts.save', [['一'.repeat(81)]]);
  check('an over-long line is refused', tooLong?.ok === false && String(tooLong.problems?.join(' ')).includes('81'), JSON.stringify(tooLong));
  const tooMany = await ui.invoke('thoughts', 'thoughts.save', [Array.from({ length: 51 }, (_, i) => `念头${i}`)]);
  check('too many lines are refused', tooMany?.ok === false && String(tooMany.problems?.join(' ')).includes('50'), JSON.stringify(tooMany));
  check('a refused save leaves the file alone', readThoughtsFile(h).items.length === 2);

  const badHoliday = await ui.invoke('thoughts', 'save', [{ thoughtsHolidays: '2026-13-01' }]);
  check('a bad holiday date is refused', badHoliday?.ok === false && String(badHoliday.problems?.join(' ')).includes('thoughtsHolidays'), JSON.stringify(badHoliday));
  const holidays = await ui.invoke('thoughts', 'save', [{ thoughtsHolidays: '2026-01-01, 2026-02-17' }]);
  check('holiday dates are saved', holidays?.ok === true && settingsOf(h).thoughtsHolidays === '2026-01-01, 2026-02-17', JSON.stringify(settingsOf(h).thoughtsHolidays));
  await h.world.stop();
}

console.log('thoughts: over-long messages drop quotes first, then the thought:');
{
  const mt = modelText;
  const base = { at: '09:00', quietMinutes: 10, again: false, round: 1, unanswered: false };
  const longQuote = '甲'.repeat(400);
  const withThought = mt.nudgeText('zh', { ...base, exchange: { at: '09:00', channel: '对话窗口', text: longQuote }, thought: '或许可以去B站逛逛。' });
  check('a long quote is dropped before the thought', withThought.includes('或许可以去B站逛逛。') && !withThought.includes(longQuote) && withThought.length <= 440, String(withThought.length));
  const ordered = mt.nudgeText('zh', { ...base, exchange: { at: '09:00', channel: '对话窗口', text: '在吗' }, thought: '或许可以去B站逛逛。' });
  const oLines = ordered.split('\n');
  const quoteAt = oLines.findIndex((line) => line.includes('在吗'));
  const thoughtAt = oLines.indexOf('或许可以去B站逛逛。');
  check('quotes come before the thought, the thought before the closing', quoteAt >= 0 && thoughtAt > quoteAt && thoughtAt === oLines.length - 2, JSON.stringify(oLines));
  const squeezed = mt.nudgeText('zh', { ...base, unanswered: true, unansweredText: '乙'.repeat(380), thought: '或许可以去B站逛逛。' });
  check('when even the facts are too long the thought goes before them', !squeezed.includes('或许可以去B站逛逛。') && squeezed.length <= 440, String(squeezed.length));
  check('but the opening and closing always stay', squeezed.startsWith('[09:00] [作息] 安静了约 10 分钟') && squeezed.endsWith('不想就结束这一轮。'), squeezed);
  const en = mt.nudgeText('en', { ...base, recordHint: 'If anything is worth noting, jot it down while it is fresh.' });
  check('in English the reminder is separated by a space', en.split('\n')[0].endsWith('nobody is talking to you. If anything is worth noting, jot it down while it is fresh.'), en.split('\n')[0]);
  const enThought = mt.nudgeText('en', { ...base, thought: '或许可以去B站逛逛。' });
  check('the thought is kept verbatim in either language', enThought.split('\n').includes('或许可以去B站逛逛。'), enThought);
  const both = mt.nudgeText('zh', { ...base, recordHint: '眼前有要记的就顺手记两句。', exchange: { at: '09:00', channel: '对话窗口', text: '在吗' }, thought: '或许可以去B站逛逛。' });
  const bLines = both.split('\n');
  check('reminder first, then facts/quotes, then the thought, then the closing', bLines[0].includes('眼前有要记的就顺手记两句。') && bLines[bLines.length - 2] === '或许可以去B站逛逛。' && bLines.some((line) => line.includes('在吗')), JSON.stringify(bLines));
  const quiet = mt.nudgeText('zh', { ...base, quietOnly: true, recordHint: '眼前有要记的就顺手记两句。' });
  check('the short opening gets the reminder too', quiet.split('\n')[0] === '[09:00] [作息] 安静了约 10 分钟。眼前有要记的就顺手记两句。', quiet.split('\n')[0]);
}

console.log('record reminder: the bedtime hint points at the log, and the nudge gets it only when asked:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10 });
  await boot(h);
  const zhDefaults = (await h.world.webUi('zh').invoke('text', 'load', [])).messages;
  check('the bedtime default mentions noting the day', String(zhDefaults?.texts?.bedtime ?? '').includes('值得记的事'), String(zhDefaults?.texts?.bedtime));
  check('the record default is offered for editing', String(zhDefaults?.defaults?.record ?? '').includes('记两句'), String(zhDefaults?.defaults?.record));
  advance(11);
  h.world.tick();
  check('with the switch off the nudge has no reminder', !String(h.pushes.at(-1).spec.render()).split('\n')[0].includes('记两句'), String(h.pushes.at(-1).spec.render()));
  await h.world.stop();

  const on = harness({ quietMinutes: 10, recordHint: true });
  await boot(on);
  advance(11);
  on.world.tick();
  const text = String(on.pushes.at(-1).spec.render());
  const firstLine = text.split('\n')[0];
  check('the reminder rides on the first line when the switch is on', firstLine.includes('没有人跟你说话') && firstLine.includes('眼前有要记的就顺手记两句'), firstLine);
  check('and the rest of the message keeps its shape', text.includes('想说话就用你平时的方式'), text);
  await on.world.stop();

  at('2026-11-02T21:50:00+08:00');
  const sleep = harness({ quietMinutes: 10, sleepWindow: '22:00-08:00', sleepJitterMinutes: 0, bedtimeGraceMinutes: 0, recordHint: true });
  await boot(sleep);
  advance(10);
  sleep.world.tick();
  const hint = sleep.hints.length ? String(sleep.hints[0].spec.render()) : '';
  check('no reminder is glued onto the sleep hints', sleep.hints.length === 1 && !hint.includes('眼前有要记的'), hint);
  await sleep.world.stop();
}

console.log('record reminder: the wording page edits it and reset brings it back:');
{
  const h = harness({ quietMinutes: 10, recordHint: true });
  await boot(h);
  const ui = h.world.webUi('zh');
  const fileOf = () => JSON.parse(readFileSync(join(h.dir, 'deployment', 'data', 'rhythm', 'messages.json'), 'utf8'));
  const saved = await ui.invoke('text', 'text.save', [{ record: '眼前有要记的就顺手记下来。' }]);
  check('a rewrite of the reminder lands in messages.json', saved?.ok === true && fileOf().zh.record === '眼前有要记的就顺手记下来。', JSON.stringify(fileOf().zh.record));
  check('and does not touch the other hints', fileOf().zh.bedtime.includes('值得记的事'), fileOf().zh.bedtime);
  const empty = await ui.invoke('text', 'text.save', [{ record: '   ' }]);
  check('an empty reminder is refused', empty?.ok === false && String(empty.problems?.join(' ')).includes('record'), JSON.stringify(empty));
  const page = await ui.invoke('text', 'load', []);
  check('the wording page hands over the reminder text', page.messages?.texts?.record === '眼前有要记的就顺手记下来。', JSON.stringify(page.messages?.texts?.record));
  const reset = await ui.invoke('text', 'text.reset', []);
  check('reset restores both the new bedtime text and the reminder', reset?.ok === true && fileOf().zh.bedtime.includes('值得记的事') && fileOf().zh.record === '眼前有要记的就顺手记两句。', JSON.stringify({ b: fileOf().zh.bedtime, r: fileOf().zh.record }));
  await h.world.stop();
}

console.log('record reminder: an untouched old messages.json is upgraded, an edited one is kept:');
{
  const oldBed = '[{at}] [作息] 你的眼皮越来越重，该准备睡觉了。\n想说话就用你平时的方式道个晚安，想做事就用工具，不想就结束这一轮。';
  const dir = join(SCRATCH_ROOT, 'legacy-messages');
  mkdirSync(join(dir, 'deployment', 'data', 'rhythm'), { recursive: true });
  writeFileSync(join(dir, 'deployment', 'data', 'rhythm', 'messages.json'), JSON.stringify({ version: 1, zh: { bedtime: oldBed }, en: {} }, null, 2), 'utf8');
  const h = harness({}, { dir });
  await boot(h);
  const file = JSON.parse(readFileSync(join(dir, 'deployment', 'data', 'rhythm', 'messages.json'), 'utf8'));
  check('an untouched legacy bedtime line is upgraded', String(file.zh.bedtime).includes('值得记的事'), String(file.zh.bedtime));
  check('and the new reminder key gets its default filled in', String(file.zh.record).includes('记两句'), JSON.stringify(file.zh.record));
  await h.world.stop();

  const dir2 = join(SCRATCH_ROOT, 'custom-bedtime');
  mkdirSync(join(dir2, 'deployment', 'data', 'rhythm'), { recursive: true });
  writeFileSync(join(dir2, 'deployment', 'data', 'rhythm', 'messages.json'), JSON.stringify({ version: 1, zh: { bedtime: oldBed + '（我改过）' }, en: {} }, null, 2), 'utf8');
  const h2 = harness({}, { dir: dir2 });
  await boot(h2);
  const file2 = JSON.parse(readFileSync(join(dir2, 'deployment', 'data', 'rhythm', 'messages.json'), 'utf8'));
  check('a line the reader edited is left alone', String(file2.zh.bedtime).includes('我改过'), String(file2.zh.bedtime));
  await h2.world.stop();
}

console.log('receipt checks: off by default means a failed send still counts:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10 });
  await boot(h);
  let receiptCalls = 0;
  const original = h.world.receiptStatusFor.bind(h.world);
  h.world.receiptStatusFor = (...args) => { receiptCalls += 1; return original(...args); };
  h.world.attempt = { at: clock, spoke: true, replied: false, calls: ['call_fail'] };
  h.world.settleAttempt();
  check('a failed send still counts when receipt checking is off', h.world.state.unanswered === 1, String(h.world.state.unanswered));
  check('and the session file is never consulted', receiptCalls === 0, String(receiptCalls));
  await h.world.stop();
}


console.log('audit regressions: receipt checks see every speaking call in a turn:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, verifySpeakReceipts: true });
  await boot(h);
  advance(10);
  h.world.tick();
  check('the nudge is queued', h.pushes.length === 1, String(h.pushes.length));
  const tap = h.world.outputTap().onEvent;
  advance(1);
  tap({ type: 'response.output_item.added', item: { type: 'function_call', name: 'clawbridge_send', call_id: 'call_fail', id: 'fc_fail' } });
  tap({ type: 'response.output_item.added', item: { type: 'function_call', name: 'pet_say', call_id: 'call_ok', id: 'fc_ok' } });
  check('every speaking call id is recorded', h.world.attempt?.calls.length === 2, JSON.stringify(h.world.attempt?.calls));
  const session = join(h.dir, 'deployment', 'data', 'session-main.jsonl');
  writeFileSync(session, [
    JSON.stringify({ item: { type: 'function_call_output', call_id: 'call_fail', output: 'Error: failed to send' } }),
    JSON.stringify({ item: { type: 'function_call_output', call_id: 'call_ok', output: 'ok' } }),
  ].join('\n'), 'utf8');
  h.world.onTurnEnded();
  check('failed-then-succeeded counts as an unanswered outreach', h.world.state.unanswered === 1, String(h.world.state.unanswered));
  await h.world.stop();
}

console.log('audit regressions: daily cap closes the countdown in status and diagnostics:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, dailyCap: 1, debug: true });
  await boot(h);
  advance(10);
  h.world.tick();
  const status = statusOf(h);
  check('status stops promising a next nudge once the cap is reached', status.plan.capped === true && status.plan.nextNudgeAt === null && status.willingness.nextNudgeInMinutes === null, JSON.stringify({ p: status.plan, w: status.willingness }));
  const diag = JSON.parse(readFileSync(join(h.dir, 'deployment', 'data', 'rhythm', 'diagnostics.json'), 'utf8'));
  check('diagnostics does not report a countdown after the cap', diag.status.wakingInMinutes === null, String(diag.status.wakingInMinutes));
  await h.world.stop();
}

console.log('audit regressions: restarting inside a rest window clears the old sleep session:');
{
  at('2026-11-02T21:50:00+08:00');
  const cfg = { sleepWindow: '22:00-08:00', restWindows: '07:30-09:00', dreamEnabled: false };
  const h = harness(cfg);
  await boot(h);
  advance(10);
  h.world.tick();
  advance(25);
  h.world.tick();
  check('asleep before stop', typeof h.world.state.sleep.asleepAt === 'string' && h.world.state.sleep.asleepAt.length > 0, JSON.stringify(h.world.state.sleep.asleepAt));
  await h.world.stop();
  at('2026-11-03T08:30:00+08:00');
  const h2 = harness(cfg, { dir: h.dir });
  await boot(h2);
  const status = statusOf(h2);
  check('old sleep session is closed on a rest-window restart', status.sleep.asleepAt === null && status.sleep.phase === null, JSON.stringify(status.sleep));
  check('dream.today says not-slept again', status.dream.today === 'not-slept', String(status.dream.today));
  await h2.world.stop();
}

console.log('audit regressions: machines without presence detection wake normally without an error:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ quietMinutes: 10, awayDetection: true });
  h.world.opts.presenceSupported = () => false;
  const warns = [];
  const originalWarn = h.host.log.warn;
  h.host.log.warn = (...args) => { warns.push(args); };
  await boot(h);
  advance(10);
  h.world.tick();
  await h.world.nudgePromise;
  check('one nudge is queued', h.pushes.length === 1, String(h.pushes.length));
  check('no probe error is logged', !warns.some((entry) => String(entry?.[0] ?? '').includes('探测流程出错')), JSON.stringify(warns));
  h.host.log.warn = originalWarn;
  await h.world.stop();
}

console.log('audit regressions: a send-failed event is not a person coming back:');
{
  at('2026-11-02T21:50:00+08:00');
  const h = harness({ sleepWindow: '22:00-08:00', sleepHint: true, wakeHint: true, dreamEnabled: false });
  await boot(h);
  advance(10);
  h.world.tick();
  advance(25);
  h.world.tick();
  check('asleep with a cleared wake counter', h.world.state.sleep.wokeCount === 0, String(h.world.state.sleep.wokeCount));
  advance(10);
  addEvent(h, 'clawbridge.send-failed', { meta: { tool: 'clawbridge_send' } });
  h.world.tick();
  check('send-failed does not count as being woken up', h.world.state.sleep.wokeCount === 0, String(h.world.state.sleep.wokeCount));
  check('and does not emit a woken hint', !h.hints.some((x) => x.spec.meta.kind === 'woken'), JSON.stringify(h.hints.map((x) => x.spec.meta.kind)));
  await h.world.stop();
}

console.log('audit regressions: leaving a rest window does not halve willingness:');
{
  at('2026-11-02T12:00:00+08:00');
  const h = harness({ restWindows: '12:30-14:00', sleepWindow: '' });
  await boot(h);
  h.world.state.unanswered = 6;
  advance(30);
  h.world.tick();
  advance(120);
  h.world.tick();
  check('unanswered stays 6 after rest ends', h.world.state.unanswered === 6, String(h.world.state.unanswered));
  await h.world.stop();
}

console.log('audit regressions: stop before start and discarded nudges roll back cleanly:');
{
  at('2026-11-02T09:00:00+08:00');
  const dir = join(SCRATCH_ROOT, 'stop-before-start');
  mkdirSync(join(dir, 'deployment', 'data', 'rhythm'), { recursive: true });
  const file = stateFilePath(join(dir, 'deployment', 'data'));
  writeFileSync(file, JSON.stringify({ version: 1, dayKey: '2026-11-02', nudgesToday: 3, rounds: 0, unanswered: 0, sleep: {} }), 'utf8');
  const before = readFileSync(file, 'utf8');
  const h = harness({}, { dir });
  await h.world.stop();
  check('stop before start leaves state.json untouched', readFileSync(file, 'utf8') === before, readFileSync(file, 'utf8').slice(0, 80));

  const h2 = harness({ quietMinutes: 10, maxRounds: 1 });
  await boot(h2);
  advance(10);
  h2.world.tick();
  check('a nudge was queued', h2.pushes.length === 1 && h2.world.rounds === 1, JSON.stringify({ p: h2.pushes.length, r: h2.world.rounds }));
  h2.world.onEventsSettled([{ type: 'rhythm.nudge' }], 'discarded');
  check('discarding rolls rounds, count and last nudge time back', h2.world.rounds === 0 && h2.world.state.nudgesToday === 0 && h2.world.lastNudgeAt === 0, JSON.stringify({ r: h2.world.rounds, n: h2.world.state.nudgesToday, at: h2.world.lastNudgeAt }));
  await h2.world.stop();
}

console.log('audit regressions: settings save failure, deleted file, and bad windows are handled:');
{
  at('2026-11-02T09:00:00+08:00');
  const bad = harness();
  await boot(bad);
  const ui = bad.world.webUi('zh');
  const dir = join(bad.dir, 'deployment', 'data', 'rhythm', 'settings.json');
  rmSync(dir, { force: true });
  mkdirSync(dir, { recursive: true });
  const failed = await ui.invoke('dream', 'save', [{ dreamAfterMinutes: 60 }]);
  check('a failed write is reported, not swallowed', failed?.ok === false && (failed.problems ?? []).length > 0, JSON.stringify(failed));
  await bad.world.stop();
  rmSync(dir, { recursive: true, force: true });

  const h = harness();
  await boot(h);
  const settingsFile = join(h.dir, 'deployment', 'data', 'rhythm', 'settings.json');
  rmSync(settingsFile, { force: true });
  advance(5);
  h.world.tick();
  check('deleting settings.json regenerates defaults', existsSync(settingsFile), String(existsSync(settingsFile)));

  const ui2 = h.world.webUi('zh');
  const win = await ui2.invoke('sleep', 'save', [{ sleepWindow: '22:00~08:00' }]);
  check('a malformed sleep window is refused', win?.ok === false && JSON.stringify(win.problems).includes('sleepWindow'), JSON.stringify(win));
  const tw = await ui2.invoke('thoughts', 'save', [{ thoughtsWindow: 'nope' }]);
  check('a malformed thoughts window is refused', tw?.ok === false && JSON.stringify(tw.problems).includes('thoughtsWindow'), JSON.stringify(tw));
  const okSave = await ui2.invoke('dream', 'save', [{ dreamAfterMinutes: 60 }]);
  check('a normal save still works', okSave?.ok === true, JSON.stringify(okSave));
  await h.world.stop();
}

console.log('audit regressions: multiple dreams per night and no 24-hour wrap:');
{
  at('2026-11-02T21:50:00+08:00');
  const h = harness({ sleepWindow: '22:00-08:00', sleepJitterMinutes: 0, dreamEnabled: true, dreamChance: 1, dreamAfterMinutes: 60, dreamMaxPerNight: 3 });
  h.world.opts.random = () => 0.1;
  await boot(h);
  advance(10);
  h.world.tick();
  advance(25);
  h.world.tick();
  let guard = 0;
  while (h.world.state.sleep.dreamPlan && guard < 6) {
    guard += 1;
    clock = h.world.state.sleep.dreamPlan.at;
    h.world.tick();
  }
  check('three dreams are recorded when the cap is 3', h.world.state.sleep.dreams.length === 3, JSON.stringify(h.world.state.sleep.dreams.length));
  check('and the plan is cleared after the last one', h.world.state.sleep.dreamPlan === null, JSON.stringify(h.world.state.sleep.dreamPlan));
  const dreamHints = h.hints.filter((x) => x.spec.meta.kind === 'dream');
  check('three dream hints were sent', dreamHints.length === 3, String(dreamHints.length));
  await h.world.stop();

  at('2026-11-03T02:50:00+08:00');
  const late = harness({ sleepWindow: '22:00-08:00', sleepJitterMinutes: 0, dreamEnabled: true, dreamChance: 1, dreamAfterMinutes: 60, dreamMaxPerNight: 1 });
  let n = 0;
  const seq = [0.1, 0.0, 0];
  late.world.opts.random = () => seq[Math.min(n++, seq.length - 1)];
  await boot(late);
  advance(10);
  late.world.tick();
  const plan = late.world.state.sleep.dreamPlan;
  check('a late fall-asleep does not schedule a dream tomorrow', plan !== null && plan.at > clock && plan.at <= clock + 5 * 60 * MINUTE, JSON.stringify(plan));
  await late.world.stop();
}

console.log('audit regressions: an empty dream diary does not ask for an empty path:');
{
  at('2026-11-02T21:50:00+08:00');
  const h = harness({ sleepWindow: '22:00-08:00', sleepJitterMinutes: 0, dreamEnabled: true, dreamChance: 1, dreamAfterMinutes: 60, dreamDiary: '' });
  h.world.opts.random = () => 0.1;
  await boot(h);
  advance(10);
  h.world.tick();
  advance(25);
  h.world.tick();
  const plan = h.world.state.sleep.dreamPlan;
  check('a dream was planned', plan !== null, JSON.stringify(plan));
  if (plan) { clock = plan.at; h.world.tick(); }
  const dream = h.hints.find((x) => x.spec.meta.kind === 'dream');
  const text = dream ? dream.spec.render() : '';
  check('the dream prompt has no empty diary path', text !== '' && !text.includes('追加写入') && !text.includes('dreams.md') && !text.includes('{diary}'), text);
  await h.world.stop();
}

console.log('audit regressions: diagnostics leaves out thought and dream content:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness({ debug: true });
  await boot(h);
  h.world.state.lastThought = '秘密念头';
  h.world.state.sleep.nightKey = '2026-11-02';
  h.world.state.sleep.dreams = [{ at: clock, type: '秘密类型', text: '秘密梦' }];
  h.world.state.lastDream = { at: clock, type: '秘密类型' };
  h.world.persist();
  const raw = readFileSync(join(h.dir, 'deployment', 'data', 'rhythm', 'diagnostics.json'), 'utf8');
  check('thought text is not in diagnostics', !raw.includes('秘密念头'), raw.slice(0, 120));
  check('dream type text is not in diagnostics', !raw.includes('秘密类型') && !raw.includes('秘密梦'), raw.slice(0, 120));
  check('the settings path is relative', !raw.includes(h.dir) && JSON.parse(raw).settings?.file === 'rhythm/settings.json', String(JSON.parse(raw).settings?.file));
  await h.world.stop();
}

console.log('audit regressions: text.save rejects malformed willingness lines:');
{
  at('2026-11-02T09:00:00+08:00');
  const h = harness();
  await boot(h);
  const ui = h.world.webUi('zh');
  const nonString = await ui.invoke('text', 'text.save', [{ willing: [123] }]);
  check('non-string willing lines are refused', nonString?.ok === false, JSON.stringify(nonString));
  const empty = await ui.invoke('text', 'text.save', [{ willing: [] }]);
  check('an empty willing list is refused', empty?.ok === false, JSON.stringify(empty));
  const good = await ui.invoke('text', 'text.save', [{ willing: ['一', '二', '三', '四'] }]);
  check('four valid lines are accepted', good?.ok === true, JSON.stringify(good));
  await h.world.stop();
}

console.log('audit regressions: missing dayKey resets today\'s count:');
{
  at('2026-11-02T09:00:00+08:00');
  const dir = join(SCRATCH_ROOT, 'missing-daykey');
  mkdirSync(join(dir, 'deployment', 'data', 'rhythm'), { recursive: true });
  writeFileSync(stateFilePath(join(dir, 'deployment', 'data')), JSON.stringify({ version: 1, nudgesToday: 8 }), 'utf8');
  const h = harness({}, { dir });
  await boot(h);
  check('nudgesToday is cleared when dayKey was missing', h.world.state.nudgesToday === 0, String(h.world.state.nudgesToday));
  await h.world.stop();
}


Date.now = realNow;
console.log(failures.length === 0 ? `PASS (${checks} checks)` : `FAILED (${failures.length}/${checks})`);
process.exitCode = failures.length === 0 ? 0 : 1;
