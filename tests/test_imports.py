import importlib.util
import io
import os
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, HERE)
os.environ["PAPER_DESK_UPLOADS"] = tempfile.mkdtemp()
import ai  # noqa: E402
import engine  # noqa: E402
import imports  # noqa: E402
from test_engine import make_world  # noqa: E402

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


def blank_pdf(pages):
    from pypdf import PdfWriter
    w = PdfWriter()
    for _ in range(pages):
        w.add_page_blank = None
        w.add_blank_page(width=300, height=300)
    buf = io.BytesIO()
    w.write(buf)
    return buf.getvalue()


def fake_rows(topic="Kinematics", n=2, start=0):
    rows = []
    for i in range(n):
        rows.append({"text": f"Extracted question {start + i} with $x^2$", "qtype": "mcq_single",
                     "options": ["1", "2", "3", "4"], "answer": "B" if i % 2 == 0 else "",
                     "solution": "", "topic": topic, "difficulty": "hard", "has_figure": i == 1, "figure_note": "circuit" if i == 1 else ""})
    return rows


HAS_PYPDF = importlib.util.find_spec("pypdf") is not None


class ImportTests(unittest.TestCase):
    def setUp(self):
        self.conn, self.ws, self.topics, _ = make_world(n_per_topic=2)
        self.calls = []
        self.real = ai.extract_questions

        def stub(subject, topics, mime, data):
            self.calls.append((subject, list(topics), mime, len(data)))
            return fake_rows(n=2, start=10 * len(self.calls))
        ai.extract_questions = stub

    def tearDown(self):
        ai.extract_questions = self.real

    @unittest.skipUnless(HAS_PYPDF, "pypdf is not installed (python3 -I hides user-installed packages)")
    def test_pdf_is_split_read_and_reviewed(self):
        b = imports.new_batch(self.conn, self.ws, "pdf", "pyq.pdf", "pyq", "JEE Main 2023")
        info = imports.add_pdf(self.conn, b, blank_pdf(7))
        self.assertEqual((info["pages"], info["chunks"]), (7, 3))
        for i in range(3):
            self.assertEqual(imports.extract_chunk(self.conn, b, i)["found"], 2)
        self.assertEqual(len(self.calls), 3)
        self.assertEqual(self.calls[0][2], "application/pdf")
        self.assertIn("Kinematics", self.calls[0][1])
        again = imports.extract_chunk(self.conn, b, 1)  # a retry must not read or stage twice
        self.assertTrue(again["repeat"])
        self.assertEqual(len(self.calls), 3)
        d = imports.batch_detail(self.conn, b)
        self.assertEqual(len(d["items"]), 6)
        self.assertEqual([x["label"] for x in d["items"][::2]], ["pages 1 to 3", "pages 4 to 6", "page 7"])
        self.assertTrue(d["items"][0]["difficulty_ai"])
        self.assertTrue(d["items"][1]["has_figure"])
        self.assertIsNotNone(d["items"][0]["topic_id"])

    @unittest.skipUnless(HAS_PYPDF, "pypdf is not installed (python3 -I hides user-installed packages)")
    def test_save_only_reviewed_valid_questions(self):
        b = imports.new_batch(self.conn, self.ws, "pdf", "pyq.pdf", "pyq", "JEE Main 2023")
        imports.add_pdf(self.conn, b, blank_pdf(2))
        imports.extract_chunk(self.conn, b, 0)
        items = imports.batch_detail(self.conn, b)["items"]
        first, second = items  # the second has no answer in its source
        res = imports.save_items(self.conn, b, items)
        self.assertEqual([r["ok"] for r in res], [True, False])
        self.assertIn("correct option", res[1]["error"])
        row = self.conn.execute("SELECT * FROM questions WHERE text = ?", (first["text"],)).fetchone()
        self.assertEqual((row["source"], row["source_ref"], row["difficulty"], row["difficulty_auto"], row["answer"]),
                         ("pyq", "JEE Main 2023", 3, 1, "B"))
        # fix the answer, save again: it works and the saved one is not saved twice
        second["answer"] = "C"
        res = imports.save_items(self.conn, b, [first, second])
        self.assertEqual([r["ok"] for r in res], [False, True])
        d = imports.batch_detail(self.conn, b)
        self.assertEqual((len(d["items"]), d["saved"]), (0, 2))

    def test_duplicates_are_flagged_not_saved_twice(self):
        engine.add_question(self.conn, self.ws, {"topic_id": self.topics[0], "qtype": "mcq_single", "difficulty": "easy",
                                                 "text": "Extracted question 10 with $x^2$", "opt_a": "a", "opt_b": "b",
                                                 "opt_c": "c", "opt_d": "d", "answer": "A"})
        b = imports.new_batch(self.conn, self.ws, "photos", "photo")
        imports.add_image(self.conn, b, PNG)
        imports.extract_chunk(self.conn, b, 0)
        items = imports.batch_detail(self.conn, b)["items"]
        self.assertTrue(items[0]["duplicate"])
        self.assertFalse(items[1]["duplicate"])
        items[0]["answer"] = "A"
        self.assertEqual(imports.save_items(self.conn, b, items[:1])[0]["error"], "This question is already in the bank.")

    def test_photos_skip_discard_and_purge(self):
        b = imports.new_batch(self.conn, self.ws, "photos", "photos")
        with self.assertRaises(engine.EngineError):
            imports.add_image(self.conn, b, b"not an image")
        imports.add_image(self.conn, b, PNG)
        imports.add_image(self.conn, b, PNG)
        self.assertEqual(imports.get_batch(self.conn, b)["chunks"], 2)
        self.assertEqual(imports.open_batches(self.conn, self.ws)[0]["unread"], 2)
        imports.extract_chunk(self.conn, b, 0)
        imports.extract_chunk(self.conn, b, 1)
        ids = [i["id"] for i in imports.batch_detail(self.conn, b)["items"]]
        imports.skip_items(self.conn, b, ids[:2])
        self.assertEqual(len(imports.batch_detail(self.conn, b)["items"]), len(ids) - 2)
        path, mime = imports.chunk_path(b, 0)
        self.assertEqual(mime, "image/png")
        imports.discard_batch(self.conn, b)
        self.assertFalse(os.path.exists(path))
        with self.assertRaises(engine.EngineError):
            imports.get_batch(self.conn, b)

    def test_bad_pdf_and_wrong_kind(self):
        b = imports.new_batch(self.conn, self.ws, "pdf", "x.pdf")
        with self.assertRaises(engine.EngineError):
            imports.add_pdf(self.conn, b, b"hello")
        with self.assertRaises(engine.EngineError):
            imports.add_image(self.conn, b, PNG)

    def test_csv_import_carries_source(self):
        csv_text = ("topic,type,difficulty,question,option_a,option_b,option_c,option_d,answer,solution\n"
                    "Kinematics,single,easy,Source test question?,1,2,3,4,A,\n")
        engine.import_csv(self.conn, self.ws, csv_text, source="pyq", source_ref="JEE Advanced 2022")
        row = self.conn.execute("SELECT source, source_ref FROM questions WHERE text = 'Source test question?'").fetchone()
        self.assertEqual((row[0], row[1]), ("pyq", "JEE Advanced 2022"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
