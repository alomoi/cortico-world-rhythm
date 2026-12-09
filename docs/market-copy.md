# 市场文案草稿（1.3.0 待发）

> 用途：`package.json` → `cortico.locales.zh/en`。
> 卡片上显示的是**第一段**，所以第一段要能独立成句；后面几行只在详情页看到。
> 支持 Markdown；图片只认 https，写了会进详情页图廊。

## 中文

```markdown
让桌宠有自己的生活节律：白天安静一阵会主动来搭话，夜里会睡、会做梦，被吵醒还有点起床气。插件只负责时机和事实，说什么、说不说，都由桌宠自己决定。

- **会自己找过来**：安静一段时间后轻轻唤醒桌宠，告诉它「安静了多久」「上次搭话有没有被接」——说不说、说什么，由它自己定。一段安静里唤醒几次、一天几次都能设，间隔还会随机浮动一点，不会每次都落在同一分钟。
- **真的会睡**：上床预告 → 入睡宽限期（可以道个晚安）→ 睡着 → 该醒了，每一段都能调，还能各自往后浮动几分钟。
- **会做梦**：睡眠中按概率做梦，梦由桌宠自己写进小本本，醒来再决定跟不跟你说。
- **不是话痨**：主动搭话没人接，下次间隔就变稀（1.5 倍递增，封顶 8 小时）；你一开口立刻恢复，睡一觉回落一半。
- **会看场合**：唤醒前查一眼锁屏与键鼠空闲，把「ta 不在电脑前」写进提示，而不是对着黑屏自言自语。
- **引用有门槛**：默认只信桌宠对话窗口；微信、QQ 这类渠道要在「对话线索」页登记，填了对方账号 id 才引用原话。
- **能被排障**：出问题时打开诊断，会留下只含决策、不含聊天正文的日志。

七页设置面板（状态 / 基础作息 / 休息与睡眠 / 做梦 / 场景感知 / 对话线索 / 作息提示），保存后即时生效。不联网，只写自己的数据目录。
```

## English

```markdown
Give your desktop pet a daily rhythm: after a quiet stretch it comes over to talk, at night it sleeps and dreams, and it is a little grumpy when woken up. The plugin only supplies timing and facts — whether to speak, and what to say, is the pet's own call.

- **Reaches out on its own**: after a quiet stretch it nudges the pet awake with the facts — how long it has been quiet, whether the last attempt got an answer. Whether to speak, and what to say, is still the pet's call. How often per quiet stretch and per day are both configurable, and the interval jitters a little so it never lands on the same minute.
- **A real night**: bedtime notice → a grace period to say goodnight → asleep → wake up. Every step is adjustable and can drift a few minutes later.
- **Dreams**: rolled by chance during sleep, written down by the pet in its own notebook, remembered or not when it wakes.
- **Not clingy**: unanswered outreach spaces out (1.5× each time, capped at 8 hours); the moment you speak it recovers, and a night's sleep halves it.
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
