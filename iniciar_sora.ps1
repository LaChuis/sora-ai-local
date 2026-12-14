# =====================================================================
#  Sora AI Local - Lanzador Silencioso de Escritorio (PowerShell)
#  Abre únicamente la aplicación Electron; esta inicia Ollama y Python
#  en segundo plano sin ventanas CMD visibles.
# =====================================================================

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ProjectRoot

Get-Process -Name electron -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

$electronExe = Join-Path $ProjectRoot "frontend-pet\node_modules\electron\dist\electron.exe"
if (-not (Test-Path $electronExe)) {
    Write-Error "No se encontró Electron en frontend-pet\node_modules. Ejecuta 'npm install' en frontend-pet."
    exit 1
}

Start-Process -FilePath $electronExe -ArgumentList "." -WorkingDirectory "$ProjectRoot\frontend-pet"
exit 0
