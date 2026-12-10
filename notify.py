"""Telling people things: the in-app list always, then web push, and e-mail when push did not reach anyone.

E-mail settings come only from the environment: SMTP_HOST, SMTP_PORT (587), SMTP_USER, SMTP_PASSWORD,
SMTP_FROM, SMTP_TLS (starttls | ssl | none). Without SMTP_HOST, e-mail is off.
"""
import os
import smtplib
import ssl
import sys
import traceback
from email.message import EmailMessage

import webpush

MAX_PUSH_FAILURES = 5


def email_enabled():
    return bool(os.environ.get("SMTP_HOST", "").strip())


def add_in_app(conn, user_id, title, body="", link=""):
    return conn.execute("INSERT INTO notifications (user_id, title, body, link) VALUES (?, ?, ?, ?)",
                        (user_id, title[:200], body[:2000], link[:300])).lastrowid


def send_push(conn, user_id, message, sender=None):
    """Push to every subscription of the person. True when at least one service accepted it."""
    if not webpush.enabled():
        return False
    ok = False
    for sub in conn.execute("SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?", (user_id,)).fetchall():
        try:
            (sender or webpush.send)(dict(sub), message)
            conn.execute("UPDATE push_subscriptions SET failures = 0 WHERE id = ?", (sub["id"],))
            ok = True
        except webpush.Gone:
            conn.execute("DELETE FROM push_subscriptions WHERE id = ?", (sub["id"],))
        except webpush.PushError as exc:
            conn.execute("UPDATE push_subscriptions SET failures = failures + 1 WHERE id = ?", (sub["id"],))
            conn.execute("DELETE FROM push_subscriptions WHERE id = ? AND failures >= ?", (sub["id"], MAX_PUSH_FAILURES))
            print(f"push failed: {exc}", file=sys.stderr)
    return ok


def send_email(to, subject, text, smtp=None):
    """One plain-text e-mail. Returns True when the server accepted it."""
    if not (to and email_enabled()):
        return False
    msg = EmailMessage()
    msg["From"] = os.environ.get("SMTP_FROM") or os.environ.get("SMTP_USER") or "paper-desk@localhost"
    msg["To"] = to
    msg["Subject"] = subject
    msg.set_content(text)
    host, port = os.environ["SMTP_HOST"], int(os.environ.get("SMTP_PORT") or 587)
    mode = (os.environ.get("SMTP_TLS") or "starttls").lower()
    try:
        if smtp is not None:
            server = smtp
        elif mode == "ssl":
            server = smtplib.SMTP_SSL(host, port, timeout=20, context=ssl.create_default_context())
        else:
            server = smtplib.SMTP(host, port, timeout=20)
            if mode == "starttls":
                server.starttls(context=ssl.create_default_context())
        with server:
            if os.environ.get("SMTP_USER"):
                server.login(os.environ["SMTP_USER"], os.environ.get("SMTP_PASSWORD", ""))
            server.send_message(msg)
        return True
    except (smtplib.SMTPException, OSError):
        traceback.print_exc()
        return False


def deliver(conn, user_id, title, body="", link="", outside=True, push_sender=None, smtp=None):
    """In-app always. With outside=True also web push, and e-mail only if no push got through.
    Returns the channels used, like ['app', 'push'] or ['app', 'email']."""
    add_in_app(conn, user_id, title, body, link)
    used = ["app"]
    if not outside:
        return used
    if send_push(conn, user_id, {"title": title, "body": body, "link": link}, push_sender):
        used.append("push")
        return used
    row = conn.execute("SELECT email FROM users WHERE id = ?", (user_id,)).fetchone()
    if row and row["email"] and send_email(row["email"], title, body + (f"\n\nOpen Paper Desk: {link}" if link else ""), smtp):
        used.append("email")
    return used


def unread(conn, user_id):
    return conn.execute("SELECT COUNT(*) FROM notifications WHERE user_id = ? AND read_at IS NULL", (user_id,)).fetchone()[0]


def listing(conn, user_id, limit=50):
    rows = conn.execute("SELECT id, title, body, link, created_at, read_at FROM notifications WHERE user_id = ? "
                        "ORDER BY id DESC LIMIT ?", (user_id, limit)).fetchall()
    return [dict(r) for r in rows]


def mark_read(conn, user_id, ids=None):
    if ids:
        ids = [int(i) for i in ids][:500]
        conn.execute("UPDATE notifications SET read_at = strftime('%s','now') WHERE user_id = ? AND read_at IS NULL "
                     f"AND id IN ({','.join('?' * len(ids))})", [user_id] + ids)
    else:
        conn.execute("UPDATE notifications SET read_at = strftime('%s','now') WHERE user_id = ? AND read_at IS NULL", (user_id,))


def subscribe(conn, user_id, sub):
    endpoint, p256dh, auth = webpush.check_subscription(sub)
    # an endpoint belongs to one browser: if someone else signs in on it, it moves to them
    conn.execute("INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?) "
                 "ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, "
                 "auth = excluded.auth, failures = 0", (user_id, endpoint, p256dh, auth))


def unsubscribe(conn, user_id, endpoint):
    conn.execute("DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?", (user_id, str(endpoint or "")))
