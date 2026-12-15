@echo off
REM ============================================================================
REM schedule-btc-watch.bat - installs a Windows scheduled task that runs
REM btc_watch.php every 5 minutes, so pending BTC payments are confirmed from
REM the blockchain automatically (even if the buyer closes the browser).
REM ============================================================================
setlocal

REM ---- self-elevate (once; fltmc = reliable admin check) ---------------------
>nul 2>&1 fltmc
if %errorlevel% neq 0 (
    if /i "%~1"=="-elevated" (
        echo.
        echo ERROR: elevation failed. Right-click this .bat and choose
        echo        "Run as administrator" instead of double-clicking.
        pause
        exit /b 1
    )
    echo Requesting administrator rights...
    powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -ArgumentList '-elevated' -Verb RunAs"
    exit /b
)
cd /d "%~dp0"

set "TASKNAME=Bazaar BTC Watch"
set "PHP=C:\xampp\php\php.exe"
set "WATCH=C:\xampp\htdocs\bazaar\btc_watch.php"

if not exist "%PHP%" ( echo ERROR: %PHP% not found & pause & exit /b 1 )
if not exist "%WATCH%" ( echo ERROR: %WATCH% not found & pause & exit /b 1 )

echo Testing the watcher once before scheduling...
"%PHP%" "%WATCH%"
if errorlevel 1 (
    echo ERROR: btc_watch.php exited with an error - task NOT scheduled.
    pause
    exit /b 1
)

echo.
echo Creating scheduled task "%TASKNAME%" (every 5 minutes)...
schtasks /create /f /tn "%TASKNAME%" /tr "\"%PHP%\" \"%WATCH%\"" /sc minute /mo 5 /ru SYSTEM
if errorlevel 1 (
    echo ERROR: schtasks failed.
    pause
    exit /b 1
)

echo.
echo ============================================================
echo  Done. The task runs every 5 minutes as SYSTEM:
echo    %PHP% %WATCH%
echo  Test run:  schtasks /run /tn "%TASKNAME%"
echo  Stop:      schtasks /delete /tn "%TASKNAME%" /f
echo ============================================================
pause
