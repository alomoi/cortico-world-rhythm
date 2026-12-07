@echo off
setlocal
title 作息（Rhythm）离线安装

set "APP=%LOCALAPPDATA%\Programs\Coopanion"
if not exist "%APP%\Coopanion.exe" (
  echo [X] 没找到 Coopanion：%APP%
  echo     先把 Coopanion 装好，再把本脚本放到正确的位置。
  pause
  exit /b 1
)

set "TGZ=%~dp0cortico-world-rhythm-1.2.0-offline.tgz"
if not exist "%TGZ%" (
  echo [X] 没找到安装包：%TGZ%
  echo     tgz 和脚本要放在同一个文件夹里。
  pause
  exit /b 1
)

tasklist /fi "imagename eq Coopanion.exe" | find /i "Coopanion.exe" >nul
if not errorlevel 1 (
  echo [!] Coopanion 正在运行，文件可能被占用。
  echo     请先退出 Coopanion（托盘图标右键 → 退出），再重新运行本脚本。
  pause
  exit /b 1
)

set "EXT=%APP%\data\extensions"
set "STORE=%APP%\data\pnpm\store\v11"
set "PNPM=%APP%\resources\app\node_modules\pnpm\bin\pnpm.cjs"
set "ELECTRON_RUN_AS_NODE=1"

if not exist "%PNPM%" (
  echo [X] 没找到 Coopanion 自带的 pnpm：%PNPM%
  echo     这个版本的 Coopanion 可能太旧，先升级客户端。
  pause
  exit /b 1
)

echo.
echo 正在把「作息」装进 Coopanion…
echo   安装包：%TGZ%
echo   目标目录：%EXT%
echo.

"%APP%\Coopanion.exe" "%PNPM%" add "%TGZ%" --ignore-workspace --store-dir "%STORE%" --config.minimumReleaseAge=0
if errorlevel 1 (
  echo.
  echo [X] 安装失败。把上面的输出发给我看看。
  pause
  exit /b 1
)

echo.
echo [OK] 装好了。
echo   1. 打开 Coopanion → 左侧「World 扩展」
echo   2. 找到「作息」，把开关打开
echo   3. 如果它之前就在跑，切换一下开关或重启一次应用
echo   设置会从旧版本的配置里自动搬过来。
echo.
pause
