/**
 * 控制台「作息」页的浏览器侧产物（独立 ES 模块，不能 import 服务端代码）。
 *
 * 分页按功能模块走：状态 / 叫醒 / 睡觉 / 做梦 / 不在场 / 渠道与引用 / 文案 / 高级。
 * 每个设置项长什么样由服务端在 `load` 里算好（`panels[].fields`）——这里只按 `kind` 画控件、
 * 把值原样交回去，读写与校验都在 `src/settings.ts` 和 `src/channels.ts`。
 *
 * 文案页不放输入框：提示词正文是文件，改文件比改界面自由，这一页只说清改哪儿。
 */

const ZH = {
  loading: '读取中…',
  failed: '读不出来',
  retry: '重试',
  save: '保存',
  saving: '保存中…',
  saved: '已保存，立即生效。',
  dirty: '改过还没保存。',
  reset: '恢复出厂值',
  resetOnly: '这一页恢复出厂值',
  resetAsk: '把这一页的设置恢复成出厂值？改过的值会丢掉。',
  cancel: '取消',
  ok: '好',
  addRow: '添加一行',
  remove: '删除',
  copy: '复制',
  hintMore: '说明',
  problems: '有几项没能保存：',
  readFailed: '读取失败：',
  // 状态页
  stateTitle: '现在的状态',
  statePhase: '睡眠相位',
  statePhaseNone: '不在睡眠时段',
  statePhaseBedtime: '在宽限期里（还没睡着）',
  statePhaseAsleep: '睡着了',
  stateToday: '今天叫醒',
  stateNext: '下次叫醒',
  stateNextNone: '这一段已经叫完 / 正在时段里',
  stateWoke: '今夜被吵醒',
  stateWokeTimes: '次',
  stateWilling: '搭话意愿',
  stateWillingText: (n, factor) => (n > 0 ? `没人回应 ${n} 次，间隔已拉长到 ${factor} 倍` : '最近有人回应，间隔是基准值'),
  statePresence: '在场探测',
  statePresenceNone: '还没有探测过',
  statePresenceLine: (state, locked, idle) => `${state}${locked ? '，屏幕锁着' : ''}${idle ? `，键鼠 ${Math.round(idle / 60)} 分钟没动` : ''}`,
  stateShadowOn: '影子模式：只算不发',
  stateShadowOff: '正常投递',
  stateRefresh: '刷新',
  stateNudge: '试一次叫醒',
  stateNudgeAsk: '现在就叫醒一次？这会用掉今天的一次额度。',
  stateNudgeDone: '已投递，等桌宠自己决定说不说话。',
  stateNudgeShadow: '影子模式：只写进日志，没有投递。',
  stateChannels: '说得到话的渠道',
  stateChannelsNone: '还没见过任何说话工具',
  stateSleepWindow: '睡眠时段',
  // 渠道页
  channelsTrust: '谁说的话可以引用',
    channelsTrustBody: [
    '对话窗口里的对话永远可以引用——那句话本来就在上下文中。',
    '没在下面登记过的渠道不会出现在叫醒里，一个字都不提。',
    '登记过、但没填可信发信人的渠道只提示「XX 上有新的消息」，不带原文。',
    '想让谁的话被引用，就把那个人的账号 id 填进「可信发信人」，可以填多个。',
    '按 id 认人，不按昵称：昵称谁都能改，同一句话换个名字就成了别人说的。',
    '群聊一律只提示渠道名；控制台窗口既不引用也不提示。',
  ],
  channelsHead: ['渠道别名', '完整渠道名', '可信发信人'],
  channelsAlias: '怎么称呼它，例如 微信',
  channelsName: '插件事件前缀，例如 clawbridge',
  channelsSenders: '账号 id，逗号分隔；留空则只提示渠道名',
  channelsRecent: '最近说话的人：',
  channelsRecentNone: '还没见人说过话——让它先收到一条，这里就会显示对方的 id',
  channelsUnaudited: '这个渠道还没核对过发信人 id：正文只提渠道名，不引用原话',
  channelsSendersOff: '未核对的渠道：填了也不会引用',
  channelsFill: '填进可信发信人',
  channelsEmpty: '还没有配过渠道。上面那一行是出厂值。',
  channelsSave: '保存渠道表',
  channelsBad: '渠道表没保存：',
  channelsPath: '渠道表存在',
  // 文案页
  textTitle: '提示词正文在文件里',
  textBody: [
    '文案文件第一次用到时会自动生成，之后插件只在里面补缺失的键，你自己改过的句子一个字都不会动。',
    '改完不用重启：下一次提示时就读新的一行。',
    '删掉整个文件 = 恢复出厂文案。',
    '支持占位符：{at} 时刻、{by} 渠道名、{count} 次数。',
  ],
  textKinds: '一共这几段',
  textReload: '把缺的键补回来',
  textReloadDone: '补齐了；现有内容没动。',
  textPath: '文件位置',
  // 高级页
  advancedNote: '这些键一般不用动。改坏了可以在这一页恢复出厂值。',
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
  resetOnly: 'Reset this page',
  resetAsk: 'Reset the settings on this page to the factory values? Your changes will be lost.',
  cancel: 'Cancel',
  ok: 'OK',
  addRow: 'Add a row',
  remove: 'Remove',
  copy: 'Copy',
  hintMore: 'Details',
  problems: 'Some values were not saved:',
  readFailed: 'Could not load: ',
  stateTitle: 'Right now',
  statePhase: 'Sleep phase',
  statePhaseNone: 'Outside the sleep window',
  statePhaseBedtime: 'In the bedtime grace period',
  statePhaseAsleep: 'Asleep',
  stateToday: 'Nudges today',
  stateNext: 'Next nudge',
  stateNextNone: 'Done for this stretch / inside a window',
  stateWoke: 'Woken tonight',
  stateWokeTimes: 'x',
  stateWilling: 'Willingness',
  stateWillingText: (n, factor) => (n > 0 ? `${n} unanswered, interval stretched to ${factor}x` : 'Answered recently; the interval is at its base value'),
  statePresence: 'Presence probe',
  statePresenceNone: 'Not probed yet',
  statePresenceLine: (state, locked, idle) => `${state}${locked ? ', screen locked' : ''}${idle ? `, no input for ${Math.round(idle / 60)} min` : ''}`,
  stateShadowOn: 'Shadow mode: computed, not delivered',
  stateShadowOff: 'Delivering normally',
  stateRefresh: 'Refresh',
  stateNudge: 'Nudge now',
  stateNudgeAsk: 'Wake the pet now? This uses one of today\'s nudges.',
  stateNudgeDone: 'Delivered; the pet decides whether to say anything.',
  stateNudgeShadow: 'Shadow mode: logged only, nothing delivered.',
  stateChannels: 'Channels it can talk through',
  stateChannelsNone: 'No speech tool seen yet',
  stateSleepWindow: 'Sleep window',
  channelsTrust: 'Whose words may be quoted',
    channelsTrustBody: [
    'Messages in the chat window are always quotable: they are already in context.',
    'A channel that is not listed below never shows up in a nudge, not even its name.',
    'A listed channel with no trusted sender only says "there is a new message on X".',
    'To let someone be quoted, put their account id under trusted senders (several are fine).',
    'Ids, not nicknames: anyone can change a nickname and make their words someone else\'s.',
    'Group chats only give the channel name; the console window is neither quoted nor mentioned.',
  ],
  channelsHead: ['Label', 'Channel', 'Trusted senders'],
  channelsAlias: 'What to call it, e.g. WeChat',
  channelsName: 'Plugin event prefix, e.g. clawbridge',
  channelsSenders: 'Account ids, comma separated; empty = channel name only',
  channelsRecent: 'Last heard from: ',
  channelsRecentNone: 'Nobody has spoken here yet — after the first message the id shows up here',
  channelsUnaudited: 'This channel is not checked yet: only its name is mentioned, never the words',
  channelsSendersOff: 'Not checked: ids here do not enable quotes',
  channelsFill: 'Use this id',
  channelsEmpty: 'No channel configured yet. The row above is the factory value.',
  channelsSave: 'Save the channel table',
  channelsBad: 'The channel table was not saved: ',
  channelsPath: 'The table lives in',
  textTitle: 'The prompt texts live in a file',
  textBody: [
    'The wording file is created on first use. Later the plugin only adds missing keys; a sentence you edited is never overwritten.',
    'No restart needed: the next hint reads the file as it is.',
    'Deleting the whole file restores the factory wording.',
    'Placeholders: {at} time, {by} channel, {count} times.',
  ],
  textKinds: 'The sections',
  textReload: 'Add the missing keys back',
  textReloadDone: 'Done; existing content untouched.',
  textPath: 'File',
  advancedNote: 'These are rarely needed. Anything broken can be reset to the factory values on this page.',
};

/** 小工具：一段灰字说明。 */
function hintLine(ui, text) {
  const node = ui.h('div');
  node.style.fontSize = '12px';
  node.style.opacity = '.72';
  node.style.marginTop = '2px';
  node.textContent = text;
  return node;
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

/** 所有「表单页」共用：读快照 → 按字段描述画控件 → 保存 / 恢复出厂值。 */
async function mountForm(ctx, panelId) {
  const { ui, root } = ctx;
  const S = String(ctx.language ?? '').startsWith('zh') ? ZH : EN;
  let payload = null;
  /** 每个控件交回自己现在的值；保存时按 key 收成对象。 */
  let readers = [];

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
    return values;
  }

  async function save(button) {
    const release = ui.disable(button);
    say(S.saving, false);
    try {
      const result = await ctx.invoke('save', [readValues()]);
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

  async function reset(button) {
    const yes = await ui.confirm({ title: S.resetOnly, body: S.resetAsk });
    if (!yes) return;
    const release = ui.disable(button);
    try {
      const result = await ctx.invoke('reset', [Object.keys(readValues())]);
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

  function render() {
    const panel = (payload?.panels ?? []).find((entry) => entry.id === panelId);
    readers = [];
    root.replaceChildren();
    if (!panel) {
      root.append(ui.msgline(`${S.failed}: ${panelId}`, true));
      return;
    }
    const values = payload.settings ?? {};
    const card = ui.sheet({ title: panel.title, desc: panel.description });
    const body = card.body;

    for (const field of panel.fields) {
      const current = values[field.key];
      if (field.kind === 'switch') {
        const box = ui.checkbox(field.label, { checked: current === true, title: field.hint });
        const wrap = ui.h('div');
        wrap.style.marginBottom = '10px';
        wrap.append(box.el, hintLine(ui, field.hint));
        body.append(wrap);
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
        const row = ui.rowbar();
        row.append(input);
        if (field.unit) {
          const unit = ui.h('span');
          unit.style.opacity = '.6';
          unit.textContent = field.unit;
          row.append(unit);
        }
        const wrap = ui.h('div');
        wrap.style.marginBottom = '10px';
        wrap.append(ui.field(field.label, row), hintLine(ui, field.hint));
        body.append(wrap);
        readers.push({
          key: field.key,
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
      const wrap = ui.h('div');
      wrap.style.marginBottom = '10px';
      wrap.append(ui.field(field.label, input), hintLine(ui, field.hint));
      body.append(wrap);
      readers.push({ key: field.key, read: () => String(input.value ?? '') });
    }

    const saveButton = ui.button(S.save, { variant: 'primary', onClick: () => { void save(saveButton); } });
    const resetButton = ui.button(S.reset, { onClick: () => { void reset(resetButton); } });
    const bar = ui.rowbar();
    bar.append(saveButton, resetButton);

    const problems = payload.problems ?? [];
    body.append(bar, message);
    if (problems.length) body.append(ui.msgline(`${S.problems}\n${problems.join('\n')}`, true));
    root.append(card.el);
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

/** 状态页：只读读数 + 刷新 + 试一次叫醒。 */
async function mountState(ctx) {
  const { ui, root } = ctx;
  const zh = String(ctx.language ?? '').startsWith('zh');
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

    const phase = sleep.phase === 'asleep' ? S.statePhaseAsleep : sleep.phase === 'bedtime' ? S.statePhaseBedtime : S.statePhaseNone;
    const rows = [
      { k: S.statePhase, v: `${phase}${sleep.window ? ` (${sleep.window})` : ''}` },
      { k: S.stateToday, v: `${today.nudges ?? 0} / ${today.cap ?? 0}` },
      { k: S.stateNext, v: plan.nextNudgeAt ? clock(plan.nextNudgeAt, ctx.language) : S.stateNextNone },
      { k: S.stateWoke, v: `${sleep.wokeCount ?? 0} ${S.stateWokeTimes}${sleep.lastWokeBy ? ` (${sleep.lastWokeBy})` : ''}` },
      { k: S.stateWilling, v: S.stateWillingText(willing.unanswered ?? 0, Number(willing.factor ?? 1).toFixed(2)) },
      {
        k: S.statePresence,
        v: presence
          ? S.statePresenceLine(presence.state, presence.locked, presence.idleSeconds)
          : S.statePresenceNone,
      },
      { k: S.stateChannels, v: (status.speak?.labels ?? status.speak?.channels ?? []).join(', ') || S.stateChannelsNone },
    ];

    root.replaceChildren();
    const card = ui.sheet({ title: S.stateTitle, desc: payload.paths?.status ?? '' });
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
  const zh = String(ctx.language ?? '').startsWith('zh');
  const S = zh ? ZH : EN;
  const rowsHost = ui.h('div');
  const message = ui.msgline('');
  let payload = null;

  function appendRow(row) {
    const wrap = ui.h('div');
    const bar = ui.rowbar();
    const alias = ui.input({ value: row.alias ?? '', placeholder: S.channelsAlias });
    const channel = ui.input({ value: row.channel ?? '', placeholder: S.channelsName, cls: 'mono' });
    const channelName = String(row.channel ?? '').toLowerCase();
    const audited = !channelName || (payload?.auditedChannels ?? []).includes(channelName);
    const senders = ui.input({ value: (row.senders ?? []).join(', '), placeholder: audited ? S.channelsSenders : S.channelsSendersOff, cls: 'mono' });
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
    if (!audited) hint.append(' ', ui.chip(S.channelsUnaudited, 'warn'));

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

    const card = ui.sheet({ title: payload.panels?.find((p) => p.id === 'channels')?.title ?? 'channels' });
    rowsHost.replaceChildren();
    const rows = payload.channels ?? [];
    for (const row of rows) appendRow(row);
    if (!rows.length) card.body.append(ui.placeholder(S.channelsEmpty));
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
async function mountText(ctx) {
  const { ui, root } = ctx;
  const zh = String(ctx.language ?? '').startsWith('zh');
  const S = zh ? ZH : EN;
  let payload = null;
  try {
    payload = await ctx.invoke('load');
  } catch (error) {
    root.replaceChildren(ui.msgline(`${S.readFailed}${String(error?.message ?? error)}`, true));
    return;
  }

  const card = ui.sheet({ title: S.textTitle });
  const body = ui.h('div');
  for (const line of S.textBody) {
    const p = ui.h('div');
    p.style.marginBottom = '6px';
    p.textContent = line;
    body.append(p);
  }
  card.body.append(body);

  const path = payload.paths?.messages ?? '';
  const pathRow = ui.rowbar();
  const pathText = ui.h('span');
  pathText.className = 'mono';
  pathText.textContent = path;
  pathRow.append(pathText, ui.copyButton(path));
  card.body.append(hintLine(ui, S.textPath), pathRow);

  const kinds = payload.messages?.kinds ?? [];
  if (kinds.length) {
    card.body.append(hintLine(ui, S.textKinds));
    const list = ui.h('div');
    list.className = 'mono';
    list.style.fontSize = '12px';
    list.style.opacity = '.8';
    list.textContent = kinds.join(' · ');
    card.body.append(list);
  }

  const message = ui.msgline('');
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
  card.body.append(reloadButton, message);
  root.append(card.el);
}

export default {
  panels: {
    state: { mount: (ctx) => mountState(ctx) },
    nudge: { mount: (ctx) => mountForm(ctx, 'nudge') },
    sleep: { mount: (ctx) => mountForm(ctx, 'sleep') },
    dream: { mount: (ctx) => mountForm(ctx, 'dream') },
    away: { mount: (ctx) => mountForm(ctx, 'away') },
    channels: { mount: (ctx) => mountChannels(ctx) },
    text: { mount: (ctx) => mountText(ctx) },
    advanced: { mount: (ctx) => mountForm(ctx, 'advanced') },
  },
};
