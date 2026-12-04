@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem Klasordeki node.exe varsa onu kullan (kurulum gerekmez), yoksa sistemde kurulu olani.
if exist "runtime\node.exe" (
  "runtime\node.exe" server.js
) else (
  node server.js
)
pause
