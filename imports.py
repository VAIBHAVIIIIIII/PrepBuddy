"""Reading uploaded PDFs and photos into a review list.

Flow: new_batch -> add_pdf / add_image (files are kept in data/uploads/<batch>/) -> extract_chunk once per
chunk (Gemini reads it and the questions are staged) -> the teacher reviews -> save_items puts the approved
questions in the bank. Nothing reaches the bank without that review.

A PDF is cut into chunks of a few pages so each Gemini call stays small, quick and inside the free-tier limits.
Each photo is one chunk. PDF splitting needs the pypdf package (pip install pypdf).
"""
import glob
import hashlib
import io
import json
import os
import shutil
import time

import ai
import db
import tenancy
import engine
import syllabus
import figures

PAGES_PER_CHUNK = 3
MAX_PDF_PAGES = 400
MAX_FILES = 80
MAX_PDF_BYTES = 40 * 1024 * 1024
MAX_IMAGE_BYTES = 12 * 1024 * 1024
PURGE_DAYS = 30


def upload_root():
    inst = tenancy.current_dir()  # the running request's institute folder
    if inst:
        return os.path.join(inst, "uploads")
    return os.environ.get("PAPER_DESK_UPLOADS") or os.path.join(os.path.dirname(os.path.abspath(db.DB_PATH)), "uploads")


def _dir(batch_id):
    return os.path.join(upload_root(), str(int(batch_id)))


def _image_type(data):
    if data[:3] == b"\xff\xd8\xff":
        return "jpg", "image/jpeg"
    if data[:4] == b"\x89PNG":
        return "png", "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp", "image/webp"
    return None, None


def get_batch(conn, batch_id):
    row = conn.execute("SELECT * FROM import_batches WHERE id = ?", (batch_id,)).fetchone()
    if not row:
        raise engine.EngineError("Upload not found.")
    return row


def new_batch(conn, ws_id, kind, name, source="new", source_ref=""):
    engine.workspace_row(conn, ws_id)
    if kind not in ("pdf", "photos"):
        raise engine.EngineError("Choose PDF or photos.")
    name = (name or "").strip()[:120] or ("photos" if kind == "photos" else "upload.pdf")
    cur = conn.execute(
        "INSERT INTO import_batches (workspace_id, kind, name, source, source_ref) VALUES (?, ?, ?, ?, ?)",
        (ws_id, kind, name, "pyq" if source == "pyq" else "new", (source_ref or "").strip()[:200]))
    shutil.rmtree(_dir(cur.lastrowid), ignore_errors=True)  # leftovers of a database that was reset
    return cur.lastrowid


def add_pdf(conn, batch_id, data):
    batch = get_batch(conn, batch_id)
    if batch["kind"] != "pdf" or batch["chunks"]:
        raise engine.EngineError("This upload already has its pages.")
    if not data.startswith(b"%PDF"):
        raise engine.EngineError("That file is not a PDF.")
    try:
        from pypdf import PdfReader, PdfWriter
    except ImportError:
        raise engine.EngineError("Reading PDFs needs the pypdf package. On the server run: pip install pypdf")
    try:
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted and not reader.decrypt(""):
            raise engine.EngineError("This PDF is password protected. Remove the password and upload it again.")
        pages = len(reader.pages)
    except engine.EngineError:
        raise
    except Exception:
        raise engine.EngineError("This PDF could not be opened. It may be damaged.")
    if pages == 0:
        raise engine.EngineError("This PDF has no pages.")
    if pages > MAX_PDF_PAGES:
        raise engine.EngineError(f"This PDF has {pages} pages. Split it into parts of at most {MAX_PDF_PAGES} pages.")
    folder = _dir(batch_id)
    os.makedirs(folder, exist_ok=True)
    chunks = 0
    for start in range(0, pages, PAGES_PER_CHUNK):
        writer = PdfWriter()
        for i in range(start, min(pages, start + PAGES_PER_CHUNK)):
            writer.add_page(reader.pages[i])
        with open(os.path.join(folder, f"chunk_{chunks}.pdf"), "wb") as fh:
            writer.write(fh)
        chunks += 1
    conn.execute("UPDATE import_batches SET pages = ?, chunks = ? WHERE id = ?", (pages, chunks, batch_id))
    return {"pages": pages, "chunks": chunks}


def add_image(conn, batch_id, data):
    batch = get_batch(conn, batch_id)
    if batch["kind"] != "photos":
        raise engine.EngineError("This upload takes a PDF, not photos.")
    if batch["chunks"] >= MAX_FILES:
        raise engine.EngineError(f"At most {MAX_FILES} photos per upload.")
    ext, _ = _image_type(data)
    if not ext:
        raise engine.EngineError("Photos must be JPEG, PNG or WebP.")
    folder = _dir(batch_id)
    os.makedirs(folder, exist_ok=True)
    index = batch["chunks"]
    with open(os.path.join(folder, f"chunk_{index}.{ext}"), "wb") as fh:
        fh.write(data)
    conn.execute("UPDATE import_batches SET pages = ?, chunks = ? WHERE id = ?", (index + 1, index + 1, batch_id))
    return {"chunks": index + 1}


def chunk_path(batch_id, index):
    """(path, mime) of one stored chunk, or (None, None)."""
    for path in glob.glob(os.path.join(_dir(batch_id), f"chunk_{int(index)}.*")):
        ext = path.rsplit(".", 1)[-1]
        return path, {"pdf": "application/pdf", "jpg": "image/jpeg", "png": "image/png", "webp": "image/webp"}.get(ext)
    return None, None


def _label(batch, chunk):
    if batch["kind"] == "photos":
        return f"photo {chunk + 1}"
    first = chunk * PAGES_PER_CHUNK + 1
    last = min(batch["pages"], first + PAGES_PER_CHUNK - 1)
    return f"page {first}" if first == last else f"pages {first} to {last}"


def _clean_answer(answer, qtype, n_left=0, n_right=0):
    answer = (answer or "").strip()
    if qtype == "matrix":
        try:
            return engine.parse_matrix_answer(answer, n_left, n_right) if answer else ""
        except engine.EngineError:
            return ""
    if qtype == "numerical":
        try:
            float(answer)
            return answer
        except ValueError:
            return ""
    letters = sorted({c for c in answer.upper() if c in "ABCD"})
    if qtype == "mcq_single" and len(letters) != 1:
        return ""
    return ",".join(letters)


def extract_chunk(conn, batch_id, index):
    """Have Gemini read one chunk and stage its questions. Safe to call again for a finished chunk."""
    batch = get_batch(conn, batch_id)
    index = int(index)
    if not 0 <= index < batch["chunks"]:
        raise engine.EngineError("That page group does not exist.")
    done = json.loads(batch["done_chunks"])
    if index in done:
        found = conn.execute("SELECT COUNT(*) FROM staged_questions WHERE batch_id = ? AND chunk = ?",
                             (batch_id, index)).fetchone()[0]
        return {"chunk": index, "chunks": batch["chunks"], "found": found, "repeat": True}
    ws = engine.workspace_row(conn, batch["workspace_id"])
    path, mime = chunk_path(batch_id, index)
    if not path:
        raise engine.EngineError("The stored file for these pages is missing. Upload it again.")
    topics = {r["name"].lower(): (r["id"], r["name"]) for r in conn.execute(
        "SELECT id, name FROM topics WHERE subject_id = ? AND active = 1 AND kind != 'unsorted' ORDER BY pos, name",
        (ws["subject_id"],))}
    with open(path, "rb") as fh:
        data = fh.read()
    rows = ai.extract_questions(ws["subject_name"], [name for _, name in topics.values()], mime, data)  # may raise AiError

    seen = {r[0] for r in conn.execute("SELECT text_key FROM questions WHERE workspace_id = ?", (batch["workspace_id"],))}
    for r in conn.execute("SELECT data FROM staged_questions WHERE batch_id = ? AND status = 'pending'", (batch_id,)):
        seen.add(engine.text_key(json.loads(r[0])["text"]))
    for row in rows:
        has_options = any(row["options"])
        left, right = row.get("left") or [], row.get("right") or []
        passage, passage_key = row.get("passage") or "", row.get("passage_key") or ""
        qtype = engine.QTYPE_ALIASES.get(row["qtype"]) or ("matrix" if left and right else
                                                          "mcq_single" if has_options else "numerical")
        group = ""
        if passage:  # keys repeat between chunks ("P1"), so they are scoped to the chunk
            group = f"{index}:{passage_key or hashlib.sha1(passage.encode()).hexdigest()[:6]}"
        level = engine.DIFFICULTY_ALIASES.get(row.get("difficulty", ""))
        key = engine.text_key(row["text"])
        item = {
            "text": row["text"], "qtype": qtype,
            "options": row["options"] if qtype in ("mcq_single", "mcq_multi") else ["", "", "", ""],
            "left": left if qtype == "matrix" else [], "right": right if qtype == "matrix" else [],
            "passage_key": group, "passage": passage,
            "answer": _clean_answer(row.get("answer", ""), qtype, len(left), len(right)), "solution": row.get("solution", ""),
            "topic_id": (topics.get((row.get("topic") or "").lower()) or (None,))[0],
            "difficulty": level or 2, "difficulty_ai": bool(level),
            "has_figure": row.get("has_figure", False), "figure_note": row.get("figure_note", ""), "duplicate": key in seen and not group,
            "figure_id": None,
        }
        seen.add(key)
        conn.execute("INSERT INTO staged_questions (batch_id, chunk, data) VALUES (?, ?, ?)",
                     (batch_id, index, json.dumps(item)))
    _tag_staged(conn, ws, batch_id, index)
    done.append(index)
    conn.execute("UPDATE import_batches SET done_chunks = ? WHERE id = ?", (json.dumps(sorted(done)), batch_id))
    return {"chunk": index, "chunks": batch["chunks"], "found": len(rows)}


def _tag_staged(conn, ws, batch_id, index):
    """Staged questions whose topic Gemini did not name from the list: keyword match, then one text-only Gemini
    batch, else Unsorted. A paragraph's questions share one topic."""
    rows = conn.execute("SELECT id, data FROM staged_questions WHERE batch_id = ? AND chunk = ?", (batch_id, index)).fetchall()
    items = [(r["id"], json.loads(r["data"])) for r in rows]
    units = {}
    for sid, it in items:
        key = it.get("passage_key") or f"q{sid}"
        units.setdefault(key, []).append((sid, it))
    todo = [members for members in units.values() if not all(it.get("topic_id") for _, it in members)]
    if not todo:
        return
    texts = [" ".join([members[0][1].get("passage") or ""] + [it["text"] for _, it in members]) for members in todo]
    tags = syllabus.tag_questions(conn, ws["subject_id"], texts)
    for members, tag in zip(todo, tags):
        for sid, it in members:
            it.update(topic_id=tag["topic_id"], topic_how=tag["how"], topic_confidence=tag["confidence"],
                      topic_suggestions=tag["suggestions"], topic_unsorted=tag["how"] == "unsorted")
            conn.execute("UPDATE staged_questions SET data = ? WHERE id = ?", (json.dumps(it), sid))


def batch_detail(conn, batch_id):
    batch = get_batch(conn, batch_id)
    items = []
    for r in conn.execute("SELECT id, chunk, data FROM staged_questions WHERE batch_id = ? AND status = 'pending' "
                          "ORDER BY chunk, id", (batch_id,)):
        items.append(dict(json.loads(r["data"]), id=r["id"], chunk=r["chunk"], label=_label(batch, r["chunk"])))
    counts = {r["status"]: r["n"] for r in conn.execute(
        "SELECT status, COUNT(*) AS n FROM staged_questions WHERE batch_id = ? GROUP BY status", (batch_id,))}
    return {"id": batch["id"], "workspace_id": batch["workspace_id"], "kind": batch["kind"], "name": batch["name"],
            "source": batch["source"], "source_ref": batch["source_ref"], "pages": batch["pages"],
            "chunks": batch["chunks"], "done": json.loads(batch["done_chunks"]), "items": items,
            "saved": counts.get("saved", 0), "skipped": counts.get("skipped", 0)}


def _question_data(it):
    options = list(it.get("options") or []) + [""] * 4
    return {"topic_id": it.get("topic_id"), "qtype": it.get("qtype"), "difficulty": it.get("difficulty"),
            "text": it.get("text"), "answer": it.get("answer"), "solution": it.get("solution"),
            "opt_a": options[0], "opt_b": options[1], "opt_c": options[2], "opt_d": options[3],
            "left": it.get("left"), "right": it.get("right"), "figure_id": it.get("figure_id"),
            "difficulty_ai": it.get("difficulty_ai")}


def _pending(conn, batch_id, sid):
    return conn.execute("SELECT id FROM staged_questions WHERE id = ? AND batch_id = ? AND status = 'pending'",
                        (sid, batch_id)).fetchone()


def save_items(conn, batch_id, items, groups=None):
    """Put the reviewed questions in the bank. items are single questions {id, topic_id, qtype, difficulty,
    difficulty_ai, text, options, left, right, answer, solution, figure_id}. groups are paragraphs
    {topic_id, text, figure_id, items: [...]} saved all together or not at all. Returns one result per
    question; failures are listed, not raised."""
    batch = get_batch(conn, batch_id)
    ws = engine.workspace_row(conn, batch["workspace_id"])
    source, source_ref = batch["source"], batch["source_ref"] or batch["name"]
    results = []
    for it in items:
        try:
            sid = int(it.get("id"))
        except (TypeError, ValueError):
            continue
        if not _pending(conn, batch_id, sid):
            results.append({"id": sid, "ok": False, "error": "This question was already handled."})
            continue
        try:
            q = engine.clean_question(conn, ws, _question_data(it))  # difficulty must be a real level here
            q["difficulty_auto"] = 1 if it.get("difficulty_ai") else 0
            staged = json.loads(conn.execute("SELECT data FROM staged_questions WHERE id = ?", (sid,)).fetchone()[0])
            if staged.get("topic_how") in ("keywords", "ai") and q["topic_id"] == staged.get("topic_id"):
                q["topic_auto"] = 1 if staged["topic_how"] == "keywords" else 2
                q["topic_confidence"] = staged.get("topic_confidence")
            q["source"], q["source_ref"] = source, source_ref
            engine._insert_question(conn, batch["workspace_id"], q)
            conn.execute("UPDATE staged_questions SET status = 'saved' WHERE id = ?", (sid,))
            results.append({"id": sid, "ok": True})
        except engine.EngineError as exc:
            results.append({"id": sid, "ok": False, "error": str(exc)})
    for g in groups or []:
        members = [it for it in (g.get("items") or []) if str(it.get("id", "")).lstrip("-").isdigit()]
        sids = [int(it["id"]) for it in members]
        if not sids or not all(_pending(conn, batch_id, s) for s in sids):
            results += [{"id": s, "ok": False, "error": "This paragraph was already handled."} for s in sids]
            continue
        try:
            engine.create_passage(conn, batch["workspace_id"], {
                "topic_id": g.get("topic_id"), "text": g.get("text"), "figure_id": g.get("figure_id"),
                "questions": [_question_data(it) for it in members], "source": source, "source_ref": source_ref})
            for s in sids:
                conn.execute("UPDATE staged_questions SET status = 'saved' WHERE id = ?", (s,))
            results += [{"id": s, "ok": True} for s in sids]
        except engine.EngineError as exc:
            results += [{"id": s, "ok": False, "error": str(exc)} for s in sids]
    return results


def set_figure(conn, batch_id, staged_id, figure_id):
    """Remember the figure a teacher attached to a waiting question, so it survives leaving the review screen."""
    batch = get_batch(conn, batch_id)
    row = conn.execute("SELECT id, data FROM staged_questions WHERE id = ? AND batch_id = ? AND status = 'pending'",
                       (staged_id, batch_id)).fetchone()
    if not row:
        raise engine.EngineError("This question was already handled.")
    item = json.loads(row["data"])
    item["figure_id"] = figures.check_owned(conn, figure_id, batch["workspace_id"])
    conn.execute("UPDATE staged_questions SET data = ? WHERE id = ?", (json.dumps(item), staged_id))
    return {"figure_id": item["figure_id"]}


def skip_items(conn, batch_id, ids):
    get_batch(conn, batch_id)
    clean = [int(i) for i in ids if str(i).isdigit()]
    if clean:
        conn.execute("UPDATE staged_questions SET status = 'skipped' WHERE batch_id = ? AND status = 'pending' "
                     "AND id IN (%s)" % ",".join("?" * len(clean)), [batch_id] + clean)
    return {"skipped": len(clean)}


def discard_batch(conn, batch_id):
    get_batch(conn, batch_id)
    conn.execute("DELETE FROM import_batches WHERE id = ?", (batch_id,))
    shutil.rmtree(_dir(batch_id), ignore_errors=True)


def open_batches(conn, ws_id):
    """Uploads of this workspace that still have unread pages or questions waiting for review."""
    out = []
    for b in conn.execute("SELECT * FROM import_batches WHERE workspace_id = ? ORDER BY id DESC", (ws_id,)):
        pending = conn.execute("SELECT COUNT(*) FROM staged_questions WHERE batch_id = ? AND status = 'pending'",
                               (b["id"],)).fetchone()[0]
        unread = b["chunks"] - len(json.loads(b["done_chunks"]))
        if pending or unread > 0:
            out.append({"id": b["id"], "kind": b["kind"], "name": b["name"], "source": b["source"],
                        "pending": pending, "unread": max(unread, 0), "created_at": b["created_at"]})
    return out


def purge_old(conn, days=PURGE_DAYS):
    """Remove uploads older than `days` (files and staged rows). Saved questions are untouched."""
    for r in conn.execute("SELECT id FROM import_batches WHERE created_at < ?", (time.time() - days * 86400,)).fetchall():
        discard_batch(conn, r["id"])
