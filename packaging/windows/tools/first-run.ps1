# First-start checks for the ready-to-use Windows version of ViralCut AI.
# Exit code 0: carry on. Exit code 2: stop (something required is missing).
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Ask([string]$Question) {
    $a = Read-Host "$Question [Y/N]"
    return $a -match '^(y|yes)$'
}

# 1. FFmpeg. It is a separate program under its own GPL licence, so it is not inside
#    the ViralCut zip. With your yes, it is downloaded from gyan.dev, the build that
#    the FFmpeg website links to for Windows, into the "ffmpeg" folder here.
$ffmpeg = Join-Path $Root "ffmpeg\bin\ffmpeg.exe"
$onPath = Get-Command ffmpeg -ErrorAction SilentlyContinue
if (-not (Test-Path $ffmpeg) -and -not $onPath) {
    Write-Host ""
    Write-Host " ViralCut needs FFmpeg to read and write videos, and it is not on this computer yet."
    Write-Host " It is free (GPL licence) and about 100 MB. It goes into this ViralCut folder only."
    if (-not (Ask " Download FFmpeg now?")) {
        Write-Host " ViralCut can't open videos without FFmpeg. Start ViralCut again when you're ready."
        exit 2
    }
    & (Join-Path $PSScriptRoot "get-ffmpeg.ps1")
    if ($LASTEXITCODE -ne 0) { exit 2 }
}

# 2. Ollama, the free local language model runner. Optional: without it ViralCut
#    uses Basic mode. Asked once; you can install it later from Setup in the app.
$ollamaAsked = Join-Path $Root "data\.ollama-asked"
$hasOllama = (Get-Command ollama -ErrorAction SilentlyContinue) -or (Test-Path (Join-Path $env:LOCALAPPDATA "Programs\Ollama\ollama.exe"))
if (-not $hasOllama -and -not (Test-Path $ollamaAsked)) {
    New-Item -ItemType Directory -Force -Path (Join-Path $Root "data") | Out-Null
    New-Item -ItemType File -Force -Path $ollamaAsked | Out-Null
    Write-Host ""
    Write-Host " Optional: Ollama lets ViralCut pick moments and write titles with a local AI model."
    Write-Host " It is free (MIT licence). The installer is about 1 GB, and the model about 1.4 GB more."
    Write-Host " Without it, ViralCut still works in Basic mode."
    if (Ask " Download and open the Ollama installer now?") {
        & (Join-Path $PSScriptRoot "get-ollama.ps1")
    }
}

# 3. A desktop shortcut, asked once.
$asked = Join-Path $Root "data\.shortcut-asked"
if (-not (Test-Path $asked)) {
    New-Item -ItemType Directory -Force -Path (Join-Path $Root "data") | Out-Null
    New-Item -ItemType File -Force -Path $asked | Out-Null
    if (Ask " Put a ViralCut AI shortcut on your desktop?") {
        $ws = New-Object -ComObject WScript.Shell
        $lnk = $ws.CreateShortcut((Join-Path ([Environment]::GetFolderPath("Desktop")) "ViralCut AI.lnk"))
        $lnk.TargetPath = Join-Path $Root "ViralCut.bat"
        $lnk.WorkingDirectory = $Root
        $lnk.IconLocation = (Join-Path $Root "tools\viralcut.ico") + ",0"
        $lnk.Save()
        Write-Host " Shortcut added."
    }
}
exit 0
