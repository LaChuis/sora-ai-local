# =====================================================================
#  Sora AI Local - Lanzador Unificado (PowerShell)
#  Inicia Ollama + Mascota 3D VRM (Electron) + Backend Python (Voz y STT)
# =====================================================================

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ProjectRoot

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "             SORA AI LOCAL - ASISTENTE PERSONAL           " -ForegroundColor Magenta
Write-Host "==========================================================" -ForegroundColor Cyan

# 1. Comprobar Ollama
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
        Write-Error "No se encontró ollama.exe en el sistema."
        exit 1
    }
    Write-Host "[1/3] Iniciando servicio local de Ollama..." -ForegroundColor Yellow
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
    Write-Error "Ollama no respondió en http://127.0.0.1:11434."
    exit 1
}
Write-Host "[OK] Ollama activo y listo." -ForegroundColor Green

# 2. Iniciar Mascota 3D VRM en Electron
Get-Process -Name electron -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
$electronExe = Join-Path $ProjectRoot "frontend-pet\node_modules\electron\dist\electron.exe"
if (-not (Test-Path $electronExe)) {
    Write-Error "No se encontró Electron en frontend-pet\node_modules. Ejecuta 'npm install' en frontend-pet."
    exit 1
}

Write-Host "[2/3] Iniciando avatar 3D y Panel de Control..." -ForegroundColor Yellow
$petProc = Start-Process -FilePath $electronExe -ArgumentList "." -WorkingDirectory "$ProjectRoot\frontend-pet" -PassThru

# 3. Iniciar Backend Python (WebSocket + Piper TTS + Whisper STT + Agente)
$pythonExe = Join-Path $ProjectRoot ".venv\Scripts\python.exe"
if (-not (Test-Path $pythonExe)) {
    Write-Error "No se encontró el entorno virtual en .venv\Scripts\python.exe."
    exit 1
}

Write-Host "[3/3] Iniciando Cerebro y Voz de Sora..." -ForegroundColor Green
Write-Host "----------------------------------------------------------" -ForegroundColor DarkGray
Write-Host "  * Habla diciendo: 'Hey Sora' o 'Sora'" -ForegroundColor White
Write-Host "  * O pulsa el atajo global: Alt+S" -ForegroundColor White
Write-Host "  * Presiona Ctrl+C en esta consola para detener todo." -ForegroundColor DarkGray
Write-Host "----------------------------------------------------------" -ForegroundColor DarkGray

try {
    & $pythonExe "$ProjectRoot\backend\main.py"
} finally {
    if ($petProc -and -not $petProc.HasExited) {
        Write-Host "Cerrando ventana de mascota..." -ForegroundColor Yellow
        Stop-Process -Id $petProc.Id -Force -ErrorAction SilentlyContinue
    }
}

