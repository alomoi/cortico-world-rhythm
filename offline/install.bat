@echo off
setlocal
title 作息（Rhythm）离线安装

set "APP=%LOCALAPPDATA%\Programs\Coopanion"
if not exist "%APP%\Coopanion.exe" (
  echo [X] 没找到 Coopanion：%APP%
  echo     先装好 Coopanion，再把本脚本放到正确的位置。
  pause
  exit /b 1
)

set "TGZ=%~dp0cortico-world-rhythm-1.2.2-offline.tgz"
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
set "TARGET=%EXT%\node_modules\cortico-world-rhythm\package.json"
set "ELECTRON_RUN_AS_NODE=1"
rem store 目录版本号不一定是 v11：有就用，没有就让 pnpm 用自己的默认仓库
set "STOREARG=--store-dir ""%STORE%"""
if not exist "%STORE%" set "STOREARG="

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

rem 关键：必须在这个目录里跑 pnpm，否则装到当前目录去、插件的目录一点没变。
pushd "%EXT%" || ( echo [X] 进不去 %EXT% & pause & exit /b 1 )
"%APP%\Coopanion.exe" "%PNPM%" add "%TGZ%" --ignore-workspace %STOREARG% --config.minimumReleaseAge=0
set "CODE=%ERRORLEVEL%"
popd

if not "%CODE%"=="0" (
  echo.
  echo [X] 安装失败（退出码 %CODE%）。把上面的输出发给我看看。
  pause
  exit /b 1
)

rem 装完核对一次版本：装错了宁可当场报错，也不要让人以为成功。
for /f "usebackq delims=" %%v in (`powershell -NoProfile -Command "try { (Get-Content -LiteralPath '%TARGET%' -Raw -Encoding UTF8 | ConvertFrom-Json).version } catch { 'unknown' }"`) do set "VER=%%v"
echo.
echo   已安装版本：%VER%
if not "%VER%"=="1.2.0" (
  echo [X] 版本不对，还是 %VER%。请把上面的输出发给我看看。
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
