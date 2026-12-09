# Deploy Paper Desk

The app is one Python process (standard library + `pypdf`) with a SQLite file. A host must give it
two things: a port to listen on, and a disk that keeps `/data` between restarts.

## What the app reads from the environment

| Variable | What it does | Default |
| --- | --- | --- |
| `PORT` | Port to listen on | 8000 |
| `HOST` | Address to bind | 127.0.0.1 |
| `PAPER_DESK_DB` | Database file | `data/paper_desk.db` |
| `PAPER_DESK_UPLOADS` | Folder for page images | next to the database |
| `PAPER_DESK_ADMIN_PASSWORD` | Password for the first `admin` account | a random one, printed once |
| `PAPER_DESK_SECURE` | `1` marks the session cookie Secure (use this behind HTTPS) | off |
| `GEMINI_API_KEY` | Turns on Gemini reading and tagging | off |

The uploads folder defaults to `uploads` next to the database file, so one volume is enough:
set `PAPER_DESK_DB=/data/paper_desk.db` and the page images go to `/data/uploads`.

## Docker (Render, Railway, Fly.io, any VPS)

    docker build -t paper-desk .
    docker run -d -p 8000:8000 -v paperdesk:/data \
      -e GEMINI_API_KEY=your-key \
      -e PAPER_DESK_ADMIN_PASSWORD=choose-one \
      -e PAPER_DESK_SECURE=1 \
      paper-desk

Open http://localhost:8000 and sign in as `admin`.

The `Dockerfile` already sets `PAPER_DESK_DB=/data/paper_desk.db` and `PAPER_DESK_SECURE=1`.
Mount a volume at `/data`. Without a volume the database is lost on every restart.

## Render

1. Push this repository to GitHub. Do not commit `data/` or `gemini_key.txt`.
2. Render dashboard: **New > Web Service**, connect the repo. Render finds the `Dockerfile`.
3. Instance type: Starter or higher. The free type has no disk and falls asleep.
4. **Add a disk**: mount path `/data`, 1 GB.
5. Environment: `GEMINI_API_KEY` (secret), `PAPER_DESK_ADMIN_PASSWORD` (secret).
   `PAPER_DESK_DB` is already in the image.
6. Deploy, open the URL, sign in as `admin` with the password you chose.

## Railway

1. **New Project > Deploy from GitHub repo.** Railway builds the `Dockerfile`.
2. Add a volume to the service, mount path `/data`.
3. Variables: `GEMINI_API_KEY`, `PAPER_DESK_ADMIN_PASSWORD`. Railway sets `PORT` itself.
4. Generate a domain in Settings > Networking.

## Fly.io

    fly launch --no-deploy          # keep the generated fly.toml, do not create a Postgres
    fly volumes create paperdesk --size 1
    fly secrets set GEMINI_API_KEY=... PAPER_DESK_ADMIN_PASSWORD=...
    fly deploy

In `fly.toml` set `[mounts] source = "paperdesk"` and `destination = "/data"`, and keep
`internal_port = 8000`.

## After the first deploy

- Sign in as `admin`, change the password, then create teachers and workspaces.
- Uploads: keep the disk. Ask the PDF reading to run again only after a page photo exists.
- Backups: run `python3 tools/backup_export.py --out backups` on a schedule, or copy the database
  file off the disk. The uploads folder is not in the database.
- One process only. Do not run several copies against the same SQLite file.
