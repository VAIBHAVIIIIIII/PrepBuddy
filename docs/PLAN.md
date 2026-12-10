# PrepBuddy hosted version: build plan

Base: the `main` branch (matrix, paragraph and figure support). Work happens on the `multi-institute` branch,
one commit per phase, with tests for every rule. Each phase stops for review.

| Phase | What | Key files |
|---|---|---|
| 1 | `data/control.db` (institutes, licences, entitlements, owner users, usage); one SQLite file per institute under `data/institutes/<slug>/` with its own `figures/` and `uploads/`; institute chosen at login (subdomain or institute code) and carried in the session cookie; licence middleware (active, 7-day read-only, locked); owner panel; migration of the old single file to the institute `demo` | `control.py`, `tenancy.py`, `server.py`, `static/owner.*`, `tools/migrate_to_institutes.py` |
| 2 | Master syllabus (subject, chapter, topic, exams, keywords) seeded from the official syllabi; workspace topics drawn from it by entitlement; custom topics; keyword matching with confidence; Gemini only when keywords are not enough; "Unsorted" state | `syllabus.py`, `syllabus/*.txt` → `data/syllabus.db` (done) |
| 3 | Read-only `data/library.db` of PYQs; usage state per library question in the institute file; generator draws own + entitled library questions with the same no-repeat and replace rules; paper items carry `source_kind` and id; entitlement and licence checks on library questions and figures; owner loader from CSV/JSON | `library.py`, `engine.py`, `tools/library_load.py` (done) |
| 4 | Solutions everywhere; import without AI for typed PDFs, `.docx` and CSV; topic-only Gemini batches; vision only for scans; answer-key matching by question number; solution images; "AI draft" labelled unverified | `imports.py`, `parsers.py` (done) |
| 5 | Exam schedule, sections per teacher, reminders (7 days and 1 day before, Asia/Kolkata, idempotent log; in-app, web push, email fallback), submission progress, assembly into one paper | `exams.py`, `notify.py`, `webpush.py` (done) |
| 6 | Admin print: one-column and two-column layouts, editable first-page template, answer key | `printing.py`, `static/print.*` (done) |
| 7 | PWA: manifest, shell-only service worker, install prompt, push (VAPID), long-lived rotating device tokens with revoke; phone-first teacher screens | `devices.py`, `static/sw.js`, `static/manifest.webmanifest` (done) |
| 8 | Deployment: Caddy with wildcard HTTPS, systemd, `.env`, nightly online backups of every file copied off the machine, per-institute export, rate limiting; Razorpay last | `deploy/`, `backups.py`, `ratelimit.py`, `tools/backup.py`, `tools/restore.py`, `tools/export_institute.py` (done; Razorpay not built, as billing is out of scope) |

Rules kept in every phase: standard library server, HttpOnly cookie sessions, JSON-only writes, `X-Paper-Desk`
header on uploads, CSP, the Gemini key only in `GEMINI_API_KEY`, no database or key in git.
