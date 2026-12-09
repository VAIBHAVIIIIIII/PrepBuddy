"""Export every question bank to readable files, ready to commit to a PRIVATE git repository.

    python3 tools/backup_export.py                 # writes ./backups/
    python3 tools/backup_export.py --out /path     # somewhere else
    python3 tools/backup_export.py --db-copy /safe/place/paper_desk.db   # also copy the database file

Writes questions.json (everything, with each question's state) and one CSV per workspace in the same
column layout the CSV import accepts, so a backup can be restored with tools/import_questions.py.
The database file is NOT written into the export folder: it holds password hashes and must not go to GitHub.
"""
import argparse
import csv
import json
import os
import re
import sqlite3
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import db  # noqa: E402

COLUMNS = ["topic", "type", "difficulty", "question", "option_a", "option_b", "option_c", "option_d",
           "answer", "solution", "source", "source_ref"]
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


def export_all(conn, out_dir):
    os.makedirs(out_dir, exist_ok=True)
    everything, written = [], []
    for ws in workspace_rows(conn):
        rows = questions_of(conn, ws["id"])
        everything.append({
            "subject": ws["subject"], "batch": ws["batch"], "teacher": ws["teacher"],
            "questions": [{
                "topic": r["topic"], "type": r["qtype"], "difficulty": LEVEL[r["difficulty"]],
                "difficulty_by_ai": bool(r["difficulty_auto"]), "question": r["text"],
                "options": [r["opt_a"], r["opt_b"], r["opt_c"], r["opt_d"]], "answer": r["answer"],
                "solution": r["solution"], "source": r["source"], "source_ref": r["source_ref"],
                "state": r["status"], "times_used": r["times_used"]} for r in rows]})
        name = re.sub(r"[^A-Za-z0-9]+", "_", f"{ws['subject']}_{ws['batch']}").strip("_")
        path = os.path.join(out_dir, f"questions_{name}.csv")
        with open(path, "w", newline="", encoding="utf-8") as fh:
            writer = csv.writer(fh)
            writer.writerow(COLUMNS)
            for r in rows:
                writer.writerow([r["topic"], r["qtype"], LEVEL[r["difficulty"]], r["text"], r["opt_a"], r["opt_b"],
                                 r["opt_c"], r["opt_d"], r["answer"], r["solution"], r["source"], r["source_ref"]])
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
