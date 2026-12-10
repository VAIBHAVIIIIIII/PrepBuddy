"""Exams: the admin's schedule, the teachers' sections, submission by finalizing, reminders and assembly.

An exam is for one batch on one day (Asia/Kolkata) and uses one paper format. It has one section per subject
workspace of that batch, in the subject order the admin chooses. A teacher makes a paper "for" a section; when
the paper is finalized, the section is submitted. When every section is in, the admin gets one assembled paper:
subjects in order, question numbers running on, one answer key. The admin sees finalized papers only.

Reminders: 7 days before the exam (or as soon as the exam is created inside that week) every teacher with a
section still missing is reminded, and every admin gets a summary; on the day before (or the day itself, if the
day before was missed) once more if still missing. Each reminder is written to reminder_log under a UNIQUE key
before it goes out, so however often run_reminders runs, a reminder goes out once.
"""
import json
import re
from datetime import date, datetime

import control
import engine
import notify
import patterns

REMINDER_HOUR = 8  # no reminders before 08:00 in India
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


class ExamError(engine.EngineError):
    pass


def _day(value):
    value = str(value or "").strip()
    if not DATE_RE.match(value):
        raise ExamError("Give the exam date as YYYY-MM-DD.")
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise ExamError("That exam date does not exist.")


def exam_row(conn, exam_id):
    row = conn.execute("SELECT e.*, b.name AS batch_name, t.name AS template_name, t.spec AS template_spec FROM exams e "
                       "JOIN batches b ON b.id = e.batch_id JOIN templates t ON t.id = e.template_id WHERE e.id = ?",
                       (int(exam_id),)).fetchone()
    if not row:
        raise ExamError("Exam not found.")
    return row


def _check_workspaces(conn, batch_id, workspace_ids):
    ids = []
    for w in workspace_ids or []:
        try:
            w = int(w)
        except (TypeError, ValueError):
            raise ExamError("Pick the subjects from the list.")
        if w not in ids:
            ids.append(w)
    if not ids:
        raise ExamError("Pick at least one subject section.")
    if len(ids) > 12:
        raise ExamError("An exam can have at most 12 sections.")
    found = {r["id"] for r in conn.execute(
        f"SELECT id FROM workspaces WHERE batch_id = ? AND id IN ({','.join('?' * len(ids))})", [batch_id] + ids)}
    if found != set(ids):
        raise ExamError("Every section must be a subject workspace of the exam's batch.")
    return ids


def _duration(value):
    text = " ".join(str(value or "").split())
    if len(text) > 40:
        raise ExamError("The duration can be at most 40 characters, for example 3 hours.")
    return text


def _layout(conn, template_id, layout):
    """The exam's preset and sections that are on, checked against its pattern; '' when it uses the pattern as is."""
    row = conn.execute("SELECT spec FROM templates WHERE id = ?", (template_id,)).fetchone()
    try:
        clean = patterns.clean_layout(json.loads(row["spec"]), layout) if row else None
    except ValueError as exc:
        raise ExamError(str(exc))
    return json.dumps(clean) if clean else ""


def create_exam(conn, name, exam_date, batch_id, template_id, workspace_ids, today=None, duration="", layout=None):
    name = str(name or "").strip()[:120]
    if not name:
        raise ExamError("Give the exam a name.")
    day = _day(exam_date)
    if day < (today or control.today_ist()):
        raise ExamError("The exam date is in the past.")
    if not conn.execute("SELECT 1 FROM batches WHERE id = ?", (batch_id,)).fetchone():
        raise ExamError("Choose a batch.")
    if not conn.execute("SELECT 1 FROM templates WHERE id = ?", (template_id,)).fetchone():
        raise ExamError("Choose a paper format.")
    ids = _check_workspaces(conn, int(batch_id), workspace_ids)
    exam_id = conn.execute("INSERT INTO exams (name, exam_date, batch_id, template_id, duration, layout) VALUES (?, ?, ?, ?, ?, ?)",
                           (name, day.isoformat(), int(batch_id), int(template_id), _duration(duration),
                            _layout(conn, template_id, layout))).lastrowid
    for pos, w in enumerate(ids):
        conn.execute("INSERT INTO exam_sections (exam_id, workspace_id, pos) VALUES (?, ?, ?)", (exam_id, w, pos))
    for t in {r[0] for r in conn.execute(
            "SELECT w.teacher_id FROM exam_sections s JOIN workspaces w ON w.id = s.workspace_id WHERE s.exam_id = ?", (exam_id,))}:
        notify.add_in_app(conn, t, f"New exam: {name} on {day.isoformat()}",
                          "Make and finalize your subject's paper for it from Make a paper.", "#/")
    return exam_id


def update_exam(conn, exam_id, name=None, exam_date=None, workspace_ids=None, duration=None):
    """Rename, move the date, set the duration, or change the sections (order, add, remove pending ones)."""
    exam = exam_row(conn, exam_id)
    if duration is not None:
        conn.execute("UPDATE exams SET duration = ? WHERE id = ?", (_duration(duration), exam["id"]))
    if name is not None:
        name = str(name).strip()[:120]
        if not name:
            raise ExamError("Give the exam a name.")
        conn.execute("UPDATE exams SET name = ? WHERE id = ?", (name, exam["id"]))
    if exam_date is not None and str(exam_date) != exam["exam_date"]:
        day = _day(exam_date)
        conn.execute("UPDATE exams SET exam_date = ? WHERE id = ?", (day.isoformat(), exam["id"]))
        conn.execute("DELETE FROM reminder_log WHERE exam_id = ?", (exam["id"],))  # a new date gets its own reminders
    if workspace_ids is not None:
        ids = _check_workspaces(conn, exam["batch_id"], workspace_ids)
        current = {r["workspace_id"]: r for r in conn.execute("SELECT * FROM exam_sections WHERE exam_id = ?", (exam["id"],))}
        for w, sec in current.items():
            if w not in ids:
                if sec["paper_id"]:
                    raise ExamError("A submitted section cannot be removed. Return it to the teacher first.")
                conn.execute("DELETE FROM exam_sections WHERE id = ?", (sec["id"],))
        for pos, w in enumerate(ids):
            if w in current:
                conn.execute("UPDATE exam_sections SET pos = ? WHERE id = ?", (pos, current[w]["id"]))
            else:
                conn.execute("INSERT INTO exam_sections (exam_id, workspace_id, pos) VALUES (?, ?, ?)", (exam["id"], w, pos))


def delete_exam(conn, exam_id):
    exam_row(conn, exam_id)
    conn.execute("DELETE FROM exams WHERE id = ?", (int(exam_id),))  # papers stay; their link to the section goes


SECTION_SELECT = """SELECT s.*, w.teacher_id, w.subject_id, sub.name AS subject, u.name AS teacher, p.title AS paper_title
    FROM exam_sections s JOIN workspaces w ON w.id = s.workspace_id JOIN subjects sub ON sub.id = w.subject_id
    JOIN users u ON u.id = w.teacher_id LEFT JOIN papers p ON p.id = s.paper_id"""


def sections(conn, exam_id):
    return conn.execute(SECTION_SELECT + " WHERE s.exam_id = ? ORDER BY s.pos, s.id", (int(exam_id),)).fetchall()


def _section_json(conn, s):
    drafts = conn.execute("SELECT COUNT(*) FROM papers WHERE exam_section_id = ? AND status = 'draft'", (s["id"],)).fetchone()[0]
    return {"id": s["id"], "workspace_id": s["workspace_id"], "subject": s["subject"], "teacher": s["teacher"],
            "pos": s["pos"], "submitted": bool(s["paper_id"]), "paper_id": s["paper_id"], "paper_title": s["paper_title"],
            "submitted_at": s["submitted_at"], "drafts": drafts}


def _preset_name(spec, layout):
    presets = spec.get("presets") or []
    if layout and layout.get("preset") is not None and 0 <= layout["preset"] < len(presets):
        return presets[layout["preset"]]["name"]
    return None


def exam_json(conn, exam, today=None):
    today = today or control.today_ist()
    secs = [_section_json(conn, s) for s in sections(conn, exam["id"])]
    spec = json.loads(exam["template_spec"])
    layout = json.loads(exam["layout"]) if exam["layout"] else None
    secs_on = [s for s in patterns.resolve(spec, None, *((layout["preset"], layout["on"]) if layout else (None, None))) if s["on"]]
    preset = _preset_name(spec, layout)
    return {"id": exam["id"], "name": exam["name"], "exam_date": exam["exam_date"], "duration": exam["duration"],
            "batch_id": exam["batch_id"], "batch": exam["batch_name"], "template_id": exam["template_id"], "template": exam["template_name"],
            "layout": layout, "preset": preset,
            "marks_per_section": sum(s["count"] * patterns.per_unit(s) * s["marks"] for s in secs_on),
            "days_left": (date.fromisoformat(exam["exam_date"]) - today).days,
            "sections": secs, "submitted": sum(1 for s in secs if s["submitted"]), "total": len(secs),
            "complete": bool(secs) and all(s["submitted"] for s in secs)}


def list_exams(conn, today=None):
    rows = conn.execute("SELECT e.*, b.name AS batch_name, t.name AS template_name, t.spec AS template_spec FROM exams e "
                        "JOIN batches b ON b.id = e.batch_id JOIN templates t ON t.id = e.template_id "
                        "ORDER BY e.exam_date DESC, e.id DESC").fetchall()
    return [exam_json(conn, r, today) for r in rows]


def teacher_exams(conn, teacher_id, today=None, past_days=14):
    """A teacher's sections in exams from two weeks ago onwards (soonest first)."""
    today = today or control.today_ist()
    since = date.fromordinal(today.toordinal() - past_days).isoformat()
    out = []
    for s in conn.execute(SECTION_SELECT.replace("SELECT s.*", "SELECT s.*, e.name AS exam_name, e.exam_date, e.template_id, e.layout, "
                                                 "b.name AS batch, t.name AS template, t.spec AS template_spec")
                          .replace("FROM exam_sections s", "FROM exam_sections s JOIN exams e ON e.id = s.exam_id "
                                   "JOIN batches b ON b.id = e.batch_id JOIN templates t ON t.id = e.template_id")
                          + " WHERE w.teacher_id = ? AND e.exam_date >= ? ORDER BY e.exam_date, e.id", (teacher_id, since)):
        item = _section_json(conn, s)
        item.update(exam_id=s["exam_id"], exam=s["exam_name"], exam_date=s["exam_date"], batch=s["batch"],
                    template_id=s["template_id"], template=s["template"],
                    template_spec=json.loads(s["template_spec"]), layout=json.loads(s["layout"]) if s["layout"] else None,
                    preset=_preset_name(json.loads(s["template_spec"]), json.loads(s["layout"]) if s["layout"] else None),
                    days_left=(date.fromisoformat(s["exam_date"]) - today).days)
        out.append(item)
    return out


def section_for_paper(conn, ws_id, section_id):
    """The section a teacher is making a paper for: it must be this workspace's and still open. Returns the
    exam's paper format id and its layout (the paper must use them)."""
    row = conn.execute("SELECT s.*, e.template_id, e.layout FROM exam_sections s JOIN exams e ON e.id = s.exam_id "
                       "WHERE s.id = ? AND s.workspace_id = ?", (int(section_id), ws_id)).fetchone()
    if not row:
        raise ExamError("That exam section is not one of this workspace's.")
    if row["paper_id"]:
        raise ExamError("This exam section has already been submitted.")
    return row["template_id"], (json.loads(row["layout"]) if row["layout"] else None)


def check_submit(conn, paper):
    """Called before a paper is finalized: a section takes only one paper."""
    if not paper["exam_section_id"]:
        return
    row = conn.execute("SELECT paper_id FROM exam_sections WHERE id = ?", (paper["exam_section_id"],)).fetchone()
    if row and row["paper_id"] and row["paper_id"] != paper["id"]:
        raise ExamError("This exam section was already submitted with another paper. Finalize this one without the "
                        "exam, or ask the admin to return the section.")


def submit(conn, paper):
    """Called after a paper is finalized: it counts as submitted to the admin."""
    if not paper["exam_section_id"]:
        return
    sec = conn.execute(SECTION_SELECT + " WHERE s.id = ?", (paper["exam_section_id"],)).fetchone()
    if not sec:
        return
    conn.execute("UPDATE exam_sections SET paper_id = ?, submitted_at = strftime('%s','now') WHERE id = ?", (paper["id"], sec["id"]))
    exam = exam_row(conn, sec["exam_id"])
    left = conn.execute("SELECT COUNT(*) FROM exam_sections WHERE exam_id = ? AND paper_id IS NULL", (exam["id"],)).fetchone()[0]
    for (admin,) in conn.execute("SELECT id FROM users WHERE role = 'admin'").fetchall():
        notify.add_in_app(conn, admin, f"{sec['subject']} is in for {exam['name']}",
                          f"{sec['teacher']} submitted. " + ("All sections are in: the full paper is ready." if not left
                                                              else f"{left} section{'s' if left != 1 else ''} still pending."),
                          f"#/admin/exams/{exam['id']}")


def return_section(conn, exam_id, section_id, reason=""):
    """The admin asks for a new paper: the section is pending again (the old paper stays finalized)."""
    sec = conn.execute(SECTION_SELECT + " WHERE s.id = ? AND s.exam_id = ?", (int(section_id), int(exam_id))).fetchone()
    if not sec:
        raise ExamError("Section not found.")
    if not sec["paper_id"]:
        raise ExamError("This section has not been submitted.")
    conn.execute("UPDATE exam_sections SET paper_id = NULL, submitted_at = NULL WHERE id = ?", (sec["id"],))
    exam = exam_row(conn, exam_id)
    notify.add_in_app(conn, sec["teacher_id"], f"{exam['name']}: please make a new {sec['subject']} paper",
                      (str(reason).strip()[:500] or "The admin returned your section.") + " Make and finalize a new paper for it.",
                      f"#/ws/{sec['workspace_id']}/generate")


def reorder(conn, exam_id, section_ids):
    exam_row(conn, exam_id)
    current = [r["id"] for r in conn.execute("SELECT id FROM exam_sections WHERE exam_id = ?", (int(exam_id),))]
    try:
        ids = [int(i) for i in section_ids]
    except (TypeError, ValueError):
        raise ExamError("Send the sections in their new order.")
    if sorted(ids) != sorted(current):
        raise ExamError("Send every section of the exam once.")
    for pos, sid in enumerate(ids):
        conn.execute("UPDATE exam_sections SET pos = ? WHERE id = ?", (pos, sid))


def assembled(conn, exam_id, library_visible=True):
    """One paper from the submitted sections, in subject order. Shaped like engine.paper_detail so the paper and
    print screens can show it: each subject's sections keep their headings (prefixed with the subject), question
    numbers run on because the screens count across sections, paragraphs and matrix questions are kept whole.
    Each section carries its subject, and the screens open each subject with a heading."""
    exam = exam_row(conn, exam_id)
    secs = sections(conn, exam_id)
    pending = [s["subject"] for s in secs if not s["paper_id"]]
    if not secs or pending:
        raise ExamError("Waiting for: " + ", ".join(pending) + "." if pending else "This exam has no sections.")
    out_sections, subjects, total = [], [], 0
    for s in secs:
        p = engine.paper_detail(conn, s["paper_id"], library_visible=library_visible)
        if p["status"] != "final":
            raise ExamError(f"The {s['subject']} paper is not final.")
        start = len(out_sections)
        for sec in p["sections"]:
            out_sections.append(dict(sec, subject=s["subject"]))  # the screens print a heading per subject
        subjects.append({"subject": s["subject"], "teacher": s["teacher"], "paper_id": s["paper_id"], "section_id": s["id"],
                         "marks": p["total_marks"], "first_section": start,
                         "questions": sum(len(x["items"]) for x in p["sections"])})
        total += p["total_marks"]
    return {"id": None, "exam_id": exam["id"], "title": exam["name"], "status": "final", "exam_date": exam["exam_date"],
            "duration": exam["duration"],
            "subject": ", ".join(x["subject"] for x in subjects), "batch": exam["batch_name"], "topics": [],
            "sections": out_sections, "subjects": subjects, "total_marks": total, "notes": [],
            "library_hidden": not library_visible, "assembled": True}


# ----------------------------------------------------------------------------------------------
# Reminders
# ----------------------------------------------------------------------------------------------

def now_ist():
    return datetime.now(control.IST)


def _kind(days_left):
    if days_left < 0:
        return None
    if days_left <= 1:
        return "1d"
    if days_left <= 7:
        return "7d"
    return None


def run_reminders(conn, now=None, push_sender=None, smtp=None, base_url=""):
    """Send the reminders that are due now. Safe to call as often as you like. Returns what was sent:
    [{exam_id, user_id, kind, channels}]."""
    now = now or now_ist()
    if now.hour < REMINDER_HOUR:
        return []
    today = now.date()
    sent = []
    pending_rows = conn.execute(
        SECTION_SELECT.replace("SELECT s.*", "SELECT s.*, e.name AS exam_name, e.exam_date, b.name AS batch")
        .replace("FROM exam_sections s", "FROM exam_sections s JOIN exams e ON e.id = s.exam_id JOIN batches b ON b.id = e.batch_id")
        + " WHERE s.paper_id IS NULL AND e.exam_date >= ? ORDER BY e.exam_date, s.pos", (today.isoformat(),)).fetchall()
    by_exam = {}
    for r in pending_rows:
        by_exam.setdefault(r["exam_id"], []).append(r)
    admins = [r[0] for r in conn.execute("SELECT id FROM users WHERE role = 'admin'")]
    for exam_id, rows in by_exam.items():
        first = rows[0]
        days_left = (date.fromisoformat(first["exam_date"]) - today).days
        kind = _kind(days_left)
        if not kind:
            continue
        when = "tomorrow" if days_left == 1 else "today" if days_left == 0 else f"in {days_left} days"
        teachers = {}
        for r in rows:
            teachers.setdefault(r["teacher_id"], []).append(r)
        messages = []
        for teacher_id, mine in teachers.items():
            subjects = ", ".join(r["subject"] for r in mine)
            messages.append((teacher_id, kind,
                             f"Reminder: {first['exam_name']} is {when} ({first['exam_date']})",
                             f"Your {subjects} paper for {first['batch']} is not submitted yet. Make it and finalize it "
                             "for this exam in Paper Desk.", f"#/ws/{mine[0]['workspace_id']}/generate"))
        waiting = "; ".join(f"{r['subject']} ({r['teacher']})" for r in rows)
        for admin in admins:
            messages.append((admin, kind + "_summary", f"{first['exam_name']} is {when}: {len(rows)} section"
                             f"{'s' if len(rows) != 1 else ''} missing", f"Still waiting for: {waiting}.", f"#/admin/exams/{exam_id}"))
        for user_id, k, title, body, link in messages:
            # claim the reminder and add the in-app note in one transaction: a second run finds the row and skips
            with conn:
                cur = conn.execute("INSERT OR IGNORE INTO reminder_log (exam_id, user_id, kind, sent_on, channels) "
                                   "VALUES (?, ?, ?, ?, 'app')", (exam_id, user_id, k, today.isoformat()))
                if not cur.rowcount:
                    continue
                notify.add_in_app(conn, user_id, title, body, link)
            # web push, else e-mail, outside the transaction (they reach other machines)
            channels = ["app"]
            if notify.send_push(conn, user_id, {"title": title, "body": body, "link": link}, push_sender):
                channels.append("push")
            else:
                email = conn.execute("SELECT email FROM users WHERE id = ?", (user_id,)).fetchone()["email"]
                if email and notify.send_email(email, title, body + (f"\n\n{base_url}/{link}" if base_url else ""), smtp):
                    channels.append("email")
            with conn:
                conn.execute("UPDATE reminder_log SET channels = ? WHERE exam_id = ? AND user_id = ? AND kind = ?",
                             (",".join(channels), exam_id, user_id, k))
            sent.append({"exam_id": exam_id, "user_id": user_id, "kind": k, "channels": channels})
    return sent


def reminder_pass(now=None, base_url=""):
    """One round over every institute whose licence is active (the read-only week cannot make papers, so it gets
    no reminders). Each institute's file is opened on its own. Returns {slug: number sent}."""
    import tenancy  # late imports: only the server and the tool need these
    import db
    cc = control.connect()
    try:
        control.init(cc)
        slugs = [r["slug"] for r in cc.execute("SELECT slug FROM institutes")]
        active = [s for s in slugs if control.institute(cc, s)["licence"]["state"] == "active"]
    finally:
        cc.close()
    out = {}
    for slug in active:
        if not tenancy.exists(slug):
            continue
        conn = tenancy.connect(slug)
        try:
            db.migrate(conn)
            out[slug] = len(run_reminders(conn, now=now, base_url=base_url))
            conn.commit()
        except Exception:  # one institute's problem must not stop the others
            import traceback
            traceback.print_exc()
        finally:
            conn.close()
    return out
