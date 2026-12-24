#!/bin/sh
# Daily: 15 3 * * * /opt/mehar-monitor/deploy/backup.sh   (keeps 14 days, readable by root only)
set -eu; cd "$(dirname "$0")"; umask 077; D=${BACKUP_DIR:-/var/backups/mehar-monitor}; mkdir -p "$D"
F="$D/monitor-$(date +%Y%m%d-%H%M%S).dump"
docker compose exec -T db pg_dump -U monitor -Fc monitor > "$F.part"; [ -s "$F.part" ]; mv "$F.part" "$F"
find "$D" -name 'monitor-*.dump' -mtime +14 -delete; echo "$F"
