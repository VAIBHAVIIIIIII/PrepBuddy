# Phase 1: control database, one database per institute, licences, owner panel

## What changed

- **`control.py` (new)**: `data/control.db` with `institutes`, `licences`, `entitlements`, `licence_log`, `owners`,
  `owner_sessions` and `usage`. `licence_state()` turns a licence and today's date (Asia/Kolkata) into
  `active`, `read_only` or `locked`, with the renewal-banner flag and the `delete_after` date. `extend()` adds paid
  days from `valid_until`, or from today if it has already run out.
- **`tenancy.py` (new)**: the folder of each institute (`data/institutes/<code>/`), strict institute codes
  (2 to 32 of `a-z 0-9 -`, reserved words refused), and a per-request context variable that tells `figures.py`
  and `imports.py` which institute's `figures/` and `uploads/` to use.
- **`server.py`**: each route declares an access level (`read`, `write`, `always`) and an optional usage counter.
  Every request resolves the institute (session cookie, subdomain, or the sign-in code), checks the licence in
  `control.db`, and only then opens that one institute's file. Read-only refuses every `write` route with
  `403 read_only`; locked answers `402 locked` with the renewal message and clears the cookie. New owner
  routes under `/api/owner/`. New `GET /api/ws/<id>/export` (a zip of the teacher's questions, JSON + CSV + figures).
- **Screens**: "Institute code" on the sign-in screen (hidden on an institute's own subdomain, remembered on the
  device), the institute's name in the header, the renewal and read-only banners, the locked message, an
  "Export my questions" button. A new owner panel at `/owner` (list with state and 30-day usage, new
  institute, licence editor with "Extend 1 year/30 days", history, admin password reset).
- **Tools**: `tools/migrate_to_institutes.py` (old `data/paper_desk.db` + figures + uploads to the institute
  `demo`, using SQLite's backup API; never overwrites). `seed_demo.py`, `tools/import_questions.py` and
  `tools/backup_export.py` take `--institute`. Export code moved to `exporter.py`.
- Small fixes found by the browser check: a favicon (`static/icon.svg`) and tables inside cards scroll
  inside the card instead of pushing a phone page sideways.

## Tests

`python3 -m unittest discover tests`: 54 tests (38 before). New in `tests/test_institutes.py`:

- licence states day by day, grace days, suspension, renewal banner window, retention date, extension rules;
- sign-in needs the right institute code; same username in two institutes are two accounts;
- a session token presented with another institute's code, or to another institute's subdomain, is refused;
- each institute has its own files, and `control.db` holds no institute tables;
- **isolation sweep**: signed in to institute A as teacher and as admin, every route in the server is called with
  ids 1 to 4 (ids repeat across institutes) and A must never receive any of institute B's names, texts or figure
  bytes, and no route may crash (about 500 calls);
- read-only week: reads and export work; adding, generating, uploading, finalizing, deleting and admin
  changes are refused; changing one's own password still works;
- locked: requests and sign-in get only the renewal message; suspension locks at once; reactivating unlocks;
- usage counters; owner creates, extends and edits an institute; owner cannot reach institute data and
  institute users cannot reach owner routes; owner can reset only admin passwords;
- migration of an old single file with a figure to `demo`, passwords kept, never overwrites.

With `python3 -I` the two PDF tests now skip (with the reason) instead of erroring, because `-I` hides
user-installed packages such as `pypdf`.

Browser check (Chrome through `playwright-core`, installed only in a temp folder, not a project dependency) at
390 px and 1366 px: sign-in, wrong code, teacher home with renewal banner, workspace with export, read-only
banner, locked message, owner sign-in, owner list, new-institute and licence dialogs. No script errors and no
sideways scrolling. The only console lines are Chrome's notes on the deliberate 401 (wrong code) and 402
(locked) sign-in responses.

## Assumptions for the owner to confirm

1. **Retention** is 90 days after the read-only week ends (`PAPER_DESK_RETENTION_DAYS` sets the default, and each
   licence can override it). Nothing is deleted automatically yet: the owner panel shows "keep data until".
   Automatic deletion (or a deletion tool) can come with the phase 8 tooling.
2. **Read-only** blocks every change except signing in and out and changing one's own password. That includes admin
   changes (teachers, workspaces, formats). Printing and opening finalized papers still work.
3. **Late renewal** counts the new year from today, so the institute does not pay for days without access. A
   renewal before expiry counts from `valid_until`.
4. **"Renewal banner 30 days before expiry"** stays visible during the grace and read-only days.
5. The owner can **reset an institute admin's password** (support case), but not a teacher's, and cannot open any
   question, paper or user list.
6. **Usage counters** are: sign-ins, questions added (one at a time), papers generated, papers finalized, AI
   page reads. Say if you want others (for example storage size per institute).
7. **The first owner account** is `owner`, its password printed once on the first server start (or taken from
   `PAPER_DESK_OWNER_PASSWORD`). Owner passwords need 10 characters.
8. **Institute codes** are lower-case letters, digits and dashes, 2 to 32 long; `www`, `owner`, `api`, `app`,
   `static`, `mail`, `admin`, `assets`, `cdn`, `status` are reserved for subdomains.
9. Sessions still last 12 hours; "keep me signed in" for phones is phase 7.
