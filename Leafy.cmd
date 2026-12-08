@echo off
chcp 65001 >nul
title Leafy
set "PATH=C:\Users\Sergey\.deepai-code\tools\node;%PATH%"
cd /d "%~dp0"

if not exist "node_modules\vite\bin\vite.js" (
  echo Зависимости не установлены. Выполните один раз: npm install
  pause
  exit /b 1
)

if not "%LEEFY_NO_BROWSER%"=="1" (
  start "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process 'http://localhost:5173/'"
)

echo Leafy запускается: http://localhost:5173/
echo Закрыть — Ctrl+C или закрыть это окно.
echo.
node "node_modules\vite\bin\vite.js" --port 5173
pause
