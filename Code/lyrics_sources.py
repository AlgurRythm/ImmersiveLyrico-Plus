"""Lyric sources for ImmersiveLyrico+ (web version).

Ported from the desktop app's Lyrics.py. The same providers, the same search rules and the same
word-or-line choice, so both apps find the same lyrics. The search runs here in Python because the
lyric services do not allow browser pages to call them directly.

Word-for-word preference on:  first word-timed result, else first line-timed result.
Word-for-word preference off: first line-timed result only.
A word-timed result still has line timestamps, so it also counts as line-timed.
"""

import json
import os
import re
import threading
import time
import traceback
import unicodedata
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import quote, urlencode

LRCLIB_API = "https://lrclib.net/api"
LIRIQO_API = "https://api.liriqo-alfarrizi.my.id/v1"
BETTERLYRICS_BASE = "https://api.betterlyrics.org"
BETTERLYRICS_PATHS = {"ttml": "/ttml/getLyrics", "qq": "/qq/getLyrics", "kugou": "/kugou/getLyrics"}
BETTERLYRICS_API_KEY = None          # not issued right now; uncached songs may fail without one
USER_AGENT = "ImmersiveLyrico+/1.0 (web)"
TIMEOUT = 12
TIMEOUT_FAST = 6         # a TLS handshake can take several seconds on a slow connection
DEFAULT_LINE_SECONDS = 4.0
RETRY_DELAYS = (4.0, 12.0, 30.0)     # seconds before the 1st, 2nd and 3rd retry of a failed search
# Guarantee mode: 12 retries spread over about 8 minutes, then the search gives up for this song.
GUARANTEE_DELAYS = (4.0, 8.0, 15.0, 30.0, 45.0, 60.0, 60.0, 60.0, 60.0, 60.0, 60.0, 60.0)
LRCLIB_MEMO_SECONDS = 300
LYRICS_CACHE_ENTRIES = 50

ALL_SOURCES = ["LRCLIB", "LiriQo", "BetterLyrics TTML", "BetterLyrics QQ", "BetterLyrics KuGou", "lrc.red", "AMLL TTML DB"]

LINE_RE = re.compile(r"\[(\d+):(\d+(?:\.\d+)?)\]")
WORD_RE = re.compile(r"<(\d+):(\d+(?:\.\d+)?)>")
OFFSET_RE = re.compile(r"^\s*\[offset:\s*([+-]?\d+)\s*\]", re.IGNORECASE | re.MULTILINE)
QRC_HEADER = re.compile(r"\[(\d+),(\d+)\]")
QRC_TOKEN = re.compile(r"\((\d+),(\d+)\)")
CREDIT_LINE = re.compile(
    r"^\s*(Lyrics|Composed|Arranged|Producer|Mixed|Mastered|Music)\s*by\s*[:\uff1a]", re.IGNORECASE)

# Settings the web app changes. Read by every search.
CONFIG = {
    "order": list(ALL_SOURCES),
    "enabled": {name: True for name in ALL_SOURCES},
    "word_first": False,
    "retry": True,
    "fast": True,
    "guarantee": False,
    "save": False,         # SaveLyric: save every found lyric (.lrc file and history entry)
    "save_slow": False,    # SaveThirdy: save a found lyric only when it took longer than SLOW_SECONDS
}
SAVE_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "Data", "lyric")
HISTORY_FILE = os.path.join(SAVE_DIR, "lyrichistory.json")
SLOW_SECONDS = 30.0
VIDEO_HOOK = None      # set by the bridge: (artist, title, duration) -> video dict or None
_first_seen = {}       # track id -> time its search first started (kept across retries)
_history_lock = threading.Lock()
DOWN_SECONDS = 600     # a source that raised an error is skipped this long (not in guarantee mode)
_down = {}             # source name -> time it last raised an error

_lock = threading.Lock()
_results = {}          # track_id -> result dict
_inflight = set()
_retries = {}          # track_id -> retries already scheduled
_lrclib_memo = {}


# ---------- Small helpers ----------

def clean_text(text):
    """Text the lyric font can draw: invisible characters, control characters and symbols such as
    music notes are removed; non-breaking spaces become spaces; spacing is tidied."""
    out = []
    for ch in text or "":
        if ch in "\u00a0\u2007\u202f":
            out.append(" ")
        elif unicodedata.category(ch) in ("Cf", "Cc", "So"):
            continue
        else:
            out.append(ch)
    return " ".join("".join(out).split())


def clean_title(title):
    """Remove noise like '(Official Video)' or '[Lyrics]' that hurts search matches."""
    cleaned = re.sub(r"\s*[\(\[][^\)\]]*[\)\]]", "", title or "").strip()
    return cleaned or (title or "").strip()


def clean_artist(artist):
    artist = (artist or "").strip()
    if artist.endswith(" - Topic"):
        artist = artist[: -len(" - Topic")]
    return artist


def _stamp(match):
    return int(match.group(1)) * 60 + float(match.group(2))


# ---------- LRC parsing ----------

def _split_words(body):
    """Words from enhanced LRC like '<00:12.00>Hello <00:12.50>world'. None if there are no tags."""
    matches = list(WORD_RE.finditer(body))
    if not matches:
        return None
    words = []
    for i, match in enumerate(matches):
        end = matches[i + 1].start() if i + 1 < len(matches) else len(body)
        text = body[match.end():end].strip()
        if text:
            words.append((_stamp(match), text))
    return words


def parse_lrc(text):
    """LRC text -> time-sorted line dicts with 'time', 'text' and 'words' (start, text) pairs.
    The [offset:] tag, when present, shifts every time."""
    offset_match = OFFSET_RE.search(text or "")
    offset = int(offset_match.group(1)) / 1000.0 if offset_match else 0.0
    lines = []
    for raw in (text or "").splitlines():
        stamps = list(LINE_RE.finditer(raw))
        if not stamps:
            continue
        body = LINE_RE.sub("", raw)
        line_text = WORD_RE.sub("", body).strip()
        words = [(s + offset, w) for s, w in (_split_words(body) or [])]
        for stamp in stamps:
            lines.append({"time": max(0.0, _stamp(stamp) + offset), "text": line_text,
                          "words": list(words)})
    lines.sort(key=lambda item: item["time"])
    return lines


# ---------- Finishing ----------

def _spaced_words(text, words):
    """Give each word a trailing space only where the line text has one."""
    letters = [(i, ch.lower()) for i, ch in enumerate(text) if ch.isalnum()]
    result = []
    cursor = 0
    prev_last = None
    for item in words:
        start, word = item[0], item[1]
        explicit_end = item[2] if len(item) > 2 else None
        wl = [ch.lower() for ch in word if ch.isalnum()]
        if not wl:
            result.append([start, word, explicit_end])
            continue
        first = last = None
        if [c for _, c in letters[cursor:cursor + len(wl)]] == wl:
            first = letters[cursor][0]
            last = letters[cursor + len(wl) - 1][0]
            cursor += len(wl)
        if result:
            if first is None:
                gap_has_space = True
            else:
                gap_has_space = prev_last is not None and any(
                    c.isspace() for c in text[prev_last + 1:first])
            if gap_has_space and not result[-1][1].endswith(" "):
                result[-1][1] += " "
        if last is not None:
            prev_last = last
        result.append([start, word, explicit_end])
    return [(s, t) if e is None else (s, t, e) for s, t, e in result]


def _finalize(lines):
    """Clean text, give every word an end time, and set each line's end (the next line's start)."""
    for line in lines:
        line["text"] = clean_text(line.get("text", ""))
    for line in lines:
        line["words"] = _spaced_words(line["text"], line["words"])
    for i, line in enumerate(lines):
        end = lines[i + 1]["time"] if i + 1 < len(lines) else line["time"] + DEFAULT_LINE_SECONDS
        raw = line["words"]
        words = []
        for j, item in enumerate(raw):
            start, text = item[0], item[1]
            explicit_end = item[2] if len(item) > 2 else None
            next_start = raw[j + 1][0] if j + 1 < len(raw) else end
            word_end = explicit_end if explicit_end is not None else next_start
            words.append((start, max(word_end, start), text))
        line["end"] = end
        line["words"] = words
    return lines


def _make_result(kind, source, lines):
    return {"status": "found", "kind": kind, "source": source, "lines": lines}


# ---------- Repairing text against plain lyrics ----------

def _norm(text):
    return "".join(ch.lower() for ch in text if ch.isalnum())


def _repair_line_text(text, plain_set, max_pieces=4):
    """Join pieces the source split apart ('ex plained' -> 'explained') when the joined word is
    a real word from the plain lyrics. Real word pairs such as 'a way' are left alone."""
    tokens = text.split()
    out = []
    i = 0
    while i < len(tokens):
        joined_here = False
        for k in range(min(max_pieces, len(tokens) - i), 1, -1):
            pieces = tokens[i:i + k]
            joined = "".join(pieces)
            key = _norm(joined)
            if key and key in plain_set and not all(_norm(p) in plain_set for p in pieces):
                out.append(joined)
                i += k
                joined_here = True
                break
        if not joined_here:
            out.append(tokens[i])
            i += 1
    return " ".join(out)


def _align_to_plain(lines, plain_text):
    """Replace each synced line with its plain-lyrics line when the letters match."""
    plain_lines = [text.strip() for text in plain_text.splitlines() if _norm(text)]
    pointer = 0
    for line in lines:
        target = _norm(line["text"])
        if not target:
            continue
        for j in range(pointer, min(len(plain_lines), pointer + 40)):
            if _norm(plain_lines[j]) == target:
                line["text"] = plain_lines[j]
                pointer = j + 1
                break


def _repair_with_plain(lines, artist, title, duration):
    try:
        data = _find_lrclib(artist, title, duration)
    except Exception:
        return
    plain = (data or {}).get("plainLyrics") or ""
    if not plain:
        return
    _align_to_plain(lines, plain)
    plain_set = {_norm(token) for token in plain.split()} - {""}
    for line in lines:
        line["text"] = _repair_line_text(line["text"], plain_set)


# ---------- HTTP ----------

def _timeout():
    return TIMEOUT_FAST if CONFIG["fast"] else TIMEOUT


def _get_json(url, headers=None):
    all_headers = {"User-Agent": USER_AGENT}
    if headers:
        all_headers.update(headers)
    request = urllib.request.Request(url, headers=all_headers)
    try:
        with urllib.request.urlopen(request, timeout=_timeout()) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise


# ---------- Providers ----------
# Each provider returns (kind, lines) with kind "word" or "line", or None.

def _find_lrclib_uncached(artist, title, duration):
    params = {"track_name": title, "artist_name": artist}
    if duration:
        params["duration"] = int(duration)
    data = _get_json(f"{LRCLIB_API}/get?{urlencode(params)}")
    if isinstance(data, dict) and data.get("syncedLyrics"):
        return data
    results = _get_json(f"{LRCLIB_API}/search?{urlencode({'track_name': title, 'artist_name': artist})}")
    if not isinstance(results, list):
        return None
    for item in results:
        if isinstance(item, dict) and item.get("syncedLyrics"):
            return item
    return None


def _find_lrclib(artist, title, duration):
    """Same as the uncached lookup, but a repeat lookup for the same song within a few minutes
    reuses the first answer (LiriQo and the plain-lyrics repair both ask for it)."""
    key = (artist, title, int(duration or 0))
    now = time.monotonic()
    hit = _lrclib_memo.get(key)
    if hit is not None and now - hit[0] < LRCLIB_MEMO_SECONDS:
        return hit[1]
    data = _find_lrclib_uncached(artist, title, duration)
    _lrclib_memo[key] = (now, data)
    if len(_lrclib_memo) > 100:
        _lrclib_memo.pop(next(iter(_lrclib_memo)))
    return data


def _from_lrclib(artist, title, duration, album=None):
    data = _find_lrclib(artist, title, duration)
    if not data:
        return None
    lines = parse_lrc(data["syncedLyrics"])
    if not lines:
        return None
    _align_to_plain(lines, data.get("plainLyrics") or "")
    plain_set = {_norm(token) for token in (data.get("plainLyrics") or "").split()} - {""}
    if plain_set:
        for line in lines:
            line["text"] = _repair_line_text(line["text"], plain_set)
    has_words = any(line["words"] for line in lines)
    return ("word" if has_words else "line"), lines


def _liriqo_lines(timed):
    """LiriQo 'timed' entries (milliseconds, optional word list) -> line dicts."""
    lines = []
    for entry in timed:
        text = (entry.get("text") or "").strip()
        if not text:
            continue
        words = []
        for w in entry.get("words") or []:
            word_text = (w.get("text") or "").strip()
            if word_text and w.get("start") is not None:
                end = (w["end"] / 1000.0) if w.get("end") is not None else None
                words.append((w["start"] / 1000.0, word_text, end))
        lines.append({"time": (entry.get("start") or 0) / 1000.0, "text": text, "words": words})
    lines.sort(key=lambda item: item["time"])
    return lines


def _from_liriqo(artist, title, duration, album=None):
    params = {"title": title, "artist": artist}
    if duration:
        params["duration"] = int(duration)
    data = _get_json(f"{LIRIQO_API}/lyrics?{urlencode(params)}")
    if not isinstance(data, dict):
        return None
    tracks = list(data.get("tracks") or [])
    primary = (data.get("primary") or {}).get("provider")
    tracks.sort(key=lambda t: t.get("provider") != primary)
    for track in tracks:
        lines = _liriqo_lines(track.get("timed") or [])
        if not lines:
            continue
        has_words = any(line["words"] for line in lines)
        kind = "word" if has_words or track.get("syncLevel") == "word" else "line"
        _repair_with_plain(lines, artist, title, duration)
        return kind, lines
    return None


# BetterLyrics: TTML (syllables), QRC (QQ words), LRC text (KuGou lines).

def _betterlyrics_get(path, artist, title, duration, album=None):
    params = {"s": title, "a": artist}
    if album:
        params["al"] = album
    if duration:
        params["d"] = int(duration)
    url = f"{BETTERLYRICS_BASE}{path}?{urlencode(params, quote_via=quote)}"
    headers = {"User-Agent": USER_AGENT}
    if BETTERLYRICS_API_KEY:
        headers["X-API-Key"] = BETTERLYRICS_API_KEY
    request = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=_timeout()) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        if e.code in (401, 404, 429):
            return None          # no match, needs a key, or rate limited: this source gives nothing
        raise


def _ttml_seconds(value):
    parts = (value or "").split(":")
    try:
        if len(parts) == 3:
            return int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2])
        if len(parts) == 2:
            return int(parts[0]) * 60 + float(parts[1])
        return float(parts[0])
    except ValueError:
        return None


def _local_name(tag):
    return tag.split("}")[-1]


def _ttml_words(element, out):
    for child in element:
        if _local_name(child.tag) != "span":
            continue
        if any(k.endswith("role") and v == "x-bg" for k, v in child.attrib.items()):
            continue
        begin, end = _ttml_seconds(child.get("begin")), _ttml_seconds(child.get("end"))
        if child.get("begin") is not None and begin is not None:
            text = "".join(child.itertext())
            out.append((begin, text, end if end is not None else begin))
        else:
            _ttml_words(child, out)
        # Whitespace between this tag and the next one is a space in the lyric.
        if child.tail and not child.tail.strip() and out and not out[-1][1].endswith(" "):
            out[-1] = (out[-1][0], out[-1][1] + " ", out[-1][2])


def _parse_ttml(ttml_text):
    try:
        root = ET.fromstring(ttml_text.encode("utf-8"))
    except ET.ParseError:
        return None
    lines = []
    for p in root.iter():
        if _local_name(p.tag) != "p":
            continue
        words = []
        _ttml_words(p, words)
        if not words:
            continue
        text = "".join(word[1] for word in words).strip()
        begin = _ttml_seconds(p.get("begin"))
        if not text or begin is None:
            continue
        lines.append({"time": begin, "text": text, "words": words})
    lines.sort(key=lambda item: item["time"])
    return lines


def _parse_qrc(xml_text):
    match = re.search(r'LyricContent="([\s\S]*?)"\s*(?:/?>|[a-zA-Z]+=)', xml_text)
    body = match.group(1) if match else xml_text
    body = body.replace("&quot;", '"').replace("&amp;", "&")
    lines = []
    for raw in body.split("\n"):
        line = raw.strip()
        header = QRC_HEADER.match(line)
        if not header:
            continue
        rest = line[header.end():]
        words = []
        text_start = 0
        for token in QRC_TOKEN.finditer(rest):
            text = rest[text_start:token.start()]
            start = int(token.group(1)) / 1000.0
            end = start + int(token.group(2)) / 1000.0
            words.append((start, text, end))
            text_start = token.end()
        text = "".join(word[1] for word in words).strip()
        if not text or CREDIT_LINE.match(text):
            continue
        lines.append({"time": int(header.group(1)) / 1000.0, "text": text, "words": words})
    lines.sort(key=lambda item: item["time"])
    return lines


def _from_betterlyrics_ttml(artist, title, duration, album=None):
    data = _betterlyrics_get(BETTERLYRICS_PATHS["ttml"], artist, title, duration, album)
    if not isinstance(data, dict):
        return None
    ttml_text = data.get("lyrics") or data.get("ttml")
    if not ttml_text:
        return None
    lines = _parse_ttml(ttml_text)
    return ("word", lines) if lines else None


def _from_betterlyrics_qq(artist, title, duration, album=None):
    data = _betterlyrics_get(BETTERLYRICS_PATHS["qq"], artist, title, duration, album)
    if not isinstance(data, dict) or not data.get("lyrics"):
        return None
    lines = _parse_qrc(data["lyrics"])
    return ("word", lines) if lines else None


def _from_betterlyrics_kugou(artist, title, duration, album=None):
    data = _betterlyrics_get(BETTERLYRICS_PATHS["kugou"], artist, title, duration, album)
    if not isinstance(data, dict) or not data.get("lyrics"):
        return None
    lines = parse_lrc(data["lyrics"])
    return ("line", lines) if lines else None


# Only sources with a working fetch function are listed. The rest are skipped.
# ---------- lrc.red (free; word-synced TTML when available) ----------
# lrc.red's terms: identify yourself in the User-Agent (app name, a link and an email), and credit
# lrc.red wherever its lyrics are shown. Fill in the placeholders below before using it.
LRCRED_API = "https://lrc.red"
LRCRED_USER_AGENT = "ImmersiveLyrico+/1.0 (+https://YOUR-SITE-OR-REPO; contact: YOUR-EMAIL)"


def _get_text_lrcred(url):
    request = urllib.request.Request(url, headers={"User-Agent": LRCRED_USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=_timeout()) as response:
            return response.read().decode("utf-8")
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise


def _from_lrcred(artist, title, duration, album=None):
    want_title, want_artist = _norm(title), _norm(artist)
    data = _get_json(f"{LRCRED_API}/search.json?{urlencode({'q': f'{title} {artist}'.strip()})}",
                     headers={"User-Agent": LRCRED_USER_AGENT})
    hits = (data or {}).get("hits") or [] if isinstance(data, dict) else []
    hit = None
    for item in hits:
        if not isinstance(item, dict) or not item.get("isrc"):
            continue
        if _norm(item.get("title") or "") != want_title:
            continue
        if want_artist and want_artist not in _norm(item.get("artist") or ""):
            continue
        if duration and item.get("duration") and abs(item["duration"] - duration) > 3:
            continue
        hit = item
        break
    if hit is None:
        return None
    isrc = hit["isrc"]
    track = _get_json(f"{LRCRED_API}/s/{isrc}.json", headers={"User-Agent": LRCRED_USER_AGENT}) or {}
    if track.get("sync") in ("word", "syllable"):
        ttml = _get_text_lrcred(f"{LRCRED_API}/s/{isrc}.ttml")
        lines = _parse_ttml(ttml) if ttml else None
        if lines:
            return "word", lines
    lrc = _get_text_lrcred(f"{LRCRED_API}/s/{isrc}.lrc")
    lines = parse_lrc(lrc) if lrc else []
    if not lines:
        return None
    return ("word" if any(line["words"] for line in lines) else "line"), lines


# ---------- AMLL TTML DB (free, open database of word-timed TTML files) ----------
# The index is one JSON object per line with the song's file name and its title and artist metadata.
AMLL_RAW = "https://raw.githubusercontent.com/amll-dev/amll-ttml-db/main/ncm-lyrics"
_amll_index = {"entries": None, "loaded_at": 0.0}
AMLL_INDEX_SECONDS = 24 * 3600


def _amll_load_index():
    now = time.time()
    if _amll_index["entries"] is not None and now - _amll_index["loaded_at"] < AMLL_INDEX_SECONDS:
        return _amll_index["entries"]
    request = urllib.request.Request(f"{AMLL_RAW}/index.jsonl", headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=max(_timeout(), 20)) as response:
        text = response.read().decode("utf-8", errors="replace")
    entries = []
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            item = json.loads(line)
        except ValueError:
            continue
        meta = item.get("metadata") or []
        fields = {}
        if isinstance(meta, dict):
            fields = {k: v for k, v in meta.items()}
        else:
            for pair in meta:
                if isinstance(pair, (list, tuple)) and len(pair) == 2:
                    fields[pair[0]] = pair[1]
        names = fields.get("musicName") or []
        artists = fields.get("artists") or []
        if isinstance(names, str):
            names = [names]
        if isinstance(artists, str):
            artists = [artists]
        file_name = item.get("rawLyricFile") or (f"{item['id']}.ttml" if item.get("id") else None)
        if not file_name or not names:
            continue
        entries.append({
            "file": file_name,
            "title": _norm(" ".join(str(n) for n in names)),
            "artists": _norm(" ".join(str(a) for a in artists)),
        })
    _amll_index.update(entries=entries, loaded_at=now)
    return entries


def _amll_background_load():
    try:
        _amll_load_index()
    except Exception:
        traceback.print_exc()
    finally:
        _amll_index["loading"] = False


def _from_amll(artist, title, duration, album=None):
    want_title, want_artist = _norm(title), _norm(artist)
    if not want_title:
        return None
    entries = _amll_index["entries"]
    if entries is None or time.time() - _amll_index["loaded_at"] >= AMLL_INDEX_SECONDS:
        # The index is large: load it in the background so the first search is not held up.
        # Later searches (and guarantee retries) use it once it is ready.
        if not _amll_index.get("loading"):
            _amll_index["loading"] = True
            threading.Thread(target=_amll_background_load, daemon=True).start()
        return None
    hit = None
    for entry in entries:
        if entry["title"] != want_title:
            continue
        if want_artist and want_artist not in entry["artists"] and entry["artists"] not in want_artist:
            continue
        hit = entry
        break
    if hit is None:
        return None
    request = urllib.request.Request(f"{AMLL_RAW}/{hit['file']}", headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=_timeout()) as response:
            ttml = response.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise
    lines = _parse_ttml(ttml)
    return ("word", lines) if lines else None


# Only sources with a working fetch function are listed. The rest are skipped.
PROVIDERS = {
    "LRCLIB": _from_lrclib,
    "LiriQo": _from_liriqo,
    "BetterLyrics TTML": _from_betterlyrics_ttml,
    "BetterLyrics QQ": _from_betterlyrics_qq,
    "BetterLyrics KuGou": _from_betterlyrics_kugou,
    "lrc.red": _from_lrcred,
    "AMLL TTML DB": _from_amll,
}


# ---------- Choosing a result ----------

def _call_provider(name, artist, title, duration, album):
    try:
        return PROVIDERS[name](artist, title, duration, album=album)
    except Exception:
        with _lock:
            _down[name] = time.time()
        return None          # one broken source does not stop the others


def _search_in_order(names, artist, title, duration, album, word_first):
    """Ask the sources one at a time, in the user's order, and stop at the first one with lyrics.
    With word_first on, the first word-timed result wins and a line result is the fallback.
    Sources that failed recently are skipped, unless guarantee mode is on."""
    fallback = None
    for name in names:
        with _lock:
            guarantee = CONFIG["guarantee"]
        if not guarantee and time.time() - _down.get(name, 0.0) < DOWN_SECONDS:
            continue
        outcome = _call_provider(name, artist, title, duration, album)
        if not outcome:
            continue
        kind, lines = outcome[0], outcome[1]
        candidate = (name, kind, lines)
        if kind == "word" or not word_first:
            return candidate
        if fallback is None:
            fallback = candidate
    return fallback


def _append_history(entry):
    """Add the entry to lyrichistory.json. A song already in it is replaced by the newest entry."""
    with _history_lock:
        os.makedirs(SAVE_DIR, exist_ok=True)
        try:
            with open(HISTORY_FILE, encoding="utf-8") as handle:
                items = json.load(handle)
        except (OSError, ValueError):
            items = []
        if not isinstance(items, list):
            items = []
        key = (entry.get("artist"), entry.get("title"))
        items = [item for item in items if (item.get("artist"), item.get("title")) != key]
        items.append(entry)
        with open(HISTORY_FILE, "w", encoding="utf-8") as handle:
            json.dump(items, handle, ensure_ascii=False, indent=2)


def _save_found(artist, title, album, duration, result):
    """Save a found lyric: the .lrc file in Data/lyric, and its history entry with album, video and timings."""
    lrc_path = _save_lrc(artist, title, result["lines"])
    video = None
    if VIDEO_HOOK is not None:
        try:
            video = VIDEO_HOOK(artist, title, duration)
        except Exception:
            video = None
    _append_history({
        "saved_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "title": title,
        "artist": artist,
        "album": album,
        "track_length": duration,
        "source": result["source"],
        "lyric_type": result["kind"],
        "load_seconds": result.get("load_seconds"),
        "video": video,
        "lrc_file": os.path.basename(lrc_path),
    })


def _save_lrc(artist, title, lines):
    """Write the lyric as an .lrc file in SAVE_DIR (line times, so it can be imported again)."""
    os.makedirs(SAVE_DIR, exist_ok=True)
    base = re.sub(r'[\\/:*?"<>|]+', " ", f"{artist} - {title}").strip()[:150] or "lyrics"
    path = os.path.join(SAVE_DIR, base + ".lrc")
    rows = []
    for line in lines:
        seconds = max(0.0, float(line["time"]))
        minutes = int(seconds // 60)
        rows.append(f"[{minutes:02d}:{seconds - minutes * 60:05.2f}]{line['text']}")
    with open(path, "w", encoding="utf-8") as handle:
        handle.write("\n".join(rows) + "\n")
    return path


# ---------- Search, cache and retries ----------

def configure(order=None, enabled=None, word_first=None, retry=None, fast=None, guarantee=None, save=None,
              save_slow=None):
    """Change search settings. Finished results are dropped when the order, the enabled sources or
    the word preference change, so the next search uses the new settings."""
    with _lock:
        changed = False
        if order is not None and list(order) != CONFIG["order"]:
            CONFIG["order"] = list(order)
            changed = True
        if enabled is not None and dict(enabled) != CONFIG["enabled"]:
            CONFIG["enabled"] = dict(enabled)
            changed = True
        if word_first is not None and bool(word_first) != CONFIG["word_first"]:
            CONFIG["word_first"] = bool(word_first)
            changed = True
        if retry is not None:
            CONFIG["retry"] = bool(retry)
            if not CONFIG["retry"]:
                _retries.clear()
        if fast is not None:
            CONFIG["fast"] = bool(fast)
        if guarantee is not None:
            CONFIG["guarantee"] = bool(guarantee)
        if save is not None:
            CONFIG["save"] = bool(save)
        if save_slow is not None:
            CONFIG["save_slow"] = bool(save_slow)
        if changed:
            for track_id in [k for k in _results if k not in _inflight]:
                del _results[track_id]


def _store(track_id, result):
    with _lock:
        _results.pop(track_id, None)
        _results[track_id] = result
        _inflight.discard(track_id)
        for old_id in list(_results.keys()):
            if len(_results) <= LYRICS_CACHE_ENTRIES:
                break
            if old_id not in _inflight and old_id != track_id:
                del _results[old_id]


def _schedule_retry(track_id, artist, title, duration, album):
    with _lock:
        delays = GUARANTEE_DELAYS if CONFIG["guarantee"] else RETRY_DELAYS
        if not (CONFIG["retry"] or CONFIG["guarantee"]):
            return
        tries = _retries.get(track_id, 0)
        if tries >= len(delays):
            return          # gave up: no more searches for this song
        _retries[track_id] = tries + 1

    def again():
        with _lock:
            current = _results.get(track_id)
            if current is None or current.get("status") == "found":
                return
            _results.pop(track_id, None)
        request(track_id, artist, title, duration, album)

    timer = threading.Timer(delays[tries], again)
    timer.daemon = True
    timer.start()


def _worker(track_id, artist, title, duration, album):
    """Ask every enabled source at the same time. The user's order decides which result wins; the
    wait ends as soon as that is known."""
    try:
        with _lock:
            order = list(CONFIG["order"])
            enabled = dict(CONFIG["enabled"])
            word_first = CONFIG["word_first"]
        artist = clean_artist(artist)
        title = clean_title(title)
        names = [name for name in order if name in PROVIDERS and enabled.get(name, True)]
        picked = _search_in_order(names, artist, title, duration, album, word_first) if names else None
        if picked is None:
            result = {"status": "none"}
        else:
            source, kind, lines = picked
            result = _make_result(kind, source, _finalize(lines))
            load_seconds = time.time() - _first_seen.get(track_id, time.time())
            result["load_seconds"] = round(load_seconds, 1)
            if CONFIG["save"] or (CONFIG["save_slow"] and load_seconds > SLOW_SECONDS):
                try:
                    _save_found(artist, title, album, duration, result)
                except Exception:
                    traceback.print_exc()
    except Exception:
        traceback.print_exc()
        result = {"status": "none"}
    _store(track_id, result)
    if result["status"] == "found":
        with _lock:
            _retries.pop(track_id, None)
    else:
        _schedule_retry(track_id, artist, title, duration, album)


def request(track_id, artist, title, duration=None, album=None):
    """Start a search for this track unless it is already known or in progress."""
    with _lock:
        if track_id in _results or track_id in _inflight:
            return
        _inflight.add(track_id)
        _results[track_id] = {"status": "loading"}
        _first_seen.setdefault(track_id, time.time())
    threading.Thread(target=_worker, args=(track_id, artist, title, duration, album),
                     daemon=True).start()


def refresh(track_id, artist, title, duration=None, album=None):
    """Forget the saved result and search again with the current settings."""
    with _lock:
        if track_id in _inflight:
            return
        _results.pop(track_id, None)
        _retries.pop(track_id, None)
        _first_seen[track_id] = time.time()
    request(track_id, artist, title, duration, album)


def get(track_id):
    """The result for the web page: status, source, kind and lines. Lines carry word timings
    ('words': [start, end, text]) when the source has them."""
    with _lock:
        result = _results.get(track_id)
        word_first = CONFIG["word_first"]
    if result is None:
        return {"status": "loading", "lines": [], "words": False, "wordFirst": word_first}
    if result["status"] != "found":
        return {"status": result["status"], "lines": [], "words": False, "wordFirst": word_first}
    lines = [{"t": round(line["time"], 3), "text": line["text"],
              "words": [[round(s, 3), round(e, 3), t] for s, e, t in line["words"]]}
             for line in result["lines"]]
    return {"status": "found", "source": result["source"], "kind": result["kind"],
            "loadSeconds": result.get("load_seconds"),
            "words": result["kind"] == "word", "wordFirst": word_first, "lines": lines}


# ---------- Choosing from every source ----------

_candidates = {}     # track_id -> list of {"source", "kind", "lines"} from the last search


def search_all(track_id, artist, title, duration=None, album=None):
    """Ask every enabled source and keep each answer, so the user can choose one. The lyrics
    shown do not change until pick() is called."""
    with _lock:
        order = list(CONFIG["order"])
        enabled = dict(CONFIG["enabled"])
    artist = clean_artist(artist)
    title = clean_title(title)
    names = [name for name in order if name in PROVIDERS and enabled.get(name, True)]
    found = []
    if names:
        pool = ThreadPoolExecutor(max_workers=len(names))
        try:
            futures = [(name, pool.submit(_call_provider, name, artist, title, duration, album))
                       for name in names]
            for name, future in futures:
                outcome = future.result()
                if outcome and outcome[1]:
                    kind, lines = outcome
                    found.append({"source": name, "kind": kind, "lines": _finalize(lines)})
        finally:
            pool.shutdown(wait=False)
    with _lock:
        _candidates.pop(track_id, None)
        _candidates[track_id] = found
        while len(_candidates) > LYRICS_CACHE_ENTRIES:
            _candidates.pop(next(iter(_candidates)))
    return found


def describe(index, candidate):
    """What the web page shows for one choice: the source, its kind, a short sample, and its index."""
    sample = [line["text"] for line in candidate["lines"] if line["text"]][:2]
    return {"index": index, "source": candidate["source"], "word": candidate["kind"] == "word",
            "sample": sample, "count": len(candidate["lines"])}


def pick(track_id, index):
    """Use the choice at `index` from the last search for this track. False if it is not there."""
    with _lock:
        found = _candidates.get(track_id) or []
        if not (0 <= index < len(found)):
            return False
        chosen = found[index]
    _store(track_id, _make_result(chosen["kind"], chosen["source"], chosen["lines"]))
    return True



# ---------- Test source (free, no key) ----------

def test_lookup(artist, title):
    """Search every enabled source one at a time, in the user's order, and stop at the first one
    with lyrics. Returns a log: each source's time and outcome, then the lyric found. It does not
    change any saved result."""
    artist, title = clean_artist(artist), clean_title(title)
    with _lock:
        order = list(CONFIG["order"])
        enabled = dict(CONFIG["enabled"])
    names = [name for name in order if name in PROVIDERS and enabled.get(name, True)]
    log = []
    if "AMLL TTML DB" in names and _amll_index["entries"] is None:
        started = time.time()
        try:
            _amll_load_index()          # the test waits for the index, so AMLL is really searched
            log.append(f"AMLL index loaded ({time.time() - started:.1f} s)")
        except Exception as error:
            log.append(f"AMLL index failed: {type(error).__name__}: {error}")
    found = None
    for name in names:
        started = time.time()
        try:
            outcome = PROVIDERS[name](artist, title, None, album=None)
        except Exception as error:
            log.append(f"{name}: error {type(error).__name__}: {error} ({time.time() - started:.1f} s)")
            continue
        elapsed = time.time() - started
        if outcome and outcome[1]:
            log.append(f"{name}: found {len(outcome[1])} lines, {outcome[0]} timed ({elapsed:.1f} s)")
            found = (name, outcome[0], outcome[1])
            break
        log.append(f"{name}: no lyrics ({elapsed:.1f} s)")
    if found is None:
        log.append("No source had lyrics for this song.")
        return "\n".join(log)
    name, kind, lines = found
    preview = _finalize(lines)[:20]
    log.append("")
    log.append(f"Lyric from {name}:")
    log.extend(f"[{int(line['time'] // 60):02d}:{line['time'] % 60:05.2f}] {line['text']}" for line in preview)
    if len(lines) > 20:
        log.append(f"... ({len(lines) - 20} more lines)")
    return "\n".join(log)


# ---------- Sequential search for the lyric dialog ----------
# The sources are asked one at a time, in the user's order. Each one that returns lyrics is added to
# the list at once, so the first found is shown first and the next ones stack below it. A source that
# gives nothing, or does not answer in time, is skipped and the search moves on.

_searching = {}      # track_id -> {"running": bool, "current": source name or None}


def _stream_worker(track_id, artist, title, duration, album):
    with _lock:
        order = list(CONFIG["order"])
        enabled = dict(CONFIG["enabled"])
    artist = clean_artist(artist)
    title = clean_title(title)
    names = [name for name in order if name in PROVIDERS and enabled.get(name, True)]
    try:
        for name in names:
            with _lock:
                _searching[track_id] = {"running": True, "current": name}
            outcome = _call_provider(name, artist, title, duration, album)
            if outcome and outcome[1]:
                kind, lines = outcome
                candidate = {"source": name, "kind": kind, "lines": _finalize(lines)}
                with _lock:
                    _candidates.setdefault(track_id, []).append(candidate)
    except Exception:
        traceback.print_exc()
    finally:
        with _lock:
            _searching[track_id] = {"running": False, "current": None}


def start_search(track_id, artist, title, duration=None, album=None):
    """Start the sequential search for this track. A search already running is left alone."""
    with _lock:
        if _searching.get(track_id, {}).get("running"):
            return False
        _candidates[track_id] = []
        _searching[track_id] = {"running": True, "current": None}
    threading.Thread(target=_stream_worker, args=(track_id, artist, title, duration, album),
                     daemon=True).start()
    return True


def candidate_status(track_id):
    """What the dialog shows now: whether the search is still running, which source it is asking,
    and every lyric found so far (in the order they were found), with full text."""
    with _lock:
        state = _searching.get(track_id, {"running": False, "current": None})
        found = list(_candidates.get(track_id, []))
    return {"running": state["running"], "current": state["current"],
            "candidates": [describe(i, c) for i, c in enumerate(found)]}


def describe(index, candidate):
    """What the web page shows for one choice: the source, its kind, a short sample, the full text
    (every line) and its index. This overrides the earlier describe() because it is defined later."""
    texts = [line["text"] for line in candidate["lines"] if line["text"]]
    return {"index": index, "source": candidate["source"], "word": candidate["kind"] == "word",
            "sample": texts[:2], "count": len(candidate["lines"]), "lines": texts}

# ============================================================================================
# Navidrome lyrics plugin providers, ported from J0R6IT0/navidrome-lyrics-plugin (Rust) to Python.
#   lrcmux  (api.lrcmux.dev, word-by-word or line-by-line)
#   NetEase (music.163.com, YRC word-by-word or LRC line-by-line)
#   KuGou   (KRC word-by-word or LRC line-by-line)
#
# MIT License
#
# Copyright (c) 2026 Jorge Pardo
#
# Permission is hereby granted, free of charge, to any person obtaining a copy
# of this software and associated documentation files (the "Software"), to deal
# in the Software without restriction, including without limitation the rights
# to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
# copies of the Software, and to permit persons to whom the Software is
# furnished to do so, subject to the following conditions:
#
# The above copyright notice and this permission notice shall be included in all
# copies or substantial portions of the Software.
#
# THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
# IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
# FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
# AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
# LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
# OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
# SOFTWARE.
# ============================================================================================

import base64
import zlib

NAV_TOLERANCE = 3.0       # seconds a song may differ from the one searched and still match
BROWSER_UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
              "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")
BROWSER_HEADERS = {"User-Agent": BROWSER_UA, "Referer": "https://music.163.com"}


def _duration_ok(found_seconds, duration):
    """True when a song's length is within NAV_TOLERANCE of the one searched (or either is unknown)."""
    if not duration or not found_seconds:
        return True
    return abs(float(found_seconds) - float(duration)) <= NAV_TOLERANCE


# ---------- lrcmux ----------
LRCMUX_API = "https://api.lrcmux.dev"
LRCMUX_SOURCES = ["deezer", "genius", "kugou", "lrclib", "netease", "ytmusic"]


def _from_lrcmux(artist, title, duration, album=None):
    params = {"artist": artist, "title": title, "album": album or "",
              "sources": ",".join(LRCMUX_SOURCES)}
    if duration:
        params["duration"] = int(duration)
    data = _get_json(f"{LRCMUX_API}/get?{urlencode(params)}")
    if not isinstance(data, dict):
        return None
    meta = data.get("meta") or {}
    if meta.get("instrumental"):
        return None
    if (meta.get("source") or {}).get("id") not in LRCMUX_SOURCES:
        return None
    if not _duration_ok((data.get("track") or {}).get("duration"), duration):
        return None
    lines = []
    for entry in data.get("lines") or []:
        text = (entry.get("text") or "").strip()
        if not text or entry.get("start") is None:
            continue
        words = []
        for w in entry.get("words") or []:
            word_text = (w.get("text") or "").strip()
            if not word_text or w.get("start") is None:
                continue
            end = w["end"] / 1000.0 if w.get("end") is not None else None
            words.append((w["start"] / 1000.0, word_text, end))
        lines.append({"time": entry["start"] / 1000.0, "text": text, "words": words})
    if not lines:
        return None
    lines.sort(key=lambda item: item["time"])
    kind = "word" if any(line["words"] for line in lines) else "line"
    return kind, lines


# ---------- NetEase ----------
NETEASE_SEARCH = "https://music.163.com/api/search/get"
NETEASE_LYRIC = "https://music.163.com/api/song/lyric/v1"
YRC_LINE = re.compile(r"^\[(\d+),\d+\](.*)$")
YRC_WORD = re.compile(r"\((\d+),(\d+),-?\d+\)([^(]*)")


def _lyric_text(block):
    return ((block or {}).get("lyric") or "").strip()


def _yrc_lines(yrc):
    """NetEase YRC: '[lineStart,lineDur](wordStart,wordDur,0)word(...)word', times in milliseconds."""
    lines = []
    for raw in yrc.splitlines():
        match = YRC_LINE.match(raw.strip())
        if not match:
            continue
        start = int(match.group(1)) / 1000.0
        words = []
        for w in YRC_WORD.finditer(match.group(2)):
            word_start = int(w.group(1)) / 1000.0
            words.append((word_start, w.group(3), word_start + int(w.group(2)) / 1000.0))
        text = "".join(word[1] for word in words).strip()
        if words and text:
            lines.append({"time": start, "text": text, "words": words})
    lines.sort(key=lambda item: item["time"])
    return lines


def _from_netease(artist, title, duration, album=None):
    query = f"{artist} {title}".strip()
    search = _get_json(f"{NETEASE_SEARCH}?{urlencode({'s': query, 'type': 1, 'limit': 20, 'offset': 0})}",
                       headers=BROWSER_HEADERS)
    songs = (((search or {}).get("result")) or {}).get("songs") or []
    song = None
    for candidate in songs:
        ms = candidate.get("duration")
        if duration and ms and not _duration_ok(ms / 1000.0, duration):
            continue
        song = candidate
        break
    if song is None:
        return None
    data = _get_json(f"{NETEASE_LYRIC}?{urlencode({'id': song['id'], 'lv': -1, 'kv': -1, 'tv': -1, 'yv': 1})}",
                     headers=BROWSER_HEADERS) or {}
    if data.get("pureMusic"):
        return None
    yrc = _lyric_text(data.get("yrc"))
    if yrc:
        lines = _yrc_lines(yrc)
        if lines:
            return "word", lines
    lrc = _lyric_text(data.get("lrc"))
    if lrc:
        lines = parse_lrc(lrc)          # JSON metadata lines have no [mm:ss] stamp, so they are skipped
        if lines:
            return "line", lines
    return None


# ---------- KuGou ----------
KUGOU_SONG = "http://mobilecdn.kugou.com/api/v3/search/song"
KUGOU_SEARCH = "https://lyrics.kugou.com/search"
KUGOU_DOWNLOAD = "https://lyrics.kugou.com/download"
KRC_KEY = bytes([0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47,
                 0x51, 0x36, 0x31, 0x2d, 0xce, 0xd2, 0x6e, 0x69])
KRC_LINE = re.compile(r"^\[(\d+),\d+\](.*)$")
KRC_WORD = re.compile(r"<(\d+),(\d+),-?\d+>([^<]*)")


def _krc_decrypt(raw):
    """KuGou KRC: 'krc1' header, then XOR with a fixed key, then zlib."""
    if len(raw) <= 4 or raw[:4] != b"krc1":
        raise ValueError("missing krc1 header")
    body = bytes(b ^ KRC_KEY[i % len(KRC_KEY)] for i, b in enumerate(raw[4:]))
    return zlib.decompress(body).decode("utf-8")


def _krc_lines(krc):
    lines = []
    for raw in krc.splitlines():
        match = KRC_LINE.match(raw.strip())
        if not match:
            continue
        start = int(match.group(1))
        words = []
        for w in KRC_WORD.finditer(match.group(2)):
            word_start = start + int(w.group(1))
            words.append((word_start / 1000.0, w.group(3), (word_start + int(w.group(2))) / 1000.0))
        text = "".join(word[1] for word in words).strip()
        if words and text:
            lines.append({"time": start / 1000.0, "text": text, "words": words})
    lines.sort(key=lambda item: item["time"])
    return lines


def _kugou_download(candidate, fmt):
    data = _get_json(f"{KUGOU_DOWNLOAD}?{urlencode({'ver': 1, 'client': 'pc', 'id': candidate['id'], 'accesskey': candidate['accesskey'], 'fmt': fmt, 'charset': 'utf8'})}",
                     headers=BROWSER_HEADERS) or {}
    content = data.get("content")
    return base64.b64decode(content) if content else None


def _from_kugou(artist, title, duration, album=None):
    keyword = f"{title} {artist}".strip()
    search = _get_json(f"{KUGOU_SONG}?{urlencode({'format': 'json', 'keyword': keyword, 'page': 1, 'pagesize': 10, 'showtype': 1})}",
                       headers=BROWSER_HEADERS) or {}
    songs = ((search.get("data") or {}).get("info")) or []
    song = None
    for candidate in songs:
        if duration and candidate.get("duration") and not _duration_ok(candidate["duration"], duration):
            continue
        song = candidate
        break
    if song is None:
        return None
    if ((song.get("trans_param") or {}).get("language")) == "纯音乐":
        return None                     # instrumental
    found = _get_json(f"{KUGOU_SEARCH}?{urlencode({'ver': 1, 'man': 'yes', 'client': 'mobi', 'keyword': '', 'duration': song.get('duration') or 0, 'hash': song['hash'], 'album_audio_id': ''})}",
                      headers=BROWSER_HEADERS) or {}
    candidates = found.get("candidates") or []
    if not candidates:
        return None
    candidate = candidates[0]
    if int(candidate.get("krctype") or 0) != 0:
        raw = _kugou_download(candidate, "krc")
        if raw:
            try:
                lines = _krc_lines(_krc_decrypt(raw))
                if lines:
                    return "word", lines
            except Exception:
                traceback.print_exc()   # a bad KRC falls through to the plain LRC below
    raw = _kugou_download(candidate, "lrc")
    if raw:
        lines = parse_lrc(raw.decode("utf-8", errors="replace"))
        if lines:
            return "line", lines
    return None


# ---------- Register: Navidrome providers come first, the others stay as fallbacks ----------
NAVIDROME_PROVIDERS = {
    "lrcmux": _from_lrcmux,
    "NetEase": _from_netease,
    "KuGou": _from_kugou,
}
PROVIDERS.update(NAVIDROME_PROVIDERS)
for _name in NAVIDROME_PROVIDERS:
    if _name not in ALL_SOURCES:
        ALL_SOURCES.append(_name)
    CONFIG["enabled"][_name] = True
_front = ["LRCLIB", "lrcmux", "NetEase", "KuGou"]
CONFIG["order"] = [n for n in _front if n in PROVIDERS] + [n for n in CONFIG["order"] if n not in _front]

# ---------- Lyric test: all sources in order, or one chosen source ----------
# Replaces the earlier test_lookup() (this definition comes later in the file, so it is the one used).

def test_lookup(artist, title, only=None):
    """Lyric test. With only=None, asks every enabled source in the user's order and stops at the first
    one with lyrics. With only=<source name>, asks just that source and reports what it returned.
    It does not change any saved result."""
    artist, title = clean_artist(artist), clean_title(title)
    with _lock:
        order = list(CONFIG["order"])
        enabled = dict(CONFIG["enabled"])
    names = [name for name in order if name in PROVIDERS and enabled.get(name, True)]
    if only:
        if only not in PROVIDERS:
            return f"Unknown source: {only}"
        names = [only]
    log = []
    if "AMLL TTML DB" in names and _amll_index["entries"] is None:
        started = time.time()
        try:
            _amll_load_index()          # the test waits for the index, so AMLL is really searched
            log.append(f"AMLL index loaded ({time.time() - started:.1f} s)")
        except Exception as error:
            log.append(f"AMLL index failed: {type(error).__name__}: {error}")
    found = None
    for name in names:
        started = time.time()
        try:
            outcome = PROVIDERS[name](artist, title, None, album=None)
        except Exception as error:
            log.append(f"{name}: error {type(error).__name__}: {error} ({time.time() - started:.1f} s)")
            continue
        elapsed = time.time() - started
        if outcome and outcome[1]:
            log.append(f"{name}: found {len(outcome[1])} lines, {outcome[0]} timed ({elapsed:.1f} s)")
            found = (name, outcome[0], outcome[1])
            break
        log.append(f"{name}: no lyrics ({elapsed:.1f} s)")
    if found is None:
        log.append("No source had lyrics for this song.")
        return "\n".join(log)
    name, kind, lines = found
    preview = _finalize(lines)[:20]
    log.append("")
    log.append(f"Lyric from {name}:")
    log.extend(f"[{int(line['time'] // 60):02d}:{line['time'] % 60:05.2f}] {line['text']}" for line in preview)
    if len(lines) > 20:
        log.append(f"... ({len(lines) - 20} more lines)")
    return "\n".join(log)
