# P10：「念头」+「记日志提醒」设计（v1，待实现）

> 目标版本 **1.3.0**，与 P8（回执核对默认关，见 `p8-receipt-policy.md`）一起发。
> 讨论定稿：2026-12-25。本鱼拟稿，等维护者点头后按此动工。

两个功能都只改**搭话唤醒正文**怎么拼，不改叫醒时机、不改意愿计数、不碰睡眠/做梦流程。

---

## 一、念头（thoughts）

### 1.1 是什么

搭话唤醒时，按用户设的概率掷一次：

- 掷中 → 从用户写的「念头清单」里等概率抽一条，**单独一行**放进正文；
- 没掷中 → **轮空**，这条唤醒不带任何念头（不是「换一句」）。

念头只是给桌宠一个可做可不做的小主意，不是命令，也不是事实。

### 1.2 规则（已定）

| 规则 | 取值 |
|---|---|
| 生效对象 | **只跟搭话唤醒**（`nudge`）。该睡了 / 睡着了 / 该醒了 / 被吵醒 / 做梦都不带 |
| 时机 | 发送那一刻（`composeNudge(now)`）判定时段与掷骰 |
| 次数 | 一次唤醒最多一条；没掷中就没有这行 |
| 概率 | `thoughtChance` 0–1；`0` 永不，`1` 每次必中（清单为空除外） |
| 时段 | 自定义 `HH:MM-HH:MM`，可写多段（逗号）、可跨午夜（如 `22:00-02:00`）；**留空 = 全天** |
| DeepSeek 谷时 | 勾 `thoughtsOffPeak` 后忽略自定义时段，按谷时规则判（见 1.3） |
| 不重复 | 避开**紧挨着的上一条**；轮空不算「用过」；清单只有一条（或排除后没候选）就照常重复 |
| 空清单 | 等同没有念头（不报错、不掷） |
| 文本 | 用户原句原样给：不翻译、不加 `念头：` / `[作息]` 前缀、不改写、不解释占位符 |
| 影子模式 | `dryRun` 同样计算并写进日志正文，但**不落 `lastThought`**（不消耗一次抽签） |

### 1.3 DeepSeek 谷时怎么算

依据 [DeepSeek 官方价目页](https://api-docs.deepseek.com/quick_start/pricing/)（2026-12-25 查）：

> Peak hours are **01:00–04:00 and 06:00–10:00 UTC, Monday through Friday, excluding Chinese public holidays**.
> All other hours are off-peak, including weekends and Chinese public holidays in full.

即北京时间：峰时 = 工作日 09:00–12:00、14:00–18:00。所以「谷时」**不是一段固定的每日区间**，而是：

```
谷时(now):
  UTC 星期 0/6（周末）                 → 是
  北京日期 ∈ thoughtsHolidays（假日表） → 是
  UTC 小时 ∈ [1,4) ∪ [6,10) 且周一至五  → 否（峰时）
  其余                                 → 是
```

- **直接用 UTC 字段判**（`getUTCDay()`、`getUTCHours()`），不依赖本机时区，也不会因为 24:xx 之类时区细节算错；
- 假日表按**北京日期**比对（`now + 8h` 的 UTC 日期），因为中国的法定节假日是北京时间口径；不联网，由用户在设置里填 `YYYY-MM-DD`；
- 周末全谷时，因此「调休上班的周末」不特殊处理（官方原文写的是 weekends in full）；
- 规则写成一个具名常量+注释，来源链接写进注释；官方改规则就改这一处（会有一条断言盯着边界时刻）。

### 1.4 设置项（`settings.json`）

| 键 | 类型 | 默认 | 面板文案（zh） | 备注 |
|---|---|---|---|---|
| `thoughtsEnabled` | bool | **false** | 启用念头 | 总开关 |
| `thoughtChance` | number 0–1 | 0.5 | 念头概率 | step 0.05，`zeroLabel: 'off'`；写法与 `dreamChance` 一致（0=永不，1=每次） |
| `thoughtsWindow` | string | `''` | 生效时段（自定义） | 占位 `12:30-14:00`；**留空 = 全天**；`disabledWhen: 'thoughtsOffPeak'`（勾谷时后灰掉） |
| `thoughtsOffPeak` | bool | false | 按 DeepSeek 谷时 | 勾上后改用 1.3 的判定；说明里写清峰时与来源 |
| `thoughtsHolidays` | string | `''` | 法定节假日日期 | 占位 `2026-01-01, 2026-02-17`；仅谷时用；格式错保存时拒收并指出来 |

- 面板新增页签 **「念头」**（第 8 页），顺序放在「基础作息」之后：
  `状态 / 基础作息 / 念头 / 休息与睡眠 / 做梦 / 场景感知 / 对话线索 / 作息提示`。
- 新增 `SETTINGS_RANGES.thoughtChance = [0, 1]`；`NUMBER_KEYS` / `BOOLEAN_KEYS` / `TEXT_LIMIT`（`thoughtsWindow` 120、`thoughtsHolidays` 600）同步登记；
- `Limits` 增加：`thoughtsEnabled`、`thoughtChance`、`thoughtsWindow`、`thoughtsOffPeak`、`thoughtsHolidays`；
- 文本值进 `TEXT_LIMIT` 前压平换行（`pickOne` 已有逻辑）。

### 1.5 念头清单文件：`<dataDir>/rhythm/thoughts.json`

`messages.json` 是固定几句系统文案，念头是一张**用户随意增删的列表**，单放一个文件：

```json
{
  "version": 1,
  "_note": "念头清单：一行一条。抽中时会原样附在搭话唤醒里；空清单等于没有念头。",
  "items": []
}
```

- 缺失时生成一份（空列表），**永不覆盖**用户修改；坏 JSON → 当空表并记一条 warn（同 messages 的做法）；
- 「念头」页签里用多行文本框编辑（一行一条），保存走新面板方法 `thoughts.save`；
- 文本框为空时显示**灰字示例**（placeholder，不落盘）：
  `或许可以去B站逛逛。` / `或许可以画幅画。`
- 限制：**最多 50 条，每条 ≤ 80 字符**；空行忽略、重复行只留第一条；超限/超长保存时拒收并逐条报出；
- `thoughts.ts`（新文件）：`thoughtsPath`、`loadThoughts`、`parseThoughts`（校验+去重）、`saveThoughts`；谷时判定也放这里（`deepSeekOffPeak(now, holidays)`）；`holidays.ts` 若有更合适的位置可挪。

### 1.6 抽签

在世界里（`world.ts`）：

```
pickThought(now, commit): { text, outcome }
  outcome ∈ disabled | empty | out-of-window | skipped | picked
  1. 关 / 清单空 → 直接返回（不掷骰，不记日志）
  2. 时段判定（谷时或自定义；自定义格式坏 → 当不在时段）→ out-of-window
  3. random() >= thoughtChance → skipped
  4. 候选 = items 去掉 state.lastThought；空则退回全部
     idx = floor(random() * 候选.length)；picked
  5. commit 时才写 state.lastThought / state.lastThoughtAt 并 persist
```

- 随机源统一用 `this.opts.random ?? Math.random`（跟做梦同一处注入，测试可定序）；
- 调用点：`nudge()` 里 `pickThought(now, true)` 后把 text 传给 `composeNudge(...)`；`shadowNudge()` 里 `pickThought(now, false)`（不落状态）；
- 日志：只在 `picked` / `skipped` / `out-of-window` 时写一条 info
  `作息:念头` `{ outcome, chance }`（**不写念头原文**，只写下标/或不写下标；调试时 `diag` 里可带原文——文案不是聊天内容，但日志默认更干净）；
- `status.json` 增加 `thoughts: { last: string | null, lastAt: string | null, outcome: 'picked'|'skipped'|null }`（给面板状态页/排查看）；`lastOutcome` 仅上一次搭话的掷骰结果；
- 断言：念头**不参与** `unanswered`、`nudgesToday`、意愿系数、跳过概率的任何计算。

### 1.7 正文里放哪（B 方案，已定）

`nudgeText` 现在的结构是：开场句 → 事实行（channelHint / away / unanswered）→ 引用行（exchange / exchangeBare / quoteSelf）→ 收尾句。
新结构：

```
[14:35] [作息] 安静了约 45 分钟，没有人跟你说话。
你前面说过一句，还没人接。
[12:30] 最后一次对话（微信）：「……」
或许可以去B站逛逛。
想说话就用你平时的方式说一句，想做事就用工具，不想就结束这一轮。
```

- 念头行是**收尾句前单独一行**，原句、无标签、无前缀，前后各一个 `\n`；
- 没抽中时，原文里什么都不多；
- `NudgeLine` 新增 `thought?: string`（以及二·2 的 `recordHint?: string`）。

**超 440 字时的丢弃次序（已定）**：引用 → 念头 → 事实（从后往前丢）；**开场句（含记日志提醒）永不丢**。
实现上把 `nudgeText` 的 `optional` / `quotes` 拆成 `facts`、`quotes`、`thought` 三类分别拼，丢弃循环按上面顺序 pop，不能再靠「谁后 push 谁先丢」。

---

## 二、记日志提醒（record reminder）

### 2.1 缘由

桌宠写日志会越来越偷懒、丢细节（小肥鱼和主人观察到的）。两处出手：

1. **入睡准备**天然适合「睡前回想今天」——直接改默认文案，不加开关；
2. **搭话唤醒**第一句后面加一句提醒——别家桌宠不一定有这毛病，所以**单独开关，默认关**。

### 2.2 入睡准备：改默认文案

`DEFAULT_MESSAGES.zh.bedtime` 改为（维护者给的原文）：

```
[{at}] [作息] 你的眼皮越来越重，该准备睡觉了，想想今天有没有值得记的事还没记。
想说话就用你平时的方式道个晚安，想做事就用工具，不想就结束这一轮。
```

英文对应：

```
[{at}] [rhythm] Your eyelids are getting heavy; it is time to get ready for bed. Think about whether there is anything from today worth noting that you have not written down yet.
Say goodnight in your usual way if you want to talk, do something with your tools, or just end this turn.
```

- **旧默认挂进 `LEGACY_DEFAULTS`**（zh/en 各一条旧 `bedtime` 原文）：没改过文案的老安装升级后自动换成新默认；改过的不动（按现有「一字不差才算出厂」规则）；
- 这次改的是默认值，不碰 `sleep` / `wake` / `woken` / `dream`。

### 2.3 搭话时提醒：开关 + 可编辑句子

| 项 | 值 |
|---|---|
| 设置键 | `recordHint: boolean`，**默认 false**，放「基础作息」页签**末尾**（不放进「念头」页，也不进「作息提示」页） |
| 句子 | 进 `messages.json`：`zh.record` / `en.record`（与五条提示并列的新键，可编辑） |
| 默认 zh | `眼前有要记的就顺手记两句。` |
| 默认 en | `If anything is worth noting, jot it down while it is fresh.` |
| 拼接位置 | 搭话唤醒**第一句后面**，同一行：两种开场（正常 / `quietOnly`）都接 |
| 发生频率 | 开关打开时**每次**搭话唤醒都带（不掷概率） |
| 面板编辑 | 「作息提示」页签多一个文本框（`TEXT_KINDS` 加 `record`），保存走 `text.save` 的新分支；限制：非空、≤300 字（`MESSAGE_WILLING_LIMIT` 同级），**不需要占位符** |

示例（开关开、念头也开）：

```
[14:35] [作息] 安静了约 45 分钟，没有人跟你说话。眼前有要记的就顺手记两句。
你前面说过一句，还没人接。
或许可以去B站逛逛。
想说话就用你平时的方式说一句，想做事就用工具，不想就结束这一轮。
```

- 英文句间留一个空格（`... nobody is talking to you. If anything is worth noting, ...`）；中文直接用句号相连；
- 这一句**属于开场句**，所以不参与 440 字丢弃，也不受「念头」的总开关影响；
- 日志/状态：不新增专门字段（正文里就能看见）；`diag('唤醒')` 可加 `recordHint: true`。

### 2.4 要改的 `messages.ts` 细节

- `RhythmMessages.zh/en` 类型加 `record: string`；`DEFAULT_MESSAGES` 补 zh/en 默认；
- `normalize`：读 `record` 字符串（非空才收，缺了用默认）；旧文件补键循环会自动补上（`for (const [key,value] of Object.entries(DEFAULT_MESSAGES[language]))` 已覆盖）；
- `LEGACY_DEFAULTS`：`bedtime` 原默认值加进 zh/en 的列表；
- `MessagePatch` / `saveTexts`：加 `record?: string`（`text.save` 分支校验后写入）；
- 文案页快照 `messageSnapshot()`：`texts.record`、`defaults.record` 一并给；
- `checkMessage` 不必新增 `HintKind`（`record` 不是时序提示，不需要 `{at}`）；给 `record` 单独用 `checkWillingLine` 同规格校验（非空、≤300）。

---

## 三、改动清单

| 文件 | 改什么 |
|---|---|
| `src/settings.ts` | 新键（thoughts 五项 + recordHint）；`SETTINGS_DEFAULTS`、`SETTINGS_RANGES.thoughtChance`、`NUMBER_KEYS`/`BOOLEAN_KEYS`/`TEXT_LIMIT` |
| `src/thoughts.ts` **新** | 念头清单读写（`thoughtsPath/loadThoughts/parseThoughts/saveThoughts`）、`deepSeekOffPeak(now, holidays)`、节假日解析、限制常量 |
| `src/state.ts` | `RhythmState` 加 `lastThought: string | null`、`lastThoughtAt: string | null`；`loadState` 对缺键补 null；`persist`/`writeStatus` 带上 |
| `src/world.ts` | `Limits` 与 `limits()` 加新字段；`pickThought`；`nudge`/`shadowNudge` 传念头；`composeNudge` 读 `messages.record`；`composeNudge` 拼 `recordHint` 与 `thought`；`panelInvoke` 加 `thoughts.save`；`panelSnapshot` 加 `thoughts`/`paths.thoughts`/`messages.texts.record`；`statusPayload` 加 `thoughts`；`diag`/日志；`readMessages` 类型 |
| `src/model-text.ts` | `NudgeLine` 加 `recordHint?`、`thought?`；开场句拼接提醒句；分 `facts/quotes/thought` 三类，丢弃次序 引用→念头→事实；念头行放收尾句前 |
| `src/messages.ts` | 新 `record` 键（zh/en 默认；归一/保存/补键）；`bedtime` 新默认 + 旧默认挂 `LEGACY_DEFAULTS`；`saveTexts`/`checkRecord` |
| `src/panel-model.ts` | 新页签 `thoughts`（念头）及字段；`nudge` 页签末尾加 `recordHint`；`PanelField` 的 `text()` 支持 `disabledWhen`/`placeholder`（`thoughtsWindow` 需要灰掉） |
| `src/ui-text.ts` | 新页签标题/说明、五个念头设置项文案（zh/en）、`recordHint` 文案、`record` 文案框标签 |
| `src/webui/client.js` | 「念头」页签渲染：设置字段 + 念头清单 textarea（placeholder 灰字示例）+ 保存/提示；「作息提示」页签多一个 record 文本框 |
| `scripts/smoke.mjs` | 见第五节断言 |
| `scripts/check.mjs` | 若新增枚举/键校验（如 `thoughtsHolidays` 格式），加一条 |
| 文档 | `README.md` 设置表（念头/recordHint）、`docs/dev-notes.md`、`docs/testing-plan.md` 版本表、`CHANGELOG.md`、`docs/handoff.md` 第 4.9 节；**市场文案「七页设置面板」→ 八页**（发版时连同截图一起改，`package.json` 两处描述） |

---

## 四、兼容与迁移

- **settings.json**：缺键由 `loadSettings` 自动补默认（`thoughtsEnabled=false`、`recordHint=false`）——老用户升级无感，不突然冒出念头/提醒；
- **messages.json**：`record` 键缺则补默认；`bedtime` 若是一字未改的旧默认 → 换新默认；改过的不动；
- **thoughts.json**：首次启动新建空表；
- **state.json**：缺 `lastThought*` 按 null 处理（不报错、不重置其他状态）；
- `worlds.rhythm` 那套旧宿主配置不受影响（这六个新键不放进高级设置）。

---

## 五、测试（`scripts/smoke.mjs`，假宿主+假时钟）

新增断言（分组，约 25–35 条）：

**念头**
1. 默认 `thoughtsEnabled=false`：正文与原版逐字一致（零回归）；
2. 概率 0 → 永不；概率 1 → 必中（清单非空）；注入 `random` 定序验证 `>= chance` 时 `skipped`、`< chance` 时 `picked`；
3. 只跟搭话唤醒：睡眠/醒来/被吵醒/做梦提示里不出现念头；
4. 时段：留空=全天；`12:30-14:00` 内/外；跨午夜 `22:00-02:00`；多段；格式坏 → 当不在时段（不抛）；
5. DeepSeek 谷时：UTC 周一 01:59 峰 / 02:00 仍峰、04:00 谷；06:00 峰 / 09:59 峰 / 10:00 谷；周六周日全天谷；假日在 `thoughtsHolidays` → 工作日也谷；假日格式不合 → 保存报错；北京时间换算边界（UTC 01:00 = 北京 09:00）；
6. `thoughtsOffPeak=true` 时 `thoughtsWindow` 被忽略（即使窗口内、但峰时也不给念头）；
7. 不连续重复：连续两次 picked 不会同一条；单条清单照常重复；轮空后下一次仍可抽到上一条；
8. 正文位置：念头行在事实/引用之后、收尾句之前；单独一行、无前缀；未抽中时正文完全不含空行；
9. 超 440 字：先丢引用、再丢念头、最后才丢事实；开场句保留；
10. `dryRun`：日志正文带念头，但不改 `state.lastThought`；
11. `thoughts.save`：空行忽略、重复去重、超 50 条/超 80 字拒收；`thoughts.json` 缺失时建空表，永不覆盖；
12. `status.json` 的 `thoughts` 字段；念头不影响 `unanswered` / `nudgesToday`。

**记日志提醒**
13. 默认 `recordHint=false`：搭话正文与原版逐字一致；
14. 打开后：正常开场 + `quietOnly` 开场都在第一句后面接 `record` 句（中文无空格、英文句号后一空格）；只在搭话唤醒出现；
15. `messages.json` 里改/清空 `record`：改了就跟着用；空 → 拒收或回默认（按 `checkWillingLine` 同规格，空拒收）；
16. 新默认 `bedtime`：全新安装（无 messages.json）生成的新默认 = 维护者给的原文；
17. 旧默认升级：一字未改的旧 `bedtime` → 自动换新默认；改过一个字的 → 原样保留；
18. `text.reset` 把 bedtime/record 恢复成新默认；`messageSnapshot` 含 `record`；
19. 念头 + record 同时开：顺序正确（开头句含提醒 → 事实 → 引用 → 念头 → 收尾）。

跑全量：`run.ps1 check.mjs` + `run.ps1 smoke.mjs`（全绿后合入）。

---

## 六、明确不做

- 不改叫醒频率 / 意愿 / 跳过期 / 睡眠窗口的任何判定；
- 念头不翻译、不支持占位符、不自动生成——全部由用户写；
- 不联网查法定节假日表（用户手动填 `thoughtsHolidays`）；
- 不把念头/提醒塞进睡眠、做梦、被吵醒类提示；
- 「念头」不进 `messages.json`（列表结构放 `thoughts.json`）；`record` 进 `messages.json`。

---

## 七、发版清单（1.3.0，待办）

- [x] 本设计实现 + 测试（2026-12-25；`check.mjs` PASS、`smoke.mjs` 744 条全绿）
- [x] P8：`verifySpeakReceipts` 默认改 `false`（见 `docs/p8-receipt-policy.md`）
- [x] 市场文案「七页设置面板」→「八页设置面板（… / 念头 / …）」，`package.json` 两处描述同步（截图待补）
- [x] `CHANGELOG.md`、README 配置表、`docs/handoff.md`、`docs/testing-plan.md`
- [ ] 补念头页截图（离线包已打：`dist/cortico-world-rhythm-1.3.0-offline.zip`，实机跑周期中）
- [x] 装进 Coopanion（2026-12-25 15:37，1.3.0，启动验证通过）
- [ ] 真机行为验证 + 发版（npm + GitHub Release + `[sync]`）
