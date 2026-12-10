"""Web push (RFC 8030) with VAPID (RFC 8292) and aes128gcm payload encryption (RFC 8291).

Keys come only from the environment: VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY (base64url, made once with
`python3 tools/vapid_keys.py`) and VAPID_SUBJECT (mailto: or https: contact of the operator). Without them, or
without the `cryptography` package (Ubuntu: python3-cryptography), push is simply off and reminders fall back to
e-mail. The browser side (service worker and subscription) comes with the PWA.

The server only ever POSTs to the push services of the browsers (Google, Mozilla, Apple, Microsoft): a
subscription pointing anywhere else is refused, so the push route cannot be used to make the server call
arbitrary addresses.
"""
import base64
import json
import os
import struct
import time
import urllib.error
import urllib.parse
import urllib.request

try:
    from cryptography.hazmat.backends import default_backend
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF
    HAVE_CRYPTO = True
except ImportError:  # push stays off; everything else works
    HAVE_CRYPTO = False

PUSH_HOSTS = ("fcm.googleapis.com", "android.googleapis.com", "updates.push.services.mozilla.com",
              "push.services.mozilla.com", "web.push.apple.com", "notify.windows.com")
TIMEOUT = 10
TTL = 4 * 24 * 3600  # a reminder that waits more than 4 days for a phone to come online is stale
RECORD_SIZE = 4096


class PushError(Exception):
    pass


class Gone(PushError):
    """The subscription no longer exists (404/410): delete it."""


def b64u(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def unb64u(text):
    text = str(text or "").strip()
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def keys():
    return os.environ.get("VAPID_PUBLIC_KEY", "").strip(), os.environ.get("VAPID_PRIVATE_KEY", "").strip()


def enabled():
    pub, priv = keys()
    return HAVE_CRYPTO and bool(pub and priv)


def public_key():
    return keys()[0] if enabled() else ""


def check_endpoint(endpoint):
    """Only https URLs of the browsers' push services."""
    try:
        url = urllib.parse.urlsplit(str(endpoint or ""))
    except ValueError:
        return False
    host = (url.hostname or "").lower()
    return url.scheme == "https" and not url.username and (url.port in (None, 443)) and any(
        host == h or host.endswith("." + h) for h in PUSH_HOSTS)


def check_subscription(sub):
    """{endpoint, keys: {p256dh, auth}} from the browser -> (endpoint, p256dh, auth), or raises PushError."""
    if not isinstance(sub, dict):
        raise PushError("Send the browser's push subscription.")
    endpoint = str(sub.get("endpoint") or "")
    k = sub.get("keys") if isinstance(sub.get("keys"), dict) else {}
    if len(endpoint) > 1000 or not check_endpoint(endpoint):
        raise PushError("That push address is not a browser push service.")
    try:
        p256dh, auth = unb64u(k.get("p256dh")), unb64u(k.get("auth"))
    except (ValueError, TypeError):
        raise PushError("The push keys are not valid.")
    if len(p256dh) != 65 or p256dh[0] != 4 or len(auth) != 16:
        raise PushError("The push keys are not valid.")
    return endpoint, b64u(p256dh), b64u(auth)


def generate_vapid_keys():
    """(public, private) base64url strings for the .env file."""
    if not HAVE_CRYPTO:
        raise PushError("Install python3-cryptography to use web push.")
    priv = ec.generate_private_key(ec.SECP256R1(), default_backend())
    pub = priv.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    raw = priv.private_numbers().private_value.to_bytes(32, "big")
    return b64u(pub), b64u(raw)


def _private_key(raw_b64):
    value = int.from_bytes(unb64u(raw_b64), "big")
    return ec.derive_private_key(value, ec.SECP256R1(), default_backend())


def vapid_header(endpoint, subject=None, now=None):
    """The Authorization header for one push service (an ES256 JWT for its origin, valid 12 hours)."""
    pub, priv = keys()
    url = urllib.parse.urlsplit(endpoint)
    claims = {"aud": f"{url.scheme}://{url.netloc}", "exp": int((now or time.time()) + 12 * 3600),
              "sub": subject or os.environ.get("VAPID_SUBJECT", "mailto:admin@localhost")}
    head = b64u(json.dumps({"typ": "JWT", "alg": "ES256"}, separators=(",", ":")).encode())
    body = b64u(json.dumps(claims, separators=(",", ":")).encode())
    signing_input = f"{head}.{body}".encode()
    der = _private_key(priv).sign(signing_input, ec.ECDSA(hashes.SHA256()))
    r, s = decode_dss_signature(der)
    sig = r.to_bytes(32, "big") + s.to_bytes(32, "big")
    return f"vapid t={head}.{body}.{b64u(sig)}, k={pub}"


def _hkdf(salt, ikm, info, length):
    return HKDF(algorithm=hashes.SHA256(), length=length, salt=salt, info=info, backend=default_backend()).derive(ikm)


def encrypt(payload, p256dh_b64, auth_b64, salt=None, server_key=None):
    """RFC 8291 aes128gcm: one record. salt and server_key are only for tests."""
    ua_public = unb64u(p256dh_b64)
    auth = unb64u(auth_b64)
    salt = salt or os.urandom(16)
    server_key = server_key or ec.generate_private_key(ec.SECP256R1(), default_backend())
    as_public = server_key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    ua_key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), ua_public)
    shared = server_key.exchange(ec.ECDH(), ua_key)
    ikm = _hkdf(auth, shared, b"WebPush: info\x00" + ua_public + as_public, 32)
    cek = _hkdf(salt, ikm, b"Content-Encoding: aes128gcm\x00", 16)
    nonce = _hkdf(salt, ikm, b"Content-Encoding: nonce\x00", 12)
    if len(payload) > RECORD_SIZE - 17 - 86:
        raise PushError("The push message is too long.")
    ciphertext = AESGCM(cek).encrypt(nonce, payload + b"\x02", None)
    return salt + struct.pack("!I", RECORD_SIZE) + bytes([len(as_public)]) + as_public + ciphertext


def send(sub, message, opener=None):
    """POST one encrypted message ({title, body, link}) to one subscription {endpoint, p256dh, auth}.
    Raises Gone when the subscription has expired, PushError on other failures."""
    if not enabled():
        raise PushError("Web push is not configured.")
    if not check_endpoint(sub["endpoint"]):
        raise Gone("Not a push service address.")
    body = encrypt(json.dumps(message, ensure_ascii=False).encode("utf-8"), sub["p256dh"], sub["auth"])
    req = urllib.request.Request(sub["endpoint"], data=body, method="POST", headers={
        "Authorization": vapid_header(sub["endpoint"]), "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream", "TTL": str(TTL), "Urgency": "normal"})
    try:
        with (opener or urllib.request.urlopen)(req, timeout=TIMEOUT) as res:
            return res.status
    except urllib.error.HTTPError as exc:
        if exc.code in (404, 410):
            raise Gone(f"The push service says the subscription is gone ({exc.code}).")
        raise PushError(f"The push service answered {exc.code}.")
    except (urllib.error.URLError, OSError) as exc:
        raise PushError(f"The push service could not be reached: {exc}")
