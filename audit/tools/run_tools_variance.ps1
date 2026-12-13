# Fase 5: tres ejecuciones independientes de la sonda de tool calling.
# Uso: powershell -ExecutionPolicy Bypass -File audit\tools\run_tools_variance.ps1
$ErrorActionPreference = 'Continue'
$env:PYTHONIOENCODING = 'utf-8'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Set-Location $root

$py = Join-Path $root '.venv\Scripts\python.exe'

& $py audit\tools\warm_ollama.py --timeout 400
for ($i = 1; $i -le 3; $i++) {
    Write-Output "=== tools run $i ==="
    & $py audit\tools\run_ai_audit.py --only tools --timeout 3600
    Copy-Item audit\reports\fase3\tool_calling.json "audit\reports\fase3\tool_calling_run$i.json" -Force
}

$env:PYTHONPATH = Join-Path $root 'audit\tools'
& $py audit\tools\ai\summarize_tools_variance.py

& $py audit\tools\run_ai_audit.py --only tokens --timeout 300
Write-Output "=== tools variance done ==="
