# Paper Desk in a container: works on Render, Railway, Fly.io and any Docker host.
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PAPER_DESK_DB=/data/paper_desk.db \
    PAPER_DESK_SECURE=1

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

# /data holds the database and the uploads folder: mount a volume there.
VOLUME ["/data"]
EXPOSE 8000

CMD ["python3", "server.py", "--host", "0.0.0.0"]
