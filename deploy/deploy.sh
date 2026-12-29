#!/usr/bin/env bash
# Installs or updates casa on the server. Usage: deploy/deploy.sh [ssh-host]
#   code    -> /opt/casa (root-owned)       data -> /var/lib/casa/casa.db (user "casa")
#   config  -> /etc/casa/casa.env, written on the first deploy from the local .env (users and Google client)
#              with production values: secure cookie, Google login everywhere
#   data    -> first deploy only: an empty DB with the bills from ../facturas-servicios/raw.json, paid by BILLS_PAID_BY
#   public  -> Cloudflare tunnel to 127.0.0.1:8796 (Google login); manual, see CLAUDE.md
#   LAN     -> nginx site http://casa.lan (no login); the Pi-hole CNAME is manual
set -euo pipefail
HOST="${1:-server}"
# Defaults to the second account in the local ALLOWED_USERS
BILLS_PAID_BY="${BILLS_PAID_BY:-$(grep -m1 '^ALLOWED_USERS=' .env 2>/dev/null | cut -d= -f2 | cut -d, -f2 | cut -d: -f1)}"
cd "$(dirname "$0")/.."

ssh "$HOST" 'node -e "process.exit(+process.versions.node.split(\".\")[0] >= 24 ? 0 : 1)"' || { echo "The server needs Node >= 24"; exit 1; }

rsync -a --delete --exclude .git --exclude node_modules --exclude .env --exclude data --exclude test --exclude /alexa/ ./ "$HOST:/tmp/casa-deploy/"
if ssh "$HOST" 'sudo test ! -f /etc/casa/casa.env'; then
  [ -f .env ] || { echo "No /etc/casa/casa.env on the server and no local .env to take the users from"; exit 1; }
  { grep -E '^(ALLOWED_USERS|GOOGLE_CLIENT_ID)=' .env; printf 'COOKIE_SECURE=1\nLAN_NO_LOGIN=1\n'; } | ssh "$HOST" 'cat > /tmp/casa-deploy/casa.env'
fi
if ssh "$HOST" '[ ! -f /var/lib/casa/casa.db ]'; then
  scp -q ../facturas-servicios/raw.json "$HOST:/tmp/casa-deploy/raw.json"
fi

ssh "$HOST" BILLS_PAID_BY="$BILLS_PAID_BY" bash -s <<'REMOTE'
set -euo pipefail
SRC=/tmp/casa-deploy
id casa >/dev/null 2>&1 || sudo useradd --system --home-dir /var/lib/casa --shell /usr/sbin/nologin casa
sudo install -d -m 0750 -o casa -g casa /var/lib/casa
sudo install -d -m 0750 -o root -g casa /etc/casa
if [ -f "$SRC/casa.env" ]; then sudo install -m 0640 -o root -g casa "$SRC/casa.env" /etc/casa/casa.env; rm -f "$SRC/casa.env"; fi
RAW=""
if [ -f "$SRC/raw.json" ]; then RAW=$(mktemp); mv "$SRC/raw.json" "$RAW"; sudo chown casa "$RAW"; fi
sudo rsync -a --delete --chown=root:root "$SRC/" /opt/casa/
rm -rf "$SRC"
if [ -n "$RAW" ]; then
  sudo -u casa env NODE_ENV=production DB_PATH=/var/lib/casa/casa.db node /opt/casa/scripts/import-bills.js "$RAW" --paid-by "$BILLS_PAID_BY"
  sudo rm -f "$RAW"
fi
# bill PDFs are read by scripts/parse_bill.py, with the pypdf version its patterns were checked against
[ -x /opt/casa-py/bin/python ] || sudo python3 -m venv /opt/casa-py
sudo /opt/casa-py/bin/pip install -q --disable-pip-version-check -r /opt/casa/scripts/requirements.txt
sudo install -m 0644 /opt/casa/deploy/casa.service /etc/systemd/system/casa.service
sudo install -m 0644 /opt/casa/deploy/nginx-casa.conf /etc/nginx/sites-available/casa
sudo ln -sf /etc/nginx/sites-available/casa /etc/nginx/sites-enabled/casa
sudo nginx -t && sudo systemctl reload nginx
sudo systemctl daemon-reload
sudo systemctl enable casa >/dev/null 2>&1
sudo systemctl restart casa
sleep 2
systemctl --no-pager --lines=5 status casa
curl -fsS http://127.0.0.1:8796/api/config; echo
REMOTE
