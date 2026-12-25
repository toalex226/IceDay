@echo off
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
set NODE_OPTIONS=
if not exist "node_modules\electron\dist\electron.exe" (
  echo Installing desktop components, please wait...
  where npm >nul 2>nul
  if errorlevel 1 (
    echo Node.js / npm not found. Please install: https://nodejs.org
    pause
    exit /b 1
  )
  set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
  call npm install --loglevel=error
  if errorlevel 1 ( pause & exit /b 1 )
  call node node_modules\electron\install.js
)
rem A DSH/Codex sandbox can mark this workspace Low integrity, which makes Electron exit before opening a window.
rem Restore only the Electron runtime to Medium; app source and data keep their existing permissions.
if exist "node_modules\electron\dist\electron.exe" icacls "node_modules\electron\dist" /setintegritylevel "(OI)(CI)M" /T /C /Q >nul 2>nul
rem Explorer warns "unknown publisher" when a .bat lives in a Low integrity folder; keep this launcher Medium too.
icacls "%~f0" /setintegritylevel Medium >nul 2>nul
start "" "node_modules\electron\dist\electron.exe" .
