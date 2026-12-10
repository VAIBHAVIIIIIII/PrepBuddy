# Phase 7: the installable app, phone sign-in, push, phone-first teacher screens

## What changed

- **Installable app (PWA).**
  - Files:
    - `static/manifest.webmanifest`: standalone, scope `/`, theme colours, 192/512 icons and a maskable icon;
    - an Apple touch icon;
    - iOS meta tags in `index.html`.
  - The icons in `static/icons/` were drawn from `icon.svg` with Pillow.
  - Install:
    - Android: the browser's install prompt is caught and offered as "Install the app" under Account;
    - iPhone: "Share, then Add to Home Screen" instructions are shown instead.
- **Service worker** (`static/sw.js`).
  - What it does:
    - It caches only the static shell: `/`, `app.js`, `common.js`, `style.css`, the icons and the manifest.
    - It returns early for every `/api/` request, so API answers are never cached.
    - The print and owner pages, fonts and KaTeX are left alone.
    - The page itself is fetched from the network first and served from the cache when offline. Shell files come
      from the cache first.
  - Versioning:
    - The server writes a hash of the shell files into `sw.js`, so any change makes a new cache and removes the old.
    - The page reloads once when a new version takes over.
  - It also shows push notifications and opens the app's own link when one is tapped. Links to other sites are
    ignored.
  - `api()` now asks for `cache: 'no-store'`, so data is always fresh.
- **Keep me signed in** (`devices.py`, a `devices` table, `sessions.device_id`).
  - The cookie:
    - The tick box at sign-in gives the device an HttpOnly cookie `did` = `<institute>.<id>.<secret>`.
    - The cookie lasts 60 days, and the device is accepted for up to 60 days without use.
    - Only a SHA-256 hash of the secret is stored. Secrets are compared in constant time.
  - Rotation and reuse:
    - When the 12-hour session is gone, the device cookie starts a new session and gets a new secret.
    - The swap only happens if nobody swapped it first, so phone requests fired at once never get two new secrets.
    - A replaced secret is still let through for 2 minutes, for requests already on their way.
    - A replaced secret that comes back later means the cookie was copied: the device and its sessions end.
  - Limits:
    - The cookie only counts in its own institute, and on its own subdomain.
    - At most 10 devices per person; the oldest go.
    - File answers (pictures, logo, exports) carry the new cookies too.
  - Signing devices out:
    - Signing out forgets the device.
    - A new password signs out every other device.
    - An admin resetting a password, or the owner resetting an admin's password, signs out all devices.
- **Routes.**

  | Route | Who | Read-only week |
  | --- | --- | --- |
  | `GET /api/my/devices` | everyone | allowed |
  | `DELETE /api/my/devices/<id>` | everyone | allowed |
  | `GET /api/admin/users/<id>/devices` | admin | allowed |
  | `DELETE /api/admin/users/<id>/devices` (all) | admin | allowed |
  | `DELETE /api/admin/users/<id>/devices/<did>` | admin | allowed |
  | `GET /api/ws/<id>/paper-counts` | teacher | allowed |

  - `paper-counts` is for Make a paper: counts per topic, type, state and level, plus the library's. It has no
    question text, no tagging count and no AI status.
  - The admin overview gives each person's device count.
  - The CSP adds `worker-src 'self'; manifest-src 'self'`.
- **Screens.**
  - The header's "Change password" became **Account**, which holds:
    - installing the app;
    - reminders on this device (turn web push on or off, with the reason when it can't be used);
    - devices that stay signed in;
    - the password change.
  - Sign-in has "Keep me signed in on this device". It is ticked by default in the installed app.
  - People has a "Signed-in devices" column, with a dialog to sign devices out one at a time or all at once.
  - **Workspace Home** is now the default tab. It shows Make paper, Add questions (camera, PDF, Word, typed),
    View bank and Papers, then this workspace's exams with "Make paper", then the latest reminders.
  - The start page lists workspaces as cards instead of a wide table.
  - The bank:
    - loads only on "View bank";
    - pages 30 at a time;
    - debounces the search;
    - drops a reply that arrives after a newer filter.
  - Make a paper uses `paper-counts`.
  - Phones (below 700 px):
    - print buttons are hidden;
    - the tabs scroll sideways;
    - touch targets are at least 40 px;
    - the top bar is compact;
    - safe-area padding is added;
    - form controls never run past the screen.

**Dependencies.** None added. Pillow, already used for pictures, drew the icons once; it isn't needed to run.

## Tests

- 142 tests, all passing (`python3 -m unittest discover tests`). With `-I`: OK, 4 skipped, as before.
- `tests/test_mobile.py` (8):
  - rotation, the grace period and theft detection;
  - expiry, signing out and the 10-device limit;
  - device names;
  - over HTTP:
    - signed in again after the session ends, with the cookie rotated;
    - a copied cookie is caught and both copies end;
    - a password change keeps this device and ends the others;
    - the cookie is refused in another institute and on another subdomain;
    - signing out forgets the device;
    - admin listing and revoking, also in the read-only week;
    - teachers cannot use the admin routes, nor sign out someone else's device;
    - a picture starting the session carries the new cookies;
  - the counts endpoint carries no text and is for teachers only;
  - the manifest, icons, service worker version and its API rule, and the CSP.
- `tests/test_scale.py` (2) builds 100,000 questions in 5 workspaces. Through a recording connection, it runs:
  - the bank page with 7 different filters, including text search and a deep offset;
  - the Make paper counts, drawing a full paper, and finalizing it.

  Every statement on `questions` must use an index; a plain `SCAN questions` fails the test. Time limits: 3 s for
  the bank and 5 s for the rest. Both run in about 1.5 s here. A sanity run confirmed the check does flag a real
  full scan.
- `seed()` adds a remembered device named with the institute's marker, so the isolation sweep covers the device
  routes.
- Browser check, headless Chrome as an Android phone at 360 and 430 px:
  - sign in with "keep me signed in";
  - the service worker is active;
  - the start page, workspace Home, Add questions with the camera input, and the bank (4 typed letters gave 1
    request);
  - Make paper for an exam through the counts endpoint, then replace a question, finalize and see it submitted;
  - no print buttons;
  - Account shows this device;
  - after deleting the session cookie, the device signed in again by itself;
  - the cache held only the 10 shell files and nothing under `/api/`;
  - offline, the app still opens;
  - no console errors and no sideways scrolling.

  The Phase 5 and 6 checks were run again. The phone run of the Phase 5 check now finds the print buttons hidden,
  which is intended.

## Not tested here: needs real phones and HTTPS

Headless Chrome refuses push subscriptions because it has no Google push service. The server side was tested in
Phase 5 against the RFC 8291 vectors. On the deployed HTTPS site, test:

1. **Android, Chrome.** Install from Account. Open the installed app, then Account, then "Turn on notifications".
   Then run `python3 tools/send_reminders.py`, with an exam 1 to 7 days away and the section not submitted. The
   notification should arrive; tapping it should open the app.
2. **iPhone, iOS 16.4 or later.** In Safari: Share, then "Add to Home Screen". Open it from the home screen, then
   Account, then "Turn on notifications". Run the same reminder.
3. On both: tick "Keep me signed in", leave the phone for more than 12 hours, and open the app; it should still be
   signed in. Sign the device out from the admin's People page; the phone should ask for the password on its next
   request.

## Assumptions

1. "Keep me signed in" is offered to everyone, teachers and admins. The admin can sign out anyone's devices. Each
   person sees their own under Account.
2. Device lifetime: 60 days without use. Use keeps it alive (there is no fixed maximum), and it can always be
   signed out. 10 devices per person at most.
3. A password change keeps the device it was made on, and signs out the others.
4. Printing is hidden below 700 px and in the installed app, for admins too. Printing is done on a laptop browser.
5. Offline means the app opens and shows its screens' frame. Nothing works without the network, because no data is
   cached on purpose.
6. A Trusted Web Activity needs `/.well-known/assetlinks.json` with the Play signing key. That belongs to the Play
   Store step, which the brief says not to build now.
