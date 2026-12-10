"""Phase 6: the institute's first-page template for printed papers, and its logo.

The template is kept as JSON in the institute file's `meta` table (key `print_template`); the logo is kept in the
same file (`print_assets`), so both belong to the one institute and travel with its backups. Maximum marks are
never stored: the print page sums them from the paper's sections.
"""
import json
import time

import engine
import figures

KEY = "print_template"
LAYOUTS = ("one", "two")
MAX_LOGO = 1024 * 1024  # after compression
MAX_LINES = 8


class PrintError(engine.EngineError):
    pass


DEFAULT_INSTRUCTIONS = "\n".join([
    "Write your name and roll number in the boxes above before you start.",
    "Read every question carefully. Marks for each section are given at the start of the section.",
    "Use a black or blue ball-point pen. Calculators and phones are not allowed.",
    "Rough work may be done only on the sheets given for it.",
])


def defaults(institute_name=""):
    return {"institute_name": institute_name, "show_logo": True, "duration": "3 hours", "layout": "one",
            "own_page": True, "instructions": DEFAULT_INSTRUCTIONS,
            "extra_lines": ["Name: ______________________________", "Roll number: ________________"]}


def _text(value, limit, label, multiline=False):
    text = str(value if value is not None else "").replace("\r\n", "\n").replace("\r", "\n")
    if not multiline:
        text = " ".join(text.split())
    text = text.strip()
    if len(text) > limit:
        raise PrintError(f"{label} can be at most {limit} characters.")
    return text


def clean(body, institute_name=""):
    """Check a template sent by the admin. Unknown keys are ignored."""
    if not isinstance(body, dict):
        raise PrintError("Send the first-page template as an object.")
    base = defaults(institute_name)
    layout = body.get("layout", base["layout"])
    if layout not in LAYOUTS:
        raise PrintError("The layout must be one column or two columns.")
    lines = body.get("extra_lines", [])
    if not isinstance(lines, list) or len(lines) > MAX_LINES:
        raise PrintError(f"Add at most {MAX_LINES} extra lines.")
    return {
        "institute_name": _text(body.get("institute_name", ""), 120, "The institute name"),
        "show_logo": bool(body.get("show_logo", True)),
        "duration": _text(body.get("duration", ""), 40, "The duration"),
        "layout": layout,
        "own_page": bool(body.get("own_page", True)),
        "instructions": _text(body.get("instructions", ""), 4000, "The instructions", multiline=True),
        "extra_lines": [x for x in (_text(line, 200, "An extra line") for line in lines) if x],
    }


def load(conn, institute_name=""):
    row = conn.execute("SELECT value FROM meta WHERE key = ?", (KEY,)).fetchone()
    tpl = defaults(institute_name)
    if row:
        try:
            tpl.update(clean(json.loads(row[0]), institute_name))
        except (ValueError, PrintError):
            pass  # a damaged template falls back to the defaults rather than breaking printing
    if not tpl["institute_name"]:
        tpl["institute_name"] = institute_name
    logo = conn.execute("SELECT updated_at FROM print_assets WHERE name = 'logo'").fetchone()
    tpl["logo_url"] = f"/api/print/logo?v={int(logo[0])}" if logo else None
    return tpl


def save(conn, body, institute_name=""):
    tpl = clean(body, institute_name)
    conn.execute("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                 (KEY, json.dumps(tpl)))
    return load(conn, institute_name)


def set_logo(conn, data):
    try:
        data, ext, _w, _h = figures.prepare_image(data)
    except engine.EngineError as e:
        raise PrintError(str(e).replace("figure", "logo").replace("A logo", "The logo"))
    if len(data) > MAX_LOGO:
        raise PrintError("The logo must be at most 1 MB.")
    mime = {"png": "image/png", "jpg": "image/jpeg", "webp": "image/webp"}[ext]
    conn.execute("INSERT INTO print_assets (name, mime, data, updated_at) VALUES ('logo', ?, ?, ?) "
                 "ON CONFLICT(name) DO UPDATE SET mime = excluded.mime, data = excluded.data, updated_at = excluded.updated_at",
                 (mime, data, time.time()))


def remove_logo(conn):
    conn.execute("DELETE FROM print_assets WHERE name = 'logo'")


def logo(conn):
    row = conn.execute("SELECT mime, data FROM print_assets WHERE name = 'logo'").fetchone()
    return (row["mime"], bytes(row["data"])) if row else None
