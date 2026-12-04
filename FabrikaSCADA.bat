@echo off
chcp 65001 >nul
echo ====================================
echo   Fabrika SCADA Merkezi (tek exe)
echo   runtime\node.exe launcher\server.js
echo ====================================

:baslat
"%~dp0runtime\node.exe" "%~dp0launcher\server.js"
if %ERRORLEVEL%==100 (
  echo [guncelleme] Uygulama yeniden baslatiliyor...
  goto baslat
)
echo [kapanis] SCADA merkezi durduruldu.
pause
