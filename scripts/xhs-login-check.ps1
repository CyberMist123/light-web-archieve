# Scheduled login observation: memory only; no login, page navigation, or alerts.
# 1126: default to the project's .venv Python (same rule as the nightly script). PATH `python` was taken over
# on 11-03 by a fresh 3.15 without dependencies, and this check silently logged `login_state= exit=1` for 3 weeks.
param(
  [string]$RepoDir = (Split-Path $PSScriptRoot -Parent),
  [string]$LogPath = (Join-Path $env:USERPROFILE '.link-brain\login-check.log'),
  [string]$PythonExe = ''
)
$ErrorActionPreference = 'Stop'
if (-not $PythonExe) {
  $venvPy = Join-Path $RepoDir '.venv\Scripts\python.exe'
  $PythonExe = if (Test-Path -LiteralPath $venvPy) { $venvPy } else { 'python' }
}
Push-Location -LiteralPath $RepoDir
try {
  $errFile = [System.IO.Path]::GetTempFileName()
  try {
    $result = & $PythonExe -m link_brain login --status --shallow --json 2> $errFile
    $code = $LASTEXITCODE
    $err = (Get-Content -LiteralPath $errFile -ErrorAction SilentlyContinue | Where-Object { $_ -match '\S' } | Select-Object -Last 1)
  } finally { Remove-Item -LiteralPath $errFile -ErrorAction SilentlyContinue }
  $state = try { ($result | ConvertFrom-Json).login_state } catch { 'unknown' }
  $line = "{0:o} login_state={1} exit={2}" -f (Get-Date), $state, $code
  # Python itself failed (bad interpreter / missing package): say why, so it doesn't look like a quiet "unknown"
  if (-not $state -and $err) { $line += " python=$PythonExe err=$($err.Substring(0, [Math]::Min(160, $err.Length)))" }
  $parent = Split-Path $LogPath -Parent
  if (!(Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
  Add-Content -LiteralPath $LogPath -Value $line
} finally { Pop-Location }
