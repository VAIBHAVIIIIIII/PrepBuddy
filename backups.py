"""Phase 8: consistent backups of the whole platform, checks, pruning, copying off the machine, and restore.

An archive (paperdesk-YYYYMMDD-HHMMSS.tar.gz) holds:
  manifest.json                         what is inside, with sizes and SHA-256 sums
  control.db, library.db, syllabus.db   the platform's files
  institutes/<code>/paper_desk.db       one file per institute
  institutes/<code>/figures/..., uploads/...   its pictures and uploaded pages

Databases are copied with SQLite's online backup API, so the copy is consistent while the server keeps running.
They are copied before the picture folders: a picture is written before the row that names it is committed, so
every picture a copied database names is already on disk when the folders are copied.
"""
import hashlib
import io
import json
import re
import os
import shlex
import shutil
import sqlite3
import subprocess
import tarfile
import tempfile
import time
from datetime import datetime, timedelta, timezone

FORMAT = 1
PLATFORM_FILES = ("control.db", "library.db", "syllabus.db")
INSTITUTE_FOLDERS = ("figures", "uploads")
PREFIX = "paperdesk-"
IST = timezone(timedelta(hours=5, minutes=30))


class BackupError(Exception):
    pass


def _sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def copy_db(src, dest):
    """A consistent copy of a live SQLite file, checked afterwards."""
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    source = sqlite3.connect(src, timeout=30)
    target = sqlite3.connect(dest)
    try:
        source.backup(target, pages=1024, sleep=0.005)  # in steps, so the server is never blocked for long
    finally:
        source.close()
    try:
        target.execute("PRAGMA journal_mode = DELETE")  # one self-contained file, no -wal next to it
        ok = target.execute("PRAGMA integrity_check").fetchone()[0]
    finally:
        target.close()
    if ok != "ok":
        raise BackupError(f"{os.path.basename(src)}: integrity check failed after copying ({ok})")


def institutes_in(data_dir):
    root = os.path.join(data_dir, "institutes")
    if not os.path.isdir(root):
        return []
    return sorted(d for d in os.listdir(root)
                  if re.fullmatch(r"[a-z0-9-]{1,40}", d) and os.path.isfile(os.path.join(root, d, "paper_desk.db")))


def snapshot(data_dir, staging, only=None):
    """Copy everything into the staging folder. `only`: one institute code (no platform files then)."""
    slugs = [only] if only else institutes_in(data_dir)
    if only and only not in institutes_in(data_dir):
        raise BackupError(f"No institute '{only}' in {data_dir}.")
    if not only:
        for name in PLATFORM_FILES:
            src = os.path.join(data_dir, name)
            if os.path.isfile(src):
                copy_db(src, os.path.join(staging, name))
    for slug in slugs:
        copy_db(os.path.join(data_dir, "institutes", slug, "paper_desk.db"), os.path.join(staging, "institutes", slug, "paper_desk.db"))
    for slug in slugs:  # pictures after every database (see the module notes)
        for folder in INSTITUTE_FOLDERS:
            src = os.path.join(data_dir, "institutes", slug, folder)
            if os.path.isdir(src):
                for dirpath, _dirs, files in os.walk(src):
                    for f in files:
                        full = os.path.join(dirpath, f)
                        if os.path.islink(full) or not os.path.isfile(full):
                            continue
                        rel = os.path.relpath(full, data_dir)
                        os.makedirs(os.path.dirname(os.path.join(staging, rel)), exist_ok=True)
                        shutil.copy2(full, os.path.join(staging, rel))
    files = {}
    for dirpath, _dirs, names in os.walk(staging):
        for f in names:
            full = os.path.join(dirpath, f)
            rel = os.path.relpath(full, staging).replace(os.sep, "/")
            files[rel] = {"size": os.path.getsize(full), "sha256": _sha256(full)}
    return {"format": FORMAT, "created_at": time.time(), "institutes": slugs, "only": only, "files": files}


def make_archive(data_dir, out_dir, now=None, only=None):
    """Write paperdesk-<time>.tar.gz (or paperdesk-<code>-<time>.tar.gz for one institute). Returns its path."""
    now = now or datetime.now(IST)
    os.makedirs(out_dir, exist_ok=True)
    name = PREFIX + (f"{only}-" if only else "") + now.strftime("%Y%m%d-%H%M%S") + ".tar.gz"
    final = os.path.join(out_dir, name)
    with tempfile.TemporaryDirectory(dir=out_dir, prefix=".staging-") as staging:
        manifest = snapshot(data_dir, staging, only)
        with open(os.path.join(staging, "manifest.json"), "w") as fh:
            json.dump(manifest, fh, indent=1)
        partial = final + ".partial"
        old = os.umask(0o077)  # the archive holds password hashes and every question bank: owner-only
        try:
            with tarfile.open(partial, "w:gz", compresslevel=6) as tar:
                tar.add(os.path.join(staging, "manifest.json"), arcname="manifest.json")
                for rel in sorted(manifest["files"]):
                    tar.add(os.path.join(staging, rel), arcname=rel)
        finally:
            os.umask(old)
        os.chmod(partial, 0o600)
        os.replace(partial, final)  # an archive either exists whole or not at all
    return final


def _safe_members(tar):
    for m in tar.getmembers():
        name = m.name
        if name.startswith("/") or ".." in name.split("/") or "\\" in name:
            raise BackupError(f"Unsafe path in the archive: {name}")
        if not (m.isfile() or m.isdir()):
            raise BackupError(f"The archive holds a link or a device: {name}")
    return tar.getmembers()


def unpack(archive, dest):
    """Unpack and check: every file listed, every sum right, every database sound. Returns the manifest."""
    try:
        with tarfile.open(archive, "r:gz") as tar:
            members = _safe_members(tar)
            for m in members:
                target = os.path.join(dest, m.name)
                if m.isdir():
                    os.makedirs(target, exist_ok=True)
                    continue
                os.makedirs(os.path.dirname(target), exist_ok=True)
                with tar.extractfile(m) as src, open(target, "wb") as out:
                    shutil.copyfileobj(src, out)
    except (tarfile.TarError, OSError, EOFError) as e:
        raise BackupError(f"The archive could not be read: {e}")
    try:
        with open(os.path.join(dest, "manifest.json")) as fh:
            manifest = json.load(fh)
    except (OSError, ValueError):
        raise BackupError("The archive has no manifest.")
    if manifest.get("format") != FORMAT:
        raise BackupError("This archive was made by a different version.")
    for rel, info in manifest["files"].items():
        full = os.path.join(dest, rel)
        if not os.path.isfile(full) or _sha256(full) != info["sha256"]:
            raise BackupError(f"{rel} is missing or damaged in the archive.")
        if rel.endswith(".db"):
            conn = sqlite3.connect(full)
            try:
                if conn.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                    raise BackupError(f"{rel} fails SQLite's integrity check.")
            finally:
                conn.close()
    return manifest


def verify(archive):
    with tempfile.TemporaryDirectory() as tmp:
        return unpack(archive, tmp)


def archives(out_dir):
    if not os.path.isdir(out_dir):
        return []
    return sorted(f for f in os.listdir(out_dir) if f.startswith(PREFIX) and f.endswith(".tar.gz") and f[len(PREFIX)].isdigit())


def _when(name):
    return datetime.strptime(name[len(PREFIX):len(PREFIX) + 15], "%Y%m%d-%H%M%S")


def to_keep(names, keep_daily=14, keep_weekly=8):
    """The newest archive of each of the last `keep_daily` days, and of each of the last `keep_weekly` weeks."""
    names = sorted(names, key=_when, reverse=True)
    keep, days, weeks = set(), [], []
    for n in names:
        day = _when(n).date()
        if day not in days:
            days.append(day)
            if len(days) <= keep_daily:
                keep.add(n)
        week = day.isocalendar()[:2]
        if week not in weeks:
            weeks.append(week)
            if len(weeks) <= keep_weekly:
                keep.add(n)
    return keep


def prune(out_dir, keep_daily=14, keep_weekly=8):
    names = archives(out_dir)
    keep = to_keep(names, keep_daily, keep_weekly)
    removed = [n for n in names if n not in keep]
    for n in removed:
        os.remove(os.path.join(out_dir, n))
    return removed


def copy_off(archive, command, timeout=3600):
    """Run the copy command, with {archive} replaced by the archive's path, for example
    rclone copy {archive} offsite:paperdesk     or     rsync -a {archive} backup@other-host:paperdesk/
    No shell is used. Returns (ok, last lines of output)."""
    args = [a.replace("{archive}", archive) for a in shlex.split(command)]
    if not any(archive in a for a in args):
        args.append(archive)
    try:
        done = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired) as e:
        return False, str(e)
    out = done.stdout.decode(errors="replace")[-2000:]
    return done.returncode == 0, out


def run(data_dir, out_dir, keep_daily=14, keep_weekly=8, copy_command="", now=None):
    """The nightly job: archive, verify, copy off, prune. Writes last-backup.json. Returns that status."""
    started = time.time()
    status = {"started_at": started, "ok": False, "archive": None, "size": 0, "institutes": 0,
              "copied": None, "copy_output": "", "removed": [], "error": None}
    try:
        path = make_archive(data_dir, out_dir, now)
        manifest = verify(path)
        status.update(archive=os.path.basename(path), size=os.path.getsize(path), institutes=len(manifest["institutes"]))
        if copy_command:
            ok, out = copy_off(path, copy_command)
            status.update(copied=ok, copy_output=out)
        status["removed"] = prune(out_dir, keep_daily, keep_weekly)
        status["ok"] = status["copied"] is not False
        if status["copied"] is False:
            status["error"] = "The archive was made but could not be copied off the machine."
    except (BackupError, OSError, sqlite3.Error) as e:
        status["error"] = str(e)
    status["finished_at"] = time.time()
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, "last-backup.json"), "w") as fh:
        json.dump(status, fh, indent=1)
    return status


def last_status(out_dir):
    try:
        with open(os.path.join(out_dir, "last-backup.json")) as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return None


def restore(archive, data_dir, institute=None, force=False):
    """Put an archive back. The server must be stopped.
    Everything: the data folder must be empty (or `force`: the current one is moved aside first).
    One institute (`institute`): only that institute's folder is replaced; the old one is moved aside.
    Returns the folder the old data was moved to, or None."""
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    with tempfile.TemporaryDirectory() as tmp:
        manifest = unpack(archive, tmp)
        if institute:
            if institute not in manifest["institutes"]:
                raise BackupError(f"The archive has no institute '{institute}'.")
            src = os.path.join(tmp, "institutes", institute)
            dest = os.path.join(data_dir, "institutes", institute)
            moved = None
            if os.path.exists(dest):  # kept outside institutes/, so it is never served or backed up again
                moved = os.path.join(data_dir, "before-restore", f"{institute}-{stamp}")
                os.makedirs(os.path.dirname(moved), exist_ok=True)
                os.rename(dest, moved)
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            shutil.move(src, dest)
            return moved
        if manifest.get("only"):
            raise BackupError("This archive holds one institute. Restore it with --institute.")
        moved = None
        if os.path.isdir(data_dir) and os.listdir(data_dir):
            if not force:
                raise BackupError(f"{data_dir} is not empty. Use --force to move it aside first.")
            moved = data_dir.rstrip(os.sep) + ".before-restore-" + stamp
            os.rename(data_dir, moved)
        os.makedirs(data_dir, exist_ok=True)
        for entry in os.listdir(tmp):
            if entry != "manifest.json":
                shutil.move(os.path.join(tmp, entry), os.path.join(data_dir, entry))
        return moved


def summary(manifest):
    out = io.StringIO()
    out.write(f"Made {datetime.fromtimestamp(manifest['created_at']).isoformat(timespec='seconds')}, ")
    out.write(f"{len(manifest['institutes'])} institute(s), {len(manifest['files'])} files")
    return out.getvalue()
