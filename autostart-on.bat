@echo off
set "S=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\iPhone Pointer.vbs"
> "%S%" echo CreateObject("WScript.Shell").Run """%~dp0start-background.vbs""", 0, False
echo Autostart ON: iPhone Pointer will run in the background every time you log in.
wscript "%~dp0start-background.vbs"
echo Started now as well.
pause
