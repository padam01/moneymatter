#!/usr/bin/env python3
"""Lightweight, zero-dependency multi-account IMAP receipt/invoice watcher for MoneyMatter.

Designed for Raspberry Pi 4 (1.6 GB RAM):
- Uses Python 3 standard library only (no pip install needed).
- Supports 1 account (IMAP_HOST/IMAP_USER/IMAP_PASSWORD) OR multiple accounts
  via IMAP_ACCOUNTS=gmail1,gmail2 (each using IMAP_<LABEL>_USER/PASSWORD/...).
- Strict concurrency = 1 (processes accounts & attachments sequentially).
- Error-isolated per account (one failing login never blocks the other accounts).
- Optional IMAP_STARTTLS=1 for Proton Mail Bridge (127.0.0.1:1143).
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
import tempfile
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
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
DEFAULT_MIN_IMAGE_BYTES = 25 * 1024  # 25 KB (skips email logos, icons, and signatures)
DEFAULT_FILTER_KEYWORDS = "szamla,nyugta,blokk,e-nyugta,bizonylat,invoice,receipt"
DEFAULT_EXCLUDE_FILENAME_KEYWORDS = (
    "aszf,_asf_,asf_,asf-,altalanos,szerzodes,feltetel,elallas,tajekoztato,adatlap,garancia,"
    "jegy-,jegy_,ticket,boarding,terms,conditions,privacy,adatvedel,withdrawal,"
    "policy,brochure,katalogus,hasznalati,utmutato"
)


def strip_accents_lower(text: str) -> str:
    nfkd = unicodedata.normalize("NFKD", text or "")
    return "".join(ch for ch in nfkd if not unicodedata.combining(ch)).lower()


def normalize_imap_password(host: str, password: str) -> str:
    # Gmail App Passwords are strictly 16 letters; strip spaces/hyphens users sometimes paste.
    if "gmail.com" in host.lower():
        cleaned = re.sub(r"[\s-]+", "", password)
        if len(cleaned) == 16 and cleaned.isalpha():
            return cleaned
    return password


@dataclass
class ImapAccount:
    label: str
    host: str
    port: int
    user: str
    password: str
    folder: str
    starttls: bool


IMAP_MONTHS = (
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
)


def format_imap_date(d: dt.date) -> str:
    return f"{d.day:02d}-{IMAP_MONTHS[d.month - 1]}-{d.year}"


def load_dotenv(path: Path) -> None:
    if not path.is_file():
        return
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ('"', "'"):
            value = value[1:-1]
        os.environ.setdefault(key, value)


def parse_bool(value: Optional[str], default: bool = False) -> bool:
    if value is None or value == "":
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def load_accounts() -> list[ImapAccount]:
    raw_list = os.environ.get("IMAP_ACCOUNTS", "").strip()
    default_host = os.environ.get("IMAP_HOST", "imap.gmail.com").strip()
    default_port = int(os.environ.get("IMAP_PORT", "993"))
    default_folder = os.environ.get("IMAP_FOLDER", "INBOX").strip()
    default_starttls = parse_bool(os.environ.get("IMAP_STARTTLS"), False)

    if not raw_list:
        host = os.environ.get("IMAP_HOST", "").strip()
        user = os.environ.get("IMAP_USER", "").strip()
        password = os.environ.get("IMAP_PASSWORD", "").strip()
        if not host or not user or not password:
            return []
        return [
            ImapAccount(
                label="default",
                host=host,
                port=default_port,
                user=user,
                password=normalize_imap_password(host, password),
                folder=default_folder,
                starttls=default_starttls,
            )
        ]

    accounts: list[ImapAccount] = []
    for raw_label in raw_list.split(","):
        label = raw_label.strip()
        if not label:
            continue
        prefix = f"IMAP_{re.sub(r'[^A-Za-z0-9]+', '_', label).upper()}_"
        host = os.environ.get(f"{prefix}HOST", default_host).strip()
        port_raw = os.environ.get(f"{prefix}PORT", "").strip()
        port = int(port_raw) if port_raw else default_port
        user = os.environ.get(f"{prefix}USER", "").strip()
        password = os.environ.get(f"{prefix}PASSWORD", "").strip()
        folder = os.environ.get(f"{prefix}FOLDER", default_folder).strip()
        starttls = parse_bool(os.environ.get(f"{prefix}STARTTLS"), default_starttls)

        if not host or not user or not password:
            print(
                f"[warn] Skipping account '{label}' (missing {prefix}USER or {prefix}PASSWORD)",
                file=sys.stderr,
            )
            continue

        accounts.append(
            ImapAccount(
                label=label,
                host=host,
                port=port,
                user=user,
                password=normalize_imap_password(host, password),
                folder=folder,
                starttls=starttls,
            )
        )
    return accounts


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
    return "".join(decoded).strip()


def split_csv_env(name: str, default: str = "") -> list[str]:
    raw = os.environ.get(name, default)
    return [strip_accents_lower(item.strip()) for item in raw.split(",") if item.strip()]


def load_seen(state_file: Path) -> dict[str, None]:
    if not state_file.is_file():
        return {}
    try:
        data = json.loads(state_file.read_text(encoding="utf-8"))
        if isinstance(data, list):
            return dict.fromkeys(str(x) for x in data)
    except Exception as exc:
        print(f"[warn] Could not read state file {state_file}: {exc}", file=sys.stderr)
    return {}


def save_seen(state_file: Path, seen: dict[str, None]) -> None:
    state_file.parent.mkdir(parents=True, exist_ok=True)
    # Keep last 4000 keys in insertion order to prevent unbounded growth across multiple accounts
    if len(seen) > 4000:
        for old_key in list(seen.keys())[:-4000]:
            seen.pop(old_key, None)
    trimmed = list(seen.keys())[-4000:]
    tmp_path: Optional[Path] = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=state_file.parent,
            prefix=f".{state_file.stem}.",
            suffix=".tmp",
            delete=False,
        ) as tmp_file:
            tmp_path = Path(tmp_file.name)
            tmp_file.write(json.dumps(trimmed, indent=2))
            tmp_file.flush()
            os.fsync(tmp_file.fileno())
        os.replace(tmp_path, state_file)
    except Exception:
        if tmp_path is not None and tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise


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
    exclude_senders: list[str],
) -> bool:
    sender_low = strip_accents_lower(sender)
    if exclude_senders and any(blocked in sender_low for blocked in exclude_senders):
        return False
    if senders and any(allowed in sender_low for allowed in senders):
        return True
    if not keywords:
        return True
    haystack = strip_accents_lower(f"{subject} {sender} {body_preview}")
    return any(kw in haystack for kw in keywords)


def filename_matches_filters(
    filename: str,
    exclude_keywords: list[str],
    require_keywords: list[str],
) -> bool:
    name_norm = strip_accents_lower(filename)
    if exclude_keywords and any(bad in name_norm for bad in exclude_keywords):
        return False
    if require_keywords and not any(good in name_norm for good in require_keywords):
        return False
    return True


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

    ctx = ssl._create_unverified_context() if insecure_tls else ssl.create_default_context()
    max_retries = 3
    for attempt in range(max_retries + 1):
        req = urllib.request.Request(url, data=payload, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=60, context=ctx) as resp:
                return resp.status, resp.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as exc:
            if exc.code == 429 and attempt < max_retries:
                retry_after_raw = exc.headers.get("Retry-After") if exc.headers else None
                delay = float(retry_after_raw) if retry_after_raw and retry_after_raw.isdigit() else float(2 ** attempt)
                time.sleep(min(delay, 30.0))
                continue
            raise


def open_imap_connection(account: ImapAccount, insecure_tls: bool) -> imaplib.IMAP4:
    ctx = ssl._create_unverified_context() if insecure_tls else ssl.create_default_context()
    if account.starttls:
        client = imaplib.IMAP4(account.host, account.port, timeout=30)
        try:
            client.starttls(ssl_context=ctx)
        except Exception:
            try:
                client.shutdown()
            except Exception:
                pass
            raise
        return client
    return imaplib.IMAP4_SSL(account.host, account.port, ssl_context=ctx, timeout=30)


def scan_account(
    account: ImapAccount,
    endpoint_url: str,
    seen: dict[str, None],
    state_file: Path,
    since_date: str,
    max_messages: int,
    keywords: list[str],
    allowed_senders: list[str],
    exclude_senders: list[str],
    exclude_filename_keywords: list[str],
    require_filename_keywords: list[str],
    min_image_bytes: int,
    pdf_only: bool,
    auto_extract: bool,
    dry_run: bool,
    insecure_tls: bool,
    mark_seen: bool,
) -> tuple[int, int, int]:
    uploaded = 0
    skipped = 0
    errors = 0

    mode = "STARTTLS" if account.starttls else "SSL"
    print(
        f"[account={account.label}] Connecting to {account.host}:{account.port} ({mode}) "
        f"folder={account.folder} since={since_date} dry_run={dry_run}"
    )

    with open_imap_connection(account, insecure_tls) as client:
        client.login(account.user, account.password)
        folder_arg = (
            account.folder
            if (len(account.folder) >= 2 and account.folder.startswith('"') and account.folder.endswith('"'))
            else f'"{account.folder}"'
        )
        status, _ = client.select(folder_arg, readonly=not mark_seen)
        if status != "OK":
            print(f"[account={account.label}] [error] Failed to open folder {account.folder}", file=sys.stderr)
            return 0, 0, 1

        status, data = client.search(None, f"(SINCE {since_date})")
        if status != "OK" or not data or not data[0]:
            print(f"[account={account.label}] No emails found in lookback window.")
            return 0, 0, 0

        raw_ids = data[0].split()
        msg_ids = raw_ids[-max_messages:] if max_messages > 0 else raw_ids
        if max_messages <= 0 and len(msg_ids) > 200:
            print(
                f"[account={account.label}] [warn] IMAP_MAX_MESSAGES={max_messages} disables the limit; "
                f"scanning all {len(msg_ids)} matching email(s) since {since_date}."
            )
        print(f"[account={account.label}] Scanning {len(msg_ids)} recent email(s) sequentially...")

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

                if not looks_like_receipt_email(
                    subject, sender, body_preview, keywords, allowed_senders, exclude_senders
                ):
                    skipped += 1
                    continue

                email_had_upload = False
                email_had_error = False
                ext_by_mime = {
                    "application/pdf": ".pdf",
                    "image/jpeg": ".jpg",
                    "image/png": ".png",
                    "image/webp": ".webp",
                }

                for part in msg.walk():
                    if part.is_multipart():
                        continue
                    disp = (part.get("Content-Disposition") or "").strip().lower()
                    content_id = (part.get("Content-ID") or "").strip()
                    is_inline = disp.startswith("inline") or (bool(content_id) and not disp.startswith("attachment"))

                    raw_filename = decode_mime_header(part.get_filename())
                    if raw_filename and raw_filename.lower().startswith("autoimage-"):
                        continue

                    payload = part.get_payload(decode=True)
                    if not payload:
                        continue
                    if len(payload) > MAX_FILE_BYTES:
                        print(f"[account={account.label}] [skip] Too large ({len(payload)} bytes): {raw_filename or '<unnamed>'}")
                        continue

                    detected_mime = detect_mime_from_bytes(payload)
                    if not detected_mime:
                        if raw_filename:
                            print(f"[account={account.label}] [skip] Unsupported magic bytes: {raw_filename}")
                        continue

                    # Allow inline application/pdf attachments; skip inline non-PDF assets (logos, tracking pixels, signatures).
                    if is_inline and detected_mime != "application/pdf":
                        continue

                    effective_filename = raw_filename or f"receipt{ext_by_mime[detected_mime]}"
                    if not filename_matches_filters(
                        effective_filename, exclude_filename_keywords, require_filename_keywords
                    ):
                        skipped += 1
                        continue
                    if pdf_only and detected_mime != "application/pdf":
                        continue
                    if detected_mime != "application/pdf" and len(payload) < min_image_bytes:
                        continue

                    # Shared across accounts so forwarded copies of the same invoice are uploaded only once
                    payload_hash = hashlib.sha256(payload).hexdigest()
                    dedup_key = hashlib.sha256(
                        f"{message_id}::{effective_filename.lower()}::{len(payload)}::{payload_hash}".encode("utf-8")
                    ).hexdigest()[:24]
                    if dedup_key in seen:
                        skipped += 1
                        continue

                    if dry_run:
                        print(
                            f"[account={account.label}] [dry-run] Would upload: {effective_filename} "
                            f"({detected_mime}, {len(payload)}B) | {subject} | {sender}"
                        )
                        uploaded += 1
                        continue

                    try:
                        code, resp_text = upload_attachment(
                            endpoint_url=endpoint_url,
                            payload=payload,
                            mime_type=detected_mime,
                            filename=effective_filename,
                            subject=subject,
                            sender=sender,
                            message_id=message_id,
                            iso_date=iso_date,
                            auto_extract=auto_extract,
                            insecure_tls=insecure_tls,
                        )
                        print(f"[account={account.label}] [ok] HTTP {code} {effective_filename} -> {resp_text[:180]}")
                        seen[dedup_key] = None
                        save_seen(state_file, seen)
                        uploaded += 1
                        email_had_upload = True
                    except urllib.error.HTTPError as exc:
                        err_body = exc.read().decode("utf-8", errors="replace")[:200]
                        print(
                            f"[account={account.label}] [error] Upload failed HTTP {exc.code}: {err_body}",
                            file=sys.stderr,
                        )
                        errors += 1
                        email_had_error = True
                    except Exception as exc:
                        print(
                            f"[account={account.label}] [error] Failed attachment {effective_filename}: {exc}",
                            file=sys.stderr,
                        )
                        errors += 1
                        email_had_error = True

                if mark_seen and email_had_upload and not email_had_error:
                    client.store(num, "+FLAGS", "\\Seen")
            except Exception as exc:
                print(f"[account={account.label}] [error] Failed email {num!r}: {exc}", file=sys.stderr)
                errors += 1

    print(f"[account={account.label}] [done] uploaded={uploaded} skipped={skipped} errors={errors}")
    return uploaded, skipped, errors


def main() -> int:
    script_dir = Path(__file__).resolve().parent
    env_file = Path(os.environ.get("ENV_FILE", script_dir / ".env"))
    load_dotenv(env_file)

    accounts = load_accounts()
    lookback_days = int(os.environ.get("IMAP_LOOKBACK_DAYS", "14"))
    max_messages = int(os.environ.get("IMAP_MAX_MESSAGES", "40"))

    mm_base_url = os.environ.get("MONEYMATTER_URL", "").strip().rstrip("/")
    webhook_token = os.environ.get("MONEYMATTER_WEBHOOK_TOKEN", "").strip()
    auto_extract = parse_bool(os.environ.get("AUTO_EXTRACT"), True)
    dry_run = parse_bool(os.environ.get("DRY_RUN"), False)
    insecure_tls = parse_bool(os.environ.get("INSECURE_TLS"), False)
    mark_seen = parse_bool(os.environ.get("IMAP_MARK_SEEN"), False)

    keywords = split_csv_env("FILTER_KEYWORDS", DEFAULT_FILTER_KEYWORDS)
    allowed_senders = split_csv_env("FILTER_SENDERS", "")
    exclude_senders = split_csv_env("EXCLUDE_SENDERS", "")
    exclude_filename_keywords = split_csv_env("EXCLUDE_FILENAME_KEYWORDS", DEFAULT_EXCLUDE_FILENAME_KEYWORDS)
    require_filename_keywords = split_csv_env("REQUIRE_FILENAME_KEYWORDS", "")
    min_image_bytes = int(os.environ.get("MIN_IMAGE_BYTES", str(DEFAULT_MIN_IMAGE_BYTES)))
    pdf_only = parse_bool(os.environ.get("PDF_ONLY"), False)
    state_file = Path(os.environ.get("STATE_FILE", script_dir / "seen_receipts.json"))

    if not accounts:
        print(
            "[error] No IMAP accounts configured. Set IMAP_HOST/IMAP_USER/IMAP_PASSWORD "
            "or IMAP_ACCOUNTS=gmail1,gmail2 with IMAP_<LABEL>_USER/PASSWORD.",
            file=sys.stderr,
        )
        return 2
    if not dry_run and (not mm_base_url or not webhook_token):
        print("[error] Missing MONEYMATTER_URL or MONEYMATTER_WEBHOOK_TOKEN", file=sys.stderr)
        return 2

    endpoint_url = f"{mm_base_url}/api/v1/webhooks/receipt/{webhook_token}"
    seen = load_seen(state_file)
    since_date = format_imap_date(dt.date.today() - dt.timedelta(days=lookback_days))

    total_uploaded = 0
    total_skipped = 0
    total_errors = 0

    for account in accounts:
        try:
            u, s, e = scan_account(
                account=account,
                endpoint_url=endpoint_url,
                seen=seen,
                state_file=state_file,
                since_date=since_date,
                max_messages=max_messages,
                keywords=keywords,
                allowed_senders=allowed_senders,
                exclude_senders=exclude_senders,
                exclude_filename_keywords=exclude_filename_keywords,
                require_filename_keywords=require_filename_keywords,
                min_image_bytes=min_image_bytes,
                pdf_only=pdf_only,
                auto_extract=auto_extract,
                dry_run=dry_run,
                insecure_tls=insecure_tls,
                mark_seen=mark_seen,
            )
            total_uploaded += u
            total_skipped += s
            total_errors += e
        except Exception as exc:
            print(f"[account={account.label}] [error] Connection/login failed: {exc}", file=sys.stderr)
            total_errors += 1

    print(
        f"[summary] accounts={len(accounts)} uploaded={total_uploaded} "
        f"skipped={total_skipped} errors={total_errors}"
    )
    return 1 if total_errors and total_uploaded == 0 else 0


if __name__ == "__main__":
    raise SystemExit(main())
