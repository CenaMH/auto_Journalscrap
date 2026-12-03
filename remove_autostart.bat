@echo off
chcp 65001 >nul
setlocal

set TASK_NAME=SystematicReviewMonitorAutoStart

echo در حال حذف تنظیمات اجرای خودکار (%TASK_NAME%)...

schtasks /Delete /TN "%TASK_NAME%" /F
if %errorlevel% neq 0 (
    echo [اطلاع] کار زمان‌بندی‌شده %TASK_NAME% یافت نشد یا قبلاً حذف شده است.
    pause
    exit /b 0
)

echo [موفق] اجرای خودکار سامانه با موفقیت حذف شد.
pause
exit /b 0
