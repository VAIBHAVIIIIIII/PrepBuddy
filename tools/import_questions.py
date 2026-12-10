"""Load a CSV of questions (for example a past-year-paper collection) into one workspace.

    python3 tools/import_questions.py --institute demo --list
    python3 tools/import_questions.py --institute demo --workspace 3 --file pyq_physics.csv --source pyq --ref "JEE Main 2019 to 2024"

Columns: topic, type, difficulty, question, option_a..option_d, answer, solution, and optionally source,
source_ref and figure (a picture's file name, found in a figures folder next to the CSV) per row.
Matrix questions use type matrix with left and right columns (items separated by |). Give a questions.json
backup file instead of a CSV to restore a whole workspace, paragraphs included (usage history starts fresh). Topic names must exist for the workspace's subject (the admin adds them). A blank
difficulty is tagged by Gemini when GEMINI_API_KEY is set. Questions already in the bank are skipped.
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import db  # noqa: E402
import engine  # noqa: E402
import tenancy  # noqa: E402


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--list", action="store_true", help="show workspace ids and exit")
    parser.add_argument("--workspace", type=int)
    parser.add_argument("--file")
    parser.add_argument("--source", choices=["new", "pyq"], default="new")
    parser.add_argument("--ref", default="", help="source note stored with each question")
    parser.add_argument("--figures", help="folder with the pictures named in the CSV's figure column "
                                          "(default: a figures folder next to the CSV file)")
    parser.add_argument("--institute", help="institute code (data/institutes/<code>); without it, the old single file")
    args = parser.parse_args()
    if args.institute:
        conn = tenancy.connect(args.institute)
        tenancy.activate(args.institute)  # figures go into that institute's folder
        db.init_db(conn, create_admin=False)
    else:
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
    figures_dir = args.figures or os.path.join(os.path.dirname(os.path.abspath(args.file)), "figures")
    figures_dir = figures_dir if os.path.isdir(figures_dir) else None
    if args.file.lower().endswith(".json"):  # a full backup: also brings back paragraphs
        ws = engine.workspace_row(conn, args.workspace)
        entry = next((e for e in json.loads(text) if e["subject"] == ws["subject_name"] and e["batch"] == ws["batch_name"]), None)
        if not entry:
            sys.exit(f"The backup has no entry for {ws['subject_name']}, {ws['batch_name']}.")
        result = engine.restore_workspace(conn, args.workspace, entry, figures_dir)
        conn.commit()
        print(f"Restored {result['added']} question(s) and {result['paragraphs']} paragraph(s); "
              f"{result['skipped']} were already there.")
        for e in result["errors"][:50]:
            print("  " + e)
        return
    result = engine.import_csv(conn, args.workspace, text, args.source, args.ref, figures_dir)
    conn.commit()
    print(f"Added {result['added']} question(s).")
    for e in result["errors"][:50]:
        print(f"  row {e['row']}: {e['error']}")
    if len(result["errors"]) > 50:
        print(f"  ... and {len(result['errors']) - 50} more")


if __name__ == "__main__":
    main()
