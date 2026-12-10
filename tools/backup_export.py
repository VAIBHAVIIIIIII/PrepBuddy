"""Export every question bank to readable files, ready to commit to a PRIVATE git repository.

    python3 tools/backup_export.py                 # writes ./backups/
    python3 tools/backup_export.py --out /path     # somewhere else
    python3 tools/backup_export.py --db-copy /safe/place/paper_desk.db   # also copy the database file

Writes questions.json (everything: single, matrix and paragraph questions, with each question's state), one CSV
per workspace in the column layout the CSV import accepts (single and matrix questions), and a figures/ folder with the pictures the CSV rows name. A backup is restored with
tools/import_questions.py, which finds figures/ next to the CSV.
The database file is NOT written into the export folder: it holds password hashes and must not go to GitHub.
"""
import argparse
import csv
import json
import os
import re
import shutil
import sqlite3
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import db  # noqa: E402
import engine  # noqa: E402
import figures  # noqa: E402

COLUMNS = ["topic", "type", "difficulty", "question", "option_a", "option_b", "option_c", "option_d",
           "answer", "solution", "source", "source_ref", "figure", "left", "right"]
LEVEL = {1: "easy", 2: "medium", 3: "hard"}


def workspace_rows(conn):
    return conn.execute(
        """SELECT w.id, s.name AS subject, b.name AS batch, u.username AS teacher
           FROM workspaces w JOIN subjects s ON s.id = w.subject_id JOIN batches b ON b.id = w.batch_id
           JOIN users u ON u.id = w.teacher_id ORDER BY s.name, b.name""").fetchall()


def questions_of(conn, ws_id):
    return conn.execute(
        """SELECT q.*, t.name AS topic FROM questions q JOIN topics t ON t.id = q.topic_id
           WHERE q.workspace_id = ? ORDER BY t.name, q.id""", (ws_id,)).fetchall()


def copy_figure(conn, fig_id, out_dir):
    """Copy a question's figure next to the export and return its file name ("" when it has none)."""
    if not fig_id:
        return ""
    found = figures.figure_file(conn, fig_id)
    if not found:
        return ""
    path, _, _ = found
    name = f"fig_{fig_id}.{path.rsplit('.', 1)[-1]}"
    os.makedirs(os.path.join(out_dir, "figures"), exist_ok=True)
    shutil.copyfile(path, os.path.join(out_dir, "figures", name))
    return name


def question_entry(r, figure_name):
    left, right = engine.matrix_parts(r["extra"])
    return {"topic": r["topic"], "type": r["qtype"], "difficulty": LEVEL[r["difficulty"]],
            "difficulty_by_ai": bool(r["difficulty_auto"]), "question": r["text"],
            "options": [r["opt_a"], r["opt_b"], r["opt_c"], r["opt_d"]], "left": left, "right": right,
            "answer": r["answer"], "solution": r["solution"], "source": r["source"], "source_ref": r["source_ref"],
            "figure": figure_name, "state": r["status"], "times_used": r["times_used"]}


def export_all(conn, out_dir):
    """questions.json holds everything (single, matrix and paragraph questions). The CSVs hold single and
    matrix questions only: a paragraph cannot be laid out as one CSV row, so it lives in the JSON."""
    os.makedirs(out_dir, exist_ok=True)
    everything, written = [], []
    for ws in workspace_rows(conn):
        rows = questions_of(conn, ws["id"])
        figure_names = {r["id"]: copy_figure(conn, r["figure_id"], out_dir) for r in rows}
        singles = [r for r in rows if r["passage_id"] is None]
        paragraphs = []
        for p in conn.execute("SELECT p.id, p.text, p.figure_id, t.name AS topic FROM passages p JOIN topics t ON t.id = p.topic_id "
                              "WHERE p.workspace_id = ? ORDER BY p.id", (ws["id"],)):
            members = [r for r in rows if r["passage_id"] == p["id"]]
            members.sort(key=lambda r: (r["passage_pos"], r["id"]))
            paragraphs.append({"topic": p["topic"], "text": p["text"], "figure": copy_figure(conn, p["figure_id"], out_dir),
                               "questions": [question_entry(r, "") for r in members]})
        everything.append({"subject": ws["subject"], "batch": ws["batch"], "teacher": ws["teacher"],
                           "questions": [question_entry(r, figure_names[r["id"]]) for r in singles], "paragraphs": paragraphs})
        name = re.sub(r"[^A-Za-z0-9]+", "_", f"{ws['subject']}_{ws['batch']}").strip("_")
        path = os.path.join(out_dir, f"questions_{name}.csv")
        with open(path, "w", newline="", encoding="utf-8") as fh:
            writer = csv.writer(fh)
            writer.writerow(COLUMNS)
            for r in singles:
                left, right = engine.matrix_parts(r["extra"])
                writer.writerow([r["topic"], r["qtype"], LEVEL[r["difficulty"]], r["text"], r["opt_a"], r["opt_b"],
                                 r["opt_c"], r["opt_d"], r["answer"], r["solution"], r["source"], r["source_ref"],
                                 figure_names[r["id"]], "|".join(left), "|".join(right)])
        written.append(path)
    path = os.path.join(out_dir, "questions.json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(everything, fh, ensure_ascii=False, indent=1)
    written.append(path)
    return written


def copy_database(conn, target):
    os.makedirs(os.path.dirname(os.path.abspath(target)), exist_ok=True)
    dest = sqlite3.connect(target)
    with dest:
        conn.backup(dest)  # consistent copy even while the server is running
    dest.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", default="backups", help="folder for the JSON and CSV files")
    parser.add_argument("--db-copy", help="also copy the database file to this path (keep it out of git)")
    args = parser.parse_args()
    conn = db.connect()
    files = export_all(conn, args.out)
    if args.db_copy:
        copy_database(conn, args.db_copy)
    print(f"Wrote {len(files)} files to {args.out}")
    if args.db_copy:
        print(f"Copied the database to {args.db_copy}")


if __name__ == "__main__":
    main()
