/**
 * 控制台「作息」页的浏览器侧产物（独立 ES 模块，不能 import 服务端代码）。
 *
 * 宿主只发这一个文件（web/server.ts 按 basename 逐文件发，不挂目录、不打包），
 * 所以按功能分块就够了，不用再拆模块：
 *
 *   文案表     ZH / EN —— 按页面分组，同一页的句子写在一起
 *   小工具     hintLine / panelMount / clock
 *   表单骨架   mountForm —— 唤醒 / 睡觉 / 做梦 / 念头 / 场景感知，外加「要不要引用」
 *   状态页     mountState + nowText / willingText / presenceText / dreamText
 *   对话线索页 mountChannels —— 上面「要不要引用」，下面三格渠道表
 *   文案页     mountText —— 只说文件在哪儿、怎么改
 *   导出       panels: 每页一个 mount
 *
 * 每个设置项长什么样由服务端在 `load` 里算好（`panels[].fields`），这里只按 `kind` 画控件、
 * 把值原样交回去；读写、校验、判定都在 src/settings.ts、src/channels.ts、src/world.ts。
 */

const ZH = {
  loading: '读取中…',
  failed: '读不出来',
  retry: '重试',
  save: '保存',
  saving: '保存中…',
  saved: '已保存，立即生效。',
  dirty: '改过还没保存。',
  reset: '恢复默认值',
  zeroOff: '已关闭',
  zeroUnlimited: '不限',
  zeroFlat: '不浮动',
  resetOnly: '这一页恢复默认值',
  resetAsk: '把这一页的设置恢复成出厂值？改过的值会丢掉。',
  numberRequired: '请填一个数字',
  cancel: '取消',
  ok: '好',
  addRow: '添加一行',
  remove: '删除',
  copy: '复制',
  hintMore: '说明',
  problems: '有几项没能保存：',
  readFailed: '读取失败：',
  // 状态页
  stateTitle: '状态',
  stateNow: '当前状态',
  stateNowNormal: '正常',
  stateNowRest: '休息中（休息时段）',
  stateNowBedtime: '准备睡觉（入睡宽限期）',
  stateNowAsleep: '睡觉中',
  stateNowWoke: (times) => `睡觉中 [被吵醒 ${times} 次]`,
  stateToday: '当日唤醒',
  stateNext: '下轮唤醒时间',
  stateNextNone: '—',
  stateWilling: '搭话意愿',
  stateWillingText: (n, factor) => (n > 0 ? `上次主动搭话没有人回应，当前唤醒间隔为基准值的 ${factor} 倍` : '上次主动搭话有被回应，当前唤醒间隔为基准值'),
  stateWillingCap: (hours) => `上次主动搭话没有人回应，当前唤醒间隔已到上限（${hours} 小时）`,
  statePresence: '场景感知',
  statePresenceOff: '关闭',
  statePresenceOn: '开启',
  statePresenceIdle: '开启（探测键鼠空闲）',
  statePresenceNever: '还没探测过',
  presenceUnsupported: '本机不支持（仅 Windows）',
  awayUnsupported: '这台机器不是 Windows：这一页的设置不会生效。',
  statePresenceLocked: '锁屏',
  statePresenceInUse: '在用电脑',
  statePresenceUnknown: '探测失败',
  statePresenceIdleFor: (minutes) => `${minutes} 分钟没人动`,
  statePresenceStamp: (at, text) => `[${at} ${text}]`,
  stateDream: '当日梦境',
  stateDreamOff: '已关闭',
  stateDreamNotSlept: '尚未入睡',
  stateDreamNone: '无',
  stateDreamType: (type) => `${type}梦`,
  stateDreamLast: (type) => `[上次梦境：${type}梦]`,
  stateShadowOn: '影子模式：只算不发',
  stateShadowOff: '正常投递',
  stateRefresh: '刷新',
  stateNudge: '手动唤醒',
  stateNudgeAsk: '现在就唤醒一次？这会用掉今天的一次额度。',
  stateNudgeDone: '已投递，等桌宠自己决定说不说话。',
  stateNudgeShadow: '影子模式：只写进日志，没有投递。',
  stateChannels: '可信渠道',
  stateChannelsChatWindow: '桌宠对话窗口',
  stateChannelsNone: '不在渠道表里',
  stateSleepWindow: '睡眠时段',
  // 渠道页
  quoteSection: '对话线索',
  quoteSectionDesc: '唤醒时要不要提最近聊过的事，以及什么时候把原话引进来。',
  channelsTrust: '可信渠道',
  channelsTrustBody: [
    '默认仅「桌宠对话窗口（气泡）」里的对话可被引用。想放行别的渠道，在下面的表里加一行。',
    '填了渠道名、没填可信账号 ID：「最后一次对话在XX（渠道名）」，再加上它自己说过的那句。',
    '填了渠道名、也填了可信账号 ID：「最后一次对话（XX渠道）」里，ta 说的那句和它自己回的那句一起引。',
  ],
  channelsHead: ['渠道别名', '完整渠道名', '可信发信人'],
  channelsAlias: '怎么称呼它，例如 微信',
  channelsName: '插件事件前缀，例如 clawbridge',
  channelsSenders: '账号 id，逗号分隔；留空则只提示渠道名',
  channelsRecent: '最近说话的人：',
  channelsRecentNone: '还没见人说过话——让它先收到一条，这里就会显示对方的 id',
  channelsFill: '填进可信发信人',
  channelsEmpty: '还没有配过渠道。下面是一行空白格子，照着灰字填就行。',
  channelsSave: '保存渠道表',
  channelsBad: '渠道表没保存：',
  channelsPath: '渠道表存在',
  // 念头页
  thoughtsListTitle: '念头清单',
  thoughtsListDesc: '在这里维护送给桌宠的小念头，触发念头时将在其中随机抽取。建议按示例写「轻」文案，避免写成「死命令」。一行一条，最多 50 条、每条 80 字；留空 = 不抽。',
  thoughtsPlaceholder: '或许可以去B站逛逛。\n或许可以画幅画。',
  thoughtsSave: '保存念头清单',
  thoughtsSaved: '存好了，下一次搭话唤醒就能抽到。',
  thoughtsSaveFailed: '没存，先改这几处：',
  // 文案页
  textTitle: '作息提示',
  textIntro: [
    '这里是作息给到桌宠的提示文，可参照默认内容修改。尽量避免写成「死命令」，给桌宠足够的选择空间。',
  ],
  textBody: [
    '提示文保存后实时生效。',
    '更多内容请查看配置文件，文件位置：',
  ],
  textKinds: '一共这几段',
  textReload: '把缺的键补回来',
  textReloadDone: '补齐了；现有内容没动。',
  textPath: '文件位置',
  textPlaceholders: '能用的占位符：',
  textLimit: (n) => `每条最多 ${n} 字。`,
  textFieldBedtime: '该准备睡觉了',
  textFieldSleep: '睡着了',
  textFieldWake: '该醒了',
  textFieldWoken: '被吵醒',
  textFieldDream: '做梦',
  textFieldRecord: '记日志提醒（搭话时）',
  textWillingLabel: '搭话意愿的四句（按没人回复的次数依次用；不要占位符）',
  textWillingPrefix: '第 ',
  textSave: '保存文案',
  textSaved: '存好了，下一次发提示词就用新的。',
  textSaveFailed: '没存，先改这几处：',
  textReset: '恢复默认文案',
  textResetAsk: '把提示词、记日志提醒和四句意愿换回出厂那份？你改过的会丢。',
  textResetDone: '已恢复出厂文案。',
  textEmpty: '这一条不能是空的。',
  // 高级页
};

const EN = {
  loading: 'Loading…',
  failed: 'Could not load',
  retry: 'Retry',
  save: 'Save',
  saving: 'Saving…',
  saved: 'Saved, effective immediately.',
  dirty: 'Unsaved changes.',
  reset: 'Reset to factory',
  zeroOff: 'off',
  zeroUnlimited: 'no cap',
  zeroFlat: 'fixed',
  resetOnly: 'Reset this page',
  resetAsk: 'Reset the settings on this page to the factory values? Your changes will be lost.',
  numberRequired: 'Please enter a number',
  cancel: 'Cancel',
  ok: 'OK',
  addRow: 'Add a row',
  remove: 'Remove',
  copy: 'Copy',
  hintMore: 'Details',
  problems: 'Some values were not saved:',
  readFailed: 'Could not load: ',
  stateTitle: 'State',
  stateNow: 'Current state',
  stateNowNormal: 'Normal',
  stateNowRest: 'Resting (rest window)',
  stateNowBedtime: 'Getting ready for bed (grace period)',
  stateNowAsleep: 'Asleep',
  stateNowWoke: (times) => `Asleep [woken ${times}x]`,
  stateToday: 'Wake-ups today',
  stateNext: 'Next wake-up time',
  stateNextNone: '—',
  stateWilling: 'Willingness',
  stateWillingText: (n, factor) => (n > 0 ? `${n} unanswered; the interval is now ${factor}x its base value` : 'The last reach-out was answered; the interval is at its base value'),
  stateWillingCap: (hours) => 'The last reach-out was not answered; the interval is at its cap (' + String(hours) + 'h)',
  statePresence: 'Scene sensing',
  statePresenceOff: 'Off',
  statePresenceOn: 'On',
  statePresenceIdle: 'On (probes keyboard and mouse idle time)',
  statePresenceNever: 'not probed yet',
  presenceUnsupported: 'not available here (Windows only)',
  awayUnsupported: 'This machine is not Windows: nothing on this page takes effect.',
  statePresenceLocked: 'locked',
  statePresenceInUse: 'in use',
  statePresenceUnknown: 'probe failed',
  statePresenceIdleFor: (minutes) => `no input for ${minutes} min`,
  statePresenceStamp: (at, text) => `[${at} ${text}]`,
  stateDream: 'Dreams today',
  stateDreamOff: 'Off',
  stateDreamNotSlept: 'Not asleep yet',
  stateDreamNone: 'None',
  stateDreamType: (type) => `${type} dream`,
  stateDreamLast: (type) => `[last dream: ${type}]`,
  stateShadowOn: 'Shadow mode: computed, not delivered',
  stateShadowOff: 'Delivering normally',
  stateRefresh: 'Refresh',
  stateNudge: 'Nudge now',
  stateNudgeAsk: 'Wake the pet now? This uses one of today\'s nudges.',
  stateNudgeDone: 'Delivered; the pet decides whether to say anything.',
  stateNudgeShadow: 'Shadow mode: logged only, nothing delivered.',
  stateChannels: 'Trusted channels',
  stateChannelsChatWindow: 'desktop chat window',
  stateChannelsNone: 'nothing else registered',
  stateSleepWindow: 'Sleep window',
  quoteSection: 'Talk threads',
  quoteSectionDesc: 'Whether a wake-up mentions what was talked about lately, and when the exact words come in.',
  channelsTrust: 'Trusted channels',
  channelsTrustBody: [
    'Only the chat window (the bubble) is quoted by default. To allow another channel, add a row below.',
    'Channel only, no account id: "last exchange in X", plus the line it said itself.',
    'Channel plus account id: the line the person said in X, and the reply it gave, quoted together.',
  ],
  channelsHead: ['Label', 'Channel', 'Trusted senders'],
  channelsAlias: 'What to call it, e.g. WeChat',
  channelsName: 'Plugin event prefix, e.g. clawbridge',
  channelsSenders: 'Account ids, comma separated; empty = channel name only',
  channelsRecent: 'Last heard from: ',
  channelsRecentNone: 'Nobody has spoken here yet — after the first message the id shows up here',
  channelsFill: 'Use this id',
  channelsEmpty: 'No channel configured yet. Below is one blank row \u2014 fill it following the grey hints.',
  channelsSave: 'Save the channel table',
  channelsBad: 'The channel table was not saved: ',
  channelsPath: 'The table lives in',
  thoughtsListTitle: 'Thought list',
  thoughtsListDesc: 'Keep the little thoughts you want to hand to the pet here; one is drawn at random whenever a thought triggers. Keep them light like the examples, not orders. One per line, up to 50 entries of 80 characters; empty means none.',
  thoughtsPlaceholder: 'Perhaps drop by that site for a bit.\nPerhaps draw something.',
  thoughtsSave: 'Save the thought list',
  thoughtsSaved: 'Saved; the next chat wake-up can draw from it.',
  thoughtsSaveFailed: 'Not saved; fix these first:',
  textTitle: 'Rhythm wording',
  textIntro: [
    'The wording rhythm gives the pet. Edit it freely, but leave it room to choose instead of writing orders.',
  ],
  textBody: [
    'Saved wording takes effect at once.',
    'More lives in the config file, here:',
  ],
  textKinds: 'The sections',
  textReload: 'Add the missing keys back',
  textReloadDone: 'Done; existing content untouched.',
  textPath: 'File',
  textPlaceholders: 'Placeholders you can use: ',
  textLimit: (n) => `Up to ${n} characters each.`,
  textFieldBedtime: 'Getting ready for bed',
  textFieldSleep: 'Asleep',
  textFieldWake: 'Waking up',
  textFieldWoken: 'Woken up',
  textFieldDream: 'Dream',
  textFieldRecord: 'Note-keeping reminder on wake-ups',
  textWillingLabel: 'The four willingness lines (used in order by how many times nobody replied; no placeholders here)',
  textWillingPrefix: 'Line ',
  textSave: 'Save wording',
  textSaved: 'Saved; the next hint uses it.',
  textSaveFailed: 'Not saved; fix these first:',
  textReset: 'Reset the wording',
  textResetAsk: 'Put the hints, the note-keeping reminder and the four willingness lines back to factory? Your edits will be lost.',
  textResetDone: 'Wording reset to factory.',
  textEmpty: 'This one cannot be empty.',
};

/** 小工具：一段灰字说明。 */
function hintLine(ui, text) {
  const node = ui.h('div', 'rhythm-hint');
  node.style.opacity = '.72';
  node.style.marginTop = '2px';
  node.textContent = text;
  return node;
}

/** 共用：给面板根节点挂上类名，样式表才能只影响我们这一页。 */
function panelMount(run) {
  return (ctx) => {
    ctx.root?.classList?.add('rhythm-panel');
    return run(ctx);
  };
}

/** 小工具：把 ISO 时刻写成 HH:MM；读不出来就原样返回。 */
function clock(iso, language) {
  if (!iso) return '';
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return String(iso);
  try {
    return at.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' });
  } catch {
    return String(iso);
  }
}

/** 所有「表单页」共用：读快照 → 按字段描述画控件 → 保存 / 恢复默认值。 */
async function mountForm(ctx, panelId, options = {}) {
  /** append = 这一页已经画了自己的东西（渠道表），设置只往后接一块。 */
  const appendMode = options.append === true;
  const { ui, root } = ctx;
  const S = String(ctx.language ?? 'zh').startsWith('zh') ? ZH : EN;
  let payload = null;
  /** 每个控件交回自己现在的值；保存时按 key 收成对象。 */
  let readers = [];
  /** 有从属关系的那些行：父项一关，它们就变淡。 */
  let childRows = [];
  /** 字段声明，用来顺着 dependsOn 往上找祖先。 */
  const decls = new Map();
  /** 搭话意愿与「最多唤醒几次」互斥：意愿开着时后者灰掉、按 0 走。 */
  let willingnessBox = null;
  let maxRoundsInput = null;
  let maxRoundsRow = null;
  /** 意愿开着时用户最后填的次数；关掉意愿时填回去。 */
  let roundsBackup = 0;
  /** 归零就是关掉的项目：输入框、行、标签。 */
  let zeroRows = [];
  /** 被某个开关禁掉的行：开关开着时灰掉、不可编辑（值原样保留）。 */
  let disabledRows = [];
  /** append 模式下自己那张卡片：重画时原位替换，不能越叠越多。 */
  let cardEl = null;

  const message = ui.msgline('');

  function say(text, bad) {
    message.textContent = text;
    message.classList.toggle('bad', Boolean(bad));
  }

  function readValues() {
    const values = {};
    for (const reader of readers) {
      const value = reader.read();
      if (value !== undefined) values[reader.key] = value;
    }
    // 意愿开着时次数显示 0，用户填过的数字随请求一起交回去寄存。
    if (willingnessBox?.checked && roundsBackup > 0) values.maxRoundsBackup = roundsBackup;
    return values;
  }

  async function save(button) {
    const values = readValues();
    const missing = readers
      .filter((reader) => reader.number && !(typeof reader.disabled === 'function' ? reader.disabled() : false) && !(reader.key in values))
      .map((reader) => `${reader.label}: ${S.numberRequired}`);
    if (missing.length) {
      say(`${S.problems}\n${missing.join('\n')}`, true);
      return;
    }
    const release = ui.disable(button);
    say(S.saving, false);
    try {
      const result = await ctx.invoke('save', [values]);
      if (result && result.ok === false) {
        say(`${S.problems}\n${(result.problems ?? []).join('\n')}`, true);
        return;
      }
      await load();
      const notes = Array.isArray(result?.notes) ? result.notes : [];
      say(notes.length ? `${S.saved}\n${notes.join('\n')}` : S.saved, false);
    } catch (error) {
      say(`${S.readFailed}${String(error?.message ?? error)}`, true);
    } finally {
      release.dispose();
    }
  }

  async function reset(button) {
    const yes = await ui.confirm({ title: S.resetOnly, body: S.resetAsk });
    if (!yes) return;
    const release = ui.disable(button);
    try {
      const result = await ctx.invoke('reset', [[...decls.keys()]]);
      if (result && result.ok === false) {
        say(`${S.problems}\n${(result.problems ?? []).join('\n')}`, true);
        return;
      }
      await load();
      say(S.saved, false);
    } catch (error) {
      say(`${S.readFailed}${String(error?.message ?? error)}`, true);
    } finally {
      release.dispose();
    }
  }

  function valueOf(key) {
    const reader = readers.find((entry) => entry.key === key);
    return reader ? reader.read() : undefined;
  }

  /** 从属链是不是一路开着（支持「探针 ← 场景感知」这种两层）。 */
  function chainOn(field) {
    let cursor = field;
    for (let step = 0; step < 4; step += 1) {
      if (!cursor?.dependsOn) return true;
      if (!isOn(cursor.dependsOn)) return false;
      cursor = decls.get(cursor.dependsOn);
    }
    return true;
  }

  /** dependsOn 也可能指向文本框（比如睡眠时段）：填了内容就算开着。 */
  function isOn(key) {
    const value = valueOf(key);
    if (typeof value === 'string') return value.trim() !== '';
    if (typeof value === 'number') return value !== 0;
    return value === true;
  }

  /** 从属行：缩进在 CSS 里，这里只管「父项关着就变淡」。 */
  function paintChildren() {
    for (const row of childRows) {
      row.el.classList.toggle('rhythm-child-off', !chainOn(row.field));
    }
  }

  /** 意愿开着时次数项不参与判定：灰掉、显示 0。关掉意愿时把记住的数字填回去。 */
  /** 数字归零就是关掉的项目：目标挂一个「已关闭 / 不限 / 不浮动」的小标签。归零是一种选择，不是不能用，所以不灰。 */
  function paintZero() {
    for (const entry of zeroRows) {
      if (entry.key === 'maxRounds' && willingnessBox?.checked) {
        entry.mark.textContent = '';
        entry.mark.style.display = 'none';
        continue;
      }
      const zero = isZeroValue(entry.input);
      const label = entry.field.zeroLabel === 'off' ? S.zeroOff : entry.field.zeroLabel === 'flat' ? S.zeroFlat : S.zeroUnlimited;
      entry.mark.textContent = zero ? label : '';
      entry.mark.style.display = zero ? '' : 'none';
    }
  }

  function isZeroValue(input) {
    const raw = String(input?.value ?? '').trim();
    if (raw === '') return false;
    const n = Number(raw);
    return Number.isFinite(n) && n === 0;
  }

  function paintDisabled() {
    if (maxRoundsInput && maxRoundsRow) {
      const off = Boolean(willingnessBox?.checked);
      maxRoundsInput.disabled = off;
      maxRoundsRow.classList.toggle('rhythm-row-off', off);
    }
    // 通用：被开关禁掉的行——开关开着时灰掉、不可编辑（值原样保留）
    for (const entry of disabledRows) {
      const off = isOn(entry.field.disabledWhen);
      entry.control.disabled = off;
      entry.row.classList.toggle('rhythm-row-off', off);
    }
  }

  function syncRoundsFromWillingness() {
    if (!maxRoundsInput || !willingnessBox) return;
    if (willingnessBox.checked) {
      // 打开意愿：把此刻的次数记下来，项目本身显示 0（不限）。
      const typed = Number(String(maxRoundsInput.value ?? '').trim());
      if (Number.isFinite(typed) && typed > 0) roundsBackup = Math.floor(typed);
      maxRoundsInput.value = '0';
      return;
    }
    const stored = Number(payload?.settings?.maxRoundsBackup);
    const remembered = roundsBackup > 0 ? roundsBackup : Number.isFinite(stored) && stored > 0 ? Math.floor(stored) : 3;
    maxRoundsInput.value = String(remembered);
  }

  function render() {
    const panel = (payload?.panels ?? []).find((entry) => entry.id === panelId);
    readers = [];
    childRows = [];
    zeroRows = [];
    disabledRows = [];
    if (!appendMode) root.replaceChildren();
    if (!panel) {
      root.append(ui.msgline(`${S.failed}: ${panelId}`, true));
      return;
    }
    const values = payload.settings ?? {};
    const stored = Number(values.maxRoundsBackup);
    if (Number.isFinite(stored) && stored > 0) roundsBackup = Math.floor(stored);
    const card = ui.sheet({ title: options.title ?? panel.title, desc: options.desc ?? panel.description });
    const body = card.body;

    for (const field of panel.fields) {
      decls.set(field.key, field);
      const current = values[field.key];
      if (field.kind === 'switch') {
        const box = ui.checkbox(field.label, {
          checked: current === true,
          title: field.hint,
          onChange: () => {
            if (field.key === 'willingnessEnabled') syncRoundsFromWillingness();
            paintChildren();
            paintDisabled();
          },
        });
        const wrap = ui.h('div', field.child ? 'rhythm-child' : undefined);
      if (wrap.dataset) wrap.dataset.key = field.key;
        wrap.style.marginBottom = '10px';
        wrap.append(box.el, hintLine(ui, field.hint));
        body.append(wrap);
        if (field.dependsOn) childRows.push({ el: wrap, field });
        if (field.key === 'willingnessEnabled') willingnessBox = box;
        readers.push({ key: field.key, read: () => box.checked });
        continue;
      }
      if (field.kind === 'number') {
        const input = ui.input({
          type: 'number',
          value: current === undefined || current === null ? '' : String(current),
        });
        if (field.min !== undefined) input.min = String(field.min);
        if (field.max !== undefined) input.max = String(field.max);
        if (field.step !== undefined) input.step = String(field.step);
        input.style.maxWidth = '120px';
        if (field.key === 'maxRounds') maxRoundsInput = input;
        const row = ui.rowbar();
        row.append(input);
        if (field.unit) {
          const unit = ui.h('span');
          unit.style.opacity = '.6';
          unit.textContent = field.unit;
          row.append(unit);
        }
        const mark = ui.h('span', 'rhythm-zero');
        if (field.zeroLabel) row.append(mark);
        const wrap = ui.h('div', field.child ? 'rhythm-child' : undefined);
      if (wrap.dataset) wrap.dataset.key = field.key;
        wrap.style.marginBottom = '10px';
        wrap.append(ui.field(field.label, row), hintLine(ui, field.hint));
        body.append(wrap);
        if (field.dependsOn) childRows.push({ el: wrap, field });
        if (field.disabledWhen) disabledRows.push({ row: wrap, control: input, field });
        if (field.zeroLabel) {
          zeroRows.push({ key: field.key, input, row, mark, wrap, field });
          input.addEventListener?.('input', paintZero);
          input.addEventListener?.('change', paintZero);
          input.oninput = paintZero;
          input.onchange = paintZero;
        }
        if (field.key === 'maxRounds') maxRoundsRow = wrap;
        readers.push({
          key: field.key,
          label: field.label,
          number: true,
          disabled: () => Boolean(input.disabled),
          read: () => {
            const raw = String(input.value ?? '').trim();
            if (raw === '') return undefined;
            const n = Number(raw);
            return Number.isFinite(n) ? n : undefined;
          },
        });
        continue;
      }
      const input = ui.input({ value: typeof current === 'string' ? current : '', placeholder: field.placeholder ?? '' });
      const wrap = ui.h('div', field.child ? 'rhythm-child' : undefined);
      if (wrap.dataset) wrap.dataset.key = field.key;
      wrap.style.marginBottom = '10px';
      wrap.append(ui.field(field.label, input), hintLine(ui, field.hint));
      body.append(wrap);
      if (field.dependsOn) childRows.push({ el: wrap, field });
      if (field.disabledWhen) disabledRows.push({ row: wrap, control: input, field });
      readers.push({ key: field.key, read: () => String(input.value ?? '') });
    }

    const saveButton = ui.button(S.save, { variant: 'primary', onClick: () => { void save(saveButton); } });
    const resetButton = ui.button(S.reset, { onClick: () => { void reset(resetButton); } });
    const bar = ui.rowbar();
    bar.append(saveButton, resetButton);

    const problems = payload.problems ?? [];
    body.append(bar, message);
    if (problems.length) body.append(ui.msgline(`${S.problems}\n${problems.join('\n')}`, true));
    if (panelId === 'away' && payload.presenceSupported === false) {
      root.append(ui.msgline(S.awayUnsupported, true));
    }
    // 念头 / 对话线索是「两段式」页：表单只占 root 里的一块，旁边还有清单或渠道表。
    // 保存 / 恢复默认会重画，这里必须原位换掉上一块；直接 root.append 的话每按一次就多一块。
    if (appendMode && cardEl && typeof cardEl.replaceWith === 'function') {
      cardEl.replaceWith(card.el);
    } else {
      root.append(card.el);
    }
    cardEl = card.el;
    paintChildren();
    paintZero();
    paintDisabled();
  }

  async function load() {
    try {
      payload = await ctx.invoke('load');
      render();
    } catch (error) {
      root.replaceChildren(ui.msgline(`${S.readFailed}${String(error?.message ?? error)}`, true));
    }
  }

  await load();
}

/** 状态页：只读读数 + 刷新 + 试一次唤醒。 */
/**
 * 状态页的四个读数各自成句：判定留在服务端，这里只负责翻译成人话。
 * 一行一个函数，面板文案改动时不用动别的页。
 */
function nowText(S, sleep, plan) {
  if (plan.inWindow === 'rest') return S.stateNowRest;
  if (sleep.phase === 'bedtime') return S.stateNowBedtime;
  if (sleep.phase === 'asleep') {
    const times = Number(sleep.wokeCount ?? 0);
    return times > 0 ? S.stateNowWoke(times) : S.stateNowAsleep;
  }
  return S.stateNowNormal;
}

function willingText(S, willing, settings) {
  const count = Number(willing.unanswered ?? 0);
  const factor = Number(willing.factor ?? 1);
  const capMinutes = Number(settings.willingnessMaxMinutes ?? 0);
  const capFactor = capMinutes > 0 ? capMinutes / Math.max(1, Number(settings.quietMinutes ?? 1)) : 0;
  if (count > 0 && capFactor > 0 && factor >= capFactor - 0.001) {
    return S.stateWillingCap(Math.round(capMinutes / 60));
  }
  return S.stateWillingText(count, factor.toFixed(2).replace(/\.00$/, ''));
}

function presenceText(S, presence, settings, language, supported) {
  if (supported === false) return S.presenceUnsupported;
  const idleProbe = settings.awayIdleProbe === true;
  const head = settings.awayDetection === false ? S.statePresenceOff : idleProbe ? S.statePresenceIdle : S.statePresenceOn;
  if (settings.awayDetection === false || !presence || !presence.at) return head;
  const at = clock(presence.at, language);
  const result = presence.state === 'locked'
    ? S.statePresenceLocked
    : presence.state === 'unknown'
      ? S.statePresenceUnknown
      : presence.idleSeconds ? S.statePresenceIdleFor(Math.round(Number(presence.idleSeconds) / 60)) : S.statePresenceInUse;
  return `${head} ${S.statePresenceStamp(at, result)}`;
}

function dreamText(S, dream) {
  if (dream.enabled === false) return S.stateDreamOff;
  const today = dream.today === 'not-slept'
    ? S.stateDreamNotSlept
    : dream.today === 'none' || !dream.today ? S.stateDreamNone : S.stateDreamType(dream.today);
  const last = dream.last?.type ? ` ${S.stateDreamLast(dream.last.type)}` : '';
  return `${today}${last}`;
}

async function mountState(ctx) {
  const { ui, root } = ctx;
  const zh = String(ctx.language ?? 'zh').startsWith('zh');
  const S = zh ? ZH : EN;
  const message = ui.msgline('');

  async function load() {
    let payload;
    try {
      payload = await ctx.invoke('load');
    } catch (error) {
      root.replaceChildren(ui.msgline(`${S.readFailed}${String(error?.message ?? error)}`, true));
      return;
    }
    const status = payload.status ?? {};
    const sleep = status.sleep ?? {};
    const plan = status.plan ?? {};
    const today = status.today ?? {};
    const willing = status.willingness ?? {};
    const presence = payload.presence;

    const settings = payload.settings ?? {};
    const dream = status.dream ?? {};
    const rows = [
      { k: S.stateNow, v: nowText(S, sleep, plan) },
      { k: S.stateToday, v: today.cap ? `${today.nudges ?? 0} / ${today.cap}` : `${today.nudges ?? 0} / ${S.zeroUnlimited}` },
      { k: S.stateNext, v: plan.nextNudgeAt ? clock(plan.nextNudgeAt, ctx.language) : S.stateNextNone },
      { k: S.stateWilling, v: willingText(S, willing, settings) },
      { k: S.statePresence, v: presenceText(S, presence, settings, ctx.language, payload.presenceSupported) },
      { k: S.stateDream, v: dreamText(S, dream) },
      // 对话窗口永远可信、固定写在最前面；其余只列渠道表里登记过的。
      { k: S.stateChannels, v: [S.stateChannelsChatWindow, ...(status.speak?.trusted ?? [])].join(', ') || S.stateChannelsNone },
    ];

    root.replaceChildren();
    // 文件路径不放在界面上（说明文档里有）；这一页只回答「现在怎么样」。
    const card = ui.sheet({ title: S.stateTitle });
    card.body.append(ui.kv(rows));

    const pillRow = ui.rowbar();
    pillRow.append(ui.pill(plan.shadow ? S.stateShadowOn : S.stateShadowOff, plan.shadow ? 'off' : 'on'));
    card.body.append(pillRow);

    const refreshButton = ui.button(S.stateRefresh, { size: 'sm', onClick: () => { void load(); } });
    const nudgeButton = ui.button(S.stateNudge, {
      size: 'sm',
      onClick: () => {
        void (async () => {
          const yes = await ui.confirm({ title: S.stateNudge, body: S.stateNudgeAsk });
          if (!yes) return;
          const release = ui.disable(nudgeButton);
          try {
            const result = await ctx.invoke('nudge.now');
            message.textContent = result?.shadow ? S.stateNudgeShadow : S.stateNudgeDone;
            await load();
          } catch (error) {
            message.textContent = `${S.readFailed}${String(error?.message ?? error)}`;
            message.classList.add('bad');
          } finally {
            release.dispose();
          }
        })();
      },
    });
    const bar = ui.rowbar();
    bar.append(refreshButton, nudgeButton);
    card.body.append(bar, message);

    const problems = payload.problems ?? [];
    if (problems.length) card.body.append(ui.msgline(`${S.problems}\n${problems.join('\n')}`, true));
    root.append(card.el);
  }

  await load();
}

/** 渠道页：一行三格（别名 / 完整渠道名 / 可信发信人）。 */
async function mountChannels(ctx) {
  const { ui, root } = ctx;
  const zh = String(ctx.language ?? 'zh').startsWith('zh');
  const S = zh ? ZH : EN;
  const rowsHost = ui.h('div');
  const message = ui.msgline('');
  let payload = null;

  function appendRow(row) {
    const wrap = ui.h('div');
    const bar = ui.rowbar();
    const alias = ui.input({ value: row.alias ?? '', placeholder: S.channelsAlias });
    const channel = ui.input({ value: row.channel ?? '', placeholder: S.channelsName, cls: 'mono' });
    const senders = ui.input({ value: (row.senders ?? []).join(', '), placeholder: S.channelsSenders, cls: 'mono' });
    for (const input of [alias, channel, senders]) input.style.flex = '1';
    const del = ui.button('✕', { size: 'sm', onClick: () => { wrap.remove(); } });
    bar.append(alias, channel, senders, del);

    // 这个渠道最近一个说话的人：用户不用去别处抄 id，点一下就填进来。
    const recent = payload?.recentSenders?.[String(row.channel ?? '').toLowerCase()];
    const hint = ui.msgline('');
    hint.style.marginLeft = '2px';
    if (recent?.id) {
      hint.textContent = `${S.channelsRecent}${recent.id}`;
      const fill = ui.button(S.channelsFill, {
        size: 'sm',
        onClick: () => {
          const parts = String(senders.value ?? '')
            .split(',')
            .map((part) => part.trim())
            .filter(Boolean);
          if (!parts.includes(recent.id)) parts.push(recent.id);
          senders.value = parts.join(', ');
        },
      });
      hint.append(' ', fill);
    } else {
      hint.textContent = S.channelsRecentNone;
    }

    wrap.append(bar, hint);
    rowsHost.append(wrap);
    return bar;
  }

  function collect() {
    const out = [];
    for (const wrap of [...rowsHost.children]) {
      const inputs = wrap.querySelectorAll('input');
      const alias = String(inputs[0]?.value ?? '').trim();
      const channel = String(inputs[1]?.value ?? '').trim().toLowerCase();
      if (!channel) continue;
      const senders = String(inputs[2]?.value ?? '')
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
      out.push({ channel, alias, senders });
    }
    return out;
  }

  async function save(button) {
    const release = ui.disable(button);
    message.classList.remove('bad');
    try {
      const result = await ctx.invoke('channels.save', [collect()]);
      if (result && result.ok === false) {
        message.textContent = `${S.channelsBad}${(result.problems ?? []).join(' · ')}`;
        message.classList.add('bad');
        return;
      }
      await load();
      message.textContent = S.saved;
    } catch (error) {
      message.textContent = `${S.channelsBad}${String(error?.message ?? error)}`;
      message.classList.add('bad');
    } finally {
      release.dispose();
    }
  }

  async function load() {
    try {
      payload = await ctx.invoke('load');
    } catch (error) {
      root.replaceChildren(ui.msgline(`${S.readFailed}${String(error?.message ?? error)}`, true));
      return;
    }
    root.replaceChildren();

    // 先说「要不要引用」，再说「谁能被引用」：下面那张表是给上面几个开关撑的。
    const page = (payload.panels ?? []).find((entry) => entry.id === 'channels');
    if ((page?.fields ?? []).length > 0) await mountForm(ctx, 'channels', { append: true, title: S.quoteSection, desc: S.quoteSectionDesc });

    const trust = ui.sheet({ title: S.channelsTrust });
    const list = ui.h('ul');
    list.style.margin = '0 0 0 18px';
    list.style.padding = '0';
    for (const line of S.channelsTrustBody) {
      const item = ui.h('li');
      item.textContent = line;
      list.append(item);
    }
    trust.body.append(list);
    const pathLine = hintLine(ui, `${S.channelsPath} ${payload.paths?.channels ?? ''}`);
    pathLine.append(ui.copyButton(payload.paths?.channels ?? ''));
    trust.body.append(pathLine);
    root.append(trust.el);

    // 表格直接跟在规则下面，不再另起一个标题（页面名已经叫对话线索）。
    const card = ui.sheet({ title: '' });
    card.el.firstElementChild?.remove();
    rowsHost.replaceChildren();
    const rows = payload.channels ?? [];
    for (const row of rows) appendRow(row);
    if (!rows.length) {
      card.body.append(ui.placeholder(S.channelsEmpty));
      // 空表也画一行：格子里的灰字提示就是怕用户不知道怎么填。
      appendRow({ alias: '', channel: '', senders: [] });
    }
    card.body.append(rowsHost);
    const addButton = ui.button(S.addRow, { onClick: () => appendRow({ alias: '', channel: '', senders: [] }) });
    const saveButton = ui.button(S.channelsSave, { variant: 'primary', onClick: () => { void save(saveButton); } });
    const bar = ui.rowbar();
    bar.append(addButton, saveButton);
    card.body.append(bar, message);
    root.append(card.el);
  }

  await load();
}

/** 文案页：只说文件在哪儿、怎么改，外加「补齐缺失的键」。 */
const TEXT_KINDS = [
  ['bedtime', 'textFieldBedtime', 5],
  ['sleep', 'textFieldSleep', 4],
  ['wake', 'textFieldWake', 5],
  ['woken', 'textFieldWoken', 4],
  ['dream', 'textFieldDream', 12],
  ['record', 'textFieldRecord', 2],
];

async function mountText(ctx) {
  const { ui, root } = ctx;
  const zh = String(ctx.language ?? 'zh').startsWith('zh');
  const S = zh ? ZH : EN;
  let payload = null;
  try {
    payload = await ctx.invoke('load');
  } catch (error) {
    root.replaceChildren(ui.msgline(`${S.readFailed}${String(error?.message ?? error)}`, true));
    return;
  }

  const messages = payload.messages ?? {};
  const placeholders = messages.placeholders ?? [];
  const limits = messages.limits ?? { entry: 800, willing: 300 };
  const card = ui.sheet({ title: S.textTitle });

  const intro = ui.h('div');
  for (const line of S.textIntro) {
    const p = ui.h('div');
    p.style.marginBottom = '6px';
    p.textContent = line;
    intro.append(p);
  }
  card.body.append(intro);
  card.body.append(hintLine(ui, `${S.textPlaceholders}${placeholders.join('  ')}`));
  card.body.append(hintLine(ui, S.textLimit(limits.entry)));

  const fields = {};
  const message = ui.msgline('');

  function addField(key, label, rows, value, limit) {
    const wrap = ui.h('div');
    wrap.style.marginTop = '12px';
    const name = ui.h('div');
    name.style.fontSize = '13.5px';
    name.style.marginBottom = '4px';
    name.textContent = label;
    const area = ui.textarea({ rows });
    area.value = value ?? '';
    const err = ui.h('div', 'rhythm-hint');
    err.style.color = 'var(--warn)';
    wrap.append(name, area, err);
    card.body.append(wrap);
    fields[key] = { area, err, limit };
  }

  function applyPayload(next) {
    const fresh = next?.messages ?? {};
    for (const [key] of TEXT_KINDS) {
      if (fields[key]) fields[key].area.value = fresh.texts?.[key] ?? '';
    }
    const lines = Array.isArray(fresh.willing) ? fresh.willing : [];
    lines.forEach((line, index) => {
      const entry = fields[`willing${index}`];
      if (entry) entry.area.value = line;
    });
  }

  for (const [key, labelKey, rows] of TEXT_KINDS) {
    addField(key, S[labelKey], rows, messages.texts?.[key] ?? '', key === 'record' ? limits.willing : limits.entry);
  }

  card.body.append(hintLine(ui, S.textWillingLabel));
  const willing = Array.isArray(messages.willing) ? messages.willing : [];
  willing.forEach((line, index) => {
    addField(`willing${index}`, `${S.textWillingPrefix}${index + 1}`, 2, line, limits.willing);
  });

  const rule = ui.h('div');
  rule.style.borderTop = '1px solid var(--line)';
  rule.style.margin = '24px 0 16px';
  card.body.append(rule);

  const notes = ui.h('div');
  for (const line of S.textBody) {
    const p = ui.h('div', 'rhythm-hint');
    p.style.marginBottom = '4px';
    p.textContent = line;
    notes.append(p);
  }

  const path = payload.paths?.messages ?? '';
  const pathRow = ui.rowbar();
  const pathText = ui.h('span');
  pathText.className = 'mono';
  pathText.style.fontSize = '12.5px';
  const parts = String(path).split(/[\\/]/).filter(Boolean);
  pathText.textContent = parts.length > 3 ? `\u2026\\${parts.slice(-3).join('\\')}` : path;
  pathText.title = path;
  pathRow.append(pathText, ui.copyButton(path));
  // 「文件位置：」已经写在上一行里，这里只接路径与复制。
  card.body.append(notes, pathRow);


  function collect() {
    const texts = {};
    for (const [key] of TEXT_KINDS) texts[key] = fields[key]?.area?.value ?? '';
    const lines = willing.map((_, index) => fields[`willing${index}`]?.area?.value ?? '');
    return { texts, willing: lines };
  }

  function clearErrors() {
    message.textContent = '';
    message.classList.remove('bad');
    for (const entry of Object.values(fields)) entry.err.textContent = '';
  }

  async function save() {
    clearErrors();
    const draft = collect();
    let bad = false;
    for (const entry of Object.values(fields)) {
      const text = entry.area.value.trim();
      if (!text) {
        entry.err.textContent = S.textEmpty;
        bad = true;
      } else if (text.length > entry.limit) {
        entry.err.textContent = S.textLimit(entry.limit);
        bad = true;
      }
    }
    if (bad) {
      message.textContent = S.textSaveFailed;
      message.classList.add('bad');
      return;
    }
    const release = ui.disable(saveButton);
    try {
      const result = await ctx.invoke('text.save', [{ ...draft.texts, willing: draft.willing }]);
      const problems = result?.problems ?? [];
      if (result?.ok === false || problems.length > 0) {
        message.textContent = `${S.textSaveFailed}\n${problems.join('\n')}`;
        message.classList.add('bad');
      } else {
        message.textContent = S.textSaved;
        applyPayload(await ctx.invoke('load'));
      }
    } catch (error) {
      message.textContent = `${S.textSaveFailed}\n${String(error?.message ?? error)}`;
      message.classList.add('bad');
    } finally {
      release.dispose();
    }
  }

  const saveButton = ui.button(S.textSave, { variant: 'primary', onClick: () => void save() });

  const resetButton = ui.button(S.textReset, {
    onClick: () => {
      void (async () => {
        const okAnswer = await ui.confirm({ title: S.textReset, body: S.textResetAsk });
        if (!okAnswer) return;
        const release = ui.disable(resetButton);
        try {
          const result = await ctx.invoke('text.reset');
          if (result?.ok === false) {
            message.textContent = `${S.textSaveFailed}\n${(result.problems ?? []).join('\n')}`;
            message.classList.add('bad');
            return;
          }
          applyPayload(await ctx.invoke('load'));
          message.textContent = S.textResetDone;
          message.classList.remove('bad');
        } catch (error) {
          message.textContent = `${S.textSaveFailed}\n${String(error?.message ?? error)}`;
          message.classList.add('bad');
        } finally {
          release.dispose();
        }
      })();
    },
  });

  const reloadButton = ui.button(S.textReload, {
    onClick: () => {
      void (async () => {
        const release = ui.disable(reloadButton);
        try {
          const result = await ctx.invoke('messages.reload');
          const problems = result?.problems ?? [];
          message.textContent = problems.length ? `${S.problems}\n${problems.join('\n')}` : S.textReloadDone;
          message.classList.toggle('bad', problems.length > 0);
        } catch (error) {
          message.textContent = `${S.readFailed}${String(error?.message ?? error)}`;
          message.classList.add('bad');
        } finally {
          release.dispose();
        }
      })();
    },
  });

  const buttons = ui.rowbar();
  buttons.append(saveButton, resetButton, reloadButton);
  card.body.append(buttons, message);
  root.append(card.el);
}

/** 念头页：上面是开关与时段（mountForm 画），下面一格清单，单独保存。 */
async function mountThoughts(ctx) {
  const { ui, root } = ctx;
  const zh = String(ctx.language ?? 'zh').startsWith('zh');
  const S = zh ? ZH : EN;
  await mountForm(ctx, 'thoughts', { append: true });
  let payload = null;
  try {
    payload = await ctx.invoke('load');
  } catch (error) {
    root.append(ui.msgline(`${S.readFailed}${String(error?.message ?? error)}`, true));
    return;
  }
  const card = ui.sheet({ title: S.thoughtsListTitle });
  const hint = hintLine(ui, S.thoughtsListDesc);
  const area = ui.textarea({ rows: 8 });
  area.placeholder = S.thoughtsPlaceholder;
  area.value = (payload.thoughts?.items ?? []).join('\n');
  const message = ui.msgline('');
  const saveButton = ui.button(S.thoughtsSave, {
    variant: 'primary',
    onClick: () => {
      void (async () => {
        const lines = String(area.value ?? '').split(/\r?\n/);
        const release = ui.disable(saveButton);
        try {
          const result = await ctx.invoke('thoughts.save', [lines]);
          const problems = result?.problems ?? [];
          if (result?.ok === false || problems.length > 0) {
            message.textContent = `${S.thoughtsSaveFailed}\n${problems.join('\n')}`;
            message.classList.add('bad');
            return;
          }
          payload = await ctx.invoke('load');
          area.value = (payload.thoughts?.items ?? []).join('\n');
          message.textContent = S.thoughtsSaved;
          message.classList.remove('bad');
        } catch (error) {
          message.textContent = `${S.thoughtsSaveFailed}\n${String(error?.message ?? error)}`;
          message.classList.add('bad');
        } finally {
          release.dispose();
        }
      })();
    },
  });
  const pathRow = ui.rowbar();
  const path = payload.paths?.thoughts ?? '';
  const pathText = ui.h('span', 'mono');
  pathText.style.fontSize = '12.5px';
  pathText.textContent = path;
  pathText.title = path;
  pathRow.append(pathText, ui.copyButton(path));
  const buttons = ui.rowbar();
  buttons.append(saveButton);
  card.body.append(hint, area, buttons, message, pathRow);
  root.append(card.el);
}

export default {
  panels: {
    state: { mount: panelMount(mountState) },
    nudge: { mount: panelMount((ctx) => mountForm(ctx, 'nudge')) },
    sleep: { mount: panelMount((ctx) => mountForm(ctx, 'sleep')) },
    dream: { mount: panelMount((ctx) => mountForm(ctx, 'dream')) },
    thoughts: { mount: panelMount(mountThoughts) },
    away: { mount: panelMount((ctx) => mountForm(ctx, 'away')) },
    channels: { mount: panelMount(mountChannels) },
    text: { mount: panelMount(mountText) },
  },
};
