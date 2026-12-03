@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion

cd /d "%~dp0"

echo در حال توقف ایمن سامانه پایش مرورهای نظام‌مند پزشکی...

if exist "data\monitor.pid" (
    set /p TARGET_PID=<data\monitor.pid
    taskkill /PID !TARGET_PID! /T /F >nul 2>nul
    del /f /q "data\monitor.pid" >nul 2>nul
    echo سامانه (PID=!TARGET_PID!) با موفقیت متوقف شد.
) else (
    echo فایل قفل پردازش (data\monitor.pid) یافت نشد؛ سامانه در حال اجرا نیست.
)

pause
exit /b 0
