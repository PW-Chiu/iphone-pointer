@echo off
chcp 65001 >nul
title iPhone Pointer
cd /d "%~dp0"
if not exist node_modules (
  echo Installing packages...
  call npm.cmd install
)
echo iPhone Pointer is running. Keep this window open. Close it to stop.
node server.js
pause
