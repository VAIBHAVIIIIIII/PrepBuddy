"""Load a CSV of questions (for example a past-year-paper collection) into one workspace.

    python3 tools/import_questions.py --list
    python3 tools/import_questions.py --workspace 3 --file pyq_physics.csv --source pyq --ref "JEE Main 2019 to 2024"

Columns: topic, type, difficulty, question, option_a..option_d, answer, solution, and optionally source and
source_ref per row. Topic names must exist for the workspace's subject (the admin adds them). A blank
difficulty is tagged by Gemini when GEMINI_API_KEY is set. Questions already in the bank are skipped.
"""
import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import db  # noqa: E402
import engine  # noqa: E402


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--list", action="store_true", help="show workspace ids and exit")
    parser.add_argument("--workspace", type=int)
    parser.add_argument("--file")
    parser.add_argument("--source", choices=["new", "pyq"], default="new")
    parser.add_argument("--ref", default="", help="source note stored with each question")
    args = parser.parse_args()
    conn = db.connect()
    db.init_db(conn)
    if args.list:
        for r in conn.execute("""SELECT w.id, s.name AS subject, b.name AS batch, u.username
                                 FROM workspaces w JOIN subjects s ON s.id = w.subject_id
                                 JOIN batches b ON b.id = w.batch_id JOIN users u ON u.id = w.teacher_id ORDER BY w.id"""):
            print(f"{r['id']:>4}  {r['subject']}, {r['batch']}  (teacher: {r['username']})")
        return
    if not args.workspace or not args.file:
        parser.error("give --workspace and --file (or use --list)")
    with open(args.file, encoding="utf-8-sig", newline="") as fh:
        text = fh.read()
    result = engine.import_csv(conn, args.workspace, text, args.source, args.ref)
    conn.commit()
    print(f"Added {result['added']} question(s).")
    for e in result["errors"][:50]:
        print(f"  row {e['row']}: {e['error']}")
    if len(result["errors"]) > 50:
        print(f"  ... and {len(result['errors']) - 50} more")


if __name__ == "__main__":
    main()
