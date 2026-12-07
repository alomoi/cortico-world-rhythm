# 作息（Rhythm）离线安装脚本 for Windows PowerShell 5.1
# 用法：右键 → 使用 PowerShell 运行；或在控制台里
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
#
# 注意：全程用 -LiteralPath / 直接拼字符串，不做通配符展开——
# 路径里带 [ ] * ? 这类字符时，PowerShell 5.1 的 -Path 会当成通配符而找不到文件。

$ErrorActionPreference = 'Stop'

function Read-Pause {
  param([string]$Text = '按回车退出')
  try { Read-Host $Text | Out-Null } catch { }
}

$here = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -LiteralPath $MyInvocation.MyCommand.Path -Parent }

$app = Join-Path $env:LOCALAPPDATA 'Programs\Coopanion'
$exe = Join-Path $app 'Coopanion.exe'
if (-not (Test-Path -LiteralPath $exe)) {
  Write-Host "[X] 没找到 Coopanion：$app" -ForegroundColor Red
  Write-Host '    先把 Coopanion 装好，再把本脚本放到正确的位置。'
  Read-Pause
  exit 1
}

$tgz = Join-Path $here 'cortico-world-rhythm-1.2.0-offline.tgz'
if (-not (Test-Path -LiteralPath $tgz)) {
  Write-Host "[X] 没找到安装包：$tgz" -ForegroundColor Red
  Write-Host '    tgz 和脚本要放在同一个文件夹里。'
  Read-Pause
  exit 1
}

# Coopanion 开着的时候 node_modules 会被占用，先提醒退出
$running = @(Get-Process -Name 'Coopanion' -ErrorAction SilentlyContinue)
if ($running.Count -gt 0) {
  Write-Host '[!] Coopanion 正在运行，文件可能被占用。' -ForegroundColor Yellow
  Write-Host '    请先退出 Coopanion（托盘图标右键 → 退出），再重新运行本脚本。'
  Read-Pause
  exit 1
}

$ext = Join-Path $app 'data\extensions'
$store = Join-Path $app 'data\pnpm\store\v11'
$pnpm = Join-Path $app 'resources\app\node_modules\pnpm\bin\pnpm.cjs'
if (-not (Test-Path -LiteralPath $pnpm)) {
  Write-Host "[X] 没找到 Coopanion 自带的 pnpm：$pnpm" -ForegroundColor Red
  Write-Host '    这个版本的 Coopanion 可能太旧，先升级客户端。'
  Read-Pause
  exit 1
}

$env:ELECTRON_RUN_AS_NODE = '1'

Write-Host ''
Write-Host '正在把「作息」装进 Coopanion…'
Write-Host "  安装包：$tgz"
Write-Host "  目标目录：$ext"
Write-Host ''

# 参数逐个加引号：路径里有空格也不会被拆开
$proc = Start-Process -FilePath $exe -ArgumentList @(
  "`"$pnpm`"", 'add', "`"$tgz`"",
  '--ignore-workspace', '--store-dir', "`"$store`"", '--config.minimumReleaseAge=0'
) -NoNewWindow -Wait -PassThru

if ($proc.ExitCode -ne 0) {
  Write-Host ''
  Write-Host "[X] 安装失败（退出码 $($proc.ExitCode)）。把上面的输出发给我看看。" -ForegroundColor Red
  Read-Pause
  exit $proc.ExitCode
}

Write-Host ''
Write-Host '[OK] 装好了。' -ForegroundColor Green
Write-Host '  1. 打开 Coopanion → 左侧「World 扩展」'
Write-Host '  2. 找到「作息」，把开关打开'
Write-Host '  3. 如果它之前就在跑，切换一下开关或重启一次应用'
Write-Host '  设置会从旧版本的配置里自动搬过来。'
Read-Pause
