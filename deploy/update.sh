#!/usr/bin/env bash
# Accessly — update to the latest code from git, with a database backup and automatic rollback.
# Usage (from the project folder, as the normal user):
#   bash deploy/update.sh            # pull the current branch
#   bash deploy/update.sh --force    # restart even if there are no new commits
set -euo pipefail

SERVICE="accessly"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
KEEP_BACKUPS=15
FORCE=0
[ "${1:-}" = "--force" ] && FORCE=1

info() { printf '\n\033[1;36m▶ %s\033[0m\n' "$*"; }
ok() { printf '\033[1;32m✔ %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m! %s\033[0m\n' "$*"; }
fail() { printf '\033[1;31m✘ %s\033[0m\n' "$*" >&2; exit 1; }
SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"

cd "$APP_DIR"
[ -f .env ] || fail ".env not found — run deploy/install.sh first"

# 1) Refuse to overwrite local edits of tracked files
if ! git diff --quiet || ! git diff --cached --quiet; then
  git status --short
  fail "There are local changes in tracked files. Commit or discard them (git stash) and run again."
fi

# 2) Database backup (consistent snapshot, works while the bot is running)
DB_FILE="$(grep -E '^DB_PATH=' .env | cut -d= -f2- || true)"
DB_FILE="${DB_FILE:-data/accessly.db}"
if [ -f "$DB_FILE" ]; then
  info "Backing up the database"
  mkdir -p backups
  BACKUP="backups/accessly-$(date +%Y%m%d-%H%M%S).db"
  node -e "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(process.argv[1]);d.exec(\"VACUUM INTO '\"+process.argv[2].replace(/'/g,\"''\")+\"'\");d.close()" "$DB_FILE" "$BACKUP" 2>/dev/null || fail "Database backup failed"
  ok "Backup: $BACKUP"
  ls -1t backups/accessly-*.db 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)) | xargs -r rm -f
fi

# 3) Pull
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
OLD="$(git rev-parse HEAD)"
info "Pulling origin/$BRANCH"
git pull --ff-only origin "$BRANCH"
NEW="$(git rev-parse HEAD)"

if [ "$OLD" = "$NEW" ] && [ "$FORCE" -eq 0 ]; then
  ok "Already up to date ($(git log -1 --format='%h %s'))"
  exit 0
fi
[ "$OLD" != "$NEW" ] && git log --oneline "$OLD..$NEW"

rollback() {
  warn "Rolling back to $OLD"
  git reset --hard "$OLD" >/dev/null
  npm ci --omit=dev --no-audit --no-fund >/dev/null
  $SUDO systemctl restart "$SERVICE"
  fail "$1 — the previous version was restored"
}

# 4) Dependencies (only when they changed)
if [ "$OLD" = "$NEW" ] || ! git diff --quiet "$OLD" "$NEW" -- package.json package-lock.json || [ ! -d node_modules ]; then
  info "Installing dependencies"
  npm ci --omit=dev --no-audit --no-fund || rollback "npm ci failed"
fi

# 5) Sanity check of translations before restarting
info "Checking translations"
node scripts/check-locales.js >/tmp/accessly-locales.log 2>&1 || { tail -20 /tmp/accessly-locales.log; rollback "Locale check failed"; }
ok "Translations OK"

# 6) Restart and verify
info "Restarting the service"
SINCE="$(date '+%Y-%m-%d %H:%M:%S')"
$SUDO systemctl restart "$SERVICE"
STARTED=0
for _ in $(seq 1 45); do
  sleep 1
  if $SUDO journalctl -u "$SERVICE" --since "$SINCE" --no-pager 2>/dev/null | grep -q "Accessly is running"; then STARTED=1; break; fi
done
if [ "$STARTED" -eq 1 ] && $SUDO systemctl is-active --quiet "$SERVICE"; then
  ok "Updated to $(git log -1 --format='%h %s')"
else
  $SUDO journalctl -u "$SERVICE" -n 30 --no-pager || true
  rollback "The bot did not start after the update"
fi
