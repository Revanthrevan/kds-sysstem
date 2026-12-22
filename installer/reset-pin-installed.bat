@echo off
title Smash Board - reset the Admin PIN
cd /d "%~dp0"
set "DATA_DIR=%ProgramData%\SmashBoard"
echo Reset the Admin PIN
set /p NEW_PIN=New Admin PIN (4 to 8 digits): 
node.exe --no-warnings reset-pin.js
pause
