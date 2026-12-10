"""Figures: an image a teacher attaches to a question (a diagram, graph or circuit).

Nothing here reads or detects diagrams. The teacher uploads a picture, from a file or the camera, and it is
kept as a compressed JPEG under data/figures/<workspace>/<id>.jpg, at most 1200 px on the long side, with a
white background and no metadata. Compression needs Pillow (pip install pillow). Without it the image is
stored as it is, as PNG or JPEG, up to 6 MB.
"""
import importlib.util
import io
import os
import time

import db
import tenancy
import engine

MAX_UPLOAD = 6 * 1024 * 1024
MAX_SIDE = 1200
JPEG_QUALITY = 86


def figures_root():
    """The running request's institute folder comes first, so one institute never writes into another's."""
    inst = tenancy.current_dir()
    if inst:
        return os.path.join(inst, "figures")
    return os.environ.get("PAPER_DESK_FIGURES") or os.path.join(os.path.dirname(os.path.abspath(db.DB_PATH)), "figures")


def capabilities():
    return {"compress": importlib.util.find_spec("PIL") is not None}


def _sniff(data):
    if data[:4] == b"\x89PNG":
        return "png"
    if data[:3] == b"\xff\xd8\xff":
        return "jpg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return None


def prepare_image(data):
    """Check an image and compress it. Returns (bytes, ext, width, height)."""
    if not data or len(data) > MAX_UPLOAD:
        raise engine.EngineError("The figure must be an image of at most %d MB." % (MAX_UPLOAD // 1048576))
    ext = _sniff(data)
    if not ext:
        raise engine.EngineError("A figure must be a PNG, JPEG or WebP image.")
    width = height = 0
    if capabilities()["compress"]:
        from PIL import Image, ImageOps
        Image.MAX_IMAGE_PIXELS = 60_000_000
        try:
            img = Image.open(io.BytesIO(data))
            img.load()
        except Exception:
            raise engine.EngineError("That image could not be read. It may be damaged.")
        img = ImageOps.exif_transpose(img)  # phone photos carry their rotation in metadata
        if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
            rgba = img.convert("RGBA")
            flat = Image.new("RGB", rgba.size, "white")  # transparent areas must not turn black in a JPEG
            flat.paste(rgba, mask=rgba.split()[-1])
            img = flat
        else:
            img = img.convert("RGB")
        img.thumbnail((MAX_SIDE, MAX_SIDE))
        buf = io.BytesIO()
        img.save(buf, "JPEG", quality=JPEG_QUALITY, optimize=True)
        data, ext, (width, height) = buf.getvalue(), "jpg", img.size
    return data, ext, width, height


def store_figure(conn, ws_id, data):
    """Check an image, compress it, and file it. Returns the new figure id."""
    data, ext, width, height = prepare_image(data)
    cur = conn.execute("INSERT INTO figures (workspace_id, ext, width, height) VALUES (?, ?, ?, ?)",
                       (ws_id, ext, width, height))
    path = file_path(ws_id, cur.lastrowid, ext)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as fh:
        fh.write(data)
    return cur.lastrowid


def file_path(ws_id, fig_id, ext):
    return os.path.join(figures_root(), str(int(ws_id)), f"{int(fig_id)}.{ext}")


def figure_file(conn, fig_id):
    """(path, mime, workspace_id) for a stored figure, or None."""
    row = conn.execute("SELECT * FROM figures WHERE id = ?", (fig_id,)).fetchone()
    if not row:
        return None
    path = file_path(row["workspace_id"], row["id"], row["ext"])
    if not os.path.isfile(path):
        return None
    return path, {"png": "image/png", "jpg": "image/jpeg", "webp": "image/webp"}[row["ext"]], row["workspace_id"]


def check_owned(conn, fig_id, ws_id):
    """A figure may only be attached to questions of the workspace that owns it."""
    if fig_id in (None, "", 0):
        return None
    try:
        fig_id = int(fig_id)
    except (TypeError, ValueError):
        raise engine.EngineError("That figure is not valid.")
    if not conn.execute("SELECT 1 FROM figures WHERE id = ? AND workspace_id = ?", (fig_id, ws_id)).fetchone():
        raise engine.EngineError("That figure is not available in this workspace.")
    return fig_id


def purge_orphans(conn, min_age_days=2):
    """Delete figures that no question and no waiting upload refers to (left behind by skipped work)."""
    import json
    used = {r[0] for r in conn.execute("SELECT figure_id FROM questions WHERE figure_id IS NOT NULL")}
    used |= {r[0] for r in conn.execute("SELECT solution_figure_id FROM questions WHERE solution_figure_id IS NOT NULL")}
    used |= {r[0] for r in conn.execute("SELECT figure_id FROM passages WHERE figure_id IS NOT NULL")}
    for r in conn.execute("SELECT data FROM staged_questions WHERE status = 'pending'"):
        data = json.loads(r[0])
        used |= {data.get(k) for k in ("figure_id", "solution_figure_id") if data.get(k)}
    cutoff = time.time() - min_age_days * 86400
    removed = 0
    for r in conn.execute("SELECT id, workspace_id, ext, created_at FROM figures").fetchall():
        if r["id"] in used or r["created_at"] > cutoff:
            continue
        try:
            os.remove(file_path(r["workspace_id"], r["id"], r["ext"]))
        except OSError:
            pass
        conn.execute("DELETE FROM figures WHERE id = ?", (r["id"],))
        removed += 1
    return removed
