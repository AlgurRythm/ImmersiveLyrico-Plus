// Player data: the playback clock, lyrics, LRC import/export, layout (from data.js) and the music video player (from video.js).

// ImmersiveLyrico+ data layer (data.js).
// Talks to the bridge, keeps the playback clock, loads and prepares lyrics, and stores the
// settings and the player layout. It draws nothing: player.js draws the screen from this file.
(function () {
  "use strict";

  const POLL_MS = 250;              // how often the page asks the bridge for its state
  const POLL_HIDDEN_MS = 1000;      // the same, while the tab is in the background
  const HOLD_MS = 1000;             // after play/pause or a seek, ignore older readings this long
  const LYRIC_RETRY_MS = 7000;      // still searching after this: ask the bridge to search again once
  const DEFAULT_LINE_SECONDS = 4.0; // a line's length when the source gives no end time
  const MUSIC_GAP_SECONDS = 1.0;    // a silence this long counts as a music row
  const EDGE_MIN_GAP = 0.2;         // the lyric panel is never narrower than this

  const ELEMENTS = ["art", "title", "artist", "timeline", "play", "menu"];
  const DEFAULT_LAYOUT = {
    art: { x: 0, y: 0, s: 1, r: 0 },
    title: { x: 0, y: 0, s: 1, r: 0 },
    artist: { x: 0, y: 0, s: 1, r: 0 },
    timeline: { x: 0, y: 0, s: 1, r: 0 },
    play: { x: 0, y: 0, s: 1, r: 0 },
    menu: { x: 0, y: 0, s: 1, r: 0 },
  };
  const DEFAULT_EDGES = { left: 0.47, right: 1.0 };
  const DEFAULT_ANCHOR = 45;

  function albumPreset(dx, dy, scale) {
    const ty = dy + (scale - 1) * 0.21;      // the text follows the album
    return {
      art: { x: dx, y: dy, s: scale, r: 0 },
      title: { x: dx, y: ty, s: 1, r: 0 },
      artist: { x: dx, y: ty, s: 1, r: 0 },
    };
  }

  const PRESETS = [
    { name: "Default", values: {} },
    { name: "Album left", values: albumPreset(-0.22, 0, 1) },
    { name: "Album right", values: albumPreset(0.22, 0, 1) },
    { name: "Big album", values: albumPreset(0, -0.04, 1.4) },
    { name: "Small corner", values: albumPreset(-0.3, -0.2, 0.6) },
  ];

  // ---------- Small helpers ----------
  function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
  }

  function normAngle(d) {
    return ((d + 180) % 360 + 360) % 360 - 180;
  }

  function numberOr(value, fallback, lo, hi) {
    if (typeof value !== "number" || !isFinite(value)) return fallback;
    return clamp(value, lo, hi);
  }

  function cloneLayout(layout) {
    const out = {};
    for (const name of ELEMENTS) out[name] = Object.assign({}, layout[name]);
    return out;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function post(path, body) {
    return fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    }).then((r) => r.json()).catch(() => null);
  }

  // ---------- Events ----------
  const listeners = {};

  function on(name, fn) {
    (listeners[name] = listeners[name] || []).push(fn);
  }

  function emit(name, value) {
    (listeners[name] || []).forEach((fn) => fn(value));
  }

  // ---------- Settings (stored by common.js in this browser) ----------
  function settings() {
    return (window.BL && BL.load()) || {};
  }

  function setting(name, fallback) {
    const value = settings()[name];
    return value === undefined || value === null ? fallback : value;
  }

  function saveSetting(name, value) {
    if (window.BL) BL.save(Object.assign({}, BL.load(), { [name]: value }));
  }

  // ---------- Playback clock ----------
  // The bridge sends a reading (position, read_at, playing, seq). Between readings the clock
  // keeps time itself, so the timeline and the lyrics move smoothly.
  let track = null;
  let external = null;   // a song played by the embedded player: its track and clock functions
  let artKey = 0;
  let offline = false;
  let clockSynced = false;

  const clock = {
    seq: -1,
    basePos: 0,
    baseTime: performance.now(),
    playing: false,
    duration: null,
    dragging: false,
    dragFrac: 0,
    holdUntil: 0,
  };

  function position() {
    if (external) return Math.max(0, external.position() || 0);
    const dur = duration();
    if (clock.dragging && dur) return clock.dragFrac * dur;
    let p = clock.playing ? clock.basePos + (performance.now() - clock.baseTime) / 1000 : clock.basePos;
    if (dur) p = Math.min(p, dur);
    return Math.max(0, p);
  }

  function isPlaying() {
    if (external) return !!external.playing();
    return clock.playing;
  }

  function duration() {
    if (external) return external.duration() || clock.duration;
    return clock.duration;
  }

  function setDragging(on, frac) {
    clock.dragging = on;
    if (frac !== undefined) clock.dragFrac = frac;
  }

  function holdClock() {
    clock.holdUntil = performance.now() + HOLD_MS;
  }

  function togglePlay() {
    if (!track) return;
    if (external) { external.toggle(); emit("clock"); return; }
    clock.basePos = position();
    clock.baseTime = performance.now();
    clock.playing = !clock.playing;
    holdClock();
    post("/api/toggle");
    emit("clock");
  }

  function seek(seconds) {
    if (!track) return;
    if (external) { external.seek(seconds); return; }
    const max = duration() || seconds;
    const target = clamp(seconds, 0, max);
    clock.basePos = target;
    clock.baseTime = performance.now();
    holdClock();
    post("/api/seek", { seconds: target });
  }

  function endDrag(frac) {
    clock.dragging = false;
    const dur = duration();
    if (dur) seek(frac * dur);
  }

  // ---------- Embedded player ----------
  // While a song plays in the embedded player, the bridge's Windows readings are ignored: the lyrics
  // and the clock come from that player instead.
  function requestExternal() {
    if (!external || !track) return;
    fetch("/api/embedded/lyrics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: track.id, title: track.title, artist: track.artist, duration: track.duration }),
    }).catch(() => { /* bridge not running */ });
  }

  function embeddedId() {
    return external && track ? track.id : null;
  }

  function setExternal(ext) {
    if (!ext) {
      external = null;
      if (track) {
        track = null;
        clock.duration = null;
        clock.playing = false;
        resetLyrics();
        emit("track", null);
      }
      return;
    }
    external = ext;
    track = ext.track;
    artKey += 1;
    emit("track", track);
    requestExternal();
    loadLyrics(track.id);
  }

  // ---------- Track ----------
  function currentTrack() {
    return track;
  }

  function artKeyNow() {
    return artKey;
  }

  function isOffline() {
    return offline;
  }

  function setOffline(value) {
    if (offline === value) return;
    offline = value;
    emit("status", value);
  }

  function applyReading(data) {
    if (external) return;
    const t = data.track;
    const snap = data.snapshot;
    if (!t) {
      if (track) {
        track = null;
        clock.duration = null;
        clock.playing = false;
        resetLyrics();
        emit("track", null);
      }
      return;
    }
    if (!track || track.id !== t.id) {
      track = t;
      artKey += 1;
      emit("track", track);
      loadLyrics(t.id);
    } else if (t.duration) {
      track.duration = t.duration;
    }

    clock.duration = t.duration || (snap && snap.duration) || clock.duration;
    const now = performance.now();
    // The first reading after the page opens is always used, so the timeline and the lyrics start
    // at the song's current position and state straight away.
    const firstReading = !clockSynced;
    if (snap && (firstReading || (snap.seq !== clock.seq && !clock.dragging && now >= clock.holdUntil))) {
      clockSynced = true;
      clock.seq = snap.seq;
      const age = Math.max(0, (data.server_time || snap.read_at) - snap.read_at);
      clock.basePos = (snap.position || 0) + (snap.playing ? age : 0);
      clock.baseTime = now;
      clock.playing = !!snap.playing;
      emit("clock");
    }
  }

  // How often the bridge is read: the Sync setting (0.5 to 30 seconds).
  function pollMs() {
    const v = window.BL ? Number(BL.load().syncSeconds) : NaN;
    return Math.round((isFinite(v) && v >= 0.5 ? v : 0.5) * 1000);
  }

  async function poll() {
    try {
      const data = await (await fetch("/api/state", { cache: "no-store" })).json();
      setOffline(false);
      applyReading(data);
    } catch (e) {
      setOffline(true);
    }
    setTimeout(poll, document.hidden ? POLL_HIDDEN_MS : pollMs());
  }

  // ---------- Lyric preparation ----------
  function wordCount(text) {
    return (text || "").replace(/\([^)]*\)/g, "").split(/\s+/).filter(Boolean).length;
  }

  // Second voice: text in brackets. Words inside brackets belong to it; the brackets are not shown.
  function voiceOf(line) {
    const text = line.text || "";
    const words = line.words || [];
    if (text.indexOf("(") < 0) {
      return { main: text, mainWords: words, second: "", secondWords: [] };
    }
    let main, second, mainWords = [], secondWords = [];
    if (words.length) {
      let inside = false;
      for (const w of words) {
        const t = w[2];
        const opens = t.indexOf("(") >= 0;
        const closes = t.indexOf(")") >= 0;
        const clean = t.replace(/[()]/g, "");
        if (clean.trim()) {
          (inside || opens ? secondWords : mainWords).push([w[0], w[1], clean]);
        }
        if (opens) inside = true;
        if (closes) inside = false;
      }
      main = mainWords.map((w) => w[2]).join("").trim();
      second = secondWords.map((w) => w[2]).join("").trim();
    } else {
      main = text.replace(/\s*\([^)]*\)/g, "").trim();
      second = (text.match(/\(([^)]*)\)/g) || []).map((s) => s.slice(1, -1)).join(" ").trim();
    }
    if (!main) return { main: second, mainWords: secondWords, second: "", secondWords: [] };
    if (!second) return { main, mainWords, second: "", secondWords: [] };
    return { main, mainWords, second, secondWords };
  }

  // Seconds per word for this song (lower quartile, so silences don't count).
  function singRate(lines) {
    const per = [];
    for (let i = 0; i < lines.length - 1; i++) {
      const words = wordCount(lines[i].text);
      const span = lines[i + 1].t - lines[i].t;
      if (words > 0 && span > 0) per.push(span / words);
    }
    if (!per.length) return 0.5;
    per.sort((a, b) => a - b);
    return per[Math.floor(per.length / 4)];
  }

  function sungEnd(line, next, rate) {
    if (line.words && line.words.length) {
      return Math.max(line.t, line.words[line.words.length - 1][1]);
    }
    if (!line.text) return line.t;
    return Math.min(line.t + wordCount(line.text) * rate, next);
  }

  function findGaps(lines) {
    const gaps = [];
    if (!lines.length) return gaps;
    if (lines[0].t >= MUSIC_GAP_SECONDS) gaps.push({ row: -1, start: 0, end: lines[0].t });
    const rate = singRate(lines);
    for (let i = 0; i < lines.length - 1; i++) {
      const next = lines[i + 1].t;
      const start = lines[i].text ? sungEnd(lines[i], next, rate) : lines[i].t;
      if (next - start >= MUSIC_GAP_SECONDS) gaps.push({ row: i, start, end: next });
    }
    return gaps;
  }

  function lineEnd(line, next) {
    if (line.words && line.words.length) return line.words[line.words.length - 1][1];
    return next ? next.t : line.t + DEFAULT_LINE_SECONDS;
  }

  // A line that starts while the line before it is still being sung (or at the same time) is a
  // second voice of that line. It is kept out of the line list, so the scroll does not jump.
  function splitOverlaps(lines) {
    const main = [];
    for (const line of lines) {
      const prev = main[main.length - 1];
      let overlapping = false;
      if (prev) {
        const prevWordEnd = prev.words.length ? prev.words[prev.words.length - 1][1] : null;
        overlapping = line.t <= prev.t + 0.01 || (prevWordEnd !== null && line.t < prevWordEnd - 0.05);
      }
      if (overlapping && !prev.overlay) {
        prev.overlay = line;
      } else {
        main.push(line);
      }
    }
    return main;
  }

  function applyOverlay(voice, ov, mainEnd) {
    const parts = voiceOf(ov);
    if (!parts.main) return;
    voice.second = parts.main;
    voice.secondWords = parts.mainWords;
    voice.overlap = true;
    voice.secondStart = ov.t;
    voice.secondEnd = ov.words.length ? ov.words[ov.words.length - 1][1] : mainEnd;
  }

  function prepare(raw) {
    const note = raw.note ||
      (raw.status === "none" ? "No lyrics found for this song" :
       raw.status === "loading" ? "Loading lyrics..." : "");
    const model = {
      status: raw.status, note, lines: [], times: [], voices: [], ends: [], gaps: [], wordsOn: false,
    };
    if (raw.status !== "found" || !raw.lines || !raw.lines.length) return model;

    const lines = splitOverlaps(raw.lines.map((l) => ({ t: l.t, text: l.text || "", words: l.words || [] })));
    model.status = "found";
    model.note = "";
    model.lines = lines;
    model.times = lines.map((l) => l.t);
    model.voices = lines.map((l) => voiceOf(l));
    model.ends = lines.map((line, i) => lineEnd(line, lines[i + 1]));
    lines.forEach((line, i) => {
      if (line.overlay) applyOverlay(model.voices[i], line.overlay, model.ends[i]);
    });
    model.gaps = findGaps(lines);
    model.wordsOn = !!raw.words;   // true only when the source has word timing
    return model;
  }

  // ---------- Lyric loading ----------
  let lyricsToken = 0;
  let model = null;

  function lyrics() {
    return model;
  }

  function publish(next) {
    model = next;
    emit("lyrics", model);
  }

  function resetLyrics() {
    lyricsToken += 1;
    publish(null);
  }

  // Index of the line sung at `pos` (-1 before the first line). Binary search.
  function lyricIndex(pos) {
    const t = model ? model.times : [];
    let lo = 0, hi = t.length - 1, found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (t[mid] <= pos) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return found;
  }

  // ---------- Imported and exported LRC (kept in this browser, per song) ----------
  const LRC_KEY = "bl-lrc";

  function importedStore() {
    try { return JSON.parse(localStorage.getItem(LRC_KEY) || "{}") || {}; } catch (e) { return {}; }
  }

  function hasImported(id) {
    return !!importedStore()[id];
  }

  // Plain LRC text -> timed lines. Handles several time tags per line and the [offset:] tag.
  function parseLrcText(text) {
    const lines = [];
    const off = /^\s*\[offset:\s*([+-]?\d+)\s*\]/im.exec(text || "");
    const offsetSeconds = off ? Number(off[1]) / 1000 : 0;
    for (const raw of (text || "").split(/\r?\n/)) {
      const stamps = [];
      let rest = raw;
      let m;
      while ((m = /^\s*\[(\d+):(\d+(?:\.\d+)?)\]/.exec(rest))) {
        stamps.push(Number(m[1]) * 60 + Number(m[2]));
        rest = rest.slice(m[0].length);
      }
      if (!stamps.length) continue;
      const words = rest.replace(/<\d+:\d+(?:\.\d+)?>/g, "").trim();
      for (const s of stamps) {
        lines.push({ t: Math.max(0, s + offsetSeconds), text: words, words: [] });
      }
    }
    lines.sort((a, b) => a.t - b.t);
    return lines;
  }

  function formatLrcTime(t) {
    const m = Math.floor(t / 60);
    const s = t - m * 60;
    return `[${String(m).padStart(2, "0")}:${s.toFixed(2).padStart(5, "0")}]`;
  }

  // The lyrics on screen now (online or imported) as plain LRC text. Empty if there are none.
  function exportLrcText() {
    const m = model;
    if (!m || m.status !== "found") return "";
    return m.lines.map((l) => formatLrcTime(l.t) + (l.text || "")).join("\n") + "\n";
  }

  // Keeps the file for this song and shows it. Returns false if the file has no timed lines.
  function importLrc(id, text) {
    if (!parseLrcText(text).length) return false;
    const all = importedStore();
    all[id] = text;
    try { localStorage.setItem(LRC_KEY, JSON.stringify(all)); } catch (e) { return false; }
    loadLyrics(id);
    return true;
  }

  // Forgets the imported file for this song and goes back to the online lyrics.
  function removeImported(id) {
    const all = importedStore();
    delete all[id];
    try { localStorage.setItem(LRC_KEY, JSON.stringify(all)); } catch (e) { /* ignore */ }
    loadLyrics(id);
  }

  async function loadLyrics(id) {
    const token = ++lyricsToken;
    const started = performance.now();
    let retried = false;
    publish(prepare({ status: "loading" }));
    const saved = importedStore()[id];
    if (saved) {
      publish(prepare({ status: "found", lines: parseLrcText(saved), words: false }));
      return;
    }
    while (token === lyricsToken) {
      const elapsed = performance.now() - started;
      if (!retried && elapsed > LYRIC_RETRY_MS) {
        retried = true;
        if (external) requestExternal(); else post("/api/lyrics/refresh");
      }
      try {
        const data = await (await fetch(`/api/lyrics?t=${encodeURIComponent(id)}`, { cache: "no-store" })).json();
        if (token !== lyricsToken) return;
        if (data.status === "found" || data.status === "none") {
          publish(prepare(data));
          return;
        }
      } catch (e) {
        // The bridge did not answer; try again shortly.
      }
      await sleep(400);
    }
  }

  function refreshLyrics() {
    post("/api/lyrics/refresh").then(() => {
      if (track) loadLyrics(track.id);
    });
  }

  function searchCandidates(title, artist) {
    return post("/api/lyrics/candidates", { title, artist });
  }

  // Starts the one-by-one search. The results come from candidateStatus() as they are found.
  function startCandidates(title, artist) {
    return post("/api/lyrics/candidates", { title, artist });
  }

  function candidateStatus() {
    return post("/api/lyrics/candidates/status", {});
  }

  function chooseCandidate(index) {
    return post("/api/lyrics/choose", { index }).then((data) => {
      if (data && data.ok && track) loadLyrics(track.id);
      return data;
    });
  }

  // ---------- Layout ----------
  let layout = cloneLayout(DEFAULT_LAYOUT);
  let custom = null;
  let edges = { left: DEFAULT_EDGES.left, right: DEFAULT_EDGES.right };

  function readLayout(raw) {
    const out = {};
    for (const name of ELEMENTS) {
      const base = DEFAULT_LAYOUT[name];
      const item = raw && typeof raw === "object" ? raw[name] : null;
      out[name] = {
        x: numberOr(item && item.x, base.x, -0.5, 0.5),
        y: numberOr(item && item.y, base.y, -0.5, 0.5),
        s: numberOr(item && item.s, base.s, 0.4, 3),
        r: normAngle(numberOr(item && item.r, base.r, -1e6, 1e6)),
      };
    }
    return out;
  }

  function cleanEdges(e) {
    const right = numberOr(e && e.right, DEFAULT_EDGES.right, 0.4, 1);
    const left = numberOr(e && e.left, DEFAULT_EDGES.left, 0, right - EDGE_MIN_GAP);
    return { left, right };
  }

  function loadLayout() {
    layout = readLayout(setting("playerLayout", null));
    const saved = setting("playerLayoutCustom", null);
    custom = saved && typeof saved === "object" ? readLayout(saved) : null;
    edges = cleanEdges(setting("lyricEdges", DEFAULT_EDGES));
  }

  function getLayout() {
    return layout;
  }

  function getEdges() {
    return edges;
  }

  function setEdges(next) {
    edges = cleanEdges(next);
  }

  // Changes one element's move, scale or turn. Values are kept inside their limits.
  function setElement(name, patch) {
    const L = layout[name];
    if ("x" in patch) L.x = clamp(patch.x, -0.5, 0.5);
    if ("y" in patch) L.y = clamp(patch.y, -0.5, 0.5);
    if ("s" in patch) L.s = clamp(patch.s, 0.4, 3);
    if ("r" in patch) L.r = normAngle(patch.r);
  }

  function startEditing() {
    if (!custom) custom = cloneLayout(layout);
  }

  // byHand: the change was made in the editor, so it also becomes the Custom layout.
  function saveLayout(byHand) {
    if (byHand) custom = cloneLayout(layout);
    saveSetting("playerLayout", layout);
    if (custom) saveSetting("playerLayoutCustom", custom);
    saveSetting("lyricEdges", edges);
  }

  function anchorPercent() {
    return Number(setting("lyricPosition", DEFAULT_ANCHOR));
  }

  function setAnchorPercent(percent) {
    saveSetting("lyricPosition", Math.round(clamp(percent, 0, 100)));
  }

  function presetNames() {
    return PRESETS.map((p) => p.name);
  }

  function applyPreset(index) {
    const next = cloneLayout(DEFAULT_LAYOUT);
    const values = PRESETS[index].values;
    for (const name of Object.keys(values)) {
      next[name] = Object.assign({ x: 0, y: 0, s: 1, r: 0 }, values[name]);
    }
    layout = next;
    saveLayout(false);
    emit("layout", layout);
  }

  function applyCustom() {
    layout = cloneLayout(custom || DEFAULT_LAYOUT);
    saveLayout(false);
    emit("layout", layout);
  }

  function resetLayout() {
    layout = cloneLayout(DEFAULT_LAYOUT);
    edges = { left: DEFAULT_EDGES.left, right: DEFAULT_EDGES.right };
    saveSetting("lyricPosition", DEFAULT_ANCHOR);
    saveLayout(false);
    emit("layout", layout);
  }

  // ---------- Start ----------
  function init() {
    loadLayout();
    window.addEventListener("storage", () => {
      if (window.BL) BL.fresh();
      loadLayout();
      emit("settings");
      emit("layout", layout);
    });
    poll();
  }

  init();

  window.BLData = {
    on, emit, setExternal, embeddedId,
    ELEMENTS, DEFAULT_ANCHOR, PRESETS,
    setting, saveSetting,
    position, isPlaying, duration, setDragging, togglePlay, seek, endDrag,
    currentTrack, artKeyNow, isOffline,
    lyrics, lyricIndex, refreshLyrics, searchCandidates, startCandidates, candidateStatus, chooseCandidate,
    getLayout, getEdges, setEdges, setElement, startEditing, saveLayout,
    anchorPercent, setAnchorPercent, presetNames, applyPreset, applyCustom, resetLayout,
    importLrc, removeImported, exportLrcText, hasImported,
  };
})();

// Music video: the video's own stream, played in a muted <video> element. The bridge relays the
// stream, so no YouTube embed is used. The sound keeps coming from the music app.
window.BLVideo = (function () {
  "use strict";

  // opts.blur: a picture (the album art) blurred behind the video, filling the space beside it.
  // opts.onError: called if the video cannot play.
  // opts.quality: the height in pixels (240, 360, 480 or 720). opts.captions: show captions.
  // opts.scale: the picture's size in percent (100 = fills the box).
  function create(host, videoId, opts) {
    opts = opts || {};
    const frame = document.createElement("div");
    frame.className = "vframe";
    if (opts.blur) {
      const blur = document.createElement("div");
      blur.className = "vblur";
      blur.style.backgroundImage = `url("${opts.blur}")`;
      if (opts.glow) {
        // The glow behind the video takes the chosen colour.
        blur.style.backgroundColor = opts.glow;
        blur.style.backgroundBlendMode = "color";
      }
      frame.appendChild(blur);
    }
    const v = document.createElement("video");
    v.muted = true;
    v.defaultMuted = true;
    v.playsInline = true;
    v.preload = "auto";
    v.disablePictureInPicture = true;
    v.controls = false;
    v.src = "/api/video/stream?id=" + encodeURIComponent(videoId) + "&q=" + (opts.quality || 480);
    if (opts.captions) {
      const track = document.createElement("track");
      track.kind = "captions";
      track.label = "Captions";
      track.srclang = "en";
      track.src = "/api/video/captions?id=" + encodeURIComponent(videoId);
      track.default = true;
      v.appendChild(track);
    }
    frame.appendChild(v);
    host.appendChild(frame);

    const c = { video: v, gone: false, failed: false, last: 0, seekedAt: 0 };
    c.setScale = function (percent) {
      v.style.transform = percent && percent !== 100 ? `scale(${percent / 100})` : "";
    };
    c.setScale(opts.scale || 100);

    v.addEventListener("error", () => {
      if (c.gone) return;
      c.failed = true;
      if (opts.onError) opts.onError(v.error ? v.error.code : 0);
    });

    // Called every frame; acts about four times a second and moves the picture only when it drifts.
    c.sync = function (pos, playing) {
      if (c.gone || c.failed || v.readyState < 1) return;
      const now = performance.now();
      if (now - c.last < 250) return;
      c.last = now;
      if (playing && v.paused) v.play().catch(() => {});
      if (!playing && !v.paused) v.pause();
      if (now - c.seekedAt < 800 || v.seeking) return;
      if (Math.abs(v.currentTime - pos) > 0.25) {
        v.currentTime = pos;
        c.seekedAt = now;
      }
    };

    c.destroy = function () {
      c.gone = true;
      v.pause();
      v.removeAttribute("src");
      v.load();
      frame.remove();
    };
    return c;
  }

  return { create };
})();
