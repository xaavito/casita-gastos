#!/usr/bin/env bash
# Regenerates every screenshot in docs/screenshots from a demo DB with made-up data, and docs/architecture.png. Usage: scripts/screenshots.sh
set -euo pipefail
cd "$(dirname "$0")/.."
TMP=$(mktemp -d); PORT=8799
trap 'kill $SERVER 2>/dev/null || true; rm -rf "$TMP"' EXIT
node scripts/demo-db.js "$TMP/demo.db"
DB_PATH="$TMP/demo.db" PORT=$PORT HOST=127.0.0.1 ALLOWED_USERS=ana@example.com:Ana,beto@example.com:Beto \
  LAN_NO_LOGIN=1 DEV_LOGIN=1 FX=0 PUSH_HOURS=10,13,18 GOOGLE_CLIENT_ID= node server.js > "$TMP/server.log" 2>&1 &
SERVER=$!
for _ in $(seq 50); do curl -fs "http://127.0.0.1:$PORT/api/config" >/dev/null && break; sleep 0.2; done
rm -f docs/screenshots/*.png
node scripts/screenshots.mjs "http://127.0.0.1:$PORT" docs/screenshots
# The architecture image, from its HTML source
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --hide-scrollbars --force-device-scale-factor=2 \
  --window-size=1340,1190 --screenshot="$PWD/docs/architecture.png" "file://$PWD/docs/architecture.html" 2>/dev/null
