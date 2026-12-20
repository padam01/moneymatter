#!/usr/bin/env python3
"""Lightweight, zero-dependency IMAP receipt/invoice watcher for MoneyMatter.

Designed for Raspberry Pi 4 (1.6 GB RAM):
- Uses Python 3 standard library only (no pip install needed).
- Strict concurrency = 1 (processes attachments sequentially).
- Runs once per invocation (schedule via cron every 15-30 min for ~0 MB idle RAM).
- Deduplicates locally (JSON state file) AND remotely (email Message-ID + filename hash).
"""

from __future__ import annotations

import datetime as dt
import email
import email.header
import email.utils
import hashlib
import imaplib
import json
import os
import re
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Optional

ALLOWED_EXTENSIONS = {".pdf", ".jpg", ".jpeg", ".png", ".webp"}
ALLOWED_MIME_TYPES = {
    "application/pdf",
    "image/jpeg",
    "image/png",
    "image/webp",
}
MAX_FILE_BYTES = 10 * 1024 * 1024  # 10 MB (matches MoneyMatter backend)


def load_dotenv(path: Path) -> None:
    if not path.is_file():
        return
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        os.environ.setdefault(key, value)


def decode_mime_header(value: Optional[str]) -> str:
    if not value:
        return ""
    parts = email.header.decode_header(value)
    decoded: list[str] = []
    for chunk, charset in parts:
        if isinstance(chunk, bytes):
            enc = charset or "utf-8"
            try:
                decoded.append(chunk.decode(enc, errors="replace"))
            except LookupError:
                decoded.append(chunk.decode("utf-8", errors="replace"))
        else:
            decoded.append(str(chunk))
    return " ".join(s.strip() for s in decoded if s).strip()


def split_csv_env(name: str, default: str = "") -> list[str]:
    raw = os.environ.get(name, default)
    return [item.strip().lower() for item in raw.split(",") if item.strip()]


def load_seen(state_file: Path) -> set[str]:
    if not state_file.is_file():
        return set()
    try:
        data = json.loads(state_file.read_text(encoding="utf-8"))
        if isinstance(data, list):
            return set(str(x) for x in data)
    except Exception as exc:
        print(f"[warn] Could not read state file {state_file}: {exc}", file=sys.stderr)
    return set()


def save_seen(state_file: Path, seen: set[str]) -> None:
    state_file.parent.mkdir(parents=True, exist_ok=True)
    # Keep last 2000 keys to prevent unbounded growth
    trimmed = sorted(seen)[-2000:]
    tmp = state_file.with_suffix(".tmp")
    tmp.write_text(json.dumps(trimmed, indent=2), encoding="utf-8")
    tmp.replace(state_file)


def detect_mime_from_bytes(payload: bytes) -> Optional[str]:
    if payload.startswith(b"%PDF-"):
        return "application/pdf"
    if len(payload) >= 3 and payload[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if payload.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if len(payload) >= 12 and payload[:4] == b"RIFF" and payload[8:12] == b"WEBP":
        return "image/webp"
    return None


def looks_like_receipt_email(
    subject: str,
    sender: str,
    body_preview: str,
    keywords: list[str],
    senders: list[str],
) -> bool:
    sender_low = sender.lower()
    if senders and any(allowed in sender_low for allowed in senders):
        return True
    if not keywords:
        return True
    haystack = f"{subject} {sender} {body_preview}".lower()
    return any(kw in haystack for kw in keywords)


def parse_email_date(msg: email.message.Message) -> str:
    raw_date = msg.get("Date")
    if not raw_date:
        return dt.datetime.now(dt.timezone.utc).isoformat()
    try:
        parsed = email.utils.parsedate_to_datetime(raw_date)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return parsed.isoformat()
    except Exception:
        return dt.datetime.now(dt.timezone.utc).isoformat()


def extract_body_preview(msg: email.message.Message) -> str:
    chunks: list[str] = []
    if msg.is_multipart():
        for part in msg.walk():
            ctype = part.get_content_type()
            disp = (part.get("Content-Disposition") or "").lower()
            if ctype == "text/plain" and "attachment" not in disp:
                payload = part.get_payload(decode=True)
                if payload:
                    charset = part.get_content_charset() or "utf-8"
                    chunks.append(payload.decode(charset, errors="replace"))
    elif msg.get_content_type() == "text/plain":
        payload = msg.get_payload(decode=True)
        if payload:
            charset = msg.get_content_charset() or "utf-8"
            chunks.append(payload.decode(charset, errors="replace"))
    text = re.sub(r"\s+", " ", " ".join(chunks)).strip()
    return text[:2000]


def upload_attachment(
    endpoint_url: str,
    payload: bytes,
    mime_type: str,
    filename: str,
    subject: str,
    sender: str,
    message_id: str,
    iso_date: str,
    auto_extract: bool,
    insecure_tls: bool,
) -> tuple[int, str]:
    qs = urllib.parse.urlencode({"autoExtract": "1" if auto_extract else "0"})
    sep = "&" if "?" in endpoint_url else "?"
    url = f"{endpoint_url}{sep}{qs}"

    headers = {
        "Content-Type": mime_type,
        "X-Filename": urllib.parse.quote(filename, safe=""),
        "X-Email-Subject": urllib.parse.quote(subject[:200], safe=""),
        "X-Email-Sender": urllib.parse.quote(sender[:160], safe=""),
        "X-Email-Message-Id": urllib.parse.quote(message_id[:200], safe=""),
        "X-Email-Date": urllib.parse.quote(iso_date, safe=""),
    }

    req = urllib.request.Request(url, data=payload, headers=headers, method="POST")
    ctx = ssl._create_unverified_context() if insecure_tls else ssl.create_default_context()
    with urllib.request.urlopen(req, timeout=60, context=ctx) as resp:
        return resp.status, resp.read().decode("utf-8", errors="replace")


def main() -> int:
    script_dir = Path(__file__).resolve().parent
    env_file = Path(os.environ.get("ENV_FILE", script_dir / ".env"))
    load_dotenv(env_file)

    imap_host = os.environ.get("IMAP_HOST", "").strip()
    imap_port = int(os.environ.get("IMAP_PORT", "993"))
    imap_user = os.environ.get("IMAP_USER", "").strip()
    imap_pass = os.environ.get("IMAP_PASSWORD", "").strip()
    imap_folder = os.environ.get("IMAP_FOLDER", "INBOX").strip()
    lookback_days = int(os.environ.get("IMAP_LOOKBACK_DAYS", "14"))
    max_messages = int(os.environ.get("IMAP_MAX_MESSAGES", "40"))

    mm_base_url = os.environ.get("MONEYMATTER_URL", "").strip().rstrip("/")
    webhook_token = os.environ.get("MONEYMATTER_WEBHOOK_TOKEN", "").strip()
    auto_extract = os.environ.get("AUTO_EXTRACT", "1").strip() not in {"0", "false", "no"}
    dry_run = os.environ.get("DRY_RUN", "0").strip() in {"1", "true", "yes"}
    insecure_tls = os.environ.get("INSECURE_TLS", "0").strip() in {"1", "true", "yes"}
    mark_seen = os.environ.get("IMAP_MARK_SEEN", "0").strip() in {"1", "true", "yes"}

    keywords = split_csv_env(
        "FILTER_KEYWORDS",
        "számla,szamla,nyugta,blokk,e-nyugta,bizonylat,invoice,receipt,order confirmation,fizetés,rendelés",
    )
    allowed_senders = split_csv_env("FILTER_SENDERS", "")
    state_file = Path(os.environ.get("STATE_FILE", script_dir / "seen_receipts.json"))

    if not imap_host or not imap_user or not imap_pass:
        print("[error] Missing IMAP_HOST, IMAP_USER, or IMAP_PASSWORD", file=sys.stderr)
        return 2
    if not dry_run and (not mm_base_url or not webhook_token):
        print("[error] Missing MONEYMATTER_URL or MONEYMATTER_WEBHOOK_TOKEN", file=sys.stderr)
        return 2

    endpoint_url = f"{mm_base_url}/api/v1/webhooks/receipt/{webhook_token}"
    seen = load_seen(state_file)
    since_date = (dt.date.today() - dt.timedelta(days=lookback_days)).strftime("%d-%b-%Y")

    print(f"[info] Connecting to {imap_host}:{imap_port} folder={imap_folder} since={since_date} dry_run={dry_run}")

    uploaded = 0
    skipped = 0
    errors = 0

    with imaplib.IMAP4_SSL(imap_host, imap_port) as client:
        client.login(imap_user, imap_pass)
        status, _ = client.select(imap_folder, readonly=not mark_seen)
        if status != "OK":
            print(f"[error] Failed to open IMAP folder {imap_folder}", file=sys.stderr)
            return 1

        status, data = client.search(None, f"(SINCE {since_date})")
        if status != "OK" or not data or not data[0]:
            print("[info] No emails found in lookback window.")
            return 0

        msg_ids = data[0].split()[-max_messages:]
        print(f"[info] Scanning {len(msg_ids)} recent email(s) sequentially...")

        for num in reversed(msg_ids):
            try:
                status, msg_data = client.fetch(num, "(RFC822)")
                if status != "OK" or not msg_data or not isinstance(msg_data[0], tuple):
                    continue
                msg = email.message_from_bytes(msg_data[0][1])
                subject = decode_mime_header(msg.get("Subject"))
                sender = decode_mime_header(msg.get("From"))
                message_id = (msg.get("Message-ID") or "").strip()
                iso_date = parse_email_date(msg)
                body_preview = extract_body_preview(msg)

                if not looks_like_receipt_email(subject, sender, body_preview, keywords, allowed_senders):
                    skipped += 1
                    continue

                for part in msg.walk():
                    raw_filename = decode_mime_header(part.get_filename())
                    if not raw_filename:
                        continue
                    ext = Path(raw_filename).suffix.lower()
                    ctype_hdr = (part.get_content_type() or "").lower()
                    if ext not in ALLOWED_EXTENSIONS and ctype_hdr not in ALLOWED_MIME_TYPES:
                        continue

                    payload = part.get_payload(decode=True)
                    if not payload:
                        continue
                    if len(payload) > MAX_FILE_BYTES:
                        print(f"[skip] Too large ({len(payload)} bytes): {raw_filename}")
                        continue

                    detected_mime = detect_mime_from_bytes(payload)
                    if not detected_mime:
                        print(f"[skip] Unsupported magic bytes: {raw_filename}")
                        continue

                    dedup_key = hashlib.sha256(
                        f"{message_id}::{raw_filename.lower()}::{len(payload)}".encode("utf-8")
                    ).hexdigest()[:24]
                    if dedup_key in seen:
                        skipped += 1
                        continue

                    if dry_run:
                        print(f"[dry-run] Would upload: {raw_filename} ({detected_mime}, {len(payload)}B) | {subject} | {sender}")
                        uploaded += 1
                        continue

                    code, resp_text = upload_attachment(
                        endpoint_url=endpoint_url,
                        payload=payload,
                        mime_type=detected_mime,
                        filename=raw_filename,
                        subject=subject,
                        sender=sender,
                        message_id=message_id,
                        iso_date=iso_date,
                        auto_extract=auto_extract,
                        insecure_tls=insecure_tls,
                    )
                    print(f"[ok] HTTP {code} {raw_filename} -> {resp_text[:180]}")
                    seen.add(dedup_key)
                    save_seen(state_file, seen)
                    uploaded += 1

                    if mark_seen:
                        client.store(num, "+FLAGS", "\\Seen")
            except urllib.error.HTTPError as exc:
                err_body = exc.read().decode("utf-8", errors="replace")[:200]
                print(f"[error] Upload failed HTTP {exc.code}: {err_body}", file=sys.stderr)
                errors += 1
            except Exception as exc:
                print(f"[error] Failed processing email {num!r}: {exc}", file=sys.stderr)
                errors += 1

    print(f"[done] uploaded={uploaded} skipped={skipped} errors={errors}")
    return 1 if errors and uploaded == 0 else 0


if __name__ == "__main__":
    raise SystemExit(main())
