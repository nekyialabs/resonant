#!/usr/bin/env bash
# Install Resonant on a Linux machine (made for Ubuntu, headless is fine) so another Resonant can reach it.
#
#   git clone https://github.com/nekyialabs/resonant.git ~/resonant
#   cd ~/resonant && bash scripts/install-linux.sh
#
# Run it as the user who is signed in to Claude Code, not as root. It asks for sudo only
# to install Node.js and PM2 if they are missing, to start Resonant at boot, and for tailscale serve.
# It is safe to run again: it keeps your .env and only redoes what is missing.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
PORT_DEFAULT=3199

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
warn() { printf '\033[33m%s\033[0m\n' "$*"; }

if [ "$(id -u)" -eq 0 ]; then
  echo "Run this as your normal user (the one signed in to Claude Code), not as root."
  exit 1
fi

# --- Node.js 20.12 or newer ------------------------------------------------------
node_ok() {
  command -v node >/dev/null 2>&1 && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>20||(a===20&&b>=12)?0:1)'
}
if node_ok; then
  say "Node.js $(node --version) is installed."
else
  say "Installing Node.js 22 from NodeSource (needs sudo)…"
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

# --- Claude Code sign-in --------------------------------------------------------
if [ -d "$HOME/.claude" ]; then
  say "Found Claude Code's folder at ~/.claude. Resonant uses the same sign-in and sessions."
else
  warn "No ~/.claude folder for $(whoami). Sign in to Claude Code as this user first (run: claude),"
  warn "or put ANTHROPIC_API_KEY in .env. Resonant will start, but sessions will fail until then."
fi

# --- Build ----------------------------------------------------------------------
say "Installing packages and building Resonant…"
npm ci --no-fund --no-audit
npm run build

# --- .env -----------------------------------------------------------------------
set_env() { # set_env KEY VALUE: replace the line if it exists, add it if not
  if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else printf '%s=%s\n' "$1" "$2" >> .env; fi
}
if [ ! -f .env ]; then
  cp .env.example .env
  chmod 600 .env
  PASSWORD="$(head -c 18 /dev/urandom | base64 | tr -d '/+=' | head -c 24)"
  set_env APP_PASSWORD "$PASSWORD"
  set_env HOST 127.0.0.1
  say "Created .env with a new password: $PASSWORD"
  echo "You only need it to open this machine's Resonant directly. Pairing doesn't use it."
else
  say "Keeping the existing .env."
  grep -q '^APP_PASSWORD=.\+' .env || { warn "APP_PASSWORD is empty in .env. Set one, then run this again."; exit 1; }
fi
PORT="$(grep -E '^PORT=' .env | cut -d= -f2 || true)"
PORT="${PORT:-$PORT_DEFAULT}"

# --- PM2, started at boot -------------------------------------------------------
if ! command -v pm2 >/dev/null 2>&1; then
  say "Installing PM2…"
  if [ -w "$(npm prefix -g)/lib" ] 2>/dev/null; then npm install -g pm2; else sudo npm install -g pm2; fi
fi
say "Starting Resonant with PM2…"
if pm2 describe resonant >/dev/null 2>&1; then pm2 restart resonant --update-env; else pm2 start ecosystem.config.cjs; fi
pm2 save
if ! systemctl is-enabled "pm2-$(whoami)" >/dev/null 2>&1; then
  say "Making PM2 start at boot (needs sudo)…"
  sudo env PATH="$PATH:$(dirname "$(command -v node)")" "$(command -v pm2)" startup systemd -u "$(whoami)" --hp "$HOME"
  pm2 save
fi

# --- Tailscale HTTPS ------------------------------------------------------------
# Resonant only listens on 127.0.0.1. tailscale serve gives it an https:// address that only
# your tailnet can open; nothing is exposed to the public internet.
URL=""
if command -v tailscale >/dev/null 2>&1; then
  NAME="$(tailscale status --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write((JSON.parse(s).Self.DNSName||"").replace(/\.$/,""))}catch{}})')"
  if [ -n "$NAME" ]; then
    SERVING="$(sudo tailscale serve status 2>/dev/null || true)"
    if printf '%s' "$SERVING" | grep -q "127.0.0.1:$PORT"; then
      HTTPS_PORT="$(printf '%s' "$SERVING" | grep -oE "https://[^ ]+" | head -1 | grep -oE ':[0-9]+' | tr -d : || true)"
      say "tailscale serve already points at Resonant."
    elif printf '%s' "$SERVING" | grep -q "https://"; then
      # Something else already uses https on 443, so give Resonant its own port.
      HTTPS_PORT=8443
      say "tailscale serve already has another site, so Resonant gets https port $HTTPS_PORT."
      sudo tailscale serve --bg --https="$HTTPS_PORT" "http://127.0.0.1:$PORT"
    else
      HTTPS_PORT=""
      say "Setting up tailscale serve (needs sudo)…"
      sudo tailscale serve --bg "http://127.0.0.1:$PORT"
    fi
    URL="https://$NAME${HTTPS_PORT:+:$HTTPS_PORT}"
    set_env RESONANT_PUBLIC_URL "$URL"
    # The Preview tab's own port (dev servers and session pages) gets an https port too.
    PREVIEW_PORT=3198
    PREVIEW_HTTPS=8443
    [ "$HTTPS_PORT" = "8443" ] && PREVIEW_HTTPS=10000
    if ! printf '%s' "$SERVING" | grep -q "127.0.0.1:$PREVIEW_PORT"; then
      say "Giving the Preview tab https port $PREVIEW_HTTPS…"
      sudo tailscale serve --bg --https="$PREVIEW_HTTPS" "http://127.0.0.1:$PREVIEW_PORT" || warn "tailscale serve for Preview didn't work; Preview still works on this machine."
    fi
    [ "$PREVIEW_HTTPS" != "8443" ] && set_env RESONANT_PREVIEW_HTTPS_PORT "$PREVIEW_HTTPS"
    pm2 restart resonant --update-env >/dev/null
  fi
fi
if [ -z "$URL" ]; then
  warn "Tailscale isn't running here, so Resonant has no address other machines can reach."
  warn "Install it (https://tailscale.com/download/linux), run 'sudo tailscale up', then run this script again."
fi

# --- Check and pair -------------------------------------------------------------
sleep 2
if curl -fsS "http://127.0.0.1:$PORT/api/me" >/dev/null; then
  say "Resonant is running on this machine${URL:+ at $URL}."
else
  warn "Resonant didn't answer on port $PORT. See: pm2 logs resonant"
  exit 1
fi
npm run --silent pair
echo "Useful later: pm2 logs resonant · npm run pair (a new link) · npm run pair -- list · docs/machines.md"
