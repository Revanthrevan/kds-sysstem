@echo off
title Smash Board
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install Node 24 from https://nodejs.org then run this again.
  pause & exit /b 1
)
rem Port for the screens. Port 3000 is taken by another program on this PC, so we use 3100. Change the number here if 3100 is also busy.
set HTTP_PORT=3100
rem Older Node 22 versions (22.5 to 22.12) only have the database after this switch; newer ones simply accept it.
start "" http://localhost:%HTTP_PORT%
node --experimental-sqlite --no-warnings server.js
pause
