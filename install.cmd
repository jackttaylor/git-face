@echo off
setlocal
rem Git Face installer for Windows: makes `git open` work from any repository.
rem Double-click this file, or run install.cmd from Command Prompt or PowerShell.

where node >nul 2>nul
if errorlevel 1 (
  echo Git Face needs Node.js 18 or newer, and "node" was not found.
  echo Install the LTS version from https://nodejs.org then open a NEW terminal and run this again.
  goto :fail
)
for /f "tokens=1 delims=." %%v in ('node -p "process.versions.node"') do set NODE_MAJOR=%%v
if %NODE_MAJOR% LSS 18 (
  echo Git Face needs Node.js 18 or newer. You have:
  node -v
  goto :fail
)
where git >nul 2>nul
if errorlevel 1 (
  echo Git was not found. Install Git for Windows from https://git-scm.com then run this again.
  goto :fail
)

echo Installing the git-open command with npm...
call npm install -g "%~dp0."
if errorlevel 1 goto :fail

echo.
echo Done. Open a NEW terminal, cd into any git repository and run:  git open
echo (If you move this folder, run install.cmd again.)
if "%~1"=="" pause
exit /b 0

:fail
echo.
echo Installation did not finish.
if "%~1"=="" pause
exit /b 1
