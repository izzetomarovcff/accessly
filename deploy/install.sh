#!/usr/bin/env bash
# Accessly — first-time installation on a Linux server (Ubuntu/Debian, RHEL/Fedora).
# Usage (from the project folder):   bash deploy/install.sh
# Non-interactive:                   BOT_TOKEN=... OWNER_ID=... bash deploy/install.sh
set -euo pipefail

SERVICE="accessly"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Re-run as root (needed for packages and systemd), but remember the real user.
if [ "$(id -u)" -ne 0 ]; then
  exec sudo -E BOT_TOKEN="${BOT_TOKEN:-}" OWNER_ID="${OWNER_ID:-}" bash "$0" "$@"
fi
RUN_USER="${SUDO_USER:-root}"
as_user() { if [ "$RUN_USER" = "root" ]; then "$@"; else sudo -u "$RUN_USER" -H "$@"; fi; }

info() { printf '\n\033[1;36m▶ %s\033[0m\n' "$*"; }
ok() { printf '\033[1;32m✔ %s\033[0m\n' "$*"; }
fail() { printf '\033[1;31m✘ %s\033[0m\n' "$*" >&2; exit 1; }

node_ok() {
  command -v node >/dev/null 2>&1 &&
    node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)'
}

info "Project folder: $APP_DIR (service user: $RUN_USER)"

# 1) System packages + Node.js 22.13+ (24 LTS is installed if missing)
info "Checking git, curl and Node.js"
if command -v apt-get >/dev/null 2>&1; then
  command -v git >/dev/null && command -v curl >/dev/null || { apt-get update -y && apt-get install -y git curl ca-certificates; }
  if ! node_ok; then
    curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
    apt-get install -y nodejs
  fi
elif command -v dnf >/dev/null 2>&1; then
  command -v git >/dev/null && command -v curl >/dev/null || dnf install -y git curl
  if ! node_ok; then
    curl -fsSL https://rpm.nodesource.com/setup_24.x | bash -
    dnf install -y nodejs
  fi
fi
node_ok || fail "Node.js 22.13+ is required. Install it manually and run this script again."
ok "Node $(node -v), npm $(npm -v)"
NODE_BIN="$(command -v node)"

# 2) Dependencies
info "Installing npm dependencies"
cd "$APP_DIR"
as_user npm ci --omit=dev --no-audit --no-fund
ok "Dependencies installed"

# 3) .env
if [ ! -f "$APP_DIR/.env" ]; then
  info "Creating .env"
  TOKEN="${BOT_TOKEN:-}"
  OWNER="${OWNER_ID:-}"
  [ -n "$TOKEN" ] || read -rp "BOT_TOKEN (from @BotFather): " TOKEN
  [ -n "$OWNER" ] || read -rp "OWNER_ID (your Telegram numeric ID): " OWNER
  [[ "$TOKEN" =~ ^[0-9]+:[A-Za-z0-9_-]+$ ]] || fail "BOT_TOKEN looks invalid"
  [[ "$OWNER" =~ ^[0-9]+$ ]] || fail "OWNER_ID must be a number"
  printf 'BOT_TOKEN=%s\nOWNER_ID=%s\n' "$TOKEN" "$OWNER" >"$APP_DIR/.env"
  ok ".env created"
else
  ok ".env already exists — kept as is"
fi
chmod 600 "$APP_DIR/.env"
mkdir -p "$APP_DIR/data" "$APP_DIR/backups"
chown -R "$RUN_USER":"$(id -gn "$RUN_USER")" "$APP_DIR/.env" "$APP_DIR/data" "$APP_DIR/backups"

# 4) Token check
info "Checking the bot token"
TOKEN_NOW="$(grep -E '^BOT_TOKEN=' "$APP_DIR/.env" | cut -d= -f2-)"
if curl -fsS "https://api.telegram.org/bot${TOKEN_NOW}/getMe" | grep -q '"ok":true'; then
  ok "Token is valid"
else
  fail "Telegram rejected the token (or there is no internet). Fix BOT_TOKEN in $APP_DIR/.env"
fi

# 5) systemd service
info "Creating systemd service: $SERVICE"
cat >/etc/systemd/system/${SERVICE}.service <<EOF
[Unit]
Description=Accessly Telegram bot
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${RUN_USER}
WorkingDirectory=${APP_DIR}
ExecStart=${NODE_BIN} --disable-warning=ExperimentalWarning src/index.js
Restart=always
RestartSec=5
Environment=NODE_ENV=production
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
EOF
chmod +x "$APP_DIR/deploy/"*.sh
systemctl daemon-reload
systemctl enable "$SERVICE" >/dev/null
SINCE="$(date '+%Y-%m-%d %H:%M:%S')"
systemctl restart "$SERVICE"
STARTED=0
for _ in $(seq 1 45); do
  sleep 1
  if journalctl -u "$SERVICE" --since "$SINCE" --no-pager 2>/dev/null | grep -q "Accessly is running"; then STARTED=1; break; fi
done

if [ "$STARTED" -eq 1 ] && systemctl is-active --quiet "$SERVICE"; then
  ok "Accessly is running"
  journalctl -u "$SERVICE" -n 5 --no-pager
  cat <<EOF

Useful commands:
  sudo systemctl status ${SERVICE}      # status
  sudo journalctl -u ${SERVICE} -f      # live logs
  sudo systemctl restart ${SERVICE}     # restart
  bash deploy/update.sh                 # update from git
EOF
else
  journalctl -u "$SERVICE" -n 40 --no-pager
  fail "The service did not start — see the logs above"
fi
