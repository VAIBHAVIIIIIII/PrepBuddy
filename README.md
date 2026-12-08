# Paper Desk

A web app for a JEE coaching institute. Each subject teacher keeps a private question bank for their
batch, picks topics and a paper format, and Paper Desk builds a balanced paper that avoids repeating
questions. Phase 1 of the plan: workspaces and logins, question bank, paper formats, generator with the
no-repeat rule, replace-a-question, print/PDF export. PDF/Word extraction is Phase 2.

## Run it

Needs Python 3.9 or newer. No packages to install.

    export GEMINI_API_KEY=... # optional: turns on Gemini difficulty tagging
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
    ai.py           Gemini difficulty tagging (basic generateContent call)
    db.py           schema, passwords, default formats
    seed_demo.py    demo data
    static/         the screens (index.html, app.js, print.html, print.js, style.css)
    tests/          python3 -m unittest discover tests

## Next phases

- Phase 2: upload PDF/Word (typed or scanned), AI reads each page, suggests topic and difficulty, teacher
  reviews and approves before questions enter the bank.
- Phase 3: paper history and usage stats, optional merge of subject sections into one full paper.
