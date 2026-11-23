@echo off
setlocal enableextensions
cd /d "%~dp0"

echo ===============================================================
echo  DirNavigator - build dist (runtime files only)
echo  Dir: %CD%
echo ===============================================================

where node >nul 2>nul
if errorlevel 1 (echo [x] node not found. Install Node.js LTS: https://nodejs.org/ & exit /b 1)

node --version
echo.

node "tools\pack.js"
set "CODE=%ERRORLEVEL%"

echo.
if "%CODE%"=="0" (echo [OK] dist is ready. Pack it with uTools dev tools.) else (echo [x] pack check failed, exit code %CODE%.)
echo.
if /i not "%~1"=="-nopause" pause
exit /b %CODE%
