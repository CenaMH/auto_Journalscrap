@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion

echo ============================================================
echo   نصب سامانه پایش مرورهای نظام‌مند پزشکی
echo   Medical Systematic Review Monitoring System - Installer
echo ============================================================
echo.

where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [خطا] Node.js روی این سیستم نصب نیست.
    echo لطفاً Node.js نسخه 22 یا بالاتر را از https://nodejs.org نصب کرده و دوباره تلاش کنید.
    pause
    exit /b 1
)

for /f "tokens=1 delims=." %%v in ('node -v') do set NODE_MAJOR=%%v
set NODE_MAJOR=%NODE_MAJOR:v=%
if %NODE_MAJOR% LSS 22 (
    echo [خطا] نسخه Node.js شما قدیمی است. نسخه 22 یا بالاتر مورد نیاز است.
    node -v
    pause
    exit /b 1
)

echo [1/4] بررسی نسخه Node.js موفق بود:
node -v
echo.

echo [2/4] در حال نصب وابستگی‌ها (npm install)...
call npm install
if %errorlevel% neq 0 (
    echo [خطا] نصب وابستگی‌ها با مشکل مواجه شد. اتصال اینترنت را بررسی کنید.
    pause
    exit /b 1
)
echo.

echo [3/4] در حال آماده‌سازی فایل تنظیمات و پوشه‌های محلی...
if not exist ".env" (
    copy ".env.example" ".env" >nul
    echo فایل .env از روی .env.example ایجاد شد.
) else (
    echo فایل .env از قبل وجود دارد و حفظ شد.
)

if not exist "data" mkdir data
if not exist "logs" mkdir logs
if not exist "backups" mkdir backups

echo [4/4] ساخت نسخه تولید رابط کاربری و مقداردهی اولیه پایگاه داده SQLite...
call npm run build
if %errorlevel% neq 0 (
    echo [خطا] ساخت رابط کاربری با خطا مواجه شد.
    pause
    exit /b 1
)

node -e "const fs=require('fs'); const path=require('path'); fs.mkdirSync(path.resolve('data'),{recursive:true});"
if %errorlevel% neq 0 (
    echo [خطا] ایجاد پوشه پایگاه داده ناموفق بود.
    pause
    exit /b 1
)

echo.
echo ============================================================
echo   نصب با موفقیت کامل شد!
echo   برای اجرای سامانه، فایل start.bat را اجرا کنید.
echo ============================================================
pause
exit /b 0
