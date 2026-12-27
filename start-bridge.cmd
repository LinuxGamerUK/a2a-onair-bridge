@echo off
setlocal
set HERE=%~dp0
set NODE=
where node >nul 2>nul && set NODE=node
if not defined NODE if exist "%ProgramFiles%\nodejs\node.exe" set NODE=%ProgramFiles%\nodejs\node.exe
if not defined NODE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set NODE=%LOCALAPPDATA%\Programs\nodejs\node.exe
if not defined NODE (
  echo node.exe not found on PATH. Install Node.js 20 or newer and retry.
  pause
  exit /b 1
)
pushd "%HERE%"
"%NODE%" bridge.js
popd
endlocal
