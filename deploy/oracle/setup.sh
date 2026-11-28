#!/usr/bin/env bash
# One-command setup for DEFUSE: SABOTEUR on a fresh Ubuntu server
# (Oracle Cloud "Always Free" Ampere VM recommended: up to 4 CPU / 24 GB RAM, $0).
#
# Usage (on the server, as the default 'ubuntu' user):
#   curl -fsSL https://raw.githubusercontent.com/jateen1906-ship-it/pro-1-/main/deploy/oracle/setup.sh | bash
#
# Optional: DOMAIN=play.example.com bash setup.sh   (otherwise a free <ip>.sslip.io domain is used)
set -euo pipefail

REPO="https://github.com/jateen1906-ship-it/pro-1-.git"
APP_DIR="/opt/defuse-saboteur"
PUBLIC_IP="$(curl -fsS https://api.ipify.org)"
DOMAIN="${DOMAIN:-$(echo "$PUBLIC_IP" | tr '.' '-').sslip.io}"

echo "==> Installing Node.js 20, git and Caddy (automatic HTTPS)"
sudo apt-get update -y
sudo apt-get install -y curl git debian-keyring debian-archive-keyring apt-transport-https gnupg
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
sudo apt-get update -y
sudo apt-get install -y caddy

echo "==> Fetching the game"
if [ -d "$APP_DIR/.git" ]; then
  sudo git -C "$APP_DIR" pull --ff-only
else
  sudo git clone "$REPO" "$APP_DIR"
fi
sudo chown -R "$USER":"$USER" "$APP_DIR"
cd "$APP_DIR" && npm ci --omit=dev

echo "==> Configuring limits for a big free server"
cat > "$APP_DIR/.env" <<EOF
PORT=3000
NODE_ENV=production
CORS_ORIGIN=*
MAX_CONNECTIONS=5000
MAX_ROOMS=2000
MAX_MEMORY_MB=3000
EOF

echo "==> Creating the always-on service (auto-restarts on crash and reboot)"
sudo tee /etc/systemd/system/defuse.service >/dev/null <<EOF
[Unit]
Description=DEFUSE: SABOTEUR game server
After=network.target

[Service]
User=$USER
WorkingDirectory=$APP_DIR
ExecStart=/usr/bin/node --max-old-space-size=3072 src/server.js
Restart=always
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now defuse

echo "==> HTTPS reverse proxy for $DOMAIN"
sudo tee /etc/caddy/Caddyfile >/dev/null <<EOF
$DOMAIN {
  encode gzip
  reverse_proxy 127.0.0.1:3000
}
EOF
sudo systemctl restart caddy

echo "==> Opening ports 80/443 in the OS firewall (Oracle images block them by default)"
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo apt-get install -y iptables-persistent >/dev/null 2>&1 || true
sudo netfilter-persistent save || true

echo "==> Daily auto-update from GitHub (only if tests pass)"
sudo tee /usr/local/bin/defuse-update >/dev/null <<EOF
#!/usr/bin/env bash
set -e
cd $APP_DIR
git fetch -q origin main
[ "\$(git rev-parse HEAD)" = "\$(git rev-parse origin/main)" ] && exit 0
git reset -q --hard origin/main
npm ci -q
npm test && npm prune -q --omit=dev && sudo systemctl restart defuse
EOF
sudo chmod +x /usr/local/bin/defuse-update
( crontab -l 2>/dev/null | grep -v defuse-update; echo "15 4 * * * /usr/local/bin/defuse-update >> $APP_DIR/update.log 2>&1" ) | crontab -

sleep 3
echo ""
echo "============================================================"
echo " DONE!  Your game:  https://$DOMAIN"
echo " Health check:      https://$DOMAIN/health"
echo " Logs:              journalctl -u defuse -f"
echo " Manual update:     defuse-update"
echo "============================================================"
