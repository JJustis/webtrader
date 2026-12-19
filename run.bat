@echo off
setlocal

REM Always run from this script's own folder.
cd /d "%~dp0"
if not exist "packages\shared\package.json" (
    echo ERROR: This script must live in the trader folder that contains
    echo        the "packages" folder. Re-extract webtrader.zip whole and
    echo        run run.bat from that folder.
    pause
    exit /b 1
)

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
start "C++ Trader - API Server" cmd /k "cd /d %~dp0packages\api-server && set ALLOW_LIVE_TRADING=1 && node dist\devMain.js"

echo Waiting for the API server (Postgres can take ~15 seconds on the first run)...
set tries=0
:waitapi
timeout /t 2 /nobreak >nul
curl -s -o nul http://127.0.0.1:3737/api/health
if not errorlevel 1 goto apiready
set /a tries=tries+1
if %tries% lss 30 goto waitapi
echo WARNING: the API server did not answer yet - check the "API Server" window for the error.
goto startfrontend
:apiready
echo API server is up.

:startfrontend
echo Starting the frontend dev server in a new window...
start "C++ Trader - Frontend" cmd /k "cd /d %~dp0packages\frontend && npx vite --port 5173 --strictPort"

echo Waiting for the frontend...
set tries=0
:waitweb
timeout /t 1 /nobreak >nul
curl -k -s -o nul https://127.0.0.1:5173/c++traderonline/
if not errorlevel 1 goto webready
set /a tries=tries+1
if %tries% lss 30 goto waitweb
echo WARNING: the frontend did not answer yet - check the "Frontend" window for the error.
goto done
:webready
echo Frontend is up - opening it in your browser...
start "" "https://secupgrade.com/c++traderonline/"

:done
echo.
echo ============================================
echo  Open:  https://secupgrade.com/c++traderonline/
echo  Direct Vite HTTPS: https://secupgrade.com:5173/c++traderonline/
echo.
echo  Use localhost (or this PC's LAN IP) in the
echo  browser. Do NOT type 0.0.0.0 - browsers do
echo  not open that address. The server itself
echo  listens on 0.0.0.0, so other devices can
echo  use https://YOUR-LAN-IP:5173/c++traderonline/
echo.
echo  The backend also serves the built app at:
echo  http://localhost:3737
echo.
echo  Close both windows to stop the app.
echo ============================================
pause
