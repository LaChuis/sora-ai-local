$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ProjectRoot

# 1. Asegurar que Ollama esté activo en http://127.0.0.1:11434
$ollamaUp = $false
try {
    Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 2 | Out-Null
    $ollamaUp = $true
} catch {
    $ollamaExe = (Get-Command ollama -ErrorAction SilentlyContinue).Source
    if (-not $ollamaExe) {
        $candidate = Join-Path $env:LOCALAPPDATA "Programs\Ollama\ollama.exe"
        if (Test-Path $candidate) { $ollamaExe = $candidate }
    }
    if (-not $ollamaExe) {
        Write-Error "No se encontró ollama.exe. Verifica la instalación de Ollama."
        exit 1
    }
    Write-Host "Iniciando servidor local de Ollama..." -ForegroundColor Cyan
    Start-Process -FilePath $ollamaExe -ArgumentList "serve" -WindowStyle Hidden
    for ($i = 0; $i -lt 15; $i++) {
        Start-Sleep -Seconds 1
        try {
            Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 2 | Out-Null
            $ollamaUp = $true
            break
        } catch {}
    }
}

if (-not $ollamaUp) {
    Write-Error "Ollama no respondio en http://127.0.0.1:11434."
    exit 1
}

# 2. Iniciar backend Python con el entorno virtual .venv (Python 3.12)
Write-Host "Iniciando asistente (Fase 1)..." -ForegroundColor Green
& "$ProjectRoot\.venv\Scripts\python.exe" "$ProjectRoot\backend\main.py"

