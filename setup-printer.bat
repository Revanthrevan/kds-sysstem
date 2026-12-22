@echo off
title Smash Board - printer setup
cd /d "%~dp0"
rem Adding a printer needs administrator rights: ask once, then continue in the new window.
net session >nul 2>nul
if errorlevel 1 (
  set "SB_SELF=%~f0"
  powershell -NoProfile -Command "Start-Process -FilePath $env:SB_SELF -Verb RunAs"
  exit /b
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-printer.ps1"
pause
