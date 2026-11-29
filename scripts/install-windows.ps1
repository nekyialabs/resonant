# Install Resonant on a Windows PC so you can use it from a browser, and so another Resonant can pair with it.
#
#   git clone https://github.com/nekyialabs/resonant.git C:\resonant
#   cd C:\resonant
#   powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1
#
# Run it as the Windows user who is signed in to Claude Code, in a normal (not admin) window.
# It installs Node.js with winget if it's missing, builds Resonant, makes a .env with a new
# password, starts Resonant under PM2, starts it again whenever you log in, gives it an https
# address on your tailnet with tailscale serve, and prints a pairing link.
# It is safe to run again: it keeps your .env and only redoes what is missing.

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$portDefault = 3199

function Say($text) { Write-Host ''; Write-Host $text -ForegroundColor White }
function Warn($text) { Write-Host $text -ForegroundColor Yellow }
# Runs a program and stops the script if it fails, since PowerShell doesn't for programs.
# No named parameters, so flags like -e and --no-fund pass straight through.
function Run {
  $exe = $args[0]
  $rest = @($args | Select-Object -Skip 1)
  & $exe @rest
  if ($LASTEXITCODE -ne 0) { throw "$exe $($rest -join ' ') failed (exit code $LASTEXITCODE)" }
}
function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}
function Have($name) { [bool](Get-Command $name -ErrorAction SilentlyContinue) }

# --- Node.js 20.12 or newer --------------------------------------------------------
function Node-Ok {
  if (-not (Have 'node')) { return $false }
  & node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>20||(a===20&&b>=12)?0:1)"
  return ($LASTEXITCODE -eq 0)
}
if (Node-Ok) {
  Say "Node.js $(node --version) is installed."
} elseif (Have 'winget') {
  Say 'Installing Node.js LTS with winget...'
  Run winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements
  Refresh-Path
  if (-not (Node-Ok)) { Warn 'Node.js installed, but this window cannot see it yet. Open a new PowerShell window and run this script again.'; exit 1 }
} else {
  Warn 'Resonant needs Node.js 20.12 or newer. Install the LTS version from https://nodejs.org, open a new PowerShell window, and run this script again.'
  exit 1
}

# --- Claude Code sign-in -----------------------------------------------------------
if (Test-Path (Join-Path $env:USERPROFILE '.claude')) {
  Say "Found Claude Code's folder at $env:USERPROFILE\.claude. Resonant uses the same sign-in and sessions."
} else {
  Warn "No .claude folder for $env:USERNAME. Sign in to Claude Code first (run: claude), or put ANTHROPIC_API_KEY in .env."
  Warn 'Resonant will start, but sessions will fail until then.'
}

# --- Build -------------------------------------------------------------------------
Say 'Installing packages and building Resonant...'
Run npm ci --no-fund --no-audit
Run npm run build

# --- .env --------------------------------------------------------------------------
$envFile = Join-Path $root '.env'
function Read-Env {
  if (Test-Path $envFile) { return @([IO.File]::ReadAllLines($envFile)) } else { return @() }
}
function Get-EnvValue($key) {
  foreach ($line in (Read-Env)) { if ($line -match "^$key=(.*)$") { return $Matches[1].Trim() } }
  return ''
}
# Replace the line if it's there, add it if not. Written without a byte order mark.
function Set-EnvValue($key, $value) {
  $lines = [Collections.Generic.List[string]]::new()
  $found = $false
  foreach ($line in (Read-Env)) {
    if ($line -match "^$key=") { $lines.Add("$key=$value"); $found = $true } else { $lines.Add($line) }
  }
  if (-not $found) { $lines.Add("$key=$value") }
  [IO.File]::WriteAllLines($envFile, $lines)
}
if (-not (Test-Path $envFile)) {
  Copy-Item (Join-Path $root '.env.example') $envFile
  $bytes = New-Object byte[] 24
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $password = ([Convert]::ToBase64String($bytes) -replace '[+/=]', '')
  $password = $password.Substring(0, [Math]::Min(24, $password.Length))
  Set-EnvValue 'APP_PASSWORD' $password
  Set-EnvValue 'HOST' '127.0.0.1'
  Say "Created .env with a new password: $password"
  Write-Host 'You need it to sign in to this Resonant in a browser. Pairing does not use it.'
} else {
  Say 'Keeping the existing .env.'
  if (-not (Get-EnvValue 'APP_PASSWORD')) { Warn 'APP_PASSWORD is empty in .env. Set one, then run this again.'; exit 1 }
}
$port = Get-EnvValue 'PORT'
if (-not $port) { $port = $portDefault }

# --- PM2, started when you log in --------------------------------------------------
if (-not (Have 'pm2')) {
  Say 'Installing PM2...'
  Run npm install -g pm2
  Refresh-Path
}
Say 'Starting Resonant with PM2...'
& pm2 describe resonant *> $null
if ($LASTEXITCODE -eq 0) { Run pm2 restart resonant --update-env } else { Run pm2 start ecosystem.config.cjs }
Run pm2 save --force
Say 'Making Resonant start when you log in...'
try {
  & (Join-Path $PSScriptRoot 'install-autostart.ps1')
} catch {
  Warn "Couldn't add the logon task: $($_.Exception.Message)"
  Warn 'Resonant is running now. To start it at logon later, run scripts\install-autostart.ps1.'
}

# --- Tailscale HTTPS ---------------------------------------------------------------
# Resonant only listens on 127.0.0.1. tailscale serve gives it an https:// address that only
# your tailnet can open; nothing is exposed to the public internet.
$url = ''
if (Have 'tailscale') {
  $name = ''
  try { $name = ((tailscale status --json | Out-String | ConvertFrom-Json).Self.DNSName).TrimEnd('.') } catch { }
  if ($name) {
    $serving = (tailscale serve status 2>$null | Out-String)
    $httpsPort = ''
    try {
      if ($serving -match "127\.0\.0\.1:$port") {
        if ($serving -match 'https://[^\s:/]+:(\d+)') { $httpsPort = $Matches[1] }
        Say 'tailscale serve already points at Resonant.'
      } elseif ($serving -match 'https://') {
        # Something else already uses https on 443, so give Resonant its own port.
        $httpsPort = '8443'
        Say "tailscale serve already has another site, so Resonant gets https port $httpsPort."
        Run tailscale serve --bg "--https=$httpsPort" "http://127.0.0.1:$port"
      } else {
        Say 'Setting up tailscale serve...'
        Run tailscale serve --bg "http://127.0.0.1:$port"
      }
      $url = "https://$name"
      if ($httpsPort) { $url = "$url`:$httpsPort" }
      Set-EnvValue 'RESONANT_PUBLIC_URL' $url
      # The Preview tab's own port (dev servers and session pages) gets an https port too.
      $previewPort = '3198'
      $previewHttps = '8443'
      if ($httpsPort -eq '8443') { $previewHttps = '10000' }
      if ($serving -notmatch "127\.0\.0\.1:$previewPort") {
        Say "Giving the Preview tab https port $previewHttps..."
        try { Run tailscale serve --bg "--https=$previewHttps" "http://127.0.0.1:$previewPort" }
        catch { Warn "tailscale serve for Preview didn't work; Preview still works on this computer." }
      }
      if ($previewHttps -ne '8443') { Set-EnvValue 'RESONANT_PREVIEW_HTTPS_PORT' $previewHttps }
      & pm2 restart resonant --update-env *> $null
    } catch {
      Warn "tailscale serve didn't work: $($_.Exception.Message)"
      Warn 'If it asks you to enable HTTPS for your tailnet, follow its link, then run this script again.'
    }
  }
}
if (-not $url) {
  Warn "Tailscale isn't running here, so Resonant has no address other machines (or your phone) can reach."
  Warn 'Install it from https://tailscale.com/download/windows, sign in, then run this script again.'
}

# --- Check and pair ----------------------------------------------------------------
Start-Sleep -Seconds 2
try {
  Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 "http://127.0.0.1:$port/api/me" | Out-Null
  if ($url) { Say "Resonant is running on this PC at $url" } else { Say "Resonant is running on this PC at http://127.0.0.1:$port" }
} catch {
  Warn "Resonant didn't answer on port $port. See: pm2 logs resonant"
  exit 1
}
Run npm run --silent pair
Write-Host 'Useful later: pm2 logs resonant | npm run pair (a new link) | npm run pair -- list | docs\machines.md'
