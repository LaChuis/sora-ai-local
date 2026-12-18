@echo off
title Sora AI Local - Asistente Personal
cd /d "%~dp0"

if exist "%~dp0frontend-pet\node_modules\electron\dist\electron.exe" (
    start "" /d "%~dp0frontend-pet" "%~dp0frontend-pet\node_modules\electron\dist\electron.exe" .
    exit /b 0
)

wscript.exe //nologo "%~dp0iniciar_sora_silencioso.vbs"
exit /b 0
