# Phase 2: master syllabus, topics by exam, topic matching and Unsorted

## What changed

- **Master syllabus** (`syllabus/*.txt`, 178 topics in 4 subjects). Each topic gives its chapter, class, the
  exams that include it and its keywords. The sources are in `syllabus/SOURCES.md`: JEE Main 2027 (NTA), JEE
  Advanced 2026 (IIT Roorkee; archived copy because jeeadv.ac.in now shows the 2027 site), NEET (UG) 2026
  (NMC/NTA), MHT CET 2026 (State CET Cell). `syllabus.py` parses the files and builds `data/syllabus.db` at
  start-up, rebuilding it only when the files change. Topic ids are stable: `subject.chapter.topic`, and an
  `{old.id}` override keeps questions attached after a rename.
- **Institute topics follow the licence.** `subjects.master_key`; `topics.kind` (master, custom or unsorted),
  `master_key`, `chapter`, `exams`, `active` and `pos`; `questions.topic_auto` and `topic_confidence`; and a `meta`
  table. Every request runs `syllabus.ensure_synced`, which costs nothing unless the exams or the syllabus changed.
  When the owner changes an institute's exams, the next request applies them:
  - topics of a new exam are added;
  - topics of a dropped exam are kept for their questions but can no longer be chosen.
  An existing subject named Physics, Chemistry, Maths/Mathematics or Biology is linked to the master subject, and
  an old topic with exactly a syllabus topic's name becomes that topic.
- **Rules.**
  - Admins can add, rename and delete only custom topics; syllabus and Unsorted topics return 403.
    "Add subject" is gone, because subjects come from the exams.
  - New questions can only use active topics.
  - The generator refuses Unsorted and inactive topics.
- **Matching** (`syllabus.match` / `tag_questions`).
  - Keywords: stemmed tokens weighted by idf, a phrase bonus, length normalisation.
  - Confidence = strength × clear lead over the runner-up. At 0.8 or above the topic is set.
  - Otherwise one text-only Gemini call (`ai.pick_topics`, at most 20 questions per call) picks from the fixed id
    list. Ids that are not on the list are dropped; an answer below 0.8 is not used.
  - Otherwise the question goes to Unsorted, with up to 3 suggestions.
- **Where matching is used.**
  - CSV import: the topic column is now optional, and an unknown topic goes to Unsorted instead of rejecting
    the row.
  - PDF/photo import: questions whose suggested topic is not on the list. A paragraph is matched as one unit.
  - The teacher's "Sort automatically": Unsorted, or a custom topic's questions.
- **Screens.**
  - Topic pickers grouped by chapter.
  - Bank: Unsorted banner with count, "Show them", "Sort automatically", one-tap suggestion buttons and a full
    picker under each unsorted question, and "Topic: matched/Gemini" chips.
  - Make a paper: topics grouped by chapter with a whole-chapter checkbox; chapters with no questions are folded
    away.
  - Admin: read-only syllabus per subject with exam chips, and custom topics with a chapter.
  - Review screen: "Topic not sure: check it".
- **New routes:**
  - `POST /api/ws/<id>/questions/topic` (move; paragraphs move whole)
  - `GET /api/ws/<id>/topic-suggestions`
  - `POST /api/ws/<id>/sort` (counted as `topic_sorts`)
  - `PUT /api/admin/topics/<id>` (custom only)
  - The Phase 1 isolation sweep covers them automatically.
- `seed_demo.py` puts the demo questions under syllabus topics.

## Tests

73 tests pass with `python3 -m unittest discover tests`; under `python3 -I` the 2 pypdf tests are skipped. There
are 19 new tests in `tests/test_syllabus.py`:
- the list parses and every topic has exams and keywords;
- bad lines are refused;
- the master table is rebuilt only on change;
- sync by entitlement (add, re-run, drop, add NEET);
- old names are adopted and custom topics kept;
- exam changes reach the institute over HTTP;
- the matcher on 58 hand-labelled questions (`tests/topic_samples.py`): 57 right, none wrongly auto-assigned;
- vague text is never confident;
- Gemini fallback (mocked): only the uncertain question is sent, and off-list ids and low confidence are refused;
- Gemini errors fall back to Unsorted;
- the generator refuses Unsorted and inactive topics;
- CSV without topics;
- auto sort and manual sort;
- paragraphs move whole;
- admins cannot change master topics;
- sorting routes stay inside the institute.

The browser check (Playwright with Chrome, at 390 px and 1366 px) covered:
- bank with Unsorted banner, suggestions and a move;
- Make a paper by chapter, including the whole-chapter box;
- grouped picker in the add form;
- admin syllabus view.

It found no console errors and no sideways scrolling.

## Assumptions (please check)

1. **MHT CET Std XII tags are from memory, not a fetched document.** The CET document names only the Std XI
   chapters; for Std XII it says "whole SCERT syllabus". See the list in `syllabus/SOURCES.md` and check it
   against the Balbharati Std XII textbooks.
2. The topic level is the grain teachers pick in papers (about 30–60 per subject), not every syllabus sub-point.
   Keywords after `+` in the files are extra matching words, not syllabus text.
3. The thresholds (auto at 0.8, suggestions from a score of 3) are tuned on 58 sample questions. Real banks may
   want them adjusted; they are constants at the top of `syllabus.py`.
4. When an exam is dropped, its topics and questions stay, read-only for picking; nothing is deleted.
5. Subjects not in any of the institute's exams (for example an old custom subject) keep working as custom
   subjects. Old custom topics in a syllabus subject can be re-sorted into syllabus topics with
   `POST /api/ws/<id>/sort {"topic_id": ...}` (only confident matches move). The screen's button sorts only
   Unsorted for now.
6. Gemini sees only question text for topic picking, at most 20 questions per call, and only for questions the
   keywords could not settle.
7. Biology is one subject (Botany and Zoology are aliases), as NEET and MHT CET set it.
