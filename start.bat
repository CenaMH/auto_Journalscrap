@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion

cd /d "%~dp0"

echo ============================================================
echo   اجرای سامانه پایش مرورهای نظام‌مند پزشکی
echo ============================================================
echo.

if not exist "node_modules" (
    echo [خطا] وابستگی‌ها نصب نشده‌اند. ابتدا فایل install.bat را اجرا کنید.
    pause
    exit /b 1
)

if not exist ".env" (
    if exist ".env.example" (
        copy ".env.example" ".env" >nul
    )
)

if not exist "data" mkdir data
if not exist "logs" mkdir logs
if not exist "backups" mkdir backups

if exist "data\monitor.pid" (
    set /p OLD_PID=<data\monitor.pid
    tasklist /FI "PID eq !OLD_PID!" 2>nul | find "!OLD_PID!" >nul
    if !errorlevel! equ 0 (
        echo [هشدار] یک نمونه فعال از سامانه با PID=!OLD_PID! در حال اجرا است.
        echo برای جلوگیری از اجرای هم‌زمان دو زمان‌بند، ابتدا stop.bat را اجرا کنید.
        pause
        exit /b 1
    ) else (
        del /f /q "data\monitor.pid" >nul 2>nul
    )
)

set NODE_ENV=production
if not defined PORT set PORT=3000

echo نشانی داشبورد محلی: http://127.0.0.1:%PORT%
echo بستن مرورگر باعث توقف پایش نمی‌شود؛ برای توقف ایمن از stop.bat یا Ctrl+C استفاده کنید.
echo.

powershell -NoProfile -Command "$p = Start-Process -FilePath 'npx' -ArgumentList 'tsx','server.ts' -NoNewWindow -PassThru; Set-Content -Path 'data\monitor.pid' -Value $p.Id; $p.WaitForExit()"

if exist "data\monitor.pid" del /f /q "data\monitor.pid" >nul 2>nul
pause
