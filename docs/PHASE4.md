# Phase 4: solutions, imports without AI, answer keys

## What changed

- **Solutions everywhere.**
  - Each question can have a solution (text) and a **solution picture**: the new column
    `questions.solution_figure_id`.
  - Solutions are shown only to the teacher (bank, paper view with "Show answers") and on the printed answer key
    ("Include solutions in the key"). They never appear on the question paper.
  - Library questions gain `solution_figure` and `shift`.
  - Export, CSV re-import and restore carry the solution picture and the unverified flag, using the new CSV columns
    `solution_figure` and `solution_unverified`.
  - The figure clean-up knows about solution pictures, both saved and waiting in review.
- **No silent AI solutions.**
  - `questions.solution_ai = 1` marks a Gemini draft the teacher has not checked.
  - A draft is made only by the "Draft with Gemini" button, through `POST /api/ws/<id>/solution-draft` (text only,
    counted as `ai_drafts`). The draft is returned, never saved by itself.
  - The form, bank, paper view and printed key label it "AI draft, unverified". The label goes away only when the
    teacher ticks "I checked this solution". A flag without a solution text is ignored.
- **`parsers.py`: typed sources read with code (standard library only).**
  - What it reads:
    - question numbering in several styles (the most consistent one wins, and restarts start new sections);
    - four kinds of option labels, inline or one per line;
    - `Ans`/`Sol` lines, Column I/II matrix questions, paragraph blocks, and single or multiple correct taken from
      section instructions.
  - Answer keys:
    - It finds answer keys (headings, "1. (b) 2. (c)" lines, `Q.No / Ans` tables, matrix keys like
      `8. A-Q,S; B-P,R`) and solutions sections.
    - It matches them **by question number**, section by section when the counts agree, otherwise only numbers that
      occur once. A printed answer always wins over the key.
    - It reports what was matched and what could not be placed.
  - `.docx` is read from `word/document.xml` with `zipfile`:
    - list numbering, equations as LaTeX, super/subscripts, tables and sdt blocks;
    - pictures: PNG, JPEG, GIF and WebP are used, while EMF/WMF are skipped and counted.
- **Imports (`imports.py`).**
  - `import_batches` gains:
    - `reader`: `auto`, `text` or `ai`;
    - `answer_key`: entries Gemini saw;
    - `report`;
    - `kind` 'docx' (the table is rebuilt so its CHECK allows it, keeping ids and staged rows).
  - **Typed PDF.** A PDF where at least 70% of pages have a real text layer is parsed with code. Everything is
    staged at once and all page groups are marked done. If too few questions are found, or the teacher ticks "Read
    with Gemini", Gemini reads the pages.
  - **Scanned PDF and photos.** Gemini reads each group once (vision). It now also returns each question's printed
    number and any answer-key entries. Those fill empty answers and solutions by number across the whole upload,
    and printed ones are kept.
  - **Topics** of code-read questions: keywords first, then text-only Gemini batches (unchanged), else Unsorted.
    Difficulty starts at medium, without AI.
  - **CSV.** An empty difficulty is now medium (no Gemini); `auto` still asks Gemini.
- **Screens.**
  - "Upload a PDF or Word file" card, which works without a Gemini key for typed files.
  - A reading report on the review screen.
  - Chips: "Q. n", "Answer from the answer key", "Solution from the solutions section".
  - Solution picture controls in the question form, paragraph questions and review.
  - The draft button, unverified chips, and solution pictures in the paper view and printed key.
- **Phase 3 gaps closed.**
  - The library has a `shift` field: loader `--shift` or a `shift` column, shown as a chip and in a paper's source
    note.
  - Library questions are **hidden when the licence is not active**. `paper_detail(..., library_visible=False)`
    replaces their text, options, answer, solution and figures with a placeholder, in old papers too, and the
    paper shows a banner. `/api/library/figures/...` now needs an active licence for everyone; `s<id>` serves a
    library solution picture.
  - An older `library.db` still attaches: new columns are read through `library.col`, and the loader adds them.

No new dependencies. The tests use reportlab (already installed) to make a typed PDF, and skip when it is missing.

## Tests

- 109 tests, all passing: `python3 -m unittest discover tests`. With `-I`: OK, 4 skipped (pypdf/reportlab hidden).
- New tests are in `tests/test_solutions.py` (22), built from `tests/docx_samples.py`. They cover:
  - the parser rules;
  - answer key and solutions by number, a printed answer winning, an ambiguous key not used, and nothing invented;
  - docx numbering, equations and pictures;
  - typed PDF read without vision, and the forced-Gemini option;
  - docx figures and solution pictures surviving the clean-up;
  - CSV without Gemini;
  - a scanned answer key on a later page;
  - the unverified flag;
  - solution pictures belonging to the workspace;
  - export/restore;
  - library shift, solution picture and hiding;
  - older library files;
  - over HTTP: the draft route (JSON only, own workspace, blocked when read-only), docx upload (needs `X-Paper-Desk`),
    and cross-institute access.
- `tests/test_library.py` now expects library items to be hidden in read-only papers, and library figures to stop
  even for a matching exam.
- The isolation sweep in `tests/test_institutes.py` covers the new routes, and seeded data now includes a solution
  picture.
- Browser check (Chrome, 390 px and 1366 px) found no console errors and no sideways scrolling on:
  - the upload card;
  - Word and typed PDF review, with the report, key chips and solution pictures;
  - the question form;
  - the bank and edit dialog with the unverified label;
  - the paper view with solutions;
  - the printed key with solutions.

## Assumptions

1. "Typed" means a usable text layer on at least 70% of pages (40 or more letters, not garbled). An OCR'd scan
   counts as typed, and goes to Gemini if the code finds too few questions (fewer than one per 3 pages).
2. The code reads common Indian coaching layouts. Unusual layouts (two-column PDFs whose text layer interleaves
   columns, questions without numbers) are better read with the "Read with Gemini" tick box. The review step
   catches the rest.
3. Code-read questions start at medium difficulty: the brief allows Gemini only for topics on typed sources.
   `auto` in a CSV is an explicit teacher choice and still uses Gemini for difficulty.
4. A key entry is applied only when its question number points at exactly one question. Otherwise it is reported,
   not guessed.
5. A picture inside a paragraph's own text (not a question) from a Word file is not attached automatically. The
   review screen lets the teacher attach it.
6. Only the first picture of a question becomes its figure, and only the first picture in a solution becomes the
   solution picture. Extra pictures are flagged.
7. Old `.doc` files are not supported: the screen asks for `.docx`.
8. Library content is hidden whenever the licence is not "active", for teachers and admins alike. The bank's own
   questions stay visible in the read-only week as before.
9. The solution-draft button sends only the question's text, options and columns (no figure), and counts as one
   `ai_drafts` use.
