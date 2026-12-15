@echo off
powershell.exe -NoProfile -STA -File "%~dp0scripts\open-tapnote.ps1"
if errorlevel 1 pause
