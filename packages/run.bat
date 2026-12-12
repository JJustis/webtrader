@echo off
setlocal

echo ============================================
echo  C++ Trader (web) - starting
echo ============================================
echo.

if not exist "packages\api-server\dist\devMain.js" (
    echo ERROR: Build output not found. Run install.bat first.
    pause
    exit /b 1
)

echo Starting the API server (embedded Postgres + backend) in a new window...
start "C++ Trader - API Server" cmd /k "cd /d %~dp0packages\api-server && node dist\devMain.js"

echo Waiting a few seconds for the API server to come up...
timeout /t 5 /nobreak >nul

echo Starting the frontend dev server in a new window...
start "C++ Trader - Frontend" cmd /k "cd /d %~dp0packages\frontend && npx vite"

echo.
echo ============================================
echo  Two windows just opened:
echo    - "C++ Trader - API Server"  (backend + database)
echo    - "C++ Trader - Frontend"    (web UI)
echo.
echo  Once the Frontend window shows a "Local:" URL
echo  (usually http://localhost:5173), open it in your browser.
echo.
echo  Close both windows to stop the app.
echo ============================================
pause
