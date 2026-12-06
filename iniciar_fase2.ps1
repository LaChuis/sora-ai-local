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

# 2. Cerrar instancias previas de Electron del proyecto e iniciar la mascota 3D
Get-Process -Name electron -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
$electronExe = Join-Path $ProjectRoot "frontend-pet\node_modules\electron\dist\electron.exe"
Write-Host "Iniciando mascota 3D VTuber y Panel de Control (Electron)..." -ForegroundColor Cyan
$petProc = Start-Process -FilePath $electronExe -ArgumentList "." -WorkingDirectory "$ProjectRoot\frontend-pet" -PassThru

# 3. Iniciar el backend Python en esta consola
Write-Host "Iniciando backend Python (WebSocket + Voz + Ollama)..." -ForegroundColor Green
try {
    & "$ProjectRoot\.venv\Scripts\python.exe" "$ProjectRoot\backend\main.py"
} finally {
    if ($petProc -and -not $petProc.HasExited) {
        Write-Host "Cerrando mascota Electron..." -ForegroundColor Yellow
        Stop-Process -Id $petProc.Id -Force -ErrorAction SilentlyContinue
    }
}

