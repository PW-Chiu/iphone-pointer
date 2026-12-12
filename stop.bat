@echo off
curl -s -m 5 -X POST -H "X-Ptr-Quit: 1" http://127.0.0.1:3001/api/quit >nul 2>&1
if %errorlevel%==0 (echo iPhone Pointer stopped.) else (echo iPhone Pointer is not running.)
timeout /t 2 >nul
