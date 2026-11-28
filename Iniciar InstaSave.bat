@echo off
title InstaSave
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Necesitas Node.js instalado para usar InstaSave.
  echo  Descargalo gratis en: https://nodejs.org
  echo.
  pause
  exit /b 1
)

node server.js
echo.
echo  El servidor se ha cerrado.
pause
