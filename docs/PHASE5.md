# Phase 5: exam schedule, reminders, submission, assembly

## What changed

- **Schema** (institute file).
  - New tables:
    - `exams`: name, a date in Asia/Kolkata, batch, paper format.
    - `exam_sections`: exam, subject workspace, position, the submitted paper, and when.
    - `notifications`: the in-app list.
    - `reminder_log`: `UNIQUE (exam_id, user_id, kind)`.
    - `push_subscriptions`.
  - New columns:
    - `papers.exam_section_id`;
    - `users.email`.
  - Older files are migrated on start.
- **`exams.py`.**
  - Create, change and delete exams. Sections must be workspaces of the exam's batch. A submitted section cannot be
    removed. Moving the date clears that exam's reminder log.
  - A paper made for a section always uses the exam's format, whatever the request says.
  - Finalizing the paper submits it. Only one paper is accepted per section, so a second draft is refused at
    finalize, and so is a new paper for a submitted section.
  - The admin can return a section with a note.
  - Progress for the admin, and "my exams" for teachers.
  - `assembled()` builds the full paper from the finalized section papers, in the chosen subject order:
    - each section carries its subject;
    - the screens print a heading per subject and number questions straight through;
    - there is one answer key;
    - paragraphs and matrix questions are kept whole;
    - PYQ library items are hidden when the licence is not active.
  - The admin can reorder the subjects.
- **Reminders** (`run_reminders`, `reminder_pass`).
  - Schedule:
    - **7d**: when the exam is 2 to 7 days away;
    - **1d**: 1 day away, or the day itself if the day before was missed;
    - nothing before 08:00 IST or after the exam.
  - Who gets them: teachers with missing sections get one reminder each per exam; each admin gets a summary listing
    what is missing.
  - Sent once:
    1. The log row and the in-app note are written in one transaction before anything else.
    2. Push or e-mail is sent after that.
    3. The channels used are recorded on the log row.
    - A second run finds the row and sends nothing.
  - The server runs a pass every 15 minutes in a background thread (`PAPER_DESK_REMINDER_MINUTES`, 0 = off).
    `tools/send_reminders.py` does the same from cron. Only institutes with an active licence are included.
- **Channels** (`notify.py`, `webpush.py`).
  - In-app always.
  - Web push: VAPID ES256 and RFC 8291 aes128gcm. It is checked against the RFC's own test vector, and the JWT
    signature is verified in the tests.
    - A subscription that is gone (404/410) is deleted.
    - A subscription that fails 5 times in a row is dropped.
  - E-mail by SMTP when no push got through and the person has an address.
  - Subscriptions are accepted only for https push-service hosts (Google, Mozilla, Apple, Microsoft), so the
    server can't be made to call other addresses.
- **Routes.**
  - Admin:
    - `GET/POST /api/admin/exams`;
    - `GET/PUT/DELETE /api/admin/exams/<id>`;
    - `POST .../order`;
    - `POST .../sections/<sid>/return`;
    - `GET .../paper` (409 until everything is in);
    - `PUT /api/admin/users/<id>` (e-mail).
  - Teacher:
    - `GET /api/my/exams`;
    - `exam_section_id` on generate.
  - Everyone:
    - `GET /api/notifications`;
    - `POST /api/notifications/read`;
    - `GET /api/push/key`;
    - `POST /api/push/subscribe|unsubscribe`;
    - `/api/me` now includes the unread count.
  - Marking notes read and managing push work in the read-only week. Exam changes do not.
  - Deleting a format, batch or workspace that an exam uses is refused with a message. Before, this was a 500, found
    by the isolation sweep.
- **Screens.**
  - Notifications button with an unread count.
  - "Your exams" on the teacher start page.
  - "For exam" on Make a paper, which locks the format.
  - Exam banners on the paper and in the finalize dialog.
  - Admin Exams tab: list with progress, new/change dialog with section order, exam page with progress, return,
    reorder and "Open the full paper".
  - The assembled paper view with subject headings.
  - Printing with `?exam=<id>`.
  - E-mail addresses under People.
- **Tools.**
  - `tools/send_reminders.py`
  - `tools/vapid_keys.py`

**Dependencies.** No pip packages. Web push uses `cryptography`, taken from the Ubuntu package
`python3-cryptography`, which is already installed here. It is optional: without it, push is off and everything else
works. E-mail uses the standard library `smtplib`.

## Tests

- 125 tests, all passing: `python3 -m unittest discover tests`. With `-I`: OK, 4 skipped (as before).
- New in `tests/test_exams.py` (16):
  - exam rules;
  - submit by finalize with the exam's format;
  - one paper per section;
  - returning a section;
  - assembly: order, continuous numbering, key, total marks, reordering, paragraphs and matrix whole;
  - reminders:
    - 7 days, then the day before;
    - once each and never twice;
    - not before 08:00 and not after the exam;
    - submitted teachers are skipped;
    - the admin summary;
    - catching up a missed day;
    - a moved date gets new reminders;
  - channels push → e-mail → in-app only;
  - the RFC 8291 vector;
  - the VAPID signature;
  - the push-host allowlist;
  - gone subscriptions;
  - over HTTP: role checks, admins never see drafts, the assembled paper, per-person notifications, the read-only week,
    and push routes;
  - `reminder_pass` skips institutes in the read-only week and sends once.
- `seed()` in `tests/test_institutes.py` now adds an exam and a notification carrying the institute's marker. The
  every-route isolation sweep therefore covers the new routes too.
- Browser check (Chrome, 390 and 1366 px), with no console errors and no sideways scrolling, covering:
  - the admin creates an exam and orders its sections;
  - two teachers each make and finalize their exam paper from "Your exams";
  - the admin sees 2 of 2 in, and the notifications;
  - the full paper: Mathematics then Physics, numbered 1 to 50 straight through;
  - the printed key has one row per question.

## Assumptions

1. One exam = one batch, one paper format shared by every subject, and one section per subject workspace of that
   batch. A workspace is one subject for one batch, so there are no duplicate subjects.
2. "7 days before": the reminder goes out on the first run during the 7 days before the exam, so an exam set 3 days
   ahead is reminded at once. "The day before": also sent on the exam day if the day before was missed. Reminders
   wait until 08:00 IST.
3. Reminders go only to institutes whose licence is active. In the read-only week nobody can make papers.
4. Push gets one try per reminder. If no push service accepts it, e-mail is used, if an address is set. The in-app
   note is always there.
5. A returned section's old paper stays finalized, and its questions stay used. The teacher makes a new paper.
6. Deleting an exam keeps the teachers' papers. Only their link to the exam goes.
7. The full paper is offered only when every section is in, as the brief says. Each subject's own paper can be
   viewed earlier from the exam page.
8. Browser-side push (service worker, permission prompt, subscription) is part of the PWA phase (7). This phase
   ships the server side and its routes, tested with the RFC vectors and a stubbed push service. Real delivery to
   Android and iOS will be tested in phase 7, which needs HTTPS.
