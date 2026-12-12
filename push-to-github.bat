@echo off
setlocal
cd /d %~dp0

echo ============================================
echo  c++traderonline - commit and push to GitHub
echo ============================================
echo.

rem One-time git identity for this repo (skipped if already set)
git config user.name >nul 2>&1
if errorlevel 1 (
    git config user.name "JJustis"
    git config user.email "JJustis@users.noreply.github.com"
)

rem Stage everything not ignored (.gitignore keeps out node_modules,
rem dist, .agent kit, secrets files)
git add -A

set "MSG="
set /p MSG=Commit message (Enter for default): 
if "%MSG%"=="" set "MSG=Update c++traderonline"

git commit -m "%MSG%"
if errorlevel 1 (
    echo Nothing new to commit -- pushing any earlier commits.
)

rem Add the remote once
git remote get-url origin >nul 2>&1
if errorlevel 1 git remote add origin https://github.com/JJustis/webtrader.git

echo.
echo Paste your GitHub personal access token (ghp_...). It is used for
echo this push only and is NOT saved to disk or into the repo.
set "TOKEN="
set /p TOKEN=Token: 
if "%TOKEN%"=="" (
    echo No token entered -- cannot push.
    pause
    exit /b 1
)

echo.
echo Pushing to github.com/JJustis/webtrader ...
git push https://JJustis:%TOKEN%@github.com/JJustis/webtrader.git main
if errorlevel 1 (
    echo.
    echo Push failed. If it says the remote has work you do not have
    echo ^(e.g. a README created with the repo^), run:
    echo     git push https://JJustis:YOURTOKEN@github.com/JJustis/webtrader.git main --force
    pause
    exit /b 1
)

echo.
echo ============================================
echo  Done. Do not reuse that token forever --
echo  rotate it at github.com settings if it
echo  has been shared anywhere.
echo ============================================
pause
