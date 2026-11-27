# WMS Nadel — Bootstrap de desenvolvimento (Windows / PowerShell)
#
# Este script instala as dependências, sobe a infra e aplica as migrations.
# Rode na raiz do projeto: powershell -ExecutionPolicy Bypass -File scripts/setup.ps1

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Host "==> Verificando Node" -ForegroundColor Cyan
$nodeVersion = (node --version)
Write-Host "    Node $nodeVersion"
if ([version]($nodeVersion -replace '^v', '') -lt [version]'22.22.2') {
  throw "Node >= 22.22.2 é obrigatório (encontrado $nodeVersion)."
}

Write-Host "==> Ativando pnpm via corepack" -ForegroundColor Cyan
corepack enable pnpm
$pnpmVersion = (pnpm --version)
Write-Host "    pnpm $pnpmVersion"

if (-not (Test-Path ".env")) {
  Write-Host "==> Criando .env a partir do .env.example" -ForegroundColor Cyan
  Copy-Item ".env.example" ".env"
  Write-Host "    .env criado. Preencha SESSION_SECRET, CREDENTIALS_ENCRYPTION_KEY, BLING_* e ML_*." -ForegroundColor Yellow
}

Write-Host "==> Instalando dependências" -ForegroundColor Cyan
pnpm install

Write-Host "==> Subindo Postgres e Redis" -ForegroundColor Cyan
docker compose -f docker-compose.dev.yml up -d
Write-Host "    Aguardando o banco..." -ForegroundColor Cyan
$deadline = (Get-Date).AddSeconds(60)
do {
  Start-Sleep -Seconds 2
  $ready = docker compose -f docker-compose.dev.yml exec -T postgres pg_isready -U wms -d wms 2>$null
} while (-not $ready -and (Get-Date) -lt $deadline)
if (-not $ready) { throw "Postgres não ficou pronto em 60s." }

Write-Host "==> Aplicando migrations e seed" -ForegroundColor Cyan
pnpm db:migrate
pnpm --filter @wms/db seed

Write-Host "==> Typecheck" -ForegroundColor Cyan
pnpm -r typecheck

Write-Host ""
Write-Host "Pronto. Para subir a aplicação: pnpm dev" -ForegroundColor Green
Write-Host "  API  -> http://localhost:3001/api/health"
Write-Host "  Web  -> http://localhost:5173"
Write-Host "  Admin -> admin@nadel.local / admin123" -ForegroundColor Yellow
