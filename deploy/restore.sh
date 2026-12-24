#!/bin/sh
# Replaces ALL current data with a backup. Use: ./restore.sh FILE
set -eu; F=$(readlink -f "${1:?Use: ./restore.sh FILE}"); cd "$(dirname "$0")"; [ -s "$F" ]
printf 'All current data will be replaced by %s. Type YES: ' "$F"; read -r A; [ "$A" = YES ] || exit 1
docker compose stop api
docker compose exec -T db pg_restore -U monitor -d monitor --clean --if-exists --no-owner --single-transaction < "$F"
docker compose start api; echo "Restored."
