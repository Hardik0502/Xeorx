@echo off
cd /d "%~dp0"
:loop
echo [%date% %time%] Starting Yash Xerox Windows Printer Agent...
node src/index.js
echo [%date% %time%] Agent exited with code %ERRORLEVEL%. Restarting in 5 seconds...
timeout /t 5 /nobreak > nul
goto loop
