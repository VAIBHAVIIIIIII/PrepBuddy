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
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import db  # noqa: E402

from exporter import COLUMNS, LEVEL, copy_database, copy_figure, export_all, question_entry, questions_of, workspace_rows  # noqa: E402,F401
import tenancy  # noqa: E402


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", default="backups", help="folder for the JSON and CSV files")
    parser.add_argument("--db-copy", help="also copy the database file to this path (keep it out of git)")
    parser.add_argument("--institute", help="institute code (data/institutes/<code>); without it, the old single file")
    args = parser.parse_args()
    if args.institute:
        conn = tenancy.connect(args.institute)
        tenancy.activate(args.institute)  # its figures folder
    else:
        conn = db.connect()
    files = export_all(conn, args.out)
    if args.db_copy:
        copy_database(conn, args.db_copy)
    print(f"Wrote {len(files)} files to {args.out}")
    if args.db_copy:
        print(f"Copied the database to {args.db_copy}")


if __name__ == "__main__":
    main()
