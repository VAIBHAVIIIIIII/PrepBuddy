# Phase 3: the shared PYQ library

## What changed

- **`data/library.db`**: past-year questions and paragraphs for every institute. Each question has a subject, a
  master topic key, an exam bitmask (JEE_MAIN 1, JEE_ADV 2, MHT_CET 4, NEET 8), the type, difficulty, text,
  options, answer, solution, matrix columns, a figure file name, a source note and a year.
  - Figures live in `data/library/figures/<content hash>.jpg`.
  - The file uses a rollback journal, not WAL, so that it can be attached read-only without `-wal`/`-shm` files.
- **Read-only attach.** `db.connect` now opens a URI connection (`file:<quoted path>`). Each API request runs
  `library.attach(conn)`, which attaches the library as `lib` with `?mode=ro`; a write to `lib.*` fails. Nothing
  else changes for the institute's own tables, because unqualified names still mean `main`.
- **Never copied.**
  - `paper_items` was rebuilt with `source_kind` ('own' or 'library') and `lib_qid`, so `question_id` is now
    optional. A CHECK ensures exactly one of `question_id` and `lib_qid` is set. The migration keeps every row and
    its id.
  - `papers.use_library` records that the teacher chose the library.
  - `paper_replacements.old_kind`/`new_kind` record which kind each replaced question was.
  - `library_usage(workspace_id, lib_qid, status, aside_count, times_used)` holds each batch's state; no row means
    fresh.
- **Engine.** Inside the generator, a question is a signed reference: positive for the bank, negative for the
  library (paragraphs the same way). That keeps the existing rules unchanged for both kinds:
  - fresh questions first, then the round restarts (one round per topic and type, covering bank and library
    together);
  - the difficulty mix and topic priorities;
  - replace: fresh first, then set-aside, never a rejected one;
  - set-aside questions return after 3 papers;
  - paragraphs move as whole units.

  Two extra rules:
  - Library questions are offered only for master topics, the institute's exams, and papers that chose the library.
  - A library question whose text is already in the teacher's bank is skipped.
  - `paper_detail` reads library items from `lib` and gives every item a `figure_url`.
  - If the library file goes missing, a paper still opens, with a placeholder text, but cannot be finalized.
- **Server.**
  - `GET /api/ws/<id>/library` lets a teacher browse library questions with their state in that workspace. It
    needs an active licence.
  - `/api/ws/<id>/stats` gains library counts per topic.
  - Generate takes `library: true`; replace uses the institute's exams at that moment.
  - `GET /api/library/figures/q<id>|p<id>`:
    - a teacher with an active licence gets figures of the institute's exams;
    - otherwise the figure must be on one of the teacher's papers;
    - admins only get figures on finalized papers.
  - `GET /api/owner/library` returns counts by subject and exam, never question text.
- **Screens.**
  - A "PYQ library" workspace tab (filters, answers on demand, state chips).
  - "Also use the PYQ library" on Make a paper, with the counts per topic.
  - A "PYQ library: <source>" chip on paper questions.
  - A library card in the owner panel.
  - The paper view and print use `figure_url`.
- **Owner loader:** `tools/library_load.py` (CSV or JSON, `--figures`, `--summary`).
  - Every question is validated with the same checks as the bank (`engine.clean_fields`, split out of
    `clean_question`).
  - Topics are given by id, by name or as "Chapter / Topic". When empty, keywords match the topic, and rows the
    matcher is not sure about are refused.
  - Rows whose topic is not in the current syllabus of their exams are refused.
  - Duplicates widen the question's exam list instead of being added twice.
  - Each entry is its own transaction, so a bad paragraph leaves nothing behind.
- `figures.prepare_image` was split out of `store_figure` so the loader can reuse the image checks.

## Tests

87 tests pass with `python3 -m unittest discover tests`; under `python3 -I` the 2 pypdf tests are skipped. There
are 14 new tests in `tests/test_library.py`:
- the loader: ids, names, matching, refusals, duplicates widening exams, all-or-nothing paragraphs, figures
  stored by content, path traversal refused;
- writes to `lib` fail;
- references only, nothing copied into the bank;
- entitlements;
- one no-repeat round shared by bank and library;
- replace across bank and library;
- a bank-only paper never takes a library replacement;
- a bank copy of a library question is not drawn twice;
- library paragraphs;
- a missing library file;
- over HTTP: stats, browse, generate, replace, finalize, a used filter, figure entitlement across two
  institutes, read-only week;
- the owner sees counts only.

The Phase 1 isolation sweep now also calls the library routes.

The browser check (Chrome, 390 px and 1366 px) covered the library tab with a figure, Make a paper with the
library switched on, a draft mixing bank and library questions, the print page with the answer key, and the owner
library card. It found no console errors, no failed figure requests and no sideways scrolling. The sample library
used for it was synthetic and lives only in the scratch data folder.

## Assumptions (please check)

1. **No real PYQs are loaded.** The library starts empty; the owner loads questions with
   `tools/library_load.py`. Make sure you have the right to use whatever you load. Official NTA papers are public,
   but coaching-material versions may be copyrighted.
2. **State is kept per workspace (one subject for one batch)**, like the bank, so two batches can each use the
   same PYQ once.
3. **The library is opt-in per paper.** The checkbox on "Make a paper" is on by default when the library has
   questions for that workspace, and the choice is remembered until the page is reloaded.
4. **A library question counts for an exam if it appeared in that exam's paper.** It is offered only if its
   syllabus topic is active for the institute.
5. **Admins see library questions only inside finalized papers.** This matches the rule for the bank.
6. **Entitlements are checked again on every replace.** A dropped exam no longer supplies replacements, but its
   questions already in papers stay there.
7. **The library is loaded only by the owner, on the server.** There is no upload screen for it yet. `--summary`
   and the owner panel show the counts.
8. **Backups of `library.db` and `data/library/figures/` come with the Phase 8 nightly backups.** Until then, copy
   them with the rest of `data/`.
