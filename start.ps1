$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$backend = Join-Path $root 'backend'
$backendEnv = Join-Path $backend '.env'
$frontendEnv = Join-Path $root 'frontend\.env'

if (-not (Test-Path $backendEnv)) {
  Copy-Item (Join-Path $backend '.env.example') $backendEnv
  $secretBytes = New-Object byte[] 48
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($secretBytes)
  $secret = [Convert]::ToBase64String($secretBytes).TrimEnd('=').Replace('+','-').Replace('/','_')
  $vaultBytes = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($vaultBytes)
  $vaultKey = [BitConverter]::ToString($vaultBytes).Replace('-', '').ToLowerInvariant()
  (Get-Content -Raw $backendEnv).Replace('replace-with-a-random-secret-at-least-32-characters-long', $secret).Replace('DOCUMENT_ENCRYPTION_KEY=', "DOCUMENT_ENCRYPTION_KEY=$vaultKey") | Set-Content -NoNewline $backendEnv
  Write-Host 'Created backend/.env with generated keys for sessions and the document vault.' -ForegroundColor Green
  Write-Host 'Edit BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD before starting.' -ForegroundColor Yellow
  Write-Host 'After signing in, open Settings > Integrations to connect providers.' -ForegroundColor Yellow
  exit 0
}

$envText = Get-Content -Raw $backendEnv
if ($envText -match 'replace-with-a-unique-password|admin@example\.com|replace-with-a-random-secret') {
  throw 'Complete BOOTSTRAP_ADMIN_EMAIL, BOOTSTRAP_ADMIN_PASSWORD, and AUTH_SECRET in backend/.env before starting.'
}
if (-not (Test-Path $frontendEnv)) { Copy-Item (Join-Path $root 'frontend\.env.example') $frontendEnv }

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  throw 'Docker Desktop is required but the docker command was not found. Install Docker Desktop, then rerun this script.'
}

Push-Location $root
try {
  docker info *> $null
  if ($LASTEXITCODE -ne 0) {
    throw 'Docker Desktop is not running. Open Docker Desktop, wait until its engine is ready, then rerun .\start.ps1.'
  }

  docker compose up -d postgres redis
  if ($LASTEXITCODE -ne 0) { throw 'Could not start the database containers. Check Docker Desktop and rerun .\start.ps1.' }

  $databaseReady = $false
  for ($attempt = 0; $attempt -lt 30; $attempt++) {
    docker compose exec -T postgres pg_isready -U crm_user -d telecalling_crm *> $null
    if ($LASTEXITCODE -eq 0) { $databaseReady = $true; break }
    Start-Sleep -Seconds 3
  }
  if (-not $databaseReady) { throw 'PostgreSQL did not become ready within 90 seconds. Check Docker Desktop, then rerun .\start.ps1.' }
} finally {
  Pop-Location
}

Push-Location $backend
try {
  npm.cmd run db:generate
  if ($LASTEXITCODE -ne 0) { throw 'Database client generation failed. Check the error above.' }
  npm.cmd run db:migrate
  if ($LASTEXITCODE -ne 0) { throw 'Database migration failed. Check the error above; the app servers were not started.' }
} finally {
  Pop-Location
}

function Test-ListeningPort([int]$port) {
  return [bool](Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1)
}

if (Test-ListeningPort 3000) {
  Write-Host 'Port 3000 is already in use; leaving the existing process alone.' -ForegroundColor Yellow
} else {
  Start-Process -FilePath 'npm.cmd' -ArgumentList 'run','start:dev' -WorkingDirectory $backend -WindowStyle Hidden
}
if (Test-ListeningPort 5173) {
  Write-Host 'Port 5173 is already in use; leaving the existing frontend alone.' -ForegroundColor Yellow
} else {
  Start-Process -FilePath 'npm.cmd' -ArgumentList 'run','dev','--','--host','0.0.0.0' -WorkingDirectory (Join-Path $root 'frontend') -WindowStyle Hidden
}
Write-Host 'CRM services are starting.' -ForegroundColor Green
Write-Host 'Frontend: http://localhost:5173  |  API: http://localhost:3000' -ForegroundColor Cyan
