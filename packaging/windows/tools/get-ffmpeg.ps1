# Downloads the FFmpeg "release essentials" build for Windows from gyan.dev into .\ffmpeg
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$Root = Split-Path -Parent $PSScriptRoot
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$url = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip"
$tmp = Join-Path $env:TEMP ("viralcut-ffmpeg-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
try {
    Write-Host " Downloading FFmpeg from gyan.dev..."
    Invoke-WebRequest -Uri $url -OutFile (Join-Path $tmp "ffmpeg.zip") -UseBasicParsing
    Write-Host " Unpacking..."
    Expand-Archive -Path (Join-Path $tmp "ffmpeg.zip") -DestinationPath $tmp -Force
    $bin = Get-ChildItem -Path $tmp -Recurse -Filter ffmpeg.exe | Select-Object -First 1
    if (-not $bin) { throw "ffmpeg.exe was not in the download." }
    $dest = Join-Path $Root "ffmpeg"
    if (Test-Path $dest) { Remove-Item -Recurse -Force $dest }
    Move-Item -Path $bin.Directory.Parent.FullName -Destination $dest
    & (Join-Path $dest "bin\ffmpeg.exe") -hide_banner -version | Select-Object -First 1
    Write-Host " FFmpeg is ready."
    exit 0
} catch {
    Write-Host ""
    Write-Host " FFmpeg could not be downloaded: $($_.Exception.Message)"
    Write-Host " Check your internet connection and start ViralCut again."
    Write-Host " Or install it yourself with:  winget install Gyan.FFmpeg"
    exit 1
} finally {
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
