"""Export one institute's data.

    python3 tools/export_institute.py --institute sunrise --out sunrise-export.zip
        Readable files for the institute itself: every question (JSON, and CSV in the import layout), pictures,
        papers, exams and the list of people. No passwords. Safe to hand over, for example when an institute leaves.

    python3 tools/export_institute.py --institute sunrise --full --out /var/backups/paperdesk
        The institute's database file, pictures and uploads as a checked archive, to move the institute to another
        server with tools/restore.py --institute. It holds password hashes: keep it private.
"""
import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import backups  # noqa: E402
import control  # noqa: E402
import exporter  # noqa: E402
import tenancy  # noqa: E402


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--institute", required=True)
    parser.add_argument("--out", required=True, help="a .zip file (readable export) or a folder (--full)")
    parser.add_argument("--full", action="store_true", help="the database and files, for moving servers")
    parser.add_argument("--data", help="the data folder (default PAPER_DESK_DATA or ./data)")
    args = parser.parse_args()
    if args.data:
        tenancy.configure(args.data)
    slug = args.institute
    if not tenancy.exists(slug):
        sys.exit(f"No institute '{slug}' in {tenancy.data_dir()}.")
    if args.full:
        path = backups.make_archive(tenancy.data_dir(), args.out, only=slug)
        print("Wrote", path, "-", backups.summary(backups.verify(path)))
        return
    cc = control.connect()
    try:
        inst = control.institute(cc, slug)
    finally:
        cc.close()
    conn = tenancy.connect(slug)
    token = tenancy.activate(slug)  # pictures are read from this institute's own folder
    try:
        exporter.institute_export(conn, args.out, slug, inst["name"] if inst else slug)
    finally:
        tenancy.deactivate(token)
        conn.close()
    print("Wrote", os.path.abspath(args.out))


if __name__ == "__main__":
    main()
