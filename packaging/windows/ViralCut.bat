@echo off
rem ViralCut AI, ready-to-use Windows version. Double-click this file to start.
setlocal
cd /d "%~dp0"
title ViralCut AI

if not exist "python\python.exe" (
  echo  This folder is incomplete: the "python" folder is missing.
  echo  Unzip the whole ViralCut-AI-Windows.zip again, then double-click ViralCut.bat.
  pause
  exit /b 1
)

rem First start: FFmpeg (needed to read and write video) and an optional desktop shortcut.
powershell -NoProfile -ExecutionPolicy Bypass -File "tools\first-run.ps1"
if errorlevel 2 (
  pause
  exit /b 1
)

echo.
echo  Starting ViralCut AI. Your browser will open in a moment.
echo  Keep this window open while you use ViralCut. Close it to stop the app.
echo.
"python\python.exe" -X utf8 backend\run.py
if errorlevel 1 pause
