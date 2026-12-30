@echo off
setlocal

REM Restart the trader: closes the running API server and frontend
REM windows, waits for the ports to free, then starts run.bat (which
REM boots the freshly built code).
cd /d "%~dp0"

echo ============================================
echo  C++ Trader (web) - restarting
echo ============================================
echo.

echo Closing the running API server and frontend windows...
taskkill /fi "WINDOWTITLE eq C++ Trader - API Server*" >nul 2>&1
taskkill /fi "WINDOWTITLE eq C++ Trader - Frontend*" >nul 2>&1

REM Give them a moment, then make sure the ports are actually free --
REM if something still listens (a crashed window, an orphaned node),
REM stop it by image name. Only kills node.exe instances whose command
REM line mentions this app's dist or vite path.
set tries=0
:waitports
timeout /t 2 /nobreak >nul
curl -s -o nul http://127.0.0.1:3737/api/health >nul 2>&1
if not errorlevel 1 (
    set /a tries=tries+1
    if %tries% lss 10 goto waitports
    echo API port 3737 still busy - stopping node processes for this app...
    powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"name='node.exe'\" | Where-Object { $_.CommandLine -match 'devMain\.js|vite --port 5173' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"
    timeout /t 3 /nobreak >nul
)
echo Ports are free (or will be re-checked by run.bat).

echo.
echo Starting fresh with the new build...
call run.bat

endlocal
