"""Difficulty tagging through the basic Gemini API (generateContent, standard library only).

Set GEMINI_API_KEY in the environment to turn this on. GEMINI_MODEL overrides the model
(default: Gemini 3.5 Flash-Lite, the cheap high-throughput model).

Nothing here stores or logs the key: it is read from the environment on every call and sent
only to generativelanguage.googleapis.com.
"""
import json
import os
import re
import urllib.error
import urllib.request

API_ROOT = "https://generativelanguage.googleapis.com/v1beta/models"
DEFAULT_MODEL = "gemini-3.5-flash-lite"
TIMEOUT = 30
CHUNK = 16  # questions per API call
LEVELS = {"easy": 1, "medium": 2, "hard": 3}
QTYPE_LABEL = {"mcq_single": "single correct MCQ", "mcq_multi": "multiple correct MCQ",
               "numerical": "numerical answer"}

SYSTEM = """You label the difficulty of Indian JEE coaching questions.
Judge only how hard the question is for a well-prepared JEE aspirant, not how long it looks.

easy   one direct step: recall of a definition, the units, or a single standard formula.
medium two or three steps: a standard formula applied with care, a small rearrangement, an
       interpretation of a graph or a standard numerical.
hard   several concepts combined, a trick or an unfamiliar setup, multi-step algebra or
       calculus, or a question that punishes a careless shortcut.

Answer for every question you are given, in the same order, and reply with JSON only."""

PROMPT_HEAD = """Subject: {subject}
Label each question below as easy, medium or hard.
Reply with JSON only, in this shape:
{{"levels":[{{"n":1,"difficulty":"easy","reason":"short reason"}}]}}

Questions:"""


class AiError(Exception):
    pass


def api_key():
    return (os.environ.get("GEMINI_API_KEY") or "").strip()


def model_name():
    return (os.environ.get("GEMINI_MODEL") or DEFAULT_MODEL).strip()


def enabled():
    return bool(api_key())


def _prompt(subject, items):
    lines = [PROMPT_HEAD.format(subject=subject or "the subject")]
    for n, item in enumerate(items, start=1):
        meta = " | ".join(x for x in (item.get("topic") or "", QTYPE_LABEL.get(item.get("qtype"), "")) if x)
        block = f"{n}. [{meta}]\n{item.get('text', '').strip()}"
        options = [o for o in (item.get("options") or []) if str(o).strip()]
        if options:
            block += "\nOptions: " + "  ".join(f"({chr(65 + i)}) {o}" for i, o in enumerate(options[:4]))
        lines.append(block)
    return "\n\n".join(lines)


def _json_blob(text):
    text = (text or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```[A-Za-z]*\s*", "", text)
        text = re.sub(r"```\s*$", "", text)
    start, end = text.find("{"), text.rfind("}")
    if start >= 0 and end > start:
        text = text[start:end + 1]
    return text


def _call(prompt):
    key = api_key()
    if not key:
        raise AiError("No Gemini API key is set. Add GEMINI_API_KEY to this deployment.")
    url = f"{API_ROOT}/{model_name()}:generateContent"
    payload = {
        "systemInstruction": {"parts": [{"text": SYSTEM}]},
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {"responseMimeType": "application/json"},
    }
    request = urllib.request.Request(
        url, data=json.dumps(payload).encode("utf-8"), method="POST",
        headers={"Content-Type": "application/json", "x-goog-api-key": key})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
            data = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            detail = json.loads(exc.read().decode("utf-8")).get("error", {}).get("message", "")
        except Exception:
            pass
        if exc.code in (401, 403):
            raise AiError("Gemini rejected the API key. Check GEMINI_API_KEY.")
        if exc.code == 429:
            raise AiError("Gemini's rate limit was reached. Wait a minute and try again.")
        raise AiError(f"Gemini returned HTTP {exc.code}." + (f" {detail[:180]}" if detail else ""))
    except urllib.error.URLError:
        raise AiError("Could not reach the Gemini API. Check this machine's internet access.")
    except ValueError:
        raise AiError("Gemini sent a reply that could not be read.")
    candidates = data.get("candidates") or []
    if not candidates:
        raise AiError("Gemini returned no answer (the prompt may have been blocked).")
    reason = candidates[0].get("finishReason")
    parts = (candidates[0].get("content") or {}).get("parts") or []
    text = "".join(p.get("text", "") for p in parts)
    if not text.strip():
        raise AiError("Gemini returned an empty answer" + (f" ({reason})." if reason else "."))
    return text


def _parse(text, count):
    out = [None] * count
    try:
        data = json.loads(_json_blob(text))
    except ValueError:
        data = {}
    rows = data.get("levels") or data.get("questions") or data.get("results") or []
    if isinstance(rows, list):
        for row in rows:
            if not isinstance(row, dict):
                continue
            try:
                index = int(row.get("n", row.get("index", 0))) - 1
            except (TypeError, ValueError):
                continue
            level = LEVELS.get(str(row.get("difficulty", "")).strip().lower())
            if 0 <= index < count and level and out[index] is None:
                out[index] = {"difficulty": level, "reason": str(row.get("reason", ""))[:200]}
    if any(item is None for item in out):
        # Fall back to reading the level words in order when the JSON was malformed.
        words = [w for w in re.findall(r"\b(easy|medium|hard)\b", text.lower())]
        for i, item in enumerate(out):
            if item is None and i < len(words):
                out[i] = {"difficulty": LEVELS[words[i]], "reason": ""}
    return [item or {"difficulty": 2, "reason": ""} for item in out]


def tag_questions(subject, items):
    """Tag a list of questions. Each item: {topic, qtype, text, options}.
    Returns [{difficulty: 1|2|3, reason: str}] aligned with the input order."""
    if not items:
        return []
    if not enabled():
        raise AiError("No Gemini API key is set. Add GEMINI_API_KEY to this deployment.")
    results = []
    for start in range(0, len(items), CHUNK):
        batch = items[start:start + CHUNK]
        results.extend(_parse(_call(_prompt(subject, batch)), len(batch)))
    return results
