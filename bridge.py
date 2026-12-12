"""ImmersiveLyrico+ web app: a local server that serves the site and the lyrics, video and settings API.

Run:      python bridge.py   (or start.bat, which installs the packages first)
Open:     http://127.0.0.1:8765/

The Windows reader, the artwork search and the video relay live in bridge_media.py (imported here).

API:
  GET  /api/state            current track and the latest timeline reading
  GET  /api/lyrics?t=ID      lyrics for a track (status loading, found or none)
  POST /api/lyrics/refresh   search again for the current track
  GET  /api/art?size=N&t=ID  album art, resized to N pixels (0 = original)
  POST /api/toggle           play or pause the playing app
  GET  /api/settings         saved settings
  POST /api/settings         change settings (JSON, any of the keys in SETTING_KEYS)
  POST /api/youtube/disconnect  forget the YouTube Music sign-in
  GET  /api/youtube/account  whether YouTube Music is connected, with the account name and picture
"""

import json
import os
import re
import threading
import time
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs, unquote

import lyrics_sources as LS

from bridge_media import (
    HOST, PORT, OUTPUT_OPTIONS, USER_AGENT_ART, SITE, CONTENT_TYPES, _lock, _current, _snap, _art,
    _art_candidates, _commands, _settings, _apply_lyric_settings, _load_settings, _merge_settings,
    _save_settings, _run_reader, _art_bytes, _itunes_albums, VIDEO_DURATION_TOLERANCE,
    _is_video_match, _stream_cache, _clean_height, _resolve_stream, _resolve_captions,
    list_playlists, add_playlist, refresh_playlists, remove_playlist, set_playlist_shown, embedded_art_bytes,
    _resolve_audio,
    _restore_track, _cached_video_search, _video_for_track, yt_connected, yt_disconnect, yt_signin_window, yt_signin_status, yt_account,
)

CODE_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(CODE_DIR)
UI_DIR = os.path.join(ROOT, "UI")
FONT_DIR = os.path.join(ROOT, "Data", "font")
FONT_TYPES = {".ttf": "font/ttf", ".otf": "font/otf", ".woff": "font/woff", ".woff2": "font/woff2",
              ".ttc": "font/collection"}


def safe_font_name(name):
    """A plain file name for the font folder (no folders, no odd characters)."""
    base = os.path.basename(name or "").strip()
    base = re.sub(r"[^A-Za-z0-9 ._()-]", "_", base)[:120]
    return base if base not in ("", ".", "..") else ""


def list_fonts():
    if not os.path.isdir(FONT_DIR):
        return []
    return sorted(f for f in os.listdir(FONT_DIR) if os.path.isfile(os.path.join(FONT_DIR, f)))


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        url = urlparse(self.path)
        query = parse_qs(url.query)
        path = url.path
        if path == "/api/state":
            self._send_state()
        elif path == "/api/lyrics":
            track_id = (query.get("t") or [""])[0]
            body = LS.get(track_id) if track_id else {"status": "none", "lines": []}
            self._json(200, body if body is not None else {"status": "loading", "lines": []})
        elif path == "/api/art":
            try:
                size = int((query.get("size") or ["360"])[0])
            except ValueError:
                size = 360
            size = max(0, min(size, 1080))
            kind = (query.get("kind") or ["album"])[0]
            embedded = (query.get("e") or [""])[0]
            data = embedded_art_bytes(embedded, size, kind) if embedded else _art_bytes(size, kind)
            if data:
                self._send(200, "image/jpeg", data)
            else:
                self._send(404, "text/plain", b"no art")
        elif path == "/api/info":
            self._send_info()
        elif path == "/api/video/captions":
            self._video_captions(query)
        elif path == "/api/video/stream":
            self._video_stream(query)
        elif path == "/api/fonts":
            self._json(200, list_fonts())
        elif path.startswith("/font/"):
            self._serve_font(path[len("/font/"):])
        elif path == "/api/youtube/account":
            self._json(200, yt_account())
        elif path == "/api/youtube/status":
            self._json(200, yt_signin_status())
        elif path == "/api/playlists":
            self._json(200, {"ok": True, "playlists": list_playlists()})
        elif path == "/api/settings":
            with _lock:
                body = dict(_settings, source_names=list(LS.ALL_SOURCES),
                            output_options=list(OUTPUT_OPTIONS), yt_connected=yt_connected())
            self._json(200, body)
        else:
            self._serve_site(path)

    def do_POST(self):
        path = urlparse(self.path).path
        if path == "/api/toggle":
            _commands.append("toggle")       # the reader thread sends it to Windows
            self._json(200, {"ok": True})
        elif path == "/api/lyrics/refresh":
            self._refresh_lyrics()
        elif path == "/api/lyrics/candidates":
            self._lyric_candidates()
        elif path == "/api/lyrics/candidates/status":
            self._lyric_candidates_status()
        elif path == "/api/lyrics/choose":
            self._lyric_choose()
        elif path == "/api/video/search":
            self._video_search()
        elif path == "/api/art/search":
            self._art_search()
        elif path == "/api/art/choose":
            self._art_choose()
        elif path == "/api/lyrics/test":
            self._lyrics_test()
        elif path == "/api/seek":
            self._seek()
        elif path == "/api/settings":
            self._save_settings()
        elif path == "/api/youtube/signin":
            try:
                yt_signin_window()
                self._json(200, {"ok": True, "state": "waiting"})
            except ValueError as error:
                self._json(200, {"ok": False, "error": str(error)})
        elif path == "/api/embedded/lyrics":
            length = int(self.headers.get("Content-Length", 0))
            data = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
            track_id = str(data.get("id") or "")
            if track_id:
                duration = data.get("duration")
                LS.request(track_id, str(data.get("artist") or ""), str(data.get("title") or ""),
                           float(duration) if duration else None, None)
            self._json(200, {"ok": bool(track_id)})
        elif path.startswith("/api/playlists/"):
            self._playlists_post(path)
        elif path == "/api/youtube/disconnect":
            yt_disconnect()
            with _lock:
                _merge_settings({"yt_browser": ""})
                _save_settings()
            self._json(200, {"ok": True, "connected": False})
        elif path == "/api/font/import":
            self._import_font()
        elif path == "/api/shutdown":
            # start.bat asks the bridge from last time to stop. The reply goes out first, then the
            # server stops, the program ends and its window closes.
            self._json(200, {"ok": True})
            threading.Thread(target=self.server.shutdown, daemon=True).start()
        else:
            self._send(404, "text/plain", b"not found")

    def _serve_font(self, name):
        file = safe_font_name(unquote(name))
        full = os.path.join(FONT_DIR, file)
        if not file or not os.path.isfile(full):
            self._send(404, "text/plain", b"no font")
            return
        ext = os.path.splitext(file)[1].lower()
        with open(full, "rb") as f:
            self._send(200, FONT_TYPES.get(ext, "application/octet-stream"), f.read())

    def _import_font(self):
        """Copy the font file the page sends into the font folder."""
        name = safe_font_name(unquote(self.headers.get("X-Font-Name", "")))
        length = int(self.headers.get("Content-Length", 0))
        data = self.rfile.read(length) if length else b""
        if not name or not data or len(data) > 20 * 1024 * 1024:
            self._json(400, {"error": "Choose a font file under 20 MB."})
            return
        os.makedirs(FONT_DIR, exist_ok=True)
        with open(os.path.join(FONT_DIR, name), "wb") as f:
            f.write(data)
        self._json(200, {"file": name, "name": "Imported: " + os.path.splitext(name)[0]})

    def _send_state(self):
        with _lock:
            track = _current["track"]
            if track is not None:
                track = dict(track, duration=_snap["duration"])
            body = {"track": track, "snapshot": dict(_snap), "server_time": time.time()}
        self._json(200, body)

    def _send_info(self):
        """Everything the Info dialog shows for the song that is playing."""
        with _lock:
            track = dict(_current["track"]) if _current["track"] is not None else None
            duration = _snap["duration"]
        if track is None:
            self._json(200, {"track": None})
            return
        lyrics = LS.get(track["id"]) or {}
        try:
            video = _video_for_track(track.get("artist", ""), track.get("title", ""), duration)
        except Exception:
            video = None
        self._json(200, {
            "track": dict(track, duration=duration),
            "lyrics": {"status": lyrics.get("status"), "source": lyrics.get("source"),
                       "kind": lyrics.get("kind"), "loadSeconds": lyrics.get("loadSeconds")},
            "video": video,
        })

    def _refresh_lyrics(self):
        with _lock:
            tr = _current["track"]
            duration = _snap["duration"]
        if tr is None:
            self._json(200, {"ok": False, "error": "nothing is playing"})
            return
        if LS.get(tr["id"])["status"] == "loading":
            self._json(200, {"ok": False, "error": "still searching"})
            return
        LS.refresh(tr["id"], tr["artist"], tr["title"], duration, tr.get("album"))
        self._json(200, {"ok": True})

    def _lyrics_test(self):
        """Raw response of the free test source for a title and artist, shown in a text box."""
        try:
            length = int(self.headers.get("Content-Length", 0))
            data = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
            title = str(data.get("title", "")).strip()
            artist = str(data.get("artist", "")).strip()
            source = str(data.get("source", "")).strip() or None
        except (ValueError, json.JSONDecodeError, AttributeError):
            self._json(400, {"ok": False, "error": "bad request"})
            return
        if not title:
            self._json(200, {"ok": False, "error": "Enter a name."})
            return
        try:
            text = LS.test_lookup(artist, title, only=source)
        except Exception as error:
            text = f"Test source failed: {type(error).__name__}: {error}"
        self._json(200, {"ok": True, "text": text})

    def _seek(self):
        try:
            length = int(self.headers.get("Content-Length", 0))
            data = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
            seconds = float(data.get("seconds"))
        except (ValueError, TypeError, json.JSONDecodeError, AttributeError):
            self._json(400, {"ok": False, "error": "bad request"})
            return
        if seconds < 0:
            seconds = 0.0
        _commands.append(("seek", seconds))
        self._json(200, {"ok": True})

    def _lyric_candidates(self):
        """Search every enabled source for a name and artist typed by the user, and list what
        each one found. Nothing is shown until the user picks one (see _lyric_choose)."""
        try:
            length = int(self.headers.get("Content-Length", 0))
            data = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
            title = str(data.get("title", "")).strip()
            artist = str(data.get("artist", "")).strip()
        except (ValueError, json.JSONDecodeError, AttributeError):
            self._json(400, {"ok": False, "error": "bad request"})
            return
        if not title:
            self._json(200, {"ok": False, "error": "Enter a name."})
            return
        with _lock:
            tr = _current["track"]
            duration = _snap["duration"]
        if tr is None:
            self._json(200, {"ok": False, "error": "Nothing is playing."})
            return
        same = title == tr["title"] and artist == tr["artist"]
        # The search runs in the background, one source after another. The page reads the results
        # as they arrive (see _lyric_candidates_status).
        LS.start_search(tr["id"], artist, title, duration if same else None,
                        tr.get("album") if same else None)
        self._json(200, {"ok": True})

    def _lyric_candidates_status(self):
        """The lyrics found so far for the current track, and whether the search is still going."""
        with _lock:
            tr = _current["track"]
        if tr is None:
            self._json(200, {"ok": False, "error": "Nothing is playing.", "running": False, "candidates": []})
            return
        status = LS.candidate_status(tr["id"])
        self._json(200, dict(ok=True, **status))

    def _lyric_choose(self):
        """Use the choice the user picked from the last search for the current track."""
        try:
            length = int(self.headers.get("Content-Length", 0))
            data = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
            index = int(data.get("index"))
        except (ValueError, TypeError, json.JSONDecodeError, AttributeError):
            self._json(400, {"ok": False, "error": "bad request"})
            return
        with _lock:
            tr = _current["track"]
        if tr is None:
            self._json(200, {"ok": False, "error": "Nothing is playing."})
            return
        ok = LS.pick(tr["id"], index)
        self._json(200, {"ok": ok, "error": None if ok else "That choice is no longer available."})

    def _video_search(self):
        """Find videos for a song. The closest in length comes first; `best` is the automatic match."""
        try:
            length = int(self.headers.get("Content-Length", 0))
            data = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
            title = str(data.get("title", "")).strip()
            artist = str(data.get("artist", "")).strip()
            duration = float(data["duration"]) if data.get("duration") else None
            tolerance = float(data.get("tolerance") or VIDEO_DURATION_TOLERANCE)
        except (ValueError, TypeError, json.JSONDecodeError, AttributeError):
            self._json(400, {"ok": False, "error": "bad request"})
            return
        if not title:
            self._json(200, {"ok": False, "error": "Enter a name."})
            return
        try:
            videos = _cached_video_search(f"{artist} {title}".strip())
        except ImportError:
            self._json(200, {"ok": False, "error": "yt-dlp is not installed. Run: pip install yt-dlp"})
            return
        except Exception as error:
            self._json(200, {"ok": False, "error": f"Video search failed: {error}"})
            return
        ordered = (sorted(videos, key=lambda v: abs((v.get("duration") or 10 ** 9) - duration))
                   if duration else videos)
        best, tried, last_reason = None, 0, None
        for v in ordered:
            if not _is_video_match(v, title, duration, tolerance):
                continue
            tried += 1
            try:
                _resolve_stream(v["id"])          # keep only a match that really plays
                best = v["id"]
                break
            except Exception as error:
                reason = f"{v['id']}: {type(error).__name__}: {error}"
                print(f"[video] could not play {reason}", flush=True)
                last_reason = reason
            if tried >= 4:
                break
        message = None
        if best is None:
            message = (f"No playable video matched this song's length. Last problem: {last_reason}"
                       if tried else "No video matched this song's length.")
        self._json(200, {"ok": True, "videos": ordered, "best": best, "error": message})

    def _art_search(self):
        """List album covers for the song that is playing, so the user can pick one."""
        try:
            length = int(self.headers.get("Content-Length", 0))
            data = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
        except (ValueError, json.JSONDecodeError, AttributeError):
            self._json(400, {"ok": False, "error": "bad request"})
            return
        with _lock:
            tr = _current["track"]
        if tr is None:
            self._json(200, {"ok": False, "error": "Nothing is playing."})
            return
        title = str(data.get("title") or tr["title"]).strip()
        artist = str(data.get("artist") if data.get("artist") is not None else tr["artist"]).strip()
        term = f"{artist} {title}".strip()
        try:
            found = _itunes_albums(term)
        except Exception as error:
            self._json(200, {"ok": False, "error": f"Artwork search failed: {error}"})
            return
        with _lock:
            _art_candidates[tr["id"]] = found
        self._json(200, {"ok": True, "candidates": [
            {"index": i, "name": c["name"], "thumb": c["thumb"]} for i, c in enumerate(found)]})

    def _art_choose(self):
        """Use one of the listed covers for the album, the background, or both. index null restores
        the automatic art for that target."""
        try:
            length = int(self.headers.get("Content-Length", 0))
            data = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
            target = str(data.get("target", "both"))
            index = data.get("index")
            index = None if index is None else int(index)
        except (ValueError, TypeError, json.JSONDecodeError, AttributeError):
            self._json(400, {"ok": False, "error": "bad request"})
            return
        if target not in ("album", "bg", "both"):
            self._json(400, {"ok": False, "error": "unknown target"})
            return
        with _lock:
            tr = _current["track"]
            found = _art_candidates.get(tr["id"]) if tr else None
        if tr is None:
            self._json(200, {"ok": False, "error": "Nothing is playing."})
            return
        image = None
        if index is not None:
            if not found or not 0 <= index < len(found):
                self._json(200, {"ok": False, "error": "That artwork is no longer listed. Search again."})
                return
            try:
                with urllib.request.urlopen(urllib.request.Request(
                        found[index]["full"], headers={"User-Agent": USER_AGENT_ART}), timeout=10) as r:
                    image = r.read()
            except OSError:
                self._json(200, {"ok": False, "error": "Could not download that artwork."})
                return
        with _lock:
            if target in ("album", "both"):
                _art["alt"] = image
            if target in ("bg", "both"):
                _art["bg_alt"] = image
            _art["cache"].clear()
        self._json(200, {"ok": True, "error": None})

    def _video_stream(self, query):
        """Play a video: the bridge relays its stream, with Range support so seeking works."""
        video_id = (query.get("id") or [""])[0]
        if not re.fullmatch(r"[A-Za-z0-9_-]{6,20}", video_id):
            self._send(400, "text/plain", b"bad id")
            return
        audio = (query.get("a") or [""])[0] == "1"
        height = _clean_height((query.get("q") or ["480"])[0])
        stream_key = (video_id, "audio") if audio else (video_id, height)
        try:
            url, headers = _resolve_audio(video_id) if audio else _resolve_stream(video_id, height)
        except Exception as error:
            print(f"[video] no stream for {video_id}: {type(error).__name__}: {error}", flush=True)
            self._send(404, "text/plain", b"no stream")
            return
        request_headers = dict(headers)
        request_headers["User-Agent"] = request_headers.get("User-Agent", USER_AGENT_ART)
        if self.headers.get("Range"):
            request_headers["Range"] = self.headers.get("Range")
        try:
            upstream = urllib.request.urlopen(urllib.request.Request(url, headers=request_headers),
                                              timeout=15)
        except urllib.error.HTTPError as error:
            if error.code in (403, 410):
                _stream_cache.pop(stream_key, None)     # the address expired: resolve it again next time
            self._send(502, "text/plain", b"stream refused")
            return
        except OSError:
            _stream_cache.pop(stream_key, None)
            self._send(502, "text/plain", b"stream unreachable")
            return
        with upstream:
            self.send_response(upstream.status)
            for name in ("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"):
                value = upstream.headers.get(name)
                if value:
                    self.send_header(name, value)
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            try:
                while True:
                    chunk = upstream.read(64 * 1024)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
            except OSError:
                pass             # the browser closed the video (broken pipe, reset or aborted): normal

    def _video_captions(self, query):
        """The song's captions as WebVTT, for the video's caption track."""
        video_id = (query.get("id") or [""])[0]
        if not re.fullmatch(r"[A-Za-z0-9_-]{6,20}", video_id):
            self._send(400, "text/plain", b"bad id")
            return
        try:
            url = _resolve_captions(video_id)
        except Exception as error:
            print(f"[video] no captions for {video_id}: {type(error).__name__}: {error}", flush=True)
            url = None
        if not url:
            self._send(404, "text/plain", b"no captions")
            return
        try:
            with urllib.request.urlopen(urllib.request.Request(
                    url, headers={"User-Agent": USER_AGENT_ART}), timeout=10) as response:
                body = response.read()
        except OSError:
            self._send(404, "text/plain", b"no captions")
            return
        self._send(200, "text/vtt; charset=utf-8", body)

    def _save_settings(self):
        try:
            length = int(self.headers.get("Content-Length", 0))
            data = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
            if not isinstance(data, dict):
                raise ValueError("expected an object")
        except (ValueError, json.JSONDecodeError):
            self._json(400, {"ok": False, "error": "bad request"})
            return
        try:
            with _lock:
                _merge_settings(data)
                saved = _save_settings()
                body = dict(_settings)
            _apply_lyric_settings()
        except ValueError as error:
            self._json(400, {"ok": False, "error": str(error)})
            return
        self._json(200 if saved else 500, dict(body, ok=saved))

    def _serve_site(self, path):
        """Serve a file from the site folder. Anything outside it is refused."""
        if path in ("", "/"):
            path = "/index.html"
        base = SITE
        if path.startswith("/UI/"):
            base, path = UI_DIR, path[len("/UI"):]
        elif path.startswith("/Code/"):
            base, path = CODE_DIR, path[len("/Code"):]
        full = os.path.normpath(os.path.join(base, path.lstrip("/")))
        if not full.startswith(base + os.sep):
            self._send(404, "text/plain", b"not found")
            return
        if os.path.isdir(full):
            full = os.path.join(full, "index.html")
        if not os.path.isfile(full):
            message = f"Not found: {full}\nSite folder: {SITE}\nFolder exists: {os.path.isdir(SITE)}"
            self._send(404, "text/plain; charset=utf-8", message.encode("utf-8"))
            return
        ext = os.path.splitext(full)[1].lower()
        with open(full, "rb") as f:
            self._send(200, CONTENT_TYPES.get(ext, "application/octet-stream"), f.read())

    def _playlists_post(self, path):
        length = int(self.headers.get("Content-Length", 0))
        data = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
        try:
            if path == "/api/playlists/add":
                item = add_playlist(data.get("url"))
                self._json(200, {"ok": True, "playlist": item, "playlists": list_playlists()})
            elif path == "/api/playlists/refresh":
                items, errors = refresh_playlists()
                self._json(200, {"ok": not errors, "playlists": items, "errors": errors})
            elif path == "/api/playlists/remove":
                remove_playlist(data.get("id"))
                self._json(200, {"ok": True, "playlists": list_playlists()})
            elif path == "/api/playlists/show":
                set_playlist_shown(data.get("id"), data.get("shown", True))
                self._json(200, {"ok": True, "playlists": list_playlists()})
            else:
                self._json(404, {"ok": False, "error": "unknown playlist request"})
        except ValueError as error:
            self._json(200, {"ok": False, "error": str(error), "playlists": list_playlists()})

    def _json(self, code, body):
        self._send(code, "application/json", json.dumps(body).encode("utf-8"))

    def _send(self, code, content_type, body):
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        try:
            self.end_headers()
            self.wfile.write(body)
        except OSError:
            pass             # the page closed the connection before the reply arrived: nothing to do

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    _load_settings()
    LS.VIDEO_HOOK = _video_for_track
    _restore_track()
    print(f"Site folder: {SITE}")
    print(f"Found index.html: {os.path.isfile(os.path.join(SITE, 'index.html'))}")
    print(f"Found favicon.ico: {os.path.isfile(os.path.join(SITE, 'favicon.ico'))}")
    for name in ("Placeholder-Album.png", "Placeholder-BG.png"):
        print(f"Found {name}: {os.path.isfile(os.path.join(SITE, name))}")
    threading.Thread(target=_run_reader, daemon=True).start()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"ImmersiveLyrico+ is running. Open http://{HOST}:{PORT}/  (Ctrl+C to stop)")
    server.serve_forever()
