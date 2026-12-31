# Builds the ready-to-use Windows version of ViralCut AI (run on Windows, in CI).
# Output: dist\ViralCut-AI-Windows.zip, which unzips to a ViralCut-AI folder.
param(
    [string]$PythonVersion = "3.12.10",
    [string]$Out = "dist"
)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$Repo = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$Out = Join-Path $Repo $Out
$App = Join-Path $Out "ViralCut-AI"
if (Test-Path $Out) { Remove-Item -Recurse -Force $Out }
New-Item -ItemType Directory -Force -Path $App | Out-Null

Write-Host "1. Embedded Python $PythonVersion"
$pyZip = Join-Path $Out "python-embed.zip"
Invoke-WebRequest "https://www.python.org/ftp/python/$PythonVersion/python-$PythonVersion-embed-amd64.zip" -OutFile $pyZip -UseBasicParsing
Expand-Archive $pyZip -DestinationPath (Join-Path $App "python")
Remove-Item $pyZip
$pth = Get-ChildItem (Join-Path $App "python") -Filter "python3*._pth" | Select-Object -First 1
Set-Content -Path $pth.FullName -Encoding ascii -Value @(
    ($pth.BaseName + ".zip"), ".", "Lib\site-packages", "..\backend", "import site")

Write-Host "2. Python packages (pinned lock file)"
$site = Join-Path $App "python\Lib\site-packages"
python -m pip install --disable-pip-version-check --no-warn-script-location --only-binary=:all: `
    --target $site -r (Join-Path $Repo "backend\requirements.lock.txt")
if ($LASTEXITCODE -ne 0) { throw "pip install failed" }
Get-ChildItem $site -Recurse -Directory -Filter "__pycache__" | Remove-Item -Recurse -Force

Write-Host "3. App files"
Copy-Item -Recurse (Join-Path $Repo "backend") (Join-Path $App "backend")
Remove-Item -Recurse -Force (Join-Path $App "backend\tests") -ErrorAction SilentlyContinue
Get-ChildItem (Join-Path $App "backend") -Recurse -Directory -Filter "__pycache__" | Remove-Item -Recurse -Force
New-Item -ItemType Directory -Force -Path (Join-Path $App "frontend") | Out-Null
Copy-Item -Recurse (Join-Path $Repo "frontend\out") (Join-Path $App "frontend\out")
Copy-Item (Join-Path $PSScriptRoot "ViralCut.bat") $App
Copy-Item -Recurse (Join-Path $PSScriptRoot "tools") (Join-Path $App "tools")
Copy-Item (Join-Path $PSScriptRoot "READ-ME-FIRST.txt") $App
Copy-Item (Join-Path $Repo "LICENSES.md") $App

Write-Host "4. Speech model 'small' (faster-whisper, MIT) and face models (MediaPipe, Apache 2.0)"
$models = Join-Path $App "data\models"
$env:PYTHONPATH = $site
python -c "from faster_whisper import download_model; download_model('small', output_dir=r'$models\whisper\small')"
if ($LASTEXITCODE -ne 0) { throw "speech model download failed" }
Remove-Item -Recurse -Force (Join-Path $models "whisper\small\.cache") -ErrorAction SilentlyContinue
Remove-Item Env:PYTHONPATH
New-Item -ItemType Directory -Force -Path (Join-Path $models "mediapipe") | Out-Null
Invoke-WebRequest "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/latest/blaze_face_short_range.tflite" `
    -OutFile (Join-Path $models "mediapipe\blaze_face_short_range.tflite") -UseBasicParsing
Invoke-WebRequest "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/latest/face_landmarker.task" `
    -OutFile (Join-Path $models "mediapipe\face_landmarker.task") -UseBasicParsing

Write-Host "5. Quick self-check with the embedded Python"
& (Join-Path $App "python\python.exe") -c "import fastapi, faster_whisper, mediapipe, cv2, sqlalchemy, viralcut.main; print('imports ok')"
if ($LASTEXITCODE -ne 0) { throw "embedded Python could not import the app" }

Write-Host "6. Zip"
$zip = Join-Path $Out "ViralCut-AI-Windows.zip"
& 7z a -tzip -mx=5 $zip $App | Out-Null
if ($LASTEXITCODE -ne 0) { throw "zip failed" }
"{0:N0} MB zipped" -f ((Get-Item $zip).Length / 1MB)
