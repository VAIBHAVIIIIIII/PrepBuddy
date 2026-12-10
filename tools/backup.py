"""Back up the whole platform: every institute's file, its pictures and uploads, control.db, library.db and
syllabus.db, copied consistently while the server runs (SQLite's online backup API), checked, and copied off
the machine. Run nightly by deploy/paperdesk-backup.timer.

    python3 tools/backup.py                         # PAPER_DESK_DATA -> PAPER_DESK_BACKUP_DIR
    python3 tools/backup.py --data /var/lib/paperdesk --out /var/backups/paperdesk
    python3 tools/backup.py --institute sunrise     # one institute only (to move it to another server)
    python3 tools/backup.py --verify FILE.tar.gz    # check an archive

Settings (environment, or the options):
    PAPER_DESK_BACKUP_DIR       where archives go (default: backups/ next to the data folder)
    PAPER_DESK_BACKUP_COPY      a command that copies the archive off this machine; {archive} is its path, e.g.
                                rclone copy {archive} offsite-crypt:paperdesk
    PAPER_DESK_BACKUP_KEEP      days and weeks to keep here, as "14,8" (default)
The exit status is 1 when the archive could not be made, checked or copied off, so systemd marks the run failed.
"""
import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import backups  # noqa: E402
import tenancy  # noqa: E402


def default_out():
    return os.environ.get("PAPER_DESK_BACKUP_DIR") or os.path.join(os.path.dirname(tenancy.data_dir()), "backups")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--data", help="the data folder (default PAPER_DESK_DATA or ./data)")
    parser.add_argument("--out", help="the archive folder")
    parser.add_argument("--institute", help="back up one institute only (no copying off, no pruning)")
    parser.add_argument("--copy", default=None, help="copy command; overrides PAPER_DESK_BACKUP_COPY")
    parser.add_argument("--verify", metavar="ARCHIVE", help="only check an archive")
    args = parser.parse_args()
    if args.data:
        tenancy.configure(args.data)
    data, out = tenancy.data_dir(), args.out or default_out()
    if args.verify:
        try:
            print("OK:", backups.summary(backups.verify(args.verify)))
        except backups.BackupError as e:
            sys.exit(f"Damaged: {e}")
        return
    if args.institute:
        path = backups.make_archive(data, out, only=args.institute)
        print("Wrote", path, "-", backups.summary(backups.verify(path)))
        return
    keep = (os.environ.get("PAPER_DESK_BACKUP_KEEP") or "14,8").split(",")
    copy = args.copy if args.copy is not None else os.environ.get("PAPER_DESK_BACKUP_COPY", "")
    status = backups.run(data, out, int(keep[0]), int(keep[1]), copy)
    if status["archive"]:
        print(f"Wrote {os.path.join(out, status['archive'])} ({status['size']} bytes, {status['institutes']} institutes)")
    if status["copied"] is not None:
        print("Copied off the machine." if status["copied"] else "COPY FAILED:\n" + status["copy_output"])
    elif not copy:
        print("Warning: PAPER_DESK_BACKUP_COPY is not set, so the archive stays on this machine only.")
    if status["removed"]:
        print("Removed old archives:", ", ".join(status["removed"]))
    if not status["ok"]:
        sys.exit("Backup failed: " + (status["error"] or "unknown error"))


if __name__ == "__main__":
    main()
