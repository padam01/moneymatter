# MoneyMatter IMAP Receipt Watcher (Raspberry Pi 4)

Lightweight, zero-dependency Python 3 script that checks **one or multiple** Gmail/IMAP accounts sequentially (`concurrency = 1`) and uploads PDF/JPG/PNG/WebP invoices and receipts to MoneyMatter via `POST /api/v1/webhooks/receipt/:token`.

- **Zero extra RAM while idle** (runs via `cron` every 20 minutes).
- **Zero pip installs** (Python 3 stdlib only).
- **Multi-account safe:** define `IMAP_ACCOUNTS=gmail1,gmail2` in a single `.env`; if one login fails, the others still run.
- **Shared deduplication:** identical forwarded copies across accounts are uploaded only once.
- **Optional `IMAP_STARTTLS=1`:** works with Proton Mail Bridge too (`127.0.0.1:1143`).

## Quick Setup on Raspberry Pi

```bash
cp /home/pala/imap-receipt-watcher/.env.example /home/pala/imap-receipt-watcher/.env
chmod 600 /home/pala/imap-receipt-watcher/.env
nano /home/pala/imap-receipt-watcher/.env
```

1. Test safely first (no uploads):
   ```bash
   DRY_RUN=1 python3 /home/pala/imap-receipt-watcher/imap_receipt_watcher.py
   ```
2. Run one real sync:
   ```bash
   python3 /home/pala/imap-receipt-watcher/imap_receipt_watcher.py
   ```
3. Cron every 20 minutes (`crontab -e`):
   ```cron
   */20 * * * * /usr/bin/flock -n /tmp/mm-imap.lock /usr/bin/python3 /home/pala/imap-receipt-watcher/imap_receipt_watcher.py >> /home/pala/imap-receipt-watcher/watcher.log 2>&1
   ```
