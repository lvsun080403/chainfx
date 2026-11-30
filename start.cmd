@echo off
chcp 65001 >nul
cd /d "%~dp0"

set PORT=8123
echo ============================================
echo   Y-draw Engine Replica  (node-based audio-visual)
echo   Serving on http://127.0.0.1:%PORT%/
echo   Browser opens automatically. Close this window to stop.
echo ============================================
echo.

where python >nul 2>nul
if %errorlevel%==0 (
  python serve.py %PORT%
  goto :eof
)

where py >nul 2>nul
if %errorlevel%==0 (
  py serve.py %PORT%
  goto :eof
)

where node >nul 2>nul
if %errorlevel%==0 (
  echo Python not found, falling back to npx serve.
  npx --yes serve -l %PORT% .
  goto :eof
)

echo Need python / py / node. Install Python 3 and retry.
pause
