@echo off
setlocal

echo ============================================
echo  C++ Trader (web) - Windows installer
echo ============================================
echo.

REM Always run from this script's own folder -- npm needs the root
REM package.json (with the "build" script), not whatever directory the
REM console happened to be open in.
cd /d "%~dp0"
if not exist "packages\shared\package.json" (
    echo ERROR: This script must live in the trader folder that contains
    echo        the "packages" folder. Re-extract webtrader.zip whole and
    echo        run install.bat from that folder.
    pause
    exit /b 1
)

where node >nul 2>nul
if errorlevel 1 (
    echo ERROR: Node.js was not found on PATH.
    echo Install Node.js 20 or newer from https://nodejs.org/ and re-run this script.
    pause
    exit /b 1
)

echo Node.js found:
node --version
echo.

echo Installing dependencies for every package (this downloads a real,
echo self-contained Postgres binary too -- first run may take a few
echo minutes depending on your connection)...
echo.
call npm install
if errorlevel 1 (
    echo.
    echo ERROR: npm install failed. See the output above for details.
    pause
    exit /b 1
)

echo.
echo Building every package...
call npm run build
if errorlevel 1 (
    echo.
    echo ERROR: build failed. See the output above for details.
    pause
    exit /b 1
)

echo.
echo ============================================
echo  Install complete. Run run.bat to start the app.
echo ============================================
pause
