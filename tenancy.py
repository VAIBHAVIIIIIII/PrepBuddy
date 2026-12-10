"""Institutes: where each one's files live, and which institute the running request belongs to.

Every institute has its own folder:

    data/institutes/<slug>/paper_desk.db     its users, banks, papers (SQLite, WAL)
    data/institutes/<slug>/figures/          pictures attached to its questions
    data/institutes/<slug>/uploads/          PDFs and photos waiting for review

A request opens only its own institute's database file. `activate` records the institute folder for the
running request (a context variable, so threads never see each other's value); figures.py and imports.py
read it to find their folders.
"""
import contextvars
import os
import re

import db

SLUG_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$")
# Subdomains that can never be an institute.
RESERVED = {"www", "owner", "api", "app", "static", "mail", "admin", "assets", "cdn", "status"}

_data_dir = None
_current = contextvars.ContextVar("institute_dir", default=None)


class TenancyError(Exception):
    pass


def configure(data_dir):
    """Point everything at another data folder (tests and tools)."""
    global _data_dir
    _data_dir = os.path.abspath(data_dir) if data_dir else None


def data_dir():
    return _data_dir or os.path.abspath(os.environ.get("PAPER_DESK_DATA") or os.path.join(db.BASE_DIR, "data"))


def valid_slug(slug):
    return isinstance(slug, str) and bool(SLUG_RE.match(slug)) and slug not in RESERVED


def clean_slug(value):
    """An institute code as typed on the sign-in screen, or None when it cannot be one."""
    slug = str(value or "").strip().lower()
    return slug if valid_slug(slug) else None


def institute_dir(slug):
    if not valid_slug(slug):
        raise TenancyError("Not a valid institute code.")
    return os.path.join(data_dir(), "institutes", slug)


def db_path(slug):
    return os.path.join(institute_dir(slug), "paper_desk.db")


def exists(slug):
    return valid_slug(slug) and os.path.isfile(db_path(slug))


def connect(slug):
    """Open one institute's database. It must already exist (institutes are created by the owner)."""
    path = db_path(slug)
    if not os.path.isfile(path):
        raise TenancyError("No such institute.")
    return db.connect(path)


def create(slug, admin_username="admin", admin_password=None, admin_name="Institute admin"):
    """Make the folder and database of a new institute with its first admin account. Returns that admin's
    password (generated when none is given)."""
    folder = institute_dir(slug)
    if os.path.exists(os.path.join(folder, "paper_desk.db")):
        raise TenancyError("That institute already exists.")
    os.makedirs(folder, exist_ok=True)
    conn = db.connect(os.path.join(folder, "paper_desk.db"))
    try:
        password = db.init_db(conn, admin_username=admin_username, admin_password=admin_password,
                              admin_name=admin_name)
    finally:
        conn.close()
    return password


def activate(slug):
    """Mark `slug` as the institute of the running request. Returns a token for `deactivate`."""
    return _current.set(institute_dir(slug) if slug else None)


def deactivate(token):
    _current.reset(token)


def current_dir():
    return _current.get()
