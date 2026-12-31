# Downloads the official Ollama installer for Windows from ollama.com and opens it.
# Ollama's own installer then shows its steps; you click through them yourself.
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$exe = Join-Path $env:TEMP "OllamaSetup.exe"
try {
    Write-Host " Downloading the Ollama installer from ollama.com (about 1 GB, this can take a while)..."
    Invoke-WebRequest -Uri "https://ollama.com/download/OllamaSetup.exe" -OutFile $exe -UseBasicParsing
    Write-Host " Opening the Ollama installer. Follow its steps, then come back here."
    Start-Process -FilePath $exe -Wait
    Write-Host " Done. In ViralCut, open Setup and download the language model."
    exit 0
} catch {
    Write-Host " Ollama could not be downloaded: $($_.Exception.Message)"
    Write-Host " You can get it later from https://ollama.com/download . ViralCut works without it in Basic mode."
    exit 1
}
