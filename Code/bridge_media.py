"""ImmersiveLyrico+ media reader (client): reads what Windows is playing, the album art, the video search and the
stream relay. The web server (bridge.py) imports this file. It is not run on its own."""
import asyncio
import atexit
import collections
import datetime
import io
import json
import subprocess
import sys
import os
import re
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request

# Windows reads playback through the system media controls (winrt). Other systems use MPRIS (below).
if sys.platform == "win32":
    from winrt.windows.media.control import (
        GlobalSystemMediaTransportControlsSessionManager as SessionManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as PlaybackStatus,
    )
    from winrt.windows.storage.streams import DataReader
else:
    SessionManager = None
    PlaybackStatus = None
    DataReader = None

import lyrics_sources as LS

HOST = "127.0.0.1"
PORT = 8765
FULL_POLL = 0.5            # seconds between checks for a new track or a new app
FAST_POLL = 0.25           # seconds between checks of play state and pending reads
READ_INTERVAL = 30.0       # read the timeline at least this often while a track is shown
END_MARGIN = 1.5           # read again when a track is this close to its end
TOGGLE_READ_DELAY = 0.3    # wait this long after play/pause before reading the timeline
READ_RETRIES = 5           # if Windows' timestamp is stale, read again this many times
READ_RETRY_SECONDS = 0.3
STALE_SECONDS = 2.0        # a Windows timestamp older than this is stale
AGE_CAP = 0.5              # most of the timestamp's age added to the position
LYRIC_WAIT_SECONDS = 1.5   # wait this long for the length before searching lyrics
BROWSERS = ("chrome", "msedge", "firefox", "opera", "brave", "vivaldi", "chromium")
OUTPUT_OPTIONS = ("Auto", "Spotify", "YouTube", "YouTube Music")
TITLE_SUFFIX = re.compile(r"[ ]*[-|][ ]*(youtube music|youtube|spotify web player|spotify)[ ]*$",
                          re.IGNORECASE)
ART_CACHE_SIZE = 8
USER_AGENT_ART = "ImmersiveLyrico+/1.0 (web)"

HERE = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(os.path.dirname(HERE), "Data")
SITE = os.path.join(DATA_DIR, "web")
SETTINGS_FILE = os.path.join(DATA_DIR, "bridge_settings.json")
CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
}

_lock = threading.Lock()
_current = {"track": None}          # the track being shown: id, title, artist, album, app
_snap = {"position": 0.0, "duration": None, "playing": False, "read_at": 0.0,
         "seq": 0, "reason": "none"}
_art = {"id": None, "bytes": None, "cache": collections.OrderedDict(), "alt": None, "bg_alt": None}
_art_candidates = {}            # track id -> artwork choices from the last search
_commands = collections.deque()     # actions from the web pages, run on the reader thread

SETTING_KEYS = ("output", "word_first", "sources", "retry", "fast", "guarantee", "save_lyrics", "save_slow",
                "yt_browser")
YT_BROWSERS = ("brave", "chrome", "edge", "firefox", "opera", "vivaldi")
YT_COOKIE_FILE = os.path.join(DATA_DIR, "ytmusic_cookies.txt")   # the sign-in cookies, kept in Data
DEFAULT_SETTINGS = {
    "output": "Auto",
    "word_first": False,                 # prefer word-by-word lyrics
    "sources": [{"name": n, "enabled": True} for n in LS.ALL_SOURCES],
    "retry": True,
    "fast": True,
    "guarantee": False,                  # keep searching for artwork and lyrics (video too, when shown)
    "save_lyrics": False,                # SaveLyric: save each found lyric (.lrc file and lyrichistory.json entry)
    "save_slow": False,
    "yt_browser": "",                    # the browser the YouTube Music sign-in was copied from                  # SaveThirdy: save only the lyrics that took over 30 seconds to find
}
_settings = json.loads(json.dumps(DEFAULT_SETTINGS))


# ---------- Settings ----------

def _clean_sources(raw):
    """Known sources only, in saved order, with any missing ones added at the end."""
    known = list(LS.ALL_SOURCES)
    result, seen = [], []
    for item in raw if isinstance(raw, list) else []:
        if not isinstance(item, dict):
            continue
        name = item.get("name")
        if name in known and name not in seen:
            seen.append(name)
            result.append({"name": name, "enabled": bool(item.get("enabled", True))})
    for name in known:
        if name not in seen:
            result.append({"name": name, "enabled": True})
    return result


def _apply_lyric_settings():
    LS.configure(order=[s["name"] for s in _settings["sources"]],
                 enabled={s["name"]: s["enabled"] for s in _settings["sources"]},
                 word_first=_settings["word_first"], retry=_settings["retry"],
                 fast=_settings["fast"], guarantee=_settings["guarantee"],
                 save=_settings["save_lyrics"], save_slow=_settings["save_slow"])


def _load_settings():
    """Load the saved bridge settings. A file that cannot be parsed is kept under a new name and the
    defaults are used, so the next save cannot silently overwrite it."""
    if os.path.exists(SETTINGS_FILE):
        try:
            with open(SETTINGS_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
            if not isinstance(data, dict):
                raise ValueError("the file does not hold a settings object")
            _merge_settings(data, strict=False)
        except OSError as error:
            print(f"[settings] could not read {SETTINGS_FILE}: {error}", flush=True)
        except ValueError as error:
            _keep_unreadable_settings(error)
    _apply_lyric_settings()


def _keep_unreadable_settings(error):
    """Move a settings file that cannot be parsed to a new name, so it is not overwritten."""
    kept = os.path.join(DATA_DIR, "bridge_settings.unreadable-" + time.strftime("%Y%m%d-%H%M%S") + ".json")
    try:
        os.replace(SETTINGS_FILE, kept)
        print(f"[settings] {SETTINGS_FILE} could not be read ({error}). It was kept as {kept}. "
              "The defaults are in use.", flush=True)
    except OSError as move_error:
        print(f"[settings] {SETTINGS_FILE} could not be read ({error}) and could not be moved "
              f"({move_error}). The defaults are in use.", flush=True)


def _merge_settings(data, strict=True):
    """Take the valid keys from data. With strict on, a bad value raises ValueError. With strict off
    (used at start-up), a bad value is reported and the current value is kept."""
    if "output" in data:
        if data["output"] in OUTPUT_OPTIONS:
            _settings["output"] = data["output"]
        elif strict:
            raise ValueError("unknown music source")
        else:
            print(f"[settings] ignoring unknown music source {data['output']!r}", flush=True)
    if "word_first" in data:
        _settings["word_first"] = bool(data["word_first"])
    if "sources" in data:
        _settings["sources"] = _clean_sources(data["sources"])
    if "retry" in data:
        _settings["retry"] = bool(data["retry"])
    if "fast" in data:
        _settings["fast"] = bool(data["fast"])
    if "guarantee" in data:
        _settings["guarantee"] = bool(data["guarantee"])
    if "save_lyrics" in data:
        _settings["save_lyrics"] = bool(data["save_lyrics"])
    if "save_slow" in data:
        _settings["save_slow"] = bool(data["save_slow"])
    if "yt_browser" in data:
        if data["yt_browser"] in YT_BROWSERS + ("",):
            _settings["yt_browser"] = data["yt_browser"]
        elif strict:
            raise ValueError("unknown browser")
        else:
            print(f"[settings] ignoring unknown browser {data['yt_browser']!r}", flush=True)


# Saving runs on a background thread, so the request handler never waits for the disk.
_settings_dirty = threading.Event()          # set when settings changed and need writing
_settings_file_lock = threading.Lock()       # one writer at a time
_settings_save_error = [None]                # text of the last failed save, or None


def _settings_text():
    with _lock:
        return json.dumps(_settings, indent=4)


def _write_settings_file(text):
    """Write to a temporary file, then replace the real one, so a crash never leaves a half-written file."""
    tmp = SETTINGS_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(text)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, SETTINGS_FILE)


def _settings_writer():
    while True:
        _settings_dirty.wait()
        _settings_dirty.clear()
        try:
            with _settings_file_lock:
                _write_settings_file(_settings_text())
            _settings_save_error[0] = None
        except OSError as error:
            _settings_save_error[0] = str(error)
            print(f"[settings] save failed: {error}", flush=True)
            time.sleep(2.0)
            _settings_dirty.set()            # try again


def _flush_settings():
    """At exit, write any change that has not been written yet."""
    if not _settings_dirty.is_set():
        return
    try:
        with _settings_file_lock:
            _write_settings_file(_settings_text())
    except OSError:
        pass


def _save_settings():
    """Queue a save for the writer thread. Returns False if the last save failed."""
    _settings_dirty.set()
    return _settings_save_error[0] is None


threading.Thread(target=_settings_writer, daemon=True).start()
atexit.register(_flush_settings)


# ---------- Matching and reading Windows ----------

def _matches(app, title, output):
    """The same rules as the desktop app's music source choice."""
    app_compact = app.lower().replace(" ", "")
    title_l = (title or "").lower().strip()
    is_browser = any(b in app.lower() for b in BROWSERS)
    is_ytm = "youtubemusic" in app_compact or (is_browser and title_l.endswith("youtube music"))
    if output == "Auto":
        return True
    if output == "Spotify":
        return "spotify" in app.lower()
    if output == "YouTube Music":
        return is_ytm
    if output == "YouTube":
        return is_browser and not is_ytm
    return False


def _track_id(app, title, artist):
    clean = TITLE_SUFFIX.sub("", title or "").strip().lower() or (title or "").strip().lower()
    return f"{app}|{clean}|{artist or ''}"


async def _choose(manager, output):
    """The playing session (or the current one), as (session, props, app), or None."""
    current = manager.get_current_session()
    current_app = current.source_app_user_model_id if current else None
    candidates = []
    for session in manager.get_sessions():
        app = session.source_app_user_model_id or ""
        props = await session.try_get_media_properties_async()
        if not _matches(app, props.title or "", output):
            continue
        playing = session.get_playback_info().playback_status == PlaybackStatus.PLAYING
        candidates.append(((playing, app == current_app), session, props, app))
    if not candidates:
        return None
    candidates.sort(key=lambda c: c[0], reverse=True)
    return candidates[0][1:]


async def _read_thumbnail(props):
    if props.thumbnail is None:
        return None
    stream = await props.thumbnail.open_read_async()
    if stream.size == 0:
        return None
    reader = DataReader(stream.get_input_stream_at(0))
    await reader.load_async(stream.size)
    buffer = bytearray(stream.size)
    reader.read_bytes(buffer)
    return bytes(buffer)


def _timeline(session):
    """(position, duration, playing, stale). Adds the age of Windows' timestamp, capped, and
    marks the reading stale when that timestamp is too old to trust while playing."""
    tl = session.get_timeline_properties()
    playing = session.get_playback_info().playback_status == PlaybackStatus.PLAYING
    position = tl.position.total_seconds()
    end = tl.end_time.total_seconds()
    stale = False
    try:
        updated = tl.last_updated_time
        if updated.tzinfo is None:
            updated = updated.replace(tzinfo=datetime.timezone.utc)
        age = (datetime.datetime.now(datetime.timezone.utc) - updated).total_seconds()
    except Exception:
        age = None
    if playing and age is not None:
        stale = age > STALE_SECONDS
        if not stale:
            position += min(max(age, 0.0), AGE_CAP)
    return position, (end if end > 0 else None), playing, stale


async def _read_fresh(session):
    """Read the timeline. If Windows' timestamp is stale, wait briefly and read again."""
    for _ in range(READ_RETRIES):
        position, duration, playing, stale = _timeline(session)
        if not stale:
            return position, duration, playing, False
        await asyncio.sleep(READ_RETRY_SECONDS)
    position, duration, playing, _ = _timeline(session)
    return position, duration, playing, True


def _position_now():
    """The position the latest reading implies at this moment."""
    with _lock:
        snap = dict(_snap)
    if snap["playing"]:
        return snap["position"] + (time.time() - snap["read_at"])
    return snap["position"]


async def _poll():
    manager = await SessionManager.request_async()
    session, info = None, None
    next_full = 0.0
    last_playing = None
    want = None                  # reason for the next timeline read, or None
    last_read = 0.0              # monotonic time of the last timeline read
    toggle_read_at = None
    pending_reason = "play/pause"
    end_done = False
    lyric_due = None             # (track info, deadline) waiting to start the lyric search
    while True:
        try:
            now = time.monotonic()
            if now >= next_full:
                next_full = now + FULL_POLL
                with _lock:
                    output = _settings["output"]
                chosen = await _choose(manager, output)
                if chosen is None:
                    if info is not None:
                        session, info = None, None
                        lyric_due = None
                    with _lock:
                        _current["track"] = None     # also clears a track restored at start-up
                    last_playing = None
                else:
                    session, props, app = chosen
                    tid = _track_id(app, props.title, props.artist)
                    if info is None or info["id"] != tid:
                        art = None
                        # A browser tab's Windows thumbnail is usually just the browser's icon, so for
                        # browsers the art is searched online instead (or the placeholder is shown).
                        browser = any(b in app.lower() for b in BROWSERS)
                        if not browser:
                            try:
                                art = await _read_thumbnail(props)
                            except Exception:
                                traceback.print_exc()
                        info = {"id": tid, "title": props.title or "Unknown title",
                                "artist": props.artist or "",
                                "album": getattr(props, "album_title", None) or None,
                                "app": app}
                        with _lock:
                            # Forget the previous song's length, position and reason, so the lyric
                            # search for this song never starts with them.
                            _snap.update(position=0.0, duration=None, playing=False,
                                         read_at=time.time(), reason="none")
                            _art["id"], _art["bytes"] = tid, art
                            _art["cache"].clear()
                            _art["alt"] = None
                            _art["bg_alt"] = None
                            _current["track"] = info
                        _remember_track(info)
                        threading.Thread(target=_prewarm_video,
                                         args=(props.artist or "", props.title or ""), daemon=True).start()
                        if art is None:
                            threading.Thread(target=_search_album_art,
                                             args=(tid, props.artist or "", props.title or "",
                                                   info.get("album")), daemon=True).start()
                        want = "track"
                        end_done = False
                        last_playing = None
                        lyric_due = (info, now + LYRIC_WAIT_SECONDS)

            while _commands:
                action = _commands.popleft()
                if session is None:
                    continue
                if action == "toggle":
                    await session.try_toggle_play_pause_async()
                    pending_reason = "play/pause"
                elif isinstance(action, tuple) and action[0] == "seek":
                    await _seek(session, action[1])
                    pending_reason = "seek"
                else:
                    continue
                toggle_read_at = now + TOGGLE_READ_DELAY

            if toggle_read_at is not None and now >= toggle_read_at:
                toggle_read_at = None
                want = want or pending_reason

            if session is not None:
                playing = session.get_playback_info().playback_status == PlaybackStatus.PLAYING
                if last_playing is not None and playing != last_playing:
                    want = want or "play/pause"
                last_playing = playing

                if now - last_read >= READ_INTERVAL:
                    want = want or "30s check"

                with _lock:
                    duration = _snap["duration"]
                    reason = _snap["reason"]
                if (not end_done and duration and _snap["playing"]
                        and _position_now() >= duration - END_MARGIN):
                    end_done = True
                    want = want or "track end"

                # Start the lyric search once the track's length is known (or after a short wait).
                if lyric_due is not None:
                    tr, deadline = lyric_due
                    if reason == "track" or now >= deadline:
                        LS.request(tr["id"], tr["artist"], tr["title"], duration, tr.get("album"))
                        lyric_due = None

                if want:
                    reason_now, want = want, None
                    position, duration, is_playing, stale = await _read_fresh(session)
                    last_read = time.monotonic()
                    if not stale:
                        with _lock:
                            _snap.update(position=position, duration=duration, playing=is_playing,
                                         read_at=time.time(), seq=_snap["seq"] + 1,
                                         reason=reason_now)
            else:
                last_playing = None
        except Exception:
            traceback.print_exc()
            session, info, next_full = None, None, 0.0
            lyric_due = None
        await asyncio.sleep(FAST_POLL)


ART_SEARCH_TIMEOUT = 8
# Guarantee mode: artwork is searched again after these waits, then the search stops for that track.
ART_GUARANTEE_DELAYS = (5.0, 10.0, 20.0, 40.0, 60.0, 60.0, 60.0, 60.0)


def _search_album_art(tid, artist, title, album):
    """Look for album art online (iTunes' public search) when Windows gives none. Runs in the
    background; the art is used only if the track is still the one playing."""
    headers = {"User-Agent": USER_AGENT_ART}
    terms = [f"{artist} {album}" if album else None, f"{artist} {title}"]
    # Normally one pass. With Guarantee on, keep trying with waits, but only while this track plays.
    waits = ART_GUARANTEE_DELAYS if _settings["guarantee"] else (0.0,)
    for wait in waits:
        if wait:
            time.sleep(wait)
        with _lock:
            if _art["id"] != tid or _art["bytes"] is not None:
                return
        image = _find_album_art(terms, headers)
        if image:
            with _lock:
                if _art["id"] == tid and _art["bytes"] is None:
                    _art["bytes"] = image
                    _art["cache"].clear()
            return


def _find_album_art(terms, headers):
    """One pass over the search terms. Returns the image bytes, or None if nothing was found."""
    from urllib.parse import urlencode
    import urllib.request
    for term in terms:
        if not term or not term.strip():
            continue
        try:
            query = urlencode({"term": term.strip(), "entity": "album", "limit": 1})
            with urllib.request.urlopen(urllib.request.Request(
                    "https://itunes.apple.com/search?" + query, headers=headers),
                    timeout=ART_SEARCH_TIMEOUT) as r:
                results = json.loads(r.read().decode("utf-8")).get("results") or []
            if not results:
                continue
            art_url = (results[0].get("artworkUrl100") or "").replace("100x100bb", "600x600bb")
            if not art_url:
                continue
            with urllib.request.urlopen(urllib.request.Request(art_url, headers=headers),
                                        timeout=ART_SEARCH_TIMEOUT) as r:
                return r.read()
        except Exception:
            continue
    return None


async def _seek(session, seconds):
    """Move the playing app to a position in seconds. Tries the timedelta form first, then ticks."""
    try:
        await session.try_change_playback_position_async(datetime.timedelta(seconds=seconds))
    except TypeError:
        await session.try_change_playback_position_async(int(seconds * 10_000_000))


# ---------- Linux: MPRIS over D-Bus (Spotify, Chromium, Brave, VLC and most players) ----------
MPRIS_PREFIX = "org.mpris.MediaPlayer2."
MPRIS_PATH = "/org/mpris/MediaPlayer2"
MPRIS_PLAYER = "org.mpris.MediaPlayer2.Player"


def _mpris_value(meta, key):
    item = meta.get(key)
    return item.value if item is not None else None


def _mpris_art_bytes(url):
    """The album picture from an MPRIS art address (a file on this computer, or a web address)."""
    if not url:
        return None
    try:
        if url.startswith("file://"):
            with open(urllib.parse.unquote(url[len("file://"):]), "rb") as handle:
                return handle.read()
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT_ART})
        with urllib.request.urlopen(req, timeout=8) as r:
            return r.read()
    except Exception:
        return None


async def _poll_mpris():
    from dbus_next.aio import MessageBus
    from dbus_next import BusType, Message, MessageType

    bus = await MessageBus(bus_type=BusType.SESSION).connect()

    async def call(dest, iface, member, signature="", body=None):
        reply = await bus.call(Message(destination=dest, path=MPRIS_PATH, interface=iface, member=member,
                                       signature=signature, body=body or []))
        if reply.message_type == MessageType.ERROR:
            raise RuntimeError(reply.error_name)
        return reply.body

    async def get(dest, name):
        body = await call(dest, "org.freedesktop.DBus.Properties", "Get", "ss", [MPRIS_PLAYER, name])
        return body[0].value

    async def players():
        names = (await call("org.freedesktop.DBus", "org.freedesktop.DBus", "ListNames"))[0]
        return [n for n in names if n.startswith(MPRIS_PREFIX)]

    info = None
    dest = None
    track_id = None
    art_for = None

    while True:
        try:
            chosen = None
            with _lock:
                output = _settings["output"]
            for name in await players():
                try:
                    status = await get(name, "PlaybackStatus")
                    meta = await get(name, "Metadata")
                except Exception:
                    continue
                title = _mpris_value(meta, "xesam:title") or ""
                if not title:
                    continue
                app = name[len(MPRIS_PREFIX):].split(".")[0]
                if not _matches(app, title, output):
                    continue
                playing = status == "Playing"
                if chosen is None or (playing and not chosen["playing"]):
                    chosen = {"name": name, "app": app, "title": title, "meta": meta, "playing": playing}

            if chosen is None:
                if info is not None:
                    info, dest = None, None
                with _lock:
                    _current["track"] = None
                    _snap.update(playing=False, reason="none", read_at=time.time(), seq=_snap["seq"] + 1)
                await asyncio.sleep(FAST_POLL)
                continue

            meta = chosen["meta"]
            title = chosen["title"]
            artists = _mpris_value(meta, "xesam:artist") or []
            artist = ", ".join(artists) if isinstance(artists, list) else str(artists)
            album = _mpris_value(meta, "xesam:album") or None
            length = _mpris_value(meta, "mpris:length")
            duration = length / 1_000_000 if length else None
            track_id_now = _mpris_value(meta, "mpris:trackid")
            tid = _track_id(chosen["app"], title, artist)
            dest = chosen["name"]
            track_id = track_id_now

            if info is None or info["id"] != tid:
                art_url = _mpris_value(meta, "mpris:artUrl")
                art = _mpris_art_bytes(art_url)
                info = {"id": tid, "title": title, "artist": artist, "album": album, "app": chosen["app"]}
                with _lock:
                    _snap.update(position=0.0, duration=duration, playing=False, read_at=time.time(), reason="none")
                    _art["id"], _art["bytes"] = tid, art
                    _art["cache"].clear()
                    _art["alt"] = None
                    _art["bg_alt"] = None
                    _current["track"] = info
                _remember_track(info)
                threading.Thread(target=_prewarm_video, args=(artist, title), daemon=True).start()
                if art is None:
                    threading.Thread(target=_search_album_art, args=(tid, artist, title, album),
                                     daemon=True).start()
                LS.request(tid, artist, title, duration, album)

            position = (await get(dest, "Position")) / 1_000_000
            with _lock:
                _snap.update(position=position, duration=duration, playing=chosen["playing"],
                             read_at=time.time(), seq=_snap["seq"] + 1, reason="poll")

            while _commands:
                action = _commands.popleft()
                if action == "toggle":
                    await call(dest, MPRIS_PLAYER, "PlayPause")
                elif isinstance(action, tuple) and action[0] == "seek" and track_id:
                    await call(dest, MPRIS_PLAYER, "SetPosition", "ox",
                               [track_id, int(action[1] * 1_000_000)])
        except Exception:
            traceback.print_exc()
            info = None
        await asyncio.sleep(FAST_POLL)


def _run_reader():
    runner = _poll if SessionManager is not None else _poll_mpris
    while True:
        try:
            asyncio.run(runner())
        except Exception:
            traceback.print_exc()
            time.sleep(FULL_POLL)


# ---------- Album art ----------

def _art_bytes(size, kind="album"):
    """Album or background art at size x size (centre-cropped), or the original when size is 0.
    A chosen artwork replaces the automatic one: for the album, and for the background too unless
    a background-only choice was made."""
    with _lock:
        if kind == "bg":
            raw = _art["bg_alt"] or _art["alt"] or _art["bytes"]
        else:
            raw = _art["alt"] or _art["bytes"]
        ident = _art["id"]
        cache = _art["cache"]
        cache_key = f"{kind}:{size}"
        if raw is None:
            return None
        if size <= 0:
            return raw
        if cache_key in cache:
            return cache[cache_key]
    try:
        from PIL import Image
    except ImportError:
        return raw
    try:
        resample = getattr(Image, "Resampling", Image).LANCZOS
        img = Image.open(io.BytesIO(raw)).convert("RGB")
        side = min(img.size)
        left, top = (img.width - side) // 2, (img.height - side) // 2
        img = img.crop((left, top, left + side, top + side)).resize((size, size), resample)
        buf = io.BytesIO()
        img.save(buf, "JPEG", quality=90)
        data = buf.getvalue()
    except Exception:
        traceback.print_exc()
        return raw
    with _lock:
        if _art["id"] == ident:
            cache[cache_key] = data
            while len(cache) > ART_CACHE_SIZE:
                cache.popitem(last=False)
    return data


def _itunes_albums(term, limit=10):
    """Album covers from iTunes' public search: a small thumbnail and the full-size address."""
    from urllib.parse import urlencode
    query = urlencode({"term": term, "entity": "album", "limit": limit})
    with urllib.request.urlopen(urllib.request.Request(
            "https://itunes.apple.com/search?" + query, headers={"User-Agent": USER_AGENT_ART}),
            timeout=ART_SEARCH_TIMEOUT) as response:
        results = json.loads(response.read().decode("utf-8")).get("results") or []
    found = []
    for item in results:
        art = item.get("artworkUrl100") or ""
        if not art:
            continue
        found.append({
            "name": f"{item.get('collectionName', '')} - {item.get('artistName', '')}",
            "thumb": art.replace("100x100bb", "300x300bb"),
            "full": art.replace("100x100bb", "600x600bb"),
        })
    return found


# ---------- Music videos (yt-dlp search, no API key) ----------
# Same rules as the desktop's VideoSource.py: YouTube and YouTube Music results, and a video is
# a match only when its length is close to the song's length.

VIDEO_DURATION_TOLERANCE = 8     # seconds of difference allowed between song and video


def _is_video_match(video, title, duration, tolerance=VIDEO_DURATION_TOLERANCE):
    video_len = video.get("duration")
    if duration and video_len:
        return abs(video_len - duration) <= tolerance
    return bool(title) and title.lower() in (video.get("title") or "").lower()


def _ytdlp_search(query):
    """YouTube and YouTube Music results for one query, with duplicates removed.
    Raises ImportError when yt-dlp is not installed."""
    import yt_dlp
    options = {"quiet": True, "no_warnings": True, "skip_download": True,
               "extract_flat": "in_playlist", "socket_timeout": 10, "retries": 1}
    found, seen = [], set()
    with yt_dlp.YoutubeDL(_with_cookies(options)) as ydl:
        for prefix in ("ytsearch8", "ytmsearch5"):       # YouTube, then YouTube Music
            try:
                info = ydl.extract_info(f"{prefix}:{query}", download=False)
            except Exception:
                continue
            for entry in (info or {}).get("entries") or []:
                video_id = entry.get("id") if entry else None
                if not video_id or video_id in seen:
                    continue
                seen.add(video_id)
                found.append({"id": video_id,
                              "title": entry.get("title") or "",
                              "thumb": f"https://i.ytimg.com/vi/{video_id}/mqdefault.jpg",
                              "channel": entry.get("channel") or entry.get("uploader") or "",
                              "duration": entry.get("duration")})
    return found


VIDEO_STREAM_SECONDS = 3600      # a resolved stream address is reused for this long
class BoundedCache(collections.OrderedDict):
    """A dict that keeps only the most recent `limit` entries. Old entries are dropped when full."""
    def __init__(self, limit):
        super().__init__()
        self.limit = limit

    def __setitem__(self, key, value):
        if key in self:
            self.move_to_end(key)
        super().__setitem__(key, value)
        while len(self) > self.limit:
            self.popitem(last=False)


_stream_cache = BoundedCache(60)     # (video id, height) -> (url, headers, time)
_caption_cache = {}              # video id -> caption file address, or None


def _clean_height(value):
    try:
        height = int(value)
    except (TypeError, ValueError):
        return 480
    return height if height in (240, 360, 480, 720) else 480


def _resolve_stream(video_id, height=480):
    """A direct stream address for the video at up to `height` pixels, from yt-dlp. Playing the
    stream itself (not the YouTube embed) means videos that refuse embedding still play."""
    key = (video_id, height)
    hit = _stream_cache.get(key)
    if hit and time.monotonic() - hit[2] < VIDEO_STREAM_SECONDS:
        return hit[0], hit[1]
    import yt_dlp
    options = {"quiet": True, "no_warnings": True, "noplaylist": True, "skip_download": True,
               "socket_timeout": 10,
               "format": (f"b[height<={height}][ext=mp4]/bv*[height<={height}][ext=mp4]/"
                          f"b[height<={height}]/bv*[height<={height}]")}
    with yt_dlp.YoutubeDL(_with_cookies(options)) as ydl:
        info = ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=False)
    url = (info or {}).get("url")
    if not url:
        raise RuntimeError("no stream address")
    headers = (info or {}).get("http_headers") or {}
    _stream_cache[key] = (url, headers, time.monotonic())
    return url, headers


def _resolve_audio(video_id):
    """A direct address for the audio of a song (no picture), from yt-dlp. Used when the YouTube
    embed refuses a song, so it still plays."""
    key = (video_id, "audio")
    hit = _stream_cache.get(key)
    if hit and time.monotonic() - hit[2] < VIDEO_STREAM_SECONDS:
        return hit[0], hit[1]
    import yt_dlp
    options = {"quiet": True, "no_warnings": True, "noplaylist": True, "skip_download": True,
               "socket_timeout": 10,
               "format": "bestaudio[ext=m4a]/bestaudio/best"}
    with yt_dlp.YoutubeDL(_with_cookies(options)) as ydl:
        info = ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=False)
    url = (info or {}).get("url")
    if not url:
        raise RuntimeError("no audio address")
    headers = (info or {}).get("http_headers") or {}
    _stream_cache[key] = (url, headers, time.monotonic())
    return url, headers


def _resolve_captions(video_id):
    """Address of the song's captions (WebVTT) from YouTube, English first. None if there are none."""
    if video_id in _caption_cache:
        return _caption_cache[video_id]
    import yt_dlp
    options = {"quiet": True, "no_warnings": True, "noplaylist": True, "skip_download": True,
               "socket_timeout": 10}
    with yt_dlp.YoutubeDL(_with_cookies(options)) as ydl:
        info = ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=False) or {}
    found = None
    for pool in (info.get("subtitles") or {}, info.get("automatic_captions") or {}):
        for lang in sorted(pool, key=lambda l: (not l.startswith("en"), l)):
            for fmt in pool[lang] or []:
                if fmt.get("ext") == "vtt" and fmt.get("url"):
                    found = fmt["url"]
                    break
            if found:
                break
        if found:
            break
    _caption_cache[video_id] = found
    return found


# ---------- YouTube Music sign-in ----------
# The user signs in on music.youtube.com in their own browser. ImmersiveLyrico+ then copies the sign-in
# cookies from that browser (yt-dlp reads them) into Data/ytmusic_cookies.txt. The password
# is never seen or stored by ImmersiveLyrico+.

YT_LOGIN_COOKIES = ("SAPISID", "__Secure-3PAPISID", "SID", "__Secure-1PSID")


def _with_cookies(options):
    """Add the saved sign-in to yt-dlp options, when there is one."""
    if os.path.isfile(YT_COOKIE_FILE):
        options["cookiefile"] = YT_COOKIE_FILE
    return options


def _has_login(path):
    import http.cookiejar
    try:
        jar = http.cookiejar.MozillaCookieJar(path)
        jar.load(ignore_discard=True, ignore_expires=True)
    except (OSError, http.cookiejar.LoadError):
        return False
    return any(c.name in YT_LOGIN_COOKIES for c in jar)


def yt_connected():
    return os.path.isfile(YT_COOKIE_FILE) and _has_login(YT_COOKIE_FILE)


def yt_import_cookies(text):
    """Save a cookies.txt file exported from the browser (the Netscape format). Checks it holds a
    YouTube Music sign-in before keeping it. Raises ValueError with a message when it does not."""
    if not isinstance(text, str) or len(text) > 2_000_000 or "\t" not in text:
        raise ValueError("That is not a cookies.txt file.")
    os.makedirs(os.path.dirname(YT_COOKIE_FILE), exist_ok=True)
    tmp = YT_COOKIE_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(text)
    if not _has_login(tmp):
        os.remove(tmp)
        raise ValueError("No YouTube Music sign-in was found in that file. Export it while signed in to music.youtube.com.")
    os.replace(tmp, YT_COOKIE_FILE)
    _stream_cache.clear()
    _yt_account["info"] = None


# One-click sign-in: ImmersiveLyrico+ opens its own browser window (a separate profile, with a debugging port
# on this computer only). The user signs in there. ImmersiveLyrico+ reads the cookies over that port, saves
# them with yt_import_cookies, and closes the window. No extension, no closed browser needed.
YT_PROFILE_DIR = os.path.join(DATA_DIR, "ytmusic_browser")
YT_DEBUG_PORT = 9333
YT_SIGNIN_SECONDS = 600
_yt_signin = {"state": "idle", "message": ""}    # idle, waiting, done or failed


def _find_browser():
    import shutil
    candidates = [
        os.path.expandvars(r"%ProgramFiles%\BraveSoftware\Brave-Browser\Application\brave.exe"),
        os.path.expandvars(r"%LocalAppData%\BraveSoftware\Brave-Browser\Application\brave.exe"),
        os.path.expandvars(r"%ProgramFiles%\Google\Chrome\Application\chrome.exe"),
        os.path.expandvars(r"%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"),
    ]
    for path in candidates:
        if os.path.isfile(path):
            return path
    # Linux (and macOS) names for the same browsers.
    for name in ("brave", "brave-browser", "chrome", "google-chrome", "chromium", "chromium-browser", "msedge"):
        found = shutil.which(name)
        if found:
            return found
    for path in ("/usr/bin/brave-browser", "/opt/brave.com/brave/brave", "/usr/bin/google-chrome",
                 "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium",
                 "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
                 "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"):
        if os.path.isfile(path):
            return path
    return None


def _devtools_call(method, params=None, timeout=5):
    """Run one DevTools command on the ImmersiveLyrico+ browser window. Returns its result, or None if the
    window is not up yet."""
    import json
    import urllib.request
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{YT_DEBUG_PORT}/json/version", timeout=2) as r:
            ws_url = json.load(r).get("webSocketDebuggerUrl")
    except (OSError, ValueError):
        return None
    import websocket                                  # pip install websocket-client
    ws = websocket.create_connection(ws_url, timeout=timeout)
    try:
        ws.send(json.dumps({"id": 1, "method": method, "params": params or {}}))
        while True:
            message = json.loads(ws.recv())
            if message.get("id") == 1:
                return message.get("result") or {}
    finally:
        ws.close()


def _netscape_text(cookies):
    """Cookies from DevTools as Netscape cookies.txt lines, for YouTube and Google only."""
    lines = ["# Netscape HTTP Cookie File"]
    for c in cookies:
        domain = c.get("domain", "")
        if "youtube.com" not in domain and "google.com" not in domain:
            continue
        expires = c.get("expires") or 0
        lines.append("\t".join([
            domain, "TRUE" if domain.startswith(".") else "FALSE", c.get("path", "/"),
            "TRUE" if c.get("secure") else "FALSE", str(int(expires) if expires > 0 else 0),
            c["name"], c["value"],
        ]))
    return "\n".join(lines) + "\n"


def _yt_signin_watch():
    deadline = time.monotonic() + YT_SIGNIN_SECONDS
    try:
        while time.monotonic() < deadline:
            time.sleep(3)
            try:
                result = _devtools_call("Storage.getCookies")
            except ImportError:
                _yt_signin.update(state="failed", message="Run: pip install websocket-client")
                return
            except Exception:
                result = None
            if not result or "cookies" not in result:
                continue
            text = _netscape_text(result["cookies"])
            try:
                yt_import_cookies(text)
            except ValueError:
                continue                              # signed in part way: keep waiting
            try:
                _devtools_call("Browser.close")
            except Exception:
                pass
            _yt_signin.update(state="done", message="Connected. ImmersiveLyrico+ uses your YouTube Music sign-in.")
            return
        _yt_signin.update(state="failed", message="Sign-in timed out. Try again.")
    except Exception as error:
        _yt_signin.update(state="failed", message=f"Sign-in failed: {error}")


def yt_signin_window():
    """Open the ImmersiveLyrico+ browser window on YouTube Music and start watching for the sign-in."""
    if _yt_signin["state"] == "waiting":
        return
    browser = _find_browser()
    if not browser:
        raise ValueError("No Brave, Chrome or Edge was found on this computer.")
    os.makedirs(YT_PROFILE_DIR, exist_ok=True)
    subprocess.Popen([browser, f"--user-data-dir={YT_PROFILE_DIR}",
                      f"--remote-debugging-port={YT_DEBUG_PORT}", "--no-first-run",
                      "https://music.youtube.com/"])
    _yt_signin.update(state="waiting", message="Sign in to YouTube Music in the window that opened.")
    threading.Thread(target=_yt_signin_watch, daemon=True).start()


_yt_account = {"at": 0.0, "info": None}     # the account name and picture, kept for an hour


def yt_account():
    """Whether YouTube Music is connected, and the account's name and picture when they can be read.
    The name and picture come from the music.youtube.com page, so they are best effort."""
    if not yt_connected():
        return {"connected": False, "name": "", "photo": ""}
    if _yt_account["info"] and time.monotonic() - _yt_account["at"] < 3600:
        return dict(_yt_account["info"], connected=True)
    info = {"name": "", "photo": ""}
    try:
        import http.cookiejar
        jar = http.cookiejar.MozillaCookieJar(YT_COOKIE_FILE)
        jar.load(ignore_discard=True, ignore_expires=True)
        header = "; ".join(f"{c.name}={c.value}" for c in jar
                           if "youtube.com" in c.domain or "google.com" in c.domain)
        request = urllib.request.Request("https://music.youtube.com/", headers={
            "Cookie": header, "User-Agent": "Mozilla/5.0", "Accept-Language": "en"})
        with urllib.request.urlopen(request, timeout=8) as response:
            page = response.read(600000).decode("utf-8", "replace")
        name = re.search(r'"accountName":\{"simpleText":"((?:[^"\\]|\\.)*)"', page)
        if not name:
            name = (re.search(r'"accountName":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"', page)
                    or re.search(r'"displayName":"((?:[^"\\]|\\.)*)"', page))
        if name:
            info["name"] = json.loads('"' + name.group(1) + '"')
        photo = re.search(r'"accountPhoto":\{"thumbnails":\[\{"url":"([^"]+)"', page)
        if photo:
            info["photo"] = photo.group(1).replace("\\u003d", "=").replace("\\u0026", "&")
    except Exception:
        pass                                 # the page could not be read: show the connected state only
    _yt_account.update(at=time.monotonic(), info=info)
    return dict(info, connected=True)


def yt_signin_status():
    return dict(_yt_signin)


def yt_disconnect():
    for path in (YT_COOKIE_FILE, YT_COOKIE_FILE + ".tmp"):
        try:
            os.remove(path)
        except FileNotFoundError:
            pass
    _stream_cache.clear()
    _yt_account["info"] = None


# ---------- Embedded songs: art from the YouTube thumbnail ----------
_embedded_raw = BoundedCache(40)     # video id -> thumbnail bytes
_embedded_cache = BoundedCache(120)  # (video id, size, kind) -> JPEG bytes


def embedded_art_bytes(video_id, size, kind="album"):
    """Album or background art for a song in the embedded player: its YouTube thumbnail, centre-cropped
    to size x size like the Windows art (the original when size is 0)."""
    import urllib.request
    if not re.fullmatch(r"[A-Za-z0-9_-]{6,20}", video_id or ""):
        return None
    key = (video_id, size, kind)
    if key in _embedded_cache:
        return _embedded_cache[key]
    raw = _embedded_raw.get(video_id)
    if raw is None:
        for name in ("maxresdefault", "hqdefault"):
            try:
                with urllib.request.urlopen(f"https://i.ytimg.com/vi/{video_id}/{name}.jpg", timeout=8) as r:
                    raw = r.read()
                if raw and len(raw) > 2000:
                    break
                raw = None
            except Exception:
                raw = None
        if raw is None:
            return None
        _embedded_raw[video_id] = raw
    if size <= 0:
        return raw
    try:
        from PIL import Image
        resample = getattr(Image, "Resampling", Image).LANCZOS
        img = Image.open(io.BytesIO(raw)).convert("RGB")
        side = min(img.size)
        left, top = (img.width - side) // 2, (img.height - side) // 2
        img = img.crop((left, top, left + side, top + side)).resize((size, size), resample)
        buf = io.BytesIO()
        img.save(buf, "JPEG", quality=90)
        data = buf.getvalue()
    except Exception:
        data = raw
    _embedded_cache[key] = data
    return data


# ---------- Playlists (pasted links, kept in Data/playlists.json) ----------

PLAYLISTS_FILE = os.path.join(DATA_DIR, "playlists.json")
_playlist_lock = threading.Lock()


def _playlists_read():
    try:
        with open(PLAYLISTS_FILE, encoding="utf-8") as handle:
            items = json.load(handle)
        return items if isinstance(items, list) else []
    except (FileNotFoundError, ValueError):
        return []


def _playlists_write(items):
    os.makedirs(DATA_DIR, exist_ok=True)
    tmp = PLAYLISTS_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump(items, handle, ensure_ascii=False, indent=2)
    os.replace(tmp, PLAYLISTS_FILE)


def _fetch_playlist(url):
    """Read a playlist's title and songs with yt-dlp (private ones too, when signed in)."""
    try:
        import yt_dlp
    except ImportError:
        raise ValueError("yt-dlp is not installed. Run: pip install yt-dlp")
    options = {"quiet": True, "no_warnings": True, "skip_download": True,
               "extract_flat": "in_playlist", "socket_timeout": 15, "retries": 1}
    try:
        with yt_dlp.YoutubeDL(_with_cookies(options)) as ydl:
            info = ydl.extract_info(url, download=False)
    except Exception as error:
        raise ValueError(f"Could not read that playlist: {error}")
    if not info or not info.get("entries"):
        raise ValueError("That link has no songs. Check that it is a playlist link.")
    tracks = [{"id": e.get("id"), "title": e.get("title") or "",
               "artist": e.get("channel") or e.get("uploader") or "",
               "duration": e.get("duration")}
              for e in info["entries"] if e and e.get("id")]
    return {"id": info.get("id") or url, "title": info.get("title") or "Playlist",
            "url": url, "count": len(tracks), "tracks": tracks, "shown": True}


def list_playlists():
    with _playlist_lock:
        return _playlists_read()


def add_playlist(url):
    url = (url or "").strip()
    if "list=" not in url:
        raise ValueError("Paste a playlist link (it contains list=).")
    item = _fetch_playlist(url)
    with _playlist_lock:
        items = [p for p in _playlists_read() if p.get("id") != item["id"]]
        items.append(item)
        _playlists_write(items)
    return item


def refresh_playlists():
    """Read every saved playlist again, so new songs and renamed playlists show up."""
    with _playlist_lock:
        saved = _playlists_read()
    fresh, errors = [], []
    for old in saved:
        try:
            item = _fetch_playlist(old.get("url") or "")
            item["shown"] = old.get("shown", True)
            fresh.append(item)
        except ValueError as error:
            errors.append(f"{old.get('title') or 'Playlist'}: {error}")
            fresh.append(old)
    with _playlist_lock:
        _playlists_write(fresh)
    return fresh, errors


def remove_playlist(pid):
    with _playlist_lock:
        _playlists_write([p for p in _playlists_read() if p.get("id") != pid])


def set_playlist_shown(pid, shown):
    with _playlist_lock:
        items = _playlists_read()
        for p in items:
            if p.get("id") == pid:
                p["shown"] = bool(shown)
        _playlists_write(items)


# ---------- Web server ----------

STATE_FILE = os.path.join(DATA_DIR, "last_track.json")
VIDEO_MEMO_SECONDS = 600
_video_memo = {}             # search text -> (time, videos)


def _remember_track(info):
    """Keep the song that is playing, so a restart can show it straight away."""
    try:
        os.makedirs(DATA_DIR, exist_ok=True)
        with open(STATE_FILE, "w", encoding="utf-8") as handle:
            json.dump({"track": info}, handle, ensure_ascii=False)
    except OSError:
        pass


def _restore_track():
    """Show the song that was playing before the bridge stopped and start its lyric search, so the
    page has lyrics while Windows is still being asked. The live reading replaces it on the next poll."""
    try:
        with open(STATE_FILE, encoding="utf-8") as handle:
            info = json.load(handle).get("track")
    except (OSError, ValueError, AttributeError):
        return
    if not isinstance(info, dict) or not info.get("id"):
        return
    with _lock:
        _current["track"] = info
    LS.request(info["id"], info.get("artist", ""), info.get("title", ""), None, info.get("album"))
    threading.Thread(target=_prewarm_video, args=(info.get("artist", ""), info.get("title", "")),
                     daemon=True).start()


def _cached_video_search(query):
    """YouTube search, remembered for a few minutes so the video is quick to choose."""
    now = time.time()
    with _lock:
        hit = _video_memo.get(query)
    if hit and now - hit[0] < VIDEO_MEMO_SECONDS:
        return hit[1]
    videos = _ytdlp_search(query)
    with _lock:
        _video_memo[query] = (now, videos)
    return videos


def _video_for_track(artist, title, duration):
    """The video that the automatic match would pick for this song, or None. Used for the history and the Info dialog."""
    if not title or not duration:
        return None
    videos = _cached_video_search(f"{artist} {title}".strip())
    for v in sorted(videos, key=lambda v: abs((v.get("duration") or 10 ** 9) - duration)):
        if _is_video_match(v, title, duration):
            return {"id": v.get("id"), "title": v.get("title"),
                    "channel": v.get("channel") or v.get("uploader"), "length": v.get("duration")}
    return None


def _prewarm_video(artist, title):
    """Start the video search for a new song now, in the background."""
    query = f"{artist} {title}".strip()
    if not title.strip():
        return
    try:
        _cached_video_search(query)
    except Exception:
        pass             # the video search reports its own errors when it is asked


