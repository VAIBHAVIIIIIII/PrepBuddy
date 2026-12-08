"""Paper Desk engine: question bank rules, balanced paper generation, no-repeat cycles and
the replace-a-question rule.

Question states inside one workspace (one subject for one batch):

  fresh      can be picked by normal generation
  used       appeared in a finalized paper during the running cycle; cannot be picked
  set_aside  the teacher asked to replace it; normal generation skips it. It may still be picked
             as a replacement for another question. After ASIDE_PAPERS consecutive papers on its
             topic with no replacement requested, it becomes fresh again.

A "cycle" is tracked per (topic, question type). When a request needs more questions than are
fresh, all fresh ones are taken first and the cycle restarts: every question becomes fresh again
except the ones in the paper being finalized.
"""
import csv
import io
import json
import random
import re
import time

QTYPES = ("mcq_single", "mcq_multi", "numerical")
QTYPE_ALIASES = {
    "mcq_single": "mcq_single", "single": "mcq_single", "mcq": "mcq_single", "scq": "mcq_single",
    "mcq_multi": "mcq_multi", "multi": "mcq_multi", "multiple": "mcq_multi", "mcq_multiple": "mcq_multi",
    "numerical": "numerical", "integer": "numerical", "numeric": "numerical", "nat": "numerical",
}
DIFFICULTY_ALIASES = {"1": 1, "easy": 1, "e": 1, "2": 2, "medium": 2, "m": 2, "3": 3, "hard": 3, "h": 3}
ASIDE_PAPERS = 3


class EngineError(Exception):
    pass


# ----------------------------------------------------------------------------------------------
# Question validation and CRUD
# ----------------------------------------------------------------------------------------------

def text_key(text):
    return re.sub(r"\s+", " ", text.strip().lower())


def workspace_row(conn, ws_id):
    row = conn.execute(
        """SELECT w.*, s.name AS subject_name, b.name AS batch_name
           FROM workspaces w JOIN subjects s ON s.id = w.subject_id JOIN batches b ON b.id = w.batch_id
           WHERE w.id = ?""", (ws_id,)).fetchone()
    if not row:
        raise EngineError("Workspace not found.")
    return row


def clean_question(conn, ws, data):
    """Validate and normalise question fields coming from a form or a CSV row."""
    text = (data.get("text") or "").strip()
    if not text:
        raise EngineError("The question text is empty.")
    qtype = QTYPE_ALIASES.get(str(data.get("qtype", "")).strip().lower())
    if not qtype:
        raise EngineError("Question type must be mcq_single, mcq_multi or numerical.")
    difficulty = DIFFICULTY_ALIASES.get(str(data.get("difficulty", "")).strip().lower())
    if not difficulty:
        raise EngineError("Difficulty must be easy, medium or hard (or 1, 2, 3).")
    topic = data.get("topic_id")
    if topic is None and data.get("topic"):
        row = conn.execute("SELECT id FROM topics WHERE subject_id = ? AND name = ?",
                           (ws["subject_id"], str(data["topic"]).strip())).fetchone()
        topic = row["id"] if row else None
        if topic is None:
            raise EngineError(f"Topic '{data['topic']}' is not in {ws['subject_name']}. Ask the admin to add it.")
    if topic is None or not conn.execute("SELECT 1 FROM topics WHERE id = ? AND subject_id = ?",
                                         (topic, ws["subject_id"])).fetchone():
        raise EngineError(f"Choose a topic from {ws['subject_name']}.")
    out = {"topic_id": int(topic), "qtype": qtype, "difficulty": difficulty, "text": text,
           "solution": (data.get("solution") or "").strip(), "opt_a": "", "opt_b": "", "opt_c": "", "opt_d": ""}
    answer = str(data.get("answer") or "").strip()
    if qtype in ("mcq_single", "mcq_multi"):
        for letter in "abcd":
            value = (data.get("opt_" + letter) or "").strip()
            if not value:
                raise EngineError(f"Option {letter.upper()} is empty. MCQs need four options.")
            out["opt_" + letter] = value
        letters = sorted({c for c in re.findall(r"[A-Da-d]", answer.upper())})
        if not letters:
            raise EngineError("Give the correct option as A, B, C or D.")
        if qtype == "mcq_single" and len(letters) != 1:
            raise EngineError("A single-correct question needs exactly one correct option.")
        out["answer"] = ",".join(letters)
    else:
        try:
            float(answer)
        except ValueError:
            raise EngineError("A numerical question needs a number as its answer.")
        out["answer"] = answer
    return out


def add_question(conn, ws_id, data):
    ws = workspace_row(conn, ws_id)
    q = clean_question(conn, ws, data)
    try:
        cur = conn.execute(
            """INSERT INTO questions (workspace_id, topic_id, qtype, difficulty, text, text_key,
               opt_a, opt_b, opt_c, opt_d, answer, solution)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (ws_id, q["topic_id"], q["qtype"], q["difficulty"], q["text"], text_key(q["text"]),
             q["opt_a"], q["opt_b"], q["opt_c"], q["opt_d"], q["answer"], q["solution"]))
    except Exception as exc:
        if "UNIQUE" in str(exc):
            raise EngineError("This question is already in the bank.")
        raise
    return cur.lastrowid


def update_question(conn, ws_id, qid, data):
    ws = workspace_row(conn, ws_id)
    if not conn.execute("SELECT 1 FROM questions WHERE id = ? AND workspace_id = ?", (qid, ws_id)).fetchone():
        raise EngineError("Question not found.")
    q = clean_question(conn, ws, data)
    try:
        conn.execute(
            """UPDATE questions SET topic_id=?, qtype=?, difficulty=?, text=?, text_key=?, opt_a=?, opt_b=?,
               opt_c=?, opt_d=?, answer=?, solution=? WHERE id=?""",
            (q["topic_id"], q["qtype"], q["difficulty"], q["text"], text_key(q["text"]), q["opt_a"], q["opt_b"],
             q["opt_c"], q["opt_d"], q["answer"], q["solution"], qid))
    except Exception as exc:
        if "UNIQUE" in str(exc):
            raise EngineError("Another question in the bank has the same text.")
        raise


def delete_question(conn, ws_id, qid):
    if not conn.execute("SELECT 1 FROM questions WHERE id = ? AND workspace_id = ?", (qid, ws_id)).fetchone():
        raise EngineError("Question not found.")
    if conn.execute("SELECT 1 FROM paper_items WHERE question_id = ?", (qid,)).fetchone():
        raise EngineError("This question appears in a paper, so it cannot be deleted. Edit it instead.")
    conn.execute("DELETE FROM questions WHERE id = ?", (qid,))


def import_csv(conn, ws_id, csv_text):
    """Bulk import. Columns: topic, type, difficulty, question, option_a..option_d, answer, solution.
    Returns {added, skipped, errors:[{row, error}]}. Each row is independent."""
    ws = workspace_row(conn, ws_id)
    reader = csv.DictReader(io.StringIO(csv_text.lstrip("\ufeff")))
    if not reader.fieldnames:
        raise EngineError("The CSV file is empty.")
    fields = {f.strip().lower(): f for f in reader.fieldnames if f}
    for needed in ("topic", "type", "difficulty", "question", "answer"):
        if needed not in fields:
            raise EngineError(f"The CSV is missing the '{needed}' column.")
    get = lambda row, name: (row.get(fields.get(name, ""), "") or "").strip()
    added, errors = 0, []
    for number, row in enumerate(reader, start=2):
        if not any((v or "").strip() for v in row.values() if isinstance(v, str)):
            continue
        data = {"topic": get(row, "topic"), "qtype": get(row, "type"), "difficulty": get(row, "difficulty"),
                "text": get(row, "question"), "answer": get(row, "answer"), "solution": get(row, "solution"),
                "opt_a": get(row, "option_a"), "opt_b": get(row, "option_b"),
                "opt_c": get(row, "option_c"), "opt_d": get(row, "option_d")}
        try:
            add_question(conn, ws_id, data)
            added += 1
        except EngineError as exc:
            errors.append({"row": number, "error": str(exc)})
    return {"added": added, "errors": errors}


def bank_stats(conn, ws_id):
    rows = conn.execute(
        """SELECT t.id AS topic_id, t.name AS topic, q.qtype, q.status, COUNT(*) AS n
           FROM questions q JOIN topics t ON t.id = q.topic_id
           WHERE q.workspace_id = ? GROUP BY t.id, q.qtype, q.status ORDER BY t.name""", (ws_id,)).fetchall()
    topics = {}
    for r in rows:
        t = topics.setdefault(r["topic_id"], {"topic_id": r["topic_id"], "topic": r["topic"], "types": {}})
        ty = t["types"].setdefault(r["qtype"], {"fresh": 0, "used": 0, "set_aside": 0})
        ty[r["status"]] = r["n"]
    return list(topics.values())


# ----------------------------------------------------------------------------------------------
# Selection helpers
# ----------------------------------------------------------------------------------------------

def largest_remainder(total, weights):
    """Split an integer total across keys in proportion to weights."""
    total_weight = sum(weights.values())
    if total <= 0 or total_weight <= 0:
        return {k: 0 for k in weights}
    raw = {k: total * w / total_weight for k, w in weights.items()}
    base = {k: int(v) for k, v in raw.items()}
    leftover = total - sum(base.values())
    for k in sorted(weights, key=lambda key: raw[key] - base[key], reverse=True)[:leftover]:
        base[k] += 1
    return base


def pick_with_mix(pool, k, weights, rng):
    """Choose k (id, difficulty) pairs from pool, steering towards the difficulty weights.
    When a level runs short, the nearest difficulty fills the gap."""
    k = min(k, len(pool))
    if k <= 0:
        return []
    by_level = {1: [], 2: [], 3: []}
    for qid, level in pool:
        by_level[level].append((qid, level))
    for level in by_level:
        rng.shuffle(by_level[level])
    target = largest_remainder(k, {lvl: max(weights.get(lvl, 0), 0) for lvl in (1, 2, 3)})
    chosen, unmet = [], []
    for level in (1, 2, 3):
        take = min(target[level], len(by_level[level]))
        chosen += by_level[level][:take]
        by_level[level] = by_level[level][take:]
        unmet += [level] * (target[level] - take)
    for level in unmet:
        options = [e for e in (1, 2, 3) if by_level[e]]
        options.sort(key=lambda e: (abs(e - level), rng.random()))
        chosen.append(by_level[options[0]].pop())
    return chosen


def allocate(n, topic_ids, capacity, rng):
    """Spread n questions evenly over topics (random topics get the remainder), never exceeding
    what each topic can supply; the excess moves to topics that still have room."""
    alloc = {t: 0 for t in topic_ids}
    order = list(topic_ids)
    rng.shuffle(order)
    left = min(n, sum(capacity.values()))
    while left > 0:
        moved = False
        for t in order:
            if left and alloc[t] < capacity[t]:
                alloc[t] += 1
                left -= 1
                moved = True
        if not moved:
            break
    return alloc


def _load_spec(conn, template_id):
    row = conn.execute("SELECT * FROM templates WHERE id = ?", (template_id,)).fetchone()
    if not row:
        raise EngineError("Choose a paper format.")
    return row, json.loads(row["spec"])


# ----------------------------------------------------------------------------------------------
# Generate
# ----------------------------------------------------------------------------------------------

def generate_paper(conn, ws_id, template_id, topic_ids, counts, title, seed=None):
    ws = workspace_row(conn, ws_id)
    tpl, spec = _load_spec(conn, template_id)
    topic_ids = [int(t) for t in topic_ids]
    if not topic_ids:
        raise EngineError("Select at least one topic.")
    valid = {r["id"] for r in conn.execute("SELECT id FROM topics WHERE subject_id = ?", (ws["subject_id"],))}
    if any(t not in valid for t in topic_ids):
        raise EngineError(f"Only {ws['subject_name']} topics can be used in this workspace.")
    seed = int(seed) if seed not in (None, "") else random.SystemRandom().randrange(1, 2 ** 31)
    rng = random.Random(seed)
    mix = {int(k): float(v) for k, v in spec.get("difficulty_mix", {}).items()} or {1: .3, 2: .5, 3: .2}

    chosen, placed, notes = set(), [], []
    for si, sec in enumerate(spec["sections"]):
        n = counts.get(str(si), counts.get(si, sec["count"]))
        n = int(n) if str(n).strip() != "" else sec["count"]
        if n < 0:
            raise EngineError("Question counts cannot be negative.")
        if n == 0:
            continue
        pools = {}
        for t in topic_ids:
            rows = conn.execute(
                "SELECT id, difficulty, status FROM questions WHERE workspace_id=? AND topic_id=? AND qtype=? "
                "AND status IN ('fresh','used')", (ws_id, t, sec["qtype"])).fetchall()
            fresh = [(r["id"], r["difficulty"]) for r in rows if r["status"] == "fresh" and r["id"] not in chosen]
            used = [(r["id"], r["difficulty"]) for r in rows if r["status"] == "used" and r["id"] not in chosen]
            pools[t] = (fresh, used)
        capacity = {t: len(f) + len(u) for t, (f, u) in pools.items()}
        alloc = allocate(n, topic_ids, capacity, rng)
        got = sum(alloc.values())
        if got < n:
            notes.append(f"{sec['name']}: only {got} of {n} questions were available for the selected topics.")
        want = largest_remainder(got, mix)
        section_items = []
        order = list(topic_ids)
        rng.shuffle(order)
        for t in order:
            k = alloc[t]
            if not k:
                continue
            fresh, used = pools[t]
            weights = lambda: {lvl: max(want[lvl], 0) + 0.001 * mix.get(lvl, 0) for lvl in (1, 2, 3)}
            part_cur = pick_with_mix(fresh, k, weights(), rng)
            for qid, lvl in part_cur:
                want[lvl] -= 1
                section_items.append((qid, t, "cur"))
                chosen.add(qid)
            missing = k - len(part_cur)
            if missing:
                for qid, lvl in pick_with_mix(used, missing, weights(), rng):
                    want[lvl] -= 1
                    section_items.append((qid, t, "next"))
                    chosen.add(qid)
        rng.shuffle(section_items)
        for pos, (qid, t, part) in enumerate(section_items):
            placed.append((si, pos, qid, t, part))
    if not placed:
        raise EngineError("No questions could be selected. Add questions to the bank or choose other topics.")

    cur = conn.execute(
        "INSERT INTO papers (workspace_id, title, template_id, spec, topic_ids, seed, notes) VALUES (?,?,?,?,?,?,?)",
        (ws_id, title.strip() or "Untitled paper", tpl["id"], json.dumps(spec), json.dumps(topic_ids), seed,
         json.dumps(notes)))
    paper_id = cur.lastrowid
    conn.executemany(
        "INSERT INTO paper_items (paper_id, section_idx, pos, question_id, topic_id, part) VALUES (?,?,?,?,?,?)",
        [(paper_id, si, pos, qid, t, part) for si, pos, qid, t, part in placed])
    return paper_id


# ----------------------------------------------------------------------------------------------
# Replace one question in a draft
# ----------------------------------------------------------------------------------------------

def replace_item(conn, paper_id, item_id):
    paper = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
    if not paper or paper["status"] != "draft":
        raise EngineError("Only a draft paper can be changed.")
    item = conn.execute("SELECT * FROM paper_items WHERE id = ? AND paper_id = ?", (item_id, paper_id)).fetchone()
    if not item:
        raise EngineError("That question is not in this paper.")
    old = conn.execute("SELECT * FROM questions WHERE id = ?", (item["question_id"],)).fetchone()
    in_paper = [r["question_id"] for r in conn.execute("SELECT question_id FROM paper_items WHERE paper_id = ?", (paper_id,))]
    rejected = [r["old_qid"] for r in conn.execute("SELECT old_qid FROM paper_replacements WHERE paper_id = ?", (paper_id,))]
    banned = set(in_paper) | set(rejected) | {old["id"]}
    topics = [old["topic_id"]] + [t for t in json.loads(paper["topic_ids"]) if t != old["topic_id"]]
    n_done = conn.execute("SELECT COUNT(*) FROM paper_replacements WHERE paper_id = ?", (paper_id,)).fetchone()[0]
    rng = random.Random(paper["seed"] * 1_000_003 + item_id * 101 + n_done)

    new_row, topic_changed = None, False
    for step, topic in enumerate(topics):
        rows = conn.execute(
            "SELECT id, difficulty, status FROM questions WHERE workspace_id=? AND topic_id=? AND qtype=? "
            "AND status IN ('fresh','set_aside')", (paper["workspace_id"], topic, old["qtype"])).fetchall()
        rows = [r for r in rows if r["id"] not in banned]
        for tier in ("fresh", "set_aside"):  # fresh questions first, earlier-replaced ones second
            pool = [(r["id"], r["difficulty"]) for r in rows if r["status"] == tier]
            if pool:
                weights = {lvl: (1.0 if lvl == old["difficulty"] else 0.0) for lvl in (1, 2, 3)}
                new_row = pick_with_mix(pool, 1, weights, rng)[0]
                topic_changed = step > 0
                break
        if new_row:
            new_topic = topic
            break
    if not new_row:
        raise EngineError("No replacement is available: every other question of this type is used up or already in the paper.")

    conn.execute("UPDATE questions SET status='set_aside', aside_count=0 WHERE id = ?", (old["id"],))
    conn.execute("UPDATE paper_items SET question_id=?, topic_id=?, part='cur' WHERE id=?", (new_row[0], new_topic, item_id))
    conn.execute("INSERT INTO paper_replacements (paper_id, topic_id, old_qid, new_qid) VALUES (?,?,?,?)",
                 (paper_id, old["topic_id"], old["id"], new_row[0]))
    return {"new_question_id": new_row[0], "topic_changed": topic_changed}


# ----------------------------------------------------------------------------------------------
# Finalize / discard
# ----------------------------------------------------------------------------------------------

def finalize_paper(conn, paper_id):
    paper = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
    if not paper or paper["status"] != "draft":
        raise EngineError("Only a draft paper can be finalized.")
    ws_id = paper["workspace_id"]
    items = conn.execute(
        "SELECT i.*, q.qtype FROM paper_items i JOIN questions q ON q.id = i.question_id WHERE i.paper_id = ?",
        (paper_id,)).fetchall()
    groups = {}
    for it in items:
        groups.setdefault((it["topic_id"], it["qtype"]), []).append(it)
    in_paper = set()
    for (topic, qtype), members in groups.items():
        if any(m["part"] == "next" for m in members):
            # the cycle for this topic and type ran out: everything becomes fresh again,
            # except the questions of this very paper
            conn.execute("UPDATE questions SET status='fresh' WHERE workspace_id=? AND topic_id=? AND qtype=? "
                         "AND status='used'", (ws_id, topic, qtype))
        for m in members:
            conn.execute("UPDATE questions SET status='used', aside_count=0, times_used=times_used+1 WHERE id=?",
                         (m["question_id"],))
            in_paper.add(m["question_id"])

    # return rule for set-aside questions
    paper_topics = set(json.loads(paper["topic_ids"]))
    replaced_topics = {r["topic_id"] for r in conn.execute(
        "SELECT topic_id FROM paper_replacements WHERE paper_id = ?", (paper_id,))}
    for q in conn.execute("SELECT id, topic_id, aside_count FROM questions WHERE workspace_id=? AND status='set_aside'",
                          (ws_id,)).fetchall():
        if q["id"] in in_paper or q["topic_id"] not in paper_topics:
            continue
        count = 0 if q["topic_id"] in replaced_topics else q["aside_count"] + 1
        if count >= ASIDE_PAPERS:
            conn.execute("UPDATE questions SET status='fresh', aside_count=0 WHERE id=?", (q["id"],))
        else:
            conn.execute("UPDATE questions SET aside_count=? WHERE id=?", (count, q["id"]))
    conn.execute("UPDATE papers SET status='final', finalized_at=? WHERE id=?", (time.time(), paper_id))


def discard_paper(conn, paper_id):
    paper = conn.execute("SELECT status FROM papers WHERE id = ?", (paper_id,)).fetchone()
    if not paper:
        raise EngineError("Paper not found.")
    if paper["status"] != "draft":
        raise EngineError("A finalized paper is kept in the history and cannot be deleted.")
    conn.execute("DELETE FROM papers WHERE id = ?", (paper_id,))


# ----------------------------------------------------------------------------------------------
# Read a paper with its questions
# ----------------------------------------------------------------------------------------------

def paper_detail(conn, paper_id):
    paper = conn.execute(
        """SELECT p.*, w.teacher_id, s.name AS subject_name, b.name AS batch_name
           FROM papers p JOIN workspaces w ON w.id = p.workspace_id
           JOIN subjects s ON s.id = w.subject_id JOIN batches b ON b.id = w.batch_id WHERE p.id = ?""",
        (paper_id,)).fetchone()
    if not paper:
        raise EngineError("Paper not found.")
    spec = json.loads(paper["spec"])
    rows = conn.execute(
        """SELECT i.id AS item_id, i.section_idx, i.pos, i.part, q.*, t.name AS topic
           FROM paper_items i JOIN questions q ON q.id = i.question_id JOIN topics t ON t.id = q.topic_id
           WHERE i.paper_id = ? ORDER BY i.section_idx, i.pos""", (paper_id,)).fetchall()
    sections = [dict(sec, items=[]) for sec in spec["sections"]]
    for r in rows:
        sections[r["section_idx"]]["items"].append({
            "item_id": r["item_id"], "question_id": r["id"], "topic": r["topic"], "qtype": r["qtype"],
            "difficulty": r["difficulty"], "text": r["text"], "options": [r["opt_a"], r["opt_b"], r["opt_c"], r["opt_d"]],
            "answer": r["answer"], "solution": r["solution"], "part": r["part"]})
    total = sum(sec["marks"] * len(sec["items"]) for sec in sections)
    n_replaced = conn.execute("SELECT COUNT(*) FROM paper_replacements WHERE paper_id = ?", (paper_id,)).fetchone()[0]
    topics = [r["name"] for r in conn.execute(
        "SELECT name FROM topics WHERE id IN (%s) ORDER BY name" % ",".join("?" * len(json.loads(paper["topic_ids"]))),
        json.loads(paper["topic_ids"]))]
    return {"id": paper["id"], "workspace_id": paper["workspace_id"], "teacher_id": paper["teacher_id"],
            "title": paper["title"], "status": paper["status"], "seed": paper["seed"],
            "subject": paper["subject_name"], "batch": paper["batch_name"], "topics": topics,
            "sections": sections, "total_marks": total, "notes": json.loads(paper["notes"]),
            "replacements": n_replaced, "created_at": paper["created_at"], "finalized_at": paper["finalized_at"]}
