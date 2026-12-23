@echo off
setlocal
cd /d "%~dp0nuvio-addon"
if errorlevel 1 exit /b 1
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22 ou plus recent est necessaire.
  echo Installez-le depuis https://nodejs.org puis relancez ce fichier.
  pause
  exit /b 1
)
node app.mjs
if errorlevel 1 pause
