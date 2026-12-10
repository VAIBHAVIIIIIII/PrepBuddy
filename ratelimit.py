"""Phase 8: basic request rate limiting, kept in memory (one server process).

Each rule allows `limit` requests per `window` seconds for one key (an IP address, or an institute and username).
Counting uses a sliding window of timestamps, so a burst cannot reset at a fixed minute boundary.
The limits can be changed with PAPER_DESK_RATE_<RULE>=<limit>/<seconds>, for example PAPER_DESK_RATE_LOGIN_IP=20/300.
PAPER_DESK_RATE_LIMITS=0 turns limiting off (for load tests).
"""
import ipaddress
import os
import threading
import time
from collections import deque

DEFAULTS = {
    "login_ip": (20, 300),       # sign-in attempts from one address in 5 minutes
    "login_user": (10, 900),     # sign-in attempts for one institute and username in 15 minutes
    "owner_login_ip": (10, 900),  # the owner panel's sign-in
    "upload_ip": (60, 60),       # uploads and AI calls
    "api_ip": (600, 60),         # every API request
}
MAX_KEYS = 50_000  # memory bound: the oldest keys go first


class Limited(Exception):
    def __init__(self, retry_after):
        super().__init__("Too many requests")
        self.retry_after = max(1, int(retry_after + 0.999))


def _rule(name):
    raw = os.environ.get("PAPER_DESK_RATE_" + name.upper())
    if raw:
        try:
            limit, window = raw.split("/")
            return int(limit), float(window)
        except ValueError:
            pass
    return DEFAULTS[name]


class Limiter:
    def __init__(self):
        self._hits = {}
        self._lock = threading.Lock()

    def enabled(self):
        return os.environ.get("PAPER_DESK_RATE_LIMITS", "1") != "0"

    def hit(self, rule, key, now=None):
        """Count one request; raise Limited when the rule's limit is already used up."""
        if not self.enabled():
            return
        limit, window = _rule(rule)
        now = time.monotonic() if now is None else now
        with self._lock:
            q = self._hits.get((rule, key))
            if q is None:
                if len(self._hits) >= MAX_KEYS:
                    self._prune(now)
                q = self._hits[(rule, key)] = deque()
            while q and q[0] <= now - window:
                q.popleft()
            if len(q) >= limit:
                raise Limited(q[0] + window - now)
            q.append(now)

    def _prune(self, now):
        longest = max(w for _l, w in (_rule(r) for r in DEFAULTS))
        for k in [k for k, q in self._hits.items() if not q or q[-1] <= now - longest]:
            del self._hits[k]
        while len(self._hits) >= MAX_KEYS:  # still full: drop the oldest keys
            del self._hits[next(iter(self._hits))]

    def reset(self):
        with self._lock:
            self._hits.clear()


LIMITER = Limiter()


def client_ip(peer, forwarded_for):
    """The address to count. Behind the reverse proxy (PAPER_DESK_TRUST_PROXY=1, request from this machine) it is the
    last address in X-Forwarded-For, the one the proxy added; anything before it could have been sent by the client."""
    if os.environ.get("PAPER_DESK_TRUST_PROXY") == "1" and peer in ("127.0.0.1", "::1") and forwarded_for:
        last = forwarded_for.split(",")[-1].strip()
        try:
            return str(ipaddress.ip_address(last))
        except ValueError:
            return peer
    return peer
