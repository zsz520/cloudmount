@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul
title CloudMount Builder

echo.
echo  ===============================================
echo     CloudMount Builder  -  Windows x64 Installer
echo  ===============================================
echo.

where node >nul 2>nul
if errorlevel 1 goto :nonode

if not defined USE_CN_MIRROR set USE_CN_MIRROR=1
set NPM_REG=
if "%USE_CN_MIRROR%"=="1" set "ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/"
if "%USE_CN_MIRROR%"=="1" set "ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/"
if "%USE_CN_MIRROR%"=="1" set "NPM_REG=--registry=https://registry.npmmirror.com"

echo [1/4] Installing dependencies ...
call npm install %NPM_REG% --no-fund --no-audit
if errorlevel 1 goto :fail

echo.
echo [2/4] Downloading rclone and WinFsp ...
call node scripts\fetch-deps.js
if errorlevel 1 goto :fail

echo.
echo [3/4] Preparing build tools (winCodeSign) ...
call node scripts\prepare-wincodesign.js
if errorlevel 1 goto :fail

echo.
echo [4/4] Building installer ...
if exist dist\win-unpacked rmdir /s /q dist\win-unpacked >nul 2>nul
if exist dist\win-unpacked goto :locked
call npx electron-builder --win nsis --x64
if errorlevel 1 goto :fail

echo.
echo  BUILD SUCCEEDED. Installer is in the "dist" folder:
dir /b dist\*.exe
start "" explorer "%~dp0dist"
pause
exit /b 0

:locked
echo [ERROR] Cannot clean dist\win-unpacked. A file in it is in use.
echo         Exit CloudMount if it is running from the dist folder (tray icon - Exit),
echo         close any window showing that folder, then run build.bat again.
pause
exit /b 1

:nonode
echo [ERROR] Node.js not found. Please install Node.js 18+ from https://nodejs.org/
pause
exit /b 1

:fail
echo.
echo [FAILED] Build did not complete. See the messages above, or README.md (FAQ).
pause
exit /b 1
