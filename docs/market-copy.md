# 市场文案草稿（1.3.0 待发）

> 用途：`package.json` → `cortico.locales.zh/en`。
> 卡片上显示的是**第一段**，所以第一段要能独立成句；后面几行只在详情页看到。
> 支持 Markdown；图片只认 https，写了会进详情页图廊。

## 中文

```markdown
让桌宠有自己的生活节律：白天安静一阵会主动来搭话，夜里会睡、会做梦，被吵醒还有点起床气。插件只给时机和事实，说什么、说不说，都由桌宠自己决定。

- **会主动找你**：安静一段时间后轻轻唤醒桌宠，告诉它「安静了多久」「上次搭话有没有被接」——说什么、做什么、说不说，由它自己决定。
- **会休息和睡觉**：上床预告 → 入睡准备（道晚安、给正在做的事情收尾）→ 睡着 → 该醒了。周期可浮动，不会像个闹钟一样每天都是相同时间。
- **会做梦**：睡眠中按概率做梦，梦由桌宠自己写进小本本，醒来再决定跟不跟你说。
- **不是话痨**：主动搭话没人接，下次间隔就变稀；你一开口立刻恢复，睡一觉回落一半。
- **会看场合**：唤醒前查一眼锁屏与键鼠空闲，把「ta 不在电脑前」写进提示，而不是对着黑屏自言自语。
- **引用有门槛**：默认只信桌宠对话窗口；微信、QQ 这类渠道要在「对话线索」页登记，填了对方账号 id 才引用原话。
- **能被排障**：出问题时打开诊断，会留下只含决策、不含聊天正文的日志。

七页设置面板（状态 / 基础作息 / 休息与睡眠 / 做梦 / 场景感知 / 对话线索 / 作息提示），保存后即时生效。不联网，只写自己的数据目录。
```

## English

```markdown
Give your desktop pet a daily rhythm: it comes over after a quiet stretch, sleeps and dreams at night, and gets a little grumpy when woken up. The plugin only supplies timing and facts — what to say is up to the pet.

- **Reaches out by itself**: after a quiet stretch it wakes the pet gently and tells it how long things have been quiet and whether the last attempt got an answer — what to say, what to do, and whether to speak at all are the pet's own call.
- **Rests and sleeps**: bedtime notice → getting ready (say goodnight, wrap up whatever it is doing) → asleep → waking up. The cycle drifts a little, so it is not the same minute every day like an alarm clock.
- **Dreams**: rolled by chance during sleep, written down by the pet in its own notebook, remembered or not when it wakes.
- **Not clingy**: when outreach goes unanswered the next attempt comes later; the moment you speak it recovers, and a night's sleep halves it.
- **Reads the room**: before waking the pet it checks the lock screen and idle time, so it knows you are away instead of talking to a dark screen.
- **Quotes are opt-in**: only the pet's own conversation window is trusted by default; other channels must be listed on the "conversation clues" page, and their sender id filled in, before their words are quoted.
- **Debuggable**: turn on diagnostics and you get decision-only logs without any chat text.

Seven-page settings panel (status / rhythm / rest & sleep / dreams / awareness / conversation clues / prompts), applied instantly. No network calls; it writes only to its own data directory.
```

## 待办

- [ ] 文案定稿后写进 `package.json` 的 `cortico.locales`
- [ ] 截图放 `screenshots/`，同时写进 `cortico.screenshots` 与简介末尾（https 直链）
- [ ] 截图前清理页面上的示例数据（`test-bot`、临时渠道名）
- [ ] 与下一个正式版本一起发，不单独发版
