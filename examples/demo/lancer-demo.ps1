# Démonstration d'Atlas sous Windows, sans Bash : l'espace Groupe Nordis, ses propositions et
# ses points d'accès dans un dossier à part, puis l'app (Tauri, mode dev). Même déroulé que
# lancer-demo.sh.
#
#   powershell -ExecutionPolicy Bypass -File examples\demo\lancer-demo.ps1 [-Dossier <dossier>]
#
# -Compte choisit le compte (julien.h par défaut, référent de l'espace) ; -SansApp s'arrête
# après la préparation, sans ouvrir l'app (test de fumée). Le dossier est recréé à chaque
# lancement : la démo repart toujours du même état. Les données réelles d'Atlas, le trousseau
# et les plateformes ne sont pas touchés : comparaisons sur les données de test
# (ATLAS_COMPARE_DATA), coffre en mémoire (ATLAS_VAULT=memory).
param(
  [string]$Dossier = (Join-Path $HOME "atlas-demo"),
  [string]$Compte = "julien.h",
  [switch]$SansApp
)
$ErrorActionPreference = "Stop"
$env:ATLAS_ALLOW_LOCAL_GIT = "1"
$racine = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$marque = Join-Path $Dossier ".atlas-demo"
Write-Host "· Démo dans $Dossier (compte $Compte)"

if ((Test-Path $Dossier) -and -not (Test-Path $marque) -and (Get-ChildItem -Force $Dossier | Select-Object -First 1)) {
  Write-Error "$Dossier existe et n'est pas un dossier de démo : choisir un autre dossier."
  exit 1
}
if (-not $SansApp -and (Get-NetTCPConnection -State Listen -LocalPort 1420 -ErrorAction SilentlyContinue)) {
  Write-Error "Le port 1420 (Vite) est pris : fermer l'autre app ou les tests e2e."
  exit 1
}
if (Test-Path $Dossier) { Remove-Item -Recurse -Force $Dossier }
New-Item -ItemType Directory -Force $Dossier | Out-Null
New-Item -ItemType File -Force $marque | Out-Null

function Lancer([string]$quoi, [string[]]$arguments) {
  & uv run --quiet --project (Join-Path $racine "core") python @arguments | Out-Null
  if ($LASTEXITCODE -ne 0) { Write-Error "$quoi : échec (code $LASTEXITCODE)."; exit 1 }
}
$distant = Join-Path $Dossier "distant.git"
Write-Host "· Dépôt Groupe Nordis, historique de Revenu net (v1 à v4)"
Lancer "Dépôt de démonstration" @((Join-Path $racine "examples\depot-nordis.py"), $Dossier)
Write-Host "· Cinq propositions ouvertes, trois points d'accès"
Lancer "Propositions" @((Join-Path $racine "examples\propositions-nordis.py"), $distant)
Lancer "Points d'accès" @((Join-Path $racine "examples\points-acces-nordis.py"), $distant, "https://adb-1234567890123456.7.azuredatabricks.net")

$env:ATLAS_DATA_DIR = Join-Path $Dossier "donnees"
$env:ATLAS_ACCOUNT = $Compte
$env:ATLAS_VAULT = "memory"
$env:ATLAS_COMPARE_DATA = Join-Path $racine "core\tests\fixtures\compare\revenu-net"

Write-Host "· Espace rejoint en $Compte"
# Serveur éphémère, avec son token comme sous Tauri, le temps de rejoindre l'espace.
$ecoute = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
$ecoute.Start(); $port = $ecoute.LocalEndpoint.Port; $ecoute.Stop()
$octets = [byte[]]::new(24); [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($octets)
$token = [Convert]::ToBase64String($octets).TrimEnd("=").Replace("+", "-").Replace("/", "_")
$env:ATLAS_PORT = "$port"; $env:ATLAS_TOKEN = $token; $env:ATLAS_LOG_LEVEL = "warning"
$serveur = Start-Process -FilePath "uv" -ArgumentList @("run", "--quiet", "--project", "`"$(Join-Path $racine 'core')`"", "skifer-atlas-server") -PassThru -WindowStyle Hidden
function Arreter-Serveur { # `uv run` et le serveur Python, son enfant
  if ($serveur -and -not $serveur.HasExited) { & taskkill /PID $serveur.Id /T /F | Out-Null }
}
try {
  $entetes = @{ Authorization = "Bearer $token" }
  $pret = $false
  for ($i = 0; $i -lt 100 -and -not $pret; $i++) {
    try { Invoke-WebRequest -UseBasicParsing -Headers $entetes "http://127.0.0.1:$port/health" | Out-Null; $pret = $true } catch { Start-Sleep -Milliseconds 200 }
  }
  if (-not $pret) { Write-Error "Le serveur n'a pas démarré en 20 s (port $port)."; exit 1 }
  try {
    $corps = @{ remote_url = $distant } | ConvertTo-Json -Compress
    Invoke-WebRequest -UseBasicParsing -Method Post -Headers $entetes -ContentType "application/json; charset=utf-8" -Body ([System.Text.Encoding]::UTF8.GetBytes($corps)) "http://127.0.0.1:$port/api/workspaces/join" | Out-Null
  } catch {
    Write-Error "L'espace n'a pas pu être rejoint : $($_.ErrorDetails.Message)"
    exit 1
  }
} finally {
  Arreter-Serveur
  Remove-Item Env:ATLAS_PORT, Env:ATLAS_TOKEN, Env:ATLAS_LOG_LEVEL -ErrorAction SilentlyContinue
}

if ($SansApp) {
  Write-Host "· Préparation terminée dans $Dossier"
  exit 0
}

Write-Host "· Lancement de l'app (fermer la fenêtre pour arrêter)"
Set-Location (Join-Path $racine "app")
& npm run tauri dev
exit $LASTEXITCODE
