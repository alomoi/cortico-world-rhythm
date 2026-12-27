# 作息（Rhythm）离线安装包 · 1.3.2

给不方便联网的环境用：不需要 npm，不需要联网，装完重启 Coopanion 就生效。

## 包里有什么

```
cortico-world-rhythm-1.3.2-offline.tgz   插件本体
install.bat                              Windows 双击安装
install.ps1                              PowerShell 安装（备用）
README.md                                本文件
```

## 安装

1. **先退出 Coopanion**（右下角托盘图标右键 → 退出；任务栏也要确认没有残留）。
2. 把整个文件夹解压到任意位置（**路径里有空格、中文、方括号都可以**）。
3. 双击 `install.bat`；看到 `[OK] 装好了` 就好。
   - 也可以右键 `install.ps1` →「使用 PowerShell 运行」。
4. 重新打开 Coopanion → 左侧「World 扩展」→ 找到「作息」→ 打开开关。
5. 如果它之前已经在跑，切换一下开关或重启一次应用即可。

## 从旧版本升级

- **旧版本（市场版 1.1.x / 1.2.x / 旧离线包）**：直接跑本安装包就会替换成 1.3.2，不需要先卸载。
- **设置会自己搬**：1.1.x 的值写在 `config.json` 的 `worlds.rhythm` 里，1.2.0 起第一次启动会把它们搬进
  `data\rhythm\settings.json`，并记在 `diagnostics.json` 的 `settings.migrated` 里。1.3.0 新增的键自动补默认值
  （念头、记日志提醒默认关，不会自己开口）。
- **旧文案不会丢**：`data\rhythm\messages.json` 里你改过的句子都保留，只补上新增的键（1.3.0 补上 `record`；
  没改过的旧 `bedtime` 默认句会自动升级成带「值得记的事」的新句）。
- 1.3.0 起「发送回执核对」默认关闭（不再默认读 Core 的 `session-main.jsonl`）；需要的话在
  控制台的「配置 → 高级设置」里打开「发送回执核对」（它住在宿主配置 `worlds.rhythm.verifySpeakReceipts`；
  写进 `data\rhythm\settings.json` 不会生效）。
- 旧键 `backoffAfter` / `backoffFactor` 留着无害，不生效。

## 卸载

在控制台「World 扩展」里关掉「作息」，然后删掉：

```
%LOCALAPPDATA%\Programs\Coopanion\data\extensions\node_modules\cortico-world-rhythm
```

顺手把 `data\extensions\package.json` 里 `cortico-world-rhythm` 那一行删掉即可。
运行数据在 `data\home\<bot>\data\rhythm\`，想彻底清干净再删那个目录。

## 说明

- 装包不需要联网：tgz 就在同目录，pnpm 用 Coopanion 自带的那份。
- 运行数据在 `<bot>\data\rhythm\`（设置、状态、公开状态、诊断、消息、念头清单 `thoughts.json`、渠道表 `channels.json`）与桌宠工作区的 `partner\dreams.md`。
- 作者：大肥鱼；fork 自 `cortico-world-selftalk@0.2.2`（MIT）。
