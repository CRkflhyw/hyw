@echo off
rem 开机常驻：成绩服务（8090）+ 端口分流器（25567）。
rem 由 Windows 计划任务 "hyw-public-server" 在开机时拉起；进程挂了等 5 秒自动重来。
rem 日志写在 server\public.log（已 gitignore）。
chcp 65001 >nul
cd /d "%~dp0.."
:loop
echo [%date% %time%] start node server\public.mjs>> server\public.log
"%ProgramFiles%\nodejs\node.exe" server\public.mjs >> server\public.log 2>&1
echo [%date% %time%] node exited: %errorlevel%>> server\public.log
ping -n 6 127.0.0.1 >nul
goto loop
