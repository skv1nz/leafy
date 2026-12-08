@echo off
chcp 65001 >nul
title Leafy - обновление сборки
set "PATH=C:\Users\Sergey\.deepai-code\tools\node;%PATH%"
cd /d "%~dp0.."
if not exist "node_modules\vite\bin\vite.js" ( echo Нет зависимостей: npm install & pause & exit /b 1 )
echo Собираю веб-часть...
node "node_modules\vite\bin\vite.js" build
if errorlevel 1 ( echo Сборка не удалась & pause & exit /b 1 )
echo Копирую в приложение...
copy /y "desktop\app\main.js" "desktop\Leafy\resources\app\main.js" >nul
copy /y "desktop\app\preload.js" "desktop\Leafy\resources\app\preload.js" >nul
copy /y "desktop\app\package.json" "desktop\Leafy\resources\app\package.json" >nul
copy /y "desktop\app\icon.png" "desktop\Leafy\resources\app\icon.png" >nul
copy /y "desktop\app\icon.ico" "desktop\Leafy\resources\app\icon.ico" >nul
robocopy "dist" "desktop\Leafy\resources\app\web" /MIR /NJH /NJS /NDL /NC /NS >nul
if errorlevel 8 ( echo Не удалось скопировать файлы & pause & exit /b 1 )
echo Готово. Запускай desktop\Leafy\Leafy.exe
pause
