"""Move the old single-institute data into one institute of the hosted version.

    python3 tools/migrate_to_institutes.py                      # data/paper_desk.db -> institute "demo"
    python3 tools/migrate_to_institutes.py --slug sunrise --name "Sunrise Classes" --valid-until 2027-12-31 \
        --exams JEE_MAIN,JEE_ADV

What it does:
  1. copies data/paper_desk.db with SQLite's online backup API (a consistent copy even if the old server is
     still running) to data/institutes/<slug>/paper_desk.db, and brings its schema up to date;
  2. copies data/figures/ and data/uploads/ into data/institutes/<slug>/;
  3. records the institute and its licence in data/control.db.

The old files are left where they are. Once you have checked the new institute, move them somewhere safe
(they hold password hashes; never commit them). Users, passwords, workspaces, banks and papers are kept as
they were, so everyone signs in with the institute code and their old username and password.
"""
import argparse
import os
import shutil
import sqlite3
import sys
from datetime import timedelta

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import control  # noqa: E402
import db  # noqa: E402
import tenancy  # noqa: E402


class MigrationError(Exception):
    pass


def migrate(source, slug="demo", name="Demo institute", valid_until=None, exams=control.EXAMS, actor="migration"):
    """Returns a summary dict. Refuses to overwrite an institute that already exists."""
    source = os.path.abspath(source)
    if not os.path.isfile(source):
        raise MigrationError(f"There is no database at {source}.")
    if not tenancy.valid_slug(slug):
        raise MigrationError("That institute code is not valid.")
    target_dir = tenancy.institute_dir(slug)
    if os.path.exists(tenancy.db_path(slug)):
        raise MigrationError(f"Institute {slug} already has a database. Nothing was changed.")
    cc = control.connect()
    control.init(cc)
    try:
        if control.institute(cc, slug):
            raise MigrationError(f"Institute {slug} is already in control.db. Nothing was changed.")
        os.makedirs(target_dir, exist_ok=True)
        src = sqlite3.connect(f"file:{source}?mode=ro", uri=True)
        dest = sqlite3.connect(tenancy.db_path(slug))
        try:
            with dest:
                src.backup(dest)
        finally:
            src.close()
            dest.close()
        conn = tenancy.connect(slug)
        try:
            db.init_db(conn, create_admin=False)  # add any tables and columns the old file lacks
            counts = {t: conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]
                      for t in ("users", "workspaces", "questions", "papers", "figures")}
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        finally:
            conn.close()
        old_root = os.path.dirname(source)
        copied = []
        for folder in ("figures", "uploads"):
            old = os.path.join(old_root, folder)
            if os.path.isdir(old):
                shutil.copytree(old, os.path.join(target_dir, folder))
                copied.append(folder)
        valid_until = valid_until or (control.today_ist() + timedelta(days=365)).isoformat()
        control.add_institute(cc, slug, name, valid_until, list(exams), actor=actor)
        cc.commit()
    except BaseException:
        cc.rollback()
        raise
    finally:
        cc.close()
    return {"slug": slug, "path": tenancy.db_path(slug), "counts": counts, "copied": copied, "valid_until": valid_until}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--source", default=os.path.join(tenancy.data_dir(), "paper_desk.db"))
    parser.add_argument("--slug", default="demo", help="institute code (default demo)")
    parser.add_argument("--name", default="Demo institute")
    parser.add_argument("--valid-until", help="last paid day, YYYY-MM-DD (default: one year from today)")
    parser.add_argument("--exams", default=",".join(control.EXAMS), help="comma-separated exam codes (default: all four)")
    args = parser.parse_args()
    try:
        out = migrate(args.source, args.slug, args.name, args.valid_until, control.clean_exams(args.exams))
    except (MigrationError, control.ControlError) as exc:
        sys.exit(str(exc))
    print(f"Institute {out['slug']} created at {out['path']}")
    print("  " + ", ".join(f"{n} {t}" for t, n in out["counts"].items()))
    print(f"  copied folders: {', '.join(out['copied']) or 'none'}; licence valid until {out['valid_until']}")
    print("Sign in with institute code '%s' and the old usernames and passwords." % out["slug"])
    print("Then move the old data/paper_desk.db, data/figures and data/uploads somewhere safe.")


if __name__ == "__main__":
    main()
