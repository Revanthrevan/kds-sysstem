@echo off
cd /d "%~dp0"
echo Reset the Admin PIN
set /p NEWPIN=New Admin PIN (4 to 8 digits): 
node --experimental-sqlite --no-warnings reset-pin.js %NEWPIN%
pause
