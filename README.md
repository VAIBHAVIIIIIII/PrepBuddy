# Paper Desk

A web app for a JEE coaching institute. Each subject teacher keeps a private question bank for their
batch, picks topics and a paper format, and Paper Desk builds a balanced paper that avoids repeating
questions. Phase 1: workspaces and logins, question bank, paper formats, generator with the no-repeat
rule, replace-a-question, print/PDF export. Phase 2: add questions from a PDF or a photo, read by Gemini
and reviewed by the teacher before they enter the bank.

## Run it

Needs Python 3.9 or newer. The app itself needs no packages. Reading PDFs needs one small one:

    pip install pypdf         # splits a PDF into a few pages per Gemini call
    export GEMINI_API_KEY=... # turns on Gemini: difficulty tags, and reading PDFs and photos
    python3 seed_demo.py     # optional: demo teachers and a few hundred practice questions
    python3 server.py        # http://127.0.0.1:8000

`GEMINI_MODEL` overrides the model (default `gemini-3.5-flash-lite`). Without a key the app works
as before except that a question has to be given an easy/medium/hard level by hand.

On the first run the server prints the admin password once (username `admin`). To choose it yourself,
set `PAPER_DESK_ADMIN_PASSWORD` before the first run. Demo teachers `phys.a`, `maths.a`, `phys.b` use the
password `demo-pass-1`; delete or reset them before real use.

The page loads KaTeX (formulas) and fonts from public CDNs, so the browser needs internet. For an
offline lab, download KaTeX into `static/vendor/` and change the links in `index.html` and `print.html`.

## How it is organised

- **Workspace** = one subject for one batch, owned by one teacher (the admin assigns it).
  A teacher sees only their own workspaces; the admin sees counts and finalized papers, never questions.
- **Paper format** = one subject's part of a paper: sections, question types, counts, marks, negative
  marking, difficulty mix. The admin edits formats; JEE Main style, JEE Advanced style and a custom
  chapter test are included as starting points. Check them against the current official pattern.
- **Questions** support LaTeX between `$...$`. Types: single correct, multiple correct, numerical.
  Duplicate question text in one bank is rejected.
- **Difficulty** is easy, medium or hard. Choose it yourself, or leave it on "Auto (Gemini)" and the
  Gemini API reads the question and tags it (`difficulty_auto` records where a level came from).
  "Tag difficulties with AI" on the Questions tab tags a whole existing bank, and a CSV row with an
  empty difficulty column is tagged on import.

## Adding questions

"Add questions" opens with four choices: upload a PDF, capture a photo, import a CSV, or type one question.

- **PDF.** Typed or scanned, up to 40 MB and 400 pages. The server cuts it into groups of 3 pages and sends
  each group to Gemini, which copies out every complete question with its formulas as LaTeX, and suggests a
  topic (from this subject's topic list), a type and a difficulty. Gemini reads the page itself, so a typed
  PDF and a scan are handled the same way.
- **Photo.** On a phone the first button opens the camera. Pictures are shrunk to 1800 px in the browser
  before upload. One photo per page works best: flat, well lit, edges in view.
- **Review.** Everything lands on a review screen first, with the source pages beside it. The teacher fixes
  anything, fills in missing answers, and saves the ones they trust. Nothing enters the bank without that.
  A question is not pre-selected when the pages showed no answer, when no topic matched, or when it is
  already in the bank. Gemini is told never to solve a question to fill in an answer, so a missing answer
  stays empty for the teacher.
- **PYQ or your own.** Each upload is marked "my own questions" or "past-year paper (PYQ)" with an optional
  note such as "JEE Main 2023, 25 Jan, shift 1". The bank can be filtered by it.
- **Unfinished uploads** stay on the Add screen for 30 days: reading can be resumed ("Read the rest") and
  reviewing can be done in several sittings.

Limits to know about:

- **Figures are not stored yet.** A question that depends on a diagram is flagged "Has a figure". Check that
  the text still makes sense, or skip it. Figure support is the next piece of work.
- **Always check formulas and options.** Gemini can misread a scan; the review step exists for that.
- **Free tier.** Gemini's free tier has per-minute and per-day limits, and Google may use free-tier content to
  improve its products (check the current terms). When the per-minute limit is hit, the screen waits 30
  seconds and retries up to 4 times. Switching to a paid key later needs no code change.
- A request to Gemini can take up to two minutes. If you put a reverse proxy in front, raise its timeout.

## Where the questions live, and backups

The live store is the SQLite database (`data/paper_desk.db`): fast to query, one file, nothing to run.
GitHub is not used as the live store, because question states change with every paper and teachers edit at
the same time. Use it for backups and for loading past-year papers instead.

- `python3 tools/import_questions.py --list` shows workspace ids. `--workspace 3 --file pyq.csv --source pyq
  --ref "JEE Main 2019 to 2024"` loads a CSV (the same columns as the web import) into one workspace.
- `python3 tools/backup_export.py --out backups` writes `questions.json` and one CSV per workspace. Commit
  that folder to a **private** repository on a schedule (a cron job or Task Scheduler entry running the
  export, then `git add`, `git commit`, `git push`). The CSVs can be re-imported to restore a bank.
- Do not commit the database file or `data/uploads`: they hold password hashes and your unreviewed
  uploads. `.gitignore` covers both. If `data/paper_desk.db` is already in your repository, remove it
  with `git rm --cached data/paper_desk.db` and change the admin password.
- For a copy of the database file itself: `python3 tools/backup_export.py --db-copy /safe/place/paper_desk.db`.

## The rules the generator follows

1. **Balance.** Each section's questions are spread over the chosen topics by the priority the teacher
   gave each topic (equal priority means an even spread), and picked to match the easy/medium/hard
   numbers asked for in step 3. Those numbers start from the format's mix and can be changed per
   section; when a topic has no question of a level left, the nearest difficulty fills in and the
   draft says so. The same draw number on the same bank gives the same paper.
2. **No repeats.** A question joins the "used" list only when a paper is finalized (drafts use nothing).
   Used questions are not picked again until the fresh ones of that topic and question type run out.
   Then the round restarts: every question becomes fresh again except the ones in the paper being finalized.
3. **Replace.** "Replace this question" swaps in a seeded random question of the same topic and type,
   closest in difficulty, fresh ones first, then earlier-replaced ones, never used-up ones and never one
   already rejected in this paper. The rejected question is set aside.
4. **Coming back.** A set-aside question is skipped by normal selection. It returns to fresh after 3
   consecutive finalized papers on its topic in which the teacher requested no replacement. A paper
   that does include a replacement on that topic restarts the count.

## Printing

Open a paper, choose "Print question paper" or "Print with answer key", then use the browser's print
dialog and pick "Save as PDF". Formulas, numbering and page breaks are handled by the print page.

## Security notes

- Passwords are salted PBKDF2. Sessions are HttpOnly, SameSite=Lax cookies that expire after 12 hours.
- All changes require a JSON request, which blocks cross-site form posts.
- Run it behind HTTPS (a reverse proxy such as Caddy or nginx) and set `PAPER_DESK_SECURE=1` so the
  cookie is marked Secure. Bind to `0.0.0.0` only behind that proxy.
- There is no login rate limit beyond a short delay on wrong passwords.
- Back up `data/paper_desk.db` regularly. It holds every bank and paper.

## Files

    server.py       HTTP server and API
    engine.py       generation, no-repeat cycles, replace and finalize rules
    ai.py           Gemini calls: difficulty tagging and reading PDF pages and photos
    imports.py      uploads: PDF splitting, staging, review and save
    db.py           schema, passwords, default formats
    seed_demo.py    demo data
    static/         the screens (index.html, app.js, print.html, print.js, style.css)
    tools/          backup_export.py, import_questions.py
    tests/          python3 -m unittest discover tests

## Next

- Figures: crop diagrams from the pages, store them as image files and show them on papers.
- Word (.docx) uploads, and a switch of AI provider (Claude Haiku or another model) if the free tier is too tight.
- Paper history and usage stats, and an optional merge of subject sections into one full paper.
