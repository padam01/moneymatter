# MoneyMatter IMAP Receipt Watcher (Raspberry Pi 4)

Lightweight, zero-dependency Python 3 script that checks an email mailbox periodically and uploads PDF/JPG/PNG/WebP invoices and receipts to MoneyMatter via `POST /api/v1/webhooks/receipt/:token`.

- **Zero extra RAM while idle** (runs via `cron` every 20 minutes).
- **Zero pip installs** (Python 3 stdlib only).
- **Concurrency = 1** (safe for Raspberry Pi 4 with 1.6 GB RAM).
- **Safe matching:** attaches to an existing expense within ±5 days when the amount matches, otherwise saves a `planned` placeholder transaction so synced bank balances never drift.

## Quick Setup on Raspberry Pi

```bash
mkdir -p ~/imap-receipt-watcher
cp scripts/imap-receipt-watcher/imap_receipt_watcher.py ~/imap-receipt-watcher/
cp scripts/imap-receipt-watcher/.env.example ~/imap-receipt-watcher/.env
chmod 600 ~/imap-receipt-watcher/.env
nano ~/imap-receipt-watcher/.env
```

1. Test safely first (no uploads):
   ```bash
   DRY_RUN=1 python3 ~/imap-receipt-watcher/imap_receipt_watcher.py
   ```
2. Run one real sync:
   ```bash
   python3 ~/imap-receipt-watcher/imap_receipt_watcher.py
   ```
3. Schedule every 20 minutes with `crontab -e`:
   ```cron
   */20 * * * * /usr/bin/flock -n /tmp/mm-imap.lock /usr/bin/python3 /home/pala/imap-receipt-watcher/imap_receipt_watcher.py >> /home/pala/imap-receipt-watcher/watcher.log 2>&1
   ```

(`flock` guarantees two runs can never overlap on the Pi.)
