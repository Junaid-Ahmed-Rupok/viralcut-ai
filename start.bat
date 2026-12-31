@echo off
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo ViralCut is not set up yet. Double-click setup.bat first.
  pause
  exit /b 1
)
echo Starting ViralCut AI. Your browser will open in a moment.
echo Keep this window open while you use ViralCut. Close it to stop the app.
".venv\Scripts\python.exe" backend\run.py
pause
