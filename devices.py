"""Phase 7: "keep me signed in" on a phone or computer.

A device gets a long-lived cookie "<institute>.<device id>.<secret>". Only a hash of the secret is stored. When the
12-hour session has run out, the device cookie starts a new session and is swapped for a new secret (rotation).

- A secret that was just replaced is still accepted for GRACE seconds (a phone often sends a few requests at once
  when it wakes), but it does not rotate again.
- A replaced secret that shows up later means the cookie was copied: the device is revoked and its sessions end.
- A device not used for DEVICE_TTL is no longer accepted. The person can sign a device out, and the admin can sign
  out a teacher's devices. A new password signs out every device.
"""
import hashlib
import hmac
import re
import secrets
import time

DEVICE_TTL = 60 * 86400
GRACE = 120
MAX_PER_USER = 10


def _hash(secret):
    return hashlib.sha256(secret.encode()).hexdigest()


def describe(user_agent):
    """A short name a person recognises: "Android phone, Chrome"."""
    ua = str(user_agent or "")
    if re.search(r"iPhone|iPod", ua):
        kind = "iPhone"
    elif "iPad" in ua:
        kind = "iPad"
    elif "Android" in ua:
        kind = "Android phone" if "Mobile" in ua else "Android tablet"
    elif "Windows" in ua:
        kind = "Windows computer"
    elif "Mac OS X" in ua or "Macintosh" in ua:
        kind = "Mac"
    elif "Linux" in ua:
        kind = "Linux computer"
    else:
        kind = "Device"
    for pattern, name in ((r"Edg/", "Edge"), (r"SamsungBrowser", "Samsung Internet"), (r"Firefox/|FxiOS", "Firefox"),
                          (r"Chrome/|CriOS", "Chrome"), (r"Safari/", "Safari")):
        if re.search(pattern, ua):
            return f"{kind}, {name}"
    return kind


def split_cookie(value):
    """"<slug>.<id>.<secret>" -> (slug, id, secret) or None."""
    parts = str(value or "").split(".", 2)
    if len(parts) != 3 or not parts[1].isdigit() or len(parts[2]) < 20:
        return None
    return parts[0], int(parts[1]), parts[2]


def create(conn, user_id, user_agent="", now=None):
    """A new device for this person. Returns (device id, secret). The oldest devices go past MAX_PER_USER."""
    now = now or time.time()
    secret = secrets.token_urlsafe(32)
    dev = conn.execute("INSERT INTO devices (user_id, name, token_hash, created_at, last_used_at) VALUES (?, ?, ?, ?, ?)",
                       (user_id, describe(user_agent), _hash(secret), now, now)).lastrowid
    old = [r[0] for r in conn.execute("SELECT id FROM devices WHERE user_id = ? AND revoked_at IS NULL ORDER BY last_used_at DESC",
                                      (user_id,))][MAX_PER_USER:]
    for d in old:
        revoke(conn, d, now)
    return dev, secret


def resume(conn, device_id, secret, now=None):
    """Check a device cookie. Returns (user row, new secret or None) or None.
    A new secret is returned when the cookie must be replaced (rotation)."""
    now = now or time.time()
    row = conn.execute("SELECT d.*, u.username, u.name, u.role FROM devices d JOIN users u ON u.id = d.user_id WHERE d.id = ?",
                       (device_id,)).fetchone()
    if not row or row["revoked_at"] is not None:
        return None
    if now - row["last_used_at"] > DEVICE_TTL:
        revoke(conn, row["id"], now)
        return None
    given = _hash(secret)
    if hmac.compare_digest(given, row["token_hash"]):
        new = secrets.token_urlsafe(32)
        # only if nobody rotated it in the meantime: two requests at once must not both hand out a new secret
        done = conn.execute("UPDATE devices SET prev_hash = token_hash, token_hash = ?, rotated_at = ?, last_used_at = ? "
                            "WHERE id = ? AND token_hash = ?", (_hash(new), now, now, row["id"], given)).rowcount
        if done:
            return row, new
        row = conn.execute("SELECT d.*, u.username, u.name, u.role FROM devices d JOIN users u ON u.id = d.user_id "
                           "WHERE d.id = ?", (device_id,)).fetchone()
    if row["prev_hash"] and hmac.compare_digest(given, row["prev_hash"]):
        if now - (row["rotated_at"] or 0) <= GRACE:
            return row, None  # a request that left before the rotation: let it through, the new cookie is on its way
        revoke(conn, row["id"], now)  # an old secret came back later: the cookie was copied
        return None
    return None


def revoke(conn, device_id, now=None):
    conn.execute("UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", (now or time.time(), device_id))
    conn.execute("DELETE FROM sessions WHERE device_id = ?", (device_id,))


def revoke_user(conn, user_id, now=None, keep=None):
    """Sign out every device of a person (except `keep`: the one they are using to change their password)."""
    for (d,) in conn.execute("SELECT id FROM devices WHERE user_id = ? AND revoked_at IS NULL", (user_id,)).fetchall():
        if d != keep:
            revoke(conn, d, now)


def listing(conn, user_id, current=None, now=None):
    now = now or time.time()
    rows = conn.execute("SELECT id, name, created_at, last_used_at FROM devices WHERE user_id = ? AND revoked_at IS NULL "
                        "AND last_used_at > ? ORDER BY last_used_at DESC", (user_id, now - DEVICE_TTL)).fetchall()
    return [{"id": r["id"], "name": r["name"], "created_at": r["created_at"], "last_used_at": r["last_used_at"],
             "this_device": r["id"] == current} for r in rows]


def purge(conn, now=None):
    """Forget devices that were revoked or unused long ago."""
    now = now or time.time()
    conn.execute("DELETE FROM devices WHERE (revoked_at IS NOT NULL AND revoked_at < ?) OR last_used_at < ?",
                 (now - 30 * 86400, now - DEVICE_TTL - 30 * 86400))
