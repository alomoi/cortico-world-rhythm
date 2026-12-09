# 从离线包装的，怎么换成市场版

适用情形：当初用 `*-offline.zip` 装过（`data/extensions/package.json` 里写的是
`"cortico-world-rhythm": "file:...tgz"`），现在想在市场里直接更新，却看到
**「本机链接不能切换 npm 版本」** / *Local links cannot switch npm versions*。

## 为什么

市场认「本机链接」（`file:` / `link:`）等于开发者自己挂的源码，**不敢替你换成 npm 版本**，
怕把你正在改的目录顶掉。所以按钮是灰的、悬停只给一句解释，不是坏了。

想让它由市场管，就得先让这条 `file:` 依赖从 `data/extensions/package.json` 里消失。

## 会丢什么、不会丢什么

| | 会不会丢 |
|---|---|
| 作息自己的数据 `data/home/<bot>/data/rhythm/`（设置、状态、提示文案、诊断） | **不会**，卸载不碰 bot 数据目录 |
| 桌宠的小本本、记忆 | **不会** |
| `worlds.rhythm` 那一段旧配置（1.2.0 起已不是主存储） | 可能在卸载时被清掉，重装后由 `settings.json` 接管 |
| 扩展注册本身 | 会重来一次，装完重启就好 |

保险起见，动手前把 `data/home/<bot>/data/rhythm/` 整个复制一份到桌面。

## 做法 A：在界面里卸了重装（推荐）

1. 关掉其它正在跑的窗口，打开 Coopanion；
2. 设置 → World 扩展：把「作息」**停用**（启用状态下不允许卸载）；
3. 同一页点「卸载」——这一步执行的是 `pnpm remove cortico-world-rhythm`，那条 `file:` 依赖随之消失；
4. 重启 Coopanion（扩展模块不会热替换）；
5. 打开市场，搜「作息」或 `cortico-world-rhythm`，装最新版；
6. 再重启一次，回到 World 扩展页**启用**，睡觉时段等设置在「作息 → 休息与睡眠」里核对一遍。

## 做法 B：只改依赖，不动界面（改动更小，但要手动）

1. 完全退出 Coopanion；
2. 打开 `data/extensions/package.json`，删掉这一行：
   ```json
   "cortico-world-rhythm": "file:D:/.../cortico-world-rhythm-1.2.2.tgz",
   ```
   （注意它上一行末尾的逗号要跟着处理，改完保持合法 JSON）；
3. 删掉目录 `data/extensions/node_modules/cortico-world-rhythm`；
4. 启动 Coopanion → 市场里它会显示「安装」→ 装最新版 → 按提示重启；
5. 启用，核对设置。

`worlds.rhythm` 的旧配置会被原样保留（做法 B 不经过卸载流程）。

## 装完怎么确认

- World 扩展页：`cortico-world-rhythm` 的版本是市场最新版，状态「已加载」；
- 「作息 → 状态」页能看到今日唤醒次数与下次计划；
- `data/home/<bot>/data/rhythm/status.json` 里的 `version` 与新装版本一致。

## 实测（2026-12-09）

一条真实的机器按「做法 A」走过一遍：停用 → 卸载 → 重启 → 市场装 1.2.2 → 重启 → 启用。
结果是**设置、状态、提示文案全在**，`data/rhythm/` 一个文件没少，装完直接按原来的节奏跑。
`worlds.rhythm` 那段旧配置被卸载流程清掉了，但因为 1.2.0 起主存储已经是 `data/rhythm/settings.json`，无感。

## 以后

一旦换成市场版，之后就在市场里点「更新」，不用再碰离线包。
离线包只留给装不了网的机器。
