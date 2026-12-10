import io
import json
import os
import sys
import tempfile
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "tools"))
os.environ["PAPER_DESK_FIGURES"] = tempfile.mkdtemp()
os.environ["PAPER_DESK_UPLOADS"] = tempfile.mkdtemp()
import backup_export  # noqa: E402
import engine  # noqa: E402
import figures  # noqa: E402
import imports  # noqa: E402
from test_engine import make_world  # noqa: E402
from PIL import Image  # noqa: E402


def png(size=(2400, 1600), color=(255, 0, 0, 0)):
    buf = io.BytesIO()
    Image.new("RGBA", size, color).save(buf, "PNG")  # fully transparent
    return buf.getvalue()


def question(topic, text, figure_id=None):
    return {"topic_id": topic, "qtype": "mcq_single", "difficulty": "easy", "text": text, "opt_a": "a", "opt_b": "b",
            "opt_c": "c", "opt_d": "d", "answer": "A", "figure_id": figure_id}


class FigureTests(unittest.TestCase):
    def test_compressed_to_jpeg_on_white(self):
        conn, ws, topics, _ = make_world(n_per_topic=1)
        fid = figures.store_figure(conn, ws, png())
        path, mime, owner = figures.figure_file(conn, fid)
        self.assertEqual((mime, owner), ("image/jpeg", ws))
        img = Image.open(path)
        self.assertEqual(img.format, "JPEG")
        self.assertLessEqual(max(img.size), figures.MAX_SIDE)
        r, g, b = img.getpixel((10, 10))
        self.assertGreater(min(r, g, b), 240)  # the transparent PNG became white, not black
        self.assertLess(os.path.getsize(path), 60_000)

    def test_rejects_non_images_and_big_files(self):
        conn, ws, topics, _ = make_world(n_per_topic=1)
        with self.assertRaises(engine.EngineError):
            figures.store_figure(conn, ws, b"hello world")
        with self.assertRaises(engine.EngineError):
            figures.store_figure(conn, ws, b"\x89PNG" + b"0" * (figures.MAX_UPLOAD + 1))
        with self.assertRaises(engine.EngineError):
            figures.store_figure(conn, ws, b"\x89PNG not really a picture")

    def test_attach_change_remove_and_ownership(self):
        conn, ws, topics, _ = make_world(n_per_topic=1)
        other_batch = conn.execute("INSERT INTO batches (name) VALUES ('Z')").lastrowid
        row = conn.execute("SELECT teacher_id, subject_id FROM workspaces WHERE id = ?", (ws,)).fetchone()
        ws2 = conn.execute("INSERT INTO workspaces (teacher_id, subject_id, batch_id) VALUES (?,?,?)",
                           (row[0], row[1], other_batch)).lastrowid
        fid = figures.store_figure(conn, ws, png((300, 200)))
        qid = engine.add_question(conn, ws, question(topics[0], "Figure question one", fid))
        self.assertEqual(conn.execute("SELECT figure_id FROM questions WHERE id = ?", (qid,)).fetchone()[0], fid)
        with self.assertRaises(engine.EngineError):  # another workspace cannot use this picture
            engine.add_question(conn, ws2, question(topics[0], "Figure question two", fid))
        engine.update_question(conn, ws, qid, dict(question(topics[0], "Figure question one"), figure_id=None))
        self.assertIsNone(conn.execute("SELECT figure_id FROM questions WHERE id = ?", (qid,)).fetchone()[0])

    def test_paper_carries_the_figure(self):
        conn, ws, topics, tpl = make_world(n_per_topic=3)
        fid = figures.store_figure(conn, ws, png((300, 200)))
        conn.execute("UPDATE questions SET figure_id = ? WHERE topic_id = ? AND qtype = 'mcq_single'", (fid, topics[0]))
        p = engine.generate_paper(conn, ws, tpl, [topics[0]], {"0": 3, "1": 0}, "Fig paper", seed=3)
        items = engine.paper_detail(conn, p)["sections"][0]["items"]
        self.assertTrue(items and all(i["figure_id"] == fid for i in items))

    def test_staged_question_keeps_its_figure_through_review(self):
        conn, ws, topics, _ = make_world(n_per_topic=1)
        real = imports.ai.extract_questions
        imports.ai.extract_questions = lambda subject, topics_, mime, data: [{
            "text": "Circuit question shown in the figure", "qtype": "mcq_single", "options": ["1", "2", "3", "4"], "answer": "B",
            "solution": "", "topic": "Kinematics", "difficulty": "hard", "has_figure": True, "figure_note": "circuit"}]
        try:
            b = imports.new_batch(conn, ws, "photos", "p")
            imports.add_image(conn, b, b"\x89PNG\r\n\x1a\n" + b"\0" * 32)
            imports.extract_chunk(conn, b, 0)
        finally:
            imports.ai.extract_questions = real
        item = imports.batch_detail(conn, b)["items"][0]
        self.assertTrue(item["has_figure"])
        fid = figures.store_figure(conn, ws, png((300, 200)))
        imports.set_figure(conn, b, item["id"], fid)
        item = imports.batch_detail(conn, b)["items"][0]  # reopening the review keeps it
        self.assertEqual(item["figure_id"], fid)
        item["difficulty_ai"] = True
        self.assertTrue(imports.save_items(conn, b, [item])[0]["ok"])
        self.assertEqual(conn.execute("SELECT figure_id FROM questions WHERE text LIKE 'Circuit%'").fetchone()[0], fid)

    def test_orphans_are_purged_but_used_figures_stay(self):
        conn, ws, topics, _ = make_world(n_per_topic=1)
        used = figures.store_figure(conn, ws, png((300, 200)))
        spare = figures.store_figure(conn, ws, png((300, 200)))
        engine.add_question(conn, ws, question(topics[0], "Keeps its figure", used))
        conn.execute("UPDATE figures SET created_at = ?", (time.time() - 5 * 86400,))
        self.assertEqual(figures.purge_orphans(conn), 1)
        self.assertIsNotNone(figures.figure_file(conn, used))
        self.assertIsNone(figures.figure_file(conn, spare))

    def test_backup_round_trip_keeps_figures(self):
        conn, ws, topics, _ = make_world(n_per_topic=1)
        fid = figures.store_figure(conn, ws, png((600, 400)))
        engine.add_question(conn, ws, question(topics[0], "Backed up with a figure", fid))
        out = tempfile.mkdtemp()
        files = backup_export.export_all(conn, out)
        self.assertTrue(os.listdir(os.path.join(out, "figures")))
        data = json.load(open(os.path.join(out, "questions.json"), encoding="utf-8"))
        self.assertTrue(any(q["figure"] for w in data for q in w["questions"]))
        batch2 = conn.execute("INSERT INTO batches (name) VALUES ('R')").lastrowid
        row = conn.execute("SELECT teacher_id, subject_id FROM workspaces WHERE id = ?", (ws,)).fetchone()
        ws2 = conn.execute("INSERT INTO workspaces (teacher_id, subject_id, batch_id) VALUES (?,?,?)", (row[0], row[1], batch2)).lastrowid
        csv_path = [f for f in files if f.endswith(".csv")][0]
        res = engine.import_csv(conn, ws2, open(csv_path, encoding="utf-8").read(), figures_dir=os.path.join(out, "figures"))
        self.assertEqual(res["errors"], [])
        restored = conn.execute("SELECT figure_id FROM questions WHERE workspace_id = ? AND text = 'Backed up with a figure'", (ws2,)).fetchone()
        self.assertIsNotNone(restored[0])
        self.assertNotEqual(restored[0], fid)  # its own copy, in its own workspace


if __name__ == "__main__":
    unittest.main(verbosity=2)
