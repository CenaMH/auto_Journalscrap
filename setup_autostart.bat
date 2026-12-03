@echo off
chcp 65001 >nul
setlocal

cd /d "%~dp0"
set TASK_NAME=SystematicReviewMonitorAutoStart
set SCRIPT_PATH=%~dp0start.bat

echo در حال ثبت اجرای خودکار سامانه در Windows Task Scheduler هنگام ورود کاربر...

schtasks /Create /TN "%TASK_NAME%" /TR "\"%SCRIPT_PATH%\"" /SC ONLOGON /RL LIMITED /F
if %errorlevel% neq 0 (
    echo [خطا] ثبت کار زمان‌بندی‌شده ناموفق بود. در صورت نیاز با دسترسی Administrator اجرا کنید.
    pause
    exit /b 1
)

echo [موفق] اجرای خودکار هنگام ورود به ویندوز با نام %TASK_NAME% ثبت شد.
echo برای حذف این قابلیت، فایل remove_autostart.bat را اجرا کنید.
pause
exit /b 0
