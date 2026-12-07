@echo off
setlocal enabledelayedexpansion
cd /d "D:\workspace\canver-quant"

rem ---------------------------------------------------------------------------
rem 2026-12-04 rewrite. Two traps this script must avoid:
rem  1) Port 3000 is held by another project (Multi-Space-Rag's Vite).
rem  2) That Vite dev server answers HTTP 200 on EVERY path (SPA fallback),
rem     so a status-code health check said "already running" and opened the
rem     wrong app. We now verify the RESPONSE BODY (our JSON has "category"),
rem     not the status code.
rem Also: if the candidate port is taken by something that is NOT us, fall
rem through to the next port instead of dying with EADDRINUSE.
rem ---------------------------------------------------------------------------

if not "%PORT%"=="" goto haveport

for %%P in (3100 3101 3102 3200) do (
  call :probe %%P
  if "!RESULT!"=="ours" ( set "PORT=%%P" & goto open )
  if "!RESULT!"=="free" ( set "PORT=%%P" & goto start )
)
echo [ERROR] ports 3100/3101/3102/3200 are all taken by other applications.
pause
exit /b 1

:haveport
call :probe %PORT%
if "!RESULT!"=="ours" goto open
if "!RESULT!"=="busy" (
  echo [ERROR] port %PORT% is taken by another application ^(not canver-quant^).
  echo         Run this script without PORT to auto-pick, or set PORT=3101.
  pause
  exit /b 1
)
goto start

:open
echo [canver-quant] already running on %PORT% - opening browser...
start http://localhost:%PORT%
exit /b 0

:start
if not exist "node_modules\.bin\tsx.cmd" (
  echo [ERROR] node_modules not found. Run "npm install" first.
  pause
  exit /b 1
)

echo [canver-quant] starting server on port %PORT% ...
start "" cmd /c "timeout /t 6 >nul & start http://localhost:%PORT%"

echo [canver-quant] url: http://localhost:%PORT%
echo Keep this window open. Close it or press Ctrl+C to stop the server.
echo.
call "node_modules\.bin\tsx.cmd" server.ts
echo.
echo [canver-quant] server stopped.
pause
exit /b 0

rem ---------------------------------------------------------------------------
rem :probe <port>  ->  RESULT = ours | free | busy
rem   ours : something answers /api/ashare/instruments with our JSON shape
rem   free : nothing is LISTENING on that port
rem   busy : port is listening but it is not us
rem ---------------------------------------------------------------------------
:probe
set "PROBE=%TEMP%\cq_probe_%~1.txt"
set "RESULT=busy"
del "%PROBE%" >nul 2>&1
curl -s -m 3 -o "%PROBE%" "http://localhost:%~1/api/ashare/instruments" >nul 2>&1
if exist "%PROBE%" (
  findstr /C:category "%PROBE%" >nul 2>&1
  if not errorlevel 1 set "RESULT=ours"
  del "%PROBE%" >nul 2>&1
)
if "!RESULT!"=="ours" exit /b 0
netstat -ano | findstr ":%~1 " | findstr "LISTENING" >nul 2>&1
if errorlevel 1 set "RESULT=free"
exit /b 0
