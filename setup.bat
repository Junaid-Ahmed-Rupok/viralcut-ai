@echo off
setlocal
cd /d "%~dp0"
echo.
echo  ViralCut AI setup
echo  =================
echo.

rem 1. Python 3.12 (the version every required package supports)
set "PY="
py -3.12 --version >nul 2>&1 && set "PY=py -3.12"
if not defined PY (
  python --version 2>nul | findstr /r "3\.12\." >nul && set "PY=python"
)
if not defined PY (
  echo  Python 3.12 was not found.
  echo  Install it from https://www.python.org/downloads/ and tick "Add python.exe to PATH",
  echo  then run setup.bat again.
  pause
  exit /b 1
)
echo  Found Python: %PY%

rem 2. A private environment for ViralCut's packages
if not exist ".venv\Scripts\python.exe" (
  echo  Creating the Python environment...
  %PY% -m venv .venv || goto :fail
)
echo  Installing packages (this downloads about 400 MB the first time)...
".venv\Scripts\python.exe" -m pip install --upgrade pip >nul
".venv\Scripts\python.exe" -m pip install -r backend\requirements.lock.txt || goto :fail

rem 3. FFmpeg is installed separately (see README and LICENSES.md)
where ffmpeg >nul 2>&1
if errorlevel 1 (
  echo.
  echo  FFmpeg was not found. Install it with:
  echo      winget install Gyan.FFmpeg
  echo  then close and reopen this window. ViralCut will remind you on its setup page.
)

rem 4. The interface is already built in frontend\out. Rebuild only if it is missing and Node.js exists.
if not exist "frontend\out\index.html" (
  where npm >nul 2>&1 && (
    echo  Building the interface...
    pushd frontend && call npm ci && call npm run build && popd
  )
)

echo.
echo  Setup finished. Double-click start.bat to open ViralCut.
pause
exit /b 0

:fail
echo.
echo  Setup stopped because a step failed. Check your internet connection and run setup.bat again.
pause
exit /b 1
