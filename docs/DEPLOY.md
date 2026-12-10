# Deploying Paper Desk

One Linux server (a VPS), Caddy in front for HTTPS and the institutes' subdomains, Paper Desk as a systemd
service, secrets in `/etc/paperdesk/env`, and nightly backups copied off the machine. No billing, and no second
server.

```
visitor ──HTTPS──> Caddy :443 ──HTTP──> Paper Desk 127.0.0.1:8000 ──> /var/lib/paperdesk/data
                    (certificates,          (one process,                 control.db, library.db, syllabus.db,
                     sunrise.example.com)    reminders thread)             institutes/<code>/paper_desk.db + pictures
```

## 1. Before you start

- **A server:** Ubuntu 22.04 or 24.04. 1 CPU, 2 GB of memory and 40 GB of disk are plenty for dozens of
  institutes. You need SSH access as a user who can use `sudo`.
- **A domain**, for example `example.com`, with two DNS records pointing at the server's IP address:

  | Type | Name | Value |
  | --- | --- | --- |
  | A | `example.com` | the server's IPv4 address |
  | A | `*.example.com` | the same address (each institute is `<code>.example.com`) |

  Add matching AAAA records if the server has IPv6.
- **The firewall:** allow ports 22, 80 and 443 and nothing else, for example
  `sudo ufw allow OpenSSH && sudo ufw allow 80,443/tcp && sudo ufw enable`. The program itself listens only on
  127.0.0.1.

## 2. Install

```
git clone <your private repository> paperdesk && cd paperdesk
sudo bash deploy/install.sh example.com you@example.com
```

The script:

- installs Python, `python3-cryptography` (for web push), Pillow (for pictures) and Caddy, from Caddy's official
  package repository;
- creates the `paperdesk` system user, the code folder `/opt/paperdesk` (read-only for the service) and the data
  folder `/var/lib/paperdesk`;
- writes `/etc/paperdesk/env` from `deploy/env.example`, with your domain and new web push keys (it never
  overwrites an existing one);
- creates the data files and the owner account, and **prints the owner password once**;
- installs and starts `paperdesk.service` and the nightly `paperdesk-backup.timer`;
- installs the Caddy configuration and reloads Caddy.

Then:

1. Open `https://example.com/owner` and sign in as `owner` with the printed password. Change the password.
2. Create the first institute (for example the code `sunrise`) and pick its package: Full access, JEE (Main +
   Advanced), MHT CET or NEET. Its address is `https://sunrise.example.com`. The
   first visit to a new subdomain takes a few seconds while Caddy gets its certificate.
3. Fill in the rest of `/etc/paperdesk/env` (next section), then run `sudo systemctl restart paperdesk`.
4. Set up off-site backups (section 4) and run one: `sudo systemctl start paperdesk-backup`.

**Updating** to a new version: `git pull`, then run the same `install.sh` line again. The code is replaced; the
settings and data stay. Databases are migrated at start. Take a backup first:
`sudo systemctl start paperdesk-backup`.

## 3. Settings and secrets: `/etc/paperdesk/env`

The file belongs to root, is readable by the `paperdesk` group only (mode 640), and is never committed.
`deploy/env.example` lists every setting with comments. The ones to fill in:

| Setting | What for |
| --- | --- |
| `GEMINI_API_KEY` | AI difficulty tags, reading PDFs and photos. Empty turns AI off. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Web push reminders. Written by `install.sh`. Keep the keys: new keys make every phone subscribe again. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `SMTP_TLS` | E-mail reminders when push does not reach a person. |
| `PAPER_DESK_BACKUP_COPY` | The command that copies each backup off the machine (section 4). |

Set by `install.sh`, and normally left alone:

- `PAPER_DESK_DATA`
- `PAPER_DESK_BACKUP_DIR`
- `PAPER_DESK_DOMAIN`
- `PAPER_DESK_BASE_URL`
- `PAPER_DESK_SECURE=1` (Secure cookies)
- `PAPER_DESK_TRUST_PROXY=1` (rate limits use the visitor's address that Caddy passes on)

## 4. Backups

**Every night at 02:30 India time**, `paperdesk-backup.timer` runs `tools/backup.py`:

1. **Copy.** It copies every database (`control.db`, `library.db`, `syllabus.db` and each
   `institutes/<code>/paper_desk.db`) with SQLite's online backup API. The copy is consistent while the server
   keeps working. It then copies each institute's pictures and uploaded pages.
2. **Check.** It runs SQLite's integrity check on every copied database, and writes `manifest.json` with each
   file's SHA-256.
3. **Pack.** It packs everything into `/var/lib/paperdesk/backups/paperdesk-YYYYMMDD-HHMMSS.tar.gz` (mode 600:
   it holds password hashes and every question bank), then unpacks it again to verify it.
4. **Copy off.** It runs `PAPER_DESK_BACKUP_COPY` to copy the archive off the machine.
5. **Prune.** It keeps the newest archive of each of the last 14 days and of each of the last 8 weeks
   (`PAPER_DESK_BACKUP_KEEP=14,8`).

The run fails (`systemctl status paperdesk-backup`) when any step fails, including the copy off the machine. The
owner panel shows the last run, and warns when it failed, was not copied off, or is more than a day and a half
old.

**Copying off the machine: encrypted, with rclone.** A backup that stays on the server is lost with the server.
rclone copies to almost any storage (Backblaze B2, S3, Google Drive, another server over SFTP). Its "crypt" remote
encrypts the archive before it leaves.

```
sudo apt install rclone
sudo -u paperdesk HOME=/var/lib/paperdesk rclone config
#   1. a remote for the storage, for example "b2" (Backblaze B2: key ID and key from the B2 console)
#   2. a remote of type "crypt" named "offsite-crypt", wrapping b2:your-bucket/paperdesk, with a new password
#      (keep the crypt password somewhere safe outside this server: without it the copies cannot be read)
sudo nano /etc/paperdesk/env
#   PAPER_DESK_BACKUP_COPY=rclone copy {archive} offsite-crypt:
sudo systemctl start paperdesk-backup && systemctl status paperdesk-backup
```

Any other command works too. `{archive}` is replaced by the archive's path, and no shell is used. For example:
`rsync -a {archive} backup@other-host:paperdesk/`.

**Restore drill.** Do this once after setting up, and then every few months:

```
sudo -u paperdesk python3 /opt/paperdesk/tools/backup.py --verify /var/lib/paperdesk/backups/paperdesk-....tar.gz
# on a spare machine (or a scratch folder): restore everything and start a server on it
python3 tools/restore.py paperdesk-....tar.gz --data /tmp/drill/data
PAPER_DESK_DATA=/tmp/drill/data python3 server.py --port 8100
```

**Restoring on the server:**

```
sudo systemctl stop paperdesk
# everything (the current data is moved aside, not deleted):
sudo -u paperdesk python3 /opt/paperdesk/tools/restore.py ARCHIVE --data /var/lib/paperdesk/data --force
# or one institute only (its current folder is moved to data/before-restore/<code>-<time>):
sudo -u paperdesk python3 /opt/paperdesk/tools/restore.py ARCHIVE --data /var/lib/paperdesk/data --institute sunrise
sudo systemctl start paperdesk
```

## 5. Exporting one institute

```
cd /opt/paperdesk
# readable files to hand to the institute (no passwords): questions (JSON and CSV), pictures, papers, exams, people
sudo -u paperdesk python3 tools/export_institute.py --data /var/lib/paperdesk/data --institute sunrise --out /var/lib/paperdesk/sunrise-export.zip
# its database and files, to move it to another server (holds password hashes: keep private)
sudo -u paperdesk python3 tools/export_institute.py --data /var/lib/paperdesk/data --institute sunrise --full --out /var/lib/paperdesk/backups
```

To move an institute: create it in the new server's owner panel with the same code, then
`tools/restore.py ARCHIVE --institute sunrise` there (with the service stopped).

## 6. Rate limits

Counted in memory, per visitor address. Caddy passes the address on, and the server reads it because
`PAPER_DESK_TRUST_PROXY=1`. A request over a limit gets HTTP 429 with `Retry-After`. The screens show "Too many
requests. Please wait N seconds and try again."

| Limit | Default | Setting |
| --- | --- | --- |
| Sign-in attempts per address | 20 in 5 minutes | `PAPER_DESK_RATE_LOGIN_IP` |
| Sign-in attempts per institute and username, from anywhere | 10 in 15 minutes | `PAPER_DESK_RATE_LOGIN_USER` |
| Owner panel sign-ins per address | 10 in 15 minutes | `PAPER_DESK_RATE_OWNER_LOGIN_IP` |
| Uploads and AI calls per address | 60 a minute | `PAPER_DESK_RATE_UPLOAD_IP` |
| All API requests per address | 600 a minute | `PAPER_DESK_RATE_API_IP` |

The values are written `<requests>/<seconds>`. A coaching centre where many teachers share one internet address
may need a higher `PAPER_DESK_RATE_LOGIN_IP`.

## 7. Day to day

| Task | Command |
| --- | --- |
| Status | `systemctl status paperdesk caddy paperdesk-backup.timer` |
| Program log | `journalctl -u paperdesk -f` |
| Web log | `/var/log/caddy/paperdesk.log` |
| Health check (for an uptime monitor) | `https://example.com/api/health` gives `{"ok": true}` |
| Reminders | The server sends them every 15 minutes. `tools/send_reminders.py` does one pass by hand. |
| After changing settings | `sudo systemctl restart paperdesk` |

## 8. Security notes

- The service runs as `paperdesk`, without privileges, under systemd's sandbox:
  - it can write only to `/var/lib/paperdesk`;
  - the rest of the system is read-only;
  - `/home` is hidden;
  - no new privileges.
- The program listens on 127.0.0.1 only. Caddy is the only way in. The path Caddy uses to ask about certificates
  (`/api/internal/`) is closed to visitors in Caddy, and the program refuses it for forwarded requests too.
- HTTPS everywhere, with HSTS. Cookies are Secure, HttpOnly and SameSite=Lax, with no Domain attribute: an
  institute's cookie never goes to another subdomain.
- Secrets are only in `/etc/paperdesk/env`. The data and backups are owner-only (mode 600/700). Off-site copies
  are encrypted by rclone crypt before they leave.
- Keep Ubuntu updated: `sudo apt install unattended-upgrades`.

## 9. Not built

- **Payments.** As the brief says, there is no billing. Licences are extended by hand in the owner panel. To add
  Razorpay later:
  1. Add a webhook route that checks Razorpay's signature (`X-Razorpay-Signature`, HMAC-SHA256 with the webhook
     secret) on `payment.captured`.
  2. Map the payment to an institute and plan.
  3. Call the same licence extension the owner panel uses, recording it in the licence history.
- **More than one server.** Rate limits and reminders are in this one process.
- **Play Store packaging** (Trusted Web Activity or Capacitor).
