# Moving to a bigger free server (Oracle Cloud Always Free)

Do this when `/health` regularly shows `players` above 200 or `atCapacity: true`.
The Oracle free server is roughly 10–20× the capacity of Render's free plan, at $0.

## 1. Create the server (about 15 minutes, one time)
1. Sign up at https://www.oracle.com/cloud/free/. A card is asked for **identity check only**. Always Free resources are never charged. Pick a home region close to your players (e.g. Mumbai or Hyderabad).
2. Console → **Compute → Instances → Create instance**:
   - Image: **Ubuntu 22.04**
   - Shape: **Ampere → VM.Standard.A1.Flex**, 2 OCPU and 12 GB RAM (stays inside Always Free)
   - Download the SSH key it offers.
3. Open the instance → **Subnet → Default Security List → Add Ingress Rules**:
   source `0.0.0.0/0`, TCP, destination ports `80,443`.

> If you get "Out of capacity" for Ampere, try again later or pick another availability domain. This is common and temporary.

## 2. Install the game (one command)
SSH in (`ssh -i your-key.key ubuntu@YOUR_IP`) and run:
```bash
curl -fsSL https://raw.githubusercontent.com/jateen1906-ship-it/pro-1-/main/deploy/oracle/setup.sh | bash
```
It prints your HTTPS link, such as `https://140-238-1-2.sslip.io`.

## 3. Switch players over
- Update the iframe `src` on itch.io, CrazyGames and other portals to the new link.
- Keep the Render site running for a week so old links still work, then suspend it in the Render dashboard.

## What the script sets up
- Node.js service that restarts on crash or reboot (`systemd`)
- Free automatic HTTPS (Caddy + Let's Encrypt, free `sslip.io` domain)
- Higher limits: 5000 connections, 2000 rooms, 3 GB memory
- Daily auto-update from GitHub at 04:15. It only restarts if `npm test` passes.
