"""Phase 7: the teacher's screens stay quick with 100,000 questions in an institute.

The real code paths (the bank page with filters, the counts for Make a paper, drawing a paper, finalizing it) run
through a connection that records every statement. Each statement that reads the questions table must use an
index: a plan step "SCAN questions" without an index would read all 100,000 rows."""
import os
import random
import re
import sys
import tempfile
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, HERE)
import db  # noqa: E402
import engine  # noqa: E402
import server  # noqa: E402

N = 100_000
WORKSPACES = 5


class Recorder:
    """A connection that remembers each statement it runs."""
    def __init__(self, conn):
        self._conn, self.seen = conn, []

    def execute(self, sql, args=()):
        self.seen.append((sql, tuple(args)))
        return self._conn.execute(sql, args)

    def __getattr__(self, name):
        return getattr(self._conn, name)


class Ctx:
    def __init__(self, conn, user, query):
        self.conn, self.user, self.query, self.body, self.institute = conn, user, query, {}, None


def build():
    conn = db.connect(os.path.join(tempfile.mkdtemp(), "big.db"))
    db.init_db(conn, admin_password="admin-pass-1")
    batch = conn.execute("INSERT INTO batches (name) VALUES ('Batch')").lastrowid
    world = []
    rng = random.Random(7)
    for i in range(WORKSPACES):
        teacher = db.create_user(conn, f"t{i}", f"Teacher {i}", "pw-123456", "teacher")
        sid = conn.execute("INSERT INTO subjects (name) VALUES (?)", (f"Subject {i}",)).lastrowid
        topics = [conn.execute("INSERT INTO topics (subject_id, name) VALUES (?, ?)", (sid, f"Topic {i}.{k}")).lastrowid for k in range(30)]
        ws = conn.execute("INSERT INTO workspaces (teacher_id, subject_id, batch_id) VALUES (?, ?, ?)", (teacher, sid, batch)).lastrowid
        world.append({"teacher": teacher, "ws": ws, "topics": topics})
    rows = []
    for n in range(N):
        w = world[n % WORKSPACES]
        qtype = rng.choice(["mcq_single", "mcq_single", "numerical", "mcq_multi"])
        rows.append((w["ws"], rng.choice(w["topics"]), qtype, rng.randint(1, 3), f"Question number {n}", f"question number {n}",
                     "a", "b", "c", "d", "A" if qtype != "numerical" else "5", rng.choice(["fresh", "fresh", "fresh", "used", "set_aside"])))
    conn.executemany("INSERT INTO questions (workspace_id, topic_id, qtype, difficulty, text, text_key, opt_a, opt_b, opt_c, opt_d, "
                     "answer, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", rows)
    conn.commit()
    conn.execute("ANALYZE")
    return conn, world


class ScaleTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.conn, cls.world = build()

    def full_scans(self, rec):
        bad = []
        for sql, args in rec.seen:
            if "questions" not in sql or not sql.lstrip().upper().startswith(("SELECT", "UPDATE", "DELETE")):
                continue
            for row in self.conn.execute("EXPLAIN QUERY PLAN " + sql, args):
                step = row[3]
                if re.match(r"SCAN (questions|q|m)\b", step) and "INDEX" not in step:
                    bad.append((step, sql[:120]))
        return bad

    def test_bank_pages_and_filters(self):
        w = self.world[0]
        rec = Recorder(self.conn)
        user = {"id": w["teacher"], "role": "teacher"}
        started = time.perf_counter()
        for query in ({}, {"topic": [str(w["topics"][3])]}, {"status": ["set_aside"]}, {"qtype": ["numerical"], "difficulty": ["2"]},
                      {"q": ["number 1234"]}, {"offset": ["2000"]}, {"source": ["pyq"]}):
            res = server.ws_questions(Ctx(rec, user, query), w["ws"])
            self.assertLessEqual(len(res["questions"]), 50)
        took = time.perf_counter() - started
        self.assertEqual(self.full_scans(rec), [])
        self.assertLess(took, 3.0, "seven bank pages at 100k questions")

    def test_counts_draw_and_finalize(self):
        w = self.world[1]
        rec = Recorder(self.conn)
        started = time.perf_counter()
        topics = engine.bank_stats(rec, w["ws"])
        self.assertEqual(len(topics), 30)
        tpl = self.conn.execute("SELECT id FROM templates WHERE name = 'JEE Main style'").fetchone()[0]
        pid = engine.generate_paper(rec, w["ws"], tpl, w["topics"], {}, "Big paper", seed=3)
        engine.finalize_paper(rec, pid)
        took = time.perf_counter() - started
        self.assertEqual(self.full_scans(rec), [])
        self.assertLess(took, 5.0, "counts, a draw and finalizing at 100k questions")


if __name__ == "__main__":
    unittest.main()
