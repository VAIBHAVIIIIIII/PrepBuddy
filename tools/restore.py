"""Restore a backup archive made by tools/backup.py. Stop the server first (systemctl stop paperdesk).

    python3 tools/restore.py ARCHIVE --data /var/lib/paperdesk            # everything, into an empty data folder
    python3 tools/restore.py ARCHIVE --data /var/lib/paperdesk --force    # move the current data aside first
    python3 tools/restore.py ARCHIVE --institute sunrise                  # one institute only

The archive is checked first (every file's SHA-256 and SQLite's integrity check); nothing is touched if it fails.
Data that is replaced is moved aside, never deleted: the path is printed.
Restoring one institute into another server: create the institute in the owner panel with the same code first,
then restore it (its file replaces the new empty one).
"""
import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import backups  # noqa: E402
import tenancy  # noqa: E402


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("archive")
    parser.add_argument("--data", help="the data folder (default PAPER_DESK_DATA or ./data)")
    parser.add_argument("--institute", help="restore only this institute")
    parser.add_argument("--force", action="store_true", help="move a non-empty data folder aside and restore")
    args = parser.parse_args()
    if args.data:
        tenancy.configure(args.data)
    try:
        moved = backups.restore(args.archive, tenancy.data_dir(), args.institute, args.force)
    except backups.BackupError as e:
        sys.exit(f"Not restored: {e}")
    print("Restored", args.institute or "everything", "into", tenancy.data_dir())
    if moved:
        print("The data it replaced was moved to", moved)
    print("Start the server again: sudo systemctl start paperdesk")


if __name__ == "__main__":
    main()
