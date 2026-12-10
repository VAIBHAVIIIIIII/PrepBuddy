#!/usr/bin/env bash
# Install or update Paper Desk on one Ubuntu server (22.04 or 24.04), behind Caddy with HTTPS.
#
#   sudo bash deploy/install.sh example.com you@example.com
#
# Run it from a copy of the code (for example a git clone). It is safe to run again to update: the code in
# /opt/paperdesk is replaced, while /etc/paperdesk/env and the data in /var/lib/paperdesk are kept.
#
#   /opt/paperdesk             the code (owned by root, read-only for the service)
#   /var/lib/paperdesk/data    control.db, library.db, syllabus.db, institutes/<code>/...
#   /var/lib/paperdesk/backups nightly archives (also copied off the machine, see docs/DEPLOY.md)
#   /etc/paperdesk/env         settings and secrets (640, root:paperdesk)
set -euo pipefail

DOMAIN="${1:-}"
EMAIL="${2:-}"
if [[ -z "$DOMAIN" || -z "$EMAIL" ]]; then
  echo "Usage: sudo bash deploy/install.sh <domain> <e-mail for Let's Encrypt>" >&2
  exit 2
fi
if [[ ! "$DOMAIN" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]]; then
  echo "The domain must look like example.com (lowercase)." >&2
  exit 2
fi
if [[ ! "$EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]]; then
  echo "The e-mail address does not look right: $EMAIL" >&2
  exit 2
fi
if [[ "$(id -u)" != 0 ]]; then
  echo "Run as root: sudo bash deploy/install.sh $DOMAIN $EMAIL" >&2
  exit 1
fi
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [[ ! -f "$SRC/server.py" ]]; then
  echo "Run this from the Paper Desk code (server.py not found in $SRC)." >&2
  exit 1
fi

echo "== Packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
# python3-cryptography: web push; python3-pil: compressing pictures; sqlite3: inspecting files by hand
apt-get install -y -q python3 python3-cryptography python3-pil sqlite3 rsync curl gnupg debian-keyring debian-archive-keyring apt-transport-https
if ! command -v caddy >/dev/null; then
  # Caddy's official package repository (https://caddyserver.com/docs/install#debian-ubuntu-raspbian)
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q
  apt-get install -y -q caddy
fi

echo "== User and folders"
id paperdesk >/dev/null 2>&1 || useradd --system --home-dir /var/lib/paperdesk --shell /usr/sbin/nologin paperdesk
install -d -o paperdesk -g paperdesk -m 700 /var/lib/paperdesk /var/lib/paperdesk/data /var/lib/paperdesk/backups
install -d -o root -g paperdesk -m 750 /etc/paperdesk

echo "== Code -> /opt/paperdesk"
install -d -o root -g root -m 755 /opt/paperdesk
rsync -a --delete --exclude '.git' --exclude 'data/' --exclude 'backups/' --exclude '__pycache__' \
  --exclude '.env' --exclude '*.db' "$SRC/" /opt/paperdesk/
chown -R root:root /opt/paperdesk
chmod -R go-w /opt/paperdesk

echo "== Settings (/etc/paperdesk/env)"
if [[ ! -f /etc/paperdesk/env ]]; then
  umask 077
  sed -e "s/^PAPER_DESK_DOMAIN=.*/PAPER_DESK_DOMAIN=$DOMAIN/" \
      -e "s#^PAPER_DESK_BASE_URL=.*#PAPER_DESK_BASE_URL=https://$DOMAIN#" \
      -e "s/^VAPID_SUBJECT=.*/VAPID_SUBJECT=mailto:$EMAIL/" \
      -e "/^VAPID_PUBLIC_KEY=/d" -e "/^VAPID_PRIVATE_KEY=/d" \
      /opt/paperdesk/deploy/env.example > /etc/paperdesk/env
  # new web push keys for this server
  python3 /opt/paperdesk/tools/vapid_keys.py | grep -E '^VAPID_(PUBLIC|PRIVATE)_KEY=' >> /etc/paperdesk/env || \
    echo "Note: python3-cryptography is missing, so web push stays off." >&2
  chown root:paperdesk /etc/paperdesk/env
  chmod 640 /etc/paperdesk/env
  echo "Wrote /etc/paperdesk/env. Add GEMINI_API_KEY, SMTP_* and PAPER_DESK_BACKUP_COPY there."
else
  echo "Kept the existing /etc/paperdesk/env."
fi

echo "== First start: data files and the owner account"
OWNER_PASSWORD=""
if [[ ! -f "$(sed -n 's/^PAPER_DESK_DATA=//p' /etc/paperdesk/env | tail -n 1)/control.db" ]]; then
  OWNER_PASSWORD="$(python3 -c 'import secrets; print(secrets.token_urlsafe(15))')"
fi
# prepare_data creates control.db and the owner (with this password, only on the very first run), builds the
# syllabus table, and brings every institute's file up to date
# (the env file is not sourced: systemd reads values with spaces that a shell would run as commands)
DATA_DIR="$(sed -n 's/^PAPER_DESK_DATA=//p' /etc/paperdesk/env | tail -n 1)"
DATA_DIR="${DATA_DIR:-/var/lib/paperdesk/data}"
(cd /opt/paperdesk && runuser -u paperdesk -- env PAPER_DESK_OWNER_PASSWORD="$OWNER_PASSWORD" PAPER_DESK_DATA="$DATA_DIR" \
  python3 -s -c 'import server; server.prepare_data()' >/dev/null)

echo "== Services"
install -m 644 /opt/paperdesk/deploy/paperdesk.service /etc/systemd/system/paperdesk.service
install -m 644 /opt/paperdesk/deploy/paperdesk-backup.service /etc/systemd/system/paperdesk-backup.service
install -m 644 /opt/paperdesk/deploy/paperdesk-backup.timer /etc/systemd/system/paperdesk-backup.timer
systemctl daemon-reload
systemctl enable --now paperdesk.service paperdesk-backup.timer
systemctl restart paperdesk.service

echo "== Caddy"
if [[ -f /etc/caddy/Caddyfile ]] && ! grep -q 'Paper Desk behind Caddy' /etc/caddy/Caddyfile; then
  cp /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.before-paperdesk.$(date +%Y%m%d%H%M%S)"
fi
sed "s/__ACME_EMAIL__/$EMAIL/" /opt/paperdesk/deploy/Caddyfile > /etc/caddy/Caddyfile
install -d -o caddy -g caddy /var/log/caddy
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
systemctl enable caddy
systemctl reload caddy || systemctl restart caddy

if command -v ufw >/dev/null && ufw status | grep -q 'Status: active'; then
  ufw allow 80/tcp >/dev/null
  ufw allow 443/tcp >/dev/null
fi

echo "== Check"
for i in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:8000/api/health >/dev/null 2>&1; then break; fi
  sleep 0.5
done
curl -fsS http://127.0.0.1:8000/api/health && echo

echo
echo "Paper Desk is installed."
echo "  Owner panel: https://$DOMAIN/owner   (username: owner)"
if [[ -n "$OWNER_PASSWORD" ]]; then
  echo "  Owner password: $OWNER_PASSWORD"
  echo "  Write it down now; it is not stored anywhere in plain text. Change it after signing in."
fi
echo "  DNS: an A record for $DOMAIN and for *.$DOMAIN pointing at this server."
echo "  Next: set PAPER_DESK_BACKUP_COPY (docs/DEPLOY.md), then: sudo systemctl start paperdesk-backup"
