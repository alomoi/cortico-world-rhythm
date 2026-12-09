# 1.2.0 全量测试：过程记录与发现

测试环境：本机 Coopanion（开发测试用），插件 `cortico-world-rhythm@1.2.0`（本地 tgz）。
纪律：每轮只改一个变量；证据取 `debug.log` / `status.json` / `state.json` / 面板 / 桌宠自己的 `workspace/log/`。

## 已覆盖

| 编号 | 结论 | 证据 |
| --- | --- | --- |
| A1-1 | 本地包装得上，`World` 启动后 `status.json` 立刻被写（version 1.2.0） | `status.json` mtime 与重启时间一致 |
| A1-2 | `check.mjs` PASS（manifest / dry mount / describe.json） | 终端输出 |
| A1-3 | `smoke.mjs` 627 条全绿 | 终端输出 |
| A1-5 | 面板八个分页都能画出来，无前端报错 | 干净 `--user-data-dir` 窗口实测 |
| A3-1 | `quietMinutes: 2` + `repeat: 2` → 约每 2 分钟一条 `rhythm.nudge`，`lastOutcome: delivered` | 14:52:28 / 14:54:34 / 14:56:39 / 15:05:34 连续四轮 |
| A3-2 | 间隔带浮动，实际 125–126 秒（基准 120 秒，`jitter: 0.2`） | 同上时间差 |
| A3-5（部分） | 意愿关闭时 `factor` 恒为 1 | `唤醒 {"round":N,"factor":1}` |
| A3-12（部分） | 「手动唤醒」按钮会先弹确认框，未确认不发 | 点击后日志无新增轮次 |
| A8-5 | **未登记渠道不点名、不引原文**：微信消息在 `引用` 里 `named:false, quoted:false` | `引用 {... "named":false ...}` |
| A5（反向） | 没有真人说话时不会误判「被吵醒」 | `wokeCount` 始终 0 |

## 发现

### F1（已修）启动时若「上一夜没收尾」且当前不在窗口内，夜晚状态会一直挂着

- 现象：`state.json` / `status.json` 里 `sleep.nightKey` 还是 `2026-12-06`、`asleepAt` 是昨晚 22:27、`wakeHintSent: false`，而现在是白天、`phase: null`。
- 原因：`start()` 只处理「重启时正好在睡眠窗口内」这一种（`Rhythm/src/world.ts:589`），不在窗口内时既不收尾也不清理，`leaveWindow()` 自然也没机会跑（它只在「窗口内→窗口外」的跳变里被调用）。
- 影响：① 状态页/`status.json` 会显示一个「还没醒」的夜晚，读者会误以为它一直在睡；② 那一夜的「该醒了」被静默丢掉（人早就醒了，不发是对的，但应该记一笔）。
- 建议修法：`start()` 里若 `state.sleep.nightKey` 存在且当前不在任何窗口内，**静默收尾**（清空夜晚状态、`wakeHintSent` 不补发），日志写 `作息:上一夜已过，静默收尾`。

### F2 控制台消息不算「人」的动作（设计如此，但影响测试手段）

- `console.message` 由 console World 以 `origin: 'internal'` 写入（`resources/app/build/cortico/src/worlds/console/world.ts:487`），而 `isPersonActivity` 只认 `origin === 'external'`。
- 结论：在「控制台对话」里打字**永远不会**被作息当成有人说话（不会清零意愿、不算吵醒、不进引用）。这是对的——控制台是操作员通道，不是主人。
- 影响：本鱼不能用控制台扮演「人」，必须借桌宠气泡（`desktop-pet.message`）或真实微信/QQ。

### F3 桌宠气泡从本鱼这边够不到

- 桌宠窗口是全屏透明覆盖层（`GetWindowRect` = `0,0 1918x923`，`WS_EX_LAYERED`），气泡输入框在 `127.0.0.1:7797/pet` 那个页面里。
- 用浏览器另开一个 `7797/pet` 只会变成 watcher（`server.ts:245`：桌宠窗口在线时，非窗口来源的 `role=pet` 只读），发不出消息。
- 结论：气泡里的「人」只能由主人本人操作，或者等真微信消息。

## 已验证（继续）

| 编号 | 结论 | 证据 |
| --- | --- | --- |
| A4-1 | 三段提示各一条、顺序正确：15:22 `bedtime` → 15:24 `sleep`（宽限 2 分钟）→ 15:40 `wake` | `debug.log` 三条 `提示`，各一条；`status.sleep` 醒来后自动清空 |
| A4-1（补充） | 入睡宽限期就是「预告 → 正式入睡」之间那 2 分钟，与设置一致 | 15:22:04 与 15:24:04 相差 120 秒 |
| A9-1 | 手改 `messages.json` 后**不重启**即生效：把 `sleep` 段改成带「测试标记A9」的文案，下一夜的「睡着了」用的就是新文案 | 15:47 的提示正文含该标记 |
| A6-1 | `dreamChance: 1` + 够长的窗口 → 入睡后按计划做梦，日志 `做梦 {"type":"猫"}` + `提示 {kind:"dream"}` | 16:20:04 入睡，16:28:04 做梦 |
| A6-5 | 自定义梦境类型 `猫,云朵` 生效，实际抽到「猫」 | 同上 |
| A6-6 | 桌宠真的把梦写进了 `partner/dreams.md`：`## 2026-12-07 周一 16:28 · 猫…` | 该文件 16:28 更新，正文是它自己写的 |
| A10-2 | `status.sleep.phase` 在宽限期为 `bedtime`、正式入睡后为 `asleep`、窗口外为 `null`；`asleepAt` 同步 | 15:24 与 15:47 两次读 `status.json` |

## 观察

### F4（已修）睡眠窗口太短时，做梦被静默跳过——现在会记日志

- `Rhythm/src/world.ts:1545`：`if (duration <= limits.dreamAfterMinutes + 60) return;`
- 也就是说窗口时长必须**大于** `dreamAfterMinutes + 60` 分钟才可能做梦；本鱼用 18 分钟的测试窗口 + `dreamAfterMinutes: 0`，条件不满足 → `dreamPlan: null`，且**没有任何日志**。
- 设计上合理（梦要留出醒来前的余量），但静默跳过会让排障者以为「做梦坏了」。建议补一句 `作息:窗口太短，今夜不做梦` 的日志。

### F5（已修）面板 `0–600`、引擎 `10–720`

- `src/panel-model.ts:195` 面板范围是 0–600；`src/world.ts:1033` 引擎是 `numberIn(s.dreamAfterMinutes, 60, 10, 720)`，**最小值 10**。
- 现象：填 0 或 1，静默变成 10，面板回读才显示 10；填 0 的人会以为「入睡就能做梦」。
- 建议：面板最小值改成 10（与引擎一致），或引擎放宽到 0 并在 0 时理解为「入睡即刻」。

### F6（已修）`diagnostics.json` 里带了桌宠自己上一句话的原文

- `diagnostics.json` 的 `state.lastSaid.text` 是「在的,我...你先看看,我现在就出门。」这样一整句。
- 文件头注释承诺「不含聊天正文、不含主人说的话」——主人的话确实没有（`userName` 也不在里面），但**桌宠自己的话**带出去了。
- 影响：用户按「导出诊断」把文件发出来时，这一句会一起发出去。建议导出时只留 `{at, channel, length}`，或者干脆不给 `lastSaid`。

### F7（已修）入睡后 30 分钟内的第一次打扰也不计数

- `Rhythm/src/world.ts:1646`：`if (countedAt > 0 && latest.at - previous < gapMs) return;`，而 `countedAt` 在入睡时被设成 `asleepAt`（`world.ts:1467`）。
- 实测：16:20 入睡 → 16:44 有人在气泡说话（24 分钟）→ **不计**；16:58 又说一次（距上一次 14 分钟）→ 仍**不计**；`wokeCount` 恒为 0，`lastActivitySeen` 却被刷新，于是每次说话都把「30 分钟静默」重新推后。
- 两种读法：
  1. 现在的实现（「距上一次有人说话满 30 分钟才算新的一次」）——第一次被吵醒必须发生在入睡 30 分钟之后；
  2. 更贴近直觉的（「睡着之后的第一次打扰就算第 1 次，之后 30 分钟内的合并」）——只需把 `countedAt` 的初值当成「不计」，第一次直接算。
- 影响：如果主人在宠物刚睡着 10 分钟就来搭话，现在的实现会说「这夜 0 次被吵醒」，与「只要是用户唤醒的都算」有出入。**这条需要你定**。

## 第二轮（改完 F1/F7 之后）

| 编号 | 结论 | 证据 |
| --- | --- | --- |
| F7 修复后 | 刚睡着就有人说话**算第 1 次**被吵醒，同一场打扰不再累加 | 17:51 入睡、17:55 气泡说话 → `wokeCount: 1`、`提示 {kind:"woken"}`；17:56 再说一句仍为 1 |
| A5-1 | 吵醒会同时：计数 +1、记 `lastWokeBy`、发一条 `woken` 提示 | 同上 |
| A5-2 | 30 分钟内的后续消息合并为同一场 | 17:56 未再计数 |
| A7-2 | 键鼠空闲探测生效：`探测 {"locked":false,"idleSeconds":202.36}` | 18:00 的唤醒日志 |
| A7-1 | 空闲事实写进正文：「电脑已经 3 分钟没动过了，ta或许不在电脑前。」 | 17:59 的唤醒正文 |
| A8-2 | 对话窗口（默认可信 + 有 id）：对方那句 + 它自己那句一起引 | 正文第 8–9 行 |
| A11-1 | 旧 `worlds.rhythm` 的值会搬进 `settings.json`，并记在 `diagnostics.settings.migrated` | 迁移后 `quietMinutes 33` / `dailyCap 6` / `sleepWindow 23:10-07:40` / `wakeGapMinutes 25` 全部到位；`migrated` 列出这 5 个键 |
| A11-4 | 旧键 `backoffAfter` / `backoffFactor` 留在配置里不报错、不生效 | 迁移后无 `problems` |
| A12-3 | `settings.json` 写成半截 JSON：插件不崩，`diagnostics.settings.problems` 记录原因，退回旧配置继续跑 | 重启后仍能出 `status.json`，`quiet 33`（来自旧段） |
| A4 收尾 | 把 `sleepWindow` 清空后立即补发「该醒了」，并清空夜晚状态 | 17:57 的 `wake` 提示 |
| A10-4 | 跨日重置：`state.json` 里 `dayKey` 落后一天 + 9 次唤醒 → 重启后 `nudgesToday` 归零 | 重启后 `dayKey 2026-12-07`、计数从 0 重新累加 |

## 测试方法上的坑

- **运行中改 `state.json` 会被覆盖**：`stop()` 里 `persist()` 把内存里的状态写回去，注入的值活不过一次重启。要注入状态只能先停掉 World（或用 smoke 的假宿主）。
- 触发「有人说话」只有两条路：Coopanion 主窗口「对话」页（= `desktop-pet.message`）或真实微信/QQ。控制台通道（console）是 `internal`，**永远不算人**。

## 真机反馈（2026-12-09）

### F8（已修）手动唤醒不探测锁屏，用的是 60 秒缓存

- 现象：宿主机锁屏后用 frp 点「手动唤醒」，提示文里没有「屏幕锁着」。
- 原因：`panelInvoke('nudge.now')` 直接把 `this.presenceCache?.presence` 传给 `nudge()`——最多 60 秒前的值，没缓存时干脆是 `undefined`。
- 修法：`currentPresence(fresh = true)` 强制探一次；手动唤醒改走它。顺带提醒：`awayIdleProbe`（Add-Type 全量探针）在锁屏机器上首次编译常超 2 秒超时，会退回 unknown——只想要锁屏结论时别开它。

### F9（已修）睡眠时段的「起止浮动」只浮动了一半

- 现象：22:00 整点就显示「准备睡觉（入睡宽限期）」并进入睡眠阶段，而提示要等浮动结束才发。
- 原因：`currentWindow()` 用 `window.start` 原值判定进入，只把「终点」加了 `sleepShift(...,'wake')`；起点浮动只作用于提示与正式入睡。
- 修法：新增 `sleepWindowBounds()`——起点、终点都按夜间固定水印往后挪（至少留 10 分钟，否则不浮动）；`currentWindow()`、`enterWindow()`、`status.sleep.window/endsAt`、小灯的「到几点」全部改用它。

### 观察（待定）四次唤醒「未被回复」但意愿没涨

- 结算规则（`settleAttempt()`）：只有**这一轮它真的对外说了话**（`spoke` / `spokeSince`）、且不是回话、且回执没全失败、且没人回应，才 `unanswered += 1`。
- 若它每次只 `end_turn`（日志 `结算开始 {"spoke":false,...}`），意愿保持 1，四级情绪自然不会出现——设计如此，但副作用是：**只要它不开口，意愿永远不增长，全靠 `dailyCap` 兜底**。
- 需要真机 `debug.log` 里那四轮的 `结算开始` 一行来确认 `spoke` 到底是 false 还是 true。
