# Phase 8: deployment, backups, export, rate limits

## What changed

- **Deployment files** (`deploy/`; the full guide is `docs/DEPLOY.md`).
  - `install.sh`:
    - sets up a whole Ubuntu server from scratch, and can be run again to update;
    - creates the `paperdesk` user, `/opt/paperdesk` (the code, read-only for the service) and
      `/var/lib/paperdesk` (the data and backups);
    - writes `/etc/paperdesk/env` once, with new VAPID keys, and never overwrites it;
    - prints the owner password once;
    - installs Caddy, the systemd units and the timer, then checks `/api/health`.
  - `Caddyfile`:
    - HTTPS for the domain and every institute subdomain, using on-demand certificates;
    - Caddy asks `/api/internal/tls-check` before issuing a certificate, so only the domain and real institutes get
      one;
    - visitors are refused `/api/internal/*`;
    - a 10 MB body limit, compression, HSTS and a rolled log.
  - `nginx.conf.example`: the alternative, with one wildcard certificate obtained by a DNS challenge.
  - `paperdesk.service`:
    - runs as `paperdesk` on 127.0.0.1:8000;
    - sandboxed: `ProtectSystem=strict` with only `/var/lib/paperdesk` writable, no capabilities,
      `NoNewPrivileges`, `UMask=0077` and more;
    - stops cleanly on SIGTERM: the server now finishes and logs "Stopped."
  - `paperdesk-backup.service` and `.timer`: every night at 02:30 India time; a missed night runs at the next start.
  - `env.example`: every setting with a comment and no secret filled in.
- **Backups** (`backups.py`, `tools/backup.py`, `tools/restore.py`).
  - What a run does:
    1. Copies `control.db`, `library.db`, `syllabus.db` and every institute's file with SQLite's online backup API.
       The copy is consistent while the server writes; a test writes rows during the backup.
    2. Adds every institute's pictures and uploads.
    3. Runs `integrity_check` on each copy and writes a manifest of SHA-256 sums.
    4. Writes one archive (mode 600), then unpacks it again to verify it.
    5. Runs `PAPER_DESK_BACKUP_COPY` to copy it off the machine. `{archive}` is replaced and no shell is used; rclone
       crypt is documented.
    6. Prunes to the newest archive of each of the last 14 days and 8 weeks.
  - Results:
    - the status goes to `last-backup.json`;
    - the exit status is 1 when any step fails, including the copy off the machine.
  - Restore:
    - restores everything (into an empty folder, or with `--force`, which moves the current data aside) or one
      institute;
    - an institute's replaced folder goes to `data/before-restore/`, outside `institutes/`;
    - it refuses archives with absolute paths, `..`, links or devices, and damaged ones.
  - Owner panel: shows the last run. It warns when the run failed, was not copied off, is over 36 hours old, or when
    no backup has run yet. The route is `GET /api/owner/backup` and gives the status only, never archive names or
    paths.
- **Per-institute export** (`tools/export_institute.py`, `exporter.institute_export`).
  - The readable zip has:
    - questions (JSON and CSV, in the existing export layout) and pictures;
    - `papers.json` and `exams.json`;
    - `people.csv`, with no password hashes;
    - a README.
  - Shared-library questions appear in papers as placeholders: their text is the platform's.
  - `--full` writes the institute's own database and files as a checked archive, for moving servers.
- **Rate limits** (`ratelimit.py`).
  - Sliding windows in memory.
  - Limits:
    - sign-ins: per address, and per institute and username from any address;
    - owner sign-ins: per address;
    - uploads and AI calls: per address;
    - all `/api/` requests: per address.
  - A request over a limit gets HTTP 429 with `code: rate_limited` and `Retry-After`. The existing screens already
    show the error message.
  - `X-Forwarded-For` is read only when `PAPER_DESK_TRUST_PROXY=1` and the request comes from the same machine. Then
    the last entry is used: the one the proxy wrote.
  - Every limit can be changed with `PAPER_DESK_RATE_<RULE>`.
- **Health:** `GET /api/health` returns `{"ok": true}` once the control database answers.

## Tests

`tests/test_deploy.py` has 11 new tests. Every suite passes: `python3 -m unittest discover tests`, and with `-I`
(4 skips, as before).

- Backups:
  - a backup while another thread writes;
  - restoring into a new folder gives the same questions;
  - restoring again over that data is refused without `--force`;
  - restoring one institute undoes a later change;
  - a damaged database, `..` and absolute paths, and a symlink are each refused;
  - the copy command succeeding and failing, the status file, and the tool's exit status;
  - the owner route: an owner sees the status and an institute admin gets 401;
  - pruning over 120 days with two archives a day.
- Export:
  - only that institute's text, and no password hashes anywhere in the zip;
  - the `--full` archive holds only that institute and can only be restored with `--institute`;
  - the export tool runs.
- Rate limits:
  - the window and `Retry-After`;
  - the proxy rules;
  - over HTTP: the per-username limit blocks even the right password, the per-address limit follows, and another
    address is unaffected;
  - the API and upload limits.
- Health, and the certificate question: the domain, a real institute, an unknown one, another domain, a deeper
  name, and a forwarded request.
- Deployment files:
  - the unit hardening and the timer;
  - the Caddy and nginx `/api/internal` blocks;
  - no secrets in `env.example`;
  - `bash -n install.sh`;
  - `.gitignore` covers `data/`, `backups/` and `.env`.
- Rate limits are reset between tests, and switched off for the cross-institute route sweep, which sends hundreds of
  requests.

**Checked by hand** on a copy of the demo data:

- A backup while the server ran, copied off the machine, and verified.
- The archive restored into a fresh folder. A server started on it signed in, and showed 165 questions before and
  after.
- The export zip, and SIGTERM giving exit code 0.
- Browser check of the owner panel at 360 px and 1366 px, for all three states (last backup OK, failed, none yet):
  no console errors and no sideways scrolling.

## Not tested here: needs a real server

- `install.sh` end to end (apt, Caddy's repository, systemd) and real certificates. The script is syntax-checked and
  the units are checked by tests; it is written for Ubuntu 22.04 and 24.04.
- The rclone crypt copy (the copy step itself is tested with a local command).

## Assumptions

- **Billing:** Razorpay is not built, because the brief's deployment section says "Do not build billing". DEPLOY.md
  describes the webhook that would extend a licence.
- **Certificates:**
  - Caddy, using on-demand certificates checked by the program. This avoids a DNS-provider plugin and an API token
    on the server.
  - nginx is offered with a DNS-challenge wildcard certificate instead.
- **Rate limits** are in memory: they reset on restart, which is fine for one server. The default of 20 sign-ins per
  5 minutes per address may be low for a big centre behind one internet address; it can be changed in the env file.
- **Backup schedule:**
  - Backups run at 02:30 India time and are kept for 14 days and 8 weeks.
  - Two runs on the same day keep only the newer archive on the server. Off-site copies are never pruned by the
    program; storage lifecycle rules can do that.
- **What a backup holds:**
  - Archives hold password hashes, so they are owner-only on the server and should be encrypted off it (rclone
    crypt).
  - The program does not encrypt archives itself, which keeps it free of new dependencies.
- **No new dependencies.** `python3-cryptography` and Pillow are installed by `install.sh` as before; Caddy and rclone
  are system packages.
