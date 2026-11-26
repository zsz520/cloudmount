@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul
rem 默认使用国内镜像；海外网络请先执行 set USE_CN_MIRROR=0
if not defined USE_CN_MIRROR set USE_CN_MIRROR=1
set NPM_REG=
if "%USE_CN_MIRROR%"=="1" set "ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/"
if "%USE_CN_MIRROR%"=="1" set "NPM_REG=--registry=https://registry.npmmirror.com"
if not exist node_modules call npm install %NPM_REG% --no-fund --no-audit
if not exist vendor\rclone.exe call node scripts\fetch-deps.js
call npx electron .
