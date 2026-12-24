# Server setup

Needs: a VPS with 1 vCPU, 1 GB RAM and 10 GB disk free, Docker with Compose, Nginx, and a (sub)domain that points to it.
Ports: 80 and 443 TCP, **3479 TCP and UDP**, **50000-50200 UDP**. Open them in the VPS firewall and in the hosting panel. Port 8095 stays local.

## 1. Before anything: see what is already there
```bash
ss -lntup | grep -E ':(80|443|3479|8095) ' ; docker --version ; nginx -v
```
If 3479 or 8095 is taken, change it in `deploy/docker-compose.yml`. Other apps, their databases and an existing coturn on 3478 are not touched. If 80/443 belong to something other than Nginx (Caddy, a container), add the domain there instead: it must forward to `127.0.0.1:8095` with WebSocket support and send the visitor's address in `X-Forwarded-For`.

## 2. Start
```bash
# put the project in /opt/mehar-monitor
cd /opt/mehar-monitor/deploy && ./setup.sh YOUR_VPS_IP
```
This makes `.env` with random secrets, starts PostgreSQL, the API and TURN, and creates the tables.

## 3. HTTPS (the app refuses plain http)
```bash
cp nginx.conf /etc/nginx/sites-available/mehar-monitor
sed -i 's/monitor.example.com/YOUR_DOMAIN/' /etc/nginx/sites-available/mehar-monitor
ln -s /etc/nginx/sites-available/mehar-monitor /etc/nginx/sites-enabled/
nginx -t && systemctl reload nginx && certbot --nginx -d YOUR_DOMAIN
curl https://YOUR_DOMAIN/health
```

## 4. Close registration
Make your parent account in the app, then set `REGISTRATION=closed` in `deploy/.env` and run `docker compose up -d`.

## Backup and restore
```bash
./backup.sh                 # writes to /var/backups/mehar-monitor, keeps 14 days
crontab -e                  # 15 3 * * * /opt/mehar-monitor/deploy/backup.sh
./restore.sh FILE.dump      # replaces everything, asks first
```
Backups hold locations and account data. Copy them off the VPS only encrypted. Keep a copy of `.env` too.

## Update and help
```bash
git pull && docker compose up -d --build                         # migrations run by themselves
docker compose logs --tail 50 api
docker compose exec api node src/cli.js reset-password you@mail   # lost password and recovery code
```

## Cost
No subscription and no per-use quota, but not unlimited: the VPS, its bandwidth and its disk are the limits. A direct session uses no server traffic. When networks need the relay, the server receives and sends the stream, so per hour of one session at the upper limit:

| Quality | Limit | Relay traffic per hour |
|---|---|---|
| Microphone only | about 40 kbit/s | about 40 MB |
| Low | 0.4 Mbit/s | about 0.4 GB |
| Medium | 1.1 Mbit/s | about 1 GB |
| High | 2.6 Mbit/s | about 2.3 GB |

Mobile data on each phone is about half of the relay figure.

## Security
- Passwords: scrypt with a random salt. Login tokens are stored only as SHA-256.
- Access lasts 15 minutes. Refresh tokens change on every use; an old one used later closes that login.
- TURN logins are made per session and end after 12 hours.
- To cancel every login at once, change `JWT_SECRET` **and** run `docker compose exec db psql -U monitor -c "update refresh_tokens set revoked_at=now()"`. Linked phones must then be linked again.
- Location is stored as normal rows, not end-to-end encrypted: whoever controls the VPS can read it. Live picture and sound are encrypted between the phones and never stored.
