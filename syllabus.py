"""The master syllabus: subject, chapter, topic, the exams that include each topic, and keywords.

The source is the text files in syllabus/ (see syllabus/SOURCES.md for the official documents). At start-up they are
compiled into data/syllabus.db, the master table, which no institute can change. Each institute's file gets a copy of
the topics its exams include (topics.kind = 'master', with the master key), plus its own custom topics, plus one
'Unsorted' topic per subject for questions whose topic could not be decided.

Topic tagging picks a key from the fixed list and returns a confidence: keywords first, Gemini (text only) only when
the keywords are not enough, and the Unsorted topic when neither is sure.
"""
import hashlib
import json
import math
import os
import re
import sqlite3
import time

import db
import tenancy

SOURCE_DIR = os.path.join(db.BASE_DIR, "syllabus")
LETTERS = {"M": "JEE_MAIN", "A": "JEE_ADV", "C": "MHT_CET", "N": "NEET"}
SUBJECT_ALIASES = {"physics": "physics", "chemistry": "chemistry", "mathematics": "mathematics", "maths": "mathematics",
                   "math": "mathematics", "biology": "biology", "botany": "biology", "zoology": "biology"}
UNSORTED = "Unsorted"
AUTO_CONFIDENCE = 0.8  # at or above: the topic is set; below: Gemini is asked, then Unsorted

STOP = set("""a an the of in on at to for from by with and or not as is are be been being its it this that these those
their there into onto than then which what when where who whom how why also only both each any all some such per
upto up its use uses used using given find calculate determine value values following correct statement statements
two three one first second simple general basic important elementary idea ideas concept concepts its type types
various different between among about under over through including include includes e.g. etc""".split())

_cache = {}


class SyllabusError(Exception):
    pass


# ----------------------------------------------------------------------------------------------
# Reading the source files
# ----------------------------------------------------------------------------------------------

def slug(text):
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:64]


def _parse_file(path):
    subject, chapters, chapter = None, [], None
    with open(path, encoding="utf-8") as fh:
        for number, raw in enumerate(fh, start=1):
            line = raw.strip()
            if not line:
                continue
            if line.startswith("# subject:"):
                key, _, name = line[len("# subject:"):].partition("|")
                subject = {"key": key.strip(), "name": name.strip()}
                continue
            if line.startswith("#"):
                continue
            if line.startswith("=="):
                name, _, cls = line[2:].partition("|")
                chapter = {"name": name.strip(), "class": int(cls.strip() or 0), "topics": []}
                chapters.append(chapter)
                continue
            parts = [p.strip() for p in line.split("|")]
            if len(parts) != 3 or chapter is None or subject is None:
                raise SyllabusError(f"{os.path.basename(path)} line {number}: expected 'Topic | exams | keywords'.")
            name, letters, words = parts
            fixed = re.search(r"\{([a-z0-9.-]+)\}", name)
            name = re.sub(r"\s*\{[^}]*\}", "", name).strip()
            exams = sorted({LETTERS[c] for c in letters if c in LETTERS})
            if not exams or any(c not in LETTERS for c in letters):
                raise SyllabusError(f"{os.path.basename(path)} line {number}: exams are letters from MACN.")
            official, _, extra = words.partition("+")
            split = lambda s: [w.strip() for w in s.split(";") if w.strip()]  # noqa: E731
            chapter["topics"].append({
                "key": fixed.group(1) if fixed else f"{subject['key']}.{slug(chapter['name'])}.{slug(name)}",
                "name": name, "exams": exams, "keywords": split(official), "extra": split(extra)})
    if subject is None:
        raise SyllabusError(f"{os.path.basename(path)} has no '# subject:' line.")
    return subject, chapters


def load(source_dir=None):
    """The master list: {"hash", "subjects": {key: {key, name, chapters}}, "topics": {key: topic}}. Cached."""
    source_dir = source_dir or SOURCE_DIR
    files = sorted(f for f in os.listdir(source_dir) if f.endswith(".txt"))
    digest = hashlib.sha256()
    for f in files:
        with open(os.path.join(source_dir, f), "rb") as fh:
            digest.update(f.encode() + b"\0" + fh.read())
    key = (source_dir, digest.hexdigest())
    if key in _cache:
        return _cache[key]
    subjects, topics, pos = {}, {}, 0
    for f in files:
        subject, chapters = _parse_file(os.path.join(source_dir, f))
        names = set()
        for ch in chapters:
            for t in ch["topics"]:
                if t["key"] in topics:
                    raise SyllabusError(f"Topic id {t['key']} appears twice.")
                if t["name"].lower() in names:
                    raise SyllabusError(f"{subject['name']} has two topics called {t['name']}.")
                names.add(t["name"].lower())
                pos += 1
                topics[t["key"]] = dict(t, subject=subject["key"], chapter=ch["name"], cls=ch["class"], pos=pos)
        subjects[subject["key"]] = dict(subject, chapters=chapters)
    master = {"hash": digest.hexdigest()[:16], "subjects": subjects, "topics": topics}
    master["index"] = {s: _Index([t for t in topics.values() if t["subject"] == s]) for s in subjects}
    _cache.clear()
    _cache[key] = master
    return master


def subjects_for(exams, master=None):
    """Master subject keys that have at least one topic in these exams."""
    master = master or load()
    exams = set(exams)
    return sorted({t["subject"] for t in master["topics"].values() if exams & set(t["exams"])})


def master_subject(name):
    return SUBJECT_ALIASES.get(str(name or "").strip().lower())


# ----------------------------------------------------------------------------------------------
# The master table: data/syllabus.db
# ----------------------------------------------------------------------------------------------

def db_path():
    return os.path.join(tenancy.data_dir(), "syllabus.db")


def build(path=None, master=None):
    """Write the master table when the source files changed. Returns True when it was rebuilt."""
    master = master or load()
    path = path or db_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    conn = sqlite3.connect(path)
    try:
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS subjects (key TEXT PRIMARY KEY, name TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS topics (
                key TEXT PRIMARY KEY, subject TEXT NOT NULL REFERENCES subjects(key), chapter TEXT NOT NULL,
                class INTEGER NOT NULL, name TEXT NOT NULL, exams TEXT NOT NULL, keywords TEXT NOT NULL,
                extra_keywords TEXT NOT NULL, pos INTEGER NOT NULL);
            CREATE INDEX IF NOT EXISTS idx_topics_subject ON topics (subject, pos);""")
        row = conn.execute("SELECT value FROM meta WHERE key = 'hash'").fetchone()
        if row and row[0] == master["hash"]:
            return False
        with conn:
            conn.execute("DELETE FROM topics")
            conn.execute("DELETE FROM subjects")
            conn.executemany("INSERT INTO subjects (key, name) VALUES (?, ?)",
                             [(s["key"], s["name"]) for s in master["subjects"].values()])
            conn.executemany(
                "INSERT INTO topics (key, subject, chapter, class, name, exams, keywords, extra_keywords, pos) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [(t["key"], t["subject"], t["chapter"], t["cls"], t["name"], ",".join(t["exams"]),
                  json.dumps(t["keywords"]), json.dumps(t["extra"]), t["pos"]) for t in master["topics"].values()])
            conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('hash', ?)", (master["hash"],))
            conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('built_at', ?)", (str(time.time()),))
        return True
    finally:
        conn.close()


# ----------------------------------------------------------------------------------------------
# Bringing an institute's topics in line with its exams
# ----------------------------------------------------------------------------------------------

def signature(exams, master=None):
    return (master or load())["hash"] + ":" + ",".join(sorted(exams))


def sync_institute(conn, exams, master=None):
    """Give the institute every master topic of its exams (inactive ones are kept for old questions but cannot be
    picked), one Unsorted topic per subject, and adopt a custom topic that has exactly a master topic's name.
    Custom topics are never touched. Returns a summary."""
    master = master or load()
    exams = set(exams)
    added = adopted = changed = 0
    wanted = set(subjects_for(exams, master))
    by_key = {r["master_key"]: r["id"] for r in conn.execute("SELECT id, master_key FROM subjects WHERE master_key IS NOT NULL")}
    for r in conn.execute("SELECT id, name FROM subjects WHERE master_key IS NULL").fetchall():
        key = master_subject(r["name"])
        if key and key in master["subjects"] and key not in by_key:
            conn.execute("UPDATE subjects SET master_key = ? WHERE id = ?", (key, r["id"]))
            by_key[key] = r["id"]
    for key in sorted(wanted):
        if key not in by_key:
            name = master["subjects"][key]["name"]
            row = conn.execute("SELECT id FROM subjects WHERE name = ?", (name,)).fetchone()
            if row:
                conn.execute("UPDATE subjects SET master_key = ? WHERE id = ?", (key, row["id"]))
                by_key[key] = row["id"]
            else:
                by_key[key] = conn.execute("INSERT INTO subjects (name, master_key) VALUES (?, ?)", (name, key)).lastrowid
    for skey, sid in by_key.items():
        existing = {r["master_key"]: r for r in conn.execute(
            "SELECT id, master_key, name, chapter, exams, active, pos FROM topics WHERE subject_id = ? AND kind = 'master'", (sid,))}
        customs = {r["name"].lower(): r["id"] for r in conn.execute(
            "SELECT id, name FROM topics WHERE subject_id = ? AND kind = 'custom'", (sid,))}
        for t in (x for x in master["topics"].values() if x["subject"] == skey):
            active = 1 if exams & set(t["exams"]) else 0
            fields = (t["name"], t["chapter"], ",".join(t["exams"]), active, t["pos"])
            row = existing.pop(t["key"], None)
            if row:
                if (row["name"], row["chapter"], row["exams"], row["active"], row["pos"]) != fields:
                    conn.execute("UPDATE topics SET name = ?, chapter = ?, exams = ?, active = ?, pos = ? WHERE id = ?",
                                 fields + (row["id"],))
                    changed += 1
            elif t["name"].lower() in customs:
                conn.execute("UPDATE topics SET kind = 'master', master_key = ?, name = ?, chapter = ?, exams = ?, "
                             "active = ?, pos = ? WHERE id = ?", (t["key"],) + fields + (customs[t["name"].lower()],))
                adopted += 1
            elif active:
                conn.execute("INSERT INTO topics (subject_id, name, kind, master_key, chapter, exams, active, pos) "
                             "VALUES (?, ?, 'master', ?, ?, ?, ?, ?)", (sid, t["name"], t["key"], t["chapter"],
                                                                         ",".join(t["exams"]), active, t["pos"]))
                added += 1
        for gone in existing.values():  # no longer in the master list: keep for old questions, never offer it
            if gone["active"]:
                conn.execute("UPDATE topics SET active = 0 WHERE id = ?", (gone["id"],))
                changed += 1
    for r in conn.execute("SELECT id FROM subjects").fetchall():
        unsorted_topic(conn, r["id"])
    conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('syllabus', ?)", (signature(exams, master),))
    return {"added": added, "adopted": adopted, "changed": changed}


def ensure_synced(conn, slug, exams, master=None):
    """Sync when the master list or the institute's exams changed since the last sync (cheap otherwise)."""
    sig = signature(exams, master)
    path = tenancy.db_path(slug)
    try:
        ident = ("synced", path, os.stat(path).st_ino)
    except OSError:
        ident = ("synced", path, None)
    if _cache.get(ident) == sig:
        return False
    row = conn.execute("SELECT value FROM meta WHERE key = 'syllabus'").fetchone()
    if not row or row["value"] != sig:
        sync_institute(conn, exams, master)
        conn.commit()
    _cache[ident] = sig
    return True


def unsorted_topic(conn, subject_id):
    row = conn.execute("SELECT id FROM topics WHERE subject_id = ? AND kind = 'unsorted'", (subject_id,)).fetchone()
    if row:
        return row["id"]
    clash = conn.execute("SELECT id FROM topics WHERE subject_id = ? AND name = ?", (subject_id, UNSORTED)).fetchone()
    if clash:  # a custom topic someone called "Unsorted" becomes the Unsorted topic
        conn.execute("UPDATE topics SET kind = 'unsorted', chapter = '' WHERE id = ?", (clash["id"],))
        return clash["id"]
    return conn.execute("INSERT INTO topics (subject_id, name, kind, chapter, active, pos) VALUES (?, ?, 'unsorted', '', 1, 0)",
                        (subject_id, UNSORTED)).lastrowid


# ----------------------------------------------------------------------------------------------
# Matching a question to a topic
# ----------------------------------------------------------------------------------------------

def tokens(text):
    text = str(text or "").lower()
    text = re.sub(r"\\[a-z]+", " ", text)  # LaTeX commands
    out = []
    for w in re.findall(r"[a-z][a-z0-9]*(?:'[a-z]+)?", text):
        w = re.sub(r"'s$", "", w)
        if len(w) > 6 and w.endswith("ally"):  # isothermally -> isothermal
            w = w[:-2]
        if len(w) > 4 and w.endswith("ies"):
            w = w[:-3] + "y"
        elif len(w) > 3 and w.endswith("s") and not w.endswith(("ss", "us", "is")):
            w = w[:-1]
        if w not in STOP and len(w) > 1:
            out.append(w)
    return out


class _Index:
    """Keyword weights for one subject's topics."""

    def __init__(self, topics):
        self.topics = topics
        self.words, self.phrases = {}, {}
        df = {}
        for t in topics:
            words = set()
            phrases = []
            for kw in t["keywords"] + t["extra"] + [t["name"]]:
                toks = tokens(kw)
                words.update(toks)
                if len(toks) > 1:
                    phrases.append(tuple(toks))
            self.words[t["key"]] = words
            self.phrases[t["key"]] = phrases
            for w in words:
                df[w] = df.get(w, 0) + 1
        n = max(len(topics), 1)
        self.idf = {w: math.log(1 + n / c) for w, c in df.items()}
        sizes = [len(w) for w in self.words.values()] or [1]
        self.avg = sum(sizes) / len(sizes)

    def scores(self, text, allowed=None):
        q = tokens(text)
        qset, qtext = set(q), " " + " ".join(q) + " "
        out = []
        for t in self.topics:
            if allowed is not None and t["key"] not in allowed:
                continue
            words = self.words[t["key"]]
            score = sum(self.idf[w] for w in qset & words)
            for ph in self.phrases[t["key"]]:
                if " " + " ".join(ph) + " " in qtext:
                    score += 0.5 * sum(self.idf[w] for w in ph)
            score /= math.sqrt(0.5 + 0.5 * len(words) / self.avg)
            if score > 0:
                out.append((score, t["key"]))
        out.sort(reverse=True)
        return out


STRONG = 8.0  # a score at which a match is strong enough on its own
SUGGEST_MIN = 3.0  # weaker keyword hits (one common word) are not offered as suggestions
CLEAR = 0.6  # the winner's lead over the runner-up (as a share of its score) that counts as clear


def match(subject_key, text, allowed=None, master=None):
    """Keyword match. Returns {"key", "confidence", "candidates": [(key, score)...]}; key is None with no match."""
    master = master or load()
    index = master["index"].get(subject_key)
    if not index:
        return {"key": None, "confidence": 0.0, "candidates": []}
    ranked = index.scores(text, allowed)
    if not ranked:
        return {"key": None, "confidence": 0.0, "candidates": []}
    s1 = ranked[0][0]
    s2 = ranked[1][0] if len(ranked) > 1 else 0.0
    confidence = min(1.0, s1 / STRONG) * min(1.0, (s1 - s2) / s1 / CLEAR)
    return {"key": ranked[0][1], "confidence": round(confidence, 3),
            "candidates": [(k, round(s, 2)) for s, k in ranked[:5]]}


def tag_questions(conn, subject_id, texts, use_ai=True):
    """Pick a topic for each text from the institute's active topics of this subject.
    Returns [{"topic_id", "confidence", "how": "keywords" | "ai" | "unsorted", "suggestions": [topic ids]}].
    Gemini is called once, text only, for the questions the keywords could not settle."""
    import ai  # noqa: WPS433 (kept local: the matcher works without the AI module's settings)
    master = load()
    subj = conn.execute("SELECT name, master_key FROM subjects WHERE id = ?", (subject_id,)).fetchone()
    rows = conn.execute("SELECT id, master_key, name, chapter FROM topics WHERE subject_id = ? AND kind = 'master' AND active = 1",
                        (subject_id,)).fetchall()
    by_key = {r["master_key"]: r["id"] for r in rows}
    unsorted = unsorted_topic(conn, subject_id)
    results = []
    for text in texts:
        m = match(subj["master_key"], text, set(by_key), master) if subj and subj["master_key"] else {"key": None, "confidence": 0, "candidates": []}
        suggestions = [by_key[k] for k, score in m["candidates"] if k in by_key and score >= SUGGEST_MIN][:3]
        if m["key"] in by_key and m["confidence"] >= AUTO_CONFIDENCE:
            results.append({"topic_id": by_key[m["key"]], "confidence": m["confidence"], "how": "keywords", "suggestions": suggestions})
        else:
            results.append({"topic_id": unsorted, "confidence": m["confidence"], "how": "unsorted", "suggestions": suggestions})
    need = [i for i, r in enumerate(results) if r["how"] == "unsorted"]
    if need and use_ai and ai.enabled() and rows:
        listing = [{"id": r["master_key"], "chapter": r["chapter"], "name": r["name"]} for r in rows]
        try:
            picks = ai.pick_topics(subj["name"], listing, [texts[i] for i in need])
        except ai.AiError:
            picks = []
        for i, (key, conf) in zip(need, picks):
            if key in by_key and conf >= AUTO_CONFIDENCE:
                results[i].update(topic_id=by_key[key], confidence=round(conf, 3), how="ai")
            elif key in by_key:
                results[i]["suggestions"] = [by_key[key]] + [s for s in results[i]["suggestions"] if s != by_key[key]][:2]
    return results
