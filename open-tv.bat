@echo off
rem Opens the customer TV page full-screen in Chrome or Edge with sound allowed WITHOUT pressing anything.
rem Use this only when the TV is a monitor plugged into a Windows PC. Usage: open-tv.bat [address]   (default: this PC)
set "ADDR=%~1"
if "%ADDR%"=="" set "ADDR=localhost:3100"
set "BR="
for %%P in ("%ProgramFiles%\Google\Chrome\Application\chrome.exe" "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" "%LocalAppData%\Google\Chrome\Application\chrome.exe" "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe") do if exist %%P if not defined BR set "BR=%%~P"
if not defined BR ( echo Chrome or Edge was not found. & pause & exit /b 1 )
start "" "%BR%" --kiosk --autoplay-policy=no-user-gesture-required --user-data-dir="%LocalAppData%\SmashBoardTV" --no-first-run --disable-features=Translate http://%ADDR%/display
