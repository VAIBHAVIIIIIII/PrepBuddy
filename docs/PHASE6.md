# Phase 6: print layouts, the first-page template, the answer key

## What changed

- **`printing.py`** (new): the institute's first-page template.
  - Stored as checked JSON in the institute file's `meta` table under `print_template`. Its fields:
    - institute name;
    - show logo;
    - usual duration;
    - usual layout (one or two columns);
    - first page on its own sheet;
    - general instructions (up to 4000 characters);
    - up to 8 extra lines.
  - Unknown keys are dropped, so maximum marks can never be stored; they are always added up from the paper.
  - A damaged template falls back to the defaults rather than breaking printing.
  - The logo is kept in a new `print_assets` table in the same file. It is checked and compressed like question
    pictures (PNG, JPEG or WebP; anything else, including SVG, is refused) and is at most 1 MB after compression.
- **Exams** get an optional `duration` (migrated on start). It shows on the exam page, is sent with the assembled
  paper, and appears on a subject paper made for that exam.
- **Routes.**

  | Route | Who | Read-only week |
  | --- | --- | --- |
  | `GET /api/print/template` | anyone signed in | allowed |
  | `GET /api/print/logo` | anyone signed in | allowed |
  | `PUT /api/admin/print/template` | admin | blocked |
  | `POST /api/admin/print/logo` | admin; the upload needs `X-Paper-Desk: 1` | blocked |
  | `DELETE /api/admin/print/logo` | admin | blocked |

  Exams take `duration` on create and change. The logo URL carries the time it was saved, so a new logo shows
  straight away even though it is cached for a day.
- **Print page** (`static/print.js`, `print.css`).
  - Options:
    - what to print: paper, paper and key, or key only (`key=0|1|only`);
    - layout: one column, or two columns with a rule between (`layout=one|two`, default from the template);
    - first page on or off;
    - first page on its own sheet;
    - solutions in the key.
  - What never splits across a column or a page: a question, a matrix table, a figure, a section heading with its
    first question, and a paragraph with its first question.
  - Subject headings of an assembled exam run across both columns.
  - Options are put one per row when they are long for the column.
  - The answer key is grouped by subject.
  - "Print" waits for the maths fonts.
  - The admin gets an "Edit the first page" link.
- **The first page** (`firstPageNode` in `common.js`, shared by the print page and the preview).
  - It shows: logo and institute name, exam name, date (written out), duration, maximum marks (summed), batch,
    subject or subjects, the extra lines, and the numbered general instructions.
  - On its own sheet it also has a table of the sections, with question numbers, counts, marks and the total.
- **Screens.**
  - Admin, Printing: the template form with logo upload and removal, and a live preview of a sample
    three-subject paper.
  - Exam dialog: duration.

**Dependencies.** None added.

## Tests

- 132 tests, all passing (`python3 -m unittest discover tests`). With `-I`: OK, 4 skipped, as before.
- New in `tests/test_printing.py` (7):
  - defaults and round trip, and max marks never stored;
  - the rules on layout, lines and lengths;
  - the damaged-template fallback;
  - the logo: compressed, bad files and SVG refused, the old logo kept on refusal, removal;
  - exam duration through create, change, the paper and the assembled paper.
- Over HTTP:
  - teachers can read the template but not change it or upload a logo;
  - the upload header is required;
  - another institute never sees the template or logo;
  - signed out gets 401;
  - in the read-only week printing works and changes are blocked;
  - the exam duration routes.
- `seed()` now saves a first-page template carrying the institute's marker, so the every-route isolation sweep
  covers the print routes.
- Browser check (Chrome):
  - Printing tab at 390 and 1366 px: no console errors and no sideways scroll, after fixing an overflow from the
    hidden file input.
  - The assembled exam and a teacher's paper with paragraphs and matrix questions, in both layouts. In print
    mode no question, heading group, paragraph start, matrix table or figure is split across columns. The key
    has one row per question. "Answer key only" prints no questions.
  - The teacher sees no edit link.
  - The PDFs were looked at page by page.

## Assumptions

1. Teachers can still print their own papers, as before. They use the institute's first page but cannot change it.
   The brief's "printing is admin-only" is read as "the admin prints the exam paper".
2. Duration: the exam's own if set, otherwise the template's usual duration. A subject paper made outside an exam
   uses the usual one. Date: the exam date; a paper without an exam gets a blank line.
3. The layout chosen on the print page is not saved. The template's usual layout is the starting choice each time.
4. The first page is one template per institute, not per exam.
5. Two columns rely on the browser's CSS columns, as the brief asks. Chrome and Edge were checked; Firefox and
   Safari also support the rules used (`break-inside: avoid`, `column-span: all`).
