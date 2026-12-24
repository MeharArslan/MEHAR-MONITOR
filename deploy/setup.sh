#!/bin/sh
# Makes .env with random secrets (never overwrites one) and starts the server.
set -eu; cd "$(dirname "$0")"
if [ ! -f .env ]; then
  IP=${1:?Use: ./setup.sh PUBLIC_IP}; umask 077
  { echo "PUBLIC_IP=$IP"; echo "DB_PASSWORD=$(openssl rand -hex 24)"; echo "JWT_SECRET=$(openssl rand -hex 32)"; echo "TURN_SECRET=$(openssl rand -hex 32)"; echo "REGISTRATION=open"; } > .env
  echo "Made .env with new secrets. Keep a copy somewhere safe."
fi
docker compose up -d --build
i=0; until curl -fsS http://127.0.0.1:8095/health; do i=$((i+1)); [ $i -gt 40 ] && { docker compose logs --tail 40 api; exit 1; }; sleep 2; done; echo; echo "The server is running on 127.0.0.1:8095. Next: Nginx and HTTPS, see docs/DEPLOY.md."
