@echo off
title Sora AI Local - Asistente Personal
cd /d "%~dp0"

echo ==========================================================
echo              SORA AI LOCAL - ASISTENTE PERSONAL
echo ==========================================================

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0iniciar_sora.ps1"

pause

