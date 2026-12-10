"""Paper Desk web server. Standard library only.

Run:  python3 server.py            (http://127.0.0.1:8000)
      python3 server.py --host 0.0.0.0 --port 8000   (to share on a network; put HTTPS in front)
"""
import argparse
import json
import mimetypes
import os
import re
import secrets
import sys
import time
import traceback
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import ai
import db
import engine
import figures
import imports

STATIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
SESSION_TTL = 12 * 3600
MAX_BODY = 8 * 1024 * 1024
RAW_MAX = imports.MAX_PDF_BYTES  # largest file upload (a PDF)
SECURE_COOKIE = os.environ.get("PAPER_DESK_SECURE") == "1"


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status, self.message = status, message


class Ctx:
    def __init__(self, conn, user, body, query, raw=b""):
        self.conn, self.user, self.body, self.query, self.raw = conn, user, body, query, raw
        self.cookie = None  # ("set", token) or ("clear", None)


class Raw:
    """A file sent back as it is (an uploaded page or a figure)."""
    def __init__(self, ctype, data, cache="private, no-store"):
        self.ctype, self.data, self.cache = ctype, data, cache


ROUTES = []


def route(method, pattern, role="any", raw=False):
    """role: None = public, 'any' = signed in, 'admin' or 'teacher' = that role only.
    raw=True: the request body is a file (bytes), not JSON."""
    def deco(fn):
        ROUTES.append((method, re.compile("^" + pattern + "$"), role, fn, raw))
        return fn
    return deco


# ----------------------------------------------------------------------------------------------
# Helpers
# ----------------------------------------------------------------------------------------------

def need(body, key, label=None):
    value = body.get(key)
    if value is None or (isinstance(value, str) and not value.strip()):
        raise ApiError(400, f"{label or key} is required.")
    return value.strip() if isinstance(value, str) else value


def question_json(r):
    return {"id": r["id"], "topic_id": r["topic_id"], "topic": r["topic"], "qtype": r["qtype"],
            "difficulty": r["difficulty"], "difficulty_auto": r["difficulty_auto"], "source": r["source"], "source_ref": r["source_ref"], "figure_id": r["figure_id"], "text": r["text"],
            "left": engine.matrix_parts(r["extra"])[0], "right": engine.matrix_parts(r["extra"])[1],
            "passage_id": r["passage_id"], "passage_pos": r["passage_pos"], "passage_text": r["passage_text"],
            "passage_figure_id": r["passage_figure_id"],
            "options": [r["opt_a"], r["opt_b"], r["opt_c"], r["opt_d"]], "answer": r["answer"],
            "solution": r["solution"], "status": r["status"], "aside_count": r["aside_count"],
            "times_used": r["times_used"]}


def workspace_counts(conn, ws_id):
    row = conn.execute(
        """SELECT COUNT(*) AS total,
                  COALESCE(SUM(status='fresh'), 0) AS fresh, COALESCE(SUM(status='used'), 0) AS used,
                  COALESCE(SUM(status='set_aside'), 0) AS set_aside
           FROM questions WHERE workspace_id = ?""", (ws_id,)).fetchone()
    return dict(row)


def workspace_json(conn, w, with_topics):
    out = {"id": w["id"], "subject_id": w["subject_id"], "subject": w["subject_name"], "batch_id": w["batch_id"],
           "batch": w["batch_name"], "teacher_id": w["teacher_id"], "teacher": w["teacher_name"],
           "counts": workspace_counts(conn, w["id"]),
           "papers": conn.execute("SELECT COUNT(*) FROM papers WHERE workspace_id = ?", (w["id"],)).fetchone()[0]}
    if with_topics:
        out["topics"] = [dict(t) for t in conn.execute(
            "SELECT id, name FROM topics WHERE subject_id = ? ORDER BY name", (w["subject_id"],))]
    return out


WS_SELECT = """SELECT w.*, s.name AS subject_name, b.name AS batch_name, u.name AS teacher_name
               FROM workspaces w JOIN subjects s ON s.id = w.subject_id JOIN batches b ON b.id = w.batch_id
               JOIN users u ON u.id = w.teacher_id"""


def own_workspace(ctx, ws_id):
    """A teacher reaches only the workspaces assigned to them. Admins never reach question banks."""
    if ctx.user["role"] != "teacher":
        raise ApiError(403, "Question banks belong to the teachers. Admins can see counts only.")
    row = ctx.conn.execute("SELECT id FROM workspaces WHERE id = ? AND teacher_id = ?",
                           (int(ws_id), ctx.user["id"])).fetchone()
    if not row:
        raise ApiError(404, "Workspace not found.")
    return int(ws_id)


def paper_for(ctx, paper_id, write=False):
    try:
        detail = engine.paper_detail(ctx.conn, int(paper_id))
    except engine.EngineError:
        raise ApiError(404, "Paper not found.")
    if ctx.user["role"] == "teacher":
        if detail["teacher_id"] != ctx.user["id"]:
            raise ApiError(404, "Paper not found.")
    elif write or detail["status"] != "final":
        raise ApiError(403, "Admins can only open finalized papers.")
    return detail


def validate_spec(spec):
    if not isinstance(spec, dict) or not isinstance(spec.get("sections"), list) or not spec["sections"]:
        raise ApiError(400, "A format needs at least one section.")
    if len(spec["sections"]) > 10:
        raise ApiError(400, "A format can have at most 10 sections.")
    sections = []
    for sec in spec["sections"]:
        try:
            clean = {"name": str(sec.get("name", "")).strip(), "qtype": sec.get("qtype"),
                     "count": int(sec.get("count", 0)), "marks": float(sec.get("marks", 0)),
                     "negative": float(sec.get("negative", 0)), "partial": bool(sec.get("partial", False)),
                     "instructions": str(sec.get("instructions", "")).strip()}
        except (TypeError, ValueError):
            raise ApiError(400, "Section counts and marks must be numbers.")
        if not clean["name"]:
            raise ApiError(400, "Every section needs a name.")
        if clean["qtype"] not in engine.SECTION_TYPES:
            raise ApiError(400, "Pick a question type for every section.")
        if not 0 <= clean["count"] <= 200 or not 0 <= clean["marks"] <= 50 or not 0 <= clean["negative"] <= 50:
            raise ApiError(400, "Section counts or marks are out of range.")
        for key in ("marks", "negative"):
            if clean[key] == int(clean[key]):
                clean[key] = int(clean[key])
        sections.append(clean)
    mix = spec.get("difficulty_mix") or {}
    try:
        mix = {str(k): float(mix.get(str(k), 0)) for k in (1, 2, 3)}
    except (TypeError, ValueError):
        raise ApiError(400, "Difficulty mix must be numbers.")
    if min(mix.values()) < 0 or sum(mix.values()) <= 0:
        mix = {"1": 0.3, "2": 0.5, "3": 0.2}
    return {"difficulty_mix": mix, "sections": sections}


# ----------------------------------------------------------------------------------------------
# Session and account routes
# ----------------------------------------------------------------------------------------------

def current_user(conn, cookie_header):
    if not cookie_header:
        return None
    jar = SimpleCookie()
    try:
        jar.load(cookie_header)
    except Exception:
        return None
    if "sid" not in jar:
        return None
    row = conn.execute(
        "SELECT u.id, u.username, u.name, u.role, s.created_at FROM sessions s JOIN users u ON u.id = s.user_id "
        "WHERE s.token = ?", (jar["sid"].value,)).fetchone()
    if not row:
        return None
    if time.time() - row["created_at"] > SESSION_TTL:
        conn.execute("DELETE FROM sessions WHERE token = ?", (jar["sid"].value,))
        return None
    return {"id": row["id"], "username": row["username"], "name": row["name"], "role": row["role"],
            "token": jar["sid"].value}


@route("GET", r"/api/me", role=None)
def api_me(ctx):
    u = ctx.user
    return {"user": {k: u[k] for k in ("id", "username", "name", "role")} if u else None}


@route("POST", r"/api/login", role=None)
def api_login(ctx):
    username, password = str(ctx.body.get("username", "")).strip(), str(ctx.body.get("password", ""))
    row = ctx.conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
    if not row or not db.check_password(password, row["pw_salt"], row["pw_hash"]):
        time.sleep(0.4)
        raise ApiError(401, "Wrong username or password.")
    token = secrets.token_urlsafe(32)
    ctx.conn.execute("DELETE FROM sessions WHERE created_at < ?", (time.time() - SESSION_TTL,))
    ctx.conn.execute("INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)", (token, row["id"], time.time()))
    ctx.cookie = ("set", token)
    return {"user": {"id": row["id"], "username": row["username"], "name": row["name"], "role": row["role"]}}


@route("POST", r"/api/logout", role=None)
def api_logout(ctx):
    if ctx.user:
        ctx.conn.execute("DELETE FROM sessions WHERE token = ?", (ctx.user["token"],))
    ctx.cookie = ("clear", None)
    return {"ok": True}


@route("POST", r"/api/password")
def api_change_password(ctx):
    row = ctx.conn.execute("SELECT * FROM users WHERE id = ?", (ctx.user["id"],)).fetchone()
    if not db.check_password(str(ctx.body.get("current", "")), row["pw_salt"], row["pw_hash"]):
        raise ApiError(400, "The current password is wrong.")
    new = str(ctx.body.get("new", ""))
    if len(new) < 8:
        raise ApiError(400, "Use at least 8 characters for the new password.")
    salt, digest = db.hash_password(new)
    ctx.conn.execute("UPDATE users SET pw_salt = ?, pw_hash = ? WHERE id = ?", (salt, digest, row["id"]))
    return {"ok": True}


@route("GET", r"/api/workspaces")
def api_workspaces(ctx):
    if ctx.user["role"] == "teacher":
        rows = ctx.conn.execute(WS_SELECT + " WHERE w.teacher_id = ? ORDER BY s.name, b.name", (ctx.user["id"],)).fetchall()
        return {"workspaces": [workspace_json(ctx.conn, w, True) for w in rows]}
    rows = ctx.conn.execute(WS_SELECT + " ORDER BY b.name, s.name").fetchall()
    return {"workspaces": [workspace_json(ctx.conn, w, False) for w in rows]}


@route("GET", r"/api/config")
def api_config(ctx):
    """What the screens need to know about the optional Gemini tagging."""
    return {"ai": {"enabled": ai.enabled(), "model": ai.model_name()}, "figures": figures.capabilities()}


@route("GET", r"/api/templates")
def api_templates(ctx):
    rows = ctx.conn.execute("SELECT id, name, spec FROM templates ORDER BY id").fetchall()
    return {"templates": [{"id": r["id"], "name": r["name"], "spec": json.loads(r["spec"])} for r in rows]}


# ----------------------------------------------------------------------------------------------
# Admin routes
# ----------------------------------------------------------------------------------------------

@route("GET", r"/api/admin/overview", role="admin")
def admin_overview(ctx):
    c = ctx.conn
    subjects = []
    for s in c.execute("SELECT id, name FROM subjects ORDER BY name"):
        topics = [dict(t) for t in c.execute(
            "SELECT t.id, t.name, (SELECT COUNT(*) FROM questions q WHERE q.topic_id = t.id) AS questions "
            "FROM topics t WHERE t.subject_id = ? ORDER BY t.name", (s["id"],))]
        subjects.append({"id": s["id"], "name": s["name"], "topics": topics})
    return {
        "users": [dict(u) for u in c.execute("SELECT id, username, name, role FROM users ORDER BY role, name")],
        "batches": [dict(b) for b in c.execute("SELECT id, name FROM batches ORDER BY name")],
        "subjects": subjects,
        "workspaces": [workspace_json(c, w, False) for w in c.execute(WS_SELECT + " ORDER BY b.name, s.name")],
    }


def _unique(fn, message):
    try:
        return fn()
    except Exception as exc:
        if "UNIQUE" in str(exc):
            raise ApiError(400, message)
        raise


@route("POST", r"/api/admin/users", role="admin")
def admin_add_user(ctx):
    username, name, password = need(ctx.body, "username", "Username"), need(ctx.body, "name", "Name"), str(ctx.body.get("password", ""))
    role = ctx.body.get("role", "teacher")
    if role not in ("teacher", "admin"):
        raise ApiError(400, "Role must be teacher or admin.")
    if not re.fullmatch(r"[A-Za-z0-9._-]{3,40}", username):
        raise ApiError(400, "Usernames use letters, digits, dot, dash or underscore (3 to 40 characters).")
    if len(password) < 8:
        raise ApiError(400, "Use at least 8 characters for the password.")
    uid = _unique(lambda: db.create_user(ctx.conn, username, name, password, role), "That username is taken.")
    return {"id": uid}


@route("POST", r"/api/admin/users/(\d+)/password", role="admin")
def admin_reset_password(ctx, uid):
    password = str(ctx.body.get("password", ""))
    if len(password) < 8:
        raise ApiError(400, "Use at least 8 characters for the password.")
    salt, digest = db.hash_password(password)
    ctx.conn.execute("UPDATE users SET pw_salt = ?, pw_hash = ? WHERE id = ?", (salt, digest, int(uid)))
    ctx.conn.execute("DELETE FROM sessions WHERE user_id = ?", (int(uid),))
    return {"ok": True}


@route("DELETE", r"/api/admin/users/(\d+)", role="admin")
def admin_delete_user(ctx, uid):
    uid = int(uid)
    if uid == ctx.user["id"]:
        raise ApiError(400, "You cannot delete your own account.")
    if ctx.conn.execute("SELECT 1 FROM workspaces WHERE teacher_id = ?", (uid,)).fetchone():
        raise ApiError(400, "This teacher still owns workspaces. Remove or reassign them first.")
    ctx.conn.execute("DELETE FROM users WHERE id = ?", (uid,))
    return {"ok": True}


@route("POST", r"/api/admin/batches", role="admin")
def admin_add_batch(ctx):
    name = need(ctx.body, "name", "Batch name")
    return {"id": _unique(lambda: ctx.conn.execute("INSERT INTO batches (name) VALUES (?)", (name,)).lastrowid,
                          "That batch already exists.")}


@route("DELETE", r"/api/admin/batches/(\d+)", role="admin")
def admin_delete_batch(ctx, bid):
    if ctx.conn.execute("SELECT 1 FROM workspaces WHERE batch_id = ?", (int(bid),)).fetchone():
        raise ApiError(400, "This batch still has workspaces.")
    ctx.conn.execute("DELETE FROM batches WHERE id = ?", (int(bid),))
    return {"ok": True}


@route("POST", r"/api/admin/subjects", role="admin")
def admin_add_subject(ctx):
    name = need(ctx.body, "name", "Subject name")
    return {"id": _unique(lambda: ctx.conn.execute("INSERT INTO subjects (name) VALUES (?)", (name,)).lastrowid,
                          "That subject already exists.")}


@route("POST", r"/api/admin/topics", role="admin")
def admin_add_topics(ctx):
    sid = int(need(ctx.body, "subject_id", "Subject"))
    names = [n.strip() for n in str(need(ctx.body, "name", "Topic name")).split("\n") if n.strip()]
    added = 0
    for n in names:
        added += ctx.conn.execute("INSERT OR IGNORE INTO topics (subject_id, name) VALUES (?, ?)", (sid, n)).rowcount
    return {"added": added}


@route("DELETE", r"/api/admin/topics/(\d+)", role="admin")
def admin_delete_topic(ctx, tid):
    if ctx.conn.execute("SELECT 1 FROM questions WHERE topic_id = ?", (int(tid),)).fetchone():
        raise ApiError(400, "Teachers have questions under this topic, so it cannot be removed.")
    ctx.conn.execute("DELETE FROM topics WHERE id = ?", (int(tid),))
    return {"ok": True}


@route("POST", r"/api/admin/workspaces", role="admin")
def admin_add_workspace(ctx):
    t, s, b = (int(need(ctx.body, k, k)) for k in ("teacher_id", "subject_id", "batch_id"))
    row = ctx.conn.execute("SELECT role FROM users WHERE id = ?", (t,)).fetchone()
    if not row or row["role"] != "teacher":
        raise ApiError(400, "Choose a teacher account.")
    return {"id": _unique(lambda: ctx.conn.execute(
        "INSERT INTO workspaces (teacher_id, subject_id, batch_id) VALUES (?, ?, ?)", (t, s, b)).lastrowid,
        "That subject already has a teacher for this batch.")}


@route("DELETE", r"/api/admin/workspaces/(\d+)", role="admin")
def admin_delete_workspace(ctx, wid):
    wid = int(wid)
    if ctx.conn.execute("SELECT 1 FROM questions WHERE workspace_id = ?", (wid,)).fetchone() or \
            ctx.conn.execute("SELECT 1 FROM papers WHERE workspace_id = ?", (wid,)).fetchone():
        raise ApiError(400, "This workspace has questions or papers, so it cannot be removed.")
    ctx.conn.execute("DELETE FROM workspaces WHERE id = ?", (wid,))
    return {"ok": True}


@route("POST", r"/api/admin/templates", role="admin")
def admin_add_template(ctx):
    name, spec = need(ctx.body, "name", "Format name"), validate_spec(ctx.body.get("spec"))
    return {"id": _unique(lambda: ctx.conn.execute("INSERT INTO templates (name, spec) VALUES (?, ?)",
                                                  (name, json.dumps(spec))).lastrowid, "A format with that name exists.")}


@route("PUT", r"/api/admin/templates/(\d+)", role="admin")
def admin_edit_template(ctx, tid):
    name, spec = need(ctx.body, "name", "Format name"), validate_spec(ctx.body.get("spec"))
    _unique(lambda: ctx.conn.execute("UPDATE templates SET name = ?, spec = ? WHERE id = ?", (name, json.dumps(spec), int(tid))),
            "A format with that name exists.")
    return {"ok": True}


@route("DELETE", r"/api/admin/templates/(\d+)", role="admin")
def admin_delete_template(ctx, tid):
    ctx.conn.execute("DELETE FROM templates WHERE id = ?", (int(tid),))
    return {"ok": True}


# ----------------------------------------------------------------------------------------------
# Teacher routes: question bank
# ----------------------------------------------------------------------------------------------

@route("GET", r"/api/ws/(\d+)/questions", role="teacher")
def ws_questions(ctx, ws):
    ws = own_workspace(ctx, ws)
    q = ctx.query
    where, args = ["q.workspace_id = ?"], [ws]
    for key, col in (("topic", "q.topic_id"), ("status", "q.status"), ("difficulty", "q.difficulty"), ("source", "q.source")):
        if q.get(key, [""])[0]:
            where.append(f"{col} = ?")
            args.append(q[key][0])
    kind = q.get("qtype", [""])[0]
    if kind == "comprehension":  # paragraph questions are listed under their own filter
        where.append("q.passage_id IS NOT NULL")
    elif kind:
        where.append("q.qtype = ? AND q.passage_id IS NULL")
        args.append(kind)
    if q.get("q", [""])[0]:
        where.append("q.text_key LIKE ?")
        args.append("%" + engine.text_key(q["q"][0]) + "%")
    limit = max(1, min(int(q.get("limit", ["50"])[0]), 200))
    offset = max(0, int(q.get("offset", ["0"])[0]))
    base = (" FROM questions q JOIN topics t ON t.id = q.topic_id LEFT JOIN passages p ON p.id = q.passage_id WHERE "
            + " AND ".join(where))
    total = ctx.conn.execute("SELECT COUNT(*)" + base, args).fetchone()[0]
    rows = ctx.conn.execute("SELECT q.*, t.name AS topic, p.text AS passage_text, p.figure_id AS passage_figure_id" + base + " ORDER BY CASE WHEN q.passage_id IS NULL THEN q.id ELSE (SELECT MAX(m.id) FROM questions m WHERE m.passage_id = q.passage_id) END DESC,"
                            " q.passage_pos ASC, q.id DESC LIMIT ? OFFSET ?",
                            args + [limit, offset]).fetchall()
    return {"total": total, "questions": [question_json(r) for r in rows]}


@route("POST", r"/api/ws/(\d+)/questions", role="teacher")
def ws_add_question(ctx, ws):
    ws = own_workspace(ctx, ws)
    return {"id": engine.add_question(ctx.conn, ws, ctx.body)}


@route("PUT", r"/api/ws/(\d+)/questions/(\d+)", role="teacher")
def ws_edit_question(ctx, ws, qid):
    ws = own_workspace(ctx, ws)
    engine.update_question(ctx.conn, ws, int(qid), ctx.body)
    return {"ok": True}


@route("DELETE", r"/api/ws/(\d+)/questions/(\d+)", role="teacher")
def ws_delete_question(ctx, ws, qid):
    ws = own_workspace(ctx, ws)
    engine.delete_question(ctx.conn, ws, int(qid))
    return {"ok": True}


@route("POST", r"/api/ws/(\d+)/passages", role="teacher")
def ws_add_passage(ctx, ws):
    ws = own_workspace(ctx, ws)
    return {"passage_id": engine.create_passage(ctx.conn, ws, ctx.body)}


@route("PUT", r"/api/ws/(\d+)/passages/(\d+)", role="teacher")
def ws_edit_passage(ctx, ws, pid):
    ws = own_workspace(ctx, ws)
    engine.update_passage(ctx.conn, ws, int(pid), ctx.body)
    return {"ok": True}


@route("DELETE", r"/api/ws/(\d+)/passages/(\d+)", role="teacher")
def ws_delete_passage(ctx, ws, pid):
    ws = own_workspace(ctx, ws)
    engine.delete_passage(ctx.conn, ws, int(pid))
    return {"ok": True}


@route("POST", r"/api/ws/(\d+)/import", role="teacher")
def ws_import(ctx, ws):
    ws = own_workspace(ctx, ws)
    return engine.import_csv(ctx.conn, ws, str(ctx.body.get("csv", "")),
                             "pyq" if ctx.body.get("source") == "pyq" else "new", str(ctx.body.get("source_ref") or "")[:200])


@route("GET", r"/api/ws/(\d+)/stats", role="teacher")
def ws_stats(ctx, ws):
    ws = own_workspace(ctx, ws)
    untagged = ctx.conn.execute(
        "SELECT COUNT(*) FROM questions WHERE workspace_id = ? AND difficulty_auto = 0", (ws,)).fetchone()[0]
    return {"topics": engine.bank_stats(ctx.conn, ws), "counts": workspace_counts(ctx.conn, ws),
            "untagged": untagged, "ai": {"enabled": ai.enabled(), "model": ai.model_name()}}


@route("POST", r"/api/ws/(\d+)/tag-difficulty", role="teacher")
def ws_tag_difficulty(ctx, ws):
    """Tag one batch of the bank's questions with Gemini. The screen repeats this call
    until nothing is left untagged."""
    ws = own_workspace(ctx, ws)
    try:
        limit = int(ctx.body.get("limit") or 20)
    except (TypeError, ValueError):
        limit = 20
    return engine.tag_bank_difficulties(ctx.conn, ws, limit)


# ----------------------------------------------------------------------------------------------
# Teacher routes: papers
# ----------------------------------------------------------------------------------------------

@route("POST", r"/api/ws/(\d+)/generate", role="teacher")
def ws_generate(ctx, ws):
    ws = own_workspace(ctx, ws)
    b = ctx.body
    counts = b.get("counts") if isinstance(b.get("counts"), dict) else {}
    try:
        pid = engine.generate_paper(ctx.conn, ws, int(b.get("template_id") or 0), b.get("topic_ids") or [],
                                    counts, str(b.get("title") or ""), b.get("seed"),
                                    priorities=b.get("priorities"), levels=b.get("levels"))
    except (TypeError, ValueError):
        raise ApiError(400, "Check the counts and the seed: they must be whole numbers.")
    return {"paper_id": pid}


@route("GET", r"/api/ws/(\d+)/papers", role="any")
def ws_papers(ctx, ws):
    if ctx.user["role"] == "teacher":
        ws = own_workspace(ctx, ws)
        where = ""
    else:
        ws, where = int(ws), " AND p.status = 'final'"
    rows = ctx.conn.execute(
        "SELECT p.id, p.title, p.status, p.created_at, p.finalized_at, "
        "(SELECT COUNT(*) FROM paper_items i WHERE i.paper_id = p.id) AS questions, "
        "(SELECT COUNT(*) FROM paper_replacements r WHERE r.paper_id = p.id) AS replacements "
        "FROM papers p WHERE p.workspace_id = ?" + where + " ORDER BY p.id DESC", (ws,)).fetchall()
    return {"papers": [dict(r) for r in rows]}


@route("GET", r"/api/papers/(\d+)")
def paper_get(ctx, pid):
    return paper_for(ctx, pid)


@route("POST", r"/api/papers/(\d+)/replace", role="teacher")
def paper_replace(ctx, pid):
    paper_for(ctx, pid, write=True)
    return engine.replace_item(ctx.conn, int(pid), int(need(ctx.body, "item_id", "item_id")))


@route("POST", r"/api/papers/(\d+)/finalize", role="teacher")
def paper_finalize(ctx, pid):
    paper_for(ctx, pid, write=True)
    engine.finalize_paper(ctx.conn, int(pid))
    return {"ok": True}


@route("POST", r"/api/papers/(\d+)/title", role="teacher")
def paper_title(ctx, pid):
    paper_for(ctx, pid, write=True)
    ctx.conn.execute("UPDATE papers SET title = ? WHERE id = ?", (need(ctx.body, "title", "Title"), int(pid)))
    return {"ok": True}


@route("DELETE", r"/api/papers/(\d+)", role="teacher")
def paper_discard(ctx, pid):
    paper_for(ctx, pid, write=True)
    engine.discard_paper(ctx.conn, int(pid))
    return {"ok": True}


# ----------------------------------------------------------------------------------------------
# Teacher routes: reading PDFs and photos
# ----------------------------------------------------------------------------------------------

def batch_for(ctx, batch_id):
    """An upload is reachable only by the teacher who owns its workspace."""
    row = ctx.conn.execute(
        "SELECT b.id FROM import_batches b JOIN workspaces w ON w.id = b.workspace_id "
        "WHERE b.id = ? AND w.teacher_id = ?", (int(batch_id), ctx.user["id"])).fetchone()
    if not row:
        raise ApiError(404, "Upload not found.")
    return int(batch_id)


@route("GET", r"/api/ws/(\d+)/imports", role="teacher")
def ws_imports(ctx, ws):
    ws = own_workspace(ctx, ws)
    return {"imports": imports.open_batches(ctx.conn, ws)}


@route("POST", r"/api/ws/(\d+)/imports", role="teacher")
def ws_new_import(ctx, ws):
    ws = own_workspace(ctx, ws)
    b = ctx.body
    return {"batch_id": imports.new_batch(ctx.conn, ws, b.get("kind"), b.get("name"), b.get("source"), b.get("source_ref"))}


@route("POST", r"/api/imports/(\d+)/file", role="teacher", raw=True)
def import_file(ctx, bid):
    bid = batch_for(ctx, bid)
    data = ctx.raw
    if not data:
        raise ApiError(400, "The file is empty.")
    if imports.get_batch(ctx.conn, bid)["kind"] == "pdf":
        return imports.add_pdf(ctx.conn, bid, data)
    if len(data) > imports.MAX_IMAGE_BYTES:
        raise ApiError(413, "That photo is too large.")
    return imports.add_image(ctx.conn, bid, data)


@route("POST", r"/api/imports/(\d+)/extract", role="teacher")
def import_extract(ctx, bid):
    bid = batch_for(ctx, bid)
    try:
        chunk = int(ctx.body.get("chunk"))
    except (TypeError, ValueError):
        raise ApiError(400, "Say which page group to read.")
    return imports.extract_chunk(ctx.conn, bid, chunk)


@route("GET", r"/api/imports/(\d+)", role="teacher")
def import_detail(ctx, bid):
    return imports.batch_detail(ctx.conn, batch_for(ctx, bid))


@route("GET", r"/api/imports/(\d+)/source/(\d+)", role="teacher")
def import_source(ctx, bid, chunk):
    path, mime = imports.chunk_path(batch_for(ctx, bid), int(chunk))
    if not path:
        raise ApiError(404, "That page is no longer stored.")
    with open(path, "rb") as fh:
        return Raw(mime or "application/octet-stream", fh.read())


@route("POST", r"/api/imports/(\d+)/save", role="teacher")
def import_save(ctx, bid):
    items, groups = ctx.body.get("items") or [], ctx.body.get("groups") or []
    if not isinstance(items, list) or not isinstance(groups, list) or len(items) + len(groups) > 200 or not (items or groups):
        raise ApiError(400, "Send between 1 and 200 questions to save.")
    return {"results": imports.save_items(ctx.conn, batch_for(ctx, bid), items, groups)}


@route("POST", r"/api/imports/(\d+)/skip", role="teacher")
def import_skip(ctx, bid):
    return imports.skip_items(ctx.conn, batch_for(ctx, bid), ctx.body.get("ids") or [])


@route("DELETE", r"/api/imports/(\d+)", role="teacher")
def import_discard(ctx, bid):
    imports.discard_batch(ctx.conn, batch_for(ctx, bid))
    return {"ok": True}


# ----------------------------------------------------------------------------------------------
# Figures: pictures attached to questions
# ----------------------------------------------------------------------------------------------

@route("POST", r"/api/ws/(\d+)/figures", role="teacher", raw=True)
def ws_add_figure(ctx, ws):
    ws = own_workspace(ctx, ws)
    return {"figure_id": figures.store_figure(ctx.conn, ws, ctx.raw)}


@route("GET", r"/api/figures/(\d+)")
def figure_get(ctx, fid):
    found = figures.figure_file(ctx.conn, int(fid))
    if not found:
        raise ApiError(404, "Figure not found.")
    path, mime, ws_id = found
    if ctx.user["role"] == "teacher":
        allowed = ctx.conn.execute("SELECT 1 FROM workspaces WHERE id = ? AND teacher_id = ?", (ws_id, ctx.user["id"])).fetchone()
    else:  # admins see only figures on finalized papers
        allowed = ctx.conn.execute(
            "SELECT 1 FROM paper_items i JOIN papers p ON p.id = i.paper_id JOIN questions q ON q.id = i.question_id "
            "WHERE q.figure_id = ? AND p.status = 'final'", (int(fid),)).fetchone()
    if not allowed:
        raise ApiError(404, "Figure not found.")
    with open(path, "rb") as fh:
        return Raw(mime, fh.read(), "private, max-age=86400, immutable")  # a figure never changes once stored


@route("POST", r"/api/imports/(\d+)/figure", role="teacher")
def import_figure(ctx, bid):
    try:
        staged = int(ctx.body.get("id"))
    except (TypeError, ValueError):
        raise ApiError(400, "Say which question.")
    return imports.set_figure(ctx.conn, batch_for(ctx, bid), staged, ctx.body.get("figure_id"))


# ----------------------------------------------------------------------------------------------
# HTTP plumbing
# ----------------------------------------------------------------------------------------------

CSP = ("default-src 'self'; script-src 'self' https://cdn.jsdelivr.net; "
       "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com; "
       "font-src 'self' https://cdn.jsdelivr.net https://fonts.gstatic.com data:; img-src 'self' data: blob:; "
       "frame-ancestors 'none'; base-uri 'none'; form-action 'self'")


class Handler(BaseHTTPRequestHandler):
    server_version = "PaperDesk/1.0"

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (self.log_date_time_string(), fmt % args))

    def _headers(self, status, ctype, length, extra=None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(length))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or []):
            self.send_header(k, v)
        self.end_headers()

    def send_json(self, data, status=200, cookie=None):
        raw = json.dumps(data).encode("utf-8")
        extra = []
        if cookie:
            flags = "; Path=/; HttpOnly; SameSite=Lax" + ("; Secure" if SECURE_COOKIE else "")
            if cookie[0] == "set":
                extra.append(("Set-Cookie", f"sid={cookie[1]}{flags}; Max-Age={SESSION_TTL}"))
            else:
                extra.append(("Set-Cookie", f"sid={flags}; Max-Age=0"))
        self._headers(status, "application/json; charset=utf-8", len(raw), extra)
        self.wfile.write(raw)

    def do_GET(self):
        self.dispatch("GET")

    def do_POST(self):
        self.dispatch("POST")

    def do_PUT(self):
        self.dispatch("PUT")

    def do_DELETE(self):
        self.dispatch("DELETE")

    def dispatch(self, method):
        parsed = urlparse(self.path)
        try:
            if parsed.path.startswith("/api/"):
                self.handle_api(method, parsed.path, parse_qs(parsed.query))
            elif method == "GET":
                self.serve_static(parsed.path)
            else:
                raise ApiError(405, "Method not allowed.")
        except ApiError as exc:
            self.send_json({"error": exc.message}, exc.status)
        except engine.EngineError as exc:
            self.send_json({"error": str(exc)}, 400)
        except ai.AiError as exc:
            self.send_json({"error": str(exc)}, 400)
        except Exception:
            traceback.print_exc()
            self.send_json({"error": "Something went wrong on the server."}, 500)

    def handle_api(self, method, path, query):
        match = None
        for m, pattern, role, fn, is_raw in ROUTES:
            if m == method and pattern.match(path):
                match = (pattern.match(path), role, fn, is_raw)
                break
        if not match:
            raise ApiError(404, "Not found.")
        mt, role, fn, is_raw = match
        body, raw_body = {}, b""
        if method != "GET":
            length = int(self.headers.get("Content-Length") or 0)
            if is_raw:
                # A file upload. The custom header cannot be sent by another website's form, so it
                # protects this route the way the JSON content type protects the others.
                if self.headers.get("X-Paper-Desk") != "1":
                    raise ApiError(403, "Upload requests must come from the Paper Desk screens.")
                if length > RAW_MAX:
                    raise ApiError(413, "That file is too large (the limit is %d MB)." % (RAW_MAX // 1048576))
                raw_body = self.rfile.read(length) if length else b""
            else:
                if length > MAX_BODY:
                    raise ApiError(413, "That request is too large.")
                if "application/json" not in (self.headers.get("Content-Type") or ""):
                    raise ApiError(415, "Send JSON.")
                raw = self.rfile.read(length) if length else b""
                try:
                    body = json.loads(raw or b"{}")
                except ValueError:
                    raise ApiError(400, "The request body is not valid JSON.")
                if not isinstance(body, dict):
                    raise ApiError(400, "The request body must be a JSON object.")
        conn = db.connect()
        try:
            user = current_user(conn, self.headers.get("Cookie"))
            if role is not None:
                if not user:
                    raise ApiError(401, "Sign in first.")
                if role in ("admin", "teacher") and user["role"] != role:
                    raise ApiError(403, "Your account cannot do that.")
            ctx = Ctx(conn, user, body, query, raw_body)
            result = fn(ctx, *mt.groups())
            conn.commit()
        except BaseException:
            conn.rollback()
            raise
        finally:
            conn.close()
        if isinstance(result, Raw):
            self.send_response(200)
            self.send_header("Content-Type", result.ctype)
            self.send_header("Content-Length", str(len(result.data)))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Cache-Control", result.cache)
            self.send_header("Content-Disposition", "inline")
            self.end_headers()
            self.wfile.write(result.data)
            return
        self.send_json(result, 200, ctx.cookie)

    def serve_static(self, path):
        if path in ("/", ""):
            path = "/index.html"
        elif path == "/print":
            path = "/print.html"
        full = os.path.normpath(os.path.join(STATIC_DIR, path.lstrip("/")))
        if not full.startswith(STATIC_DIR + os.sep) or not os.path.isfile(full):
            raise ApiError(404, "Page not found.")
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        with open(full, "rb") as fh:
            raw = fh.read()
        self._headers(200, ctype + ("; charset=utf-8" if ctype.startswith("text/") or ctype.endswith("javascript") else ""),
                      len(raw))
        self.wfile.write(raw)


def main():
    parser = argparse.ArgumentParser(description="Paper Desk")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()
    conn = db.connect()
    password = db.init_db(conn)
    imports.purge_old(conn)  # drop upload files older than 30 days
    figures.purge_orphans(conn)  # and figures nothing refers to any more
    conn.commit()
    conn.close()
    if password:
        print("=" * 60)
        print("First run: created the admin account")
        print("  username: admin")
        print(f"  password: {password}")
        print("Sign in and change the password from the account menu.")
        print("=" * 60)
    httpd = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"Paper Desk is running at http://{args.host}:{args.port}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
